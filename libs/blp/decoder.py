#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""BLP2 -> RGBA. The entry point of libs/blp.

    image = decode(data)            # BlpImage
    image.rgba                      # numpy (height, width, 4) uint8, mip level 0

    decode(data) -> parse_header -> one of:
        palette   (encoding 1)  libs/blp/palette.py
        DXT1/3/5  (encoding 2)  libs/blp/dxt.py
        raw BGRA  (encoding 3)  libs/blp/palette.py

Only mip level 0 is decoded; the cache stores full-size images and the
browser builds its own mipmaps.
"""

from dataclasses import dataclass

import numpy as np
from numpy.typing import NDArray

from libs.blp.dxt import ColorExpansion, block_grid, decode_dxt1, decode_dxt3, decode_dxt5
from libs.blp.header import BlpError, BlpHeader, DxtFormat, Encoding, mip0, parse_header
from libs.blp.palette import decode_palette, decode_raw_bgra

DXT_BLOCK_SIZE = {DxtFormat.DXT1: 8, DxtFormat.DXT3: 16, DxtFormat.DXT5: 16}


@dataclass(frozen=True, slots=True)
class BlpImage:
    header: BlpHeader
    rgba: NDArray[np.uint8]  # (height, width, 4)

    @property
    def width(self) -> int:
        return self.header.width

    @property
    def height(self) -> int:
        return self.header.height


def decode(data: bytes, expansion: ColorExpansion = ColorExpansion.REPLICATE) -> BlpImage:
    header = parse_header(data)
    if header.encoding is Encoding.PALETTE:
        rgba = decode_palette(header, data)
    elif header.encoding is Encoding.RAW_BGRA:
        rgba = decode_raw_bgra(header, data)
    else:
        rgba = _decode_dxt(header, data, expansion)
    assert rgba.shape == (header.height, header.width, 4), rgba.shape
    assert rgba.dtype == np.uint8
    return BlpImage(header=header, rgba=rgba)


def dxt_format(header: BlpHeader) -> DxtFormat:
    if header.alpha_encoding not in {fmt.value for fmt in DxtFormat}:
        raise BlpError(f"unknown DXT alpha encoding {header.alpha_encoding}")
    return DxtFormat(header.alpha_encoding)


def _decode_dxt(header: BlpHeader, data: bytes, expansion: ColorExpansion) -> NDArray[np.uint8]:
    fmt = dxt_format(header)
    rows, cols = block_grid(header.width, header.height)
    raw = mip0(header, data, rows * cols * DXT_BLOCK_SIZE[fmt])
    if fmt is DxtFormat.DXT1:
        punch_through = header.alpha_depth > 0
        return decode_dxt1(raw, header.width, header.height, punch_through, expansion)
    if fmt is DxtFormat.DXT3:
        return decode_dxt3(raw, header.width, header.height, expansion)
    return decode_dxt5(raw, header.width, header.height, expansion)
