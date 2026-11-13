#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""MDX models from the 0.5.3 client: static geometry, materials, and every chunk kept."""

import numpy as np
import pytest

from libs.mdx.attachments import read_attachments
from libs.mdx.bones import billboard_pivots, read_bones
from libs.mdx.model import MdxError, read_mdx
from libs.mpq.game_data import GameData

KOBOLD = "Creature\\Kobold\\Kobold.mdx"
PLAQUE = "World\\Generic\\PassiveDoodads\\Plaque\\PlaqueBronze01.mdx"


def test_kobold(game_data: GameData) -> None:
    model = read_mdx(game_data.read(KOBOLD))
    assert model.version == 1300 and model.geosets
    assert [(texture.replaceable_id, texture.path) for texture in model.textures] == [
        (11, ""),  # the creature skin, chosen per display
        (0, "PARTICLES\\GLOWBALL.BLP"),
    ]
    geoset = model.geosets[0]
    assert geoset.positions.shape == geoset.normals.shape and geoset.uv_sets[0].shape == (
        len(geoset.positions),
        2,
    )
    assert int(geoset.indices.max()) < len(geoset.positions)
    assert {"GNDX", "MTGC", "MATS", "BIDX", "BWGT"} <= set(geoset.arrays)  # kept for skins later
    # Every top-level chunk is kept raw, so bones and animations can be decoded later.
    assert {"BONE", "SEQS", "PIVT", "GEOS", "MTLS", "TEXS"} <= set(model.chunks)
    lengths = np.linalg.norm(geoset.normals, axis=1)
    assert np.median(lengths) == pytest.approx(1.0, abs=0.01)


def test_additive_layer(game_data: GameData) -> None:
    model = read_mdx(game_data.read(PLAQUE))
    assert 3 in {layer.filter_mode for material in model.materials for layer in material.layers}


def test_not_an_mdx() -> None:
    with pytest.raises(MdxError, match="not an MDX"):
        read_mdx(b"MDLY" + bytes(16))
    with pytest.raises(MdxError):
        read_mdx(b"MDLX" + b"VERS" + (100).to_bytes(4, "little"))


def test_geoset_animations_name_existing_geosets(game_data: GameData) -> None:
    """In 0.5.3 GEOA stores the geoset id second; read that way, every id is valid and unique."""
    checked = 0
    for name in sorted(item for item in game_data.names() if item.lower().endswith(".mdx")):
        model = read_mdx(game_data.read(name))
        ids = [animation.geoset for animation in model.geoset_animations]
        assert all(index < len(model.geosets) for index in ids) and len(set(ids)) == len(ids), name
        checked += len(ids)
    assert checked == 981


def test_lamppost_glow_is_a_billboard(game_data: GameData) -> None:
    """Elwynn's lamp post: the glow quad (geoset 3) hangs on the billboarded bone Plane03."""
    model = read_mdx(game_data.read("World\\Azeroth\\Elwynn\\PassiveDoodads\\LampPost\\LampPost.mdx"))
    bones = read_bones(model)
    assert [(bone.name, bone.flags & 0x08) for bone in bones][-1] == ("Plane03", 0x08)
    pivots = billboard_pivots(model)
    assert list(pivots) == [3]


def test_human_attachment_points(game_data: GameData) -> None:
    model = read_mdx(game_data.read("Character\\Human\\Male\\HumanMale.mdx"))
    points = {point.id: point for point in read_attachments(model)}
    assert points[11].name == "_Helm" and points[11].position[2] == pytest.approx(2.027, abs=0.001)
    assert points[1].name == "_HandR" and points[2].name == "_HandL"
    assert points[1].position[1] < 0 < points[2].position[1]  # right hand on -y (east when facing north)
