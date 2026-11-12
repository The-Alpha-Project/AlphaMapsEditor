#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Palette (encoding 1) and raw BGRA (encoding 3) decoding.

    decode_palette(header, data) -> (h, w, 4) uint8
    decode_raw_bgra(header, data) -> (h, w, 4) uint8

A palette image's mip 0 is width*height palette indices followed by an
alpha plane of width*height*alpha_depth bits. The palette's own fourth
byte is not alpha and is ignored (Pillow uses it, which is why it gets
these textures' transparency wrong).

Alpha planes:
    depth 0: opaque
    depth 1: one bit per pixel, least significant bit first
    depth 8: one byte per pixel
"""

import numpy as np
from numpy.typing import NDArray

from libs.blp.header import HEADER_SIZE, PALETTE_SIZE, BlpError, BlpHeader, mip0

Pixels = NDArray[np.uint8]
SUPPORTED_PALETTE_ALPHA_DEPTHS = (0, 1, 8)


def decode_palette(header: BlpHeader, data: bytes) -> Pixels:
    if header.alpha_depth not in SUPPORTED_PALETTE_ALPHA_DEPTHS:
        raise BlpError(f"unsupported palette alpha depth {header.alpha_depth}")
    pixels = header.pixel_count
    alpha_bytes = (pixels * header.alpha_depth + 7) // 8
    raw = mip0(header, data, pixels + alpha_bytes)
    bgra = np.frombuffer(data, dtype=np.uint8, count=PALETTE_SIZE, offset=HEADER_SIZE).reshape(256, 4)
    indices = np.frombuffer(raw, dtype=np.uint8, count=pixels)
    rgba = np.empty((pixels, 4), dtype=np.uint8)
    rgba[:, :3] = bgra[indices][:, 2::-1]  # BGR -> RGB
    rgba[:, 3] = _alpha_plane(raw[pixels:], pixels, header.alpha_depth)
    return rgba.reshape(header.height, header.width, 4)


def decode_raw_bgra(header: BlpHeader, data: bytes) -> Pixels:
    """Uncompressed BGRA; alpha is stored per pixel whatever alpha_depth says."""
    raw = mip0(header, data, header.pixel_count * 4)
    bgra = np.frombuffer(raw, dtype=np.uint8).reshape(header.height, header.width, 4)
    return np.ascontiguousarray(bgra[..., [2, 1, 0, 3]])


def _alpha_plane(plane: bytes, pixels: int, depth: int) -> NDArray[np.uint8]:
    if depth == 0:
        return np.full(pixels, 255, dtype=np.uint8)
    packed = np.frombuffer(plane, dtype=np.uint8)
    if depth == 8:
        return packed[:pixels]
    assert depth == 1
    bits = np.unpackbits(packed, bitorder="little")[:pixels]
    return (bits * 255).astype(np.uint8)
