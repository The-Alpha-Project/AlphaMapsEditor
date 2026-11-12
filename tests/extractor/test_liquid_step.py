#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The liquid step on a small real map: files only for tiles with liquid, incremental reruns."""

import json
from pathlib import Path

from extractor.options import ExtractOptions
from extractor.steps import liquid
from libs.mpq.game_data import GameData
from libs.terrain.liquid import decode_liquid

SMALL_MAP = "Shadowfang"  # 25 tiles, 21 with liquid


def test_bake_and_rerun(game_data: GameData, tmp_path: Path) -> None:
    options = ExtractOptions(workers=2, png_compress_level=6)
    first = liquid.run(game_data, tmp_path, options, maps=[SMALL_MAP])
    output = tmp_path / first.path
    tiles = json.loads((output / "shadowfang/tiles.json").read_text())["tiles"]
    assert len(tiles) == 21 and first.written == 22  # 21 tiles and the index
    row, col, kinds = tiles[0]
    assert set(kinds) <= {"river", "ocean"}
    decoded = decode_liquid((output / f"shadowfang/{row}_{col}.liquid").read_bytes())
    assert [mesh.kind for mesh in decoded[3]] == [{"river": 0x04, "ocean": 0x08}[kind] for kind in kinds]
    maps = json.loads((output / "maps.json").read_text())["maps"]
    assert maps == [{"key": "shadowfang", "tiles": 21}]

    second = liquid.run(game_data, tmp_path, options, maps=[SMALL_MAP])
    assert (second.written, second.unchanged) == (0, 22)

    (output / f"shadowfang/{row}_{col}.liquid").unlink()
    third = liquid.run(game_data, tmp_path, options, maps=[SMALL_MAP])
    assert third.written == 22  # a missing output redoes the map
