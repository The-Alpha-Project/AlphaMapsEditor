#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Texture animations of an MDX model (TXAN): a texture transform per layer that names one.

    animations = read_texture_animations(model)   -> list[TextureAnimation]

0.5.3 layout (MDLFile/TextureAnim.cpp: ReadBinTextureAnims), checked on every file that has one:

    TXAN   count (u32), then per animation: size (u32, the whole record), then tracks to its end:
           KTAT translation (3 floats), KTAR rotation (packed quaternions), KTAS scale (3 floats)
           (libs/mdx/tracks.py)

A material layer whose texture animation id is not -1 draws with that animation's transform
(Model/ModelRender.cpp: GetTransformedUVLayer). The client builds it each frame
(Anim/Anim.cpp: AnimateTextureMap) from the identity: rotate about the texture's centre (0.5, 0.5),
scale about the centre, then translate; each step multiplies from the left and a uv is a row vector,
so a uv is moved by the translation first, then scaled, then turned: R_c(S_c(uv + t)). A track
without keys in the sequence leaves its part out.
"""

import struct
from dataclasses import dataclass

from libs.mdx.model import MdxError, MdxModel
from libs.mdx.tracks import Kind, Track, read_track

_TAGS = {
    "KTAT": ("translation", Kind.VECTOR),
    "KTAR": ("rotation", Kind.QUATERNION),
    "KTAS": ("scale", Kind.VECTOR),
}
MAX_ANIMATIONS = 256


@dataclass(frozen=True)
class TextureAnimation:
    translation: Track | None
    rotation: Track | None
    scale: Track | None


def read_texture_animations(model: MdxModel) -> list[TextureAnimation]:
    raw = model.chunks.get("TXAN", b"")
    if not raw:
        return []
    count = struct.unpack_from("<I", raw, 0)[0]
    if count > MAX_ANIMATIONS:
        raise MdxError(f"TXAN says {count} animations")
    animations = []
    offset = 4
    while offset < len(raw):
        size = struct.unpack_from("<I", raw, offset)[0]
        end = offset + size
        if size < 4 or end > len(raw):
            raise MdxError(f"TXAN record at {offset} has size {size}")
        tracks: dict[str, Track] = {}
        cursor = offset + 4
        while cursor < end:
            tag = raw[cursor : cursor + 4].decode("latin-1")
            if tag not in _TAGS or _TAGS[tag][0] in tracks:
                raise MdxError(f"TXAN record at {offset}: track {tag!r}")
            name, kind = _TAGS[tag]
            tracks[name], cursor = read_track(raw, cursor + 4, kind)
        if cursor != end:
            raise MdxError(f"TXAN record at {offset} ends at {cursor}, not {end}")
        animations.append(
            TextureAnimation(tracks.get("translation"), tracks.get("rotation"), tracks.get("scale"))
        )
        offset = end
    if len(animations) != count:
        raise MdxError(f"TXAN says {count} animations, holds {len(animations)}")
    return animations
