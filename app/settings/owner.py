#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""SettingsOwner: the only code that reads or writes the settings tables.

Every change bumps settings_version in the same transaction. The version
watcher (app/settings/watcher.py) notices the new number and tells browsers.
"""

import threading
from dataclasses import dataclass
from typing import Any

from app.database.pool import ConnectionPool
from app.database.queries import fetch_all, fetch_one, transaction
from app.settings.values import SettingValue, ValueRules, format_value, parse_value

SELECT_SETTINGS = """
    SELECT setting_key, category, value_type, value, default_value, is_live,
           min_value, max_value, allowed_values, description
    FROM settings
    ORDER BY category, setting_key
"""
SELECT_ONE_SETTING = """
    SELECT setting_key, category, value_type, value, default_value, is_live,
           min_value, max_value, allowed_values, description
    FROM settings
    WHERE setting_key = %s
"""
SELECT_ONE_FOR_UPDATE = SELECT_ONE_SETTING + " FOR UPDATE"
UPDATE_VALUE = "UPDATE settings SET value = %s WHERE setting_key = %s"
BUMP_VERSION = "UPDATE settings_version SET version = version + 1 WHERE id = 1"
SELECT_VERSION = "SELECT version FROM settings_version WHERE id = 1"


class SettingNotFoundError(KeyError):
    """No setting with that key."""


@dataclass(frozen=True)
class Setting:
    key: str
    category: str
    value_type: str
    value: SettingValue
    default_value: SettingValue
    is_live: bool
    rules: ValueRules
    description: str
    pending_restart: bool


class SettingsOwner:
    """Owns the tables settings and settings_version in the settings database."""

    def __init__(self, pool: ConnectionPool) -> None:
        self._pool = pool
        # Stored text of every setting as first read by this process. A non-live
        # setting whose text differs from this needs a restart to take effect.
        self._values_at_start: dict[str, str] | None = None
        self._lock = threading.Lock()

    def version(self) -> int:
        row = fetch_one(self._pool, SELECT_VERSION)
        if row is None:
            raise RuntimeError("settings_version has no row; has 001_schema.sql been applied?")
        return int(row["version"])

    def list_settings(self) -> list[Setting]:
        rows = fetch_all(self._pool, SELECT_SETTINGS)
        self._remember_start_values(rows)
        return [self._to_setting(row) for row in rows]

    def get(self, key: str) -> Setting:
        row = fetch_one(self._pool, SELECT_ONE_SETTING, (key,))
        if row is None:
            raise SettingNotFoundError(key)
        return self._to_setting(row)

    def get_value(self, key: str) -> SettingValue:
        return self.get(key).value

    def update(self, key: str, text: str) -> Setting:
        """Validate and store a new value. Raises SettingNotFoundError or SettingValueError."""
        with transaction(self._pool) as tx:
            row = tx.fetch_one(SELECT_ONE_FOR_UPDATE, (key,))
            if row is None:
                raise SettingNotFoundError(key)
            stored_text = format_value(parse_value(_rules_from_row(row), text))
            if stored_text != row["value"]:
                tx.execute(UPDATE_VALUE, (stored_text, key))
                tx.execute(BUMP_VERSION)
        return self.get(key)

    def _remember_start_values(self, rows: list[dict[str, Any]]) -> None:
        with self._lock:
            if self._values_at_start is None:
                self._values_at_start = {row["setting_key"]: row["value"] for row in rows}

    def _to_setting(self, row: dict[str, Any]) -> Setting:
        rules = _rules_from_row(row)
        is_live = bool(row["is_live"])
        with self._lock:
            start_values = self._values_at_start
        start_text = start_values.get(row["setting_key"]) if start_values is not None else None
        pending_restart = not is_live and start_text is not None and start_text != row["value"]
        return Setting(
            key=row["setting_key"],
            category=row["category"],
            value_type=row["value_type"],
            value=parse_value(rules, row["value"]),
            default_value=parse_value(rules, row["default_value"]),
            is_live=is_live,
            rules=rules,
            description=row["description"],
            pending_restart=pending_restart,
        )


def _rules_from_row(row: dict[str, Any]) -> ValueRules:
    allowed_text = row["allowed_values"]
    allowed = tuple(part.strip() for part in allowed_text.split(",")) if allowed_text else ()
    return ValueRules(
        value_type=row["value_type"],
        min_value=row["min_value"],
        max_value=row["max_value"],
        allowed_values=allowed,
    )
