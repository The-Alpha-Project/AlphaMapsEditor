#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Liquid surface meshes from the real Goldshire tile."""

from collections.abc import Iterator

import numpy as np
import pytest

from libs.mpq.game_data import GameData
from libs.terrain.liquid import build_liquid_meshes, decode_liquid, encode_liquid
from libs.wdt.geometry import tile_origin
from libs.wdt.tile import Tile
from libs.wdt.wdt import WdtFile


@pytest.fixture(scope="module")
def goldshire(game_data: GameData) -> Iterator[Tile]:
    with game_data.open("World\\Maps\\Azeroth\\Azeroth.wdt") as source:
        yield WdtFile(source).read_tile(49, 31)


def test_goldshire_river_mesh(goldshire: Tile) -> None:
    (mesh,) = build_liquid_meshes(goldshire)
    assert mesh.kind == 0x04
    drawn = sum(int(liquid.drawn.sum()) for chunk in goldshire.chunks for liquid in chunk.liquids)
    assert len(mesh.indices) == 2 * drawn
    corners = mesh.positions.astype(np.float64)[mesh.indices]
    normals = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
    assert (normals[:, 2] > 0).all()  # counter-clockwise from above
    assert mesh.positions[:, :2].min() >= 0 and mesh.positions[:, 2].max() < 1e30


def test_round_trip(goldshire: Tile) -> None:
    meshes = build_liquid_meshes(goldshire)
    row, col, origin, decoded = decode_liquid(encode_liquid(49, 31, meshes))
    assert (row, col, origin) == (49, 31, tile_origin(49, 31))
    for before, after in zip(meshes, decoded, strict=True):
        assert before.kind == after.kind
        np.testing.assert_array_equal(before.positions, after.positions)
        np.testing.assert_array_equal(before.indices, after.indices)
        np.testing.assert_array_equal(before.values, after.values)
    river = next(mesh for mesh in meshes if mesh.kind == 0x04)
    assert river.values[:, 0].max() > 0 and not river.values[:, 1].any()  # depth bytes, nothing else
