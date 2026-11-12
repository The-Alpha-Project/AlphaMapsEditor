#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""DXT1/3/5 (BC1/2/3) block decoding, vectorized over the whole image.

    decode_dxt1(data, width, height, punch_through_alpha, expansion) -> (h, w, 4) uint8
    decode_dxt3(data, width, height, expansion) -> (h, w, 4) uint8
    decode_dxt5(data, width, height, expansion) -> (h, w, 4) uint8

Every step works on arrays shaped (block_rows, block_cols, ...): there is no
Python loop over blocks or pixels. Blocks are 4x4 pixels; pixel k of a
block is row k // 4, column k % 4, and its 2- or 3-bit index sits at bit
2k (colour) or 3k (DXT5 alpha).

Colour endpoints are RGB565. GPUs expand them by bit replication
(31 -> 255); Pillow shifts only (31 -> 248). REPLICATE is the default
because it matches what the GPU would show; SHIFT exists so the tests can
compare pixel for pixel against Pillow.
"""

from enum import Enum

import numpy as np
from numpy.typing import NDArray

from libs.blp.header import BlpError

Pixels = NDArray[np.uint8]
Ints = NDArray[np.int64]

PIXEL_SHIFTS_2BIT = np.arange(16, dtype=np.uint32) * 2
PIXEL_SHIFTS_3BIT = np.arange(16, dtype=np.uint64) * 3


class ColorExpansion(Enum):
    REPLICATE = "replicate"  # hardware behaviour
    SHIFT = "shift"  # Pillow's behaviour


def block_grid(width: int, height: int) -> tuple[int, int]:
    return (height + 3) // 4, (width + 3) // 4


def decode_dxt1(
    data: bytes, width: int, height: int, punch_through_alpha: bool, expansion: ColorExpansion
) -> Pixels:
    blocks = _blocks(data, width, height, 8)
    colors, four_color = _color_block(blocks, force_four_color=False, expansion=expansion)
    alpha = np.full(blocks.shape[:2] + (16,), 255, dtype=np.int64)
    if punch_through_alpha:
        transparent = ~four_color[..., None] & (_color_indices(blocks) == 3)
        alpha = np.where(transparent, 0, alpha)
    return _assemble(colors, alpha, width, height)


def decode_dxt3(data: bytes, width: int, height: int, expansion: ColorExpansion) -> Pixels:
    blocks = _blocks(data, width, height, 16)
    colors, _ = _color_block(blocks[..., 8:], force_four_color=True, expansion=expansion)
    nibbles = np.empty(blocks.shape[:2] + (16,), dtype=np.int64)
    packed = blocks[..., :8].astype(np.int64)
    nibbles[..., 0::2] = packed & 0x0F  # low nibble is the earlier pixel
    nibbles[..., 1::2] = packed >> 4
    return _assemble(colors, nibbles * 17, width, height)


def decode_dxt5(data: bytes, width: int, height: int, expansion: ColorExpansion) -> Pixels:
    blocks = _blocks(data, width, height, 16)
    colors, _ = _color_block(blocks[..., 8:], force_four_color=True, expansion=expansion)
    return _assemble(colors, _dxt5_alpha(blocks[..., :8]), width, height)


# --- shared steps ----------------------------------------------------------


def _blocks(data: bytes, width: int, height: int, block_size: int) -> NDArray[np.uint8]:
    rows, cols = block_grid(width, height)
    needed = rows * cols * block_size
    if len(data) < needed:
        raise BlpError(f"DXT data is {len(data)} bytes, {width}x{height} needs {needed}")
    flat = np.frombuffer(data, dtype=np.uint8, count=needed)
    return flat.reshape(rows, cols, block_size)


def _color_indices(color_blocks: NDArray[np.uint8]) -> NDArray[np.uint32]:
    """The 16 two-bit palette indices of each block, in pixel order."""
    bits = _le_uint(color_blocks[..., 4:8]).astype(np.uint32)
    return (bits[..., None] >> PIXEL_SHIFTS_2BIT) & np.uint32(3)


def _color_block(
    color_blocks: NDArray[np.uint8], force_four_color: bool, expansion: ColorExpansion
) -> tuple[Ints, NDArray[np.bool_]]:
    """RGB for every pixel, shape (rows, cols, 16, 3), and the per-block 4-colour flag."""
    c0 = _le_uint(color_blocks[..., 0:2])
    c1 = _le_uint(color_blocks[..., 2:4])
    p0 = _expand_565(c0, expansion)
    p1 = _expand_565(c1, expansion)
    four_color = np.ones(c0.shape, dtype=np.bool_) if force_four_color else c0 > c1
    four = four_color[..., None]
    p2 = np.where(four, (2 * p0 + p1) // 3, (p0 + p1) // 2)
    p3 = np.where(four, (p0 + 2 * p1) // 3, 0)
    palette = np.stack([p0, p1, p2, p3], axis=2)  # (rows, cols, 4, 3)
    indices = _color_indices(color_blocks).astype(np.intp)
    colors = np.take_along_axis(palette, indices[..., None], axis=2)
    return colors, four_color


def _expand_565(color: Ints, expansion: ColorExpansion) -> Ints:
    r = (color >> 11) & 0x1F
    g = (color >> 5) & 0x3F
    b = color & 0x1F
    if expansion is ColorExpansion.REPLICATE:
        channels = [(r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2)]
    else:
        channels = [r << 3, g << 2, b << 3]
    return np.stack(channels, axis=-1)


def _dxt5_alpha(alpha_blocks: NDArray[np.uint8]) -> Ints:
    """Interpolated alpha, shape (rows, cols, 16)."""
    a0 = alpha_blocks[..., 0].astype(np.int64)
    a1 = alpha_blocks[..., 1].astype(np.int64)
    bits = _le_uint(alpha_blocks[..., 2:8]).astype(np.uint64)
    codes = ((bits[..., None] >> PIXEL_SHIFTS_3BIT) & 7).astype(np.int64)
    eight = (a0 > a1)[..., None]
    a0e, a1e = a0[..., None], a1[..., None]
    interpolated8 = ((8 - codes) * a0e + (codes - 1) * a1e) // 7
    interpolated6 = ((6 - codes) * a0e + (codes - 1) * a1e) // 5
    six = np.where(codes == 6, 0, np.where(codes == 7, 255, interpolated6))
    alpha = np.where(eight, interpolated8, six)
    alpha = np.where(codes == 0, a0e, alpha)
    return np.where(codes == 1, a1e, alpha)


def _le_uint(byte_columns: NDArray[np.uint8]) -> Ints:
    """Little-endian unsigned value of the last axis (up to 6 bytes), as int64."""
    width = byte_columns.shape[-1]
    assert 1 <= width <= 6
    weights = np.array([1 << (8 * i) for i in range(width)], dtype=np.int64)
    value: Ints = (byte_columns.astype(np.int64) * weights).sum(axis=-1)
    return value


def _assemble(colors: Ints, alpha: Ints, width: int, height: int) -> Pixels:
    """Blocks of 16 pixels -> one (height, width, 4) image."""
    rows, cols = colors.shape[:2]
    rgba = np.concatenate([colors, alpha[..., None]], axis=-1).astype(np.uint8)
    image = rgba.reshape(rows, cols, 4, 4, 4).transpose(0, 2, 1, 3, 4).reshape(rows * 4, cols * 4, 4)
    return np.ascontiguousarray(image[:height, :width])
