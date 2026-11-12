#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The WDL step on a small real map: GLBs placed like the terrain, textured by the minimap."""

import json
from pathlib import Path
from urllib.parse import unquote

import numpy as np

from extractor.options import ExtractOptions
from extractor.steps import minimap, terrain, wdl
from libs.gltf.axes import to_gltf
from libs.gltf.glb import decode_glb
from libs.mpq.game_data import GameData
from libs.wdt.geometry import tile_origin

SMALL_MAP = "RazorfenKraulInstance"


def test_tiles(game_data: GameData, tmp_path: Path) -> None:
    options = ExtractOptions(workers=2, png_compress_level=1)
    terrain.run(game_data, tmp_path, options, maps=[SMALL_MAP])
    minimap.run(game_data, tmp_path, options, maps=[SMALL_MAP.lower()])
    result = wdl.run(game_data, tmp_path, options, maps=[SMALL_MAP])
    output = tmp_path / result.path / SMALL_MAP.lower()
    tiles = json.loads((output / "tiles.json").read_text())["tiles"]
    assert len(tiles) == 6 and all(depth >= 10 and has_minimap for _row, _col, depth, has_minimap in tiles)
    row, col, _depth, _has = tiles[0]
    glb = output / f"{row}_{col}.glb"
    document, _ = decode_glb(glb.read_bytes())
    texture = glb.parent / unquote(document["images"][0]["uri"])
    assert texture.resolve().is_file()  # the URI reaches cache/minimap from cache/wdl
    node = document["nodes"][0]
    origin = tile_origin(row, col)
    np.testing.assert_allclose(node["translation"], to_gltf(np.array([[origin[0], origin[1], 0.0]]))[0])
    assert document["materials"][0]["doubleSided"]
    again = wdl.run(game_data, tmp_path, options, maps=[SMALL_MAP])
    assert (again.written, again.unchanged) == (0, result.written)
