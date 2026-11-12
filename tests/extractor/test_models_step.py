#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The models step on a few real WMOs: GLB contents, skips, and rebuilds when textures move."""

import json
from pathlib import Path

import pytest

from extractor.models.paths import model_relative, texture_uri
from extractor.options import ExtractOptions
from extractor.steps import models, textures
from libs.gltf.glb import decode_glb
from libs.mpq.game_data import GameData

INN = "World\\wmo\\Azeroth\\Buildings\\GoldshireInn\\GoldshireInn.wmo"
BROKEN = "World\\wmo\\Azeroth\\Buildings\\OilPlatform\\OilPlatform.wmo"
SAMPLE = [INN, BROKEN, "World\\wmo\\Azeroth\\Buildings\\GoldshireBlacksmith\\goldshireblacksmith.wmo"]
KOBOLD = "Creature\\Kobold\\Kobold.mdx"
PLAQUE = "World\\Generic\\PassiveDoodads\\Plaque\\PlaqueBronze01.mdx"
OPTIONS = ExtractOptions(workers=2, png_compress_level=6)


def test_paths() -> None:
    assert model_relative(INN) == "world/wmo/azeroth/buildings/goldshireinn/goldshireinn.glb"
    assert model_relative("WORLD\\X\\Tree.MDL") == "world/x/tree.glb"
    uri = texture_uri("world/wmo/a b/c.glb", "Dungeons\\Textures\\X Y.blp", "models/v1", "textures/v1")
    assert uri == "../../../../../textures/v1/dungeons/textures/x%20y.png"  # up from models/v1/world/wmo/a b


def test_build_skip_and_rerun(game_data: GameData, tmp_path: Path) -> None:
    first = models.run(game_data, tmp_path, OPTIONS, names=SAMPLE)
    assert (first.written, [item.name for item in first.skipped]) == (2, [BROKEN])
    output = tmp_path / first.path
    document, _ = decode_glb((output / model_relative(INN)).read_bytes())
    groups = document["nodes"][document["scenes"][0]["nodes"][0]]["children"]
    assert len(groups) == 12
    extras = document["scenes"][0]["extras"]
    assert extras["doodad_sets"][0]["name"] == "Set_$DefaultGlobal" and extras["doodads"]
    assert all(doodad["model"].endswith(".glb") for doodad in extras["doodads"])
    uris = [image["uri"] for image in document["images"]]
    assert all(uri.startswith("../") and f"textures/v{textures.VERSION}/" in uri for uri in uris)
    index = json.loads((output / "index.json").read_text())["models"]
    assert set(index) == {model_relative(SAMPLE[0]), model_relative(SAMPLE[2])}

    second = models.run(game_data, tmp_path, OPTIONS, names=SAMPLE)
    assert (second.written, second.unchanged, len(second.skipped)) == (0, 2, 1)


def test_new_textures_version_rebuilds_every_model(
    game_data: GameData, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    sample = [INN]
    models.run(game_data, tmp_path, OPTIONS, names=sample)
    monkeypatch.setattr(textures, "VERSION", textures.VERSION + 1)
    rebuilt = models.run(game_data, tmp_path, OPTIONS, names=sample)
    assert (rebuilt.written, rebuilt.unchanged) == (1, 0)
    document, _ = decode_glb((tmp_path / rebuilt.path / model_relative(INN)).read_bytes())
    assert all(f"textures/v{textures.VERSION}/" in image["uri"] for image in document["images"])


def test_mdx_models(game_data: GameData, tmp_path: Path) -> None:
    result = models.run(game_data, tmp_path, OPTIONS, names=[KOBOLD, PLAQUE])
    assert (result.written, result.skipped) == (2, [])
    kobold, _ = decode_glb((tmp_path / result.path / model_relative(KOBOLD)).read_bytes())
    root = kobold["nodes"][kobold["scenes"][0]["nodes"][0]]
    assert root["name"] == "mdx" and root["children"]
    skin = [
        material for material in kobold["materials"] if material.get("extras", {}).get("replaceable") == 11
    ]
    assert skin and "baseColorTexture" not in skin[0]["pbrMetallicRoughness"]  # filled in per display
    assert "BONE" in kobold["scenes"][0]["extras"]["raw_chunks"]
    plaque, _ = decode_glb((tmp_path / result.path / model_relative(PLAQUE)).read_bytes())
    additive = [
        material for material in plaque["materials"] if material.get("extras", {}).get("blend") == "add"
    ]
    assert additive and all(material["alphaMode"] == "BLEND" for material in additive)


def test_wmo_liquid_node(game_data: GameData, tmp_path: Path) -> None:
    moonwell = "World\\wmo\\Kalimdor\\Buildings\\NightElfMoonWell\\NightElfMoonWell.wmo"
    result = models.run(game_data, tmp_path, OPTIONS, names=[moonwell])
    document, _ = decode_glb((tmp_path / result.path / model_relative(moonwell)).read_bytes())
    liquids = [node for node in document["nodes"] if node.get("extras", {}).get("liquid")]
    assert [node["extras"]["liquid"] for node in liquids] == ["water"]
    material = document["materials"][document["meshes"][liquids[0]["mesh"]]["primitives"][0]["material"]]
    assert material["alphaMode"] == "BLEND" and material["extras"]["liquid"] == "water"


def test_wmo_lighting_extras(game_data: GameData, tmp_path: Path) -> None:
    """Interior = no exterior flag 0x08; the scene carries MOHD's ambient colour for the client."""
    result = models.run(game_data, tmp_path, OPTIONS, names=[INN])
    document, _ = decode_glb((tmp_path / result.path / model_relative(INN)).read_bytes())
    assert len(document["scenes"][0]["extras"]["ambient"]) == 4
    groups = [node["extras"] for node in document["nodes"] if "baked_light" in node.get("extras", {})]
    assert any(extras["interior"] and extras["baked_light"] for extras in groups)
    assert all(not extras["baked_light"] for extras in groups if not extras["interior"])
