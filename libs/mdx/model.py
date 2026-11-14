#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""MDX models of the 0.5.3 client (MDLX, VERS 1300), static geometry in the bind pose.

    model = read_mdx(data)      -> MdxModel

Every top-level chunk is read generically and kept in MdxModel.chunks as
raw bytes, parsed or not: SEQS, BONE, PIVT, GEOA, ATCH, HELP, LITE, PRE2,
RIBB, EVTS, CLID, CAMS, HTST, TXAN, GLBS. Bones and animations can be
decoded later from there without changing this reader. Decoded now:

    MODL   name and bounds (radius, min, max)
    TEXS   268 bytes per texture: replaceable id, path (260), flags (1 wrap u, 2 wrap v)
    MTLS   count, an unknown u32 (0 in 5 215 of 5 378 files), then materials:
           size, priority plane, layer count, layers. A layer is 28 bytes
           (size, filter mode, shading flags, texture, texture animation,
           coordinate set, alpha) plus optional tracks (KMTA), kept raw.
    GEOS   count, then geosets: size, then tagged arrays with a count each:
           VRTX (3 float), NRMS (3 float), UVAS (sets; each set holds one
           uv per vertex directly, no UVBS), PTYP (1 byte; always 4 =
           triangles), PCNT (u32), PVTX (u16), GNDX (u8), MTGC (u32),
           MATS (u32), BIDX (u32), BWGT (u32); then material id, selection
           group, flags, radius, min, max, extent count and 28 bytes per extent.
    GEOA   28 bytes + tracks per entry: size, geoset, static alpha, colour (3 float), flags;
           animated when KGAO / KGAC tracks follow. Note the order: in 0.5.3 the geoset
           id comes second, not last as in Warcraft III.

Tags here are written forwards ("VRTX"), unlike WDT and WMO. All of this
holds for the 10 530 geosets in the 5 545 MDX files (tests/libs/mdx).
"""

import struct
from dataclasses import dataclass, field

import numpy as np

MAGIC = b"MDLX"
VERSION = 1300
CHUNK = struct.Struct("<4sI")
_TEXTURE = struct.Struct("<I260sI")
_LAYER = struct.Struct("<IIIIiIf")
_GEOSET_TAIL = struct.Struct("<III7fI")
_GEOA = struct.Struct("<IIf3fI")  # size, geoset, alpha, colour, flags
TRIANGLES = 4
MAX_CHUNKS = 1000
MAX_COUNT = 1 << 24
_ARRAYS = {
    "VRTX": ("<f4", 3),
    "NRMS": ("<f4", 3),
    "PTYP": ("u1", 1),
    "PCNT": ("<u4", 1),
    "PVTX": ("<u2", 1),
    "GNDX": ("u1", 1),
    "MTGC": ("<u4", 1),
    "MATS": ("<u4", 1),
    "BIDX": ("<u4", 1),
    "BWGT": ("<u4", 1),
}


class MdxError(Exception):
    """The data is not an MDX model in the expected shape."""


@dataclass(frozen=True, slots=True)
class MdxTexture:
    replaceable_id: int  # 0 = the path; otherwise set per display (11-13 creature skins, 2 hair, ...)
    path: str
    flags: int  # 1 wrap u, 2 wrap v; otherwise clamped


@dataclass(frozen=True, slots=True)
class MdxLayer:
    filter_mode: int  # 0 none, 1 transparent, 2 blend, 3 additive, 4 add alpha, 5 modulate, 6 modulate 2x
    # 0x01 unshaded, 0x02 sphere map, 0x10 two-sided, 0x20 unfogged, 0x40 no depth test, 0x80 no depth write
    shading: int
    texture: int
    texture_animation: int  # -1 none
    coordinate_set: int
    alpha: float
    tracks: bytes  # KMTA and others, undecoded


@dataclass(frozen=True, slots=True)
class MdxMaterial:
    priority_plane: int
    layers: tuple[MdxLayer, ...]


@dataclass(frozen=True)
class MdxGeoset:
    positions: np.ndarray  # (V, 3) float32, model space, game axes
    normals: np.ndarray  # (V, 3) float32
    uv_sets: tuple[np.ndarray, ...]  # each (V, 2) float32
    indices: np.ndarray  # (T, 3) uint16 triangles
    material: int
    selection_group: int
    flags: int
    radius: float
    bounds: tuple[float, float, float, float, float, float]
    arrays: dict[str, np.ndarray] = field(
        default_factory=dict
    )  # GNDX, MTGC, MATS, BIDX, BWGT, PTYP, PCNT as read
    extents: np.ndarray = field(default_factory=lambda: np.zeros((0, 7), np.float32))  # per sequence


@dataclass(frozen=True, slots=True)
class GeosetAnimation:
    geoset: int
    alpha: float  # static alpha; 0 hides the geoset unless animated
    color: tuple[float, float, float]
    flags: int
    animated: bool  # has KGAO / KGAC tracks (not decoded)


@dataclass(frozen=True)
class MdxModel:
    version: int
    name: str
    radius: float
    bounds: tuple[float, float, float, float, float, float]
    textures: tuple[MdxTexture, ...]
    materials: tuple[MdxMaterial, ...]
    geosets: tuple[MdxGeoset, ...]
    geoset_animations: tuple[GeosetAnimation, ...]
    chunks: dict[str, bytes]  # every top-level chunk, raw, decoded or not


def read_mdx(data: bytes) -> MdxModel:
    chunks = _top_level(data)
    if "VERS" not in chunks or "MODL" not in chunks:
        raise MdxError(f"VERS or MODL missing; chunks are {sorted(chunks)}")
    version = struct.unpack_from("<I", chunks["VERS"])[0]
    if version != VERSION:
        raise MdxError(f"MDX version {version}, expected {VERSION}")
    name, radius, bounds = _model(chunks["MODL"])
    materials = _materials(chunks.get("MTLS", b""))
    textures = _textures(chunks.get("TEXS", b""))
    geosets = _geosets(chunks.get("GEOS", b""))
    for index, geoset in enumerate(geosets):
        if geoset.material >= len(materials):
            raise MdxError(f"geoset {index} uses material {geoset.material} of {len(materials)}")
    for material in materials:
        for layer in material.layers:
            if layer.texture >= len(textures):
                raise MdxError(f"a layer uses texture {layer.texture} of {len(textures)}")
    return MdxModel(
        version=version,
        name=name,
        radius=radius,
        bounds=bounds,
        textures=tuple(textures),
        materials=tuple(materials),
        geosets=tuple(geosets),
        geoset_animations=tuple(_geoset_animations(chunks.get("GEOA", b""))),
        chunks=chunks,
    )


def _top_level(data: bytes) -> dict[str, bytes]:
    if data[:4] != MAGIC:
        raise MdxError(f"not an MDX file: starts with {data[:4]!r}")
    chunks: dict[str, bytes] = {}
    offset = len(MAGIC)
    while offset < len(data):
        if len(chunks) >= MAX_CHUNKS or offset + CHUNK.size > len(data):
            raise MdxError(f"bad chunk layout at {offset}")
        raw_tag, size = CHUNK.unpack_from(data, offset)
        tag = raw_tag.decode("latin-1")
        start = offset + CHUNK.size
        if start + size > len(data) or tag in chunks:
            raise MdxError(f"chunk {tag!r} at {offset} (size {size}) is repeated or runs past the end")
        chunks[tag] = data[start : start + size]
        offset = start + size
    return chunks


def _model(raw: bytes) -> tuple[str, float, tuple[float, float, float, float, float, float]]:
    name = raw[:80].split(b"\0", 1)[0].decode("latin-1")
    radius, *corners = struct.unpack_from("<7f", raw, 80 + 260)
    return name, radius, (corners[0], corners[1], corners[2], corners[3], corners[4], corners[5])


def _textures(raw: bytes) -> list[MdxTexture]:
    if len(raw) % _TEXTURE.size:
        raise MdxError(f"TEXS is {len(raw)} bytes, not a multiple of {_TEXTURE.size}")
    textures = []
    for offset in range(0, len(raw), _TEXTURE.size):
        replaceable, path, flags = _TEXTURE.unpack_from(raw, offset)
        textures.append(MdxTexture(replaceable, path.split(b"\0", 1)[0].decode("latin-1"), flags))
    return textures


def _materials(raw: bytes) -> list[MdxMaterial]:
    if not raw:
        return []
    count = struct.unpack_from("<I", raw)[0]
    offset = 8  # count and an unknown u32
    materials = []
    for _ in range(_bounded(count)):
        size, priority, layer_count = struct.unpack_from("<IiI", raw, offset)
        end = offset + size
        position = offset + 12
        layers = []
        for _layer in range(_bounded(layer_count)):
            fields = _LAYER.unpack_from(raw, position)
            layer_size = fields[0]
            if layer_size < _LAYER.size or position + layer_size > end:
                raise MdxError(f"layer of {layer_size} bytes at {position} in a material ending at {end}")
            tracks = raw[position + _LAYER.size : position + layer_size]
            layers.append(MdxLayer(fields[1], fields[2], fields[3], fields[4], fields[5], fields[6], tracks))
            position += layer_size
        if position != end:
            raise MdxError(f"material at {offset} ends at {position}, its size says {end}")
        materials.append(MdxMaterial(priority, tuple(layers)))
        offset = end
    if offset != len(raw):
        raise MdxError(f"MTLS has {len(raw) - offset} bytes after its {count} materials")
    return materials


def _geosets(raw: bytes) -> list[MdxGeoset]:
    if not raw:
        return []
    count = struct.unpack_from("<I", raw)[0]
    offset = 4
    geosets = []
    for _ in range(_bounded(count)):
        if offset + 4 > len(raw):
            raise MdxError(f"GEOS record at {offset} runs past the end")
        size = struct.unpack_from("<I", raw, offset)[0]
        if size < 4 or offset + size > len(raw):  # a size of 0 would read the same record again
            raise MdxError(f"GEOS record at {offset} has size {size}")
        geosets.append(_geoset(raw, offset + 4, offset + size))
        offset += size
    if offset != len(raw):
        raise MdxError(f"GEOS has {len(raw) - offset} bytes after its {count} geosets")
    return geosets


def _geoset(raw: bytes, start: int, end: int) -> MdxGeoset:
    arrays, uv_sets, position = _geoset_arrays(raw, start, end)
    material, selection, flags, radius, *box, extent_count = _GEOSET_TAIL.unpack_from(raw, position)
    extents_at = position + _GEOSET_TAIL.size
    if extents_at + 28 * extent_count != end:
        raise MdxError(f"geoset tail: {extent_count} extents do not fill {end - extents_at} bytes")
    if set(arrays["PTYP"].tolist()) - {TRIANGLES} or int(arrays["PCNT"].sum()) != len(arrays["PVTX"]):
        raise MdxError("geoset primitives are not plain triangle lists")
    vertex_count = len(arrays["VRTX"])
    indices = arrays.pop("PVTX").reshape(-1, 3)
    if len(indices) and int(indices.max()) >= vertex_count:
        raise MdxError(f"geoset index {int(indices.max())} of {vertex_count} vertices")
    return MdxGeoset(
        positions=arrays.pop("VRTX"),
        normals=arrays.pop("NRMS"),
        uv_sets=tuple(uv_sets),
        indices=indices,
        material=material,
        selection_group=selection,
        flags=flags,
        radius=radius,
        bounds=(box[0], box[1], box[2], box[3], box[4], box[5]),
        arrays=arrays,
        extents=np.frombuffer(raw, "<f4", 7 * extent_count, extents_at).reshape(-1, 7).copy(),
    )


def _geoset_arrays(raw: bytes, start: int, end: int) -> tuple[dict[str, np.ndarray], list[np.ndarray], int]:
    """The tagged arrays from start; returns them, the uv sets and where the tail begins."""
    arrays: dict[str, np.ndarray] = {}
    uv_sets: list[np.ndarray] = []
    position = start
    for _ in range(len(_ARRAYS) + 1):
        raw_tag, count = CHUNK.unpack_from(raw, position)
        tag = raw_tag.decode("latin-1")
        if tag == "UVAS":
            vertices = len(arrays.get("VRTX", ()))
            for index in range(_bounded(count)):
                at = position + CHUNK.size + index * vertices * 8
                uv_sets.append(np.frombuffer(raw, "<f4", vertices * 2, at).reshape(-1, 2).copy())
            position += CHUNK.size + count * vertices * 8
            continue
        if tag not in _ARRAYS:
            break
        dtype, width = _ARRAYS[tag]
        item = np.dtype(dtype).itemsize * width
        if position + CHUNK.size + _bounded(count) * item > end:
            raise MdxError(f"{tag} with {count} entries runs past the geoset")
        values = np.frombuffer(raw, dtype, count * width, position + CHUNK.size)
        arrays[tag] = values.reshape(-1, width).copy() if width > 1 else values.copy()
        position += CHUNK.size + count * item
    missing = [tag for tag in ("VRTX", "NRMS", "PTYP", "PCNT", "PVTX") if tag not in arrays]
    if missing or len(arrays["NRMS"]) != len(arrays["VRTX"]):
        raise MdxError(f"geoset lacks {missing} or has unequal vertex and normal counts")
    return arrays, uv_sets, position


def _geoset_animations(raw: bytes) -> list[GeosetAnimation]:
    if not raw:
        return []
    count = struct.unpack_from("<I", raw)[0]
    offset = 4
    animations = []
    for _ in range(_bounded(count)):
        size, geoset, alpha, red, green, blue, flags = _GEOA.unpack_from(raw, offset)
        if size < _GEOA.size or offset + size > len(raw):
            raise MdxError(f"GEOA entry of {size} bytes at {offset}")
        animations.append(GeosetAnimation(geoset, alpha, (red, green, blue), flags, size > _GEOA.size))
        offset += size
    return animations


def _bounded(count: int) -> int:
    if not 0 <= count <= MAX_COUNT:
        raise MdxError(f"implausible count {count}")
    return count
