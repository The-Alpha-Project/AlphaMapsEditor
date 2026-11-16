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

from dataclasses import dataclass

from app.database.pool import ConnectionPool
from app.database.queries import Row, fetch_all, fetch_one, quote_identifier
from app.settings.owner import SettingsOwner
from app.spawns.creatures.owner import WORLD_DATABASE_SETTING

MAX_LIMIT = 50
_COLUMNS = "entry, name, type, displayId, size"


@dataclass(frozen=True)
class TemplateHit:
    entry: int
    name: str
    type: int
    display_id: int
    size: float


class GameObjectTemplates:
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
