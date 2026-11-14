#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The animated nodes of an MDX model: bones, helpers, attachments and particle emitters.

    nodes = read_nodes(model)   -> list[Node]

Every node is the client's generic object (MDLFile/GenObject.cpp: ReadBinGenObject): its size
(u32, the node itself), name[80], object id, parent id (-1: none), flags, then tracks up to its
size: KGTR translation (3 floats), KGRT rotation (packed quaternions), KGSC scale (3 floats)
(libs/mdx/tracks.py). Where the chunks keep them (0.5.3):

    BONE   count, then per bone: node, geoset id (i32), geoset animation id (u32)
    HELP   count, then nodes
    ATCH   count, an unknown u32, then per attachment: record size, node, attachment id, ...
    PRE2   count, then per emitter: record size, node, ...

Bones hang under bones or helpers (all but 51 of 18 515 bones in the client's files: those few,
in gnome helmets, name a parent of another kind and count as roots here). A node's pivot is
PIVT[object id]. The client poses a node (Anim/Anim.cpp: TransformObjectView, PlaceObject;
Anim/Transform.cpp): M = M_parent * T(pivot) * T(translation) * R(rotation) * S(scale) * T(-pivot);
a vertex takes the average of its matrix group's bone matrices (Model/ModelAnim.cpp: BuildPrimBone).
"""

import struct
from dataclasses import dataclass, replace

from libs.mdx.model import MdxError, MdxModel
from libs.mdx.tracks import Kind, Track, read_track

_NODE = struct.Struct("<I80siiI")  # size, name, object id, parent id, flags
_PIVOT = struct.Struct("<3f")
_TAGS = {
    "KGTR": ("translation", Kind.VECTOR),
    "KGRT": ("rotation", Kind.QUATERNION),
    "KGSC": ("scale", Kind.VECTOR),
}
MAX_NODES = 4096


@dataclass(frozen=True)
class Node:
    kind: str  # "bone", "helper", "attachment", "emitter"
    object_id: int
    name: str
    parent: int
    flags: int
    pivot: tuple[float, float, float]  # model axes
    translation: Track | None
    rotation: Track | None
    scale: Track | None
    attachment_id: int = -1  # attachments: the id the client links items to
    geoset: int = -1  # bones: the geoset whose visibility hides the bone's subtree (-1: none)


def read_nodes(model: MdxModel) -> list[Node]:
    pivots = model.chunks.get("PIVT", b"")
    nodes: list[Node] = []
    raw = model.chunks.get("BONE", b"")
    offset = 4
    for _ in range(_count(raw)):
        node, size = _node(raw, offset, "bone", pivots)
        geoset = struct.unpack_from("<i", raw, offset + size)[0]
        nodes.append(replace(node, geoset=int(geoset)))
        offset += size + 8
    raw = model.chunks.get("HELP", b"")
    offset = 4
    for _ in range(_count(raw)):
        node, size = _node(raw, offset, "helper", pivots)
        nodes.append(node)
        offset += size
    raw = model.chunks.get("ATCH", b"")
    offset = 8
    for _ in range(_count(raw)):
        record = _record(raw, offset, "ATCH")
        node, size = _node(raw, offset + 4, "attachment", pivots)
        if record < 4 + size + 4:
            raise MdxError(f"ATCH record at {offset} has size {record}, its node {size}")
        attachment_id = struct.unpack_from("<I", raw, offset + 4 + size)[0]
        nodes.append(replace(node, attachment_id=int(attachment_id)))
        offset += record
    raw = model.chunks.get("PRE2", b"")
    offset = 4
    for _ in range(_count(raw)):
        record = _record(raw, offset, "PRE2")
        node, size = _node(raw, offset + 4, "emitter", pivots)
        if record < 4 + size:
            raise MdxError(f"PRE2 record at {offset} has size {record}, its node {size}")
        nodes.append(node)
        offset += record
    return nodes


def _record(raw: bytes, offset: int, tag: str) -> int:
    """A record's size, which must hold at least a node header and stay inside the chunk (never 0)."""
    if offset + 4 > len(raw):
        raise MdxError(f"{tag} record at {offset} runs past the end")
    record = int(struct.unpack_from("<I", raw, offset)[0])
    if record < 4 + _NODE.size or offset + record > len(raw):
        raise MdxError(f"{tag} record at {offset} has size {record}")
    return record


def _count(raw: bytes) -> int:
    if len(raw) < 4:
        return 0
    count = int(struct.unpack_from("<I", raw, 0)[0])
    if count > MAX_NODES:
        raise MdxError(f"{count} nodes in a chunk")
    return count


def _node(raw: bytes, offset: int, kind: str, pivots: bytes) -> tuple[Node, int]:
    if offset + _NODE.size > len(raw):
        raise MdxError(f"{kind} node at {offset} runs past the end")
    size, name, object_id, parent, flags = _NODE.unpack_from(raw, offset)
    if size < _NODE.size or offset + size > len(raw):
        raise MdxError(f"{kind} node at {offset} has size {size}")
    tracks: dict[str, Track] = {}
    cursor = offset + _NODE.size
    while cursor < offset + size:
        tag = raw[cursor : cursor + 4].decode("latin-1")
        if tag not in _TAGS:
            raise MdxError(f"{kind} node {object_id}: track {tag!r}")
        field, track_kind = _TAGS[tag]
        tracks[field], cursor = read_track(raw, cursor + 4, track_kind)
    if cursor != offset + size:
        raise MdxError(f"{kind} node {object_id} ends at {cursor}, not {offset + size}")
    pivot = (0.0, 0.0, 0.0)
    if 0 <= object_id and (object_id + 1) * _PIVOT.size <= len(pivots):
        pivot = _PIVOT.unpack_from(pivots, object_id * _PIVOT.size)
    node = Node(
        kind=kind,
        object_id=int(object_id),
        name=name.split(b"\0", 1)[0].decode("latin-1"),
        parent=int(parent),
        flags=int(flags),
        pivot=(float(pivot[0]), float(pivot[1]), float(pivot[2])),
        translation=tracks.get("translation"),
        rotation=tracks.get("rotation"),
        scale=tracks.get("scale"),
    )
    return node, int(size)
