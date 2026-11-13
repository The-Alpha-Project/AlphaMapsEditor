#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""WMO liquid (MLIQ): layout, type and the turned grid, on real 0.5.3 WMOs."""

import numpy as np

from libs.mpq.game_data import GameData
from libs.wmo.liquid import UNIT, WATER, WmoLiquid, parse_liquid
from libs.wmo.wmo import read_wmo

STORMWIND = "World\\wmo\\Azeroth\\Buildings\\Stormwind\\Stormwind.wmo"
MOONWELL = "World\\wmo\\Kalimdor\\Buildings\\NightElfMoonWell\\NightElfMoonWell.wmo"


def test_moonwell(game_data: GameData) -> None:
    wmo = read_wmo(game_data.read(MOONWELL))
    liquid = parse_liquid(wmo.groups[0])
    assert liquid is not None and liquid.kind == WATER and not liquid.interior
    positions, triangles = liquid.surface()
    assert len(triangles) == 2 * int(liquid.drawn.sum())
    corners = positions[triangles].astype(np.float64)
    up = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])[:, 2]
    assert (up > 0).all()  # counter-clockwise from above


def test_grid_runs_down_x_and_up_y(game_data: GameData) -> None:
    """Stormwind's canals: with x running down from the corner, the canal floor lies under the water."""
    wmo = read_wmo(game_data.read(STORMWIND))
    beneath = {True: 0, False: 0}
    cells = 0
    for group in wmo.groups:
        liquid = parse_liquid(group)
        if liquid is None:
            continue
        floors = _floors(
            group.positions.astype(np.float64)[group.indices.reshape(-1, 3)], group.normals, group.indices
        )
        for row, column in zip(*np.nonzero(liquid.drawn), strict=True):
            cells += 1
            for down in (True, False):
                x = liquid.corner[0] + (-1 if down else 1) * (row + 0.5) * UNIT
                y = liquid.corner[1] + (column + 0.5) * UNIT
                beneath[down] += _floor_below(floors, x, y, _surface(liquid, row, column))
    assert cells > 1000 and beneath[True] > 0.5 * cells and beneath[False] < 0.1 * cells


def _floors(triangles: np.ndarray, normals: np.ndarray, indices: np.ndarray) -> np.ndarray:
    up = normals[indices.reshape(-1, 3)][:, :, 2].mean(axis=1) > 0.3
    return np.asarray(triangles[up])


def _surface(liquid: WmoLiquid, row: int, column: int) -> float:
    return float(liquid.heights[row : row + 2, column : column + 2].mean())


def _floor_below(triangles: np.ndarray, x: float, y: float, surface: float) -> bool:
    """Whether an up-facing triangle covers (x, y) below the liquid's surface."""
    a, b, c = triangles[:, 0], triangles[:, 1], triangles[:, 2]
    v0, v1, v2 = c[:, :2] - a[:, :2], b[:, :2] - a[:, :2], np.array([x, y]) - a[:, :2]
    d00, d01, d11 = (v0 * v0).sum(1), (v0 * v1).sum(1), (v1 * v1).sum(1)
    d20, d21 = (v2 * v0).sum(1), (v2 * v1).sum(1)
    denominator = d00 * d11 - d01 * d01
    valid = np.abs(denominator) > 1e-9
    safe = np.where(valid, denominator, 1.0)
    u = (d11 * d20 - d01 * d21) / safe
    v = (d00 * d21 - d01 * d20) / safe
    inside = valid & (u >= 0) & (v >= 0) & (u + v <= 1)
    z = a[:, 2] + u * (c[:, 2] - a[:, 2]) + v * (b[:, 2] - a[:, 2])
    return bool((inside & (z < surface + 0.2)).any())


def test_texture_sets_follow_the_liquid_type(game_data: GameData) -> None:
    """Fast water only in one Stormwind group (type 8); lava in Ironforge; slime in Undercity."""
    found: dict[str, set[str]] = {}
    for name in (
        "World\\wmo\\Azeroth\\Buildings\\Stormwind\\Stormwind.wmo",
        "World\\wmo\\KhazModan\\Cities\\Ironforge\\ironforge.wmo",
        "World\\wmo\\Lorderon\\Undercity\\Undercity.wmo",
    ):
        if not game_data.exists(name):
            continue
        for group in read_wmo(game_data.read(name)).groups:
            liquid = parse_liquid(group)
            if liquid is not None and liquid.drawn.any():
                found.setdefault(name.split("\\")[-1].lower(), set()).add(liquid.texture)
                _positions, _triangles, uv = liquid.surface_with_uv()
                assert np.isfinite(uv).all()
    assert "fast" in found.get("stormwind.wmo", set())
    assert found.get("ironforge.wmo") == {"lava"}
    assert found.get("undercity.wmo") == {"slime"}


IRONFORGE = "World\\wmo\\KhazModan\\Cities\\Ironforge\\ironforge.wmo"


def test_magma_seams_mended(game_data: GameData) -> None:
    """Ironforge's lava ring keeps u modulo 10: the seam cells' corners move by whole repeats, so no cell
    squeezes repeats into a band of stripes and every corner keeps its texel."""
    wmo = read_wmo(game_data.read(IRONFORGE))
    liquid = parse_liquid(wmo.groups[33])
    assert liquid is not None and liquid.vertex_data is not None
    raw = np.ascontiguousarray(liquid.vertex_data).view("<i2").astype(np.float64) / 256.0
    _positions, _triangles, uv = liquid.surface_with_uv()
    rows, columns = np.nonzero(liquid.drawn)
    before = np.stack([raw[rows + dr, columns + dc] for dr, dc in ((0, 0), (0, 1), (1, 0), (1, 1))], 1)
    after = uv.reshape(-1, 4, 2).astype(np.float64)
    assert np.ptp(before, axis=1).max() > 9  # the data's seam
    assert np.ptp(after, axis=1).max() < 2
    moved = after - before
    assert np.allclose(moved, np.round(moved), atol=1e-3)
    assert int((np.abs(moved) > 1e-3).any(axis=(1, 2)).sum()) == 6  # only the seam's cells
