#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""KTX2 files (Khronos KTX 2.0), the subset AlphaMapsEdit writes and reads.

    data = write_ktx2(fmt, width, height, levels)    levels: bytes per mip level, largest first
    image = read_ktx2(data)                          -> Ktx2Image(fmt, width, height, levels)

Formats (GpuFormat): BC1 (DXT1, opaque), BC1A (DXT1 with 1-bit alpha), BC2
(DXT3), BC3 (DXT5) and RGBA8. One 2D image, no array layers, no faces, no
supercompression, no key/value data. A basic data format descriptor (DFD)
is written, as the specification requires, with linear transfer: the 3D
view does no colour management (the client lights and blends in gamma
space). Level data is stored smallest level first, each level aligned to
lcm(block bytes, 4); the level index lists level 0 first.
"""

import struct
from dataclasses import dataclass
from enum import Enum

IDENTIFIER = b"\xabKTX 20\xbb\r\n\x1a\n"
_HEADER = struct.Struct("<9I")
_INDEX = struct.Struct("<4I2Q")
_LEVEL = struct.Struct("<3Q")


class Ktx2Error(Exception):
    """A KTX2 file is malformed or uses something this module does not read."""


@dataclass(frozen=True)
class _Format:
    vk_format: int
    block: tuple[int, int]  # texels per block
    block_bytes: int
    color_model: int  # KHR_DF_MODEL_*
    samples: tuple[tuple[int, int, int, int], ...]  # (bit offset, bit length - 1, channel type, upper)


class GpuFormat(Enum):
    BC1 = _Format(131, (4, 4), 8, 128, ((0, 63, 0, 0xFFFFFFFF),))
    BC1A = _Format(133, (4, 4), 8, 128, ((0, 63, 1, 0xFFFFFFFF),))
    BC2 = _Format(135, (4, 4), 16, 129, ((0, 63, 15, 0xFFFFFFFF), (64, 63, 0, 0xFFFFFFFF)))
    BC3 = _Format(137, (4, 4), 16, 130, ((0, 63, 15, 0xFFFFFFFF), (64, 63, 0, 0xFFFFFFFF)))
    RGBA8 = _Format(37, (1, 1), 4, 1, ((0, 7, 0, 255), (8, 7, 1, 255), (16, 7, 2, 255), (24, 7, 15, 255)))


@dataclass(frozen=True)
class Ktx2Image:
    fmt: GpuFormat
    width: int
    height: int
    levels: tuple[bytes, ...]


def level_bytes(fmt: GpuFormat, width: int, height: int) -> int:
    bw, bh = fmt.value.block
    return ((width + bw - 1) // bw) * ((height + bh - 1) // bh) * fmt.value.block_bytes


def write_ktx2(fmt: GpuFormat, width: int, height: int, levels: list[bytes]) -> bytes:
    if not levels:
        raise Ktx2Error("no levels")
    for index, data in enumerate(levels):
        expected = level_bytes(fmt, max(1, width >> index), max(1, height >> index))
        if len(data) != expected:
            raise Ktx2Error(f"level {index} is {len(data)} bytes, expected {expected}")
    dfd = _dfd(fmt)
    count = len(levels)
    dfd_offset = len(IDENTIFIER) + _HEADER.size + _INDEX.size + count * _LEVEL.size
    alignment = _lcm(fmt.value.block_bytes, 4)
    position = dfd_offset + len(dfd)
    placed: list[tuple[int, bytes]] = []
    for data in reversed(levels):  # smallest level first in the file
        position += -position % alignment
        placed.append((position, data))
        position += len(data)
    placed.reverse()
    header = _HEADER.pack(fmt.value.vk_format, 1, width, height, 0, 0, 1, count, 0)
    index_block = _INDEX.pack(dfd_offset, len(dfd), 0, 0, 0, 0)
    out = bytearray(IDENTIFIER + header + index_block)
    for offset, data in placed:
        out += _LEVEL.pack(offset, len(data), len(data))
    out += dfd
    for offset, data in sorted(placed):
        out += b"\0" * (offset - len(out))
        out += data
    return bytes(out)


def read_ktx2(data: bytes) -> Ktx2Image:
    if data[: len(IDENTIFIER)] != IDENTIFIER:
        raise Ktx2Error("not a KTX2 file")
    vk_format, _type_size, width, height, depth, layers, faces, count, scheme = _HEADER.unpack_from(data, 12)
    if depth or layers or faces != 1 or scheme:
        raise Ktx2Error("only plain 2D images without supercompression are read")
    by_vk = {fmt.value.vk_format: fmt for fmt in GpuFormat}
    if vk_format not in by_vk:
        raise Ktx2Error(f"VkFormat {vk_format} is not read")
    base = 12 + _HEADER.size + _INDEX.size
    levels = []
    for index in range(max(count, 1)):
        offset, length, _uncompressed = _LEVEL.unpack_from(data, base + index * _LEVEL.size)
        if offset + length > len(data):
            raise Ktx2Error(f"level {index} runs past the end")
        levels.append(bytes(data[offset : offset + length]))
    return Ktx2Image(by_vk[vk_format], width, height, tuple(levels))


def _dfd(fmt: GpuFormat) -> bytes:
    spec = fmt.value
    block_size = 24 + 16 * len(spec.samples)
    bw, bh = spec.block
    body = struct.pack("<II", 0, 2 | (block_size << 16))
    body += struct.pack("<4B", spec.color_model, 1, 1, 0)  # BT.709 primaries, linear transfer, straight alpha
    body += struct.pack("<4B", bw - 1, bh - 1, 0, 0)
    body += struct.pack("<8B", spec.block_bytes, 0, 0, 0, 0, 0, 0, 0)
    for bit_offset, bit_length, channel, upper in spec.samples:
        body += struct.pack("<HBB4BII", bit_offset, bit_length, channel, 0, 0, 0, 0, 0, upper)
    return struct.pack("<I", 4 + len(body)) + body


def _lcm(a: int, b: int) -> int:
    x, y = a, b
    while y:
        x, y = y, x % y
    return a * b // x
