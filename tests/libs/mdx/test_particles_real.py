#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Particle emitters (PRE2) of the 0.5.3 client's models, with their values at the still pose."""

import pytest

from libs.mdx.model import read_mdx
from libs.mdx.particles import PLANE, read_emitters
from libs.mdx.tracks import still_time
from libs.mpq.game_data import GameData

CHIMNEY = "World\\Generic\\Human\\Passive Doodads\\Chimneys\\GeneralChimney01.mdx"
BRAZIER = "World\\Generic\\Human\\Passive Doodads\\Braziers\\StormwindBrazier01.mdx"
TORCH = "World\\Goober\\G_Torch01.mdx"


def test_every_emitter_reads_to_its_end(game_data: GameData) -> None:
    """The layout holds for every emitter: each record is read exactly to its size (else MdxError)."""
    models = emitters = 0
    for name in sorted(item for item in game_data.names() if item.lower().endswith(".mdx")):
        found = read_emitters(read_mdx(game_data.read(name)))
        if found:
            models += 1
            emitters += len(found)
            assert all(emitter.emitter_type in (1, 2, 3) for emitter in found), name
            assert all(emitter.style in (0, 1, 2) and emitter.blend_mode <= 4 for emitter in found), name
    assert (models, emitters) == (713, 2546)


def test_chimney_smoke(game_data: GameData) -> None:
    model = read_mdx(game_data.read(CHIMNEY))
    (smoke,) = read_emitters(model)
    assert smoke.emitter_type == PLANE and smoke.blend_mode == 0  # alpha blended
    assert (smoke.life, smoke.rate) == pytest.approx((10.0, 5.0))
    assert not smoke.flags & 0x8000  # lit
    assert smoke.texture < len(model.textures)
    assert model.textures[smoke.texture].path.lower().endswith("watermist.blp")
    assert smoke.visibility == 1.0


def test_brazier_fire(game_data: GameData) -> None:
    model = read_mdx(game_data.read(BRAZIER))
    emitters = read_emitters(model)
    assert len(emitters) == 2 and all(emitter.blend_mode == 1 for emitter in emitters)  # additive
    assert all(emitter.flags & 0x8000 for emitter in emitters)  # unlit


def test_visibility_track_at_the_still_pose(game_data: GameData) -> None:
    model = read_mdx(game_data.read(TORCH))
    emitters = read_emitters(model)
    assert all("KVIS" in emitter.tracks for emitter in emitters)
    assert still_time(model) >= 0
    assert all(emitter.visibility in (0.0, 1.0) for emitter in emitters)
