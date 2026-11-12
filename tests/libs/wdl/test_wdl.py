#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""WDL: the coarse height map against the fine terrain, the far mesh and its skirts."""

import numpy as np

from libs.mpq.game_data import GameData
from libs.terrain.mesh import build_tile_mesh
from libs.wdl.mesh import FINE_SIDE, build_far_mesh, crack_depth
from libs.wdl.wdl import WdlFile
from libs.wdt.wdt import WdtFile


def test_azeroth_outer_points_are_the_chunk_corners(game_data: GameData) -> None:
    wdl = WdlFile(game_data.read("World\\Maps\\Azeroth\\Azeroth.wdl"))
    assert len(wdl.tiles()) == 685
    outer, inner = wdl.heights(49, 31)
    with game_data.open("World\\Maps\\Azeroth\\Azeroth.wdt") as source:
        tile = WdtFile(source).read_tile(49, 31)
    chunks = build_tile_mesh(tile).positions[:, 2].reshape(256, 145)
    fine = np.empty((17, 17))
    for i in range(17):
        for j in range(17):
            # WDL point (i, j) is the north-west outer vertex of chunk (i, j); the last row and
            # column are the south / east corners of the chunks before them.
            chunk = min(i, 15) * 16 + min(j, 15)
            vertex = (8 if i == 16 else 0) * 9 + (8 if j == 16 else 0)
            fine[i, j] = chunks[chunk, vertex]
    assert np.abs(outer - fine).max() <= 1.1  # whole yards
    assert inner.shape == (16, 16)


def test_far_mesh_and_skirts() -> None:
    outer = np.zeros((17, 17))
    inner = np.zeros((16, 16))
    mesh = build_far_mesh(outer, inner, 20.0)
    assert len(mesh.surface) == 16 * 16 * 4 and len(mesh.skirts) == 4 * 16 * 2
    corners = mesh.positions[mesh.surface].astype(np.float64)
    up = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])[:, 2]
    assert (up > 0).all()  # counter-clockwise from above, like the fine terrain
    assert mesh.positions[:, 2].min() == -20.0
    assert mesh.uv.min() == 0.0 and mesh.uv.max() == 1.0


def test_crack_depth() -> None:
    outer = np.zeros((17, 17))
    fine = np.zeros((FINE_SIDE, FINE_SIDE))
    fine[0, 12] = -7.0  # a dip on the north edge between two coarse points
    fine[64, 64] = -50.0  # inside the tile: no crack
    assert crack_depth(outer, fine) == 7.0
