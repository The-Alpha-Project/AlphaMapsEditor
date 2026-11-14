#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The cache warmer reads the manifest's current step directories, in order, up to its limit."""

import json
from pathlib import Path
from typing import Any, cast

from app.cache.warmer import CacheWarmer
from app.settings.owner import SettingsOwner


def _cache(tmp_path: Path) -> Path:
    steps = {
        "models": {"path": "models/v19"},
        "terrain": {"path": "terrain/v2"},
        "extra": {"path": "extra/v1"},
    }
    (tmp_path / "manifest.json").write_text(json.dumps({"complete": True, "steps": steps}))
    for step, size in (("models/v19/a/b.glb", 3000), ("terrain/v2/0_0.bin", 1000), ("extra/v1/x.json", 10)):
        (tmp_path / step).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / step).write_bytes(b"x" * size)
    (tmp_path / "models" / "v18").mkdir()
    (tmp_path / "models" / "v18" / "old.glb").write_bytes(b"x" * 999)  # an old version: not read
    return tmp_path


def test_warms_current_steps_in_order(tmp_path: Path) -> None:
    warmer = CacheWarmer(_cache(tmp_path), cast(SettingsOwner, cast(Any, None)))
    state = warmer.warm(limit_bytes=10**9)
    assert state.phase == "done"
    assert state.steps == ["terrain", "models", "extra"]
    assert (state.files, state.bytes) == (3, 4010)


def test_stops_at_the_limit(tmp_path: Path) -> None:
    warmer = CacheWarmer(_cache(tmp_path), cast(SettingsOwner, cast(Any, None)))
    state = warmer.warm(limit_bytes=500)
    assert (state.files, state.bytes) == (1, 1000)  # terrain first; the limit is checked between files
