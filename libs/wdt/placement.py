#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Doodad (MDDF) and WMO (MODF) placements, and where they put a model in the world.

    parse_doodads(data, names) -> list[DoodadPlacement]     MDDF, 36 bytes each
    parse_wmos(data, names) -> list[WmoPlacement]           MODF, 64 bytes each
    placement_matrix(placement, offset) -> (4, 4) float64   model space -> world, game axes

Positions in MDDF/MODF are not world coordinates: the file stores
(X, Y, Z) with Y up. In the world (x north, y west, z up):

    x = offset - Z,   y = offset - X,   z = Y

with offset = TILE_OFFSET (17066.67, the map's centre) for placements in a
tile, and GLOBAL_OFFSET (0) for the global WMO of a WMO-only map (dungeon).
That is the client's own rule (CMap::CreateMapObjDef adds the caller's
position: CMapChunk passes (17066.666, 17066.666, 0), the global MODF
(0, 0, 0)). Verified: with offset 0 every creature spawn of Blackfathom,
Wailing Caverns and Uldaman lies inside its instance WMO, with 17066 none.

Rotations are degrees (a, b, c); the model is rotated about its own x by
c, then y by a, then z by b + 180, then moved into place. Doodad scale is
u16 / 1024. Name indices count entries of the WDT's MDNM / MONM lists.
The same convention is used by alpha-core's map extractor. Verified on
0.5.3 data: each MODF also stores the placed WMO's world bounding box,
and placement_matrix reproduces it (tests/libs/wmo).
"""

import math
import struct
from dataclasses import dataclass

import numpy as np

from libs.wdt.chunks import WdtError
from libs.wdt.geometry import X_MAX

_MDDF = struct.Struct("<II3f3fHH")
_MODF = struct.Struct("<II3f3f6fHHHH")
DOODAD_SCALE_ONE = 1024


@dataclass(frozen=True, slots=True)
class DoodadPlacement:
    model: str  # MDNM name as written
    unique_id: int
    position: tuple[float, float, float]  # as stored (X, Y, Z)
    rotation: tuple[float, float, float]  # degrees, as stored
    scale: float
    flags: int


@dataclass(frozen=True, slots=True)
class WmoPlacement:
    model: str  # MONM name as written
    unique_id: int
    position: tuple[float, float, float]
    rotation: tuple[float, float, float]
    extents: tuple[float, float, float, float, float, float]  # world bounds as stored: min X Y Z, max X Y Z
    flags: int
    doodad_set: int
    name_set: int

    @property
    def scale(self) -> float:
        return 1.0


def parse_doodads(data: bytes, names: list[str]) -> list[DoodadPlacement]:
    if len(data) % _MDDF.size:
        raise WdtError(f"MDDF is {len(data)} bytes, not a multiple of {_MDDF.size}")
    placements = []
    for offset in range(0, len(data), _MDDF.size):
        index, unique, x, y, z, a, b, c, scale, flags = _MDDF.unpack_from(data, offset)
        placements.append(
            DoodadPlacement(
                _name(names, index), unique, (x, y, z), (a, b, c), scale / DOODAD_SCALE_ONE, flags
            )
        )
    return placements


def parse_wmos(data: bytes, names: list[str]) -> list[WmoPlacement]:
    if len(data) % _MODF.size:
        raise WdtError(f"MODF is {len(data)} bytes, not a multiple of {_MODF.size}")
    placements = []
    for offset in range(0, len(data), _MODF.size):
        index, unique, x, y, z, a, b, c, *box, flags, doodad_set, name_set, _pad = _MODF.unpack_from(
            data, offset
        )
        extents = (box[0], box[1], box[2], box[3], box[4], box[5])
        placements.append(
            WmoPlacement(
                _name(names, index), unique, (x, y, z), (a, b, c), extents, flags, doodad_set, name_set
            )
        )
    return placements


TILE_OFFSET = X_MAX
GLOBAL_OFFSET = 0.0


def world_position(
    stored: tuple[float, float, float], offset: float = TILE_OFFSET
) -> tuple[float, float, float]:
    return offset - stored[2], offset - stored[0], stored[1]


def placement_matrix(placement: DoodadPlacement | WmoPlacement, offset: float = TILE_OFFSET) -> np.ndarray:
    """Model space (game axes) -> world (game axes), as a 4 x 4 matrix."""
    a, b, c = (math.radians(value) for value in placement.rotation)
    rotation = _rotate_z(b + math.pi) @ _rotate_y(a) @ _rotate_x(c)
    matrix = np.eye(4)
    matrix[:3, :3] = rotation * placement.scale
    matrix[:3, 3] = world_position(placement.position, offset)
    return matrix


def world_bounds(placement: WmoPlacement, offset: float = TILE_OFFSET) -> tuple[np.ndarray, np.ndarray]:
    """The stored extents as world (min, max) corners, game axes."""
    low = np.array(world_position((placement.extents[3], placement.extents[1], placement.extents[5]), offset))
    high = np.array(
        world_position((placement.extents[0], placement.extents[4], placement.extents[2]), offset)
    )
    return low, high


def _name(names: list[str], index: int) -> str:
    if not 0 <= index < len(names):
        raise WdtError(f"placement names entry {index} of {len(names)}")
    return names[index]


def _rotate_x(angle: float) -> np.ndarray:
    cos, sin = math.cos(angle), math.sin(angle)
    return np.array([[1.0, 0.0, 0.0], [0.0, cos, -sin], [0.0, sin, cos]])


def _rotate_y(angle: float) -> np.ndarray:
    cos, sin = math.cos(angle), math.sin(angle)
    return np.array([[cos, 0.0, sin], [0.0, 1.0, 0.0], [-sin, 0.0, cos]])


def _rotate_z(angle: float) -> np.ndarray:
    cos, sin = math.cos(angle), math.sin(angle)
    return np.array([[cos, -sin, 0.0], [sin, cos, 0.0], [0.0, 0.0, 1.0]])
