#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""What every terrain tile shares: texture coordinates and the alpha atlas layout.

    build_alpha_atlas(tile) -> (1056, 1056, 3) uint8      layers 1..3 in R, G, B
    build_shadow_atlas(tile) -> (1056, 1056) uint8        255 where shadowed
    encode_layout() -> bytes                              layout.bin, the same for every tile

Atlas: the 256 chunks' 64 x 64 maps in a 16 x 16 grid. Chunk (index_x,
index_y) sits at image column index_x, image row index_y, in a 66 x 66
block whose 1-texel border repeats the map's edge, so linear filtering
never mixes neighbouring chunks. Map rows run south, map columns east.

layout.bin (little-endian), header 16 bytes:

    0   magic "AMTL"    4   u32 format version (1)
    8   u32 vertex count (37120)        12  u32 atlas size (1056)
    16  f32 x 2 per vertex: texture uv, (j / 8, i / 8) inside the chunk
        f32 x 2 per vertex: atlas uv inside the chunk's block, u from the image's
                            left, v from its top row: as the client's texture matrix
                            (MapChunkRender.cpp, GEO_TO_TEX x 0.1220703125), the chunk
                            spans the map from texel 0's edge to texel 62's centre.

The client never samples a map's last row and column (63), and the data
there is mostly 0; reaching it showed the base layer as a thin line along
every chunk edge.

So a client loads layout.bin once, sets its two uv buffers on every tile
mesh, and loads atlas images with flipY off. How often a terrain texture
repeats per chunk is a shader constant, not data.
"""

import struct

import numpy as np

from libs.wdt.geometry import (
    CHUNK_VERTICES,
    CHUNKS_PER_SIDE,
    CHUNKS_PER_TILE,
    QUADS_PER_SIDE,
    TILE_VERTICES,
    chunk_grid,
)
from libs.wdt.mcnk import MAP_SIZE
from libs.wdt.tile import Tile

MAGIC = b"AMTL"
FORMAT_VERSION = 1
HEADER = struct.Struct("<4sIII")
PAD = 1
BLOCK = MAP_SIZE + 2 * PAD  # 66
ATLAS_SIZE = CHUNKS_PER_SIDE * BLOCK  # 1056
CLIENT_SPAN = MAP_SIZE * 0.1220703125 * QUADS_PER_SIDE  # 62.5 texels across a chunk
ALPHA_CHANNELS = 3  # layers 1..3; layer 0 is the base and has no map


def build_alpha_atlas(tile: Tile) -> np.ndarray:
    atlas = np.zeros((ATLAS_SIZE, ATLAS_SIZE, ALPHA_CHANNELS), dtype=np.uint8)
    for index, chunk in enumerate(tile.chunks):
        maps = np.zeros((MAP_SIZE, MAP_SIZE, ALPHA_CHANNELS), dtype=np.uint8)
        for layer in range(chunk.alpha.shape[0]):
            maps[:, :, layer] = chunk.alpha[layer]
        _place(atlas, index, maps)
    return atlas


def build_shadow_atlas(tile: Tile) -> np.ndarray:
    atlas = np.zeros((ATLAS_SIZE, ATLAS_SIZE), dtype=np.uint8)
    for index, chunk in enumerate(tile.chunks):
        _place(atlas, index, chunk.shadow.astype(np.uint8) * 255)
    return atlas


def encode_layout() -> bytes:
    grid = chunk_grid()  # (145, 2): i south, j east, in quads
    texture_uv = np.empty((CHUNKS_PER_TILE, CHUNK_VERTICES, 2), dtype=np.float64)
    atlas_uv = np.empty((CHUNKS_PER_TILE, CHUNK_VERTICES, 2), dtype=np.float64)
    texel = CLIENT_SPAN / QUADS_PER_SIDE  # vertex 0 -> texel 0's edge, vertex 8 -> texel 62's centre
    for index in range(CHUNKS_PER_TILE):
        index_y, index_x = divmod(index, CHUNKS_PER_SIDE)
        texture_uv[index, :, 0] = grid[:, 1] / QUADS_PER_SIDE
        texture_uv[index, :, 1] = grid[:, 0] / QUADS_PER_SIDE
        atlas_uv[index, :, 0] = (index_x * BLOCK + PAD + grid[:, 1] * texel) / ATLAS_SIZE
        atlas_uv[index, :, 1] = (index_y * BLOCK + PAD + grid[:, 0] * texel) / ATLAS_SIZE
    header = HEADER.pack(MAGIC, FORMAT_VERSION, TILE_VERTICES, ATLAS_SIZE)
    return header + texture_uv.astype("<f4").tobytes() + atlas_uv.astype("<f4").tobytes()


def _place(atlas: np.ndarray, index: int, block: np.ndarray) -> None:
    index_y, index_x = divmod(index, CHUNKS_PER_SIDE)
    top = index_y * BLOCK
    left = index_x * BLOCK
    pad_width = ((PAD, PAD), (PAD, PAD)) + ((0, 0),) * (block.ndim - 2)
    atlas[top : top + BLOCK, left : left + BLOCK] = np.pad(block, pad_width, mode="edge")
