#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The root of a v14 WMO: the MOMO chunk.

    parse_root(data, momo) -> WmoRoot

MOMO wraps what v17 keeps at the top level. Layout verified on all 492
WMOs of the 0.5.3 client (docs/FORMAT_053.md):

    MOHD   64 bytes: counts (materials, groups, portals, lights, doodad
           names, doodad defs, doodad sets), ambient colour, WMO id, rest kept raw
    MOTX   texture names, referenced by offset
    MOMT   44 bytes per material: version (5), flags, blend mode, texture 1,
           sidn colour, frame sidn colour, texture 2, diffuse colour,
           ground type, 8 bytes padding
    MOGN   group names, by offset
    MOGI   40 bytes per group: file offset and size of its MOGP, flags,
           bounding box, name offset
    MODS   32 bytes per doodad set: name (20), first doodad, count, padding
    MODN   doodad model names, by offset (written .MDL or .MDX; the files are .mdx)
    MODD   40 bytes per doodad: name offset (24 bits) + flags (8 bits),
           position, rotation quaternion (x, y, z, w), scale, colour (BGRA)

MOHD's doodad def count does not always match MODD (84 files); the size of
MODD decides. Every other chunk in MOMO (portals, lights, fog, MCVP) is
kept unparsed in WmoRoot.raw.
"""

import struct
from dataclasses import dataclass, field

from libs.wdt.chunks import Chunk, WdtError, names_by_offset, walk_chunks

_MOHD = struct.Struct("<7I4BI")
_MOMT = struct.Struct("<9I8x")
_MOGI = struct.Struct("<III6fi")
_MODS = struct.Struct("<20sIII")
_MODD = struct.Struct("<I3f4ff4B")
REQUIRED = ("MOHD", "MOTX", "MOMT", "MOGN", "MOGI", "MODS", "MODN", "MODD")


class WmoError(WdtError):
    """The data is not a v14 WMO in the expected shape."""


@dataclass(frozen=True, slots=True)
class WmoMaterial:
    version: int
    # 0x01 unlit, 0x04 two-sided, 0x08 exterior light, 0x10 night glow, 0x20 window, 0x40/0x80 clamp s/t
    flags: int
    blend_mode: int  # 0 opaque, 1 alpha test, 2 alpha blend (3+ additive/modulate in later versions)
    texture1: str | None
    sidn_color: int  # BGRA
    frame_sidn_color: int
    texture2: str | None
    diffuse_color: int
    ground_type: int


@dataclass(frozen=True, slots=True)
class GroupInfo:
    offset: int  # of the MOGP chunk header in the file
    size: int
    flags: int
    bounds: tuple[float, float, float, float, float, float]
    name: str | None


@dataclass(frozen=True, slots=True)
class DoodadSet:
    name: str
    start: int
    count: int


@dataclass(frozen=True, slots=True)
class DoodadDef:
    model: str  # as written in MODN
    flags: int
    position: tuple[float, float, float]  # WMO-local, game axes
    rotation: tuple[float, float, float, float]  # quaternion x, y, z, w
    scale: float
    color: tuple[int, int, int, int]  # B, G, R, A


@dataclass(frozen=True)
class WmoRoot:
    group_count: int
    ambient_color: tuple[int, int, int, int]  # B, G, R, A
    wmo_id: int
    materials: tuple[WmoMaterial, ...]
    groups: tuple[GroupInfo, ...]
    doodad_sets: tuple[DoodadSet, ...]
    doodads: tuple[DoodadDef, ...]
    raw: dict[str, bytes] = field(default_factory=dict)  # MOPV, MOPT, MOPR, MOLT, MFOG, MCVP ...


def parse_root(data: bytes, momo: Chunk) -> WmoRoot:
    chunks = {chunk.tag: chunk for chunk in walk_chunks(data, momo.data_offset, momo.end)}
    missing = [tag for tag in REQUIRED if tag not in chunks]
    if missing:
        raise WmoError(f"MOMO lacks {missing}")
    counts = _MOHD.unpack_from(data, chunks["MOHD"].data_offset)
    textures = names_by_offset(_body(data, chunks["MOTX"]))
    group_names = names_by_offset(_body(data, chunks["MOGN"]))
    doodad_names = names_by_offset(_body(data, chunks["MODN"]))
    return WmoRoot(
        group_count=counts[1],
        ambient_color=(counts[7], counts[8], counts[9], counts[10]),
        wmo_id=counts[11],
        materials=tuple(_materials(data, chunks["MOMT"], textures)),
        groups=tuple(_groups(data, chunks["MOGI"], group_names)),
        doodad_sets=tuple(_doodad_sets(data, chunks["MODS"])),
        doodads=tuple(_doodads(data, chunks["MODD"], doodad_names)),
        raw={tag: _body(data, chunk) for tag, chunk in chunks.items() if tag not in REQUIRED},
    )


def _body(data: bytes, chunk: Chunk) -> bytes:
    return data[chunk.data_offset : chunk.end]


def _records(chunk: Chunk, size: int) -> range:
    if chunk.size % size:
        raise WmoError(f"{chunk.tag} is {chunk.size} bytes, not a multiple of {size}")
    return range(chunk.data_offset, chunk.end, size)


def _materials(data: bytes, chunk: Chunk, textures: dict[int, str]) -> list[WmoMaterial]:
    materials = []
    for offset in _records(chunk, _MOMT.size):
        version, flags, blend, texture1, sidn, frame, texture2, diffuse, ground = _MOMT.unpack_from(
            data, offset
        )
        materials.append(
            WmoMaterial(
                version,
                flags,
                blend,
                textures.get(texture1),
                sidn,
                frame,
                textures.get(texture2),
                diffuse,
                ground,
            )
        )
    return materials


def _groups(data: bytes, chunk: Chunk, names: dict[int, str]) -> list[GroupInfo]:
    groups = []
    for offset in _records(chunk, _MOGI.size):
        position, size, flags, *bounds, name = _MOGI.unpack_from(data, offset)
        box = (bounds[0], bounds[1], bounds[2], bounds[3], bounds[4], bounds[5])
        groups.append(GroupInfo(position, size, flags, box, names.get(name) if name >= 0 else None))
    return groups


def _doodad_sets(data: bytes, chunk: Chunk) -> list[DoodadSet]:
    sets = []
    for offset in _records(chunk, _MODS.size):
        name, start, count, _pad = _MODS.unpack_from(data, offset)
        sets.append(DoodadSet(name.split(b"\0", 1)[0].decode("latin-1"), start, count))
    return sets


def _doodads(data: bytes, chunk: Chunk, names: dict[int, str]) -> list[DoodadDef]:
    doodads = []
    for offset in _records(chunk, _MODD.size):
        packed, x, y, z, qx, qy, qz, qw, scale, b, g, r, a = _MODD.unpack_from(data, offset)
        name_offset = packed & 0xFFFFFF
        if name_offset not in names:
            raise WmoError(f"MODD at {offset} names offset {name_offset}, which is not in MODN")
        doodads.append(
            DoodadDef(names[name_offset], packed >> 24, (x, y, z), (qx, qy, qz, qw), scale, (b, g, r, a))
        )
    return doodads
