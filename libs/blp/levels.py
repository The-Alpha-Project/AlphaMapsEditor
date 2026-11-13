#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""A BLP2 texture as GPU-ready mip levels, for KTX2 (libs/ktx2).

    fmt, width, height, levels = gpu_levels(data)

DXT textures keep their own blocks and their own mip levels, unchanged:
DXT1 without alpha -> BC1, DXT1 with 1-bit alpha -> BC1A, DXT3 -> BC2,
DXT5 -> BC3. Palette and raw textures become RGBA8, every level decoded
from the level the file holds (not resampled). The chain ends at the first
level the file lacks (one 0.5.3 texture has no full chain); a page in the
texture pool is made for that many levels.
"""

from dataclasses import replace

import numpy as np

from libs.blp.decoder import DXT_BLOCK_SIZE, dxt_format
from libs.blp.dxt import block_grid
from libs.blp.header import MIP_LEVELS, BlpError, DxtFormat, Encoding, parse_header
from libs.blp.palette import decode_palette, decode_raw_bgra
from libs.ktx2.ktx2 import GpuFormat


def gpu_levels(data: bytes) -> tuple[GpuFormat, int, int, list[bytes]]:
    header = parse_header(data)
    if header.encoding is Encoding.DXT:
        fmt = dxt_format(header)
        gpu = {
            DxtFormat.DXT1: GpuFormat.BC1A if header.alpha_depth > 0 else GpuFormat.BC1,
            DxtFormat.DXT3: GpuFormat.BC2,
            DxtFormat.DXT5: GpuFormat.BC3,
        }[fmt]
    else:
        gpu = GpuFormat.RGBA8
    levels: list[bytes] = []
    for level in range(MIP_LEVELS):
        width = max(1, header.width >> level)
        height = max(1, header.height >> level)
        offset, size = header.mip_offsets[level], header.mip_sizes[level]
        if offset == 0 or size == 0 or offset + size > len(data):
            break
        if header.encoding is Encoding.DXT:
            rows, cols = block_grid(width, height)
            expected = rows * cols * DXT_BLOCK_SIZE[dxt_format(header)]
            if size < expected:
                break
            levels.append(bytes(data[offset : offset + expected]))
        else:
            view = replace(
                header,
                width=width,
                height=height,
                mip_offsets=(offset,) + header.mip_offsets[1:],
                mip_sizes=(size,) + header.mip_sizes[1:],
            )
            decoder = decode_palette if header.encoding is Encoding.PALETTE else decode_raw_bgra
            rgba = np.ascontiguousarray(decoder(view, data), dtype=np.uint8)
            levels.append(rgba.tobytes())
        if width == 1 and height == 1:
            break
    if not levels:
        raise BlpError("no mip level 0 (empty texture)")
    return gpu, header.width, header.height, levels
