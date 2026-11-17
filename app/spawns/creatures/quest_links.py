#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of which quests an NPC entry starts and ends (creature_quest_starter,
creature_quest_finisher): read for the panel, edited as two lists as for game objects (EDIT_OWNER
"creature_quests"; app/spawns/gameobjects/quest_links.py QuestLinks).

    owner = CreatureQuestLinks(pool, settings)
    owner.quests(entry) -> (starts, ends)   QuestLink tuples, with quest_template's titles and ignored marks
"""

from app.database.pool import ConnectionPool
from app.database.queries import fetch_all, quote_identifier
from app.settings.owner import SettingsOwner
from app.spawns.creatures.owner import _QUESTS_SQL, WORLD_DATABASE_SETTING, QuestLink
from app.spawns.gameobjects.quest_links import QuestLinks

EDIT_OWNER = "creature_quests"
TABLES = {"starts": "creature_quest_starter", "ends": "creature_quest_finisher"}


class CreatureQuestLinks(QuestLinks):
    EDIT_OWNER = EDIT_OWNER

    def __init__(self, pool: ConnectionPool, settings: SettingsOwner) -> None:
        super().__init__(settings, TABLES, "creature")
        self._pool = pool

    def quests(self, entry: int) -> tuple[tuple[QuestLink, ...], tuple[QuestLink, ...]]:
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        found = [
            tuple(
                QuestLink(
                    quest=int(row["quest"]),
                    title=None if row["title"] is None else str(row["title"]),
                    ignored=bool(row["quest_ignored"]),
                )
                for row in fetch_all(self._pool, _QUESTS_SQL.format(db=database, table=table), (entry,))
            )
            for table in TABLES.values()
        ]
        return found[0], found[1]
