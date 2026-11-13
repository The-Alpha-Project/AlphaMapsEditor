#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Liquid in a v14 WMO group (MLIQ), and its surface as triangles.

    liquid = parse_liquid(group)            -> WmoLiquid | None
    positions, triangles = liquid.surface()  WMO-local game axes, counter-clockwise from above

MLIQ (one per group that has the 0x1000 flag; 135 groups in 0.5.3):

    30-byte header: vertex count x, y (i32), cell count x, y (i32),
                    corner (3 float), material (u16)
    (cells x + 1) * (cells y + 1) vertices of 8 bytes: 4 bytes of flow data, then the height (float)
    cells x * cells y bytes: low nibble 15 = no liquid, else the liquid type

The grid is turned against the WMO's axes: cell (row r, column q) covers
x from corner_x - r * UNIT down and y from corner_y + q * UNIT up, with
UNIT = 533.33 / 128. Verified on all 135: with this layout 63 % of the
liquid cells lie over a floor of their group, against 4 % with x running up.

The type follows the client (MapObjRender.cpp: CMapObj::RenderLiquid_0):
the first cell of the first row that has liquid decides it, nibble 0 / 4 / 8
water (interior unless the group has flag 0x08 or 0x40), 3 slime, 2 / 6 / 7
magma. The nibble also picks the texture set (CMap::liquidTexBaseName):
0 and 4 the lake texture, 8 the fast water texture, 2 and 6 lava, 3 and 7
slime. Texture coordinates as the client: water one texture per cell (the
vertex's column and row), magma and slime the vertex's own s and t (signed
16-bit) / 256 (CMapObj::RenderMagma).

Editor rule (not the client): a few magma groups store s and t that jump by many texture repeats
between two neighbouring vertices: Ironforge's R_connect02 keeps u modulo 10 (0.26 beside 9.73),
another Ironforge flow has border vertices at exactly 6.0. The client interpolates straight across,
squeezing the repeats into one cell as a band of stripes. The ring of lava round the Great Forge
runs u like an angle, so a seam somewhere cannot be avoided. Here each cell has its own corners:
in a cell whose coordinate spans more than JUMP repeats, the corners on the far side of the gap move
by whole repeats to continue the gradient beside them (_mend_seams). The texel at every corner
stays; only that seam cell's interpolation changes.
"""

import struct
from dataclasses import dataclass

import numpy as np

from libs.wmo.group import WmoGroup
from libs.wmo.root import WmoError

UNIT = 1600.0 / 3.0 / 128.0  # 4.1667 yards
HEADER = struct.Struct("<iiii3fH")
NO_LIQUID = 0x0F
GROUP_HAS_LIQUID = 0x1000
GROUP_EXTERIOR_LIT = 0x08 | 0x40
WATER, MAGMA, SLIME = "water", "magma", "slime"
KINDS = {0: WATER, 4: WATER, 8: WATER, 3: SLIME, 2: MAGMA, 6: MAGMA, 7: MAGMA}
JUMP = 2.0  # texture repeats between neighbouring vertices that count as a break in the data
TEXTURE_SETS = {0: "lake", 4: "lake", 8: "fast", 2: "lava", 6: "lava", 3: "slime", 7: "slime"}


@dataclass(frozen=True)
class WmoLiquid:
    corner: tuple[float, float, float]
    material: int
    heights: np.ndarray  # (rows + 1, columns + 1) float32
    cells: np.ndarray  # (rows, columns) uint8 as stored
    kind: str  # water, magma or slime
    interior: bool
    texture: str = "lake"  # lake, fast, lava or slime (TEXTURE_SETS)
    vertex_data: np.ndarray | None = None  # (rows + 1, columns + 1, 4) uint8: flow bytes, or s and t (i16)

    @property
    def drawn(self) -> np.ndarray:
        return np.asarray((self.cells & NO_LIQUID) != NO_LIQUID, dtype=bool)

    def surface(self) -> tuple[np.ndarray, np.ndarray]:
        """(V, 3) float32 positions and (T, 3) int64 triangles of the drawn cells."""
        positions, triangles, _uv = self.surface_with_uv()
        return positions, triangles

    def surface_with_uv(self) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """surface() and (V, 2) float32 texture coordinates, as the client gives them (module docstring)."""
        rows, columns = np.nonzero(self.drawn)
        corners = [(rows, columns), (rows, columns + 1), (rows + 1, columns), (rows + 1, columns + 1)]
        positions = np.empty((len(rows) * 4, 3), dtype=np.float32)
        uv = np.empty((len(rows) * 4, 2), dtype=np.float32)
        st = None
        if self.kind != WATER and self.vertex_data is not None:
            st = np.ascontiguousarray(self.vertex_data).view("<i2").astype(np.float32)  # (rows+1, cols+1, 2)
        for index, (row, column) in enumerate(corners):
            positions[index::4, 0] = self.corner[0] - row * UNIT
            positions[index::4, 1] = self.corner[1] + column * UNIT
            positions[index::4, 2] = self.heights[row, column]
            if st is None:
                uv[index::4, 0] = column
                uv[index::4, 1] = row
            else:
                uv[index::4] = st[row, column] / 256.0
        if st is not None:
            _mend_seams(uv, st / 256.0, rows, columns)
        base = np.arange(len(rows)) * 4
        # Corners 0 (r, q), 1 (r, q+1), 2 (r+1, q), 3 (r+1, q+1): counter-clockwise from above.
        triangles = np.concatenate(
            [np.stack([base, base + 1, base + 3], 1), np.stack([base, base + 3, base + 2], 1)]
        )
        return positions, triangles, uv


def parse_liquid(group: WmoGroup) -> WmoLiquid | None:
    raw = group.raw.get("MLIQ")
    if raw is None:
        return None
    if len(raw) < HEADER.size:
        raise WmoError(f"MLIQ is {len(raw)} bytes")
    vertices_x, vertices_y, cells_x, cells_y, corner_x, corner_y, corner_z, material = HEADER.unpack_from(raw)
    if (vertices_x, vertices_y) != (cells_x + 1, cells_y + 1) or min(cells_x, cells_y) < 1:
        raise WmoError(f"MLIQ has {vertices_x} x {vertices_y} vertices for {cells_x} x {cells_y} cells")
    vertex_bytes = vertices_x * vertices_y * 8
    if HEADER.size + vertex_bytes + cells_x * cells_y != len(raw):
        raise WmoError(f"MLIQ of {len(raw)} bytes does not hold its {cells_x} x {cells_y} grid")
    vertices = np.frombuffer(raw, np.uint8, vertex_bytes, HEADER.size).reshape(vertices_y, vertices_x, 8)
    heights = np.ascontiguousarray(vertices[..., 4:]).view("<f4")[..., 0].astype(np.float32)
    cells = np.frombuffer(raw, np.uint8, cells_x * cells_y, HEADER.size + vertex_bytes).reshape(
        cells_y, cells_x
    )
    nibble = _nibble(cells)
    kind = KINDS[nibble]
    interior = kind == WATER and not group.flags & GROUP_EXTERIOR_LIT
    vertex_data = np.ascontiguousarray(vertices[..., :4]).copy()
    return WmoLiquid(
        (corner_x, corner_y, corner_z),
        material,
        heights,
        cells.copy(),
        kind,
        interior,
        TEXTURE_SETS[nibble],
        vertex_data,
    )


def _nibble(cells: np.ndarray) -> int:
    """The client's rule: the first liquid cell of the first row; if that row has none, the first anywhere."""
    for row in (cells[0], cells.ravel()):
        for value in row:
            nibble = int(value) & NO_LIQUID
            if nibble != NO_LIQUID:
                if nibble not in KINDS:
                    raise WmoError(f"liquid type {nibble} is unknown")
                return nibble
    raise WmoError("MLIQ has no liquid cell")


def _mend_seams(uv: np.ndarray, st: np.ndarray, rows: np.ndarray, columns: np.ndarray) -> None:
    """In place on the cells' own corners (4 per cell, as surface_with_uv lays them out): in a cell whose
    coordinate spans more than JUMP, the corners on the smaller side of the largest gap move by whole
    repeats to continue the gradient of the corner beside them (module docstring)."""
    offsets = ((0, 0), (0, 1), (1, 0), (1, 1))
    spans = np.ptp(uv.reshape(-1, 4, 2), axis=1)
    for cell, axis in zip(*np.nonzero(spans > JUMP), strict=True):
        corners = uv[cell * 4 : cell * 4 + 4, axis]
        order = np.argsort(corners)
        gaps = np.diff(corners[order])
        split = int(np.argmax(gaps)) + 1
        low, high = order[:split], order[split:]
        moved, anchors = (low, high) if len(low) <= len(high) else (high, low)
        r0, c0 = int(rows[cell]), int(columns[cell])
        for corner in moved:
            dr, dc = offsets[corner]
            # The anchor corner beside it in the cell (same row first); the gradient one vertex further on.
            beside = [a for a in anchors if offsets[a][0] == dr]
            beside = beside or [a for a in anchors if offsets[a][1] == dc]
            anchor = beside[0] if beside else anchors[0]
            ar, ac = r0 + offsets[anchor][0], c0 + offsets[anchor][1]
            fr, fc = 2 * ar - (r0 + dr), 2 * ac - (c0 + dc)
            predicted = st[ar, ac, axis]
            if 0 <= fr < st.shape[0] and 0 <= fc < st.shape[1] and abs(st[fr, fc, axis] - predicted) <= JUMP:
                predicted = 2 * predicted - st[fr, fc, axis]
            corners[corner] += round(float(predicted - corners[corner]))
        uv[cell * 4 : cell * 4 + 4, axis] = corners
