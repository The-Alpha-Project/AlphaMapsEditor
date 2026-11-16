#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The minimap step on a small real map: pyramid, transparency, incremental reruns."""

import json
from pathlib import Path

import numpy as np
from PIL import Image

from extractor.options import ExtractOptions
from extractor.steps import minimap
from libs.minimap.translate import parse_translate
from libs.mpq.game_data import GameData

SMALL_MAP = "razorfenkraulinstance"  # 6 tiles, named RazorfenKraul in md5translate.txt


def test_pyramid_and_rerun(game_data: GameData, tmp_path: Path) -> None:
    options = ExtractOptions(workers=2, png_compress_level=1)
    first = minimap.run(game_data, tmp_path, options, maps=[SMALL_MAP])
    assert first.skipped == []
    output = tmp_path / first.path

    document = json.loads((output / "maps.json").read_text())
    assert document["native_zoom"] == 6 and document["yards_per_pixel"] * 256 == document["x_max"] / 32
    (entry,) = document["maps"]
    assert (entry["key"], entry["directory"], len(entry["tiles"])) == (SMALL_MAP, "RazorfenKraul", 6)
    assert len(list((output / SMALL_MAP / "6").iterdir())) == 6
    assert [path.name for path in (output / SMALL_MAP / "0").iterdir()] == ["0_0.png"]

    row, col = entry["tiles"][0]
    parent = output / SMALL_MAP / "5" / f"{col // 2}_{row // 2}.png"
    child = output / SMALL_MAP / "6" / f"{col}_{row}.png"
    with Image.open(parent) as parent_image, Image.open(child) as child_image:
        quadrant = ((col % 2) * 128, (row % 2) * 128)
        box = (*quadrant, quadrant[0] + 128, quadrant[1] + 128)
        expected = np.asarray(child_image.convert("RGBA").reduce(2))
        np.testing.assert_array_equal(np.asarray(parent_image.convert("RGBA").crop(box)), expected)
    with Image.open(output / SMALL_MAP / "0" / "0_0.png") as whole:
        assert whole.mode == "RGBA"  # six tiles cannot cover the whole map

    second = minimap.run(game_data, tmp_path, options, maps=[SMALL_MAP])
    assert (second.written, second.unchanged) == (0, first.written)


def test_unmatched_directories_are_warnings(game_data: GameData) -> None:
    tiles = parse_translate(game_data.read(minimap.TRANSLATE).decode("latin-1")).tiles
    by_map, warnings = minimap.match_directories(game_data, tiles, None)
    assert "razorfendowns" in by_map and "azeroth" in by_map
    assert warnings == ["minimap directory WailingCavernsInstance (1 tiles) matches no map"]


def test_a_flat_grey_top_row_is_mended_and_grey_terrain_is_not() -> None:
    water = np.zeros((256, 256, 3), np.uint8)
    water[:] = (25, 117, 143)
    striped = water.copy()
    striped[0] = (127, 127, 127)
    striped[0, :10] = (124, 128, 126)
    assert (minimap.mend_grey_top_row(striped)[0] == (25, 117, 143)).all()
    noisy = water.copy()
    noisy[0] = (127, 127, 127)
    noisy[0, ::5] = (140, 125, 120)
    noisy[0, 200:240] = water[1, 200:240]
    assert (minimap.mend_grey_top_row(noisy)[0] == (25, 117, 143)).all()
    stone = np.full((256, 256, 3), 127, np.uint8)
    assert minimap.mend_grey_top_row(stone) is stone
    assert minimap.mend_grey_top_row(water) is water
