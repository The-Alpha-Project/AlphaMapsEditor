#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""StatusMonitor: runs every check on a timer and writes the result to the board.

This is what makes "waiting for alpha-core" resolve by itself: as soon as
alpha-core's databases appear, the next round reports them as ready.
"""

import logging
import threading

import pymysql

from app.config import AppConfig
from app.database.pool import ConnectionPool
from app.settings.owner import SettingNotFoundError, SettingsOwner
from app.status.board import StatusBoard, StatusSnapshot
from app.status.checks import (
    OK,
    REQUIRED_DBC_TABLES,
    REQUIRED_WORLD_TABLES,
    WAITING,
    CheckResult,
    check_alpha_database,
    check_cache,
    check_mariadb,
    check_settings_database,
)

log = logging.getLogger(__name__)

# Used until the settings database can be read.
FALLBACK_INTERVAL_SECONDS = 5
FALLBACK_WORLD_DATABASE = "alpha_world"
FALLBACK_DBC_DATABASE = "alpha_dbc"

SKIPPED_NO_MARIADB = CheckResult(WAITING, "Waiting for MariaDB")


class StatusMonitor:
    def __init__(
        self, config: AppConfig, server_pool: ConnectionPool, settings: SettingsOwner, board: StatusBoard
    ) -> None:
        self._config = config
        self._server_pool = server_pool
        self._settings = settings
        self._board = board
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name="status-monitor", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def _run(self) -> None:
        # Runs for the lifetime of the process; ends when stop() is called.
        while not self._stop.wait(self._interval_seconds()):
            try:
                self.check_once()
            except Exception:
                # Expected failures are CheckResults; anything else is a bug.
                # Log it with traceback and keep monitoring.
                log.exception("status check failed unexpectedly")

    def check_once(self) -> None:
        """Run every check once and publish the result."""
        mariadb = check_mariadb(self._server_pool)
        if mariadb.state != OK:
            self._publish(mariadb, SKIPPED_NO_MARIADB, SKIPPED_NO_MARIADB, SKIPPED_NO_MARIADB)
            return

        settings_database = check_settings_database(
            self._config.database, self._server_pool, self._config.settings_sql_dir
        )
        world_name = self._setting_text("alpha_core.world_database", FALLBACK_WORLD_DATABASE)
        dbc_name = self._setting_text("alpha_core.dbc_database", FALLBACK_DBC_DATABASE)
        alpha_world = check_alpha_database(self._server_pool, world_name, REQUIRED_WORLD_TABLES)
        alpha_dbc = check_alpha_database(self._server_pool, dbc_name, REQUIRED_DBC_TABLES)
        self._publish(mariadb, settings_database, alpha_world, alpha_dbc)

    def _publish(
        self, mariadb: CheckResult, settings: CheckResult, alpha_world: CheckResult, alpha_dbc: CheckResult
    ) -> None:
        snapshot = StatusSnapshot(
            mode="",  # decided by the board
            mariadb=mariadb,
            settings_database=settings,
            alpha_world=alpha_world,
            alpha_dbc=alpha_dbc,
            cache=check_cache(self._config.cache_dir),
            checked_at=0.0,
        )
        previous_mode = self._board.current()[1].mode
        self._board.update(snapshot)
        new_mode = self._board.current()[1].mode
        if new_mode != previous_mode:
            log.info("status mode: %s -> %s", previous_mode, new_mode)

    def _interval_seconds(self) -> float:
        value = self._setting_value("status.check_interval_seconds")
        if isinstance(value, int) and not isinstance(value, bool) and value > 0:
            return float(value)
        return float(FALLBACK_INTERVAL_SECONDS)

    def _setting_text(self, key: str, fallback: str) -> str:
        value = self._setting_value(key)
        return value if isinstance(value, str) and value else fallback

    def _setting_value(self, key: str) -> object:
        try:
            return self._settings.get_value(key)
        except pymysql.MySQLError, SettingNotFoundError:
            return None
