#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The issues step: WMOs no map places, terrain holes with no building over them."""

import json
from pathlib import Path

from extractor.options import ExtractOptions
from extractor.steps import issues
from libs.mpq.game_data import GameData


def test_blackrock(game_data: GameData, tmp_path: Path) -> None:
    options = ExtractOptions(workers=1, png_compress_level=6)
    result = issues.run(game_data, tmp_path, options, maps=["Azeroth"])
    assert result.written == 1
    document = json.loads((tmp_path / result.path / issues.OUTPUT).read_text())
    never = {case["model"]: case for case in document["wmo_never_placed"]}
    # The mountain with the Molten Span ships but is never placed; its small neighbour Blackrock2 is.
    assert never["world/wmo/dungeon/az_blackrock/blackrock.glb"]["groups"] == 76
    assert "world/wmo/dungeon/az_blackrock/blackrock2.glb" not in never
    assert "world/wmo/azeroth/buildings/goldshireinn/goldshireinn.glb" not in never
    holes = document["terrain_hole_without_building"]
    assert {case["map"] for case in holes} == {"azeroth"}
    # The Blackrock Mountain doorway: holes cut for the mountain's entrance, nothing behind them.
    doorway = [case for case in holes if case["tile"] == [45, 34]]
    assert {tuple(case["chunk"]) for case in doorway} == {(0, 13), (1, 13)}
    assert all(case["blocks"] <= case["of"] for case in holes)
    again = issues.run(game_data, tmp_path, options, maps=["Azeroth"])
    assert (again.written, again.unchanged) == (0, 1)
