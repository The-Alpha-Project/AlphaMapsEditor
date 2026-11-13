#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The world square of a map tile, for the spawn queries (libs/wdt/geometry.py numbers)."""

from dataclasses import dataclass

from libs.wdt.geometry import MAP_TILES, TILE_SIZE, tile_origin


@dataclass(frozen=True)
class TileBounds:
    """x_min < x <= x_max and y_min < y <= y_max (world axes: x north, y west), as tile_of() counts."""

    x_min: float
    x_max: float
    y_min: float
    y_max: float


def tile_bounds(row: int, col: int) -> TileBounds:
    if not (0 <= row < MAP_TILES and 0 <= col < MAP_TILES):
        raise ValueError(f"tile {row}_{col} is outside the map")
    x, y = tile_origin(row, col)
    return TileBounds(x_min=x, x_max=x + TILE_SIZE, y_min=y, y_max=y + TILE_SIZE)
