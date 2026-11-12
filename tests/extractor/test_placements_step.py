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
    # A dungeon's global WMO sits at offset 0: its MODF position is (0, 0, 0), so the WMO's origin is the
    # world's origin, where Blackfathom's spawns are (x -852..-178), not at the map centre (17066).
    np.testing.assert_allclose(wmo["world"], [0.0, 0.0, 0.0], atol=1e-3)
    # Its world box (MODF) holds the spawns' area and the origin it is placed at.
    low, high = np.array(wmo["bounds"])
    assert np.all(low < high)
    assert low[0] < -852 and high[0] > -178

    kraul = json.loads((output / "razorfenkraulinstance/tiles.json").read_text())
    row, col = kraul["tiles"][0]
    tile = json.loads((output / f"razorfenkraulinstance/{row}_{col}.json").read_text())
    assert tile["wmos"] or tile["doodads"]

    second = placements.run(game_data, tmp_path, OPTIONS, maps=["RazorfenKraulInstance", "Blackfathom"])
    assert (second.written, second.unchanged) == (0, first.written)


def test_repeated_placements_are_identical(game_data: GameData, tmp_path: Path) -> None:
    """A placement near a tile edge is listed by every tile it overlaps, always the same."""
    result = placements.run(game_data, tmp_path, OPTIONS, maps=["Shadowfang"])
    seen: dict[tuple[str, int], object] = {}
    repeated = 0
    for path in (tmp_path / result.path / "shadowfang").glob("*_*.json"):
        document = json.loads(path.read_text())
        for kind in ("wmos", "doodads"):
            for entry in document[kind]:
                key = (kind, entry["unique_id"])
                signature = (entry["model"], entry["translation"], entry["rotation"], entry["scale"])
                if key in seen:
                    repeated += 1
                    assert seen[key] == signature
                seen[key] = signature
    assert repeated > 0
