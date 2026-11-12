#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""From the game's axes to glTF's.

    to_gltf(vectors) -> vectors       positions and normals, (n, 3)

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
