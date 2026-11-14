#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Extractor step: models -> one GLB each, under cache/models/v<VERSION>/.

    run(game, cache_dir, options, names=None) -> StepResult

Every WMO (step 2.6b) and every MDX (2.6c). MODN and MDNM sometimes name
an MDX as .mdl; the GLB path is the same (extractor/models/paths.py).

    <path in lower case>.glb     e.g. world/wmo/azeroth/buildings/goldshireinn/goldshireinn.glb
    <path>.lightmaps/<group>_<n>.png   a WMO's light maps (extractor/models/wmo.py), next to its GLB
    index.json                   every model written: path -> kind, source name and warnings

One GLB per model, not per display: per-display texture swaps happen in the
client from the lookup data. Textures are referenced by URI into
cache/textures/v<n>/ (extractor/models/paths.py), so the textures step's
version is part of this step's parameters: when it changes, every GLB is
rebuilt and points at the new directory.

A model that cannot be read is skipped, listed in the manifest and
remembered by the sha256 of its bytes (as in the textures step). Missing
textures and doodad models are warnings, kept per model in index.json so
that every run reports all of them, not only those of rebuilt models.
"""

import io
import json
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image

from extractor.models.mdx import build_mdx_glb
from extractor.models.paths import Links, model_relative, texture_uri
from extractor.models.wmo import build_wmo_glb
from extractor.options import ExtractOptions
from extractor.output import remove_old_versions, write_served
from extractor.pool import run_pool, worker_game
from extractor.state import STATE_FILE, StepState, content_digest, source_fingerprint
from extractor.step import SkippedSource, StepResult
from extractor.steps import textures
from libs.mdx.model import MdxError, read_mdx
from libs.mpq.game_data import GameData
from libs.wdt.chunks import WdtError
from libs.wmo.wmo import read_wmo

STEP = "models"
VERSION = 19  # 2: GEOA in the 0.5.3 order; 3: WMO liquid (MLIQ); 4: WMO light as the client, light maps;
# 5: WMO batch indices from their range's vertex start; 6: WMO doodads say how they are lit (MODR),
# MDX geosets on billboarded bones say so; 7: billboard pivots per vertex (_PIVOT);
# 8: WMO liquid texture sets and coordinates; 9: MDX particle emitters (PRE2) in the scene extras;
# 10: WMO portals (MOPV, MOPT, MOPR) and each group's portal range;
# 11: MDX sequences, global sequences and texture animations (TXAN);
# 12: each WMO doodad's referencing groups (MODR), for portal culling;
# 13: MDX nodes with their tracks, matrix groups and each vertex's group (_GROUP), for posing;
# 14: geoset alpha and colour tracks (GEOA), static colour, bones' geosets;
# 15: WMO magma and slime texture coordinates mended where the data jumps (libs/wmo/liquid.py);
# 16: MDX sequence flags (NonLooping), for the client's game object sequences;
# 17: MDX sequence move speeds, for walking NPCs (Walk and Run scaled to the speed);
# 18: MDX sequence frequencies and replay ranges, for the client's Stand variations;
# 19: MDX animation tracks as float32 keys in the binary chunk (one accessor), not JSON
BATCH = 4
INDEX = "index.json"


@dataclass(frozen=True, slots=True)
class ModelTask:
    name: str
    output: str  # absolute path of the GLB
    textures_dir: str  # e.g. "textures/v1": decided once here, so every GLB of a run agrees
    png_level: int


Outcome = tuple[str, int, str | None, str, list[str]]  # name, bytes, skip reason, source sha256, warnings


def select_models(names: list[str]) -> list[str]:
    return sorted(name for name in names if name.lower().endswith((".wmo", ".mdx")))


def run(
    game: GameData, cache_dir: Path, options: ExtractOptions, names: list[str] | None = None
) -> StepResult:
    started = time.perf_counter()
    output_dir = cache_dir / STEP / f"v{VERSION}"
    result = StepResult(step=STEP, version=VERSION, path=f"{STEP}/v{VERSION}")
    params: dict[str, object] = {
        "textures_version": textures.VERSION,
        "png_level": options.png_compress_level,
    }
    textures_dir = f"{textures.STEP}/v{textures.VERSION}"
    state = StepState.load(output_dir / STATE_FILE, STEP, VERSION, params)
    models = select_models(game.names() if names is None else names)

    fingerprints = {name: _fingerprint(game, name) for name in models}
    previous = _previous_warnings(output_dir)
    model_warnings: dict[str, list[str]] = {}
    tasks: list[ModelTask] = []
    for name in models:
        relative = model_relative(name)
        if state.is_current(output_dir, relative, fingerprints[name]):
            result.unchanged += 1
            model_warnings[name] = previous.get(relative, [])
            continue
        known = state.known_skip(name, content_digest(game.read(name))) if name in state.skipped else None
        if known is not None:
            result.skipped.append(SkippedSource(name, known))
        else:
            tasks.append(
                ModelTask(name, str(output_dir / relative), textures_dir, options.png_compress_level)
            )

    for name, size, reason, digest, warnings in run_pool(
        _bake_model, tasks, options.workers, game.data_dir, "models", BATCH
    ):
        if reason is not None:
            result.skipped.append(SkippedSource(name, reason))
            state.record_skip(name, digest, reason)
            continue
        state.record(model_relative(name), fingerprints[name])
        result.written += 1
        result.output_bytes += size
        model_warnings[name] = warnings

    skipped = {item.name for item in result.skipped}
    built = [name for name in models if name not in skipped]
    state.prune(output_dir, {model_relative(name) for name in built})
    state.forget_skips(set(models))
    write_served(output_dir / INDEX, _index(built, model_warnings))
    result.warnings.extend(summarise_warnings(model_warnings))
    state.save(output_dir / STATE_FILE)
    remove_old_versions(cache_dir / STEP, keep=output_dir.name)
    result.seconds = time.perf_counter() - started
    return result


def _index(names: list[str], warnings: dict[str, list[str]]) -> bytes:
    models = {
        model_relative(name): {
            "kind": name.rsplit(".", 1)[-1].lower(),
            "source": name,
            "warnings": sorted(set(warnings.get(name, []))),
        }
        for name in names
    }
    return json.dumps({"models": models}, separators=(",", ":")).encode("utf-8")


def summarise_warnings(warnings: dict[str, list[str]]) -> list[str]:
    """One line per distinct warning, with how many models have it."""
    counts: dict[str, int] = {}
    for items in warnings.values():
        for warning in set(items):
            counts[warning] = counts.get(warning, 0) + 1
    return [f"{warning} (in {count} models)" for warning, count in sorted(counts.items())]


def _previous_warnings(output_dir: Path) -> dict[str, list[str]]:
    """Warnings per model path from the last run's index.json (empty if there is none)."""
    path = output_dir / INDEX
    if not path.is_file():
        return {}
    models = json.loads(path.read_text(encoding="utf-8")).get("models", {})
    return {str(key): [str(item) for item in value.get("warnings", [])] for key, value in models.items()}


def _fingerprint(game: GameData, name: str) -> str:
    location = game.locate(name)
    assert location is not None, name
    return source_fingerprint(location.container)


# --- worker processes --------------------------------------------------------


def _bake_model(task: ModelTask) -> Outcome:
    game = worker_game()
    data = game.read(task.name)
    relative = model_relative(task.name)
    links = Links(
        texture_uri=lambda texture: texture_uri(relative, texture, f"{STEP}/v{VERSION}", task.textures_dir),
        texture_exists=game.exists,
        model_exists=game.exists,
    )
    output = Path(task.output)
    lightmaps: dict[str, np.ndarray] = {}
    try:
        if task.name.lower().endswith(".wmo"):
            glb, warnings, lightmaps = build_wmo_glb(read_wmo(data), links, output.stem + ".lightmaps")
        else:
            glb, warnings = build_mdx_glb(read_mdx(data), links)
    except (WdtError, MdxError) as error:
        return task.name, 0, str(error), content_digest(data), []
    size = len(glb)
    for name, pixels in lightmaps.items():
        buffer = io.BytesIO()
        Image.fromarray(pixels).save(buffer, "PNG", compress_level=task.png_level)
        write_served(output.parent / name, buffer.getvalue())
        size += buffer.tell()
    write_served(output, glb)
    general = [warning.split(": ", 1)[-1] for warning in warnings]  # drop "material 3:" so counts add up
    return task.name, size, None, "", general
