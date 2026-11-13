#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Liquid surfaces: one binary file per tile that has liquid, one mesh per kind.

    build_liquid_meshes(tile) -> list[LiquidMesh]        empty when the tile has no liquid
    encode_liquid(row, col, meshes) -> bytes
    decode_liquid(data) -> (row, col, origin, meshes)

Each drawn 8 x 8 cell of a chunk's liquid is a quad of two triangles over
its four corner heights. Vertices are tile-local like the terrain mesh
(libs/terrain/mesh.py), so the same tile transform places them. Each vertex
also carries two values the client draws with (WorldClient/MapWater.cpp):
river and ocean their depth byte (and 0), magma and slime their texture
coordinates s and t (raw u16; the client scales them by 3/256).

File layout (little-endian), header 32 bytes plus 16 per section:

    0   magic "AMTQ"           4   u32 format version (2)
    8   u16 row                10  u16 col            12  u32 section count
    16  f64 origin x           24  f64 origin y
    32  per section: u32 kind (0x04 river, 0x08 ocean, 0x10 magma, 0x20 slime),
                     u32 vertex count, u32 index count, u32 offset
        at offset: f32 x 3 per vertex, then f32 x 2 per vertex (the values above),
                   then u16 x 3 per triangle (counter-clockwise from above)
"""

import struct
from dataclasses import dataclass

import numpy as np

from libs.wdt.geometry import CHUNKS_PER_SIDE, QUADS_PER_SIDE, TILE_SIZE, UNIT, tile_origin
from libs.wdt.mcnk import LIQUID_KINDS, Liquid
from libs.wdt.tile import Tile

MAGIC = b"AMTQ"
FORMAT_VERSION = 2
HEADER = struct.Struct("<4sIHHIdd")
SECTION = struct.Struct("<IIII")
KIND_NAMES = {0x04: "river", 0x08: "ocean", 0x10: "magma", 0x20: "slime"}
GRID = QUADS_PER_SIDE + 1  # 9 x 9 corners per chunk


@dataclass(frozen=True)
class LiquidMesh:
    kind: int
    positions: np.ndarray  # (V, 3) float32, tile-local x, y and absolute z
    indices: np.ndarray  # (T, 3) uint16
    values: np.ndarray  # (V, 2) float32: depth and 0 (river, ocean), or s and t (magma, slime)


def build_liquid_meshes(tile: Tile) -> list[LiquidMesh]:
    meshes = []
    for kind in LIQUID_KINDS:
        parts = [
            (index, liquid)
            for index, chunk in enumerate(tile.chunks)
            for liquid in chunk.liquids
            if liquid.kind == kind
        ]
        if parts:
            mesh = _kind_mesh(kind, parts)
            if len(mesh.indices):
                meshes.append(mesh)
    return meshes


def _kind_mesh(kind: int, parts: list[tuple[int, Liquid]]) -> LiquidMesh:
    """All drawn cells of one kind; only corners that a cell uses become vertices."""
    positions: list[np.ndarray] = []
    values: list[np.ndarray] = []
    triangles: list[np.ndarray] = []
    count = 0
    for chunk_index, liquid in parts:
        cells = np.argwhere(liquid.drawn)  # (n, 2): i south, j east
        if not len(cells):
            continue
        corners = np.unique(
            np.concatenate([cells + offset for offset in ((0, 0), (0, 1), (1, 0), (1, 1))]), axis=0
        )
        lookup = np.full((GRID, GRID), -1, dtype=np.int64)
        lookup[corners[:, 0], corners[:, 1]] = np.arange(len(corners)) + count
        index_y, index_x = divmod(chunk_index, CHUNKS_PER_SIDE)
        local = np.empty((len(corners), 3), dtype=np.float32)
        local[:, 0] = TILE_SIZE - (index_y * QUADS_PER_SIDE + corners[:, 0]) * UNIT
        local[:, 1] = TILE_SIZE - (index_x * QUADS_PER_SIDE + corners[:, 1]) * UNIT
        local[:, 2] = liquid.heights[corners[:, 0], corners[:, 1]]
        if not np.all(local[:, 2] < 1e30):
            raise ValueError(f"chunk {chunk_index}: a drawn liquid cell has a corner without height")
        north_west = lookup[cells[:, 0], cells[:, 1]]
        north_east = lookup[cells[:, 0], cells[:, 1] + 1]
        south_west = lookup[cells[:, 0] + 1, cells[:, 1]]
        south_east = lookup[cells[:, 0] + 1, cells[:, 1] + 1]
        # North is +x and east is -y; both triangles are counter-clockwise from above.
        triangles.append(np.stack([north_west, south_west, south_east], axis=1))
        triangles.append(np.stack([north_west, south_east, north_east], axis=1))
        positions.append(local)
        values.append(_vertex_values(kind, liquid, corners))
        count += len(corners)
    assert count < 65536, count
    if not positions:
        return LiquidMesh(
            kind, np.zeros((0, 3), np.float32), np.zeros((0, 3), np.uint16), np.zeros((0, 2), np.float32)
        )
    return LiquidMesh(
        kind, np.concatenate(positions), np.concatenate(triangles).astype(np.uint16), np.concatenate(values)
    )


def _vertex_values(kind: int, liquid: Liquid, corners: np.ndarray) -> np.ndarray:
    data = liquid.vertex_data
    out = np.zeros((len(corners), 2), dtype=np.float32)
    if data is None:
        return out
    picked = data[corners[:, 0], corners[:, 1]]  # (n, 4) uint8
    if kind in (0x10, 0x20):  # magma, slime: s and t, u16 each
        st = np.ascontiguousarray(picked).view("<u2").reshape(-1, 2)
        out[:] = st
    else:  # river, ocean: the depth byte
        out[:, 0] = picked[:, 0]
    return out


def encode_liquid(row: int, col: int, meshes: list[LiquidMesh]) -> bytes:
    origin_x, origin_y = tile_origin(row, col)
    header = HEADER.pack(MAGIC, FORMAT_VERSION, row, col, len(meshes), origin_x, origin_y)
    offset = HEADER.size + SECTION.size * len(meshes)
    sections = []
    bodies = []
    for mesh in meshes:
        body = (
            mesh.positions.astype("<f4").tobytes()
            + mesh.values.astype("<f4").tobytes()
            + mesh.indices.astype("<u2").tobytes()
        )
        body += bytes(-len(body) % 4)  # keep the next section 4-byte aligned
        sections.append(SECTION.pack(mesh.kind, len(mesh.positions), mesh.indices.size, offset))
        bodies.append(body)
        offset += len(body)
    return header + b"".join(sections) + b"".join(bodies)


def decode_liquid(data: bytes) -> tuple[int, int, tuple[float, float], list[LiquidMesh]]:
    magic, version, row, col, count, origin_x, origin_y = HEADER.unpack_from(data, 0)
    if magic != MAGIC or version != FORMAT_VERSION:
        raise ValueError(f"not a version {FORMAT_VERSION} liquid file: {magic!r} v{version}")
    meshes = []
    for index in range(count):
        kind, vertices, indices, offset = SECTION.unpack_from(data, HEADER.size + SECTION.size * index)
        positions = np.frombuffer(data, "<f4", vertices * 3, offset).reshape(-1, 3)
        values = np.frombuffer(data, "<f4", vertices * 2, offset + vertices * 12).reshape(-1, 2)
        triangles = np.frombuffer(data, "<u2", indices, offset + vertices * 20).reshape(-1, 3)
        meshes.append(LiquidMesh(kind, positions, triangles, values))
    return row, col, (origin_x, origin_y), meshes
