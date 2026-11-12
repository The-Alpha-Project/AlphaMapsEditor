#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Extractor step: every BLP2 texture -> PNG.

    run(game, cache_dir, options, names=None) -> StepResult

    cache/textures/v<VERSION>/<path in lower case, with />.png
    e.g. Creature\\Kobold\\KoboldSkinNormal.blp -> textures/v1/creature/kobold/koboldskinnormal.png

Minimap tiles (textures\\Minimap\\<md5>.blp and World\\Minimaps\\...) are left
to the minimap step. A texture that cannot be decoded (BlpError) is logged,
skipped and listed in the manifest; any other error stops the step. A
skipped texture is remembered with the sha256 of its bytes and is not
retried while they stay the same.

Incremental: a texture is redone only if its source archive, the step
VERSION or the PNG level changed (extractor/state.py). Raise VERSION when
the output for the same input changes; the old v<N> directory is deleted
after a successful run, and the new path makes browsers fetch afresh.

PNG files are not pre-compressed (extractor/output.py).
"""

import io
import logging
import time
from pathlib import Path

from PIL import Image

from extractor.options import ExtractOptions
from extractor.output import remove_old_versions, write_atomic
from extractor.pool import run_pool, worker_game
from extractor.state import STATE_FILE, StepState, content_digest, source_fingerprint
from extractor.step import SkippedSource, StepResult
from libs.blp.decoder import decode
from libs.blp.header import BlpError
from libs.mpq.game_data import GameData

STEP = "textures"
VERSION = 1
MINIMAP_PREFIXES = ("textures\\minimap\\", "world\\minimaps\\")
BATCH = 16  # textures per worker hand-out: many small tasks

log = logging.getLogger("extractor.textures")

Task = tuple[str, str, int]  # texture name, absolute output path, PNG level
Outcome = tuple[str, int, str | None, str]  # texture name, bytes written, skip reason, source sha256


def select_textures(names: list[str]) -> list[str]:
    """Every .blp except minimap tiles, sorted."""
    return sorted(
        name
        for name in names
        if name.lower().endswith(".blp") and not name.lower().startswith(MINIMAP_PREFIXES)
    )


def output_relative(name: str) -> str:
    assert name.lower().endswith(".blp"), name
    return name.replace("\\", "/").lower()[: -len(".blp")] + ".png"


def run(
    game: GameData, cache_dir: Path, options: ExtractOptions, names: list[str] | None = None
) -> StepResult:
    started = time.perf_counter()
    output_dir = cache_dir / STEP / f"v{VERSION}"
    result = StepResult(step=STEP, version=VERSION, path=f"{STEP}/v{VERSION}")
    params: dict[str, object] = {"png_compress_level": options.png_compress_level}
    state = StepState.load(output_dir / STATE_FILE, STEP, VERSION, params)
    textures = select_textures(game.names() if names is None else names)
    fingerprints = fingerprint_sources(game, textures)

    tasks: list[Task] = []
    for name in textures:
        relative = output_relative(name)
        if state.is_current(output_dir, relative, fingerprints[name]):
            result.unchanged += 1
            continue
        known = None
        if name in state.skipped:  # hash only the few known skips, not every texture
            known = state.known_skip(name, content_digest(game.read(name)))
        if known is not None:
            result.skipped.append(SkippedSource(name, known))
        else:
            tasks.append((name, str(output_dir / relative), options.png_compress_level))
    log.info(
        "%d textures: %d unchanged, %d known skips, %d to bake",
        len(textures),
        result.unchanged,
        len(result.skipped),
        len(tasks),
    )

    for name, size, reason, digest in run_pool(
        _bake_one, tasks, options.workers, game.data_dir, "textures", BATCH
    ):
        if reason is not None:
            log.warning("skipped %s: %s", name, reason)
            result.skipped.append(SkippedSource(name, reason))
            state.record_skip(name, digest, reason)
            continue
        state.record(output_relative(name), fingerprints[name])
        result.written += 1
        result.output_bytes += size

    state.prune(output_dir, {output_relative(name) for name in textures})
    state.forget_skips(set(textures))
    state.save(output_dir / STATE_FILE)
    remove_old_versions(cache_dir / STEP, keep=output_dir.name)
    result.seconds = time.perf_counter() - started
    return result


def fingerprint_sources(game: GameData, textures: list[str]) -> dict[str, str]:
    by_container: dict[Path, str] = {}
    fingerprints: dict[str, str] = {}
    for name in textures:
        location = game.locate(name)
        assert location is not None, name
        if location.container not in by_container:
            by_container[location.container] = source_fingerprint(location.container)
        fingerprints[name] = by_container[location.container]
    return fingerprints


# --- worker processes --------------------------------------------------------


def _bake_one(task: Task) -> Outcome:
    name, output_path, png_level = task
    data = worker_game().read(name)
    try:
        image = decode(data)
    except BlpError as error:
        return name, 0, str(error), content_digest(data)
    buffer = io.BytesIO()
    Image.fromarray(image.rgba).save(buffer, "PNG", compress_level=png_level)
    encoded = buffer.getvalue()
    write_atomic(Path(output_path), encoded)
    return name, len(encoded), None, ""
