#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The terrain cache formats, built from the real Goldshire tile."""

from collections.abc import Iterator

import numpy as np
import pytest

from libs.mpq.game_data import GameData
from libs.terrain.heightmap import HeightTile, encode_heights
from libs.terrain.layout import ATLAS_SIZE, BLOCK, PAD, build_alpha_atlas, build_shadow_atlas, encode_layout
from libs.terrain.mesh import NO_LAYER, TileMesh, build_tile_mesh, decode_mesh, encode_mesh, read_bounds
from libs.wdt.geometry import CHUNK_VERTICES, TILE_VERTICES, tile_origin
from libs.wdt.tile import Tile
from libs.wdt.wdt import WdtFile

GOLDSHIRE = (-9464.1, 72.7223, 56.466)


@pytest.fixture(scope="module")
def goldshire(game_data: GameData) -> Iterator[Tile]:
    with game_data.open("World\\Maps\\Azeroth\\Azeroth.wdt") as source:
        yield WdtFile(source).read_tile(49, 31)


@pytest.fixture(scope="module")
def mesh(goldshire: Tile) -> TileMesh:
    return build_tile_mesh(goldshire)


def test_mesh_round_trip(mesh: TileMesh) -> None:
    data = encode_mesh(mesh)
    decoded = decode_mesh(data)
    assert (decoded.row, decoded.col, decoded.origin) == (49, 31, tile_origin(49, 31))
    for name in ("positions", "normals", "layers", "indices"):
        np.testing.assert_array_equal(getattr(decoded, name), getattr(mesh, name))
    assert read_bounds(data[:64]) == pytest.approx((mesh.min_z, mesh.max_z))


def test_mesh_contents(mesh: TileMesh, goldshire: Tile) -> None:
    assert mesh.positions.shape == (TILE_VERTICES, 3)
    holes = sum(bin(chunk.holes).count("1") for chunk in goldshire.chunks)
    assert len(mesh.indices) == (256 * 64 - holes * 4) * 4
    assert int(mesh.indices.max()) == TILE_VERTICES - 1
    chunk = 189
    assert list(mesh.layers[chunk * CHUNK_VERTICES]) == [
        layer.texture for layer in goldshire.chunks[chunk].layers
    ]
    three_layers = next(index for index, item in enumerate(goldshire.chunks) if len(item.layers) == 3)
    assert mesh.layers[three_layers * CHUNK_VERTICES][3] == NO_LAYER


def test_real_triangles_face_up(mesh: TileMesh) -> None:
    corners = mesh.positions.astype(np.float64)[mesh.indices]
    normals = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
    assert (normals[:, 2] > 0).all()


def test_height_map(mesh: TileMesh) -> None:
    heights = mesh.positions[:, 2]
    tile = HeightTile.decode(encode_heights(49, 31, heights))
    step = (heights.max() - heights.min()) / 65535
    assert np.abs(tile.heights.ravel() - heights).max() <= step
    assert tile.height_at(GOLDSHIRE[0], GOLDSHIRE[1]) == pytest.approx(GOLDSHIRE[2], abs=0.1)
    origin_x, origin_y = mesh.origin
    for vertex in (0, 81, 1000, 20000, TILE_VERTICES - 1):
        x = origin_x + float(mesh.positions[vertex, 0])
        y = origin_y + float(mesh.positions[vertex, 1])
        assert tile.height_at(x, y) == pytest.approx(float(heights[vertex]), abs=0.01)
    with pytest.raises(ValueError):
        tile.height_at(origin_x - 1, origin_y)


def test_atlases_and_layout(goldshire: Tile) -> None:
    alpha = build_alpha_atlas(goldshire)
    assert alpha.shape == (ATLAS_SIZE, ATLAS_SIZE, 3)
    chunk = goldshire.chunks[189]
    top, left = 11 * BLOCK + PAD, 13 * BLOCK + PAD
    np.testing.assert_array_equal(alpha[top : top + 64, left : left + 64, 0], chunk.alpha[0])
    border = alpha[top - 1, left : left + 64, 1]  # the padding row repeats the map's first row
    np.testing.assert_array_equal(border, chunk.alpha[1][0])
    shadow = build_shadow_atlas(goldshire)
    np.testing.assert_array_equal(shadow[top : top + 64, left : left + 64] == 255, chunk.shadow)

    layout = encode_layout()
    assert layout[:4] == b"AMTL"
    uv = np.frombuffer(layout, "<f4", TILE_VERTICES * 4, 16).reshape(2, TILE_VERTICES, 2)
    assert uv[0].min() == 0.0 and uv[0].max() == 1.0
    first = uv[1, 189 * CHUNK_VERTICES]  # chunk 189's north-west vertex: the edge of texel (0, 0)
    assert first * ATLAS_SIZE == pytest.approx((left, top))
    # Its south-east corner (outer vertex 80) ends on texel 62's centre, as the client: never row/column 63.
    last = uv[1, 189 * CHUNK_VERTICES + 80]
    assert last * ATLAS_SIZE == pytest.approx((left + 62.5, top + 62.5))
