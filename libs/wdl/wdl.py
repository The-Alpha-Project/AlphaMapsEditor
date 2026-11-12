#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""A map's WDL: the coarse height map used for terrain far away.

    wdl = WdlFile(data)
    wdl.tiles() -> list[(row, col)]
    outer, inner = wdl.heights(row, col)     (17, 17) and (16, 16) int16

Layout in 0.5.3 (all 20 maps): MVER (18), MAOF with 64 x 64 u32 absolute
offsets (0 = no tile), then one MARE per tile: 545 int16, first 17 x 17
outer points, then 16 x 16 inner points. Outer point (i, j) sits at the
corner of terrain chunk (i, j), i running south (-x) and j east (-y) as
in the WDT; inner point (i, j) at that chunk's centre. Verified against
the terrain's heights: outer points differ by 0.5 yards in median (the
values are whole yards), and 8.8 if read transposed.
"""

import struct

import numpy as np

from libs.wdt.chunks import WdtError, chunk_in
from libs.wdt.geometry import MAP_TILES

WDL_VERSION = 18
OUTER = 17
INNER = 16
MARE_SIZE = (OUTER * OUTER + INNER * INNER) * 2  # 1090


class WdlFile:
    def __init__(self, data: bytes) -> None:
        self._data = data
        mver = chunk_in(data, 0, "MVER")
        version = struct.unpack_from("<I", data, mver.data_offset)[0]
        if version != WDL_VERSION:
            raise WdtError(f"WDL version {version}, expected {WDL_VERSION}")
        maof = chunk_in(data, mver.end, "MAOF")
        if maof.size != 4 * MAP_TILES * MAP_TILES:
            raise WdtError(f"MAOF is {maof.size} bytes")
        offsets = struct.unpack_from(f"<{MAP_TILES * MAP_TILES}I", data, maof.data_offset)
        self._tiles: dict[tuple[int, int], int] = {}
        for index, offset in enumerate(offsets):
            if offset == 0:
                continue
            mare = chunk_in(data, offset, "MARE")
            if mare.size != MARE_SIZE:
                raise WdtError(f"MARE at {offset} is {mare.size} bytes")
            self._tiles[divmod(index, MAP_TILES)] = mare.data_offset

    def tiles(self) -> list[tuple[int, int]]:
        return sorted(self._tiles)

    def heights(self, row: int, col: int) -> tuple[np.ndarray, np.ndarray]:
        offset = self._tiles.get((row, col))
        if offset is None:
            raise WdtError(f"no WDL tile {row}_{col}")
        values = np.frombuffer(self._data, "<i2", OUTER * OUTER + INNER * INNER, offset)
        return values[: OUTER * OUTER].reshape(OUTER, OUTER).copy(), values[OUTER * OUTER :].reshape(
            INNER, INNER
        ).copy()
