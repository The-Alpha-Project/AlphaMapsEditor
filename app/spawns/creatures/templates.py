#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of NPC templates (alpha_world.creature_template): read for the panel, every column but the
entry edited (NPC step B, app/edits/field_owner.py, EDIT_OWNER "creature_template"; a save of it asks first,
naming how many spawns it affects).

owner = CreatureTemplates(pool, settings)
owner.get(entry) -> Row | None        every column of the template
owner.spawn_count(entry) -> int       the spawns naming it in any of spawn_entry1-4 (what an edit affects)
"""

from typing import Any

from app.database.pool import ConnectionPool
from app.database.queries import Row, fetch_all, fetch_one, quote_identifier
from app.edits.field_owner import FieldEditing
from app.settings.owner import SettingsOwner
from app.spawns.creatures.owner import WORLD_DATABASE_SETTING
from app.spawns.creatures.types import TEMPLATE


class CreatureTemplates(FieldEditing):
    EDIT_OWNER = "creature_template"
    EDIT_TABLE = "creature_template"
    EDIT_KEY_COLUMN = "entry"
    EDIT_FIELDS = TEMPLATE
    EDIT_PAIRS = (("level_min", "level_max"), ("gold_min", "gold_max"))

    def affects(self, key: int, row: Row) -> dict[str, dict[str, list[Any]]]:
        del row
        return {"creature": {"entries": [key]}}

    def __init__(self, pool: ConnectionPool, settings: SettingsOwner) -> None:
        self._pool = pool
        self._settings = settings

    def _db(self) -> str:
        return quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))

    def get(self, entry: int) -> Row | None:
        return fetch_one(
            self._pool, f"SELECT * FROM {self._db()}.creature_template WHERE entry = %s", (entry,)
        )

    def spawn_count(self, entry: int) -> int:
        rows = fetch_all(
            self._pool,
            f"SELECT COUNT(*) AS n FROM {self._db()}.spawns_creatures "
            "WHERE spawn_entry1 = %s OR spawn_entry2 = %s OR spawn_entry3 = %s OR spawn_entry4 = %s",
            (entry,) * 4,
        )
        return int(rows[0]["n"]) if rows else 0
