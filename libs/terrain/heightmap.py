#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Compact per-tile height maps, for ground height without the full mesh.

    encode_heights(row, col, heights) -> bytes        heights: (37120,) float32 in MCVT order
    HeightTile.decode(data).height_at(x, y) -> float  world x, y inside the tile

File layout (little-endian), header 24 bytes:

    0   magic "AMTH"    4   u32 format version (1)
    8   u16 row         10  u16 col
    12  f32 base        16  f32 step       height = base + step * q
    20  u32 count (37120)
    24  u16 q per vertex, 256 chunks x 145 in MCVT order

Quantising to 16 bits over the tile's own range keeps the error under
range / 131070, a few millimetres for real tiles, at half the size of float32.

height_at() interpolates on the same four triangles per quad as the
rendered mesh, so a spawn placed at height_at(x, y) sits on the drawn
ground. Holes are ignored: inside a hole it returns the terrain height
as if the hole were filled.
"""

import struct
from dataclasses import dataclass

import numpy as np

from libs.wdt.geometry import (
    CHUNK_SIZE,
    CHUNK_VERTICES,
    CHUNKS_PER_SIDE,
    OUTER_VERTICES,
    QUADS_PER_SIDE,
    TILE_VERTICES,
    UNIT,
    tile_origin,
)

MAGIC = b"AMTH"
FORMAT_VERSION = 1
HEADER = struct.Struct("<4sIHHffI")
LEVELS = 65535


def encode_heights(row: int, col: int, heights: np.ndarray) -> bytes:
    assert heights.shape == (TILE_VERTICES,), heights.shape
    low = float(heights.min())
    high = float(heights.max())
    step = (high - low) / LEVELS if high > low else 0.0
    if step:
        quantised = np.rint((heights.astype(np.float64) - low) / step)
    else:
        quantised = np.zeros(TILE_VERTICES)
    header = HEADER.pack(MAGIC, FORMAT_VERSION, row, col, low, step, TILE_VERTICES)
    return header + np.clip(quantised, 0, LEVELS).astype("<u2").tobytes()


@dataclass(frozen=True)
class HeightTile:
    row: int
    col: int
    heights: np.ndarray  # (256, 145) float64

    @classmethod
    def decode(cls, data: bytes) -> HeightTile:
        magic, version, row, col, base, step, count = HEADER.unpack_from(data, 0)
        if magic != MAGIC or version != FORMAT_VERSION or count != TILE_VERTICES:
            raise ValueError(
                f"not a version {FORMAT_VERSION} height map: {magic!r} v{version}, {count} heights"
            )
        quantised = np.frombuffer(data, "<u2", count, HEADER.size).astype(np.float64)
        return cls(row, col, (base + step * quantised).reshape(-1, CHUNK_VERTICES))

    def height_at(self, x: float, y: float) -> float:
        origin_x, origin_y = tile_origin(self.row, self.col)
        # Quads south (along -x) and east (along -y) of the tile's north-west corner.
        south = (origin_x + CHUNKS_PER_SIDE * CHUNK_SIZE - x) / UNIT
        east = (origin_y + CHUNKS_PER_SIDE * CHUNK_SIZE - y) / UNIT
        limit = CHUNKS_PER_SIDE * QUADS_PER_SIDE
        if not (0.0 <= south <= limit and 0.0 <= east <= limit):
            raise ValueError(f"({x}, {y}) is outside tile {self.row}_{self.col}")
        south = min(south, limit - 1e-6)
        east = min(east, limit - 1e-6)
        index_y, i = divmod(int(south), QUADS_PER_SIDE)
        index_x, j = divmod(int(east), QUADS_PER_SIDE)
        heights = self.heights[index_y * CHUNKS_PER_SIDE + index_x]
        return _quad_height(heights, i, j, south - int(south), east - int(east))


def _quad_height(heights: np.ndarray, i: int, j: int, u: float, v: float) -> float:
    """Height at (u, v) in [0, 1) inside quad (i, j): u south, v east."""
    north_west = heights[i * 9 + j]
    north_east = heights[i * 9 + j + 1]
    south_west = heights[(i + 1) * 9 + j]
    south_east = heights[(i + 1) * 9 + j + 1]
    centre = heights[OUTER_VERTICES + i * 8 + j]
    # The quad's four triangles meet at the centre; pick the one (u, v) is in.
    du, dv = u - 0.5, v - 0.5
    if abs(du) >= abs(dv):
        edge_a, edge_b, along = (north_west, north_east, v) if du < 0 else (south_west, south_east, v)
        weight_edge = 2.0 * abs(du)
    else:
        edge_a, edge_b, along = (north_west, south_west, u) if dv < 0 else (north_east, south_east, u)
        weight_edge = 2.0 * abs(dv)
    # Barycentric: the edge point is a lerp along the edge; the centre takes the rest.
    t = (along - 0.5) / weight_edge + 0.5 if weight_edge > 0 else 0.5
    edge = edge_a + (edge_b - edge_a) * t
    return float(centre + (edge - centre) * weight_edge)
