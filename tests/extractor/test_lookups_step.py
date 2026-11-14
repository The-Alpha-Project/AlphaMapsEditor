#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Display lookups from the real DBC tables."""

import json
from pathlib import Path

from extractor.options import ExtractOptions
from extractor.steps import lookups, models
from libs.dbc.reader import DbcFile
from libs.mpq.game_data import GameData


def test_displays_and_rerun(game_data: GameData, tmp_path: Path) -> None:
    options = ExtractOptions(workers=1, png_compress_level=6)
    first = lookups.run(game_data, tmp_path, options)
    output = tmp_path / first.path
    creatures = json.loads((output / "creature_displays.json").read_text())
    assert (
        creatures["models_dir"] == f"models/v{models.VERSION}" and creatures["textures_dir"] == "textures/v1"
    )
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
    assert (second.written, second.unchanged, second.warnings) == (0, len(lookups.OUTPUTS), first.warnings)


def test_humanoid_geosets_follow_the_client(game_data: GameData) -> None:
    """Goldshire NPCs, checked by rendering them (docs/FORMAT_053.md, Humanoida NPC)."""
    documents, _warnings = lookups.build_lookups(game_data)
    displays = documents["creature_displays.json"]["displays"]  # type: ignore[index]
    farley = displays["1291"]["humanoid"]  # Innkeeper Farley: hair style 9, pants and boots
    assert farley["geosets"] == [0, 9, 101, 201, 301, 401, 502, 702, 801, 1001, 1101, 1201, 1301, 1401]
    assert farley["hair_texture"] == "character/human/hair01_07.png"
    guard = displays["3258"]["humanoid"]  # Stormwind Guard: the helmet hides the hair, leaving the scalp
    assert guard["geosets"] == [0, 1, 101, 201, 301, 402, 502, 702, 1202, 1301]
    josetta = displays["1295"]["humanoid"]  # Priestess Josetta: a robe instead of pants
    assert 1302 in josetta["geosets"] and 1301 not in josetta["geosets"]
    argus = displays["1288"]["humanoid"]  # Smith Argus: beard and moustache
    assert {102, 302} <= set(argus["geosets"])


def test_worn_items_and_attachment_points(game_data: GameData) -> None:
    """The Stormwind Guard's helmet and shoulders, and where HumanMale holds them (extractor/items.py)."""
    documents, _warnings = lookups.build_lookups(game_data)
    creatures = documents["creature_displays.json"]
    guard = creatures["displays"]["3258"]["humanoid"]  # type: ignore[index]
    assert [(worn["attachment"], worn["model"]) for worn in guard["equipment"]] == [
        (11, "item/objectcomponents/head/helm_plate_b_01stormwind_hum.glb"),  # named for human male
        (6, "item/objectcomponents/shoulder/lshoulder_plate_b_01.glb"),
        (5, "item/objectcomponents/shoulder/rshoulder_plate_b_01.glb"),
    ]
    points = creatures["attachments"]["character/human/male/humanmale.glb"]  # type: ignore[index]
    assert points["11"] == [-0.0, 2.0272, -0.052]  # _Helm, glTF axes: 2 yards up, a little forward
    assert points["1"][0] > 0 > points["2"][0]  # right hand on +x (east when facing north), left on -x
    assert {"0", "1", "2", "5", "6", "11", "26", "27", "28", "30", "31", "32", "33"} <= set(points)
    weapons = documents["item_displays.json"]["displays"]  # type: ignore[index]
    assert weapons["453"]["models"][0] == "item/objectcomponents/weapon/axe_1h_flint_a_01.glb"


def test_emotes(game_data: GameData) -> None:
    """Emotes.dbc joined with EmoteAnims: what an emote state plays in 0.5.3."""

    def table(name: str) -> DbcFile:
        return DbcFile.parse(game_data.read(f"DBFilesClient\\{name}.dbc"))

    found = lookups.emotes(table("Emotes"), table("EmoteAnims"))
    assert found["28"]["animation"] == "EmoteWork"
    assert found["69"]["animation"] == "UseStandingLoop"
    assert found["13"]["flags"] == 25090  # 0x2 among them: never played as an emote state
    assert "233" not in found
