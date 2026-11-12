#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""BLP2 decoding on hand-built data: known answers, then random data vs Pillow."""

import io
import struct

import numpy as np
import pytest
from numpy.typing import NDArray
from PIL import Image

from libs.blp.decoder import decode
from libs.blp.dxt import ColorExpansion
from libs.blp.header import BlpError
from tests.libs.blp.blp_builder import build_blp2

SHIFT = ColorExpansion.SHIFT
DXT = 2


def pillow_rgba(data: bytes) -> NDArray[np.uint8]:
    with Image.open(io.BytesIO(data)) as image:
        return np.asarray(image.convert("RGBA"))


# --- known answers ---------------------------------------------------------


def test_dxt1_four_color_block_replicates_565() -> None:
    # c0 white, c1 black, indices: pixel 0 -> 0, 1 -> 1, 2 -> 2, 3 -> 3, rest 0
    block = struct.pack("<HHI", 0xFFFF, 0x0000, 0b11100100)
    rgba = decode(build_blp2(DXT, 0, 0, 4, 4, block)).rgba
    assert rgba[0, 0].tolist() == [255, 255, 255, 255]
    assert rgba[0, 1].tolist() == [0, 0, 0, 255]
    assert rgba[0, 2].tolist() == [170, 170, 170, 255]  # (2*255 + 0) // 3
    assert rgba[0, 3].tolist() == [85, 85, 85, 255]
    shifted = decode(build_blp2(DXT, 0, 0, 4, 4, block), SHIFT).rgba
    assert shifted[0, 0].tolist() == [248, 252, 248, 255]


def test_dxt1_three_color_block_is_transparent_only_with_alpha() -> None:
    block = struct.pack("<HHI", 0x0000, 0xFFFF, 0b11)  # c0 <= c1, pixel 0 -> index 3
    opaque = decode(build_blp2(DXT, 0, 0, 4, 4, block)).rgba
    assert opaque[0, 0].tolist() == [0, 0, 0, 255]
    punched = decode(build_blp2(DXT, 1, 0, 4, 4, block)).rgba
    assert punched[0, 0].tolist() == [0, 0, 0, 0]
    assert punched[0, 1].tolist() == [0, 0, 0, 255]  # index 0 = c0 = black, opaque


def test_dxt3_nibble_order() -> None:
    alpha = bytes([0x21]) + bytes(7)  # pixel 0 -> 1, pixel 1 -> 2
    block = alpha + struct.pack("<HHI", 0xFFFF, 0, 0)
    rgba = decode(build_blp2(DXT, 8, 1, 4, 4, block)).rgba
    assert rgba[0, 0, 3] == 17 and rgba[0, 1, 3] == 34 and rgba[0, 2, 3] == 0


def test_dxt5_both_alpha_modes() -> None:
    codes = [0, 1, 2, 6, 7] + [0] * 11
    bits = sum(code << (3 * i) for i, code in enumerate(codes)).to_bytes(6, "little")
    color = struct.pack("<HHI", 0xFFFF, 0, 0)
    eight = decode(build_blp2(DXT, 8, 7, 4, 4, bytes([200, 60]) + bits + color)).rgba[0, :, 3]
    assert eight.tolist() == [200, 60, (6 * 200 + 1 * 60) // 7, (2 * 200 + 5 * 60) // 7]
    six = decode(build_blp2(DXT, 8, 7, 4, 4, bytes([60, 200]) + bits + color)).rgba
    assert six[0, :, 3].tolist() == [60, 200, (4 * 60 + 1 * 200) // 5, 0]
    assert six[1, 0, 3] == 255  # pixel 4 has code 7


def test_odd_size_is_cropped() -> None:
    blocks = struct.pack("<HHI", 0xFFFF, 0, 0) * 4  # 2 x 2 blocks for 6 x 5 pixels
    rgba = decode(build_blp2(DXT, 0, 0, 6, 5, blocks)).rgba
    assert rgba.shape == (5, 6, 4)


def test_palette_alpha_planes() -> None:
    palette = bytes([10, 20, 30, 99]) + bytes(1020)  # BGRA; the 99 must be ignored
    indices = bytes(8)
    one_bit = decode(build_blp2(1, 1, 8, 4, 2, indices + bytes([0b00000101]), palette)).rgba
    assert one_bit[0, 0].tolist() == [30, 20, 10, 255]
    assert one_bit[0, :, 3].tolist() == [255, 0, 255, 0]
    eight_bit = decode(build_blp2(1, 8, 2, 4, 2, indices + bytes(range(8)), palette)).rgba
    assert eight_bit[1, :, 3].tolist() == [4, 5, 6, 7]
    no_alpha = decode(build_blp2(1, 0, 4, 4, 2, indices, palette)).rgba
    assert set(no_alpha[..., 3].ravel().tolist()) == {255}


def test_raw_bgra() -> None:
    rgba = decode(build_blp2(3, 8, 0, 1, 1, bytes([1, 2, 3, 4]))).rgba
    assert rgba[0, 0].tolist() == [3, 2, 1, 4]


def test_errors() -> None:
    with pytest.raises(BlpError, match="not a BLP2"):
        decode(b"BLP1" + bytes(200))
    empty = bytearray(build_blp2(DXT, 0, 0, 4, 4, bytes(8)))
    empty[20:24] = bytes(4)  # mip 0 offset = 0, like the one empty 0.5.3 texture
    with pytest.raises(BlpError, match="no mip level 0"):
        decode(bytes(empty))
    with pytest.raises(BlpError, match="expected at least"):
        decode(build_blp2(DXT, 0, 0, 8, 8, bytes(8)))
    with pytest.raises(BlpError, match="unknown DXT"):
        decode(build_blp2(DXT, 8, 3, 4, 4, bytes(16)))
    with pytest.raises(BlpError, match="alpha depth"):
        decode(build_blp2(1, 4, 8, 4, 4, bytes(24)))


# --- random data vs Pillow --------------------------------------------------


@pytest.mark.parametrize(
    ("alpha_depth", "alpha_encoding", "block_size"),
    [(0, 0, 8), (1, 0, 8), (8, 1, 16), (8, 7, 16)],
    ids=["dxt1", "dxt1-alpha", "dxt3", "dxt5"],
)
def test_random_dxt_matches_pillow(alpha_depth: int, alpha_encoding: int, block_size: int) -> None:
    rng = np.random.default_rng(53)
    width, height = 64, 32
    mip = rng.integers(0, 256, size=(width // 4) * (height // 4) * block_size, dtype=np.uint8).tobytes()
    data = build_blp2(DXT, alpha_depth, alpha_encoding, width, height, mip)
    ours = decode(data, SHIFT).rgba
    np.testing.assert_array_equal(ours, pillow_rgba(data))
