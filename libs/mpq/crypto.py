#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""MPQ name hashing and block decryption (the classic Storm algorithm).

    hash_name(name, HashType.TABLE_OFFSET) -> uint32
    decrypt(data, key) -> bytes
    file_key(name, block_offset, file_size, fix_key) -> uint32

Only the parts 0.5.3 archives use. Encryption works on whole little-endian
uint32 words; trailing bytes that do not fill a word are stored unencrypted.
"""

import struct
from enum import IntEnum

_MASK = 0xFFFFFFFF
_TABLE_SIZE = 0x500


class HashType(IntEnum):
    TABLE_OFFSET = 0
    NAME_A = 1
    NAME_B = 2
    FILE_KEY = 3


def _build_crypt_table() -> tuple[int, ...]:
    """The 0x500-entry table every hash and decryption step indexes into."""
    table = [0] * _TABLE_SIZE
    seed = 0x00100001
    for first in range(0x100):
        index = first
        for _ in range(5):
            seed = (seed * 125 + 3) % 0x2AAAAB
            high = (seed & 0xFFFF) << 16
            seed = (seed * 125 + 3) % 0x2AAAAB
            table[index] = high | (seed & 0xFFFF)
            index += 0x100
    return tuple(table)


CRYPT_TABLE = _build_crypt_table()


def normalize_name(name: str) -> str:
    """MPQ names are case-insensitive and use backslashes."""
    return name.replace("/", "\\").upper()


def hash_name(name: str, hash_type: HashType) -> int:
    seed1 = 0x7FED7FED
    seed2 = 0xEEEEEEEE
    offset = int(hash_type) << 8
    for char in normalize_name(name):
        code = ord(char)
        assert code < 0x100, f"non-latin-1 character in MPQ name: {name!r}"
        seed1 = (CRYPT_TABLE[offset + code] ^ (seed1 + seed2)) & _MASK
        seed2 = (code + seed1 + seed2 + (seed2 << 5) + 3) & _MASK
    return seed1


def decrypt(data: bytes, key: int) -> bytes:
    """Decrypt whole uint32 words; a trailing partial word is returned unchanged."""
    word_count = len(data) // 4
    words = struct.unpack_from(f"<{word_count}I", data)
    out = [0] * word_count
    seed = 0xEEEEEEEE
    for index in range(word_count):
        seed = (seed + CRYPT_TABLE[0x400 + (key & 0xFF)]) & _MASK
        value = (words[index] ^ (key + seed)) & _MASK
        out[index] = value
        key = ((((~key) << 0x15) + 0x11111111) | (key >> 0x0B)) & _MASK
        seed = (value + seed + (seed << 5) + 3) & _MASK
    return struct.pack(f"<{word_count}I", *out) + data[word_count * 4 :]


def file_key(name: str, block_offset: int, file_size: int, fix_key: bool) -> int:
    """Key for an encrypted file: hash of the bare file name, optionally adjusted."""
    bare = normalize_name(name).rsplit("\\", 1)[-1]
    key = hash_name(bare, HashType.FILE_KEY)
    if fix_key:
        key = ((key + block_offset) ^ file_size) & _MASK
    return key
