#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Hashing and decryption against the well-known Storm constants."""

import struct

from libs.mpq.crypto import CRYPT_TABLE, HashType, decrypt, file_key, hash_name, normalize_name


def test_crypt_table_known_entries() -> None:
    assert len(CRYPT_TABLE) == 0x500
    assert CRYPT_TABLE[0] == 0x55C636E2
    assert CRYPT_TABLE[1] == 0x02BE0170


def test_table_keys_match_storm() -> None:
    assert hash_name("(hash table)", HashType.FILE_KEY) == 0xC3AF3770
    assert hash_name("(block table)", HashType.FILE_KEY) == 0xEC83B3A3


def test_hash_ignores_case_and_slash_direction() -> None:
    a = hash_name("World/Maps/Azeroth/Azeroth.wdt", HashType.NAME_A)
    b = hash_name("WORLD\\MAPS\\AZEROTH\\azeroth.WDT", HashType.NAME_A)
    assert a == b
    assert normalize_name("a/b.c") == "A\\B.C"


def test_decrypt_leaves_partial_trailing_word() -> None:
    data = struct.pack("<2I", 1, 2) + b"\xaa\xbb"
    out = decrypt(data, 0x12345678)
    assert len(out) == len(data)
    assert out[-2:] == b"\xaa\xbb"
    assert out[:8] != data[:8]


def test_file_key_uses_bare_name_and_fix_key() -> None:
    plain = file_key("dir\\(listfile)", 0, 0, fix_key=False)
    assert plain == hash_name("(listfile)", HashType.FILE_KEY)
    fixed = file_key("(listfile)", block_offset=100, file_size=7, fix_key=True)
    assert fixed == ((plain + 100) ^ 7) & 0xFFFFFFFF
