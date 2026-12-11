#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Extractor step: minimap tiles -> one PNG tile pyramid per map, for Leaflet (CRS.Simple).

    run(game, cache_dir, options, maps=None) -> StepResult

Output under cache/minimap/v<VERSION>/:

    maps.json                   the coordinate mapping, and per map its native tiles
    <map>/<z>/<x>_<y>.png       zoom 0 (the whole 64 x 64 map in one tile) .. 6 (one per ADT tile)

At zoom z a map is 2^z x 2^z tiles of 256 px: x is the column (east), y
the row (south), as Leaflet counts them. At zoom 6 one pixel is
533.33 / 256 yards, and world (x, y) sits at pixel

    px = (X_MAX - y) / yards_per_pixel,   py = (X_MAX - x) / yards_per_pixel

with X_MAX = 17066.67 (libs/wdt/geometry.py), the same coordinates as the 3D view.

A tile at zoom z is the four zoom z+1 tiles below it, halved with a 2 x 2
box filter. Where a child is missing the parent is transparent; a fully
covered tile is stored as RGB, any other as RGBA. A tile with no
children is not written, so the client should use the tile list in
maps.json (or treat 404 as empty).

Editor rule (v3): some client tiles (DXT; 49 of Azeroth's 701, 7 of Kalimdor's 951, 24 of Shadowfang's 25)
carry a grey first row (about 127, 127, 127, flat or a little noisy) above ordinary terrain, a stripe across
the map where they meet the tile above; such a row is replaced by the one below it (mend_grey_top_row). Only
the odd row out: a grey row like the rows below it (stone, snow) is left alone.

Minimap directories (md5translate.txt) are matched to maps by name, with
the aliases below where the names differ. A directory that matches no map
with terrain is a warning.

Incremental: a native tile is redone when texture.MPQ or md5translate.txt
changes, a parent when any child's fingerprint changes (its own is a hash
of its children's), and everything when VERSION or the PNG level changes.
"""

import hashlib
import io
import json
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from numpy.typing import NDArray
from PIL import Image

from extractor.maps import find_maps
from extractor.options import ExtractOptions
from extractor.output import remove_old_versions, write_atomic, write_served
from extractor.pool import run_pool, worker_game
from extractor.state import STATE_FILE, StepState, source_fingerprint
from extractor.step import StepResult
from libs.blp.decoder import decode
from libs.minimap.translate import MinimapTile, parse_translate
from libs.mpq.game_data import GameData
from libs.wdt.geometry import TILE_SIZE, X_MAX

STEP = "minimap"
VERSION = 3  # 2: grey top rows mended; 3: also noisy grey ones
TRANSLATE = "textures\\Minimap\\md5translate.txt"
TILE_PIXELS = 256
NATIVE_ZOOM = 6  # 2^6 = 64 tiles per side
BATCH = 8
# Minimap directory -> map key, where md5translate.txt names them differently.
# Verified: each has exactly the tiles of that map's WDT.
DIRECTORY_ALIASES = {
    "razorfendownsinstance": "razorfendowns",
    "razorfenkraul": "razorfenkraulinstance",
}

TileKey = tuple[str, int, int, int]  # map key, zoom, x (column), y (row)


@dataclass(frozen=True, slots=True)
class NativeTask:
    blp: str
    output: str
    png_level: int


@dataclass(frozen=True, slots=True)
class ParentTask:
    children: tuple[
        str | None, str | None, str | None, str | None
    ]  # north-west, north-east, south-west, south-east
    output: str
    png_level: int


def tile_path(key: TileKey) -> str:
    map_key, zoom, x, y = key
    return f"{map_key}/{zoom}/{x}_{y}.png"


def run(
    game: GameData, cache_dir: Path, options: ExtractOptions, maps: list[str] | None = None
) -> StepResult:
    """maps: limit to these map keys (tests); None = every map."""
    started = time.perf_counter()
    output_dir = cache_dir / STEP / f"v{VERSION}"
    result = StepResult(step=STEP, version=VERSION, path=f"{STEP}/v{VERSION}")
    params: dict[str, object] = {"png_compress_level": options.png_compress_level}
    state = StepState.load(output_dir / STATE_FILE, STEP, VERSION, params)

    translation = parse_translate(game.read(TRANSLATE).decode("latin-1"))
    by_map, warnings = match_directories(game, translation.tiles, maps)
    result.warnings.extend(warnings)
    pyramid = pyramid_fingerprints(game, by_map)

    for zoom in range(NATIVE_ZOOM, -1, -1):
        keys = sorted(key for key in pyramid if key[1] == zoom)
        stale = [key for key in keys if not state.is_current(output_dir, tile_path(key), pyramid[key])]
        result.unchanged += len(keys) - len(stale)
        result.output_bytes += sum(_bake_level(game, by_map, output_dir, stale, zoom, options))
        for key in stale:
            state.record(tile_path(key), pyramid[key])
        result.written += len(stale)

    state.prune(output_dir, {tile_path(key) for key in pyramid})
    write_served(output_dir / "maps.json", _json(maps_document(by_map)))
    state.save(output_dir / STATE_FILE)
    remove_old_versions(cache_dir / STEP, keep=output_dir.name)
    result.seconds = time.perf_counter() - started
    return result


def match_directories(
    game: GameData, tiles: tuple[MinimapTile, ...], only: list[str] | None
) -> tuple[dict[str, list[MinimapTile]], list[str]]:
    """Group minimap tiles by map key. Returns (tiles by map, warnings)."""
    known = {source.key: source for source in find_maps(game)}
    wanted = None if only is None else {name.lower() for name in only}
    by_map: dict[str, list[MinimapTile]] = {}
    unmatched: dict[str, int] = {}
    for tile in tiles:
        key = DIRECTORY_ALIASES.get(tile.directory.lower(), tile.directory.lower())
        if key not in known:
            unmatched[tile.directory] = unmatched.get(tile.directory, 0) + 1
        elif wanted is None or key in wanted:
            by_map.setdefault(key, []).append(tile)
    warnings = [
        f"minimap directory {name} ({count} tiles) matches no map"
        for name, count in sorted(unmatched.items())
    ]
    return {
        key: sorted(by_map[key], key=lambda item: (item.row, item.col)) for key in sorted(by_map)
    }, warnings


def pyramid_fingerprints(game: GameData, by_map: dict[str, list[MinimapTile]]) -> dict[TileKey, str]:
    """Every tile of every zoom level, with the fingerprint that decides whether it is current."""
    translate_fingerprint = _container_fingerprint(game, TRANSLATE)
    pyramid: dict[TileKey, str] = {}
    for map_key, tiles in by_map.items():
        for tile in tiles:
            source = _container_fingerprint(game, tile.blp)
            pyramid[(map_key, NATIVE_ZOOM, tile.col, tile.row)] = f"{source}|{translate_fingerprint}"
    for zoom in range(NATIVE_ZOOM - 1, -1, -1):
        parents = sorted({(key[0], zoom, key[2] // 2, key[3] // 2) for key in pyramid if key[1] == zoom + 1})
        for parent in parents:
            children = [pyramid.get(child, "-") for child in _children(parent)]
            pyramid[parent] = hashlib.sha256("|".join(children).encode()).hexdigest()
    return pyramid


def maps_document(by_map: dict[str, list[MinimapTile]]) -> dict[str, object]:
    return {
        "tile_pixels": TILE_PIXELS,
        "native_zoom": NATIVE_ZOOM,
        "x_max": X_MAX,
        "yards_per_pixel": TILE_SIZE / TILE_PIXELS,
        "path": "<map>/<z>/<x>_<y>.png",
        "maps": [
            {"key": key, "directory": tiles[0].directory, "tiles": [[tile.row, tile.col] for tile in tiles]}
            for key, tiles in by_map.items()
        ],
    }


def _bake_level(
    game: GameData,
    by_map: dict[str, list[MinimapTile]],
    output_dir: Path,
    stale: list[TileKey],
    zoom: int,
    options: ExtractOptions,
) -> list[int]:
    level = options.png_compress_level
    if zoom == NATIVE_ZOOM:
        blps = {(key, tile.col, tile.row): tile.blp for key, tiles in by_map.items() for tile in tiles}
        natives = [NativeTask(blps[(k[0], k[2], k[3])], str(output_dir / tile_path(k)), level) for k in stale]
        return run_pool(_bake_native, natives, options.workers, game.data_dir, "minimap native", BATCH)
    parents = []
    for key in stale:
        paths = [output_dir / tile_path(child) for child in _children(key)]
        north_west, north_east, south_west, south_east = (
            str(path) if path.is_file() else None for path in paths
        )
        children = (north_west, north_east, south_west, south_east)
        assert any(children), key
        parents.append(ParentTask(children, str(output_dir / tile_path(key)), level))
    return run_pool(_bake_parent, parents, options.workers, None, f"minimap zoom {zoom}", BATCH)


def _children(key: TileKey) -> list[TileKey]:
    map_key, zoom, x, y = key
    return [(map_key, zoom + 1, 2 * x + dx, 2 * y + dy) for dy in (0, 1) for dx in (0, 1)]


def _container_fingerprint(game: GameData, name: str) -> str:
    location = game.locate(name)
    if location is None:
        raise FileNotFoundError(f"{name} is named by md5translate.txt but not in the game data")
    return source_fingerprint(location.container)


def _json(document: object) -> bytes:
    return json.dumps(document, separators=(",", ":")).encode("utf-8")


# --- worker processes --------------------------------------------------------


GREY_EDGE = 127
GREY_TOLERANCE = 16  # per channel
GREY_SHARE = 0.75  # of the row's pixels within the tolerance
EDGE_DIFFERENCE = 20.0  # mean per channel between the row and the one below it
ODD_ROW = 3.0  # and that many times the difference between the next two rows


def mend_grey_top_row(rgb: NDArray[np.uint8]) -> NDArray[np.uint8]:
    """The tile with a grey first row unlike the rows below, that row replaced (see the module notes)."""
    row = rgb[0].astype(np.int16)
    below = rgb[1].astype(np.int16)
    grey = float((np.abs(row - GREY_EDGE) <= GREY_TOLERANCE).all(axis=1).mean())
    edge = float(np.abs(row - below).mean())
    inner = float(np.abs(below - rgb[2].astype(np.int16)).mean())
    if grey < GREY_SHARE or edge <= EDGE_DIFFERENCE or edge <= ODD_ROW * inner:
        return rgb
    mended = rgb.copy()
    mended[0] = rgb[1]
    return mended


def _bake_native(task: NativeTask) -> int:
    image = decode(worker_game().read(task.blp))
    assert (image.width, image.height) == (TILE_PIXELS, TILE_PIXELS), task.blp
    rgb = mend_grey_top_row(np.ascontiguousarray(image.rgba[:, :, :3]))
    return _write_png(Image.fromarray(rgb), task.output, task.png_level)


def _bake_parent(task: ParentTask) -> int:
    canvas = Image.new("RGBA", (2 * TILE_PIXELS, 2 * TILE_PIXELS), (0, 0, 0, 0))
    for index, child in enumerate(task.children):
        if child is None:
            continue
        with Image.open(child) as image:
            corner = ((index % 2) * TILE_PIXELS, (index // 2) * TILE_PIXELS)
            canvas.paste(image.convert("RGBA"), corner)
    reduced = canvas.reduce(2)
    alpha_low, _alpha_high = reduced.getchannel("A").getextrema()
    if alpha_low == 255:
        reduced = reduced.convert("RGB")
    return _write_png(reduced, task.output, task.png_level)


def _write_png(image: Image.Image, output: str, level: int) -> int:
    buffer = io.BytesIO()
    image.save(buffer, "PNG", compress_level=level)
    data = buffer.getvalue()
    write_atomic(Path(output), data)
    return len(data)
