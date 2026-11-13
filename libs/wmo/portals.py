#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Portals of a v14 WMO (MOPV, MOPT, MOPR in the root's MOMO).

    portals = read_portals(root)   -> Portals

Layout, as the 0.5.3 client reads it (WorldClient/CMapObj.h: SMOPortal,
SMOPortalRef):

    MOPV   3 floats per portal vertex, WMO-local game axes
    MOPT   20 bytes per portal: first vertex (u16), vertex count (u16), plane (normal 3 floats, d)
    MOPR   8 bytes per reference: portal (u16), group on the other side (u16), side (i16), filler

A group's references are MOPR[portal start : portal start + portal count]
(its MOGP header). The client walks them from the camera's group
(MapObjRender.cpp: RRenderThruPortals); a reference counts when the camera
is on its side of the plane: (normal . camera + d) x side >= 0.
"""

import struct
from dataclasses import dataclass

import numpy as np

from libs.wmo.root import WmoError, WmoRoot

_PORTAL = struct.Struct("<HH4f")
_REFERENCE = struct.Struct("<HHhH")


@dataclass(frozen=True)
class Portals:
    vertices: np.ndarray  # (V, 3) float32, WMO-local game axes
    portals: tuple[tuple[int, int, tuple[float, float, float], float], ...]  # first vertex, count, normal, d
    references: tuple[tuple[int, int, int], ...]  # portal, group, side


def read_portals(root: WmoRoot) -> Portals:
    raw_vertices = root.raw.get("MOPV", b"")
    raw_portals = root.raw.get("MOPT", b"")
    raw_references = root.raw.get("MOPR", b"")
    if len(raw_vertices) % 12 or len(raw_portals) % _PORTAL.size or len(raw_references) % _REFERENCE.size:
        raise WmoError(
            f"portal chunks of {len(raw_vertices)}, {len(raw_portals)}, {len(raw_references)} bytes"
        )
    vertices = np.frombuffer(raw_vertices, dtype="<f4").reshape(-1, 3).astype(np.float32)
    portals = []
    for offset in range(0, len(raw_portals), _PORTAL.size):
        start, count, nx, ny, nz, d = _PORTAL.unpack_from(raw_portals, offset)
        if start + count > len(vertices):
            raise WmoError(f"portal at {offset} uses vertices {start}..{start + count} of {len(vertices)}")
        portals.append((start, count, (nx, ny, nz), d))
    references = []
    for offset in range(0, len(raw_references), _REFERENCE.size):
        portal, group, side, _filler = _REFERENCE.unpack_from(raw_references, offset)
        if portal >= len(portals):
            raise WmoError(f"portal reference at {offset} names portal {portal} of {len(portals)}")
        references.append((portal, group, side))
    return Portals(vertices, tuple(portals), tuple(references))
