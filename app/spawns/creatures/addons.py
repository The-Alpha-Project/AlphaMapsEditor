#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of a spawn's addon row (alpha_world.creature_addon, by guid = spawn id): read for the panel,
edited (NPC step B, app/edits/field_owner.py, EDIT_OWNER "creature_addon"); a spawn without a row gets one on
its first addon edit, made from alpha-core's column defaults (EDIT_DEFAULTS). Deleted with its spawn (edit UI
step 3: ROW_FIELD true -> false, app/edits/field_owner.py, sent by the page in the spawn's delete). A new
spawn's addon is edited under its temporary key and written after it, under its real id (step 4).

    owner = CreatureAddons(pool, settings)
    owner.get(spawn_id) -> Row | None     display, mount, equipment, stand, sheath and emote states, auras

The tile documents read the same row joined to the spawn (app/spawns/creatures/owner.py) for drawing.
"""

from typing import Any

from app.database.pool import ConnectionPool
from app.database.queries import Row, fetch_one, quote_identifier
from app.edits.field_owner import FieldEditing
from app.settings.owner import SettingsOwner
from app.spawns.creatures.owner import WORLD_DATABASE_SETTING
from app.spawns.creatures.types import ADDON


class CreatureAddons(FieldEditing):
    EDIT_OWNER = "creature_addon"
    EDIT_TABLE = "creature_addon"
    EDIT_KEY_COLUMN = "guid"
    EDIT_FIELDS = ADDON
    EDIT_ROWS = True  # for the delete with its spawn; a row is added by its first edit (EDIT_DEFAULTS)
    EDIT_KEY_OF = "creature"  # a new spawn's addon comes under its temporary key (app/edits/service.py)
    # alpha-core's column defaults (etc/databases/world/world.sql): what a spawn without a row behaves as
    EDIT_DEFAULTS = {
        "display_id": 0,
        "mount_display_id": -1,
        "equipment_id": -1,
        "stand_state": 0,
        "sheath_state": 1,
        "emote_state": 0,
        "auras": None,
    }

    def affects(self, key: int, row: Row) -> dict[str, dict[str, list[Any]]]:
        del row
        return {"creature": {"keys": [key]}}

    def __init__(self, pool: ConnectionPool, settings: SettingsOwner) -> None:
        self._pool = pool
        self._settings = settings

    def get(self, spawn_id: int) -> Row | None:
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        return fetch_one(self._pool, f"SELECT * FROM {database}.creature_addon WHERE guid = %s", (spawn_id,))
