#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""One group of a v14 WMO: a MOGP chunk, stored after MOMO in the same file.

    parse_group(data, mogp) -> WmoGroup

MOGP starts with a 128-byte header: name and description offsets (MOGN),
flags, bounding box, a padding u32, portal start and count (u16 each), four fog ids, liquid type,
two tables of four batch ranges (interior, exterior; kept raw), group id
and 8 bytes padding. Sub-chunks follow. Verified on all 0.5.3 WMOs:

    MOPY   4 bytes per triangle: flags, padding, material, padding.
           Material 0xFF (flag 0x08) is collision only and is not drawn.
    MOVT   3 vertices per MOPY triangle (float32 x 3), never shared
    MONR   a normal per vertex; MOTV texture uv per vertex
    MOCV   a BGRA colour per vertex: all zero in exterior groups, baked
           light (about 55 of 255) elsewhere
    MOIN   uint16 indices into MOVT for the drawn triangles (not the collision ones)
    MOBA   24 bytes per batch: light map, material, bounding box (6 x int16),
           first index, index count, lowest and highest vertex, flags, padding.
           A batch's indices and lowest/highest vertex count from the vertex
           start of its range in the header's batch tables (Batch.vertex_base),
           as the client draws them (MapObjRender.cpp: vertexList +
           gxBatch.vertStart). Read that way, every batch's triangles have the
           batch's own material in MOPY. (Read from vertex 0, 3 964 batches
           seemed to differ: windows got the uv of the roof they overlapped.)

MOLV / MOLM / MOLD (light maps), MOLR, MODR, MOBN / MOBR (BSP), MLIQ
(liquid) and anything else are kept unparsed in WmoGroup.raw.
"""

import struct
from dataclasses import dataclass, field, replace

import numpy as np

from libs.wdt.chunks import Chunk, walk_chunks
from libs.wmo.root import WmoError

HEADER_SIZE = 128
_HEADER = struct.Struct("<III6fIHH4Bi16H16HI8x")  # ..., box, pad, portal start, count (u16), ...
_BATCH = struct.Struct("<BB6hHHHHBB")
COLLISION_ONLY = 0xFF
REQUIRED = ("MOPY", "MOVT", "MONR", "MOTV", "MOCV", "MOIN", "MOBA")


@dataclass(frozen=True, slots=True)
class Batch:
    light_map: int
    material: int  # index into WmoRoot.materials
    bounds: tuple[int, int, int, int, int, int]
    start: int  # first index in WmoGroup.indices
    count: int  # number of indices
    min_vertex: int  # relative to vertex_base, like the batch's indices
    max_vertex: int
    flags: int
    vertex_base: int = 0  # vertex start of the batch's range in the header tables


@dataclass(frozen=True)
class WmoGroup:
    name_offset: int
    description_offset: int
    flags: int
    bounds: tuple[float, float, float, float, float, float]
    portal_start: int
    portal_count: int
    fog_ids: tuple[int, int, int, int]
    liquid_type: int
    batch_tables: tuple[
        int, ...
    ]  # 2 x 4 x (vertex start, vertex count, batch start, batch count): interior, exterior
    group_id: int
    triangle_flags: np.ndarray  # (T,) uint8
    triangle_materials: np.ndarray  # (T,) uint8; 0xFF = collision only
    positions: np.ndarray  # (V,) x 3 float32, group-local, game axes
    normals: np.ndarray  # (V, 3) float32
    uv: np.ndarray  # (V, 2) float32
    colors: np.ndarray  # (V, 4) uint8, B G R A
    indices: np.ndarray  # (I,) uint16
    batches: tuple[Batch, ...]
    raw: dict[str, bytes] = field(default_factory=dict)


def parse_group(data: bytes, mogp: Chunk) -> WmoGroup:
    if mogp.size < HEADER_SIZE:
        raise WmoError(f"MOGP at {mogp.offset} is only {mogp.size} bytes")
    header = _HEADER.unpack_from(data, mogp.data_offset)
    chunks = {chunk.tag: chunk for chunk in walk_chunks(data, mogp.data_offset + HEADER_SIZE, mogp.end)}
    missing = [tag for tag in REQUIRED if tag not in chunks]
    if missing:
        raise WmoError(f"MOGP at {mogp.offset} lacks {missing}")
    mopy = _array(data, chunks["MOPY"], np.uint8, 4)
    positions = _array(data, chunks["MOVT"], "<f4", 3)
    vertex_count = len(positions)
    if vertex_count != 3 * len(mopy):
        raise WmoError(f"MOGP at {mogp.offset}: {vertex_count} vertices for {len(mopy)} triangles")
    group = WmoGroup(
        name_offset=header[0],
        description_offset=header[1],
        flags=header[2],
        bounds=(header[3], header[4], header[5], header[6], header[7], header[8]),
        portal_start=header[10],
        portal_count=header[11],
        fog_ids=(header[12], header[13], header[14], header[15]),
        liquid_type=header[16],
        batch_tables=tuple(header[17:49]),
        group_id=header[49],
        triangle_flags=mopy[:, 0].copy(),
        triangle_materials=mopy[:, 2].copy(),
        positions=positions,
        normals=_per_vertex(data, chunks["MONR"], "<f4", 3, vertex_count),
        uv=_per_vertex(data, chunks["MOTV"], "<f4", 2, vertex_count),
        colors=_per_vertex(data, chunks["MOCV"], np.uint8, 4, vertex_count),
        indices=_array(data, chunks["MOIN"], "<u2", 1).ravel(),
        batches=_with_vertex_bases(_batches(data, chunks["MOBA"]), header[17:49], mogp),
        raw={
            tag: data[chunk.data_offset : chunk.end] for tag, chunk in chunks.items() if tag not in REQUIRED
        },
    )
    _check_batches(group, mogp)
    return group


def _array(data: bytes, chunk: Chunk, dtype: str | type, width: int) -> np.ndarray:
    item = np.dtype(dtype).itemsize * width
    if chunk.size % item:
        raise WmoError(f"{chunk.tag} at {chunk.offset} is {chunk.size} bytes, not a multiple of {item}")
    values = np.frombuffer(data, dtype, chunk.size // np.dtype(dtype).itemsize, chunk.data_offset)
    return values.reshape(-1, width).copy()


def _per_vertex(data: bytes, chunk: Chunk, dtype: str | type, width: int, count: int) -> np.ndarray:
    values = _array(data, chunk, dtype, width)
    if len(values) != count:
        raise WmoError(f"{chunk.tag} has {len(values)} entries for {count} vertices")
    return values


def _batches(data: bytes, chunk: Chunk) -> tuple[Batch, ...]:
    if chunk.size % _BATCH.size:
        raise WmoError(f"MOBA is {chunk.size} bytes, not a multiple of {_BATCH.size}")
    batches = []
    for offset in range(chunk.data_offset, chunk.end, _BATCH.size):
        light_map, material, *box, start, count, low, high, flags, _pad = _BATCH.unpack_from(data, offset)
        bounds = (box[0], box[1], box[2], box[3], box[4], box[5])
        batches.append(Batch(light_map, material, bounds, start, count, low, high, flags))
    return tuple(batches)


BATCH_RANGES = 8  # two tables (interior, exterior) of four ranges


def _with_vertex_bases(batches: tuple[Batch, ...], tables: tuple[int, ...], mogp: Chunk) -> tuple[Batch, ...]:
    """Each batch with the vertex start of the table range that holds it."""
    bases: list[int | None] = [None] * len(batches)
    for item in range(BATCH_RANGES):
        vertex_start, _vertex_count, batch_start, batch_count = tables[item * 4 : item * 4 + 4]
        for number in range(batch_start, batch_start + batch_count):
            if number >= len(batches) or bases[number] is not None:
                raise WmoError(f"MOGP at {mogp.offset}: batch tables list batch {number} wrongly")
            bases[number] = vertex_start
    if any(base is None for base in bases):
        raise WmoError(f"MOGP at {mogp.offset}: the batch tables leave batches out")
    return tuple(
        replace(batch, vertex_base=int(base or 0)) for batch, base in zip(batches, bases, strict=True)
    )


def _check_batches(group: WmoGroup, mogp: Chunk) -> None:
    for batch in group.batches:
        if batch.start + batch.count > len(group.indices) or batch.count % 3:
            raise WmoError(
                f"MOGP at {mogp.offset}: batch indices {batch.start}+{batch.count} of {len(group.indices)}"
            )
        used = group.indices[batch.start : batch.start + batch.count]
        if len(used) and (int(used.min()) < batch.min_vertex or int(used.max()) > batch.max_vertex):
            raise WmoError(
                f"MOGP at {mogp.offset}: batch uses vertices outside {batch.min_vertex}..{batch.max_vertex}"
            )
        if batch.vertex_base + batch.max_vertex >= len(group.positions):
            raise WmoError(
                f"MOGP at {mogp.offset}: batch vertex {batch.vertex_base}+{batch.max_vertex}"
                f" of {len(group.positions)}"
            )
