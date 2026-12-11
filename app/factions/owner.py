#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of faction templates (alpha_dbc.FactionTemplate, ChrRaces), read only: how an NPC reacts.

    owner = FactionOwner(pool, settings)
    owner.reactions() -> dict[int, str]   faction template id -> "hostile" | "neutral" | "friendly"
    reaction(template, races) -> str      the rule, on plain rows (tested without a database)

The editor has no player, so there is no one faction to judge by. The rule: alpha-core's own check
(ObjectManager._allegiance_status_checker, without reputation, which needs a player) from the NPC's
template to the faction template of every playable race (ChrRaces.FactionID):
    hostile    hostile to every playable race (most monsters)
    friendly   friendly to at least one playable race (towns' NPCs and guards of either side)
    neutral    the rest (neither: wildlife that does not attack, and the like)
A template id the table lacks is "neutral", as alpha-core treats a missing template. The tables are read once
and kept: alpha-core's dbc data does not change while the editor runs.
"""

import threading
from dataclasses import dataclass

from app.database.pool import ConnectionPool
from app.database.queries import Row, fetch_all, quote_identifier
from app.settings.owner import SettingsOwner

DBC_DATABASE_SETTING = "alpha_core.dbc_database"
HOSTILE, NEUTRAL, FRIENDLY = "hostile", "neutral", "friendly"


@dataclass(frozen=True)
class FactionTemplate:
    template_id: int
    faction: int
    faction_group: int
    friend_group: int
    enemy_group: int
    enemies: frozenset[int]
    friends: frozenset[int]


def _check(src: FactionTemplate, dst: FactionTemplate) -> str:
    """alpha-core's _allegiance_status_checker after its reputation part, in its order."""
    if dst.faction_group & src.enemy_group:
        return HOSTILE
    if dst.faction > 0 and dst.faction in src.enemies:
        return HOSTILE
    if dst.faction_group & src.friend_group:
        return FRIENDLY
    if dst.faction > 0 and dst.faction in src.friends:
        return FRIENDLY
    if dst.friend_group & src.faction_group:
        return FRIENDLY
    if src.faction > 0 and src.faction in dst.friends:
        return FRIENDLY
    return NEUTRAL


def reaction(template: FactionTemplate, races: list[FactionTemplate]) -> str:
    found = [_check(template, race) for race in races]
    if found and all(one == HOSTILE for one in found):
        return HOSTILE
    if FRIENDLY in found:
        return FRIENDLY
    return NEUTRAL


def template_of(row: Row) -> FactionTemplate:
    return FactionTemplate(
        template_id=int(row["ID"]),
        faction=int(row["Faction"]),
        faction_group=int(row["FactionGroup"]),
        friend_group=int(row["FriendGroup"]),
        enemy_group=int(row["EnemyGroup"]),
        enemies=frozenset(int(row[f"Enemies_{i}"]) for i in range(1, 5)) - {0},
        friends=frozenset(int(row[f"Friend_{i}"]) for i in range(1, 5)) - {0},
    )


class FactionOwner:
    def __init__(self, pool: ConnectionPool, settings: SettingsOwner) -> None:
        self._pool = pool
        self._settings = settings
        self._lock = threading.Lock()
        self._reactions: dict[int, str] | None = None

    def reactions(self) -> dict[int, str]:
        with self._lock:
            if self._reactions is not None:
                return self._reactions
        database = quote_identifier(str(self._settings.get_value(DBC_DATABASE_SETTING)))
        templates = {
            template.template_id: template
            for template in map(
                template_of, fetch_all(self._pool, f"SELECT * FROM {database}.FactionTemplate")
            )
        }
        race_ids = [
            int(row["FactionID"])
            for row in fetch_all(self._pool, f"SELECT FactionID FROM {database}.ChrRaces")
        ]
        races = [templates[race] for race in race_ids if race in templates]
        found = {template_id: reaction(template, races) for template_id, template in templates.items()}
        with self._lock:
            self._reactions = found
        return found
