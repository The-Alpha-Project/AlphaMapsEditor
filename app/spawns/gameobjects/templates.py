#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of reading game object templates for the editor (alpha_world.gameobject_template), read only.

    owner = GameObjectTemplates(pool, settings)
    owner.search(text, limit) -> list[TemplateHit]   by entry (a number) or by name (words in any order)
    owner.get(entry) -> TemplateHit | None

Used by the lazy search of a spawn's entry (GET /api/gameobject-templates?search=...). Templates are edited in
their
own panel later (step 4 decision), not here.
"""

import math
from dataclasses import dataclass
from typing import Any

from app.database.pool import ConnectionPool
from app.database.queries import Row, Transaction, fetch_all, fetch_one, quote_identifier
from app.edits.sql import update_statements
from app.settings.owner import SettingsOwner
from app.spawns.creatures.owner import WORLD_DATABASE_SETTING

MAX_LIMIT = 50
_COLUMNS = "entry, name, type, displayId, size"
DBC_DATABASE_SETTING = "alpha_core.dbc_database"
EDIT_OWNER = "gameobject_template"
TEXT_LIMITS = {"name": 100, "script_name": 64}
_UINT32 = 2**32 - 1
_INT_RULES: dict[str, tuple[int, int]] = {
    "type": (0, 18),
    "displayId": (0, 2**24 - 1),
    "faction": (0, 2**16 - 1),
    "flags": (0, 0x7F),
    "mingold": (0, 2**24 - 1),
    "maxgold": (0, 2**24 - 1),
    **{f"data{i}": (0, _UINT32) for i in range(10)},
}
SIZE_LIMITS = (0.001, 100.0)
EDITABLE_COLUMNS = (*TEXT_LIMITS, *_INT_RULES, "size")


class TemplateEditRefused(ValueError):
    """A template edit the owner does not accept."""


@dataclass(frozen=True)
class TemplateHit:
    entry: int
    name: str
    type: int
    display_id: int
    size: float


class GameObjectTemplates:
    EDIT_KEY_COLUMN = "entry"

    def __init__(self, pool: ConnectionPool, settings: SettingsOwner) -> None:
        self._pool = pool
        self._settings = settings

    def _database(self) -> str:
        return quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))

    def get(self, entry: int) -> TemplateHit | None:
        row = fetch_one(
            self._pool,
            f"SELECT {_COLUMNS} FROM {self._database()}.gameobject_template WHERE entry = %s",
            (entry,),
        )
        return _hit(row) if row is not None else None

    def search(self, text: str, limit: int = 20) -> list[TemplateHit]:
        limit = max(1, min(limit, MAX_LIMIT))
        words = text.split()
        if not words:
            return []
        hits: list[TemplateHit] = []
        if len(words) == 1 and words[0].isdigit():
            found = self.get(int(words[0]))
            if found is not None:
                hits.append(found)
        conditions = " AND ".join("name LIKE %s" for _ in words)
        patterns = [f"%{_escape_like(word)}%" for word in words]
        rows = fetch_all(
            self._pool,
            f"SELECT {_COLUMNS} FROM {self._database()}.gameobject_template WHERE {conditions} "
            "ORDER BY CHAR_LENGTH(name), name, entry LIMIT %s",
            (*patterns, limit),
        )
        seen = {hit.entry for hit in hits}
        hits.extend(_hit(row) for row in rows if int(row["entry"]) not in seen)
        return hits[:limit]

    # --- Editing --------------------------------------------------------------------------

    def edit_tables(self) -> list[tuple[str, str]]:
        return [(str(self._settings.get_value(WORLD_DATABASE_SETTING)), "gameobject_template")]

    def log_table(self, column: str) -> tuple[str, str]:
        return self.edit_tables()[0]

    def edit_value(self, column: str, value: object) -> str | int | float:
        if column in TEXT_LIMITS:
            if not isinstance(value, str):
                raise TemplateEditRefused(f"{column} is text")
            if len(value) > TEXT_LIMITS[column]:
                raise TemplateEditRefused(f"{column} is at most {TEXT_LIMITS[column]} characters")
            return value
        if column == "size":
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise TemplateEditRefused("size is a number")
            number = float(value)
            if not math.isfinite(number) or not SIZE_LIMITS[0] <= number <= SIZE_LIMITS[1]:
                raise TemplateEditRefused(f"size must lie within {SIZE_LIMITS[0]}-{SIZE_LIMITS[1]:g}")
            return number
        if column not in _INT_RULES:
            raise TemplateEditRefused(f"{column} cannot be edited here")
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not float(value).is_integer():
            raise TemplateEditRefused(f"{column} is a whole number")
        low, high = _INT_RULES[column]
        if not low <= int(value) <= high:
            raise TemplateEditRefused(f"{column} must lie within {low}-{high}")
        return int(value)

    def lock_row(self, tx: Transaction, entry: int, columns: list[str]) -> Row | None:
        for column in columns:
            if column not in EDITABLE_COLUMNS:
                raise TemplateEditRefused(f"{column} cannot be edited here")
        if "mingold" in columns or "maxgold" in columns:  # both, for the min <= max check
            columns = list(dict.fromkeys([*columns, "mingold", "maxgold"]))
        listed = ", ".join(quote_identifier(column) for column in columns)
        return tx.fetch_one(
            f"SELECT entry, {listed} FROM {self._database()}.gameobject_template WHERE entry = %s FOR UPDATE",
            (entry,),
        )

    def check_row(self, tx: Transaction, entry: int, values: dict[str, Any], current: Row) -> None:
        del entry
        dbc = quote_identifier(str(self._settings.get_value(DBC_DATABASE_SETTING)))
        for column, table in (("displayId", "GameObjectDisplayInfo"), ("faction", "FactionTemplate")):
            if values.get(column):
                if tx.fetch_one(f"SELECT ID FROM {dbc}.{table} WHERE ID = %s", (values[column],)) is None:
                    raise TemplateEditRefused(f"{table} has no row {values[column]}")
        low = values["mingold"] if "mingold" in values else current.get("mingold")
        high = values["maxgold"] if "maxgold" in values else current.get("maxgold")
        if low is not None and high is not None and int(low) > int(high):
            raise TemplateEditRefused("mingold is above maxgold")

    def update_row(self, tx: Transaction, entry: int, values: dict[str, Any], current: Row) -> None:
        del current
        assignments = ", ".join(f"{quote_identifier(column)} = %s" for column in values)
        tx.execute(
            f"UPDATE {self._database()}.gameobject_template SET {assignments} WHERE entry = %s",
            (*values.values(), entry),
        )

    def affects(self, entry: int, row: Row) -> dict[str, dict[str, list[Any]]]:
        del row
        return {"gameobject": {"entries": [entry]}}

    def patch_statements(self, rows: list[dict[str, Any]]) -> list[str]:
        return update_statements(rows)

    def spawn_count(self, entry: int) -> int:
        found = fetch_one(
            self._pool,
            f"SELECT COUNT(*) AS n FROM {self._database()}.spawns_gameobjects WHERE spawn_entry = %s",
            (entry,),
        )
        return int(found["n"]) if found is not None else 0


def _hit(row: Row) -> TemplateHit:
    return TemplateHit(
        entry=int(row["entry"]),
        name=str(row["name"] or ""),
        type=int(row["type"]),
        display_id=int(row["displayId"]),
        size=float(row["size"]),
    )


def _escape_like(word: str) -> str:
    return word.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
