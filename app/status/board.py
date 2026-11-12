#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""StatusBoard: owns the latest startup/readiness status.

The monitor writes, the /api/status route reads. The version number only
changes when something visible changed, and is published as the "status"
topic so the status page updates without reloading.
"""

import threading
import time
from dataclasses import dataclass, replace

from app.events.hub import EventHub
from app.status.checks import OK, WAITING, CheckResult

TOPIC = "status"

MODE_STARTING = "starting"
MODE_WAITING_FOR_MARIADB = "waiting_for_mariadb"
MODE_SETTINGS_ERROR = "settings_error"
MODE_WAITING_FOR_ALPHA_CORE = "waiting_for_alpha_core"
MODE_NEEDS_EXTRACT = "needs_extract"
MODE_READY = "ready"

NOT_CHECKED = CheckResult(WAITING, "Inte kontrollerad än")


@dataclass(frozen=True)
class StatusSnapshot:
    mode: str
    mariadb: CheckResult
    settings_database: CheckResult
    alpha_world: CheckResult
    alpha_dbc: CheckResult
    cache: CheckResult
    checked_at: float


def initial_snapshot() -> StatusSnapshot:
    return StatusSnapshot(
        mode=MODE_STARTING,
        mariadb=NOT_CHECKED,
        settings_database=NOT_CHECKED,
        alpha_world=NOT_CHECKED,
        alpha_dbc=NOT_CHECKED,
        cache=NOT_CHECKED,
        checked_at=0.0,
    )


def decide_mode(snapshot: StatusSnapshot) -> str:
    """The single most important thing the user should know, in priority order."""
    if snapshot.mariadb.state != OK:
        return MODE_WAITING_FOR_MARIADB
    if snapshot.settings_database.state != OK:
        return MODE_SETTINGS_ERROR
    if snapshot.alpha_world.state != OK or snapshot.alpha_dbc.state != OK:
        return MODE_WAITING_FOR_ALPHA_CORE
    if snapshot.cache.state != OK:
        return MODE_NEEDS_EXTRACT
    return MODE_READY


class StatusBoard:
    def __init__(self, hub: EventHub) -> None:
        self._hub = hub
        self._lock = threading.Lock()
        self._snapshot = initial_snapshot()
        self._version = 1
        hub.publish(TOPIC, self._version)

    def current(self) -> tuple[int, StatusSnapshot]:
        with self._lock:
            return self._version, self._snapshot

    def update(self, snapshot: StatusSnapshot) -> None:
        """Store a new snapshot; mode is recomputed here so it is always consistent."""
        snapshot = replace(snapshot, mode=decide_mode(snapshot), checked_at=time.time())
        with self._lock:
            changed = replace(snapshot, checked_at=0.0) != replace(self._snapshot, checked_at=0.0)
            self._snapshot = snapshot
            if changed:
                self._version += 1
            version = self._version
        if changed:
            self._hub.publish(TOPIC, version)
