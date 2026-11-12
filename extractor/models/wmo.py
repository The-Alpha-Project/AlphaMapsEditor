#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""A v14 WMO (libs/wmo) -> one GLB.

    build_wmo_glb(wmo, links) -> (GLB bytes, warnings)

Layout of the GLB:

    scene root "wmo"
      one node per group (name from MOGN; extras: flags, exterior/interior)
        one primitive per batch (MOBA): its material, its vertex range only
    scene extras:
      doodad_sets   [{name, start, count}]                    MODS
      doodads       [{model, exists, translation, rotation, scale, color}]   MODD
                    model: the doodad's GLB path under the models directory;
                    transform in glTF axes, relative to the WMO

      a child node "liquid" for a group with MLIQ (libs/wmo/liquid.py): plain
      flat cells, one material per kind (water, magma, slime), extras.liquid
      and extras.interior, like the terrain's liquid in step 2.5b

Collision-only triangles are not in any batch and are left out.
Materials (MOMT) translate as:

    blend mode 0 -> OPAQUE, 1 -> MASK (cutoff 0.5), 2 -> BLEND,
    anything else -> BLEND with extras.blend_mode (none occur in 0.5.3)
    flag 0x04 -> doubleSided, 0x01 -> unlit, 0x40 / 0x80 -> clamp s / t

MOCV (baked light, BGRA) is not COLOR_0: exterior groups have all-zero
colours, and three.js would multiply every texture by them. It is written
as the custom attribute _MOCV (RGBA) for groups where it is not all zero.
Decided for step 3 (docs/ARKITEKTUR.md): interior groups (extras.interior,
i.e. no exterior flag 0x08) with extras.baked_light are drawn as
texture x (MOCV x 2 + ambient), ambient being the scene's extras.ambient
(MOHD, RGBA) times the live setting render.wmo_interior_ambient; the
setting render.work_light draws plain texture. Exteriors never use MOCV.
"""

import numpy as np

from extractor.models.paths import Links, mdx_name, model_relative
from libs.gltf.axes import quaternion_to_gltf, to_gltf
from libs.gltf.builder import (
    AlphaMode,
    Component,
    GltfBuilder,
    Image,
    Material,
    Primitive,
    Target,
    Texture,
    Wrap,
)
from libs.wmo.group import WmoGroup
from libs.wmo.liquid import MAGMA, SLIME, WmoLiquid, parse_liquid
from libs.wmo.root import WmoMaterial
from libs.wmo.wmo import Wmo

ALPHA_CUTOFF = 0.5
FLAG_UNLIT = 0x01
FLAG_TWO_SIDED = 0x04
FLAG_CLAMP_S = 0x40
FLAG_CLAMP_T = 0x80
GROUP_EXTERIOR = 0x08
MISSING_COLOR = (1.0, 0.0, 1.0, 1.0)


def build_wmo_glb(wmo: Wmo, links: Links) -> tuple[bytes, list[str]]:
    warnings: list[str] = []
    builder = GltfBuilder()
    materials = [
        _material(builder, index, material, links, warnings)
        for index, material in enumerate(wmo.root.materials)
    ]
    liquid_materials: dict[tuple[str, bool], int] = {}
    nodes = []
    for index, group in enumerate(wmo.groups):
        info = wmo.root.groups[index]
        name = info.name or f"group {index}"
        primitives = _primitives(builder, group, materials)
        extras: dict[str, object] = {
            "flags": group.flags,
            "exterior": bool(group.flags & GROUP_EXTERIOR),
            "interior": not group.flags & GROUP_EXTERIOR,  # 0.5.3 does not use the 0x2000 flag
            "baked_light": bool(group.colors.any()),
        }
        mesh = builder.add_mesh(name, primitives) if primitives else None
        children = _liquid_nodes(builder, group, liquid_materials)
        nodes.append(builder.add_node(name, mesh=mesh, children=children, extras=extras))
    root = builder.add_node("wmo", children=tuple(nodes))
    return builder.build([root], extras=_doodad_extras(wmo, links, warnings)), warnings


LIQUID_COLORS = {
    "water": (0.25, 0.45, 0.65, 0.7),
    MAGMA: (0.95, 0.4, 0.1, 1.0),
    SLIME: (0.35, 0.6, 0.25, 0.8),
}


def _liquid_nodes(
    builder: GltfBuilder, group: WmoGroup, made: dict[tuple[str, bool], int]
) -> tuple[int, ...]:
    liquid = parse_liquid(group)
    if liquid is None or not liquid.drawn.any():
        return ()
    material = _liquid_material(builder, liquid, made)
    positions, triangles = liquid.surface()
    normals = np.tile(np.array([[0.0, 1.0, 0.0]]), (len(positions), 1))  # up, in glTF axes
    gltf_positions = to_gltf(positions.astype(np.float64)).astype(np.float32)
    mesh = builder.add_mesh("liquid", [Primitive(gltf_positions, triangles, material, normals)])
    extras: dict[str, object] = {
        "liquid": liquid.kind,
        "interior": liquid.interior,
        "material": liquid.material,
    }
    return (builder.add_node("liquid", mesh=mesh, extras=extras),)


def _liquid_material(builder: GltfBuilder, liquid: WmoLiquid, made: dict[tuple[str, bool], int]) -> int:
    key = (liquid.kind, liquid.interior)
    if key not in made:
        opaque = liquid.kind == MAGMA
        made[key] = builder.add_material(
            Material(
                name=f"liquid {liquid.kind}",
                color=LIQUID_COLORS[liquid.kind],
                alpha_mode=AlphaMode.OPAQUE if opaque else AlphaMode.BLEND,
                double_sided=True,
                unlit=opaque,
                extras={"liquid": liquid.kind, "interior": liquid.interior},
            )
        )
    return made[key]


def _material(
    builder: GltfBuilder, index: int, material: WmoMaterial, links: Links, warnings: list[str]
) -> int:
    texture = None
    color = (1.0, 1.0, 1.0, 1.0)
    if material.texture1 and links.texture_exists(material.texture1):
        wrap_s = Wrap.CLAMP if material.flags & FLAG_CLAMP_S else Wrap.REPEAT
        wrap_t = Wrap.CLAMP if material.flags & FLAG_CLAMP_T else Wrap.REPEAT
        texture = Texture(Image(uri=links.texture_uri(material.texture1)), wrap_s, wrap_t)
    else:
        warnings.append(f"material {index}: texture {material.texture1!r} is missing")
        color = MISSING_COLOR
    modes = {0: AlphaMode.OPAQUE, 1: AlphaMode.MASK, 2: AlphaMode.BLEND}
    extras: dict[str, object] = {"wmo_flags": material.flags, "blend_mode": material.blend_mode}
    if material.texture2:
        extras["texture2"] = links.texture_uri(material.texture2)
    return builder.add_material(
        Material(
            name=f"material {index}",
            texture=texture,
            color=color,
            alpha_mode=modes.get(material.blend_mode, AlphaMode.BLEND),
            alpha_cutoff=ALPHA_CUTOFF,
            double_sided=bool(material.flags & FLAG_TWO_SIDED),
            unlit=bool(material.flags & FLAG_UNLIT),
            extras=extras,
        )
    )


def _primitives(builder: GltfBuilder, group: WmoGroup, materials: list[int]) -> list[Primitive]:
    positions = to_gltf(group.positions.astype(np.float64)).astype(np.float32)
    normals = to_gltf(group.normals.astype(np.float64))
    baked = group.colors[:, [2, 1, 0, 3]]  # BGRA -> RGBA
    has_light = bool(baked.any())
    primitives = []
    for batch in group.batches:
        if batch.count == 0:
            continue
        if batch.material >= len(materials):
            raise ValueError(f"batch material {batch.material} of {len(materials)}")
        low, high = batch.min_vertex, batch.max_vertex + 1
        indices = group.indices[batch.start : batch.start + batch.count].astype(np.int64) - low
        extra: dict[str, int] = {}
        if has_light:
            extra["_MOCV"] = builder.add_accessor(
                np.ascontiguousarray(baked[low:high]),
                Component.UNSIGNED_BYTE,
                "VEC4",
                Target.VERTICES,
                normalized=True,
            )
        primitives.append(
            Primitive(
                positions=positions[low:high],
                indices=indices.reshape(-1, 3),
                material=materials[batch.material],
                normals=normals[low:high],
                uv0=group.uv[low:high],
                extra_attributes=extra,
            )
        )
    return primitives


def _doodad_extras(wmo: Wmo, links: Links, warnings: list[str]) -> dict[str, object]:
    doodads = []
    for doodad in wmo.root.doodads:
        source = mdx_name(doodad.model)
        exists = links.model_exists(source)
        if not exists:
            warnings.append(f"doodad model {doodad.model} is missing")
        position = to_gltf(np.array([doodad.position], dtype=np.float64))[0]
        blue, green, red, alpha = doodad.color
        doodads.append(
            {
                "model": model_relative(source),
                "exists": exists,
                "translation": [round(float(value), 4) for value in position],
                "rotation": [round(value, 6) for value in quaternion_to_gltf(doodad.rotation)],
                "scale": round(doodad.scale, 4),
                "color": [red, green, blue, alpha],
            }
        )
    sets = [{"name": item.name, "start": item.start, "count": item.count} for item in wmo.root.doodad_sets]
    blue, green, red, alpha = wmo.root.ambient_color
    return {"doodad_sets": sets, "doodads": doodads, "ambient": [red, green, blue, alpha]}
