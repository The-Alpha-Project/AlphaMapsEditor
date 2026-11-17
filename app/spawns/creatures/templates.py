#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of NPC templates (alpha_world.creature_template), read only for now (step 4, NPC step A).

owner = CreatureTemplates(pool, settings)
owner.get(entry) -> Row | None        every column of the template
owner.spawn_count(entry) -> int       the spawns naming it in any of spawn_entry1-4 (what an edit affects)
"""

from app.database.pool import ConnectionPool
from app.database.queries import Row, fetch_all, fetch_one, quote_identifier
from app.settings.owner import SettingsOwner
from app.spawns.creatures.owner import WORLD_DATABASE_SETTING


class CreatureTemplates:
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
