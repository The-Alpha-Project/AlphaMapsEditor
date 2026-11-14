#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Animation tracks, sequences and texture animations (TXAN) of the 0.5.3 client's models."""

import pytest

from libs.mdx.model import read_mdx
from libs.mdx.texture_animations import read_texture_animations
from libs.mdx.tracks import global_sequences, sequences, still_sequence, unpack_quaternion
from libs.mpq.game_data import GameData

SLIME_FALLS = "World\\Generic\\Undead\\Passive Doodads\\UndercitySlimeFalls\\UndercitySlimeFalls01.mdx"
COOLDOWN = "Interface\\Cooldown\\UI-Cooldown-Indicator.mdx"


def test_every_texture_animation_reads_to_its_end(game_data: GameData) -> None:
    files = layers = 0
    for name in sorted(item for item in game_data.names() if item.lower().endswith(".mdx")):
        model = read_mdx(game_data.read(name))
        animations = read_texture_animations(model)
        if not animations:
            continue
        files += 1
        used = [
            layer.texture_animation
            for m in model.materials
            for layer in m.layers
            if layer.texture_animation >= 0
        ]
        assert all(index < len(animations) for index in used), name
        layers += len(used)
    assert (files, layers) == (57, 160)


def test_packed_quaternions_are_unit(game_data: GameData) -> None:
    """KTAR keys unpack (C4QuaternionCompressed) to unit quaternions."""
    animations = read_texture_animations(read_mdx(game_data.read(COOLDOWN)))
    keys = [key for animation in animations if animation.rotation for key in animation.rotation.keys]
    assert keys
    for key in keys:
        assert sum(value * value for value in key.value) == pytest.approx(1.0, abs=1e-4)


def test_identity_packs_to_zero() -> None:
    assert unpack_quaternion(0) == (0.0, 0.0, 0.0, 1.0)


def test_slime_falls_still_pose(game_data: GameData) -> None:
    model = read_mdx(game_data.read(SLIME_FALLS))
    sequence = still_sequence(model)
    assert sequence is not None and sequence.name == "Stand"
    assert len(read_texture_animations(model)) == 15
    assert global_sequences(model)[:1] == [13333]


def test_stand_variations_frequencies_and_replays(game_data: GameData) -> None:
    """SEQS frequency and replay range: the client's weights for picking a Stand variation."""
    stands = {
        sequence.name: sequence
        for sequence in sequences(read_mdx(game_data.read("Creature\\Boar\\Boar.mdx")))
        if sequence.name.split()[0] == "Stand"
    }
    assert stands["Stand - Var1"].frequency == pytest.approx(0.842, abs=1e-3)
    assert stands["Stand - Var2"].frequency == pytest.approx(0.053, abs=1e-3)
    assert stands["Stand - Var2"].flags & 1
    assert all(low <= high for low, high in (sequence.replay for sequence in stands.values()))
