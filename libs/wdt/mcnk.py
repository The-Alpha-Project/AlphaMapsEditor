#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""One terrain chunk (MCNK) of an alpha WDT tile.

    parse_chunk(data, index_x, index_y) -> TerrainChunk     data = the whole MCNK, header included

Layout, verified against the 0.5.3 client (docs/FORMAT_053.md): a 128-byte
header, then parts at offsets counted from the end of the header. Only
MCLY and MCRF carry a tag; the rest are raw.

    heights   offset 0      145 float32, absolute, outer 9 x 9 then inner 8 x 8
    normals   offset 580    145 x 3 int8 + 13 bytes padding
    MCLY      tagged        16 bytes per layer: texture, flags, alpha offset, effect
    MCRF      tagged        doodad and WMO references (parsed in step 2.6)
    shadow    raw           64 x 64 bits, least significant bit first; absent if size 0
    alpha     raw           64 x 64 x 4 bits per layer after the first, low nibble first
    liquid    raw           MCLQ without tag, 804 bytes, when a liquid flag is set (not parsed yet)

Stored normals are (-y, z, -x) in world axes; TerrainChunk.normals holds
them as world (x, y, z). Alpha and shadow rows run along i (south), as the
vertex rows do.
"""

import struct
from dataclasses import dataclass

import numpy as np

from libs.wdt.chunks import CHUNK_HEADER_SIZE, WdtError, chunk_in
from libs.wdt.geometry import CHUNK_VERTICES

HEADER_SIZE = 128
_HEADER = struct.Struct("<IIIfIIIIIIIIIIIIHH16s8sIII24s")
NORMALS_OFFSET = CHUNK_VERTICES * 4  # 580: right after the heights
NORMALS_SIZE = CHUNK_VERTICES * 3
LAYER_SIZE = 16
_LAYER = struct.Struct("<IIII")
MAX_LAYERS = 4
MAP_SIZE = 64  # alpha and shadow maps are 64 x 64
ALPHA_LAYER_SIZE = MAP_SIZE * MAP_SIZE // 2  # 2048
SHADOW_SIZE = MAP_SIZE * MAP_SIZE // 8  # 512
LAYER_USES_ALPHA = 0x100
LIQUID_FLAGS = 0x04 | 0x08 | 0x10 | 0x20  # river, ocean, magma, slime


@dataclass(frozen=True, slots=True)
class Layer:
    texture: int  # index into the tile's MTEX list
    flags: int  # 0x100: blended with its alpha map
    effect: int


@dataclass(frozen=True)
class TerrainChunk:
    index_x: int
    index_y: int
    flags: int
    area: int
    holes: int
    heights: np.ndarray  # (145,) float32
    normals: np.ndarray  # (145, 3) int8, world (x, y, z), length about 127
    layers: tuple[Layer, ...]
    alpha: np.ndarray  # (layers - 1, 64, 64) uint8, 0..255; layer 0 has none (some chunks have no layers)
    shadow: np.ndarray  # (64, 64) bool, True where shadowed

    @property
    def liquid(self) -> int:
        return self.flags & LIQUID_FLAGS


@dataclass(frozen=True, slots=True)
class _Header:
    flags: int
    index_x: int
    index_y: int
    layer_count: int
    layer_offset: int
    alpha_offset: int
    alpha_size: int
    shadow_offset: int
    shadow_size: int
    area: int
    holes: int


def parse_chunk(data: bytes, index_x: int, index_y: int) -> TerrainChunk:
    chunk = chunk_in(data, 0, "MCNK")
    if chunk.size < HEADER_SIZE + NORMALS_OFFSET + NORMALS_SIZE:
        raise WdtError(f"MCNK ({index_x}, {index_y}) too small: {chunk.size} bytes")
    header = _parse_header(data[CHUNK_HEADER_SIZE : CHUNK_HEADER_SIZE + HEADER_SIZE])
    if (header.index_x, header.index_y) != (index_x, index_y):
        raise WdtError(
            f"MCNK says ({header.index_x}, {header.index_y}), MCIN position is ({index_x}, {index_y})"
        )
    body = data[CHUNK_HEADER_SIZE + HEADER_SIZE : chunk.end]
    layers = _parse_layers(body, header)
    return TerrainChunk(
        index_x=index_x,
        index_y=index_y,
        flags=header.flags,
        area=header.area,
        holes=header.holes,
        heights=np.frombuffer(body, dtype="<f4", count=CHUNK_VERTICES).astype(np.float32),
        normals=_world_normals(body),
        layers=layers,
        alpha=_alpha_maps(body, header, layers),
        shadow=_shadow_map(body, header),
    )


def _parse_header(raw: bytes) -> _Header:
    fields = _HEADER.unpack(raw)
    flags, index_x, index_y, _radius, layer_count = fields[0:5]
    layer_offset, _refs_offset, alpha_offset, alpha_size, shadow_offset, shadow_size = fields[8:14]
    area, holes = fields[14], fields[16]
    if not 0 <= layer_count <= MAX_LAYERS:
        raise WdtError(f"MCNK ({index_x}, {index_y}) has {layer_count} layers")
    if fields[6] != 0 or fields[7] != NORMALS_OFFSET:
        raise WdtError(f"MCNK ({index_x}, {index_y}): heights/normals at {fields[6]}/{fields[7]}")
    return _Header(
        flags,
        index_x,
        index_y,
        layer_count,
        layer_offset,
        alpha_offset,
        alpha_size,
        shadow_offset,
        shadow_size,
        area,
        holes,
    )


def _parse_layers(body: bytes, header: _Header) -> tuple[Layer, ...]:
    mcly = chunk_in(body, header.layer_offset, "MCLY")
    if mcly.size != LAYER_SIZE * header.layer_count:
        raise WdtError(f"MCLY is {mcly.size} bytes for {header.layer_count} layers")
    layers = []
    for index in range(header.layer_count):
        texture, flags, _alpha, effect = _LAYER.unpack_from(body, mcly.data_offset + LAYER_SIZE * index)
        layers.append(Layer(texture, flags, effect))
    return tuple(layers)


def _world_normals(body: bytes) -> np.ndarray:
    raw = np.frombuffer(body, dtype=np.int8, count=NORMALS_SIZE, offset=NORMALS_OFFSET)
    stored = raw.reshape(CHUNK_VERTICES, 3).astype(np.int16)
    world = np.stack([-stored[:, 2], -stored[:, 0], stored[:, 1]], axis=1)
    return np.clip(world, -127, 127).astype(np.int8)


def _alpha_maps(body: bytes, header: _Header, layers: tuple[Layer, ...]) -> np.ndarray:
    maps = np.zeros((max(0, len(layers) - 1), MAP_SIZE, MAP_SIZE), dtype=np.uint8)
    if header.alpha_offset + header.alpha_size > len(body):
        raise WdtError(f"alpha block at {header.alpha_offset} runs past the chunk end")
    for index in range(1, len(layers)):
        _texture, _flags, offset, _effect = _LAYER.unpack_from(
            body, header.layer_offset + CHUNK_HEADER_SIZE + LAYER_SIZE * index
        )
        if offset + ALPHA_LAYER_SIZE > header.alpha_size:
            raise WdtError(f"layer {index} alpha at {offset} is outside the {header.alpha_size}-byte block")
        start = header.alpha_offset + offset
        packed = np.frombuffer(body, dtype=np.uint8, count=ALPHA_LAYER_SIZE, offset=start)
        nibbles = np.empty(ALPHA_LAYER_SIZE * 2, dtype=np.uint8)
        nibbles[0::2] = packed & 0x0F
        nibbles[1::2] = packed >> 4
        maps[index - 1] = (nibbles * 17).reshape(MAP_SIZE, MAP_SIZE)
    return maps


def _shadow_map(body: bytes, header: _Header) -> np.ndarray:
    if header.shadow_size == 0:
        return np.zeros((MAP_SIZE, MAP_SIZE), dtype=bool)
    if header.shadow_size != SHADOW_SIZE:
        raise WdtError(f"shadow map of {header.shadow_size} bytes")
    if header.shadow_offset + SHADOW_SIZE > len(body):
        raise WdtError(f"shadow map at {header.shadow_offset} runs past the chunk end")
    packed = np.frombuffer(body, dtype=np.uint8, count=SHADOW_SIZE, offset=header.shadow_offset)
    bits = np.unpackbits(packed, bitorder="little")
    return bits.reshape(MAP_SIZE, MAP_SIZE).astype(bool)
