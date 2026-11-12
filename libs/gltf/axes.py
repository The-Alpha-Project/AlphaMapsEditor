#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""From the game's axes to glTF's.

    to_gltf(vectors) -> vectors                       positions and normals, (n, 3)
    rotation_to_gltf(matrix) -> matrix                3 x 3 rotations
    quaternion_to_gltf(q) -> q                        (x, y, z, w)
    quaternion_from_matrix(matrix) -> (x, y, z, w)

The game (and its database) uses x north, y west, z up. glTF, like
three.js, uses y up with x and z on the ground. The mapping is the same
one the terrain uses (libs/terrain/mesh.py):

    (x, y, z)_gltf = (-y, z, -x)_game

That is a rotation (determinant +1), not a mirror, so triangle winding
and normals keep their meaning. A model converted with to_gltf and placed
at to_gltf(position) lines up with the terrain.
"""

import numpy as np


def to_gltf(vectors: np.ndarray) -> np.ndarray:
    assert vectors.ndim == 2 and vectors.shape[1] == 3, vectors.shape
    converted = np.empty_like(vectors)
    converted[:, 0] = -vectors[:, 1]
    converted[:, 1] = vectors[:, 2]
    converted[:, 2] = -vectors[:, 0]
    return converted


AXES = np.array([[0.0, -1.0, 0.0], [0.0, 0.0, 1.0], [-1.0, 0.0, 0.0]])  # to_gltf as a matrix


def rotation_to_gltf(rotation: np.ndarray) -> np.ndarray:
    """A 3 x 3 rotation in game axes, expressed in glTF axes."""
    assert rotation.shape == (3, 3), rotation.shape
    return np.asarray(AXES @ rotation @ AXES.T, dtype=np.float64)


def quaternion_to_gltf(quaternion: tuple[float, float, float, float]) -> tuple[float, float, float, float]:
    """A rotation quaternion (x, y, z, w) in game axes, in glTF axes: the axis turns, the angle stays."""
    x, y, z, w = quaternion
    return -y, z, -x, w


def quaternion_from_matrix(rotation: np.ndarray) -> tuple[float, float, float, float]:
    """(x, y, z, w) of a proper rotation matrix (Shepperd's method, stable for every angle)."""
    m = rotation
    trace = m[0, 0] + m[1, 1] + m[2, 2]
    if trace > 0:
        s = 2.0 * np.sqrt(trace + 1.0)
        q = ((m[2, 1] - m[1, 2]) / s, (m[0, 2] - m[2, 0]) / s, (m[1, 0] - m[0, 1]) / s, 0.25 * s)
    elif m[0, 0] > m[1, 1] and m[0, 0] > m[2, 2]:
        s = 2.0 * np.sqrt(1.0 + m[0, 0] - m[1, 1] - m[2, 2])
        q = (0.25 * s, (m[0, 1] + m[1, 0]) / s, (m[0, 2] + m[2, 0]) / s, (m[2, 1] - m[1, 2]) / s)
    elif m[1, 1] > m[2, 2]:
        s = 2.0 * np.sqrt(1.0 + m[1, 1] - m[0, 0] - m[2, 2])
        q = ((m[0, 1] + m[1, 0]) / s, 0.25 * s, (m[1, 2] + m[2, 1]) / s, (m[0, 2] - m[2, 0]) / s)
    else:
        s = 2.0 * np.sqrt(1.0 + m[2, 2] - m[0, 0] - m[1, 1])
        q = ((m[0, 2] + m[2, 0]) / s, (m[1, 2] + m[2, 1]) / s, 0.25 * s, (m[1, 0] - m[0, 1]) / s)
    norm = float(np.sqrt(sum(value * value for value in q)))
    x, y, z, w = (float(value) / norm for value in q)
    return x, y, z, w
