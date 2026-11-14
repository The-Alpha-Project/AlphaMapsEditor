#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Extractor entry point: bakes the 0.5.3 game data into cache/.

    main(argv)
      -> load_options          settings database, overridden by --workers / --png-level
      -> check_inputs          game data mounted, cache/ present
      -> remove manifest       the cache counts as "not extracted" while we work
      -> each step in STEPS    in order; a step returns a StepResult or raises
      -> write manifest        only when every step succeeded

Steps (extractor/steps/), added here by hand in order as they are built:
    textures   BLP2 -> PNG
    gpu_textures  BLP2 -> KTX2 (DXT blocks as they are, palette images as RGBA8)
    terrain    WDT tiles -> mesh buffers, alpha and shadow atlases, height maps
    minimap    minimap tiles -> PNG tile pyramid per map
    liquid     MCLQ -> plain liquid surface meshes per kind
    models     WMO (and later MDX) -> one GLB per model
    placements MDDF / MODF -> placement manifest per tile, glTF transforms
    lookups    display ids -> model GLBs and textures (JSON)
    wmo_minimaps   WMO minimap tiles -> one image per WMO group
    wdl        WDL -> coarse far-terrain GLB per tile, minimap-textured, with skirts
    lights     lights.lit -> global and area lights, fog and sky over the day (JSON)
    issues     data problems in the game files: WMOs never placed, terrain holes with no building (JSON)

Run it with `make extract` (EXTRACT_ARGS="--workers 8 --png-level 1" to override).
"""

import logging
import sys
from collections.abc import Callable
from pathlib import Path

from extractor.manifest import remove_manifest, write_manifest
from extractor.options import ExtractOptions, OptionsError, load_options
from extractor.step import StepResult
from extractor.steps import (
    gpu_textures,
    issues,
    lights,
    liquid,
    lookups,
    minimap,
    models,
    placements,
    terrain,
    textures,
    wdl,
    wmo_minimaps,
)
from libs.mpq.game_data import GameData

GAME_DATA_DIR = Path("/data/wow")
CACHE_DIR = Path(__file__).resolve().parent.parent / "cache"

Step = Callable[[GameData, Path, ExtractOptions], StepResult]
STEPS: list[tuple[str, Step]] = [
    ("textures", textures.run),
    ("gpu_textures", gpu_textures.run),
    ("terrain", terrain.run),
    ("minimap", minimap.run),
    ("liquid", liquid.run),
    ("models", models.run),
    ("placements", placements.run),
    ("lookups", lookups.run),
    ("wmo_minimaps", wmo_minimaps.run),
    ("wdl", wdl.run),
    ("lights", lights.run),
    ("issues", issues.run),
]

log = logging.getLogger("extractor")


def main(argv: list[str]) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    try:
        options = load_options(argv)
    except OptionsError as error:
        log.error("%s", error)
        return 1
    problem = check_inputs(GAME_DATA_DIR, CACHE_DIR)
    if problem is not None:
        log.error(problem)
        return 1
    log.info("options: %d workers, PNG level %d", options.workers, options.png_compress_level)

    remove_manifest(CACHE_DIR)
    results: list[StepResult] = []
    with GameData(GAME_DATA_DIR) as game:
        for name, step in STEPS:
            log.info("step %s: starting", name)
            result = step(game, CACHE_DIR, options)
            report(result)
            results.append(result)
    write_manifest(CACHE_DIR, results)
    log.info("manifest written: %d steps complete", len(results))
    return 0


def report(result: StepResult) -> None:
    log.info(
        "step %s v%d: %d written (%.0f MB), %d unchanged, %d skipped, %d warnings, %.1f s",
        result.step,
        result.version,
        result.written,
        result.output_bytes / 1e6,
        result.unchanged,
        len(result.skipped),
        len(result.warnings),
        result.seconds,
    )
    for item in result.skipped:
        log.warning("step %s skipped %s: %s", result.step, item.name, item.reason)
    for warning in result.warnings:
        log.warning("step %s: %s", result.step, warning)


def check_inputs(game_data_dir: Path, cache_dir: Path) -> str | None:
    """Return a problem description, or None if extraction can start."""
    if not game_data_dir.is_dir():
        return f"game data not mounted at {game_data_dir}; check WOW_DATA_PATH in .env"
    if not any(game_data_dir.glob("*.MPQ")):
        return f"no .MPQ files in {game_data_dir}; WOW_DATA_PATH must point at the client's Data/ folder"
    if not cache_dir.is_dir():
        return f"cache directory missing: {cache_dir}"
    return None


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
