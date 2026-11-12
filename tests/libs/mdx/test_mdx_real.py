#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""MDX models from the 0.5.3 client: static geometry, materials, and every chunk kept."""

import numpy as np
import pytest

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
