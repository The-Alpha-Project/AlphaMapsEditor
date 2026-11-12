#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Extractor step: WMO minimap tiles -> one image per WMO group, with its placement.

    run(game, cache_dir, options) -> StepResult

Output under cache/wmo_minimaps/v<VERSION>/:

    index.json                          every WMO with a minimap, keyed by its model path
                                        (the GLB path under cache/models/), and per group:
                                        image, size, bounding box (WMO-local, game axes)
    <wmo path in lower case>/<group>.png    the group's tiles assembled, RGBA

181 WMOs have minimap tiles in 0.5.3: RazorfenDowns (the only instance)
and buildings in the world, shown when the camera is inside them. A group
image maps pixel (col, row) to WMO-local

    x = min_x + col / 2,    y = min_y + (height - row) / 2

(2 px per yard, y up, content at the bottom; libs/minimap/translate.py).
The client places it with the WMO's placement, like the GLB. Tiles named
after a group the WMO does not have, and tiles of a WMO that does not
exist, are warnings.

Incremental per WMO: redone when texture.MPQ, md5translate.txt or the
WMO's archive changes, or VERSION or the PNG level.
"""

import io
import json
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image

from extractor.models.paths import model_relative
from extractor.options import ExtractOptions
from extractor.output import remove_old_versions, write_atomic, write_served
from extractor.pool import run_pool, worker_game
from extractor.state import STATE_FILE, StepState, source_fingerprint
from extractor.step import StepResult
from libs.blp.decoder import decode
from libs.minimap.translate import WmoMinimapTile, parse_translate, wmo_tiles
from libs.mpq.game_data import GameData
from libs.wmo.wmo import read_wmo

STEP = "wmo_minimaps"
VERSION = 1
TRANSLATE = "textures\\Minimap\\md5translate.txt"
TILE = 256
PIXELS_PER_YARD = 2.0
BATCH = 4
INDEX = "index.json"


@dataclass(frozen=True, slots=True)
class WmoTask:
    wmo: str
    tiles: tuple[WmoMinimapTile, ...]
    output_dir: str
    png_level: int


Outcome = tuple[str, dict[str, object], list[str], int]  # WMO, index entry, warnings, bytes


def run(
    game: GameData, cache_dir: Path, options: ExtractOptions, only: list[str] | None = None
) -> StepResult:
    """only: limit to these WMO paths (tests)."""
    started = time.perf_counter()
    output_dir = cache_dir / STEP / f"v{VERSION}"
    result = StepResult(step=STEP, version=VERSION, path=f"{STEP}/v{VERSION}")
    state = StepState.load(
        output_dir / STATE_FILE, STEP, VERSION, {"png_compress_level": options.png_compress_level}
    )
    by_wmo = wmo_tiles(parse_translate(game.read(TRANSLATE).decode("latin-1")))
    if only is not None:
        by_wmo = {path: tiles for path, tiles in by_wmo.items() if path in only}
    previous = _previous_index(output_dir)
    index: dict[str, dict[str, object]] = {}
    tasks: list[WmoTask] = []
    for wmo, tiles in by_wmo.items():
        if not game.exists(wmo):
            result.warnings.append(f"{len(tiles)} minimap tiles name {wmo}, which does not exist")
            continue
        key = model_relative(wmo)
        fingerprint = _fingerprint(game, wmo, tiles)
        if _is_current(state, output_dir, previous.get(key), fingerprint):
            index[key] = previous[key]
            result.unchanged += 1
        else:
            tasks.append(WmoTask(wmo, tuple(tiles), str(output_dir), options.png_compress_level))
    for wmo, entry, _warnings, size in run_pool(
        _bake_wmo, tasks, options.workers, game.data_dir, STEP, BATCH
    ):
        key = model_relative(wmo)
        index[key] = entry
        for image in _images(entry):
            state.record(image, _fingerprint(game, wmo, by_wmo[wmo]))
        result.written += 1
        result.output_bytes += size
    result.warnings.extend(_kept_warnings(index))
    state.prune(output_dir, {image for entry in index.values() for image in _images(entry)})
    write_served(output_dir / INDEX, json.dumps(_document(index), separators=(",", ":")).encode("utf-8"))
    state.save(output_dir / STATE_FILE)
    remove_old_versions(cache_dir / STEP, keep=output_dir.name)
    result.seconds = time.perf_counter() - started
    return result


def _document(index: dict[str, dict[str, object]]) -> dict[str, object]:
    return {
        "pixels_per_yard": PIXELS_PER_YARD,
        "mapping": "x = min_x + col / 2, y = min_y + (height - row) / 2 (WMO-local, game axes)",
        "wmos": dict(sorted(index.items())),
    }


def _previous_index(output_dir: Path) -> dict[str, dict[str, object]]:
    path = output_dir / INDEX
    if not path.is_file():
        return {}
    wmos = json.loads(path.read_text(encoding="utf-8")).get("wmos", {})
    return {str(key): value for key, value in wmos.items()}


def _images(entry: dict[str, object]) -> list[str]:
    groups = entry.get("groups", {})
    assert isinstance(groups, dict)
    return [str(group["image"]) for group in groups.values()]


def _is_current(
    state: StepState, output_dir: Path, entry: dict[str, object] | None, fingerprint: str
) -> bool:
    """A WMO is current when last run's index has it and each of its images is current."""
    if entry is None:
        return False
    images = _images(entry)
    return bool(images) and all(state.is_current(output_dir, image, fingerprint) for image in images)


def _kept_warnings(index: dict[str, dict[str, object]]) -> list[str]:
    """Warnings stored with every WMO, so each run reports all of them."""
    warnings: list[str] = []
    for entry in index.values():
        stored = entry.get("warnings", [])
        assert isinstance(stored, list)
        warnings.extend(f"{entry['source']}: {warning}" for warning in stored)
    return sorted(set(warnings))


def _fingerprint(game: GameData, wmo: str, tiles: list[WmoMinimapTile]) -> str:
    containers = {_container(game, wmo), _container(game, TRANSLATE)}
    containers.update(_container(game, tile.blp) for tile in tiles[:1])
    return "|".join(source_fingerprint(container) for container in sorted(containers))


def _container(game: GameData, name: str) -> Path:
    location = game.locate(name)
    assert location is not None, name
    return location.container


# --- worker processes --------------------------------------------------------


def _bake_wmo(task: WmoTask) -> Outcome:
    game = worker_game()
    root = read_wmo(game.read(task.wmo)).root
    key = model_relative(task.wmo)
    groups: dict[str, object] = {}
    warnings: list[str] = []
    written = 0
    for group in sorted({tile.group for tile in task.tiles}):
        if group >= len(root.groups):
            warnings.append(f"tiles for group {group}, but the WMO has {len(root.groups)} groups")
            continue
        image = assemble([tile for tile in task.tiles if tile.group == group], game.read)
        buffer = io.BytesIO()
        Image.fromarray(image).save(buffer, "PNG", compress_level=task.png_level)
        relative = f"{key[: -len('.glb')]}/{group}.png"
        write_atomic(Path(task.output_dir) / relative, buffer.getvalue())
        written += len(buffer.getvalue())
        bounds = root.groups[group].bounds
        groups[str(group)] = {
            "image": relative,
            "width": int(image.shape[1]),
            "height": int(image.shape[0]),
            "bounds_min": [round(bounds[0], 4), round(bounds[1], 4), round(bounds[2], 4)],
            "bounds_max": [round(bounds[3], 4), round(bounds[4], 4), round(bounds[5], 4)],
        }
    entry: dict[str, object] = {"source": task.wmo, "groups": groups, "warnings": warnings}
    return task.wmo, entry, warnings, written


def assemble(tiles: list[WmoMinimapTile], read: Callable[[str], bytes]) -> np.ndarray:
    """A group's tiles as one RGBA image with y up.

    Tile (x, y) covers 128 x 128 yards from the group's corner plus (128 x, 128 y);
    its image (cut to a power of two at the edges) is anchored at that cell's
    bottom-left. So the whole image maps pixel (col, row) to
    x = min_x + col / 2, y = min_y + (height - row) / 2.
    """
    parts = {(tile.x, tile.y): decode(read(tile.blp)).rgba for tile in tiles}
    width = max(x * TILE + part.shape[1] for (x, _y), part in parts.items())
    height = max(y * TILE + part.shape[0] for (_x, y), part in parts.items())
    image = np.zeros((height, width, 4), dtype=np.uint8)
    for (x, y), part in parts.items():
        top = height - y * TILE - part.shape[0]
        image[top : top + part.shape[0], x * TILE : x * TILE + part.shape[1]] = part
    return image
