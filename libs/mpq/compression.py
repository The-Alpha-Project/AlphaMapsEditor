#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Sector decompression.

    decompress_sector(data, expected_size) -> bytes

A compressed sector starts with one byte naming the method. The 0.5.3
survey found only zlib (0x02); bzip2 (0x10) is accepted because it costs
nothing. Anything else (PKWARE implode, Huffman, ADPCM, combinations) is
reported as unsupported rather than guessed at.
"""

import bz2
import zlib

from libs.mpq.errors import MpqError

METHOD_ZLIB = 0x02
METHOD_BZIP2 = 0x10


def decompress_sector(data: bytes, expected_size: int) -> bytes:
    """Return exactly expected_size bytes, or raise MpqError."""
    if len(data) == expected_size:
        return data  # stored as-is: compressing did not make it smaller
    if not data:
        raise MpqError("empty compressed sector")
    method = data[0]
    try:
        if method == METHOD_ZLIB:
            out = zlib.decompress(data[1:])
        elif method == METHOD_BZIP2:
            out = bz2.decompress(data[1:])
        else:
            raise MpqError(f"unsupported compression method 0x{method:02x}")
    except (zlib.error, OSError, ValueError) as error:
        raise MpqError(f"corrupt sector (method 0x{method:02x}): {error}") from error
    if len(out) != expected_size:
        raise MpqError(f"sector decompressed to {len(out)} bytes, expected {expected_size}")
    return out
