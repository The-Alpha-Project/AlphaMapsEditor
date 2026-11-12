#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""BLP2 decoding of real 0.5.3 textures, compared pixel for pixel with references.

For every variant (encoding, alpha depth, alpha encoding, mip flag) found in
texture.MPQ, the first SAMPLES_PER_VARIANT textures by name are decoded and
checked against:

    DXT      Pillow, exactly, with ColorExpansion.SHIFT (Pillow's 565 rule)
    palette  Pillow for RGB; for alpha a scalar reference ported from
             PyPandariaEmu's decoder, because Pillow takes alpha from the
             palette instead of the alpha plane
"""

import io
from collections import defaultdict

import numpy as np
import pytest
from numpy.typing import NDArray
from PIL import Image

from libs.blp.decoder import decode
from libs.blp.dxt import ColorExpansion
from libs.blp.header import HEADER_SIZE, BlpError, Encoding, parse_header
from libs.mpq.game_data import GameData

SAMPLES_PER_VARIANT = 3
EMPTY_TEXTURE = "textures\\BakedNpcTextures\\311d11f14f5c9fecc06482cee0226e24.blp"
Variant = tuple[int, int, int, int]  # encoding, alpha_depth, alpha_encoding, has_mips

# All 16 variants found in the survey, with the number of textures of each (29 598 in total).
EXPECTED_VARIANTS: dict[Variant, int] = {
    (2, 0, 0, 1): 8054,
    (1, 8, 8, 1): 4887,
    (2, 1, 0, 0): 4709,
    (1, 0, 8, 1): 4066,
    (2, 0, 0, 0): 3346,
    (2, 8, 1, 1): 2256,
    (2, 1, 0, 1): 1105,
    (1, 1, 8, 1): 394,
    (2, 8, 1, 2): 389,
    (2, 0, 0, 2): 359,
    (2, 1, 0, 2): 13,
    (1, 8, 2, 1): 8,
    (1, 0, 2, 1): 8,
    (1, 1, 8, 2): 2,
    (1, 0, 8, 2): 1,
    (1, 1, 4, 1): 1,
}


def texture_variants(game_data: GameData) -> dict[Variant, list[str]]:
    """Group every .blp by header variant; reads only the first sector of each."""
    groups: dict[Variant, list[str]] = defaultdict(list)
    names = sorted(n for n in game_data.names() if n.lower().endswith(".blp"))
    assert len(names) == 29598
    for name in names:
        with game_data.open(name) as blp:
            header = parse_header(blp.read(0, HEADER_SIZE))
        variant = (int(header.encoding), header.alpha_depth, header.alpha_encoding, header.has_mips)
        groups[variant].append(name)
    return groups


@pytest.fixture(scope="module")
def variants(game_data: GameData) -> dict[Variant, list[str]]:
    return texture_variants(game_data)


def test_variant_census(variants: dict[Variant, list[str]]) -> None:
    counts = {variant: len(names) for variant, names in variants.items()}
    assert counts == EXPECTED_VARIANTS


def variant_id(variant: Variant) -> str:
    encoding, alpha_depth, alpha_encoding, has_mips = variant
    return f"enc{encoding}-a{alpha_depth}-ae{alpha_encoding}-m{has_mips}"


@pytest.mark.parametrize("variant", sorted(EXPECTED_VARIANTS), ids=variant_id)
def test_variant_matches_reference(
    game_data: GameData, variants: dict[Variant, list[str]], variant: Variant
) -> None:
    samples = [n for n in variants[variant] if n != EMPTY_TEXTURE][:SAMPLES_PER_VARIANT]
    assert samples
    for name in samples:
        data = game_data.read(name)
        if variant[0] == Encoding.DXT:
            check_dxt(data, name)
        else:
            check_palette(data, name)


def check_dxt(data: bytes, name: str) -> None:
    shifted = decode(data, ColorExpansion.SHIFT).rgba
    np.testing.assert_array_equal(shifted, pillow_rgba(data), err_msg=name)
    replicated = decode(data).rgba
    difference = np.abs(replicated.astype(int) - shifted.astype(int))
    assert difference[..., :3].max() <= 7, name  # replication adds at most the dropped low bits
    np.testing.assert_array_equal(replicated[..., 3], shifted[..., 3], err_msg=name)


def check_palette(data: bytes, name: str) -> None:
    ours = decode(data).rgba
    np.testing.assert_array_equal(ours[..., :3], pillow_rgba(data)[..., :3], err_msg=name)
    np.testing.assert_array_equal(ours[..., 3], reference_palette_alpha(data), err_msg=name)


def pillow_rgba(data: bytes) -> NDArray[np.uint8]:
    with Image.open(io.BytesIO(data)) as image:
        return np.asarray(image.convert("RGBA"))


def reference_palette_alpha(data: bytes) -> NDArray[np.uint8]:
    """Per-pixel alpha, written as PyPandariaEmu's opacity() does it: one pixel at a time."""
    header = parse_header(data)
    pixels = header.width * header.height
    offset, size = header.mip_offsets[0], header.mip_sizes[0]
    alpha = data[offset + pixels : offset + size]
    out = bytearray(pixels)
    for index in range(pixels):
        if header.alpha_depth == 0:
            out[index] = 255
        elif header.alpha_depth == 8:
            out[index] = alpha[index]
        else:
            out[index] = 255 if alpha[index // 8] & (1 << (index % 8)) else 0
    return np.frombuffer(bytes(out), dtype=np.uint8).reshape(header.height, header.width)


def test_the_one_empty_texture_is_reported(game_data: GameData) -> None:
    """Its header says DXT1 256x256 but no mip level is stored."""
    with pytest.raises(BlpError, match="no mip level 0"):
        decode(game_data.read(EMPTY_TEXTURE))
