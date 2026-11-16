#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of which quests a game object entry starts and ends (gameobject_quest_starter and
gameobject_quest_finisher, both InnoDB, primary key (entry, quest)), for editing (step 4).

EditOwner contract (app/edits/service.py): EDIT_OWNER "gameobject_quests", key the entry, fields "starts" and
"ends", each value the sorted list of quest ids. A save deletes the quests no longer listed and inserts
the new
ones; each must exist in quest_template. Like a template change, it affects every spawn of the entry.
"""

from typing import Any

from app.database.queries import Row, Transaction, quote_identifier
from app.edits.sql import sql_literal, table_name
from app.settings.owner import SettingsOwner
from app.spawns.creatures.owner import WORLD_DATABASE_SETTING

EDIT_OWNER = "gameobject_quests"
TABLES = {"starts": "gameobject_quest_starter", "ends": "gameobject_quest_finisher"}
MAX_QUEST = 2**24 - 1


class QuestLinkRefused(ValueError):
    """A quest list the owner does not accept."""


class GameObjectQuestLinks:
    EDIT_KEY_COLUMN = "entry"

    def __init__(self, settings: SettingsOwner) -> None:
        self._settings = settings

    def _database(self) -> str:
        return str(self._settings.get_value(WORLD_DATABASE_SETTING))

    def edit_tables(self) -> list[tuple[str, str]]:
        return [(self._database(), table) for table in TABLES.values()]

    def log_table(self, column: str) -> tuple[str, str]:
        return self._database(), TABLES[column]

    def edit_value(self, column: str, value: object) -> list[int]:
        if column not in TABLES:
            raise QuestLinkRefused(f"{column} cannot be edited here")
        if not isinstance(value, list):
            raise QuestLinkRefused(f"{column} is a list of quests")
        quests = []
        for item in value:
            if isinstance(item, bool) or not isinstance(item, int) or not 0 < item <= MAX_QUEST:
                raise QuestLinkRefused(f"{column}: {item!r} is not a quest id")
            quests.append(item)
        return sorted(set(quests))

    def lock_row(self, tx: Transaction, entry: int, columns: list[str]) -> Row | None:
        database = quote_identifier(self._database())
        row: Row = {"entry": entry}
        for column in columns:
            if column not in TABLES:
                raise QuestLinkRefused(f"{column} cannot be edited here")
            found = tx.fetch_all(
                f"SELECT quest FROM {database}.{quote_identifier(TABLES[column])} WHERE entry = %s "
                "ORDER BY quest FOR UPDATE",
                (entry,),
            )
            row[column] = [int(r["quest"]) for r in found]
        return row

    def check_row(self, tx: Transaction, entry: int, values: dict[str, Any], current: Row) -> None:
        del entry
        database = quote_identifier(self._database())
        for column, quests in values.items():
            for quest in sorted(set(quests) - set(current[column])):
                if (
                    tx.fetch_one(f"SELECT entry FROM {database}.quest_template WHERE entry = %s", (quest,))
                    is None
                ):
                    raise QuestLinkRefused(f"quest_template has no quest {quest}")

    def update_row(self, tx: Transaction, entry: int, values: dict[str, Any], current: Row) -> None:
        database = quote_identifier(self._database())
        for column, quests in values.items():
            table = f"{database}.{quote_identifier(TABLES[column])}"
            for quest in sorted(set(current[column]) - set(quests)):
                tx.execute(f"DELETE FROM {table} WHERE entry = %s AND quest = %s", (entry, quest))
            for quest in sorted(set(quests) - set(current[column])):
                tx.execute(f"INSERT INTO {table} (entry, quest) VALUES (%s, %s)", (entry, quest))

    def affects(self, entry: int, row: Row) -> dict[str, dict[str, list[Any]]]:
        del row
        return {"gameobject": {"entries": [entry]}}

    def patch_statements(self, rows: list[dict[str, Any]]) -> list[str]:
        lines = []
        for row in rows:
            table = table_name(row["database"], row["table"])
            entry = row["key"]["entry"]
            gone = sorted(set(row["was"]) - set(row["value"]))
            new = sorted(set(row["value"]) - set(row["was"]))
            if gone:
                listed = ", ".join(sql_literal(q) for q in gone)
                lines.append(
                    f"DELETE FROM {table} WHERE `entry` = {sql_literal(entry)} AND `quest` IN ({listed});"
                )
            if new:
                values = ", ".join(f"({sql_literal(entry)}, {sql_literal(q)})" for q in new)
                lines.append(f"INSERT INTO {table} (`entry`, `quest`) VALUES {values};")
            lines.append(f"  -- was: {row['column']} {row['was']}")
        return lines
