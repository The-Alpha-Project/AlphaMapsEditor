#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Bones of an MDX model (BONE) and the geosets that turn to face the camera.

    bones = read_bones(model)              -> list[Bone]
    pivots = billboard_pivots(model)       -> {geoset index: pivot (x, y, z)}

0.5.3 layout, checked on Elwynn's LampPost.mdx:

    BONE   count (u32), then per bone: node (its own size first: name[80],
           object id, parent id, flags, then tracks up to the node's size),
           geoset id (i32), geoset animation id (u32)

A bone with flag 0x08 is billboarded: the client turns it so that it faces
the camera (a lamp's glow quad, a candle flame). A geoset whose vertices all
hang on billboarded bones (GEOS MATS lists the bones by object id) is turned
the same way around its bone's pivot (PIVT). Lock-axis billboards
(0x10 / 0x20 / 0x40) and billboarded parents are not handled.
"""

import struct
from dataclasses import dataclass

from libs.mdx.model import MdxError, MdxModel

_NODE = struct.Struct("<I80siiI")  # size, name, object id, parent id, flags
_PIVOT = struct.Struct("<3f")
BILLBOARDED = 0x08
MAX_BONES = 4096


@dataclass(frozen=True)
class Bone:
    object_id: int
    name: str
    parent: int
    flags: int
    geoset: int


def read_bones(model: MdxModel) -> list[Bone]:
    raw = model.chunks.get("BONE", b"")
    if not raw:
        return []
    count = struct.unpack_from("<I", raw, 0)[0]
    if count > MAX_BONES:
        raise MdxError(f"BONE says {count} bones")
    bones = []
    offset = 4
    for _ in range(count):
        if offset + _NODE.size + 8 > len(raw):
            raise MdxError(f"BONE record at {offset} runs past the end")
        node_size, name, object_id, parent, flags = _NODE.unpack_from(raw, offset)
        if node_size < _NODE.size or offset + node_size + 8 > len(raw):
            raise MdxError(f"BONE node at {offset} has size {node_size}")
        geoset = struct.unpack_from("<i", raw, offset + node_size)[0]
        bones.append(Bone(object_id, name.split(b"\0", 1)[0].decode("latin-1"), parent, flags, geoset))
        offset += node_size + 8
    return bones


def billboard_pivots(model: MdxModel) -> dict[int, tuple[float, float, float]]:
    """Geoset index -> the pivot it turns around, for geosets hung only on billboarded bones."""
    bones = {bone.object_id: bone for bone in read_bones(model)}
    pivots = model.chunks.get("PIVT", b"")
    found: dict[int, tuple[float, float, float]] = {}
    for index, geoset in enumerate(model.geosets):
        mats = geoset.arrays.get("MATS")
        if mats is None or len(mats) == 0:
            continue
        used = {int(value) for value in mats.ravel()}
        if not all(object_id in bones and bones[object_id].flags & BILLBOARDED for object_id in used):
            continue
        first = min(used)
        if (first + 1) * _PIVOT.size > len(pivots):
            continue
        found[index] = _PIVOT.unpack_from(pivots, first * _PIVOT.size)
    return found
