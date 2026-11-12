#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Extractor step: every map's WDT terrain -> GPU buffers, alpha atlases and height maps.

    run(game, cache_dir, options, maps=None) -> StepResult

Output under cache/terrain/v<VERSION>/ (formats in libs/terrain/):

    layout.bin                      texture and atlas uv, shared by every tile
    maps.json                       maps with terrain or a global WMO, their Map.dbc ids
    <map>/tiles.json                the map's tiles with height bounds
    <map>/<row>_<col>.mesh          positions, normals, layer textures, indices
    <map>/<row>_<col>.json          texture list (PNG paths under the textures step) and chunk layers
    <map>/<row>_<col>.alpha.png     alpha atlas, layers 1..3 in R, G, B
    <map>/<row>_<col>.shadow.png    baked shadow atlas
    <map>/<row>_<col>.height        compact height map for the app

<map> is the WDT directory in lower case (azeroth, kalimdor, ...). Maps
come from Map.dbc; two map ids may share a directory (Test and test).

Incremental per tile: a tile is redone when its WDT archive, the step
VERSION or the PNG level changed. The index files are rewritten on every
run. Textures that a tile names but the client lacks are listed as
warnings and in the tile JSON ("missing"), so the client can use a
placeholder without asking for them.
"""

import io
import json
import logging
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image

from extractor.options import ExtractOptions
from extractor.output import remove_old_versions, write_served
from extractor.pool import run_pool, worker_game
from extractor.state import STATE_FILE, StepState, source_fingerprint
from extractor.step import StepResult
from extractor.steps.textures import output_relative as texture_output
from libs.dbc.reader import DbcFile
from libs.dbc.tables import read_map
from libs.mpq.game_data import GameData
from libs.terrain.heightmap import encode_heights
from libs.terrain.layout import build_alpha_atlas, build_shadow_atlas, encode_layout
from libs.terrain.mesh import HEADER as MESH_HEADER
from libs.terrain.mesh import build_tile_mesh, encode_mesh, read_bounds
from libs.wdt.tile import Tile
from libs.wdt.wdt import WdtFile

STEP = "terrain"
VERSION = 1
BATCH = 1  # tiles are large tasks
TILE_SUFFIXES = (".mesh", ".json", ".alpha.png", ".shadow.png", ".height")
MAP_DBC = "DBFilesClient\\Map.dbc"

log = logging.getLogger("extractor.terrain")


@dataclass(frozen=True, slots=True)
class MapSource:
    key: str  # output directory: the WDT directory in lower case
    directory: str  # as written in Map.dbc
    name: str
    ids: tuple[int, ...]

    @property
    def wdt(self) -> str:
        return f"World\\Maps\\{self.directory}\\{self.directory}.wdt"


@dataclass(frozen=True, slots=True)
class TileTask:
    wdt: str
    key: str
    row: int
    col: int
    output_dir: str
    png_level: int


def run(
    game: GameData, cache_dir: Path, options: ExtractOptions, maps: list[str] | None = None
) -> StepResult:
    """maps: limit to these WDT directories (tests); None = every map in Map.dbc."""
    started = time.perf_counter()
    output_dir = cache_dir / STEP / f"v{VERSION}"
    result = StepResult(step=STEP, version=VERSION, path=f"{STEP}/v{VERSION}")
    params: dict[str, object] = {"png_compress_level": options.png_compress_level}
    state = StepState.load(output_dir / STATE_FILE, STEP, VERSION, params)
    sources = find_maps(game, maps)

    tasks: list[TileTask] = []
    fingerprints: dict[str, str] = {}
    wanted: set[str] = set()
    index: dict[str, tuple[MapSource, list[tuple[int, int]], bool]] = {}
    for source in sources:
        tiles, has_global_wmo = list_tiles(game, source)
        index[source.key] = (source, tiles, has_global_wmo)
        fingerprints[source.key] = _fingerprint(game, source.wdt)
        for row, col in tiles:
            outputs = tile_outputs(source.key, row, col)
            wanted.update(outputs)
            if all(state.is_current(output_dir, name, fingerprints[source.key]) for name in outputs):
                result.unchanged += 1
            else:
                tasks.append(
                    TileTask(source.wdt, source.key, row, col, str(output_dir), options.png_compress_level)
                )
    log.info(
        "%d tiles in %d maps: %d unchanged, %d to bake",
        len(wanted) // len(TILE_SUFFIXES),
        len(index),
        result.unchanged,
        len(tasks),
    )

    for key, row, col, size in run_pool(_bake_tile, tasks, options.workers, game.data_dir, "terrain", BATCH):
        for name in tile_outputs(key, row, col):
            state.record(name, fingerprints[key])
        result.written += 1
        result.output_bytes += size

    state.prune(output_dir, wanted)
    result.warnings.extend(write_indexes(output_dir, index))
    state.save(output_dir / STATE_FILE)
    remove_old_versions(cache_dir / STEP, keep=output_dir.name)
    result.seconds = time.perf_counter() - started
    return result


def find_maps(game: GameData, only: list[str] | None) -> list[MapSource]:
    """Maps in Map.dbc whose WDT exists, one per directory (case-insensitive)."""
    rows = read_map(DbcFile.parse(game.read(MAP_DBC)))
    by_key: dict[str, MapSource] = {}
    for row in sorted(rows, key=lambda item: item.id):
        key = row.directory.lower()
        if only is not None and key not in {name.lower() for name in only}:
            continue
        if key in by_key:
            known = by_key[key]
            by_key[key] = MapSource(key, known.directory, known.name, (*known.ids, row.id))
            continue
        source = MapSource(key, row.directory, row.name, (row.id,))
        if not game.exists(source.wdt):
            log.info("map %d %s has no WDT; skipped", row.id, row.directory)
            continue
        by_key[key] = source
    return [by_key[key] for key in sorted(by_key)]


def list_tiles(game: GameData, source: MapSource) -> tuple[list[tuple[int, int]], bool]:
    with game.open(source.wdt) as wdt_file:
        wdt = WdtFile(wdt_file)
        return [(entry.row, entry.col) for entry in wdt.tiles()], wdt.global_wmo is not None


def tile_outputs(key: str, row: int, col: int) -> list[str]:
    return [f"{key}/{row}_{col}{suffix}" for suffix in TILE_SUFFIXES]


def write_indexes(
    output_dir: Path, index: dict[str, tuple[MapSource, list[tuple[int, int]], bool]]
) -> list[str]:
    """layout.bin, maps.json and each map's tiles.json. Returns warnings (missing textures)."""
    write_served(output_dir / "layout.bin", encode_layout())
    maps = []
    missing: dict[str, int] = {}
    for key, (source, tiles, has_global_wmo) in sorted(index.items()):
        entries = []
        for row, col in tiles:
            with (output_dir / f"{key}/{row}_{col}.mesh").open("rb") as mesh:
                low, high = read_bounds(mesh.read(MESH_HEADER.size))
            entries.append([row, col, round(low, 3), round(high, 3)])
            tile_json = json.loads((output_dir / f"{key}/{row}_{col}.json").read_text(encoding="utf-8"))
            for position in tile_json["missing"]:
                name = tile_json["textures"][position]
                missing[name] = missing.get(name, 0) + 1
        tiles_document = {"map": key, "tiles": entries}
        write_served(output_dir / key / "tiles.json", _json(tiles_document))
        maps.append(
            {
                "key": key,
                "directory": source.directory,
                "name": source.name,
                "ids": list(source.ids),
                "tiles": len(tiles),
                "global_wmo": has_global_wmo,
            }
        )
    write_served(output_dir / "maps.json", _json({"maps": maps}))
    return [f"missing texture {name} (used by {count} tiles)" for name, count in sorted(missing.items())]


def _fingerprint(game: GameData, name: str) -> str:
    location = game.locate(name)
    assert location is not None, name
    return source_fingerprint(location.container)


def _json(document: object) -> bytes:
    return json.dumps(document, separators=(",", ":")).encode("utf-8")


# --- worker processes --------------------------------------------------------


def _bake_tile(task: TileTask) -> tuple[str, int, int, int]:
    game = worker_game()
    with game.open(task.wdt) as wdt_file:
        tile = WdtFile(wdt_file).read_tile(task.row, task.col)
    base = Path(task.output_dir) / task.key / f"{task.row}_{task.col}"
    mesh = build_tile_mesh(tile)
    files = {
        ".mesh": encode_mesh(mesh),
        ".json": _json(tile_document(tile, game)),
        ".height": encode_heights(tile.row, tile.col, mesh.positions[:, 2]),
        ".alpha.png": _png(build_alpha_atlas(tile), task.png_level),
        ".shadow.png": _png(build_shadow_atlas(tile), task.png_level),
    }
    for suffix, data in files.items():
        write_served(base.with_name(base.name + suffix), data)
    return task.key, task.row, task.col, sum(len(data) for data in files.values())


def tile_document(tile: Tile, game: GameData) -> dict[str, object]:
    textures = [texture_output(name) for name in tile.textures]
    return {
        "row": tile.row,
        "col": tile.col,
        "textures": textures,
        "missing": [index for index, name in enumerate(tile.textures) if not game.exists(name)],
        "chunks": [
            {
                "layers": [[layer.texture, layer.flags, layer.effect] for layer in chunk.layers],
                "holes": chunk.holes,
                "area": chunk.area,
                "liquid": chunk.liquid,
            }
            for chunk in tile.chunks
        ],
    }


def _png(pixels: np.ndarray, level: int) -> bytes:
    buffer = io.BytesIO()
    Image.fromarray(pixels).save(buffer, "PNG", compress_level=level)
    return buffer.getvalue()
