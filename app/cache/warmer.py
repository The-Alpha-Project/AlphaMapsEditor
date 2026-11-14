#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of warming the OS page cache with cache/ (step 3.6, item 4).

    warmer = CacheWarmer(cache_dir, settings)
    warmer.start()        a background thread for the life of the process
    warmer.state          {"phase": "off" | "waiting" | "warming" | "done", "files", "bytes", "seconds"}

nginx serves cache/ from disk; after a reboot its first reads of a file go to
the disk, which shows as slow streaming the first time an area is seen. With
cache.warm_on_start on, this reads the current version of every step the
manifest lists once, in STEP_ORDER (what the 3D view needs first), so the files
are in the host's page cache before anyone asks; the app's cache/ mount is the
same files nginx serves, so the warming counts for both. It stops after
cache.warm_max_gb. Off by default: it only pays after a reboot, and it reads
gigabytes. The thread checks the setting every POLL_SECONDS until the settings
database answers and the setting is on, then warms once per process.

Reads are sequential, in CHUNK_BYTES pieces; a read that returns nothing ends
the file, so every loop is bounded by the file's size.
"""

import json
import logging
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path

import pymysql

from app.database.pool import PoolExhaustedError
from app.settings.owner import SettingNotFoundError, SettingsOwner

log = logging.getLogger(__name__)

POLL_SECONDS = 30.0
CHUNK_BYTES = 8 * 1024 * 1024
STEP_ORDER = (
    "terrain",
    "gpu_textures",
    "models",
    "placements",
    "wdl",
    "liquid",
    "lookups",
    "lights",
    "minimap",
)
GB = 1024**3


@dataclass
class WarmState:
    phase: str = "waiting"
    files: int = 0
    bytes: int = 0
    seconds: float = 0.0
    steps: list[str] = field(default_factory=list)


class CacheWarmer:
    def __init__(self, cache_dir: Path, settings: SettingsOwner) -> None:
        self._cache_dir = cache_dir
        self._settings = settings
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name="cache-warmer", daemon=True)
        self.state = WarmState()

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def _run(self) -> None:
        while not self._stop.is_set():
            try:
                wanted = bool(self._settings.get_value("cache.warm_on_start"))
                limit = float(self._settings.get_value("cache.warm_max_gb")) * GB
            except (
                pymysql.MySQLError,
                PoolExhaustedError,
                SettingNotFoundError,
            ) as error:  # not reachable yet
                log.debug("cache warming waits for the settings: %s", error)
                wanted, limit = False, 0.0
            if wanted:
                self.warm(int(limit))
                return
            if self._stop.wait(POLL_SECONDS):
                return

    def warm(self, limit_bytes: int) -> WarmState:
        """Read the current cache files once, in STEP_ORDER, up to limit_bytes."""
        started = time.perf_counter()
        self.state.phase = "warming"
        for step, directory in self._step_directories():
            self.state.steps.append(step)
            for path in sorted(directory.rglob("*")):
                if self._stop.is_set() or self.state.bytes >= limit_bytes:
                    break
                if path.is_file():
                    self.state.bytes += _read_through(path)
                    self.state.files += 1
        self.state.seconds = time.perf_counter() - started
        self.state.phase = "done"
        log.info(
            "page cache warmed: %d files, %.2f GB in %.1f s (%s)",
            self.state.files,
            self.state.bytes / GB,
            self.state.seconds,
            ", ".join(self.state.steps),
        )
        return self.state

    def _step_directories(self) -> list[tuple[str, Path]]:
        try:
            manifest = json.loads((self._cache_dir / "manifest.json").read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            log.warning("cache warming: no manifest (%s)", error)
            return []
        steps: dict[str, dict[str, str]] = manifest.get("steps", {})
        order = [step for step in STEP_ORDER if step in steps] + sorted(set(steps) - set(STEP_ORDER))
        return [(step, self._cache_dir / steps[step]["path"]) for step in order]


def _read_through(path: Path) -> int:
    """Read a file once, in chunks, and return its size in bytes."""
    total = 0
    try:
        with path.open("rb", buffering=0) as handle:
            size = path.stat().st_size
            while total < size:
                chunk = handle.read(CHUNK_BYTES)
                if not chunk:
                    break
                total += len(chunk)
    except OSError as error:
        log.warning("cache warming: cannot read %s: %s", path, error)
    return total
