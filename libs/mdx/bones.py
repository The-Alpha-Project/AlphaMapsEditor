#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Bones of an MDX model (BONE) and the geosets that turn to face the camera.

    bones = read_bones(model)              -> list[Bone]
    pivots = vertex_pivots(model, geoset)  -> (V, 4) float32 or None

0.5.3 layout, checked on Elwynn's LampPost.mdx:

    BONE   count (u32), then per bone: node (its own size first: name[80],
           object id, parent id, flags, then tracks up to the node's size),
           geoset id (i32), geoset animation id (u32)

A bone with flag 0x08 is billboarded: the client turns it so that it faces
the camera (a lamp's glow quad, a candle flame). A vertex hangs on the bones
of its matrix group (GEOS: GNDX gives the group per vertex, MTGC the size of
each group, MATS their bones by object id, group after group); a vertex
whose group's bones are all billboarded turns around the first one's pivot
(PIVT). One geoset can hold several such quads on several bones (the three
flames of a candelabra), so the pivot is per vertex. Lock-axis billboards
(0x10 / 0x20 / 0x40) and billboarded parents are not handled.
"""

import struct
from dataclasses import dataclass

import numpy as np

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


def vertex_pivots(model: MdxModel, geoset_index: int) -> np.ndarray | None:
    """(V, 4) per vertex: its billboard pivot (x, y, z, model axes) and 1, or zeros; None if none turn."""
    geoset = model.geosets[geoset_index]
    groups, sizes, mats = (geoset.arrays.get(tag) for tag in ("GNDX", "MTGC", "MATS"))
    if groups is None or sizes is None or mats is None or len(sizes) == 0:
        return None
    bones = {bone.object_id: bone for bone in read_bones(model)}
    pivots = model.chunks.get("PIVT", b"")
    flat_mats = [int(value) for value in mats.ravel()]
    starts = np.concatenate([[0], np.cumsum(sizes.ravel())]).astype(int)
    per_group = np.zeros((len(starts) - 1, 4), dtype=np.float32)
    for group in range(len(starts) - 1):
        members = flat_mats[starts[group] : starts[group + 1]]
        if not members or not all(m in bones and bones[m].flags & BILLBOARDED for m in members):
            continue
        if (members[0] + 1) * _PIVOT.size > len(pivots):
            continue
        per_group[group, :3] = _PIVOT.unpack_from(pivots, members[0] * _PIVOT.size)
        per_group[group, 3] = 1.0
    if not per_group[:, 3].any():
        return None
    vertex_groups = groups.ravel().astype(int)
    if len(vertex_groups) != len(geoset.positions) or vertex_groups.max(initial=0) >= len(per_group):
        raise MdxError(f"geoset {geoset_index}: vertex groups do not match MTGC")
    result: np.ndarray = per_group[vertex_groups]
    return result
