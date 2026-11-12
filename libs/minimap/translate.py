#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""md5translate.txt: which hashed BLP holds each minimap tile.

    parse_translate(text) -> Translation
    wmo_tiles(translation) -> dict[WMO path, list[WmoMinimapTile]]

The loose file textures/Minimap/md5translate.txt is grouped by directory:

    dir: Azeroth
    Azeroth\\map31_49.blp<TAB>3f0c....blp

The readable name numbers the column first, then the row (verified: all
951 Kalimdor names match WDT tiles that way, 408 the other way). The
hashed file is textures\\Minimap\\<md5>.blp in texture.MPQ. Names that are
not <dir>\\mapCC_RR.blp (WMO and doodad minimaps) are kept in `other`.

WMO minimaps are named <dir>\\<wmo>_<group>_<x>_<y>.blp, and belong to
World\\<dir>\\<wmo>.wmo. A tile is 256 x 256 px for 128 x 128 yards of
the group (2 px per yard); edge tiles are cut to the next power of two.
Tile (x, y) covers x from min_x + 128 x and y from min_y + 128 y, (min_x,
min_y) being the group's bounding box corner, and its image has x right
and y up, anchored at that cell's bottom-left. Verified against the
groups' floor geometry (docs/FORMAT_053.md).
"""

import re
from dataclasses import dataclass

MINIMAP_DIR = "textures\\Minimap\\"
MAX_LINES = 100_000  # the 0.5.3 file has 4 394
_TILE_NAME = re.compile(r"^(?P<dir>[^\\]+)\\map(?P<col>\d{2})_(?P<row>\d{2})\.blp$", re.IGNORECASE)
_WMO_TILE_NAME = re.compile(
    r"^(?P<dir>.+)\\(?P<wmo>[^\\]+)_(?P<group>\d{3})_(?P<x>\d{2})_(?P<y>\d{2})\.blp$", re.IGNORECASE
)
_HASHED_NAME = re.compile(r"^[0-9a-f]{32}\.blp$", re.IGNORECASE)


class TranslateError(Exception):
    """md5translate.txt does not have the expected form."""


@dataclass(frozen=True, slots=True)
class MinimapTile:
    directory: str  # as written, e.g. "Azeroth"
    row: int
    col: int
    blp: str  # full name in the game data, textures\Minimap\<md5>.blp


@dataclass(frozen=True, slots=True)
class WmoMinimapTile:
    group: int
    x: int
    y: int
    blp: str  # textures\Minimap\<md5>.blp


@dataclass(frozen=True)
class Translation:
    tiles: tuple[MinimapTile, ...]
    other: tuple[tuple[str, str], ...]  # (readable name, hashed name) of everything else


def parse_translate(text: str) -> Translation:
    lines = text.splitlines()
    if len(lines) > MAX_LINES:
        raise TranslateError(f"{len(lines)} lines; more than {MAX_LINES}")
    tiles: list[MinimapTile] = []
    other: list[tuple[str, str]] = []
    for number, line in enumerate(lines, start=1):
        if not line.strip() or line.startswith("dir:"):
            continue
        parts = line.split("\t")
        if len(parts) != 2 or not _HASHED_NAME.match(parts[1]):
            raise TranslateError(f"line {number}: expected '<name>\\t<md5>.blp', got {line!r}")
        readable, hashed = parts
        match = _TILE_NAME.match(readable)
        if match is None:
            other.append((readable, hashed))
            continue
        row, col = int(match["row"]), int(match["col"])
        if not (0 <= row < 64 and 0 <= col < 64):
            raise TranslateError(f"line {number}: tile {col}_{row} is outside the 64 x 64 map")
        tiles.append(MinimapTile(match["dir"], row, col, MINIMAP_DIR + hashed))
    return Translation(tuple(tiles), tuple(other))


def wmo_tiles(translation: Translation) -> dict[str, list[WmoMinimapTile]]:
    """WMO path (World\\<dir>\\<wmo>.wmo, as written) -> its minimap tiles, sorted."""
    tiles: dict[str, list[WmoMinimapTile]] = {}
    for readable, hashed in translation.other:
        match = _WMO_TILE_NAME.match(readable)
        if match is None:
            raise TranslateError(f"WMO minimap name {readable!r} is not <dir>\\<wmo>_<group>_<x>_<y>.blp")
        path = f"World\\{match['dir']}\\{match['wmo']}.wmo"
        tile = WmoMinimapTile(int(match["group"]), int(match["x"]), int(match["y"]), MINIMAP_DIR + hashed)
        tiles.setdefault(path, []).append(tile)
    return {
        path: sorted(items, key=lambda item: (item.group, item.y, item.x))
        for path, items in sorted(tiles.items())
    }
