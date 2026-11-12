#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""WMO minimaps: assembled group images, their placement, and the orientation."""

import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

from extractor.options import ExtractOptions
from extractor.steps import wmo_minimaps
from libs.minimap.translate import parse_translate, wmo_tiles
from libs.mpq.game_data import GameData
from libs.wmo.wmo import Wmo, read_wmo

RAZORFEN = "World\\wmo\\Dungeon\\KL_Razorfen\\RazorfenDowns_instance.wmo"
INN = "World\\wmo\\Azeroth\\Buildings\\GoldshireInn\\GoldshireInn.wmo"


def test_step(game_data: GameData, tmp_path: Path) -> None:
    options = ExtractOptions(workers=2, png_compress_level=1)
    first = wmo_minimaps.run(game_data, tmp_path, options, only=[RAZORFEN, INN])
    assert first.written == 2
    index = json.loads((tmp_path / first.path / "index.json").read_text())
    assert index["pixels_per_yard"] == 2.0
    razorfen = index["wmos"]["world/wmo/dungeon/kl_razorfen/razorfendowns_instance.glb"]
    group = razorfen["groups"]["12"]  # 2 x 3 tiles
    with Image.open(tmp_path / first.path / group["image"]) as image:
        assert image.mode == "RGBA" and image.size == (group["width"], group["height"])
    second = wmo_minimaps.run(game_data, tmp_path, options, only=[RAZORFEN, INN])
    assert (second.written, second.unchanged) == (0, 2)


def test_orientation_matches_the_floor(game_data: GameData) -> None:
    """Tile y runs up and each tile sits at its cell's bottom-left: every group's floor then lies
    inside its image (99-100 % in RazorfenDowns), far more than with the image upside down."""
    translation = parse_translate(game_data.read("textures\\Minimap\\md5translate.txt").decode("latin-1"))
    tiles = wmo_tiles(translation)[RAZORFEN]
    wmo = read_wmo(game_data.read(RAZORFEN))
    covered = flipped = total = 0
    for index in sorted({tile.group for tile in tiles}):
        image = wmo_minimaps.assemble([tile for tile in tiles if tile.group == index], game_data.read)
        floor = _floor_mask(wmo, index, image.shape[1], image.shape[0])
        drawn = image[..., 3] > 127
        assert (floor & drawn).sum() / floor.sum() > 0.95, index
        covered += int((floor & drawn).sum())
        flipped += int((floor & drawn[::-1]).sum())
        total += int(floor.sum())
    assert covered / total > 0.98 and flipped / total < covered / total - 0.2


def _floor_mask(wmo: Wmo, index: int, width: int, height: int) -> np.ndarray:
    """Upward-facing triangles of a group, at 2 px per yard with y up."""
    group, bounds = wmo.groups[index], wmo.root.groups[index].bounds
    canvas = Image.new("L", (width, height), 0)
    draw = ImageDraw.Draw(canvas)
    for batch in group.batches:
        for triangle in group.indices[batch.start : batch.start + batch.count].reshape(-1, 3):
            if group.normals[triangle, 2].mean() > 0.7:
                corners = group.positions[triangle].astype(float)
                columns = (corners[:, 0] - bounds[0]) * 2
                rows = height - (corners[:, 1] - bounds[1]) * 2
                draw.polygon(list(zip(columns, rows, strict=True)), fill=255)
    return np.asarray(canvas) > 0
