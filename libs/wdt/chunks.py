#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Tagged chunks: a 4-byte tag stored reversed ("REVM" for MVER), a u32 size, then data.

    read_chunk(source, offset, "MAIN") -> Chunk        from a random-access file
    chunk_in(data, offset, "MCLY") -> Chunk            from bytes already in memory
    split_names(data) -> list[str]                     NUL-separated name lists (MTEX, MDNM, MONM)
    walk_chunks(data, start, end) -> list[Chunk]       every chunk in a range, in order
    names_by_offset(data) -> dict[int, str]            name lists that are referenced by offset (WMO)

Shared by the WDT and WMO readers, which use the same reversed tags.

Every read names the tag it expects, so a wrong offset fails at once with
the tag that was actually found, instead of being parsed as garbage.
"""

import struct
from dataclasses import dataclass
from typing import Protocol

CHUNK_HEADER_SIZE = 8
_HEADER = struct.Struct("<4sI")


class WdtError(Exception):
    """The file does not look like a 0.5.3 WDT where it should."""


class RandomAccess(Protocol):
    """What the WDT reader needs from a file: libs.mpq.game_data.GameFile fits."""

    @property
    def size(self) -> int: ...

    def read(self, offset: int, length: int) -> bytes: ...


@dataclass(frozen=True, slots=True)
class Chunk:
    tag: str
    offset: int  # of the 8-byte header
    size: int  # of the data after the header

    @property
    def data_offset(self) -> int:
        return self.offset + CHUNK_HEADER_SIZE

    @property
    def end(self) -> int:
        return self.offset + CHUNK_HEADER_SIZE + self.size


def read_chunk(source: RandomAccess, offset: int, expected_tag: str) -> Chunk:
    if offset < 0 or offset + CHUNK_HEADER_SIZE > source.size:
        raise WdtError(f"{expected_tag} expected at {offset}, past the end of the file ({source.size})")
    chunk = _parse_header(source.read(offset, CHUNK_HEADER_SIZE), 0, offset, expected_tag)
    if chunk.end > source.size:
        raise WdtError(f"{expected_tag} at {offset} with size {chunk.size} runs past the end of the file")
    return chunk


def chunk_in(data: bytes, offset: int, expected_tag: str) -> Chunk:
    if offset < 0 or offset + CHUNK_HEADER_SIZE > len(data):
        raise WdtError(f"{expected_tag} expected at {offset}, past the end of the data ({len(data)})")
    chunk = _parse_header(data, offset, offset, expected_tag)
    if chunk.end > len(data):
        raise WdtError(f"{expected_tag} at {offset} with size {chunk.size} runs past the end of the data")
    return chunk


def peek_tag(source: RandomAccess, offset: int) -> str | None:
    """The tag at offset, or None at the end of the file."""
    if offset + CHUNK_HEADER_SIZE > source.size:
        return None
    return _tag(source.read(offset, 4))


def split_names(data: bytes) -> list[str]:
    """A block of NUL-terminated names. An empty block has no names."""
    if not data:
        return []
    if data[-1] != 0:
        raise WdtError("name list does not end with NUL")
    return [name.decode("latin-1") for name in data[:-1].split(b"\0")]


def walk_chunks(data: bytes, start: int, end: int, max_chunks: int = 10_000) -> list[Chunk]:
    """The chunks from start to end, which must cover the range exactly."""
    if not 0 <= start <= end <= len(data):
        raise WdtError(f"chunk range {start}..{end} is outside {len(data)} bytes")
    chunks: list[Chunk] = []
    offset = start
    while offset < end:
        if len(chunks) >= max_chunks:
            raise WdtError(f"more than {max_chunks} chunks between {start} and {end}")
        if offset + CHUNK_HEADER_SIZE > end:
            raise WdtError(f"{end - offset} stray bytes at {offset}")
        tag_bytes, size = _HEADER.unpack_from(data, offset)
        chunk = Chunk(_tag(tag_bytes), offset, size)
        if chunk.end > end:
            raise WdtError(f"chunk {chunk.tag!r} at {offset} with size {size} runs past {end}")
        chunks.append(chunk)
        offset = chunk.end
    return chunks


def names_by_offset(data: bytes) -> dict[int, str]:
    """NUL-terminated names keyed by their offset; empty padding strings are left out."""
    names: dict[int, str] = {}
    offset = 0
    while offset < len(data):
        end = data.find(b"\0", offset)
        if end < 0:
            raise WdtError(f"name at {offset} is not NUL-terminated")
        if end > offset:
            names[offset] = data[offset:end].decode("latin-1")
        offset = end + 1
    return names


def _parse_header(raw: bytes, at: int, offset: int, expected_tag: str) -> Chunk:
    tag_bytes, size = _HEADER.unpack_from(raw, at)
    tag = _tag(tag_bytes)
    if tag != expected_tag:
        raise WdtError(f"expected {expected_tag} at {offset}, found {tag!r}")
    return Chunk(tag, offset, size)


def _tag(raw: bytes) -> str:
    return raw[3::-1].decode("latin-1")
