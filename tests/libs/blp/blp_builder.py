#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Build small BLP2 files in memory for the synthetic tests."""

import struct

HEADER_AND_PALETTE = 148 + 1024


def build_blp2(
    encoding: int,
    alpha_depth: int,
    alpha_encoding: int,
    width: int,
    height: int,
    mip0: bytes,
    palette: bytes = bytes(1024),
) -> bytes:
    assert len(palette) == 1024
    offsets = [HEADER_AND_PALETTE] + [0] * 15
    sizes = [len(mip0)] + [0] * 15
    header = b"BLP2" + struct.pack("<IBBBBII", 1, encoding, alpha_depth, alpha_encoding, 0, width, height)
    header += struct.pack("<16I", *offsets) + struct.pack("<16I", *sizes)
    return header + palette + mip0
