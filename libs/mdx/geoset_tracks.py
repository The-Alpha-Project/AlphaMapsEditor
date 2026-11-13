#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The animated alpha and colour of an MDX model's geosets (GEOA tracks).

    tracks = read_geoset_tracks(model)   -> {geoset index: GeosetTracks}

0.5.3 layout (MDLFile/Geoset.cpp: IReadBinGeosetAnim): per entry its size, geoset id, static
alpha, static colour (r, g, b floats), flags (28 bytes, libs/mdx/model.py), then tracks to its
end: KGAO alpha (1 float) and KGAC colour (3 floats) (libs/mdx/tracks.py). The client
(Anim/Transform.cpp: CalcGeosetColor) takes the tracks' values (else the static ones), clamps
them to 0..1, and hides a geoset whose alpha is 0 (and the bones of that geoset with it:
CAnimBoneObj::IsVisible); the colour and alpha multiply the geoset's vertex colour.
"""

import struct
from dataclasses import dataclass

from libs.mdx.model import MdxError, MdxModel
from libs.mdx.tracks import Kind, Track, read_track

_HEADER = 28
_TAGS = {"KGAO": ("alpha", Kind.SCALAR), "KGAC": ("color", Kind.VECTOR)}


@dataclass(frozen=True)
class GeosetTracks:
    alpha: Track | None
    color: Track | None


def read_geoset_tracks(model: MdxModel) -> dict[int, GeosetTracks]:
    raw = model.chunks.get("GEOA", b"")
    if not raw:
        return {}
    count = struct.unpack_from("<I", raw, 0)[0]
    offset = 4
    found: dict[int, GeosetTracks] = {}
    for _ in range(count):
        size, geoset = struct.unpack_from("<Ii", raw, offset)
        end = offset + size
        if size < _HEADER or end > len(raw):
            raise MdxError(f"GEOA entry at {offset} has size {size}")
        tracks: dict[str, Track] = {}
        cursor = offset + _HEADER
        while cursor < end:
            tag = raw[cursor : cursor + 4].decode("latin-1")
            if tag not in _TAGS:
                raise MdxError(f"GEOA entry at {offset}: track {tag!r}")
            name, kind = _TAGS[tag]
            tracks[name], cursor = read_track(raw, cursor + 4, kind)
        if cursor != end:
            raise MdxError(f"GEOA entry at {offset} ends at {cursor}, not {end}")
        if tracks:
            found[int(geoset)] = GeosetTracks(tracks.get("alpha"), tracks.get("color"))
        offset = end
    return found
