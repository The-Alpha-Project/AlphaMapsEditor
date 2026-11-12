#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""DbcFile on small hand-built WDBC files."""

import struct

import pytest

from libs.dbc.reader import DbcError, DbcFile


def build(records: list[bytes], strings: bytes, field_count: int, record_size: int) -> bytes:
    header = b"WDBC" + struct.pack("<4I", len(records), field_count, record_size, len(strings))
    return header + b"".join(records) + strings


def test_reads_typed_fields() -> None:
    strings = b"\0Azeroth\0Kalimdor\0"
    records = [struct.pack("<IifI", 7, -3, 1.5, 1), struct.pack("<IifI", 9, 4, -2.0, 9)]
    dbc = DbcFile.parse(build(records, strings, field_count=4, record_size=16))
    assert (dbc.record_count, dbc.field_count, dbc.record_size) == (2, 4, 16)
    assert dbc.fields_are_uniform
    assert dbc.uint32(0, 0) == 7
    assert dbc.int32(0, 1) == -3
    assert dbc.float32(1, 2) == -2.0
    assert dbc.string(0, 3) == "Azeroth"
    assert dbc.string(1, 3) == "Kalimdor"


def test_offset_zero_is_the_empty_string() -> None:
    dbc = DbcFile.parse(build([struct.pack("<I", 0)], b"\0", field_count=1, record_size=4))
    assert dbc.string(0, 0) == ""


def test_bad_magic() -> None:
    with pytest.raises(DbcError, match="not a WDBC"):
        DbcFile.parse(b"WDB2" + bytes(16))


def test_size_mismatch() -> None:
    data = build([struct.pack("<I", 1)], b"\0", field_count=1, record_size=4)
    with pytest.raises(DbcError, match="size mismatch"):
        DbcFile.parse(data + b"extra")


def test_field_outside_odd_sized_record() -> None:
    """Like SpellVisual: 69-byte records, so the 18th 4-byte field does not fit."""
    dbc = DbcFile.parse(build([bytes(69)], b"\0", field_count=21, record_size=69))
    assert not dbc.fields_are_uniform
    assert dbc.uint32(0, 16) == 0
    with pytest.raises(DbcError, match="does not fit"):
        dbc.uint32(0, 17)


def test_row_outside_table() -> None:
    dbc = DbcFile.parse(build([struct.pack("<I", 0)], b"\0", field_count=1, record_size=4))
    with pytest.raises(DbcError, match="row 1"):
        dbc.uint32(1, 0)


def test_string_offset_outside_block() -> None:
    dbc = DbcFile.parse(build([struct.pack("<I", 50)], b"\0", field_count=1, record_size=4))
    with pytest.raises(DbcError, match="outside string block"):
        dbc.string(0, 0)


def test_unterminated_string() -> None:
    dbc = DbcFile.parse(build([struct.pack("<I", 1)], b"\0abc", field_count=1, record_size=4))
    with pytest.raises(DbcError, match="NUL-terminated"):
        dbc.string(0, 0)
