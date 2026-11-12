#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Extractor step: models -> one GLB each, under cache/models/v<VERSION>/.

    run(game, cache_dir, options, names=None) -> StepResult

Built so far: every WMO (step 2.6b). MDX models follow in 2.6c.

    <path in lower case>.glb     e.g. world/wmo/azeroth/buildings/goldshireinn/goldshireinn.glb
    index.json                   every model written: path -> kind and source name

One GLB per model, not per display: per-display texture swaps happen in the
client from the lookup data. Textures are referenced by URI into
cache/textures/v<n>/ (extractor/models/paths.py), so the textures step's
version is part of this step's parameters: when it changes, every GLB is
rebuilt and points at the new directory.

A model that cannot be read is skipped, listed in the manifest and
remembered by the sha256 of its bytes (as in the textures step). Missing
textures and doodad models are warnings, summed per missing file.
"""

import json
import time
from dataclasses import dataclass
from pathlib import Path

from extractor.models.paths import model_relative, texture_uri
from extractor.models.wmo import Links, build_wmo_glb
from extractor.options import ExtractOptions
from extractor.output import remove_old_versions, write_served
from extractor.pool import run_pool, worker_game
from extractor.state import STATE_FILE, StepState, content_digest, source_fingerprint
from extractor.step import SkippedSource, StepResult
from extractor.steps import textures
from libs.mpq.game_data import GameData
from libs.wdt.chunks import WdtError
from libs.wmo.wmo import read_wmo

STEP = "models"
VERSION = 1
BATCH = 4
INDEX = "index.json"


@dataclass(frozen=True, slots=True)
class ModelTask:
    name: str
    output: str  # absolute path of the GLB
    textures_dir: str  # e.g. "textures/v1": decided once here, so every GLB of a run agrees


Outcome = tuple[str, int, str | None, str, list[str]]  # name, bytes, skip reason, source sha256, warnings


def select_models(names: list[str]) -> list[str]:
    return sorted(name for name in names if name.lower().endswith(".wmo"))


def run(
    game: GameData, cache_dir: Path, options: ExtractOptions, names: list[str] | None = None
) -> StepResult:
    started = time.perf_counter()
    output_dir = cache_dir / STEP / f"v{VERSION}"
    result = StepResult(step=STEP, version=VERSION, path=f"{STEP}/v{VERSION}")
    params: dict[str, object] = {"textures_version": textures.VERSION}
    textures_dir = f"{textures.STEP}/v{textures.VERSION}"
    state = StepState.load(output_dir / STATE_FILE, STEP, VERSION, params)
    models = select_models(game.names() if names is None else names)

    fingerprints = {name: _fingerprint(game, name) for name in models}
    tasks: list[ModelTask] = []
    for name in models:
        relative = model_relative(name)
        if state.is_current(output_dir, relative, fingerprints[name]):
            result.unchanged += 1
            continue
        known = state.known_skip(name, content_digest(game.read(name))) if name in state.skipped else None
        if known is not None:
            result.skipped.append(SkippedSource(name, known))
        else:
            tasks.append(ModelTask(name, str(output_dir / relative), textures_dir))

    missing: dict[str, int] = {}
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
        for warning in warnings:
            missing[warning] = missing.get(warning, 0) + 1

    skipped = {item.name for item in result.skipped}
    built = [name for name in models if name not in skipped]
    state.prune(output_dir, {model_relative(name) for name in built})
    state.forget_skips(set(models))
    write_served(output_dir / INDEX, _index(built))
    result.warnings.extend(f"{warning} (in {count} models)" for warning, count in sorted(missing.items()))
    state.save(output_dir / STATE_FILE)
    remove_old_versions(cache_dir / STEP, keep=output_dir.name)
    result.seconds = time.perf_counter() - started
    return result


def _index(names: list[str]) -> bytes:
    models = {
        model_relative(name): {"kind": name.rsplit(".", 1)[-1].lower(), "source": name} for name in names
    }
    return json.dumps({"models": models}, separators=(",", ":")).encode("utf-8")


def _fingerprint(game: GameData, name: str) -> str:
    location = game.locate(name)
    assert location is not None, name
    return source_fingerprint(location.container)


# --- worker processes --------------------------------------------------------


def _bake_model(task: ModelTask) -> Outcome:
    game = worker_game()
    data = game.read(task.name)
    try:
        wmo = read_wmo(data)
    except WdtError as error:
        return task.name, 0, str(error), content_digest(data), []
    relative = model_relative(task.name)
    links = Links(
        texture_uri=lambda texture: texture_uri(relative, texture, f"{STEP}/v{VERSION}", task.textures_dir),
        texture_exists=game.exists,
        model_exists=game.exists,
    )
    glb, warnings = build_wmo_glb(wmo, links)
    write_served(Path(task.output), glb)
    general = [warning.split(": ", 1)[-1] for warning in warnings]  # drop "material 3:" so counts add up
    return task.name, len(glb), None, "", general
