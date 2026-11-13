#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""A v14 WMO (libs/wmo) -> one GLB.

    build_wmo_glb(wmo, links, lightmap_dir) -> (GLB bytes, warnings, light-map files)

Layout of the GLB:

    scene root "wmo"
      one node per group (name from MOGN; extras: group index, flags, exterior/interior,
      portal_start and portal_count into the scene's portal references)
        one primitive per batch (MOBA): its material, its vertex range only,
        extras.light "interior" or "exterior" (below)
    scene extras:
      doodad_sets   [{name, start, count}]                    MODS
      doodads       [{model, exists, translation, rotation, scale, color, lit, groups}]   MODD
                    model: the doodad's GLB path under the models directory;
                    transform in glTF axes, relative to the WMO;
                    lit: "interior" when an interior group references it (MODR),
                    "exterior" when only exterior groups do, null when none does.
      portals       {vertices: [x, y, z, ...], portals: [[first vertex, count, nx, ny, nz, d]],
                    references: [[portal, group, side]]}             MOPV, MOPT, MOPR (libs/wmo/portals.py)
                    in glTF axes, WMO-local; a plane keeps its d (the axes only rotate).
                    The view walks them as the client does to find what the camera sees
                    from inside a group (web/wmo/wmo_portals.js)
                    As the client (MapLoad.cpp: CreateMapObjDefGroupDoodads): a
                    doodad exists only through a group's MODR, interior-lit if
                    any referencing group is interior, sun-lit otherwise.
                    groups: the groups whose MODR references it; the view draws a
                    doodad only while the portal walk reaches one of them
                    (web/wmo/wmo_portals.js), as the client culls doodads per group

      a child node "liquid" for a group with MLIQ (libs/wmo/liquid.py): its
      cells with the client's texture coordinates (TEXCOORD_0), one material
      per kind, extras liquid (water, magma, slime), texture (lake, fast,
      lava, slime), interior, material and color (the liquid material's
      diffuse colour, which interior water takes)

Collision-only triangles are not in any batch and are left out.
Materials (MOMT) translate as:

    blend mode 0 -> OPAQUE, 1 -> MASK (cutoff 0.5), 2 -> BLEND,
    anything else -> BLEND with extras.blend_mode (none occur in 0.5.3)
    flag 0x04 -> doubleSided, 0x01 -> unlit, 0x40 / 0x80 -> clamp s / t

Light, as the 0.5.3 client (WorldClient/MapObjRender.cpp):

    A group is exterior when its flags have 0x08 or 0x40 (`flags & 0x48`),
    else interior. (Up to models v3 only 0x08 counted, which made 197
    exterior groups interior, Stormwind among them.) An exterior group draws
    its batches lit by the sun. An interior group draws its interior batches
    (the first table of four batch ranges in the MOGP header) unlit, as
    texture x light map, and its exterior batches (the second table, 125
    groups have some: windows and the like) lit by the sun.

    Interior batches carry the light-map uv (MOLV) as TEXCOORD_1 and
    extras.lightmap, the PNG's path relative to the GLB (lightmap_dir/
    <group>_<light map>.png, decoded from MOLD's DXT1). They also keep MOCV
    as the custom attribute _MOCV (RGBA, not COLOR_0, which three.js would
    multiply into everything): the client's vertex-light option draws
    texture x MOCV instead, and the view offers that as a setting.
"""

import struct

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
from libs.wmo.lightmaps import GroupLightmaps, read_lightmaps
from libs.wmo.liquid import MAGMA, SLIME, WmoLiquid, parse_liquid
from libs.wmo.portals import Portals, read_portals
from libs.wmo.root import WmoError, WmoMaterial
from libs.wmo.wmo import Wmo

ALPHA_CUTOFF = 0.5
FLAG_UNLIT = 0x01
FLAG_TWO_SIDED = 0x04
FLAG_CLAMP_S = 0x40
FLAG_CLAMP_T = 0x80
GROUP_EXTERIOR = 0x48  # the client: !(flags & 0x48) is an interior group
BATCH_TABLES = 4  # four ranges per table: (vertex start, vertex count, batch start, batch count)
MISSING_COLOR = (1.0, 0.0, 1.0, 1.0)


def build_wmo_glb(
    wmo: Wmo, links: Links, lightmap_dir: str
) -> tuple[bytes, list[str], dict[str, np.ndarray]]:
    """lightmap_dir: where the light-map PNGs go, relative to the GLB. Returns the GLB, warnings and
    the light maps to write: relative path -> (256, 256, 3) uint8."""
    warnings: list[str] = []
    files: dict[str, np.ndarray] = {}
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
        interior = not group.flags & GROUP_EXTERIOR
        lightmaps = read_lightmaps(group) if interior else None
        if interior and lightmaps is None:
            warnings.append(f"group {index}: interior without light maps")
        primitives = _primitives(builder, group, materials, interior, lightmaps, f"{lightmap_dir}/{index}")
        if lightmaps is not None:
            used = {batch.light_map for batch in group.batches}
            for light_map in sorted(used):
                files[f"{lightmap_dir}/{index}_{light_map}.png"] = lightmaps.images[light_map]
        extras: dict[str, object] = {
            "group": index,
            "flags": group.flags,
            "portal_start": group.portal_start,
            "portal_count": group.portal_count,
            "exterior": not interior,
            "interior": interior,  # 0.5.3 does not use the 0x2000 flag
            "baked_light": bool(group.colors.any()),
        }
        mesh = builder.add_mesh(name, primitives) if primitives else None
        children = _liquid_nodes(builder, group, liquid_materials, wmo.root.materials)
        nodes.append(builder.add_node(name, mesh=mesh, children=children, extras=extras))
    root = builder.add_node("wmo", children=tuple(nodes))
    scene_extras = _doodad_extras(wmo, links, warnings)
    try:
        scene_extras["portals"] = _portal_extras(read_portals(wmo.root))
    except WmoError as error:
        warnings.append(f"portals: {error}")
    return builder.build([root], extras=scene_extras), warnings, files


def _portal_extras(portals: Portals) -> dict[str, object]:
    vertices = to_gltf(portals.vertices.astype(np.float64)) if len(portals.vertices) else np.zeros((0, 3))
    normals = np.array([portal[2] for portal in portals.portals], dtype=np.float64).reshape(-1, 3)
    turned = to_gltf(normals) if len(normals) else normals
    return {
        "vertices": [round(float(value), 4) for value in vertices.ravel()],
        "portals": [
            [start, count, *(round(float(value), 6) for value in turned[index]), round(float(d), 4)]
            for index, (start, count, _normal, d) in enumerate(portals.portals)
        ],
        "references": [list(reference) for reference in portals.references],
    }


LIQUID_COLORS = {
    "water": (0.25, 0.45, 0.65, 0.7),
    MAGMA: (0.95, 0.4, 0.1, 1.0),
    SLIME: (0.35, 0.6, 0.25, 0.8),
}


def _liquid_nodes(
    builder: GltfBuilder,
    group: WmoGroup,
    made: dict[tuple[str, bool], int],
    wmo_materials: tuple[WmoMaterial, ...],
) -> tuple[int, ...]:
    liquid = parse_liquid(group)
    if liquid is None or not liquid.drawn.any():
        return ()
    material = _liquid_material(builder, liquid, made)
    positions, triangles, uv = liquid.surface_with_uv()
    normals = np.tile(np.array([[0.0, 1.0, 0.0]]), (len(positions), 1))  # up, in glTF axes
    gltf_positions = to_gltf(positions.astype(np.float64)).astype(np.float32)
    mesh = builder.add_mesh("liquid", [Primitive(gltf_positions, triangles, material, normals, uv0=uv)])
    extras: dict[str, object] = {
        "liquid": liquid.kind,
        "texture": liquid.texture,
        "interior": liquid.interior,
        "material": liquid.material,
    }
    if 0 <= liquid.material < len(wmo_materials):  # interior water takes its material's diffuse colour
        blue, green, red, alpha = struct.pack("<I", wmo_materials[liquid.material].diffuse_color)
        extras["color"] = [red, green, blue, alpha]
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


def _primitives(
    builder: GltfBuilder,
    group: WmoGroup,
    materials: list[int],
    interior: bool,
    lightmaps: GroupLightmaps | None,
    lightmap_stem: str,
) -> list[Primitive]:
    positions = to_gltf(group.positions.astype(np.float64)).astype(np.float32)
    normals = to_gltf(group.normals.astype(np.float64))
    baked = group.colors[:, [2, 1, 0, 3]]  # BGRA -> RGBA
    interior_batches = _interior_batches(group) if interior else set()
    primitives = []
    for number, batch in enumerate(group.batches):
        if batch.count == 0:
            continue
        if batch.material >= len(materials):
            raise ValueError(f"batch material {batch.material} of {len(materials)}")
        # Indices count from the batch's vertex base (libs/wmo/group.py), as the client draws them.
        low, high = batch.vertex_base + batch.min_vertex, batch.vertex_base + batch.max_vertex + 1
        indices = group.indices[batch.start : batch.start + batch.count].astype(np.int64) - batch.min_vertex
        extra: dict[str, int] = {}
        extras: dict[str, object] = {"light": "exterior"}
        if number in interior_batches:
            extras["light"] = "interior"
            extra["_MOCV"] = _vertex_attribute(builder, baked[low:high], Component.UNSIGNED_BYTE, "VEC4")
            if lightmaps is not None and batch.light_map < len(lightmaps.images):
                extra["TEXCOORD_1"] = _vertex_attribute(
                    builder, lightmaps.uv[low:high], Component.FLOAT, "VEC2"
                )
                extras["lightmap"] = f"{lightmap_stem}_{batch.light_map}.png"
        primitives.append(
            Primitive(
                positions=positions[low:high],
                indices=indices.reshape(-1, 3),
                material=materials[batch.material],
                normals=normals[low:high],
                uv0=group.uv[low:high],
                extra_attributes=extra,
                extras=extras,
            )
        )
    return primitives


def _interior_batches(group: WmoGroup) -> set[int]:
    """Batch numbers in the header's first table of four ranges (the client's intBatch)."""
    tables = group.batch_tables
    interior: set[int] = set()
    for item in range(BATCH_TABLES):
        start, count = tables[item * 4 + 2], tables[item * 4 + 3]
        interior.update(range(start, start + count))
    exterior = sum(tables[16 + item * 4 + 3] for item in range(BATCH_TABLES))
    if len(interior) + exterior != len(group.batches):
        raise ValueError(f"batch tables cover {len(interior)} + {exterior} of {len(group.batches)} batches")
    return interior


def _vertex_attribute(builder: GltfBuilder, values: np.ndarray, component: Component, kind: str) -> int:
    normalized = component == Component.UNSIGNED_BYTE
    dtype = np.uint8 if normalized else "<f4"
    return builder.add_accessor(
        np.ascontiguousarray(values, dtype=dtype), component, kind, Target.VERTICES, normalized=normalized
    )


def _doodad_lighting(wmo: Wmo) -> dict[int, str]:
    """Doodad index -> "interior" or "exterior", from the groups' MODR references."""
    lit: dict[int, str] = {}
    for group in wmo.groups:
        interior = not (group.flags & GROUP_EXTERIOR)
        for index in np.frombuffer(group.raw.get("MODR", b""), dtype="<u2"):
            if interior or int(index) not in lit:
                lit[int(index)] = "interior" if interior else "exterior"
    return lit


def _doodad_groups(wmo: Wmo) -> dict[int, list[int]]:
    """Doodad index -> the groups whose MODR references it (the client culls a doodad with its groups)."""
    groups: dict[int, list[int]] = {}
    for group_index, group in enumerate(wmo.groups):
        for index in np.frombuffer(group.raw.get("MODR", b""), dtype="<u2"):
            groups.setdefault(int(index), []).append(group_index)
    return groups


def _doodad_extras(wmo: Wmo, links: Links, warnings: list[str]) -> dict[str, object]:
    doodads = []
    lighting = _doodad_lighting(wmo)
    referenced = _doodad_groups(wmo)
    for index, doodad in enumerate(wmo.root.doodads):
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
                "lit": lighting.get(index),
                "groups": referenced.get(index, []),
            }
        )
    sets = [{"name": item.name, "start": item.start, "count": item.count} for item in wmo.root.doodad_sets]
    blue, green, red, alpha = wmo.root.ambient_color
    return {"doodad_sets": sets, "doodads": doodads, "ambient": [red, green, blue, alpha]}
