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
    The GLBs carry no glTF skins or animations (decided for 3.7b): three.js skins at most 4 bones
    per vertex while the client averages up to 7 per matrix group, glTF has no bezier keys and its
    cubic spline is not the client's squad for rotations, and three.js cannot instance skinned
    meshes. Instead the raw tracks travel in the extras and the view poses with the client's rules:
    each geoset node has extras.matrix_groups (per group the bone object ids, MTGC over MATS) and
    each vertex _GROUP (its group, GNDX, as a float); the scene's extras.nodes hold every bone,
    helper, attachment and emitter node (libs/mdx/nodes.py) with its parent, flags, pivot (model
    axes), attachment id and tracks (web/mdx/mdx_pose.js).
    scene extras: name, bounds (glTF axes), which raw chunks the model
    has (BONE, SEQS, ...) for later steps, and its particle emitters
    (libs/mdx/particles.py) as the web simulates them: "emitters", one
    object per emitter with its values at the still pose, its pivot in
    the model's own axes (the client's emitter space is the pivot turned
    a quarter turn about z) and its texture's URI (clamped, as the client
    loads it); its sequences ([name, start, end, flags, move speed, frequency,
    replay low, replay high]) and
    global sequence lengths; and its texture animations
    (libs/mdx/texture_animations.py) as tracks whose keys [time, value...,
    tangents...] lie in the binary chunk (one float32 accessor, the scene
    extras' "tracks"; _Tracks), named by the materials' extras.texture_animation
    (-1: none). Spline
    emitters, emitters that throw models or emitters, replaceable textures
    and ones off at the still pose are left out with a warning or silently
    (off).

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
from libs.mdx.geoset_tracks import GeosetTracks, read_geoset_tracks
from libs.mdx.model import GeosetAnimation, MdxError, MdxGeoset, MdxLayer, MdxModel
from libs.mdx.nodes import Node, read_nodes
from libs.mdx.particles import SPLINE, ParticleEmitter, read_emitters
from libs.mdx.texture_animations import read_texture_animations
from libs.mdx.tracks import Track, global_sequences, sequences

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
            "texture_animation": layer.texture_animation,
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


class _Tracks:
    """Every animation track of one model, packed into one float32 array (the scene extras' "tracks"
    accessor): per key its time, value, and with hermite or bezier keys its in and out tangents, keys in
    time order. A track's extras say where its keys are (offset in floats, count, stride), so the page
    reads them from the GLB's binary chunk instead of parsing JSON (web/mdx/mdx_tracks.js evaluateTrack)."""

    def __init__(self) -> None:
        self.parts: list[np.ndarray] = []
        self.size = 0

    def add(self, track: Track) -> dict[str, object]:
        width = len(track.keys[0].value) if track.keys else 1
        tangents = any(key.in_tangent is not None for key in track.keys)
        stride = 1 + width * (3 if tangents else 1)
        rows = np.zeros((len(track.keys), stride), dtype=np.float64)
        for index, key in enumerate(track.keys):
            row = (key.time, *key.value, *((*key.in_tangent, *key.out_tangent) if tangents else ()))  # type: ignore[misc]
            assert len(row) == stride, (len(row), stride)
            rows[index] = row
        times = rows[:, 0]
        assert np.all(times[1:] >= times[:-1]), "keys out of time order"
        assert len(times) == 0 or times.max() < MAX_EXACT_TIME, times.max()
        entry: dict[str, object] = {
            "interpolation": track.interpolation,
            "global_sequence": track.global_sequence,
            "width": width,
            "stride": stride,
            "offset": self.size,
            "count": len(track.keys),
        }
        self.parts.append(rows.astype(np.float32).reshape(-1))
        self.size += rows.size
        return entry

    def accessor(self, builder: GltfBuilder) -> int | None:
        if not self.parts:
            return None
        packed = np.ascontiguousarray(np.concatenate(self.parts), dtype="<f4")
        return builder.add_accessor(packed, Component.FLOAT, "SCALAR", None)


MAX_EXACT_TIME = 1 << 24  # times are integers in float32: exact below 2^24 ms (the largest in 0.5.3: 592 000)


def build_mdx_glb(model: MdxModel, links: Links) -> tuple[bytes, list[str]]:
    warnings: list[str] = []
    builder = GltfBuilder()
    packed_tracks = _Tracks()
    materials = _Materials(builder, model, links, warnings)
    visibility = {animation.geoset: animation for animation in model.geoset_animations}
    try:
        geoset_tracks = read_geoset_tracks(model)
    except MdxError as error:
        warnings.append(f"geoset animations: {error}")
        geoset_tracks = {}
    nodes = []
    for index, geoset in enumerate(model.geosets):
        extras = _geoset_extras(index, geoset, visibility.get(index), geoset_tracks.get(index), packed_tracks)
        mesh = None
        if len(geoset.indices) and model.materials[geoset.material].layers:
            mesh = builder.add_mesh(
                f"geoset {index}",
                _primitives(geoset_index=index, model=model, materials=materials, builder=builder),
            )
        nodes.append(builder.add_node(f"geoset {index}", mesh=mesh, extras=extras))
    root = builder.add_node("mdx", children=tuple(nodes))
    extras = _scene_extras(model)
    emitters = _emitters(model, links, warnings)
    if emitters:
        extras["emitters"] = emitters
    extras.update(_animation_extras(model, warnings, packed_tracks))
    tracks_accessor = packed_tracks.accessor(builder)
    if tracks_accessor is not None:
        extras["tracks"] = tracks_accessor
    return builder.build([root], extras=extras), warnings


def _geoset_extras(
    index: int,
    geoset: MdxGeoset,
    animation: GeosetAnimation | None,
    tracks: GeosetTracks | None,
    packed: _Tracks,
) -> dict[str, object]:
    alpha = animation.alpha if animation else 1.0
    animated = bool(animation and animation.animated)
    extras: dict[str, object] = {
        "geoset": index,
        "material": geoset.material,
        "selection_group": geoset.selection_group,
        "alpha": alpha,
        "alpha_animated": animated,
        "hidden": alpha == 0.0 and not animated,
        "matrix_groups": _matrix_groups(geoset),
        "color": [round(value, 4) for value in animation.color] if animation else [1.0, 1.0, 1.0],
    }
    if tracks is not None and tracks.alpha is not None:
        extras["alpha_track"] = packed.add(tracks.alpha)
    if tracks is not None and tracks.color is not None:
        extras["color_track"] = packed.add(tracks.color)
    return extras


def _animation_extras(model: MdxModel, warnings: list[str], packed: _Tracks) -> dict[str, object]:
    """The model's nodes, sequences, global sequences and texture animations, for posing and play."""
    extras: dict[str, object] = {}
    try:
        model_nodes = read_nodes(model)
    except MdxError as error:
        warnings.append(f"nodes: {error}")
        model_nodes = []
    if model_nodes:
        extras["nodes"] = [_node_extras(node, packed) for node in model_nodes]
    try:
        animations = read_texture_animations(model)
        extras["sequences"] = [
            [
                sequence.name,
                sequence.start,
                sequence.end,
                sequence.flags,
                sequence.move_speed,
                round(sequence.frequency, 6),
                *sequence.replay,
            ]
            for sequence in sequences(model)
        ]
        extras["global_sequences"] = global_sequences(model)
    except MdxError as error:
        warnings.append(f"texture animations: {error}")
        animations = []
    if animations:
        extras["texture_animations"] = [
            _transform_tracks(animation.translation, animation.rotation, animation.scale, packed)
            for animation in animations
        ]
    return extras


def _node_extras(node: Node, packed: _Tracks) -> dict[str, object]:
    return {
        "id": node.object_id,
        "kind": node.kind,
        "parent": node.parent,
        "flags": node.flags,
        "pivot": [round(value, 5) for value in node.pivot],
        "attachment": node.attachment_id,
        "geoset": node.geoset,
        **_transform_tracks(node.translation, node.rotation, node.scale, packed),
    }


def _transform_tracks(
    translation: Track | None, rotation: Track | None, scale: Track | None, packed: _Tracks
) -> dict[str, object]:
    named = (("translation", translation), ("rotation", rotation), ("scale", scale))
    return {name: packed.add(track) for name, track in named if track is not None}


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
    groups = geoset.arrays.get("GNDX")
    if groups is not None and len(groups) == len(positions):
        extra["_GROUP"] = builder.add_accessor(
            np.ascontiguousarray(groups.reshape(-1).astype("<f4")), Component.FLOAT, "SCALAR", Target.VERTICES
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


def _matrix_groups(geoset: MdxGeoset) -> list[list[int]]:
    """The geoset's matrix groups (MTGC sizes over MATS): per group the object ids of its bones."""
    sizes, mats = geoset.arrays.get("MTGC"), geoset.arrays.get("MATS")
    if sizes is None or mats is None:
        return []
    flat = [int(value) for value in mats.reshape(-1)]
    groups, start = [], 0
    for size in sizes.reshape(-1):
        groups.append(flat[start : start + int(size)])
        start += int(size)
    return groups


def _emitters(model: MdxModel, links: Links, warnings: list[str]) -> list[dict[str, object]]:
    try:
        emitters = read_emitters(model)
    except MdxError as error:
        warnings.append(f"particles: {error}")
        return []
    found = []
    for emitter in emitters:
        if emitter.visibility <= 0.0 or emitter.rate <= 0.0 or emitter.life <= 0.0:
            continue
        reason = _unsupported(model, emitter, links)
        if reason:
            warnings.append(f"emitter {emitter.object_id} ({emitter.name}): {reason}")
            continue
        found.append(_emitter_extras(emitter, links.texture_uri(model.textures[emitter.texture].path)))
    return found


def _unsupported(model: MdxModel, emitter: ParticleEmitter, links: Links) -> str:
    if emitter.emitter_type == SPLINE:
        return "spline emitters are not drawn"
    if emitter.geometry_model or emitter.recursion_model:
        return "emitters of models or emitters are not drawn"
    if emitter.texture >= len(model.textures):
        return f"texture {emitter.texture} of {len(model.textures)}"
    texture = model.textures[emitter.texture]
    if texture.replaceable_id or emitter.replaceable_id:
        return "replaceable particle textures are not drawn"
    if not links.texture_exists(texture.path):
        return f"texture {texture.path!r} is missing"
    return ""


def _emitter_extras(emitter: ParticleEmitter, texture_uri: str) -> dict[str, object]:
    def rounded(values: tuple[float, ...]) -> list[float]:
        return [round(float(value), 6) for value in values]

    return {
        "id": emitter.object_id,
        "type": emitter.emitter_type,
        "flags": emitter.flags,
        "position": rounded(emitter.position),
        "speed": emitter.speed,
        "variation": emitter.variation,
        "latitude": emitter.latitude,
        "longitude": emitter.longitude,
        "gravity": emitter.gravity,
        "zsource": emitter.zsource,
        "life": emitter.life,
        "rate": emitter.rate,
        "length": emitter.length,
        "width": emitter.width,
        "rows": emitter.rows,
        "columns": emitter.columns,
        "style": emitter.style,
        "tail_length": emitter.tail_length,
        "middle_time": emitter.middle_time,
        "colors": [rounded(color) for color in emitter.colors],
        "alphas": list(emitter.alphas),
        "scales": rounded(emitter.scales),
        "cells": list(emitter.cells),
        "blend": emitter.blend_mode,
        "priority_plane": emitter.priority_plane,
        "texture": texture_uri,
        "twinkle": rounded(emitter.twinkle),
        "drag": emitter.drag,
        "spin": emitter.spin,
        "wind": rounded(emitter.wind),
    }
