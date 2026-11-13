#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""KTX2 round trips, and real 0.5.3 textures as GPU levels (libs/blp/levels.py)."""

import struct

import pytest

from libs.blp.decoder import decode
from libs.blp.header import parse_header
from libs.blp.levels import gpu_levels
from libs.ktx2.ktx2 import IDENTIFIER, GpuFormat, Ktx2Error, level_bytes, read_ktx2, write_ktx2
from libs.mpq.game_data import GameData


def test_round_trip_keeps_levels_and_aligns_them() -> None:
    levels = [
        bytes([index]) * level_bytes(GpuFormat.BC2, max(1, 8 >> index), max(1, 4 >> index))
        for index in range(4)
    ]
    data = write_ktx2(GpuFormat.BC2, 8, 4, levels)
    assert data.startswith(IDENTIFIER)
    image = read_ktx2(data)
    assert (image.fmt, image.width, image.height, list(image.levels)) == (GpuFormat.BC2, 8, 4, levels)
    count = struct.unpack_from("<I", data, 12 + 28)[0]
    offsets = [struct.unpack_from("<Q", data, 80 + 24 * index)[0] for index in range(count)]
    assert all(offset % 16 == 0 for offset in offsets)  # BC2 blocks are 16 bytes
    assert offsets == sorted(offsets, reverse=True)  # smallest level first in the file


def test_wrong_level_size_is_refused() -> None:
    with pytest.raises(Ktx2Error):
        write_ktx2(GpuFormat.RGBA8, 4, 4, [b"\0" * 60])


def _first(game: GameData, wanted_encoding: int) -> str:
    for name in game.names():
        if name.lower().startswith(("creature\\", "world\\", "item\\")) and name.lower().endswith(".blp"):
            if parse_header(game.read(name)).encoding == wanted_encoding:
                return name
    raise AssertionError("no such texture")


def test_dxt_texture_keeps_its_blocks(game_data: GameData) -> None:
    name = _first(game_data, 2)
    data = game_data.read(name)
    header = parse_header(data)
    fmt, width, height, levels = gpu_levels(data)
    assert fmt in (GpuFormat.BC1, GpuFormat.BC1A, GpuFormat.BC2)
    assert (width, height) == (header.width, header.height)
    assert levels[0] == data[header.mip_offsets[0] : header.mip_offsets[0] + len(levels[0])]
    assert len(levels) == max(width, height).bit_length()


def test_palette_texture_level_zero_matches_the_png_decode(game_data: GameData) -> None:
    name = _first(game_data, 1)
    data = game_data.read(name)
    fmt, width, height, levels = gpu_levels(data)
    assert fmt is GpuFormat.RGBA8
    assert levels[0] == decode(data).rgba.tobytes()
    assert len(levels[-1]) == 4  # down to 1 x 1
