#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""BLP2 header.

    parse_header(data) -> BlpHeader

Layout (1172 bytes; the palette is present even in DXT files):

    0    "BLP2"
    4    uint32 type            1 = palette/DXT/raw (0 would be JPEG; unused in 0.5.3)
    8    uint8  encoding        1 palette, 2 DXT, 3 raw BGRA
    9    uint8  alpha_depth     0, 1 or 8 bits per pixel
    10   uint8  alpha_encoding  DXT: 0 DXT1, 1 DXT3, 7 DXT5. Palette: not used
    11   uint8  has_mips        0, 1 or 2 in 0.5.3; mip 0 is always present
    12   uint32 width, height
    20   uint32 mip_offsets[16]
    84   uint32 mip_sizes[16]
    148  uint8  palette[256][4] BGRA

For palette images the alpha plane after the indices is sized by
alpha_depth alone; the survey of all 0.5.3 textures found alpha_encoding
values 2, 4 and 8 with sizes that match alpha_depth exactly.
"""

import struct
from dataclasses import dataclass
from enum import IntEnum

MAGIC = b"BLP2"
HEADER_SIZE = 148
PALETTE_SIZE = 256 * 4
MIP_LEVELS = 16
MAX_DIMENSION = 4096  # the largest 0.5.3 texture is 512 x 512


class BlpError(Exception):
    """A BLP file is malformed or uses a variant this decoder does not handle."""


class Encoding(IntEnum):
    PALETTE = 1
    DXT = 2
    RAW_BGRA = 3


class DxtFormat(IntEnum):
    """BLP2 alpha_encoding values for DXT images."""

    DXT1 = 0
    DXT3 = 1
    DXT5 = 7


@dataclass(frozen=True, slots=True)
class BlpHeader:
    type: int
    encoding: Encoding
    alpha_depth: int
    alpha_encoding: int
    has_mips: int
    width: int
    height: int
    mip_offsets: tuple[int, ...]
    mip_sizes: tuple[int, ...]

    @property
    def pixel_count(self) -> int:
        return self.width * self.height


def parse_header(data: bytes) -> BlpHeader:
    if len(data) < HEADER_SIZE or data[:4] != MAGIC:
        raise BlpError(f"not a BLP2 file (magic {data[:4]!r})")
    blp_type, encoding, alpha_depth, alpha_encoding, has_mips = struct.unpack_from("<IBBBB", data, 4)
    width, height = struct.unpack_from("<II", data, 12)
    if blp_type != 1:
        raise BlpError(f"unsupported BLP2 type {blp_type} (only 1 is used in 0.5.3)")
    if encoding not in {member.value for member in Encoding}:
        raise BlpError(f"unknown BLP2 encoding {encoding}")
    if not (0 < width <= MAX_DIMENSION and 0 < height <= MAX_DIMENSION):
        raise BlpError(f"implausible size {width}x{height}")
    return BlpHeader(
        type=blp_type,
        encoding=Encoding(encoding),
        alpha_depth=alpha_depth,
        alpha_encoding=alpha_encoding,
        has_mips=has_mips,
        width=width,
        height=height,
        mip_offsets=struct.unpack_from(f"<{MIP_LEVELS}I", data, 20),
        mip_sizes=struct.unpack_from(f"<{MIP_LEVELS}I", data, 84),
    )


def mip0(header: BlpHeader, data: bytes, expected_size: int) -> bytes:
    """The bytes of mip level 0, checked against the size the format implies."""
    offset, size = header.mip_offsets[0], header.mip_sizes[0]
    if offset == 0 or size == 0:
        raise BlpError("no mip level 0 (empty texture)")
    if offset + size > len(data):
        raise BlpError(f"mip 0 ({offset}+{size}) runs past end of file ({len(data)} bytes)")
    if size < expected_size:
        raise BlpError(f"mip 0 is {size} bytes, expected at least {expected_size}")
    return data[offset : offset + expected_size]
