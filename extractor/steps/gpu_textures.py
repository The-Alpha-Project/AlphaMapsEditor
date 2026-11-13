#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Extractor step: every BLP2 texture -> a GPU-ready KTX2 file.

    run(game, cache_dir, options, names=None) -> StepResult

    cache/gpu_textures/v<VERSION>/<path in lower case, with />.ktx2
    beside the PNG of the textures step: textures/v1/a/b.png <-> gpu_textures/v1/a/b.ktx2

DXT textures keep the BLP's own blocks and mip levels (BC1, BC1A, BC2;
libs/blp/levels.py), so the browser uploads them as they are with
WEBGL_compressed_texture_s3tc: no image decode, no mip generation, a
quarter to an eighth of the bytes of RGBA. Palette textures become RGBA8
from the BLP's own levels. The PNGs stay (minimap, debugging and browsers
without S3TC). Same selection, skips and incremental rules as the textures
step; files are written with .gz and .br beside them.
"""

import logging
import time
from pathlib import Path

from extractor.options import ExtractOptions
from extractor.output import remove_old_versions, write_served
from extractor.pool import run_pool, worker_game
from extractor.state import STATE_FILE, StepState, content_digest
from extractor.step import SkippedSource, StepResult
from extractor.steps.textures import fingerprint_sources, select_textures
from libs.blp.header import BlpError
from libs.blp.levels import gpu_levels
from libs.ktx2.ktx2 import Ktx2Error, write_ktx2
from libs.mpq.game_data import GameData

STEP = "gpu_textures"
VERSION = 1
BATCH = 16

log = logging.getLogger("extractor.gpu_textures")

Task = tuple[str, str]  # texture name, absolute output path
Outcome = tuple[str, int, str | None, str, str]  # name, bytes written, skip reason, source sha256, format


def output_relative(name: str) -> str:
    assert name.lower().endswith(".blp"), name
    return name.replace("\\", "/").lower()[: -len(".blp")] + ".ktx2"


def run(
    game: GameData, cache_dir: Path, options: ExtractOptions, names: list[str] | None = None
) -> StepResult:
    started = time.perf_counter()
    output_dir = cache_dir / STEP / f"v{VERSION}"
    result = StepResult(step=STEP, version=VERSION, path=f"{STEP}/v{VERSION}")
    state = StepState.load(output_dir / STATE_FILE, STEP, VERSION, {})
    textures = select_textures(game.names() if names is None else names)
    fingerprints = fingerprint_sources(game, textures)
    tasks: list[Task] = []
    for name in textures:
        relative = output_relative(name)
        if state.is_current(output_dir, relative, fingerprints[name]):
            result.unchanged += 1
            continue
        known = state.known_skip(name, content_digest(game.read(name))) if name in state.skipped else None
        if known is not None:
            result.skipped.append(SkippedSource(name, known))
        else:
            tasks.append((name, str(output_dir / relative)))
    log.info("%d textures: %d unchanged, %d to write", len(textures), result.unchanged, len(tasks))
    formats: dict[str, int] = {}
    for name, size, reason, digest, fmt in run_pool(
        _write_one, tasks, options.workers, game.data_dir, "gpu textures", BATCH
    ):
        if reason is not None:
            log.warning("skipped %s: %s", name, reason)
            result.skipped.append(SkippedSource(name, reason))
            state.record_skip(name, digest, reason)
            continue
        formats[fmt] = formats.get(fmt, 0) + 1
        state.record(output_relative(name), fingerprints[name])
        result.written += 1
        result.output_bytes += size
    if formats:
        log.info("written by format: %s", formats)
    state.prune(output_dir, {output_relative(name) for name in textures})
    state.forget_skips(set(textures))
    state.save(output_dir / STATE_FILE)
    remove_old_versions(cache_dir / STEP, keep=output_dir.name)
    result.seconds = time.perf_counter() - started
    return result


# --- worker processes --------------------------------------------------------


def _write_one(task: Task) -> Outcome:
    name, output_path = task
    data = worker_game().read(name)
    try:
        fmt, width, height, levels = gpu_levels(data)
        encoded = write_ktx2(fmt, width, height, levels)
    except (BlpError, Ktx2Error) as error:
        return name, 0, str(error), content_digest(data), ""
    write_served(Path(output_path), encoded)
    return name, len(encoded), None, "", fmt.name
