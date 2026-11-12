#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The lights step: terrain maps at the map centre, dungeons at offset 0."""

import json
from pathlib import Path

from extractor.options import ExtractOptions
from extractor.steps import lights
from libs.mpq.game_data import GameData


def test_maps(game_data: GameData, tmp_path: Path) -> None:
    options = ExtractOptions(workers=1, png_compress_level=6)
    result = lights.run(game_data, tmp_path, options, maps=["Shadowfang", "Monastery", "UnderMine"])
    assert result.written == 2 and any("UnderMine" in warning for warning in result.warnings)
    output = tmp_path / result.path
    shadowfang = json.loads((output / "shadowfang.json").read_text())
    monastery = json.loads((output / "monastery.json").read_text())
    assert not shadowfang["dungeon"] and monastery["dungeon"]
    assert len(shadowfang["bands"]) == 18 and shadowfang["lights"][0]["global"]
    # Monastery's area lights are copies from Deadmines ("WestFallDeadmines"). With a dungeon's offset 0
    # they land far from the instance at the origin, so only the global light applies there, as in the
    # client. With the map-centre offset the same light lies over the Deadmines entrance.
    area = monastery["lights"][1]
    assert area["name"] == "WestFallDeadmines"
    assert area["position"][:2] == [-17312.0, -17600.0] or abs(area["position"][0] + 17312) < 1
    normal = shadowfang["lights"][0]["variants"]["normal"]
    assert normal["bands"][0] and normal["fog"]
    again = lights.run(game_data, tmp_path, options, maps=["Shadowfang", "Monastery", "UnderMine"])
    assert (again.written, again.unchanged) == (0, 2)
