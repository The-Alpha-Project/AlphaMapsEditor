#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Every chunk and record loop advances past a chunk of size 0 or stops with an error, and stops at the
end of the data (a loop that never advanced once filled a disk with its output)."""

import struct

import pytest

from libs.mdx.model import MAGIC, MdxError, MdxModel, _geosets, _top_level
from libs.mdx.nodes import read_nodes
from libs.wdt.chunks import WdtError, walk_chunks

_NODE_SIZE = struct.calcsize("<I80siiI")


def _chunk(tag: bytes, body: bytes) -> bytes:
    return tag + struct.pack("<I", len(body)) + body


def test_mdx_zero_size_chunk_is_passed() -> None:
    data = MAGIC + _chunk(b"VERS", b"") + _chunk(b"PIVT", b"\0" * 12)
    chunks = _top_level(data)
    assert chunks == {"VERS": b"", "PIVT": b"\0" * 12}


def test_mdx_chunk_header_cut_at_end_stops() -> None:
    with pytest.raises(MdxError):
        _top_level(MAGIC + _chunk(b"VERS", b"") + b"PIV")


def test_mdx_zero_size_chunks_until_the_limit_stop() -> None:
    with pytest.raises(MdxError):
        _top_level(MAGIC + b"".join(_chunk(f"{i:04d}".encode(), b"") for i in range(10_000)))


def test_geoset_record_of_size_zero_stops() -> None:
    with pytest.raises(MdxError):
        _geosets(struct.pack("<II", 3, 0))


@pytest.mark.parametrize("tag", ["ATCH", "PRE2"])
def test_node_record_of_size_zero_stops(tag: str) -> None:
    head = struct.pack("<II", 1, 0) if tag == "ATCH" else struct.pack("<I", 1)
    raw = head + struct.pack("<I", 0) + b"\0" * (_NODE_SIZE + 8)
    model = MdxModel(1300, "", 0.0, (0.0,) * 6, (), (), (), (), {tag: raw})
    with pytest.raises(MdxError):
        read_nodes(model)


def test_wdt_zero_size_chunk_is_passed() -> None:
    data = _chunk(b"REVM", b"") + _chunk(b"DHPM", b"\0" * 4)
    chunks = walk_chunks(data, 0, len(data))
    assert [chunk.size for chunk in chunks] == [0, 4]


def test_wdt_chunk_header_cut_at_end_stops() -> None:
    with pytest.raises(WdtError):
        walk_chunks(b"REVM\0\0\0\0REV", 0, 11)
