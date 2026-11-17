#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of a spawn's addon row (alpha_world.creature_addon, by guid = spawn id), read only for now.

    owner = CreatureAddons(pool, settings)
    owner.get(spawn_id) -> Row | None     display, mount, equipment, stand, sheath and emote states, auras

The tile documents read the same row joined to the spawn (app/spawns/creatures/owner.py) for drawing.
"""

from app.database.pool import ConnectionPool
from app.database.queries import Row, fetch_one, quote_identifier
from app.settings.owner import SettingsOwner
from app.spawns.creatures.owner import WORLD_DATABASE_SETTING


class CreatureAddons:
    def __init__(self, pool: ConnectionPool, settings: SettingsOwner) -> None:
        self._pool = pool
        self._settings = settings

    def get(self, spawn_id: int) -> Row | None:
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        return fetch_one(self._pool, f"SELECT * FROM {database}.creature_addon WHERE guid = %s", (spawn_id,))
