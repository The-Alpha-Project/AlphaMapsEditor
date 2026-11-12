#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The light maps of a v14 WMO group, as the 0.5.3 client reads them (MapObjRead.cpp).

    lightmaps = read_lightmaps(group)        -> GroupLightmaps, or None for a group without them

    MOLV  a light-map uv per vertex (float32 x 2), origin at the image's top left like MOTV
    MOLD  per light map 0x8000 bytes of DXT1 (256 x 256) and 4 bytes the client fills at run
          time with its texture handle; a batch's light_map (MOBA) indexes this list
    MOLM  8 bytes per polygon, not needed to draw; left unparsed

Interior groups (no 0x08 or 0x40 flag) have all three; exterior groups only
MOLV. The client draws interior batches as texture x light map, with
lighting off (MapObjRender.cpp, RenderGroupLightmapTex_Int), as long as
its vertex-light option is off, which is the default.
"""

from dataclasses import dataclass

import numpy as np

from libs.blp.dxt import ColorExpansion, decode_dxt1
from libs.wmo.group import WmoGroup
from libs.wmo.root import WmoError

LIGHTMAP_SIDE = 256
TEXELS = 0x8000  # DXT1 256 x 256
ENTRY = TEXELS + 4


@dataclass(frozen=True)
class GroupLightmaps:
    uv: np.ndarray  # (V, 2) float32
    images: tuple[np.ndarray, ...]  # (256, 256, 3) uint8 RGB per light map


def read_lightmaps(group: WmoGroup) -> GroupLightmaps | None:
    molv, mold = group.raw.get("MOLV"), group.raw.get("MOLD")
    if molv is None or mold is None:
        return None
    vertex_count = len(group.positions)
    if len(molv) != vertex_count * 8:
        raise WmoError(f"MOLV has {len(molv)} bytes for {vertex_count} vertices")
    if len(mold) % ENTRY:
        raise WmoError(f"MOLD is {len(mold)} bytes, not a multiple of {ENTRY}")
    uv = np.frombuffer(molv, "<f4").reshape(-1, 2).copy()
    images = tuple(
        decode_dxt1(
            mold[start : start + TEXELS], LIGHTMAP_SIDE, LIGHTMAP_SIDE, False, ColorExpansion.REPLICATE
        )[:, :, :3].copy()
        for start in range(0, len(mold), ENTRY)
    )
    return GroupLightmaps(uv, images)
