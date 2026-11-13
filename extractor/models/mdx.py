#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""An MDX model (libs/mdx) -> one GLB, static geometry in the bind pose.

    build_mdx_glb(model, links) -> (GLB bytes, warnings)

Layout of the GLB:

    scene root "mdx"
      one node per geoset (extras: geoset, material, selection group,
      alpha, alpha_animated, hidden)
        one primitive per layer of the geoset's material (multi-pass); a geoset with
        vertices on billboarded bones carries _PIVOT (VEC4 float): per vertex the pivot
        it turns around to face the camera (glTF axes) and 1, or zeros (libs/mdx/bones.py)
    scene extras: name, bounds (glTF axes), and which raw chunks the
    model has (BONE, SEQS, ...) for later steps

A geoset whose static alpha (GEOA) is 0 and not animated is marked
hidden; one with animated visibility is kept visible and marked
alpha_animated. The client decides; nothing is dropped.

Layer filter modes translate as:

    0 none          OPAQUE
    1 transparent   MASK, cutoff 0.75
    2 blend         BLEND
    3 additive      BLEND + extras.blend "add"         (glTF has no additive)
    4 add alpha     BLEND + extras.blend "add_alpha"
    5 modulate      BLEND + extras.blend "modulate"
    6 modulate 2x   BLEND + extras.blend "modulate2x"

Shading 0x10 is doubleSided, 0x01 unlit; the rest go to extras. A layer
whose texture is replaceable (set per display: 11-13 creature skins,
1 / 2 character skin and hair, ...) gets no texture but
extras.replaceable = id; the client fills it in from the lookup data.
"""

from dataclasses import dataclass, field

import numpy as np

from extractor.models.paths import Links
from libs.gltf.axes import to_gltf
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
from libs.mdx.bones import vertex_pivots
from libs.mdx.model import MdxError, MdxLayer, MdxModel

MASK_CUTOFF = 0.75
SHADING_UNLIT = 0x01
SHADING_TWO_SIDED = 0x10
WRAP_U = 0x01
WRAP_V = 0x02
MISSING_COLOR = (1.0, 0.0, 1.0, 1.0)
_MODES = {
    0: (AlphaMode.OPAQUE, None),
    1: (AlphaMode.MASK, None),
    2: (AlphaMode.BLEND, None),
    3: (AlphaMode.BLEND, "add"),
    4: (AlphaMode.BLEND, "add_alpha"),
    5: (AlphaMode.BLEND, "modulate"),
    6: (AlphaMode.BLEND, "modulate2x"),
}
RAW_CHUNKS_OF_INTEREST = ("SEQS", "BONE", "PIVT", "GEOA", "ATCH", "HELP", "LITE", "PRE2", "RIBB", "TXAN")


@dataclass
class _Materials:
    """glTF materials per (MDX material, layer), made on first use."""

    builder: GltfBuilder
    model: MdxModel
    links: Links
    warnings: list[str]
    made: dict[tuple[int, int], int] = field(default_factory=dict)

    def get(self, material: int, layer: int) -> int:
        key = (material, layer)
        if key not in self.made:
            source = self.model.materials[material]
            self.made[key] = self.builder.add_material(self._material(material, layer, source.priority_plane))
        return self.made[key]

    def _material(self, material: int, index: int, priority: int) -> Material:
        layer = self.model.materials[material].layers[index]
        mode, blend = _MODES.get(layer.filter_mode, (AlphaMode.BLEND, f"filter{layer.filter_mode}"))
        extras: dict[str, object] = {
            "filter_mode": layer.filter_mode,
            "shading": layer.shading,
            "priority_plane": priority,
            "layer": index,
            "alpha_animated": bool(layer.tracks),
        }
        if blend is not None:
            extras["blend"] = blend
        texture, color = self._texture(layer, extras)
        return Material(
            name=f"material {material} layer {index}",
            texture=texture,
            color=(color[0], color[1], color[2], color[3] * layer.alpha),
            alpha_mode=mode,
            alpha_cutoff=MASK_CUTOFF,
            double_sided=bool(layer.shading & SHADING_TWO_SIDED),
            unlit=bool(layer.shading & SHADING_UNLIT),
            extras=extras,
        )

    def _texture(
        self, layer: MdxLayer, extras: dict[str, object]
    ) -> tuple[Texture | None, tuple[float, ...]]:
        source = self.model.textures[layer.texture]
        if source.replaceable_id:
            extras["replaceable"] = source.replaceable_id
            return None, (1.0, 1.0, 1.0, 1.0)
        if not self.links.texture_exists(source.path):
            self.warnings.append(f"texture {source.path!r} is missing")
            return None, MISSING_COLOR
        wrap_s = Wrap.REPEAT if source.flags & WRAP_U else Wrap.CLAMP
        wrap_t = Wrap.REPEAT if source.flags & WRAP_V else Wrap.CLAMP
        return Texture(Image(uri=self.links.texture_uri(source.path)), wrap_s, wrap_t), (1.0, 1.0, 1.0, 1.0)


def build_mdx_glb(model: MdxModel, links: Links) -> tuple[bytes, list[str]]:
    warnings: list[str] = []
    builder = GltfBuilder()
    materials = _Materials(builder, model, links, warnings)
    visibility = {animation.geoset: animation for animation in model.geoset_animations}
    nodes = []
    for index, geoset in enumerate(model.geosets):
        animation = visibility.get(index)
        alpha = animation.alpha if animation else 1.0
        animated = bool(animation and animation.animated)
        extras: dict[str, object] = {
            "geoset": index,
            "material": geoset.material,
            "selection_group": geoset.selection_group,
            "alpha": alpha,
            "alpha_animated": animated,
            "hidden": alpha == 0.0 and not animated,
        }
        mesh = None
        if len(geoset.indices) and model.materials[geoset.material].layers:
            mesh = builder.add_mesh(
                f"geoset {index}",
                _primitives(geoset_index=index, model=model, materials=materials, builder=builder),
            )
        nodes.append(builder.add_node(f"geoset {index}", mesh=mesh, extras=extras))
    root = builder.add_node("mdx", children=tuple(nodes))
    return builder.build([root], extras=_scene_extras(model)), warnings


def _primitives(
    geoset_index: int, model: MdxModel, materials: _Materials, builder: GltfBuilder
) -> list[Primitive]:
    geoset = model.geosets[geoset_index]
    positions = to_gltf(geoset.positions.astype(np.float64)).astype(np.float32)
    normals = to_gltf(geoset.normals.astype(np.float64))
    extra: dict[str, int] = {}
    try:
        pivots = vertex_pivots(model, geoset_index)
    except MdxError as error:
        materials.warnings.append(f"bones: {error}")
        pivots = None
    if pivots is not None:
        pivots[:, :3] = to_gltf(pivots[:, :3].astype(np.float64))
        extra["_PIVOT"] = builder.add_accessor(
            np.ascontiguousarray(pivots, dtype="<f4"), Component.FLOAT, "VEC4", Target.VERTICES
        )
    primitives = []
    for layer_index, layer in enumerate(model.materials[geoset.material].layers):
        if geoset.uv_sets:
            uv = geoset.uv_sets[layer.coordinate_set if layer.coordinate_set < len(geoset.uv_sets) else 0]
        else:
            # A textured material needs TEXCOORD_0; (0, 0) gives the texture's corner colour.
            materials.warnings.append(f"geoset {geoset_index} has no texture coordinates")
            uv = np.zeros((len(positions), 2), dtype=np.float32)
        primitives.append(
            Primitive(
                positions=positions,
                indices=geoset.indices.astype(np.int64),
                material=materials.get(geoset.material, layer_index),
                normals=normals,
                uv0=uv,
                extra_attributes=dict(extra),
            )
        )
    return primitives


def _scene_extras(model: MdxModel) -> dict[str, object]:
    corners = to_gltf(np.array([model.bounds[:3], model.bounds[3:]], dtype=np.float64))
    return {
        "name": model.name,
        "radius": model.radius,
        "bounds_min": [round(float(value), 4) for value in corners.min(axis=0)],
        "bounds_max": [round(float(value), 4) for value in corners.max(axis=0)],
        "raw_chunks": [tag for tag in RAW_CHUNKS_OF_INTEREST if tag in model.chunks],
    }
