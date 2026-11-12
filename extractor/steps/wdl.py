#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Extractor step: each map's WDL -> one coarse GLB per tile, for terrain far away.

    run(game, cache_dir, options, maps=None) -> StepResult

Output under cache/wdl/v<VERSION>/:

    <map>/<row>_<col>.glb     the far mesh (libs/wdl/mesh.py) in glTF axes, tile-local, with the
                              node translated to the tile's origin like the terrain; textured
                              with that tile's minimap (cache/minimap/v<n>/<map>/6/<col>_<row>.png)
    <map>/tiles.json          [row, col, skirt depth, has minimap] per tile

One double-sided primitive holds the surface and the skirts.
Skirt depth per tile = the deepest crack along its edges against the fine
terrain (cache/terrain .height) + 5 yards, at least 10; 50 where there is
no fine terrain. Tiles without a minimap tile are plain grey.

The client draws WDL tiles beyond the preload radius, where fine terrain
is not loaded (docs/ARKITEKTUR.md, Streaming). The minimap and terrain
steps' versions are parameters: the GLBs name the minimap path, and the
skirts depend on the fine heights.

Incremental per map, like the liquid step.
"""

import json
import posixpath
import time
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote

import numpy as np

from extractor.maps import find_maps
from extractor.options import ExtractOptions
from extractor.output import remove_old_versions, write_served
from extractor.pool import run_pool
from extractor.state import STATE_FILE, StepState, source_fingerprint
from extractor.step import StepResult
from extractor.steps import minimap, terrain
from libs.gltf.axes import to_gltf
from libs.gltf.builder import GltfBuilder, Image, Material, Primitive, Texture, Wrap
from libs.mpq.game_data import GameData
from libs.terrain.heightmap import HeightTile
from libs.wdl.mesh import FINE_SIDE, build_far_mesh, crack_depth
from libs.wdl.wdl import WdlFile
from libs.wdt.geometry import CHUNK_VERTICES, CHUNKS_PER_SIDE, QUADS_PER_SIDE, tile_origin

STEP = "wdl"
VERSION = 1
INDEX = "tiles.json"
BATCH = 16
SKIRT_MARGIN = 5.0
SKIRT_MINIMUM = 10.0
SKIRT_WITHOUT_TERRAIN = 50.0
GREY = (0.45, 0.47, 0.42, 1.0)


@dataclass(frozen=True)
class TileTask:
    key: str
    row: int
    col: int
    outer: np.ndarray
    inner: np.ndarray
    cache_dir: str
    output_dir: str


Outcome = tuple[str, int, int, float, bool, int]  # map, row, col, skirt depth, has minimap, bytes


def run(
    game: GameData, cache_dir: Path, options: ExtractOptions, maps: list[str] | None = None
) -> StepResult:
    started = time.perf_counter()
    output_dir = cache_dir / STEP / f"v{VERSION}"
    result = StepResult(step=STEP, version=VERSION, path=f"{STEP}/v{VERSION}")
    params: dict[str, object] = {"minimap_version": minimap.VERSION, "terrain_version": terrain.VERSION}
    state = StepState.load(output_dir / STATE_FILE, STEP, VERSION, params)
    wanted: set[str] = set()
    stale: dict[str, str] = {}  # map key -> WDL fingerprint
    tasks: list[TileTask] = []
    for source in find_maps(game, maps):
        name = source.wdt[: -len(".wdt")] + ".wdl"
        if not game.exists(name):
            result.warnings.append(f"{source.key}: no WDL")
            continue
        fingerprint = _fingerprint(game, name)
        recorded = [entry for entry in state.outputs if entry.startswith(f"{source.key}/")]
        if f"{source.key}/{INDEX}" in recorded and all(
            state.is_current(output_dir, entry, fingerprint) for entry in recorded
        ):
            result.unchanged += len(recorded)
            wanted.update(recorded)
            continue
        stale[source.key] = fingerprint
        wdl = WdlFile(game.read(name))
        for row, col in wdl.tiles():
            outer, inner = wdl.heights(row, col)
            tasks.append(TileTask(source.key, row, col, outer, inner, str(cache_dir), str(output_dir)))
    outcomes = run_pool(_bake_tile, tasks, options.workers, None, STEP, BATCH)
    for key, fingerprint in stale.items():
        names = _write_index(output_dir, key, [outcome for outcome in outcomes if outcome[0] == key])
        for entry in names:
            state.record(entry, fingerprint)
        wanted.update(names)
        result.written += len(names)
    result.output_bytes = sum(outcome[5] for outcome in outcomes)
    state.prune(output_dir, wanted)
    state.save(output_dir / STATE_FILE)
    remove_old_versions(cache_dir / STEP, keep=output_dir.name)
    result.seconds = time.perf_counter() - started
    return result


def _write_index(output_dir: Path, key: str, outcomes: list[Outcome]) -> list[str]:
    entries = sorted(
        [row, col, round(depth, 1), has_minimap] for _key, row, col, depth, has_minimap, _size in outcomes
    )
    document = {"map": key, "tiles": entries}
    write_served(output_dir / key / INDEX, json.dumps(document, separators=(",", ":")).encode("utf-8"))
    return [f"{key}/{entry[0]}_{entry[1]}.glb" for entry in entries] + [f"{key}/{INDEX}"]


def _bake_tile(task: TileTask) -> Outcome:
    """Worker: skirt depth from the fine terrain, the GLB, and whether the minimap tile exists."""
    cache_dir = Path(task.cache_dir)
    heights_file = (
        cache_dir / terrain.STEP / f"v{terrain.VERSION}" / task.key / f"{task.row}_{task.col}.height"
    )
    depth = SKIRT_WITHOUT_TERRAIN
    if heights_file.is_file():
        fine = fine_outer_grid(HeightTile.decode(heights_file.read_bytes()))
        depth = max(SKIRT_MINIMUM, crack_depth(task.outer, fine) + SKIRT_MARGIN)
    relative = f"{task.key}/{task.row}_{task.col}.glb"
    minimap_tile = (
        f"{minimap.STEP}/v{minimap.VERSION}/{task.key}/{minimap.NATIVE_ZOOM}/{task.col}_{task.row}.png"
    )
    has_minimap = (cache_dir / minimap_tile).is_file()
    # Both paths relative to cache/, so the URI climbs out of wdl/v<n>/<map>/ and into minimap/.
    here = f"{STEP}/v{VERSION}/{task.key}"
    texture_uri = quote(posixpath.relpath(minimap_tile, here)) if has_minimap else None
    data = tile_glb(task.row, task.col, task.outer, task.inner, depth, texture_uri)
    write_served(Path(task.output_dir) / relative, data)
    return task.key, task.row, task.col, depth, has_minimap, len(data)


def tile_glb(
    row: int, col: int, outer: np.ndarray, inner: np.ndarray, depth: float, texture_uri: str | None
) -> bytes:
    mesh = build_far_mesh(outer, inner, depth)
    builder = GltfBuilder()
    texture = Texture(Image(uri=texture_uri), Wrap.CLAMP, Wrap.CLAMP) if texture_uri else None
    color = (1.0, 1.0, 1.0, 1.0) if texture else GREY
    # One double-sided primitive for surface and skirts: far terrain is never seen from below,
    # and sharing the vertices halves the file.
    material = builder.add_material(
        Material("far terrain", texture=texture, color=color, double_sided=True, extras={"wdl": True})
    )
    positions = to_gltf(mesh.positions.astype(np.float64)).astype(np.float32)
    normals = to_gltf(mesh.normals.astype(np.float64))
    triangles = np.concatenate([mesh.surface, mesh.skirts])
    primitives = [Primitive(positions, triangles, material, normals, mesh.uv)]
    origin_x, origin_y = tile_origin(row, col)
    translation = to_gltf(np.array([[origin_x, origin_y, 0.0]]))[0]
    node = builder.add_node(
        f"wdl {row}_{col}",
        mesh=builder.add_mesh("far terrain", primitives),
        translation=(float(translation[0]), float(translation[1]), float(translation[2])),
        extras={"row": row, "col": col, "skirt_depth": round(depth, 2)},
    )
    return builder.build([node])


def fine_outer_grid(heights: HeightTile) -> np.ndarray:
    """(129, 129) fine outer-vertex heights of a tile, row south and column east."""
    grid = np.zeros((FINE_SIDE, FINE_SIDE))
    for chunk in range(CHUNKS_PER_SIDE * CHUNKS_PER_SIDE):
        index_y, index_x = divmod(chunk, CHUNKS_PER_SIDE)
        outer = heights.heights[chunk][: (QUADS_PER_SIDE + 1) ** 2].reshape(
            QUADS_PER_SIDE + 1, QUADS_PER_SIDE + 1
        )
        top, left = index_y * QUADS_PER_SIDE, index_x * QUADS_PER_SIDE
        grid[top : top + QUADS_PER_SIDE + 1, left : left + QUADS_PER_SIDE + 1] = outer
    assert heights.heights.shape[1] == CHUNK_VERTICES
    return grid


def _fingerprint(game: GameData, name: str) -> str:
    location = game.locate(name)
    assert location is not None, name
    return source_fingerprint(location.container)
