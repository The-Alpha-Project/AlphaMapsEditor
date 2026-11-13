#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Extractor step: the liquid (MCLQ) in every map's WDT -> plain surface meshes per kind.

    run(game, cache_dir, options, maps=None) -> StepResult

Output under cache/liquid/v<VERSION>/ (format in libs/terrain/liquid.py):

    maps.json                   maps with liquid, and how many tiles have it
    <map>/tiles.json            [row, col, [kinds]] for every tile with liquid
    <map>/<row>_<col>.liquid    one mesh per kind (river, ocean, magma, slime)

Tiles without liquid get no file. 0.5.3 has only river and ocean; the
other kinds are handled but never occur.

Incremental per map: a map is redone when its WDT archive or the step
VERSION changed, or when one of its outputs is missing.
"""

import json
import time
from dataclasses import dataclass
from pathlib import Path

from extractor.maps import MapSource, find_maps
from extractor.options import ExtractOptions
from extractor.output import remove_old_versions, write_served
from extractor.pool import run_pool, worker_game
from extractor.state import STATE_FILE, StepState, source_fingerprint
from extractor.step import StepResult
from libs.mpq.game_data import GameData
from libs.terrain.liquid import KIND_NAMES, build_liquid_meshes, encode_liquid
from libs.wdt.wdt import WdtFile

STEP = "liquid"
VERSION = 2  # 2: per-vertex depth (river, ocean) and texture coordinates (magma, slime)
BATCH = 4
INDEX = "tiles.json"


@dataclass(frozen=True, slots=True)
class TileTask:
    wdt: str
    key: str
    row: int
    col: int
    output_dir: str


Outcome = tuple[str, int, int, int, list[str]]  # map key, row, col, bytes written, kind names


def run(
    game: GameData, cache_dir: Path, options: ExtractOptions, maps: list[str] | None = None
) -> StepResult:
    """maps: limit to these WDT directories (tests); None = every map in Map.dbc."""
    started = time.perf_counter()
    output_dir = cache_dir / STEP / f"v{VERSION}"
    result = StepResult(step=STEP, version=VERSION, path=f"{STEP}/v{VERSION}")
    state = StepState.load(output_dir / STATE_FILE, STEP, VERSION, {})

    tasks: list[TileTask] = []
    stale: dict[str, str] = {}  # map key -> WDT fingerprint
    wanted: set[str] = set()
    for source in find_maps(game, maps):
        tiles = _tiles(game, source)
        if not tiles:
            continue
        fingerprint = _fingerprint(game, source.wdt)
        recorded = [name for name in state.outputs if name.startswith(f"{source.key}/")]
        if f"{source.key}/{INDEX}" in recorded and all(
            state.is_current(output_dir, name, fingerprint) for name in recorded
        ):
            result.unchanged += len(recorded)
            wanted.update(recorded)
            continue
        stale[source.key] = fingerprint
        tasks.extend(TileTask(source.wdt, source.key, row, col, str(output_dir)) for row, col in tiles)

    outcomes = run_pool(_bake_tile, tasks, options.workers, game.data_dir, "liquid", BATCH)
    for key, fingerprint in stale.items():
        names = _write_map_index(output_dir, key, [outcome for outcome in outcomes if outcome[0] == key])
        for name in names:
            state.record(name, fingerprint)
        wanted.update(names)
        result.written += len(names)
    result.output_bytes = sum(outcome[3] for outcome in outcomes)

    state.prune(output_dir, wanted)
    _write_maps_index(output_dir, sorted({name.split("/")[0] for name in wanted}))
    state.save(output_dir / STATE_FILE)
    remove_old_versions(cache_dir / STEP, keep=output_dir.name)
    result.seconds = time.perf_counter() - started
    return result


def _tiles(game: GameData, source: MapSource) -> list[tuple[int, int]]:
    with game.open(source.wdt) as wdt_file:
        return [(entry.row, entry.col) for entry in WdtFile(wdt_file).tiles()]


def _write_map_index(output_dir: Path, key: str, outcomes: list[Outcome]) -> list[str]:
    """Write <map>/tiles.json; return every output name of the map, the index included."""
    with_liquid = sorted((row, col, kinds) for _key, row, col, size, kinds in outcomes if size)
    write_served(output_dir / key / INDEX, _json({"map": key, "tiles": [list(item) for item in with_liquid]}))
    return [f"{key}/{row}_{col}.liquid" for row, col, _kinds in with_liquid] + [f"{key}/{INDEX}"]


def _write_maps_index(output_dir: Path, keys: list[str]) -> None:
    maps = []
    for key in keys:
        tiles = json.loads((output_dir / key / INDEX).read_text(encoding="utf-8"))["tiles"]
        if tiles:
            maps.append({"key": key, "tiles": len(tiles)})
    write_served(output_dir / "maps.json", _json({"kinds": KIND_NAMES, "maps": maps}))


def _fingerprint(game: GameData, name: str) -> str:
    location = game.locate(name)
    assert location is not None, name
    return source_fingerprint(location.container)


def _json(document: object) -> bytes:
    return json.dumps(document, separators=(",", ":")).encode("utf-8")


# --- worker processes --------------------------------------------------------


def _bake_tile(task: TileTask) -> Outcome:
    with worker_game().open(task.wdt) as wdt_file:
        tile = WdtFile(wdt_file).read_tile(task.row, task.col)
    meshes = build_liquid_meshes(tile)
    path = Path(task.output_dir) / task.key / f"{task.row}_{task.col}.liquid"
    if not meshes:
        return task.key, task.row, task.col, 0, []
    data = encode_liquid(task.row, task.col, meshes)
    write_served(path, data)
    return task.key, task.row, task.col, len(data), [KIND_NAMES[mesh.kind] for mesh in meshes]
