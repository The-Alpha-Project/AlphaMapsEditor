#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""cache/manifest.json: which step versions the cache holds.

    remove_manifest(cache_dir)              at the start of a run
    write_manifest(cache_dir, results)      at the end, only if every step succeeded

The app's status page treats a missing manifest, or one without
"complete": true, as "not extracted". The client reads each step's "path"
(e.g. "textures/v1") to build URLs; the path changes when a step version
is raised, so nginx can let browsers cache files under it forever.
"""

import json
import time
from pathlib import Path

from extractor.output import remove_served, write_served
from extractor.step import StepResult

MANIFEST = "manifest.json"
FORMAT_VERSION = 1


def remove_manifest(cache_dir: Path) -> None:
    remove_served(cache_dir / MANIFEST)


def write_manifest(cache_dir: Path, results: list[StepResult]) -> None:
    document = {
        "complete": True,
        "format": FORMAT_VERSION,
        "version": ", ".join(f"{result.step} v{result.version}" for result in results),
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "steps": {result.step: result.manifest_entry() for result in results},
    }
    write_served(cache_dir / MANIFEST, json.dumps(document, indent=2).encode("utf-8"))
