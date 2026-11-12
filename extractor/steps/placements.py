#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Extractor step: doodad and WMO placements (MDDF / MODF) -> one JSON manifest per tile.

    run(game, cache_dir, options, maps=None) -> StepResult

Output under cache/placements/v<VERSION>/:

    <map>/<row>_<col>.json   {"wmos": [...], "doodads": [...]} for tiles that place anything
    <map>/global.json        the single WMO of a WMO-only map (dungeons), placed at offset 0
                             (libs/wdt/placement.py: the client's rule for global MODF)
    <map>/tiles.json         which tiles have a manifest

Each placement:

    model         GLB path under cache/models/v<n>/ (extractor/models/paths.py)
    exists        whether the client has the source model
    unique_id     as stored
    world         position in world coordinates (x north, y west, z up)
    translation, rotation, scale    the node transform in glTF axes:
                  a model's GLB placed with it lines up with the terrain
    doodad_set, name_set            WMOs only
    bounds        WMOs only: the world box MODF stores, [[min x, y, z], [max x, y, z]] in world
                  coordinates, so the client can measure distance to a building before loading it

The transform follows libs/wdt/placement.py, verified against the world
bounding boxes stored in MODF. Incremental per map, like the liquid step.
"""

import json
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from extractor.maps import find_maps
from extractor.models.paths import mdx_name, model_relative
from extractor.options import ExtractOptions
from extractor.output import remove_old_versions, write_served
from extractor.pool import run_pool, worker_game
from extractor.state import STATE_FILE, StepState, source_fingerprint
from extractor.step import StepResult
from libs.gltf.axes import quaternion_from_matrix, rotation_to_gltf, to_gltf
from libs.mpq.game_data import GameData
from libs.wdt.placement import (
    GLOBAL_OFFSET,
    TILE_OFFSET,
    DoodadPlacement,
    WmoPlacement,
    placement_matrix,
    world_bounds,
)
from libs.wdt.wdt import WdtFile

STEP = "placements"
VERSION = 3  # 2: the global WMO of a dungeon sits at offset 0, not the map centre; 3: WMO bounds
BATCH = 8
INDEX = "tiles.json"
GLOBAL = "global.json"


@dataclass(frozen=True, slots=True)
class TileTask:
    wdt: str
    key: str
    row: int
    col: int
    output_dir: str


def run(
    game: GameData, cache_dir: Path, options: ExtractOptions, maps: list[str] | None = None
) -> StepResult:
    """maps: limit to these WDT directories (tests); None = every map in Map.dbc."""
    started = time.perf_counter()
    output_dir = cache_dir / STEP / f"v{VERSION}"
    result = StepResult(step=STEP, version=VERSION, path=f"{STEP}/v{VERSION}")
    state = StepState.load(output_dir / STATE_FILE, STEP, VERSION, {})
    wanted: set[str] = set()
    stale: dict[str, tuple[str, str, bool]] = {}  # map key -> (WDT name, fingerprint, has global WMO)
    tasks: list[TileTask] = []
    for source in find_maps(game, maps):
        fingerprint = _fingerprint(game, source.wdt)
        recorded = [name for name in state.outputs if name.startswith(f"{source.key}/")]
        if f"{source.key}/{INDEX}" in recorded and all(
            state.is_current(output_dir, name, fingerprint) for name in recorded
        ):
            result.unchanged += len(recorded)
            wanted.update(recorded)
            continue
        tiles, has_global = _write_global(game, source.wdt, source.key, output_dir)
        stale[source.key] = (source.wdt, fingerprint, has_global)
        tasks.extend(TileTask(source.wdt, source.key, row, col, str(output_dir)) for row, col in tiles)

    outcomes = run_pool(_bake_tile, tasks, options.workers, game.data_dir, "placements", BATCH)
    for key, (_wdt, fingerprint, has_global) in stale.items():
        with_content = sorted([row, col] for map_key, row, col, has in outcomes if map_key == key and has)
        document = {"map": key, "tiles": with_content, "global": has_global}
        write_served(output_dir / key / INDEX, _json(document))
        names = [f"{key}/{row}_{col}.json" for row, col in with_content] + [f"{key}/{INDEX}"]
        names += [f"{key}/{GLOBAL}"] if has_global else []
        for name in names:
            state.record(name, fingerprint)
        wanted.update(names)
        result.written += len(names)
    state.prune(output_dir, wanted)
    state.save(output_dir / STATE_FILE)
    remove_old_versions(cache_dir / STEP, keep=output_dir.name)
    result.seconds = time.perf_counter() - started
    return result


def _write_global(
    game: GameData, wdt_name: str, key: str, output_dir: Path
) -> tuple[list[tuple[int, int]], bool]:
    """Write global.json for a WMO-only map; return the map's tiles and whether it has one."""
    with game.open(wdt_name) as wdt_file:
        wdt = WdtFile(wdt_file)
        tiles = [(entry.row, entry.col) for entry in wdt.tiles()]
        global_wmo = wdt.global_wmo
    if global_wmo is not None:
        entry = wmo_entry(global_wmo, game.exists, GLOBAL_OFFSET)
        write_served(output_dir / key / GLOBAL, _json({"wmos": [entry]}))
    return tiles, global_wmo is not None


def wmo_entry(
    placement: WmoPlacement, exists: Callable[[str], bool], offset: float = TILE_OFFSET
) -> dict[str, object]:
    entry = _transform(placement, placement.model, exists, offset)
    low, high = world_bounds(placement, offset)
    entry.update(
        {
            "doodad_set": placement.doodad_set,
            "name_set": placement.name_set,
            "flags": placement.flags,
            "bounds": [
                [round(float(value), 3) for value in np.minimum(low, high)],
                [round(float(value), 3) for value in np.maximum(low, high)],
            ],
        }
    )
    return entry


def doodad_entry(placement: DoodadPlacement, exists: Callable[[str], bool]) -> dict[str, object]:
    entry = _transform(placement, mdx_name(placement.model), exists)
    entry["flags"] = placement.flags
    return entry


def _transform(
    placement: DoodadPlacement | WmoPlacement,
    source: str,
    exists: Callable[[str], bool],
    offset: float = TILE_OFFSET,
) -> dict[str, object]:
    matrix = placement_matrix(placement, offset)
    rotation = matrix[:3, :3] / placement.scale
    world = matrix[:3, 3]
    translation = to_gltf(world.reshape(1, 3))[0]
    return {
        "model": model_relative(source),
        "exists": bool(exists(source)),
        "unique_id": placement.unique_id,
        "world": [round(float(value), 4) for value in world],
        "translation": [round(float(value), 4) for value in translation],
        "rotation": [round(value, 7) for value in quaternion_from_matrix(rotation_to_gltf(rotation))],
        "scale": round(placement.scale, 6),
    }


def _fingerprint(game: GameData, name: str) -> str:
    location = game.locate(name)
    assert location is not None, name
    return source_fingerprint(location.container)


def _json(document: object) -> bytes:
    return json.dumps(document, separators=(",", ":")).encode("utf-8")


# --- worker processes --------------------------------------------------------


def _bake_tile(task: TileTask) -> tuple[str, int, int, bool]:
    game = worker_game()
    with game.open(task.wdt) as wdt_file:
        tile = WdtFile(wdt_file).read_tile(task.row, task.col)
    if not tile.wmos and not tile.doodads:
        return task.key, task.row, task.col, False
    document = {
        "wmos": [wmo_entry(placement, game.exists) for placement in tile.wmos],
        "doodads": [doodad_entry(placement, game.exists) for placement in tile.doodads],
    }
    write_served(Path(task.output_dir) / task.key / f"{task.row}_{task.col}.json", _json(document))
    return task.key, task.row, task.col, True
