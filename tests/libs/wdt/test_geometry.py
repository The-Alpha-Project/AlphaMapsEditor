#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Tile and vertex placement, triangle winding and holes, without client data."""

import pytest

from libs.wdt.chunks import WdtError, chunk_in, split_names
from libs.wdt.geometry import (
    CHUNK_VERTICES,
    TILE_SIZE,
    TILE_VERTICES,
    UNIT,
    chunk_grid,
    chunk_triangles,
    is_hole,
    tile_local_xy,
    tile_of,
    tile_origin,
)


def test_goldshire_is_tile_49_31() -> None:
    assert tile_of(-9464.1, 72.7223) == (49, 31)


def test_tile_origin_is_the_south_east_corner() -> None:
    x, y = tile_origin(49, 31)
    assert tile_of(x + 0.01, y + 0.01) == (49, 31)
    assert tile_of(x - 0.01, y + 0.01) == (50, 31)  # south of it
    assert tile_of(x + 0.01, y - 0.01) == (49, 32)  # east of it
    assert tile_origin(0, 0) == pytest.approx((32 * TILE_SIZE - TILE_SIZE, 32 * TILE_SIZE - TILE_SIZE))


def test_vertex_grid() -> None:
    grid = chunk_grid()
    assert grid.shape == (CHUNK_VERTICES, 2)
    assert tuple(grid[0]) == (0, 0) and tuple(grid[80]) == (8, 8)
    assert tuple(grid[81]) == (0.5, 0.5) and tuple(grid[144]) == (7.5, 7.5)
    local = tile_local_xy()
    assert local.shape == (TILE_VERTICES, 2)
    assert tuple(local[0]) == pytest.approx((TILE_SIZE, TILE_SIZE))  # chunk 0 is the north-west corner
    assert local.min() == pytest.approx(0.0)
    # chunk 1 lies east (-y) of chunk 0; chunk 16 lies south (-x)
    assert local[CHUNK_VERTICES][1] == pytest.approx(TILE_SIZE - 8 * UNIT)
    assert local[16 * CHUNK_VERTICES][0] == pytest.approx(TILE_SIZE - 8 * UNIT)


def test_triangles_wind_counter_clockwise_from_above() -> None:
    triangles = chunk_triangles(0)
    assert triangles.shape == (256, 3)
    xy = TILE_SIZE - chunk_grid() * UNIT
    a, b, c = xy[triangles[:, 0]], xy[triangles[:, 1]], xy[triangles[:, 2]]
    cross_z = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
    assert (cross_z > 0).all()
    assert sorted(set(triangles.ravel().tolist())) == list(range(CHUNK_VERTICES))


def test_holes_cut_two_by_two_quads() -> None:
    assert is_hole(0b1, 0, 0) and is_hole(0b1, 1, 1) and not is_hole(0b1, 0, 2)
    assert is_hole(1 << 4, 2, 0) and not is_hole(1 << 4, 0, 2)  # bit 4 is the second block row
    assert chunk_triangles(0b1).shape == (256 - 16, 3)
    assert chunk_triangles(0xFFFF).shape == (0, 3)


def test_chunk_tags_are_checked() -> None:
    data = b"YLCM" + (16).to_bytes(4, "little") + bytes(16)
    chunk = chunk_in(data, 0, "MCLY")
    assert (chunk.data_offset, chunk.end) == (8, 24)
    with pytest.raises(WdtError, match="expected MCRF at 0, found 'MCLY'"):
        chunk_in(data, 0, "MCRF")
    with pytest.raises(WdtError, match="runs past the end"):
        chunk_in(data[:20], 0, "MCLY")


def test_name_lists() -> None:
    assert split_names(b"") == []
    assert split_names(b"a.blp\0b.blp\0") == ["a.blp", "b.blp"]
    with pytest.raises(WdtError):
        split_names(b"a.blp")
