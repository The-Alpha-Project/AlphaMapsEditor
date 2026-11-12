#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The far-terrain mesh of one WDL tile, with skirts.

    mesh = build_far_mesh(outer, inner, skirt_depth)
    crack_depth(outer, heights) -> yards       how far the coarse edge can sit above the fine terrain

Same layout as the fine terrain (libs/wdt/geometry.py), one level coarser:
17 x 17 outer points at chunk corners and 16 x 16 inner points at chunk
centres, each cell four triangles around its centre, counter-clockwise
from above. Positions are tile-local (0..533.33) with absolute heights, so
the same tile origin places it. Texture coordinates cover the tile once,
u east and v south: the minimap tile of the same (row, col) fits it.

Skirts: along each tile edge a strip hangs down by skirt_depth, so that
where coarse and fine tiles meet, the fine terrain's lower edge is not seen
through a crack. Along an edge the coarse surface interpolates every
33 yards while the fine terrain has points every 4: over all 0.5.3 tiles
the coarse edge sits above the fine one by 0.16 yards in median, 16 at
the 99th percentile and up to 496 at cliffs, so the step takes the
depth per tile from crack_depth.
"""

from dataclasses import dataclass

import numpy as np

from libs.wdt.geometry import CHUNK_SIZE, QUADS_PER_SIDE, TILE_SIZE

OUTER = 17
INNER = 16
OUTER_COUNT = OUTER * OUTER
FINE_PER_COARSE = QUADS_PER_SIDE  # 8 fine quads per coarse cell
FINE_SIDE = INNER * FINE_PER_COARSE + 1  # 129 fine outer vertices along a tile edge


@dataclass(frozen=True)
class FarMesh:
    positions: np.ndarray  # (V, 3) float32, tile-local x, y and absolute z, game axes
    normals: np.ndarray  # (V, 3) float32, game axes
    uv: np.ndarray  # (V, 2) float32
    surface: np.ndarray  # (T, 3) int64
    skirts: np.ndarray  # (S, 3) int64


def build_far_mesh(outer: np.ndarray, inner: np.ndarray, skirt_depth: float) -> FarMesh:
    assert outer.shape == (OUTER, OUTER) and inner.shape == (INNER, INNER), (outer.shape, inner.shape)
    grid = np.concatenate(
        [
            np.array([(i, j) for i in range(OUTER) for j in range(OUTER)], dtype=np.float64),
            np.array([(i + 0.5, j + 0.5) for i in range(INNER) for j in range(INNER)], dtype=np.float64),
        ]
    )
    heights = np.concatenate([outer.ravel(), inner.ravel()]).astype(np.float64)
    positions = np.stack(
        [TILE_SIZE - grid[:, 0] * CHUNK_SIZE, TILE_SIZE - grid[:, 1] * CHUNK_SIZE, heights], axis=1
    )
    surface = _surface_triangles()
    normals = _vertex_normals(positions, surface)
    uv = np.stack([grid[:, 1] / INNER, grid[:, 0] / INNER], axis=1)
    positions, normals, uv, skirts = _add_skirts(positions, normals, uv, skirt_depth)
    return FarMesh(
        positions.astype(np.float32), normals.astype(np.float32), uv.astype(np.float32), surface, skirts
    )


def crack_depth(outer: np.ndarray, fine_heights: np.ndarray) -> float:
    """Largest drop from the coarse edge to the fine terrain along the tile's four edges.

    fine_heights: (129, 129) fine outer-vertex heights of the tile (row south, column east).
    """
    assert fine_heights.shape == (FINE_SIDE, FINE_SIDE), fine_heights.shape
    steps = np.arange(INNER * FINE_PER_COARSE + 1) / FINE_PER_COARSE
    low = np.minimum(steps.astype(int), INNER - 1)
    fraction = steps - low
    edges = (
        (outer[0], fine_heights[0]),
        (outer[INNER], fine_heights[-1]),
        (outer[:, 0], fine_heights[:, 0]),
        (outer[:, INNER], fine_heights[:, -1]),
    )
    deepest = 0.0
    for coarse, fine in edges:
        interpolated = coarse[low] * (1 - fraction) + coarse[low + 1] * fraction
        deepest = max(deepest, float((interpolated - fine).max()))
    return deepest


def _surface_triangles() -> np.ndarray:
    triangles = []
    for i in range(INNER):
        for j in range(INNER):
            north_west = i * OUTER + j
            north_east = north_west + 1
            south_west = north_west + OUTER
            south_east = south_west + 1
            centre = OUTER_COUNT + i * INNER + j
            # As in libs/wdt/geometry.py: north is +x, east is -y; counter-clockwise from above.
            triangles += [
                (centre, north_east, north_west),
                (centre, south_east, north_east),
                (centre, south_west, south_east),
                (centre, north_west, south_west),
            ]
    return np.array(triangles, dtype=np.int64)


def _vertex_normals(positions: np.ndarray, triangles: np.ndarray) -> np.ndarray:
    corners = positions[triangles]
    faces = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
    normals = np.zeros_like(positions)
    for corner in range(3):
        np.add.at(normals, triangles[:, corner], faces)
    lengths = np.linalg.norm(normals, axis=1, keepdims=True)
    return np.asarray(normals / np.maximum(lengths, 1e-12))


def _add_skirts(
    positions: np.ndarray, normals: np.ndarray, uv: np.ndarray, depth: float
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """A strip hanging down along each edge; the client draws it double-sided."""
    edges = [
        [j for j in range(OUTER)],  # north
        [INNER * OUTER + j for j in range(OUTER)],  # south
        [i * OUTER for i in range(OUTER)],  # west
        [i * OUTER + INNER for i in range(OUTER)],  # east
    ]
    extra_positions, extra_normals, extra_uv, triangles = [], [], [], []
    count = len(positions)
    for edge in edges:
        top = np.array(edge)
        bottom = np.arange(count, count + len(top))
        lowered = positions[top].copy()
        lowered[:, 2] -= depth
        extra_positions.append(lowered)
        extra_normals.append(normals[top])
        extra_uv.append(uv[top])
        for k in range(len(top) - 1):
            triangles += [(top[k], bottom[k], bottom[k + 1]), (top[k], bottom[k + 1], top[k + 1])]
        count += len(top)
    return (
        np.concatenate([positions, *extra_positions]),
        np.concatenate([normals, *extra_normals]),
        np.concatenate([uv, *extra_uv]),
        np.array(triangles, dtype=np.int64),
    )
