#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""MPQ v0 header, hash table and block table.

    parse_header(raw32) -> MpqHeader
    parse_hash_table(encrypted, count) -> list[HashEntry]
    parse_block_table(encrypted, count) -> list[BlockEntry]

0.5.3 archives are all format version 0: a 32-byte header, 32-bit offsets,
no extended tables.
"""

import struct
from dataclasses import dataclass

from libs.mpq.crypto import HashType, decrypt, hash_name
from libs.mpq.errors import MpqError

HEADER_SIZE = 32
MAGIC = b"MPQ\x1a"
ENTRY_SIZE = 16

# Hash table block index markers.
HASH_EMPTY = 0xFFFFFFFF  # never used: a lookup can stop here
HASH_DELETED = 0xFFFFFFFE  # was used: a lookup must continue

# Block flags.
FLAG_IMPLODE = 0x00000100
FLAG_COMPRESS = 0x00000200
FLAG_ENCRYPTED = 0x00010000
FLAG_FIX_KEY = 0x00020000
FLAG_SINGLE_UNIT = 0x01000000
FLAG_EXISTS = 0x80000000

# Sanity limits: the largest 0.5.3 archive has 65536 hash entries.
MAX_TABLE_ENTRIES = 1 << 20


@dataclass(frozen=True, slots=True)
class MpqHeader:
    archive_size: int
    format_version: int
    sector_size: int
    hash_table_offset: int
    block_table_offset: int
    hash_table_entries: int
    block_table_entries: int


@dataclass(frozen=True, slots=True)
class HashEntry:
    name_a: int
    name_b: int
    locale: int
    platform: int
    block_index: int


@dataclass(frozen=True, slots=True)
class BlockEntry:
    offset: int
    compressed_size: int
    file_size: int
    flags: int

    @property
    def exists(self) -> bool:
        return bool(self.flags & FLAG_EXISTS)

    @property
    def compressed(self) -> bool:
        return bool(self.flags & FLAG_COMPRESS)

    @property
    def encrypted(self) -> bool:
        return bool(self.flags & FLAG_ENCRYPTED)

    @property
    def single_unit(self) -> bool:
        return bool(self.flags & FLAG_SINGLE_UNIT)


def parse_header(raw: bytes) -> MpqHeader:
    if len(raw) < HEADER_SIZE or raw[:4] != MAGIC:
        raise MpqError("not an MPQ archive (bad magic)")
    fields = struct.unpack_from("<4sIIHHIIII", raw)
    _magic, header_size, archive_size, version, sector_shift = fields[:5]
    hash_offset, block_offset, hash_count, block_count = fields[5:]
    if version != 0 or header_size != HEADER_SIZE:
        raise MpqError(f"unsupported MPQ format version {version} (header size {header_size})")
    if hash_count > MAX_TABLE_ENTRIES or block_count > MAX_TABLE_ENTRIES:
        raise MpqError(f"implausible table sizes: {hash_count} hash, {block_count} block entries")
    if hash_count & (hash_count - 1):
        raise MpqError(f"hash table size {hash_count} is not a power of two")
    return MpqHeader(
        archive_size=archive_size,
        format_version=version,
        sector_size=512 << sector_shift,
        hash_table_offset=hash_offset,
        block_table_offset=block_offset,
        hash_table_entries=hash_count,
        block_table_entries=block_count,
    )


def parse_hash_table(encrypted: bytes, count: int) -> list[HashEntry]:
    _check_table_length(encrypted, count, "hash")
    raw = decrypt(encrypted, hash_name("(hash table)", HashType.FILE_KEY))
    entries = []
    for index in range(count):
        name_a, name_b, locale, platform, block = struct.unpack_from("<IIHHI", raw, index * ENTRY_SIZE)
        entries.append(HashEntry(name_a, name_b, locale, platform, block))
    return entries


def parse_block_table(encrypted: bytes, count: int) -> list[BlockEntry]:
    _check_table_length(encrypted, count, "block")
    raw = decrypt(encrypted, hash_name("(block table)", HashType.FILE_KEY))
    entries = []
    for index in range(count):
        offset, compressed_size, file_size, flags = struct.unpack_from("<IIII", raw, index * ENTRY_SIZE)
        entries.append(BlockEntry(offset, compressed_size, file_size, flags))
    return entries


def _check_table_length(data: bytes, count: int, label: str) -> None:
    if len(data) != count * ENTRY_SIZE:
        raise MpqError(f"{label} table truncated: {len(data)} bytes for {count} entries")
