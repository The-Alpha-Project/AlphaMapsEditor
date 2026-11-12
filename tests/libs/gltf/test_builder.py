#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The GLB writer, read back with decode_glb. Full validation: make validate-gltf."""

from typing import Any

import numpy as np
import pytest

from libs.gltf.axes import to_gltf
from libs.gltf.builder import (
    AlphaMode,
    Component,
    GltfBuilder,
    Image,
    Material,
    Primitive,
    Texture,
    Wrap,
)
from libs.gltf.glb import GlbError, decode_glb

TRIANGLE = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0]], dtype=np.float32)
ONE = np.array([[0, 1, 2]])


def accessor_array(document: dict[str, Any], binary: bytes, index: int) -> np.ndarray:
    accessor = document["accessors"][index]
    view = document["bufferViews"][accessor["bufferView"]]
    dtypes: dict[int, str] = {5121: "u1", 5123: "<u2", 5125: "<u4", 5126: "<f4"}
    dtype = np.dtype(dtypes[int(accessor["componentType"])])
    width = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[str(accessor["type"])]
    count = int(accessor["count"])
    data = np.frombuffer(binary, dtype, count * width, int(view["byteOffset"]))
    return np.asarray(data.reshape(count, width))


def test_round_trip_and_materials() -> None:
    builder = GltfBuilder()
    texture = Texture(Image(uri="a.png"), Wrap.CLAMP, Wrap.REPEAT)
    opaque = builder.add_material(Material("opaque", texture=texture))
    mask = builder.add_material(
        Material("mask", texture=texture, alpha_mode=AlphaMode.MASK, alpha_cutoff=0.3)
    )
    add = builder.add_material(
        Material("add", alpha_mode=AlphaMode.BLEND, double_sided=True, unlit=True, extras={"blend": "add"})
    )
    primitives = [
        Primitive(TRIANGLE, ONE, material, uv0=np.zeros((3, 2))) for material in (opaque, mask, add)
    ]
    root = builder.add_node("root", mesh=builder.add_mesh("m", primitives), translation=(1, 2, 3))
    document, binary = decode_glb(builder.build([root], extras={"model": "x"}))

    assert document["asset"]["version"] == "2.0" and document["scenes"][0]["extras"] == {"model": "x"}
    assert len(document["images"]) == 1 and len(document["textures"]) == 1  # written once
    assert document["samplers"][0]["wrapS"] == 33071
    materials = document["materials"]
    assert "alphaMode" not in materials[0]
    assert (materials[1]["alphaMode"], materials[1]["alphaCutoff"]) == ("MASK", 0.3)
    assert materials[2]["doubleSided"] and materials[2]["extras"] == {"blend": "add"}
    assert document["extensionsUsed"] == ["KHR_materials_unlit"]
    position = document["meshes"][0]["primitives"][0]["attributes"]["POSITION"]
    np.testing.assert_array_equal(accessor_array(document, binary, position), TRIANGLE)
    assert document["accessors"][position]["max"] == [1.0, 1.0, 0.0]
    assert all(view["byteOffset"] % 4 == 0 for view in document["bufferViews"])


def test_index_width_and_unit_normals() -> None:
    builder = GltfBuilder()
    material = builder.add_material(Material("m"))
    normals = np.array([[0, 0, 2], [0, 0, 0], [3, 0, 0]], dtype=np.float32)
    small = Primitive(TRIANGLE, ONE, material, normals=normals)
    many = np.zeros((70000, 3), dtype=np.float32)
    large = Primitive(many, np.array([[0, 1, 69999]]), material)
    root = builder.add_node("n", mesh=builder.add_mesh("m", [small, large]))
    document, binary = decode_glb(builder.build([root]))
    first, second = document["meshes"][0]["primitives"]
    assert document["accessors"][first["indices"]]["componentType"] == Component.UNSIGNED_SHORT
    assert document["accessors"][second["indices"]]["componentType"] == Component.UNSIGNED_INT
    unit = accessor_array(document, binary, first["attributes"]["NORMAL"])
    np.testing.assert_allclose(unit, [[0, 0, 1], [0, 1, 0], [1, 0, 0]])


def test_extra_attributes_for_later_skins() -> None:
    builder = GltfBuilder()
    material = builder.add_material(Material("m"))
    joints = builder.add_accessor(np.zeros((3, 4), dtype=np.uint8), Component.UNSIGNED_BYTE, "VEC4", None)
    primitive = Primitive(TRIANGLE, ONE, material, extra_attributes={"JOINTS_0": joints})
    document, _ = decode_glb(builder.build([builder.add_node("n", mesh=builder.add_mesh("m", [primitive]))]))
    assert document["meshes"][0]["primitives"][0]["attributes"]["JOINTS_0"] == joints


def test_embedded_image() -> None:
    builder = GltfBuilder()
    material = builder.add_material(Material("m", texture=Texture(Image(png=b"\x89PNG fake"))))
    root = builder.add_node("n", mesh=builder.add_mesh("m", [Primitive(TRIANGLE, ONE, material)]))
    document, binary = decode_glb(builder.build([root]))
    image = document["images"][0]
    view = document["bufferViews"][image["bufferView"]]
    assert image["mimeType"] == "image/png"
    assert binary[view["byteOffset"] : view["byteOffset"] + view["byteLength"]] == b"\x89PNG fake"


def test_bad_input_is_refused() -> None:
    builder = GltfBuilder()
    material = builder.add_material(Material("m"))
    with pytest.raises(AssertionError, match="index out of range"):
        builder.add_mesh("m", [Primitive(TRIANGLE, np.array([[0, 1, 3]]), material)])
    with pytest.raises(GlbError):
        decode_glb(b"not a glb at all, really not")


def test_axes_are_a_rotation() -> None:
    basis = to_gltf(np.eye(3))
    assert np.linalg.det(basis) == pytest.approx(1.0)
    np.testing.assert_array_equal(to_gltf(np.array([[0.0, 0.0, 1.0]])), [[0.0, 1.0, 0.0]])  # up stays up


def test_rotation_helpers_agree() -> None:
    from libs.gltf.axes import quaternion_from_matrix, quaternion_to_gltf, rotation_to_gltf

    angle = 0.7
    game = np.array(
        [[np.cos(angle), -np.sin(angle), 0.0], [np.sin(angle), np.cos(angle), 0.0], [0.0, 0.0, 1.0]]
    )
    x, y, z, w = quaternion_from_matrix(game)
    assert (x, y) == pytest.approx((0.0, 0.0)) and (z, w) == pytest.approx((np.sin(0.35), np.cos(0.35)))
    gltf = rotation_to_gltf(game)
    np.testing.assert_allclose(
        gltf @ to_gltf(np.array([[1.0, 0.0, 0.0]]))[0], to_gltf((game @ [1.0, 0, 0])[None])[0]
    )
    assert quaternion_from_matrix(gltf) == pytest.approx(quaternion_to_gltf((x, y, z, w)))
