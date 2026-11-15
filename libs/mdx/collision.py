#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The collision box of an MDX model (CLID), as the client reads it.

    box = read_collision_box(model)   -> (min x, y, z, max x, y, z) or None

The client bounds the CLID vertices (Engine/Source/Model/CollisionData.cpp
CollisionDataCreate: CAaBox::Bounding) and sizes a unit's collision box from
it times the unit's scale (Object/Movement.cpp SetCollisionBox); a unit swims
in liquid deeper than 0.75 x that box's height (Unit_C.cpp
UpdateSwimmingStatus). 0.5.3 layout, checked on the character and creature
models:

    CLID   'VRTX', count (u32), count x 3 floats, then 'TRI ' and 'NRMS'
           (not needed for the box)
"""

import struct

from libs.mdx.model import MdxError, MdxModel

_COUNT = struct.Struct("<4sI")
_VERTEX = struct.Struct("<3f")
MAX_VERTICES = 65536


def read_collision_box(model: MdxModel) -> tuple[float, float, float, float, float, float] | None:
    raw = model.chunks.get("CLID")
    if raw is None or len(raw) < _COUNT.size:
        return None
    tag, count = _COUNT.unpack_from(raw, 0)
    if tag != b"VRTX" or count > MAX_VERTICES or _COUNT.size + count * _VERTEX.size > len(raw):
        raise MdxError(f"CLID: expected VRTX with up to {MAX_VERTICES} vertices, found {tag!r} x {count}")
    if count == 0:
        return None
    vertices = [_VERTEX.unpack_from(raw, _COUNT.size + index * _VERTEX.size) for index in range(count)]
    low = tuple(min(vertex[axis] for vertex in vertices) for axis in range(3))
    high = tuple(max(vertex[axis] for vertex in vertices) for axis in range(3))
    return (low[0], low[1], low[2], high[0], high[1], high[2])
