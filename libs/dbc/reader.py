#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""WDBC reader: header, fixed-size records and a string block.

    dbc = DbcFile.parse(data)
    dbc.record_count, dbc.field_count, dbc.record_size
    dbc.uint32(row, field) / dbc.int32(...) / dbc.float32(...) / dbc.string(row, field)

Layout of a WDBC file:

    "WDBC" | record_count | field_count | record_size | string_block_size   (5 x uint32)
    record_count records of record_size bytes
    string block: NUL-terminated strings; a string field holds an offset into it

Fields are addressed by index and assumed to be 4 bytes wide, which holds
for every table the editor reads. Not every 0.5.3 table is like that
(SpellVisual has record_size 69 with 21 fields), so each accessor checks
that the 4 bytes it reads lie inside the record instead of trusting
field_count * 4 == record_size.
"""

import struct
from dataclasses import dataclass

MAGIC = b"WDBC"
HEADER_SIZE = 20
FIELD_SIZE = 4
STRING_ENCODING = "utf-8"


class DbcError(Exception):
    """A DBC file is malformed, or a field access does not fit its layout."""


@dataclass(frozen=True, slots=True)
class DbcFile:
    record_count: int
    field_count: int
    record_size: int
    records: bytes
    strings: bytes

    @classmethod
    def parse(cls, data: bytes) -> DbcFile:
        if len(data) < HEADER_SIZE or data[:4] != MAGIC:
            raise DbcError(f"not a WDBC file (magic {data[:4]!r})")
        record_count, field_count, record_size, string_size = struct.unpack_from("<4I", data, 4)
        records_end = HEADER_SIZE + record_count * record_size
        if records_end + string_size != len(data):
            raise DbcError(
                f"size mismatch: header says {records_end + string_size} bytes, file has {len(data)}"
            )
        return cls(
            record_count=record_count,
            field_count=field_count,
            record_size=record_size,
            records=data[HEADER_SIZE:records_end],
            strings=data[records_end:],
        )

    @property
    def fields_are_uniform(self) -> bool:
        """True when every field is 4 bytes wide."""
        return self.field_count * FIELD_SIZE == self.record_size

    def uint32(self, row: int, field: int) -> int:
        value: int = struct.unpack_from("<I", self.records, self._offset(row, field))[0]
        return value

    def int32(self, row: int, field: int) -> int:
        value: int = struct.unpack_from("<i", self.records, self._offset(row, field))[0]
        return value

    def float32(self, row: int, field: int) -> float:
        value: float = struct.unpack_from("<f", self.records, self._offset(row, field))[0]
        return value

    def string(self, row: int, field: int) -> str:
        offset = self.uint32(row, field)
        if offset >= len(self.strings):
            raise DbcError(f"row {row} field {field}: string offset {offset} outside string block")
        end = self.strings.find(b"\0", offset)
        if end < 0:
            raise DbcError(f"row {row} field {field}: string at {offset} is not NUL-terminated")
        try:
            return self.strings[offset:end].decode(STRING_ENCODING)
        except UnicodeDecodeError as error:
            raise DbcError(f"row {row} field {field}: string is not {STRING_ENCODING}: {error}") from error

    def _offset(self, row: int, field: int) -> int:
        if not 0 <= row < self.record_count:
            raise DbcError(f"row {row} outside 0..{self.record_count - 1}")
        if field < 0 or (field + 1) * FIELD_SIZE > self.record_size:
            raise DbcError(f"field {field} does not fit a {self.record_size}-byte record")
        return row * self.record_size + field * FIELD_SIZE
