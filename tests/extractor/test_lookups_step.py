#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Display lookups from the real DBC tables."""

import json
from pathlib import Path

from extractor.options import ExtractOptions
from extractor.steps import lookups
from libs.mpq.game_data import GameData


def test_displays_and_rerun(game_data: GameData, tmp_path: Path) -> None:
    options = ExtractOptions(workers=1, png_compress_level=6)
    first = lookups.run(game_data, tmp_path, options)
    output = tmp_path / first.path
    creatures = json.loads((output / "creature_displays.json").read_text())
    assert creatures["models_dir"] == "models/v1" and creatures["textures_dir"] == "textures/v1"
    whelp = creatures["displays"]["6"]
    assert whelp["model"] == "creature/dragonwhelp/dragonwhelp.glb"
    assert (
        whelp["textures"][0] == "creature/dragonwhelp/dragonwhelpskinblack.png" and whelp["humanoid"] is None
    )
    humanoids = [entry for entry in creatures["displays"].values() if entry["humanoid"]]
    others = {entry["model"] for entry in humanoids if not entry["model"].startswith("character/")}
    assert len(humanoids) == 2153 and others == {"creature/humanmalewarriorheavy/humanmalewarriorheavy.glb"}
    assert all(entry["humanoid"]["baked"].startswith("textures/bakednpctextures/") for entry in humanoids)
    assert creatures["displays"]["1644"]["humanoid"] is None
    assert any("humanoid display 1644" in warning for warning in first.warnings)
    gameobjects = json.loads((output / "gameobject_displays.json").read_text())["displays"]
    assert gameobjects["23"]["model"] is None and gameobjects["1"]["model"].endswith("chest02.glb")

    second = lookups.run(game_data, tmp_path, options)
    assert (second.written, second.unchanged, second.warnings) == (0, 4, first.warnings)
