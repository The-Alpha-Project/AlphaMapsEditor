#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Extractor entry point: bakes the 0.5.3 game data into cache/.

    main() -> check_inputs() -> run each step in STEPS order -> write manifest

Step 1 (environment) only provides the skeleton. The steps themselves
(textures, terrain, minimap, models, lookups) arrive in step 2, each as a
module in extractor/steps/ that is added to STEPS by hand, in order.

manifest.json is written last and only when every step succeeded; the app's
status page treats a missing or incomplete manifest as "not extracted".
"""

import logging
import sys
from pathlib import Path

GAME_DATA_DIR = Path("/data/wow")
CACHE_DIR = Path(__file__).resolve().parent.parent / "cache"

log = logging.getLogger("extractor")


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    problem = check_inputs(GAME_DATA_DIR, CACHE_DIR)
    if problem is not None:
        log.error(problem)
        return 1

    mpq_files = sorted(GAME_DATA_DIR.glob("*.MPQ"))
    log.info("game data: %s (%d MPQ archives)", GAME_DATA_DIR, len(mpq_files))
    log.info("cache: %s", CACHE_DIR)
    log.warning("no extraction steps implemented yet (step 2); manifest.json not written")
    return 0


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
    sys.exit(main())
