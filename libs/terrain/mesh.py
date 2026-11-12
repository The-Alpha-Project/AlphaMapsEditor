#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Terrain tile buffers: one binary file per tile, ready to hand to the GPU.

    build_tile_mesh(tile) -> TileMesh
    encode_mesh(mesh) -> bytes
    decode_mesh(data) -> TileMesh          tests and tools; the web client reads the same layout

File layout (little-endian), header 64 bytes:

    0   magic "AMTM"           4   u32 format version (1)
    8   u16 row                10  u16 col
    12  u32 vertex count       16  u32 index count          20  u32 reserved (0)
    24  f32 min z              28  f32 max z
    32  f64 origin x           40  f64 origin y             world (x, y) of local (0, 0)
    48  u32 positions offset   52  u32 normals offset
    56  u32 layers offset      60  u32 indices offset

    positions  f32 x 3 per vertex   tile-local x, y (0..533.33) and absolute z, world axes
    normals    i8 x 3 per vertex    world axes, normalised to 127
    layers     u8 x 4 per vertex    the chunk's layer textures as indices into the tile's
                                    texture list (the tile JSON); 255 = no layer
    indices    u16 x 3 per triangle counter-clockwise from above (+z), holes left out

Vertices are 256 chunks x 145 in MCVT order (libs/wdt/geometry.py), so
vertex v belongs to chunk v // 145. Texture and alpha-atlas coordinates
depend only on v and are shared by every tile (libs/terrain/layout.py).

World axes are x north, y west, z up. three.js (x east, y up, z south)
is a rotation of that, (x, y, z)_three = (-y, z, -x)_world, so the
winding stays counter-clockwise.
"""

import struct
from dataclasses import dataclass

import numpy as np

from libs.wdt.geometry import (
    CHUNK_VERTICES,
    CHUNKS_PER_TILE,
    TILE_VERTICES,
    chunk_triangles,
    tile_local_xy,
    tile_origin,
)
from libs.wdt.mcnk import MAX_LAYERS
from libs.wdt.tile import Tile

MAGIC = b"AMTM"
FORMAT_VERSION = 1
HEADER = struct.Struct("<4sIHHIIIffddIIII")
NO_LAYER = 255
_LOCAL_XY = tile_local_xy().astype(np.float32)


@dataclass(frozen=True)
class TileMesh:
    row: int
    col: int
    origin: tuple[float, float]
    positions: np.ndarray  # (V, 3) float32
    normals: np.ndarray  # (V, 3) int8
    layers: np.ndarray  # (V, 4) uint8
    indices: np.ndarray  # (T, 3) uint16

    @property
    def min_z(self) -> float:
        return float(self.positions[:, 2].min())

    @property
    def max_z(self) -> float:
        return float(self.positions[:, 2].max())


def build_tile_mesh(tile: Tile) -> TileMesh:
    assert len(tile.chunks) == CHUNKS_PER_TILE
    heights = np.concatenate([chunk.heights for chunk in tile.chunks])
    positions = np.empty((TILE_VERTICES, 3), dtype=np.float32)
    positions[:, :2] = _LOCAL_XY
    positions[:, 2] = heights
    layers = np.full((CHUNKS_PER_TILE, MAX_LAYERS), NO_LAYER, dtype=np.uint8)
    triangles = []
    for index, chunk in enumerate(tile.chunks):
        layers[index, : len(chunk.layers)] = [layer.texture for layer in chunk.layers]
        triangles.append(chunk_triangles(chunk.holes) + np.uint16(index * CHUNK_VERTICES))
    return TileMesh(
        row=tile.row,
        col=tile.col,
        origin=tile_origin(tile.row, tile.col),
        positions=positions,
        normals=np.concatenate([chunk.normals for chunk in tile.chunks]),
        layers=np.repeat(layers, CHUNK_VERTICES, axis=0),
        indices=np.concatenate(triangles),
    )


def encode_mesh(mesh: TileMesh) -> bytes:
    sections = [
        np.ascontiguousarray(mesh.positions, dtype="<f4").tobytes(),
        np.ascontiguousarray(mesh.normals, dtype=np.int8).tobytes(),
        np.ascontiguousarray(mesh.layers, dtype=np.uint8).tobytes(),
        np.ascontiguousarray(mesh.indices, dtype="<u2").tobytes(),
    ]
    offsets = []
    position = HEADER.size
    for section in sections:
        assert position % 4 == 0, "every section starts 4-byte aligned"
        offsets.append(position)
        position += len(section)
    header = HEADER.pack(
        MAGIC,
        FORMAT_VERSION,
        mesh.row,
        mesh.col,
        len(mesh.positions),
        mesh.indices.size,
        0,
        mesh.min_z,
        mesh.max_z,
        mesh.origin[0],
        mesh.origin[1],
        *offsets,
    )
    return header + b"".join(sections)


def decode_mesh(data: bytes) -> TileMesh:
    fields = HEADER.unpack_from(data, 0)
    magic, version, row, col, vertex_count, index_count = fields[0:6]
    if magic != MAGIC or version != FORMAT_VERSION:
        raise ValueError(f"not a version {FORMAT_VERSION} terrain mesh: {magic!r} v{version}")
    origin = (fields[9], fields[10])
    positions_at, normals_at, layers_at, indices_at = fields[11:15]
    return TileMesh(
        row=row,
        col=col,
        origin=origin,
        positions=np.frombuffer(data, "<f4", vertex_count * 3, positions_at).reshape(-1, 3),
        normals=np.frombuffer(data, np.int8, vertex_count * 3, normals_at).reshape(-1, 3),
        layers=np.frombuffer(data, np.uint8, vertex_count * 4, layers_at).reshape(-1, 4),
        indices=np.frombuffer(data, "<u2", index_count, indices_at).reshape(-1, 3),
    )


def read_bounds(header: bytes) -> tuple[float, float]:
    """(min z, max z) from the first 64 bytes of an encoded mesh."""
    fields = HEADER.unpack_from(header, 0)
    assert fields[0] == MAGIC, fields[0]
    return float(fields[7]), float(fields[8])
