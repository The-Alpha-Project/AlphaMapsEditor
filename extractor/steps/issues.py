#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Extractor step: data problems found in the game files themselves -> one JSON list.

    run(game, cache_dir, options, maps=None) -> StepResult

Output under cache/issues/v<VERSION>/:

    issues.json   {"wmo_never_placed": [...], "terrain_hole_without_building": [...],
                   "wmo_group_without_light": [...]}

The renderer's own log (web/issues/data_issues.js) reads this file and adds each case under the same kind,
so the data issues report (step 4) has both in one place.

    wmo_never_placed   a WMO the client ships that no map places: no tile's MODF and no WDT's global MODF
                       names it (Blackrock.wmo, the mountain with the Molten Span, is one). Each case:
                       {model (GLB under cache/models), source (the client's name), groups}
    terrain_hole_without_building
                       a terrain chunk with holes (MCNK holes: 4 x 4 blocks of 2 x 2 quads) where at least one
                       hole block has no placed WMO over it, so the world shows through (the Blackrock
                       Mountain doorway). A block counts as covered when its centre lies within a placed
                       WMO's stored world box, widened by COVER_MARGIN yards sideways and COVER_RISE yards
                       up and down, on the chunk's height range. Each case: {map, tile [row, col],
                       chunk [index x, index y], blocks (uncovered), of (hole blocks), at [x, y, z]
                       (the first uncovered block's centre at the chunk's lowest height)}

    wmo_group_without_light
                       an interior WMO group (no 0x08 or 0x40 flag: the client lights it with its light
                       maps or vertex colours) with no light at all: every light map black once decoded as
                       the renderer decodes it (libs/wmo/lightmaps.py; Blackrock2's blocks hold the colours 1
                       and 0 with every texel on the black one) and every vertex colour's RGB 0. The client
                       draws it black (Blackrock's blackrock2.wmo, a Blackrock Spire never lit). The renderer
                       reads this list for render.light_unlit_wmo_groups too. Each case: {model, source, group
                       (index), name (MOGN, or null), placed (some map places the WMO)}

Every WDT in the client is read, not only Map.dbc's maps: a WMO placed on any map is not "never placed".
`maps` (tests) limits which maps are searched for holes. The whole list is rebuilt when any WDT or WMO
source changes (about 25 s).
"""

import json
import time
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np

from extractor.models.paths import model_relative
from extractor.options import ExtractOptions
from extractor.output import remove_old_versions, write_served
from extractor.state import STATE_FILE, StepState, source_fingerprint
from extractor.step import StepResult
from libs.mpq.game_data import GameData
from libs.wdt.chunks import WdtError, walk_chunks
from libs.wdt.geometry import CHUNK_SIZE, TILE_SIZE, UNIT, X_MAX, is_hole
from libs.wdt.placement import TILE_OFFSET, world_bounds
from libs.wdt.tile import Tile
from libs.wdt.wdt import WdtFile
from libs.wmo.lightmaps import read_lightmaps
from libs.wmo.root import parse_root
from libs.wmo.wmo import read_wmo

STEP = "issues"
VERSION = 2
GROUP_EXTERIOR = 0x48  # the client: !(flags & 0x48) is an interior group (extractor/models/wmo.py)
OUTPUT = "issues.json"
COVER_MARGIN = 2.0  # yards a hole block's centre may lie outside a WMO's box sideways and still be covered
COVER_RISE = 20.0  # yards above and below the box the chunk's heights may lie
BLOCKS_PER_SIDE = 4  # hole bits per chunk side; each covers 2 x 2 quads


@dataclass(frozen=True, slots=True)
class NeverPlaced:
    model: str
    source: str
    groups: int


@dataclass(frozen=True, slots=True)
class UnlitGroup:
    model: str
    source: str
    group: int
    name: str | None
    placed: bool


@dataclass(frozen=True, slots=True)
class BareHole:
    map: str
    tile: tuple[int, int]
    chunk: tuple[int, int]
    blocks: int
    of: int
    at: tuple[float, float, float]


def run(
    game: GameData, cache_dir: Path, options: ExtractOptions, maps: list[str] | None = None
) -> StepResult:
    """maps: limit the hole search to these WDT directories (tests); None = every WDT."""
    started = time.perf_counter()
    output_dir = cache_dir / STEP / f"v{VERSION}"
    result = StepResult(step=STEP, version=VERSION, path=f"{STEP}/v{VERSION}")
    only = None if maps is None else {key.lower() for key in maps}
    state = StepState.load(output_dir / STATE_FILE, STEP, VERSION, {"maps": sorted(only or [])})
    names = game.names()
    wdts = sorted(name for name in names if name.lower().endswith(".wdt"))
    wmos = sorted(name for name in names if name.lower().endswith(".wmo"))
    fingerprint = _fingerprint(game, wdts + wmos)
    if state.is_current(output_dir, OUTPUT, fingerprint):
        result.unchanged = 1
    else:
        placed: set[str] = set()
        holes: list[BareHole] = []
        for wdt_name in wdts:
            key = wdt_name.replace("/", "\\").split("\\")[-2].lower()
            with game.open(wdt_name) as source:
                wdt = WdtFile(source)
                if wdt.global_wmo is not None:
                    placed.add(wdt.global_wmo.model.lower())
                tiles = [wdt.read_tile(entry.row, entry.col) for entry in wdt.tiles()]
            for tile in tiles:
                placed.update(placement.model.lower() for placement in tile.wmos)
            if only is None or key in only:
                holes.extend(bare_holes(key, tiles))
        never = [_never_placed(game, name, result) for name in wmos if name.lower() not in placed]
        unlit = [case for name in wmos for case in _unlit_groups(game, name, name.lower() in placed, result)]
        document = {
            "wmo_never_placed": [asdict(case) for case in never],
            "terrain_hole_without_building": [asdict(case) for case in holes],
            "wmo_group_without_light": [asdict(case) for case in unlit],
        }
        data = json.dumps(document, indent=1).encode("utf-8")
        write_served(output_dir / OUTPUT, data)
        state.record(OUTPUT, fingerprint)
        result.written = 1
        result.output_bytes = len(data)
    state.save(output_dir / STATE_FILE)
    remove_old_versions(cache_dir / STEP, keep=output_dir.name)
    result.seconds = time.perf_counter() - started
    return result


def bare_holes(key: str, tiles: list[Tile]) -> list[BareHole]:
    """The chunks of one map with hole blocks no placed WMO covers."""
    boxes = {
        placement.unique_id: world_bounds(placement, TILE_OFFSET) for tile in tiles for placement in tile.wmos
    }
    low = np.array([box[0] for box in boxes.values()]).reshape(-1, 3)
    high = np.array([box[1] for box in boxes.values()]).reshape(-1, 3)
    found: list[BareHole] = []
    for tile in tiles:
        north, west = X_MAX - tile.row * TILE_SIZE, X_MAX - tile.col * TILE_SIZE
        for chunk in tile.chunks:
            if not chunk.holes:
                continue
            bottom, top = float(chunk.heights.min()), float(chunk.heights.max())
            near = (low[:, 2] - COVER_RISE <= top) & (bottom <= high[:, 2] + COVER_RISE)
            blocks = 0
            bare: list[tuple[float, float]] = []
            for i in range(0, 2 * BLOCKS_PER_SIDE, 2):
                for j in range(0, 2 * BLOCKS_PER_SIDE, 2):
                    if not is_hole(chunk.holes, i, j):
                        continue
                    blocks += 1
                    x = north - chunk.index_y * CHUNK_SIZE - (i + 1) * UNIT
                    y = west - chunk.index_x * CHUNK_SIZE - (j + 1) * UNIT
                    inside = (
                        near
                        & (low[:, 0] - COVER_MARGIN <= x)
                        & (x <= high[:, 0] + COVER_MARGIN)
                        & (low[:, 1] - COVER_MARGIN <= y)
                        & (y <= high[:, 1] + COVER_MARGIN)
                    )
                    if not inside.any():
                        bare.append((x, y))
            if bare:
                x, y = bare[0]
                found.append(
                    BareHole(
                        key,
                        (tile.row, tile.col),
                        (chunk.index_x, chunk.index_y),
                        len(bare),
                        blocks,
                        (round(x, 1), round(y, 1), round(bottom, 1)),
                    )
                )
    return found


def _never_placed(game: GameData, name: str, result: StepResult) -> NeverPlaced:
    groups = 0
    try:
        data = game.read(name)
        root = next(chunk for chunk in walk_chunks(data, 0, len(data)) if chunk.tag == "MOMO")
        groups = parse_root(data, root).group_count
    except (WdtError, StopIteration) as error:  # WmoError is a WdtError
        result.warnings.append(f"{name}: {error or 'no MOMO'}; listed with 0 groups")
    return NeverPlaced(model_relative(name), name, groups)


def _unlit_groups(game: GameData, name: str, placed: bool, result: StepResult) -> list[UnlitGroup]:
    """The interior groups of one WMO with every light map black and every vertex colour's RGB 0."""
    try:
        wmo = read_wmo(game.read(name))
    except WdtError as error:  # WmoError is a WdtError
        result.warnings.append(f"{name}: {error}; its groups' light not checked")
        return []
    found: list[UnlitGroup] = []
    for index, group in enumerate(wmo.groups):
        if group.flags & GROUP_EXTERIOR:
            continue
        try:
            lightmaps = read_lightmaps(group)
        except WdtError as error:
            result.warnings.append(f"{name} group {index}: {error}; its light not checked")
            continue
        if not group_without_light(None if lightmaps is None else lightmaps.images, group.colors):
            continue
        info = wmo.root.groups[index] if index < len(wmo.root.groups) else None
        found.append(UnlitGroup(model_relative(name), name, index, info.name if info else None, placed))
    return found


def group_without_light(images: tuple[np.ndarray, ...] | None, colors: np.ndarray) -> bool:
    """Every decoded light map black (RGB) and every vertex colour's RGB 0."""
    if colors.size and colors[:, :3].any():
        return False
    return not any(image.any() for image in images or ())


def _fingerprint(game: GameData, names: list[str]) -> str:
    containers = set()
    for name in names:
        location = game.locate(name)
        assert location is not None, name
        containers.add(source_fingerprint(location.container))
    return "|".join(sorted(containers))
