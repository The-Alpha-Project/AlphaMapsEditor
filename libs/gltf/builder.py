#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Building a glTF 2.0 document and writing it as one GLB.

    builder = GltfBuilder()
    material = builder.add_material(Material("bark", texture=Texture(Image(uri="..."))))
    mesh = builder.add_mesh("tree", [Primitive(positions, indices, material, normals, uv0)])
    root = builder.add_node("tree", mesh=mesh)
    data = builder.build([root])                       -> GLB bytes

Arrays are given in glTF's axes already (libs/gltf/axes.py). The builder
checks shapes and index ranges, normalises normals (a zero normal becomes
+y, so the file stays valid), picks 16- or 32-bit indices, and gives each
array its own buffer view, 4-byte aligned.

Images are either a URI relative to the GLB (textures stay in cache/textures)
or PNG bytes embedded in the buffer. Identical images, samplers and textures
are written once.

Material translation (decided in step 2.6):
    opaque               alphaMode OPAQUE
    alpha test           alphaMode MASK with alpha_cutoff
    alpha blend          alphaMode BLEND
    two-sided            doubleSided
    unshaded             KHR_materials_unlit
glTF has no additive blending; a material can carry it in `extras`
(see Material.extras) for the client to apply.

Later (not built yet; the structure is ready for it): skeletons and
animations go into the same GLB. add_accessor() is public so that code can
add inverse bind matrices (MAT4) and keyframe times and values; a
Primitive takes JOINTS_0 / WEIGHTS_0 through extra_attributes; skins and
animations then become two more lists that build() writes beside nodes.
"""

from dataclasses import dataclass, field
from enum import IntEnum, StrEnum

import numpy as np

from libs.gltf.glb import encode_glb

GENERATOR = "AlphaMapsEdit"
UNLIT = "KHR_materials_unlit"


class AlphaMode(StrEnum):
    OPAQUE = "OPAQUE"
    MASK = "MASK"
    BLEND = "BLEND"


class Wrap(IntEnum):
    REPEAT = 10497
    CLAMP = 33071


class Component(IntEnum):
    UNSIGNED_BYTE = 5121
    UNSIGNED_SHORT = 5123
    UNSIGNED_INT = 5125
    FLOAT = 5126


class Target(IntEnum):
    VERTICES = 34962
    INDICES = 34963


@dataclass(frozen=True)
class Image:
    uri: str | None = None  # relative to the GLB
    png: bytes | None = None  # embedded instead

    def __post_init__(self) -> None:
        assert (self.uri is None) != (self.png is None), "an image is a URI or embedded PNG bytes"


@dataclass(frozen=True)
class Texture:
    image: Image
    wrap_s: Wrap = Wrap.REPEAT
    wrap_t: Wrap = Wrap.REPEAT


@dataclass(frozen=True)
class Material:
    name: str
    texture: Texture | None = None
    color: tuple[float, float, float, float] = (1.0, 1.0, 1.0, 1.0)
    alpha_mode: AlphaMode = AlphaMode.OPAQUE
    alpha_cutoff: float = 0.5  # only used with MASK
    double_sided: bool = False
    unlit: bool = False
    extras: dict[str, object] = field(default_factory=dict)


@dataclass(frozen=True)
class Primitive:
    positions: np.ndarray  # (n, 3) float
    indices: np.ndarray  # (m, 3) int, triangles
    material: int  # from add_material
    normals: np.ndarray | None = None  # (n, 3) float
    uv0: np.ndarray | None = None  # (n, 2) float, origin at the image's top left
    colors: np.ndarray | None = None  # (n, 4) uint8, RGBA
    extra_attributes: dict[str, int] = field(default_factory=dict)  # name -> accessor, e.g. JOINTS_0 later
    extras: dict[str, object] = field(default_factory=dict)  # application data on the primitive


class GltfBuilder:
    def __init__(self) -> None:
        self._binary = bytearray()
        self._views: list[dict[str, object]] = []
        self._accessors: list[dict[str, object]] = []
        self._images: list[dict[str, object]] = []
        self._samplers: list[dict[str, object]] = []
        self._textures: list[dict[str, object]] = []
        self._materials: list[dict[str, object]] = []
        self._meshes: list[dict[str, object]] = []
        self._nodes: list[dict[str, object]] = []
        self._seen_images: dict[Image, int] = {}
        self._seen_samplers: dict[tuple[int, int], int] = {}
        self._seen_textures: dict[tuple[int, int], int] = {}
        self._uses_unlit = False

    # --- document parts ------------------------------------------------------

    def add_material(self, material: Material) -> int:
        pbr: dict[str, object] = {
            "baseColorFactor": list(material.color),
            "metallicFactor": 0.0,
            "roughnessFactor": 1.0,
        }
        if material.texture is not None:
            pbr["baseColorTexture"] = {"index": self._texture(material.texture)}
        entry: dict[str, object] = {"name": material.name, "pbrMetallicRoughness": pbr}
        if material.alpha_mode is not AlphaMode.OPAQUE:
            entry["alphaMode"] = str(material.alpha_mode)
        if material.alpha_mode is AlphaMode.MASK:
            entry["alphaCutoff"] = material.alpha_cutoff
        if material.double_sided:
            entry["doubleSided"] = True
        if material.unlit:
            entry["extensions"] = {UNLIT: {}}
            self._uses_unlit = True
        if material.extras:
            entry["extras"] = dict(material.extras)
        self._materials.append(entry)
        return len(self._materials) - 1

    def add_mesh(self, name: str, primitives: list[Primitive]) -> int:
        assert primitives, f"mesh {name} has no primitives"
        entries = [self._primitive(primitive) for primitive in primitives]
        self._meshes.append({"name": name, "primitives": entries})
        return len(self._meshes) - 1

    def add_node(
        self,
        name: str,
        mesh: int | None = None,
        children: tuple[int, ...] = (),
        translation: tuple[float, float, float] | None = None,
        rotation: tuple[float, float, float, float] | None = None,  # quaternion x, y, z, w
        scale: tuple[float, float, float] | None = None,
        extras: dict[str, object] | None = None,
    ) -> int:
        node: dict[str, object] = {"name": name}
        if mesh is not None:
            assert 0 <= mesh < len(self._meshes), mesh
            node["mesh"] = mesh
        if children:
            assert all(0 <= child < len(self._nodes) for child in children), children
            node["children"] = list(children)
        if translation is not None:
            node["translation"] = [float(value) for value in translation]
        if rotation is not None:
            node["rotation"] = [float(value) for value in rotation]
        if scale is not None:
            node["scale"] = [float(value) for value in scale]
        if extras:
            node["extras"] = dict(extras)
        self._nodes.append(node)
        return len(self._nodes) - 1

    def build(self, roots: list[int], extras: dict[str, object] | None = None) -> bytes:
        assert roots and all(0 <= root < len(self._nodes) for root in roots), roots
        scene: dict[str, object] = {"nodes": list(roots)}
        if extras:
            scene["extras"] = dict(extras)
        document: dict[str, object] = {
            "asset": {"version": "2.0", "generator": GENERATOR},
            "scene": 0,
            "scenes": [scene],
        }
        parts = {
            "nodes": self._nodes,
            "meshes": self._meshes,
            "materials": self._materials,
            "textures": self._textures,
            "samplers": self._samplers,
            "images": self._images,
            "accessors": self._accessors,
            "bufferViews": self._views,
        }
        document.update({key: value for key, value in parts.items() if value})
        if self._binary:
            document["buffers"] = [{"byteLength": len(self._binary)}]
        if self._uses_unlit:
            document["extensionsUsed"] = [UNLIT]
        return encode_glb(document, bytes(self._binary))

    # --- internals -----------------------------------------------------------

    def _primitive(self, primitive: Primitive) -> dict[str, object]:
        count = _check_primitive(primitive, len(self._materials))
        positions = np.ascontiguousarray(primitive.positions, dtype="<f4")
        attributes = {
            "POSITION": self.add_accessor(positions, Component.FLOAT, "VEC3", Target.VERTICES, bounds=True)
        }
        if primitive.normals is not None:
            attributes["NORMAL"] = self.add_accessor(
                _unit(primitive.normals), Component.FLOAT, "VEC3", Target.VERTICES
            )
        if primitive.uv0 is not None:
            uv = np.ascontiguousarray(primitive.uv0, dtype="<f4")
            attributes["TEXCOORD_0"] = self.add_accessor(uv, Component.FLOAT, "VEC2", Target.VERTICES)
        if primitive.colors is not None:
            colors = np.ascontiguousarray(primitive.colors, dtype=np.uint8)
            attributes["COLOR_0"] = self.add_accessor(
                colors, Component.UNSIGNED_BYTE, "VEC4", Target.VERTICES, normalized=True
            )
        for name, accessor in primitive.extra_attributes.items():
            assert name not in attributes and 0 <= accessor < len(self._accessors), name
            attributes[name] = accessor
        wide = count > 0xFFFF
        indices = np.ascontiguousarray(primitive.indices.ravel(), dtype="<u4" if wide else "<u2")
        component = Component.UNSIGNED_INT if wide else Component.UNSIGNED_SHORT
        entry: dict[str, object] = {
            "attributes": attributes,
            "indices": self.add_accessor(indices, component, "SCALAR", Target.INDICES),
            "material": primitive.material,
            "mode": 4,  # triangles
        }
        if primitive.extras:
            entry["extras"] = dict(primitive.extras)
        return entry

    def add_accessor(
        self,
        array: np.ndarray,
        component: Component,
        kind: str,
        target: Target | None,
        bounds: bool = False,
        normalized: bool = False,
    ) -> int:
        """An array in its own buffer view. target None for data that is not a vertex or index buffer."""
        view = self._view(array.tobytes(), target)
        accessor: dict[str, object] = {
            "bufferView": view,
            "componentType": int(component),
            "count": int(array.shape[0]),
            "type": kind,
        }
        if normalized:
            accessor["normalized"] = True
        if bounds:
            accessor["min"] = [float(value) for value in array.min(axis=0)]
            accessor["max"] = [float(value) for value in array.max(axis=0)]
        self._accessors.append(accessor)
        return len(self._accessors) - 1

    def _view(self, data: bytes, target: Target | None) -> int:
        self._binary.extend(bytes(-len(self._binary) % 4))
        view: dict[str, object] = {"buffer": 0, "byteOffset": len(self._binary), "byteLength": len(data)}
        if target is not None:
            view["target"] = int(target)
        self._binary.extend(data)
        self._views.append(view)
        return len(self._views) - 1

    def _texture(self, texture: Texture) -> int:
        image = self._image(texture.image)
        wraps = (int(texture.wrap_s), int(texture.wrap_t))
        if wraps not in self._seen_samplers:
            self._samplers.append(
                {"magFilter": 9729, "minFilter": 9987, "wrapS": wraps[0], "wrapT": wraps[1]}
            )
            self._seen_samplers[wraps] = len(self._samplers) - 1
        key = (image, self._seen_samplers[wraps])
        if key not in self._seen_textures:
            self._textures.append({"source": key[0], "sampler": key[1]})
            self._seen_textures[key] = len(self._textures) - 1
        return self._seen_textures[key]

    def _image(self, image: Image) -> int:
        if image not in self._seen_images:
            if image.uri is not None:
                self._images.append({"uri": image.uri})
            else:
                assert image.png is not None
                self._images.append({"bufferView": self._view(image.png, None), "mimeType": "image/png"})
            self._seen_images[image] = len(self._images) - 1
        return self._seen_images[image]


def _check_primitive(primitive: Primitive, material_count: int) -> int:
    """Shapes and index range; returns the vertex count."""
    count = int(primitive.positions.shape[0])
    assert primitive.positions.shape == (count, 3) and count > 0, primitive.positions.shape
    assert primitive.indices.ndim == 2 and primitive.indices.shape[1] == 3 and len(primitive.indices) > 0
    assert int(primitive.indices.min()) >= 0 and int(primitive.indices.max()) < count, "index out of range"
    assert 0 <= primitive.material < material_count, primitive.material
    assert primitive.normals is None or primitive.normals.shape == (count, 3)
    assert primitive.uv0 is None or primitive.uv0.shape == (count, 2)
    assert primitive.colors is None or primitive.colors.shape == (count, 4)
    assert np.isfinite(primitive.positions).all(), "positions must be finite"
    return count


def _unit(normals: np.ndarray) -> np.ndarray:
    vectors = np.asarray(normals, dtype=np.float64)
    length = np.linalg.norm(vectors, axis=1, keepdims=True)
    unit = np.where(length > 1e-12, vectors / np.maximum(length, 1e-12), np.array([0.0, 1.0, 0.0]))
    return np.ascontiguousarray(unit, dtype="<f4")
