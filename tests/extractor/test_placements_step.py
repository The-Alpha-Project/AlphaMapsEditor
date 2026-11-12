#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The placements step on two small real maps."""

import json
from pathlib import Path

import numpy as np

from extractor.options import ExtractOptions
from extractor.steps import placements
from libs.gltf.axes import to_gltf
from libs.mpq.game_data import GameData

OPTIONS = ExtractOptions(workers=2, png_compress_level=6)


def test_tiles_global_and_rerun(game_data: GameData, tmp_path: Path) -> None:
    first = placements.run(game_data, tmp_path, OPTIONS, maps=["RazorfenKraulInstance", "Blackfathom"])
    output = tmp_path / first.path
    blackfathom = json.loads((output / "blackfathom/tiles.json").read_text())
    assert blackfathom == {"map": "blackfathom", "tiles": [], "global": True}
    (wmo,) = json.loads((output / "blackfathom/global.json").read_text())["wmos"]
    assert wmo["model"] == "world/wmo/dungeon/kl_blackfathom/blackfathom_instance.glb" and wmo["exists"]
    np.testing.assert_allclose(wmo["translation"], to_gltf(np.array([wmo["world"]]))[0], atol=1e-3)
    assert abs(np.linalg.norm(wmo["rotation"]) - 1) < 1e-6

    kraul = json.loads((output / "razorfenkraulinstance/tiles.json").read_text())
    row, col = kraul["tiles"][0]
    tile = json.loads((output / f"razorfenkraulinstance/{row}_{col}.json").read_text())
    assert tile["wmos"] or tile["doodads"]

    second = placements.run(game_data, tmp_path, OPTIONS, maps=["RazorfenKraulInstance", "Blackfathom"])
    assert (second.written, second.unchanged) == (0, first.written)
