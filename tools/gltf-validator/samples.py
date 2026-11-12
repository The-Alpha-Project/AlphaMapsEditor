#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Writes small GLB files that use every feature of libs/gltf, for glTF-Validator.

    PYTHONPATH=. python3.15 tools/gltf-validator/samples.py <output dir>

Run by `make validate-gltf`. Covers: every alpha mode, double-sided and
unlit materials, a texture by URI and an embedded one, vertex colours,
16- and 32-bit indices, a zero normal, and a node tree with translation,
rotation and scale.
"""

import io
import sys
from pathlib import Path

import numpy as np
from PIL import Image as PilImage

from libs.gltf.axes import to_gltf
from libs.gltf.builder import AlphaMode, GltfBuilder, Image, Material, Primitive, Texture, Wrap

TEXTURE_FILE = "checker.png"


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print("usage: samples.py <output dir>", file=sys.stderr)
        return 2
    output = Path(argv[0])
    output.mkdir(parents=True, exist_ok=True)
    (output / TEXTURE_FILE).write_bytes(_checker_png())
    (output / "materials.glb").write_bytes(materials_sample())
    (output / "large.glb").write_bytes(large_sample())
    print(f"wrote samples to {output}")
    return 0


def materials_sample() -> bytes:
    builder = GltfBuilder()
    by_uri = Texture(Image(uri=TEXTURE_FILE))
    embedded = Texture(Image(png=_checker_png()), Wrap.CLAMP, Wrap.CLAMP)
    materials = [
        builder.add_material(Material("opaque", texture=by_uri)),
        builder.add_material(Material("mask", texture=by_uri, alpha_mode=AlphaMode.MASK, alpha_cutoff=0.4)),
        builder.add_material(
            Material("blend", texture=embedded, alpha_mode=AlphaMode.BLEND, double_sided=True)
        ),
        builder.add_material(
            Material(
                "additive", texture=embedded, alpha_mode=AlphaMode.BLEND, unlit=True, extras={"blend": "add"}
            )
        ),
    ]
    positions, normals, uv = _quad()
    normals[0] = 0.0  # a zero normal must still give a valid file
    colors = np.full((4, 4), 255, dtype=np.uint8)
    indices = np.array([[0, 1, 2], [0, 2, 3]])
    nodes = []
    for offset, material in enumerate(materials):
        mesh = builder.add_mesh(
            f"quad {offset}",
            [Primitive(positions + [offset * 2.0, 0, 0], indices, material, normals, uv, colors)],
        )
        nodes.append(builder.add_node(f"quad {offset}", mesh=mesh))
    root = builder.add_node(
        "root",
        children=tuple(nodes),
        translation=(1.0, 2.0, 3.0),
        rotation=(0.0, 0.7071068, 0.0, 0.7071068),
        scale=(2.0, 2.0, 2.0),
        extras={"note": "sample"},
    )
    return builder.build([root], extras={"source": "tools/gltf-validator/samples.py"})


def large_sample() -> bytes:
    """A grid with more than 65 535 vertices, so the indices are 32-bit."""
    side = 260
    grid = np.stack(np.meshgrid(np.arange(side), np.arange(side), indexing="ij"), axis=-1).reshape(-1, 2)
    game = np.zeros((len(grid), 3))
    game[:, 0] = grid[:, 0]
    game[:, 1] = -grid[:, 1]
    corner = (np.arange(side - 1)[:, None] * side + np.arange(side - 1)[None, :]).ravel()
    indices = np.concatenate(
        [
            np.stack([corner, corner + side, corner + 1], 1),
            np.stack([corner + 1, corner + side, corner + side + 1], 1),
        ]
    )
    builder = GltfBuilder()
    material = builder.add_material(Material("plain", color=(0.2, 0.6, 0.3, 1.0)))
    normals = to_gltf(np.tile([0.0, 0.0, 1.0], (len(grid), 1)))
    mesh = builder.add_mesh("grid", [Primitive(to_gltf(game), indices, material, normals)])
    return builder.build([builder.add_node("grid", mesh=mesh)])


def _quad() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    positions = np.array([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], dtype=np.float32)
    normals = np.tile(np.array([0, 0, 1], dtype=np.float32), (4, 1))
    uv = np.array([[0, 1], [1, 1], [1, 0], [0, 0]], dtype=np.float32)
    return positions, normals, uv


def _checker_png() -> bytes:
    pixels = np.zeros((8, 8, 4), dtype=np.uint8)
    pixels[::2, ::2] = (255, 255, 255, 255)
    pixels[1::2, 1::2] = (255, 0, 0, 128)
    buffer = io.BytesIO()
    PilImage.fromarray(pixels).save(buffer, "PNG")
    return buffer.getvalue()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
