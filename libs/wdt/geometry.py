#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Where terrain vertices are in the world, and how they form triangles.

World axes (as in the database): x north, y west, z up. That is
right-handed, so a triangle wound counter-clockwise seen from above has
a normal with positive z.

A map is 64 x 64 tiles. Tile (row, col) covers
    x in [X_MAX - (row + 1) * TILE_SIZE, X_MAX - row * TILE_SIZE]
    y in [X_MAX - (col + 1) * TILE_SIZE, X_MAX - col * TILE_SIZE]
so the row grows southwards and the column eastwards.

A tile is 16 x 16 chunks; chunk k has index_y = k // 16 (along -x) and
index_x = k % 16 (along -y). A chunk is 8 x 8 quads with 145 vertices,
stored as in MCVT: first 9 x 9 outer corners, then 8 x 8 quad centres.
Vertex (i, j) of a chunk sits i quads south and j quads east of the
chunk's north-west corner. Each quad is four triangles around its centre.

Holes (MCNK holes, 16 bits) cut 2 x 2-quad blocks: bit (i // 2) * 4 + j // 2.
Verified on 0.5.3 data: hole bits continue across chunk edges only in this
order, and the height at the Goldshire teleport matches its z.
"""

import numpy as np

MAP_TILES = 64
TILE_SIZE = 1600.0 / 3.0  # 533.33 yards
X_MAX = MAP_TILES / 2 * TILE_SIZE  # 17066.67: the world's north-west corner
CHUNKS_PER_SIDE = 16
CHUNKS_PER_TILE = CHUNKS_PER_SIDE * CHUNKS_PER_SIDE
CHUNK_SIZE = TILE_SIZE / CHUNKS_PER_SIDE  # 33.33 yards
QUADS_PER_SIDE = 8
UNIT = CHUNK_SIZE / QUADS_PER_SIDE  # 4.17 yards, one quad
OUTER_VERTICES = 9 * 9
INNER_VERTICES = 8 * 8
CHUNK_VERTICES = OUTER_VERTICES + INNER_VERTICES  # 145
TILE_VERTICES = CHUNKS_PER_TILE * CHUNK_VERTICES  # 37 120, so uint16 indices suffice
TRIANGLES_PER_QUAD = 4


def tile_of(x: float, y: float) -> tuple[int, int]:
    """The (row, col) of the tile holding world position (x, y)."""
    row = int((X_MAX - x) // TILE_SIZE)
    col = int((X_MAX - y) // TILE_SIZE)
    return row, col


def tile_origin(row: int, col: int) -> tuple[float, float]:
    """World (x, y) of the tile's south-east corner, where tile-local coordinates are (0, 0)."""
    assert 0 <= row < MAP_TILES and 0 <= col < MAP_TILES, (row, col)
    return X_MAX - (row + 1) * TILE_SIZE, X_MAX - (col + 1) * TILE_SIZE


def chunk_grid() -> np.ndarray:
    """(145, 2) float64: each chunk vertex's (i, j) in quads, inner vertices at +0.5."""
    outer = np.array([(i, j) for i in range(9) for j in range(9)], dtype=np.float64)
    inner = np.array([(i + 0.5, j + 0.5) for i in range(8) for j in range(8)], dtype=np.float64)
    return np.concatenate([outer, inner])


def tile_grid() -> np.ndarray:
    """(37120, 2) float64: each tile vertex's (i, j) in quads from the tile's north-west corner."""
    grid = chunk_grid()
    blocks = []
    for chunk in range(CHUNKS_PER_TILE):
        index_y, index_x = divmod(chunk, CHUNKS_PER_SIDE)
        blocks.append(grid + np.array([index_y * QUADS_PER_SIDE, index_x * QUADS_PER_SIDE]))
    return np.concatenate(blocks)


def tile_local_xy() -> np.ndarray:
    """(37120, 2) float64: tile-local (x, y) of each vertex; add tile_origin for world (x, y)."""
    return TILE_SIZE - tile_grid() * UNIT


def is_hole(holes: int, i: int, j: int) -> bool:
    """True when quad (i, j) of a chunk is cut away."""
    assert 0 <= i < QUADS_PER_SIDE and 0 <= j < QUADS_PER_SIDE, (i, j)
    return bool(holes >> ((i // 2) * 4 + j // 2) & 1)


def chunk_triangles(holes: int) -> np.ndarray:
    """(n, 3) uint16 chunk-local vertex indices, counter-clockwise from above, holes left out."""
    triangles: list[tuple[int, int, int]] = []
    for i in range(QUADS_PER_SIDE):
        for j in range(QUADS_PER_SIDE):
            if is_hole(holes, i, j):
                continue
            north_west = i * 9 + j
            north_east = north_west + 1
            south_west = north_west + 9
            south_east = south_west + 1
            centre = OUTER_VERTICES + i * 8 + j
            # North is +x and east is -y; these four are counter-clockwise from above.
            triangles.append((centre, north_east, north_west))
            triangles.append((centre, south_east, north_east))
            triangles.append((centre, south_west, south_east))
            triangles.append((centre, north_west, south_west))
    return np.array(triangles, dtype=np.uint16).reshape(-1, 3)
