#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The models step on a few real WMOs: GLB contents, skips, and rebuilds when textures move."""

import json
from pathlib import Path

import pytest
from PIL import Image

from extractor.models.paths import model_relative, texture_uri
from extractor.models.wmo import _doodad_lighting
from extractor.options import ExtractOptions
from extractor.steps import models, textures
from libs.gltf.glb import decode_glb
from libs.mpq.game_data import GameData
from libs.wmo.wmo import read_wmo

INN = "World\\wmo\\Azeroth\\Buildings\\GoldshireInn\\GoldshireInn.wmo"
STORMWIND = "World\\wmo\\Azeroth\\Buildings\\Stormwind\\Stormwind.wmo"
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
    """Interior = neither 0x08 nor 0x40 (the client's flags & 0x48); the scene carries MOHD's ambient."""
    result = models.run(game_data, tmp_path, OPTIONS, names=[INN])
    document, _ = decode_glb((tmp_path / result.path / model_relative(INN)).read_bytes())
    assert len(document["scenes"][0]["extras"]["ambient"]) == 4
    groups = [node["extras"] for node in document["nodes"] if "baked_light" in node.get("extras", {})]
    assert all(extras["interior"] == (not extras["flags"] & 0x48) for extras in groups)
    assert any(extras["interior"] and extras["baked_light"] for extras in groups)
    assert all(not extras["baked_light"] for extras in groups if not extras["interior"])


def test_wmo_light_maps(game_data: GameData, tmp_path: Path) -> None:
    """Interior batches: light-map uv and a PNG next to the GLB; exterior batches neither."""
    result = models.run(game_data, tmp_path, OPTIONS, names=[INN])
    glb = tmp_path / result.path / model_relative(INN)
    document, _ = decode_glb(glb.read_bytes())
    lights = {"interior": 0, "exterior": 0}
    for node in document["nodes"]:
        if "mesh" not in node or "baked_light" not in node.get("extras", {}):
            continue
        for primitive in document["meshes"][node["mesh"]]["primitives"]:
            extras = primitive["extras"]
            lights[extras["light"]] += 1
            if not node["extras"]["interior"]:
                assert extras["light"] == "exterior"
            if extras["light"] == "interior":
                assert "TEXCOORD_1" in primitive["attributes"] and "_MOCV" in primitive["attributes"]
                with Image.open(glb.parent / extras["lightmap"]) as image:
                    assert image.size == (256, 256) and image.mode == "RGB"
            else:
                assert "TEXCOORD_1" not in primitive["attributes"] and "lightmap" not in extras
    assert lights["interior"] > 0 and lights["exterior"] > 0


def test_stormwind_groups_are_exterior(game_data: GameData) -> None:
    """93 of Stormwind's 313 groups have 0x40, not 0x08: exterior to the client, interior to the old rule."""
    wmo = read_wmo(game_data.read(STORMWIND))
    flags = [group.flags for group in wmo.groups]
    only_0x40 = sum(1 for value in flags if value & 0x40 and not value & 0x08)
    with_0x08 = sum(1 for value in flags if value & 0x08)
    interior = sum(1 for value in flags if not value & 0x48)
    assert (len(flags), only_0x40, with_0x08, interior) == (313, 93, 4, 216)


def test_wmo_doodads_lit_by_their_groups(game_data: GameData) -> None:
    """The gate statues hang on exterior groups (sun-lit); most of Stormwind's doodads are inside."""
    wmo = read_wmo(game_data.read(STORMWIND))
    lit = _doodad_lighting(wmo)
    assert len(lit) == len(wmo.root.doodads) == 5394  # every doodad is referenced by a group (MODR)
    assert sum(1 for value in lit.values() if value == "interior") == 3970
    names = [doodad.model.lower() for doodad in wmo.root.doodads]
    khadgar = [lit[index] for index, name in enumerate(names) if "statuekhadgar" in name]
    assert sorted(khadgar) == ["exterior", "interior"]  # one at the gate, one inside
