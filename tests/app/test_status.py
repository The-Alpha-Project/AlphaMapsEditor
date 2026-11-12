#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-

import json
from dataclasses import replace
from pathlib import Path

from app.events.hub import EventHub
from app.status.board import MODE_READY, MODE_WAITING_FOR_ALPHA_CORE, StatusBoard, initial_snapshot
from app.status.checks import MISSING, OK, WAITING, CheckResult, check_cache

GOOD = CheckResult(OK, "ok")


def test_cache_without_manifest_suggests_make_extract(tmp_path: Path) -> None:
    result = check_cache(tmp_path)
    assert result.state == MISSING
    assert "make extract" in result.message


def test_cache_with_complete_manifest(tmp_path: Path) -> None:
    (tmp_path / "manifest.json").write_text(json.dumps({"complete": True, "version": "abc123"}))
    result = check_cache(tmp_path)
    assert result.state == OK
    assert "abc123" in result.message


def test_missing_alpha_core_gives_waiting_mode() -> None:
    board = StatusBoard(EventHub())
    snapshot = replace(
        initial_snapshot(),
        mariadb=GOOD,
        settings_database=GOOD,
        alpha_world=CheckResult(WAITING, "no db"),
        alpha_dbc=GOOD,
        cache=GOOD,
    )
    board.update(snapshot)
    assert board.current()[1].mode == MODE_WAITING_FOR_ALPHA_CORE


def test_version_changes_only_when_content_changes() -> None:
    hub = EventHub()
    board = StatusBoard(hub)
    snapshot = replace(
        initial_snapshot(), mariadb=GOOD, settings_database=GOOD, alpha_world=GOOD, alpha_dbc=GOOD, cache=GOOD
    )
    board.update(snapshot)
    version_after_first, first = board.current()
    board.update(snapshot)
    assert board.current()[0] == version_after_first
    assert first.mode == MODE_READY
    assert hub.snapshot()["status"] == version_after_first
