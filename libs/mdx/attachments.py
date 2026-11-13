#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Attachment points of an MDX model (ATCH and PIVT), in the bind pose.

    points = read_attachments(model)   -> list[Attachment]

The client links item models (helmets, shoulder pads, weapons) and effects
to these points by id (ModelAddLink). 0.5.3 layout, checked on the
character models:

    ATCH   count (u32), an unknown u32, then per attachment:
           size (u32, the whole record), node (its own size first: name[80],
           object id, parent id, flags), attachment id (u32), then tracks
           (KATV) up to the record's end, not decoded
    PIVT   3 floats per object id: the node's pivot in model space

In the bind pose every node is at its pivot without rotation, so an
attachment's position is its pivot. Positions are in the model's own axes
(x forward, y left, z up), as the geometry.
"""

import struct
from dataclasses import dataclass

from libs.mdx.model import MdxError, MdxModel

_HEADER = struct.Struct("<II")
_NODE = struct.Struct("<I80siiI")  # size, name, object id, parent id, flags
_PIVOT = struct.Struct("<3f")
MAX_ATTACHMENTS = 256


@dataclass(frozen=True)
class Attachment:
    id: int
    name: str
    position: tuple[float, float, float]


def read_attachments(model: MdxModel) -> list[Attachment]:
    raw = model.chunks.get("ATCH", b"")
    pivots = model.chunks.get("PIVT", b"")
    if not raw:
        return []
    count = _HEADER.unpack_from(raw, 0)[0]
    if count > MAX_ATTACHMENTS:
        raise MdxError(f"ATCH says {count} attachments")
    found: list[Attachment] = []
    offset = _HEADER.size
    for _ in range(count):
        if offset + 4 + _NODE.size + 4 > len(raw):
            raise MdxError(f"ATCH record at {offset} runs past the end")
        size = struct.unpack_from("<I", raw, offset)[0]
        node_size, name, object_id, _parent, _flags = _NODE.unpack_from(raw, offset + 4)
        if size < 4 + node_size + 4 or offset + size > len(raw):
            raise MdxError(f"ATCH record at {offset} has size {size}, node {node_size}")
        attachment_id = struct.unpack_from("<I", raw, offset + 4 + node_size)[0]
        pivot_offset = object_id * _PIVOT.size
        if object_id < 0 or pivot_offset + _PIVOT.size > len(pivots):
            raise MdxError(f"attachment {attachment_id} has object {object_id} without a pivot")
        x, y, z = _PIVOT.unpack_from(pivots, pivot_offset)
        found.append(Attachment(attachment_id, name.split(b"\0", 1)[0].decode("latin-1"), (x, y, z)))
        offset += size
    return found
