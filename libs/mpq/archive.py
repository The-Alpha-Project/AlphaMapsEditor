#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""One MPQ archive on disk.

    with MpqArchive(path) as archive:
        archive.contains(name) -> bool
        archive.open(name) -> MpqFile
        archive.read(name) -> bytes
        archive.listfile() -> list[str] | None

Names are case-insensitive and use backslashes; forward slashes are
accepted. The archive keeps one file descriptor open until close();
files opened from it read through that descriptor.
"""

import os
from pathlib import Path
from types import TracebackType

from libs.mpq.crypto import HashType, hash_name
from libs.mpq.errors import MpqError
from libs.mpq.file import MpqFile
from libs.mpq.tables import (
    ENTRY_SIZE,
    HASH_DELETED,
    HASH_EMPTY,
    HEADER_SIZE,
    BlockEntry,
    HashEntry,
    MpqHeader,
    parse_block_table,
    parse_hash_table,
    parse_header,
)

LISTFILE = "(listfile)"


class MpqArchive:
    def __init__(self, path: Path) -> None:
        self.path = path
        self._fd = os.open(path, os.O_RDONLY)
        try:
            self.header, self._hashes, self._blocks = self._read_tables()
        except BaseException:
            os.close(self._fd)
            raise

    def __enter__(self) -> MpqArchive:
        return self

    def __exit__(
        self, kind: type[BaseException] | None, value: BaseException | None, trace: TracebackType | None
    ) -> None:
        self.close()

    def close(self) -> None:
        if self._fd >= 0:
            os.close(self._fd)
            self._fd = -1

    # --- lookups ---------------------------------------------------------

    def contains(self, name: str) -> bool:
        return self._find_block(name) is not None

    def open(self, name: str) -> MpqFile:
        block = self._find_block(name)
        if block is None:
            raise MpqError(f"{name} not found in {self.path.name}")
        self._require_open()
        return MpqFile(self._fd, name, block, self.header.sector_size)

    def read(self, name: str) -> bytes:
        return self.open(name).read_all()

    def listfile(self) -> list[str] | None:
        """Names from (listfile), or None when the archive has none."""
        if not self.contains(LISTFILE):
            return None
        text = self.read(LISTFILE).decode("latin-1")
        lines = text.replace("\r", "\n").split("\n")
        return [line.strip() for line in lines if line.strip()]

    @property
    def block_count(self) -> int:
        return len(self._blocks)

    # --- internals -------------------------------------------------------

    def _read_tables(self) -> tuple[MpqHeader, list[HashEntry], list[BlockEntry]]:
        header = parse_header(os.pread(self._fd, HEADER_SIZE, 0))
        file_size = os.fstat(self._fd).st_size
        hash_bytes = header.hash_table_entries * ENTRY_SIZE
        block_bytes = header.block_table_entries * ENTRY_SIZE
        if header.hash_table_offset + hash_bytes > file_size:
            raise MpqError(f"{self.path.name}: hash table beyond end of file")
        if header.block_table_offset + block_bytes > file_size:
            raise MpqError(f"{self.path.name}: block table beyond end of file")
        hashes = parse_hash_table(
            os.pread(self._fd, hash_bytes, header.hash_table_offset), header.hash_table_entries
        )
        blocks = parse_block_table(
            os.pread(self._fd, block_bytes, header.block_table_offset), header.block_table_entries
        )
        for block in blocks:
            if block.exists and block.offset + block.compressed_size > file_size:
                raise MpqError(f"{self.path.name}: block at {block.offset} runs past end of file")
        return header, hashes, blocks

    def _find_block(self, name: str) -> BlockEntry | None:
        """Open-addressing probe; visits each slot at most once."""
        count = len(self._hashes)
        if count == 0:
            return None
        name_a = hash_name(name, HashType.NAME_A)
        name_b = hash_name(name, HashType.NAME_B)
        start = hash_name(name, HashType.TABLE_OFFSET) % count
        for step in range(count):
            entry = self._hashes[(start + step) % count]
            if entry.block_index == HASH_EMPTY:
                return None
            if entry.block_index == HASH_DELETED:
                continue
            if entry.name_a == name_a and entry.name_b == name_b:
                return self._block_at(entry.block_index, name)
        return None

    def _block_at(self, index: int, name: str) -> BlockEntry:
        if index >= len(self._blocks):
            raise MpqError(f"{self.path.name}: {name} points at block {index} of {len(self._blocks)}")
        block = self._blocks[index]
        if not block.exists:
            raise MpqError(f"{self.path.name}: {name} points at a deleted block")
        return block

    def _require_open(self) -> None:
        if self._fd < 0:
            raise MpqError(f"{self.path.name} is closed")
