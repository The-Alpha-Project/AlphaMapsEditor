#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Background thread: polls settings_version and publishes changes to the event hub.

Polling the database (instead of publishing from SettingsOwner.update) means
one path catches every change: from this process, from `make db-migrate`, or
from a hand-written UPDATE that bumps settings_version.
"""

import logging
import threading

import pymysql

from app.events.hub import EventHub
from app.settings.owner import SettingsOwner

log = logging.getLogger(__name__)

POLL_INTERVAL_SECONDS = 1.0
TOPIC = "settings"


class SettingsVersionWatcher:
    def __init__(self, owner: SettingsOwner, hub: EventHub) -> None:
        self._owner = owner
        self._hub = hub
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name="settings-watcher", daemon=True)
        self._was_failing = False

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def _run(self) -> None:
        # Runs for the lifetime of the process; ends when stop() is called.
        while not self._stop.is_set():
            self.poll_once()
            self._stop.wait(POLL_INTERVAL_SECONDS)

    def poll_once(self) -> None:
        try:
            version = self._owner.version()
        except (pymysql.MySQLError, RuntimeError) as error:
            # Expected while the settings database is not ready; log once per outage.
            if not self._was_failing:
                log.warning("cannot read settings version: %s", error)
            self._was_failing = True
            return
        if self._was_failing:
            log.info("settings version readable again (version %d)", version)
        self._was_failing = False
        self._hub.publish(TOPIC, version)
