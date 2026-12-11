#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of quests for editing (the edit UI pass, step 5): alpha_world.quest_template (InnoDB, key
entry), only the visibility and reward columns in types.py, through app/edits/field_owner.py (EDIT_OWNER
"quest_template"). Quests are never created or deleted here, and their titles, texts and objectives are never
changed. alpha-core reads quests at start: a saved change shows after alpha-core restarts.

    quests = QuestTemplates(pool, settings)
    quests.detail(entry) -> dict | None    GET /api/quests/<entry>: {entry, title, ignored, fields: {group:
        [field]}, values: {column: value}, labels: {kind: {id: name}}, starters: [{kind, entry, name}],
        enders: [...]}   kind "npc" or "go": what starts and ends it (every spawn of them)
"""

from typing import Any

from app.database.pool import ConnectionPool
from app.database.queries import Row, fetch_all, fetch_one, quote_identifier
from app.edits.field_owner import FieldEditing
from app.quests.types import QUEST, REWARDS, REWARDS_MORE, SHOWN, SHOWN_MORE
from app.references.owner import ReferenceOwner
from app.settings.owner import SettingsOwner
from app.spawns.creatures.owner import WORLD_DATABASE_SETTING
from app.spawns.creatures.types import field_document

_GIVERS = """
SELECT 'npc' AS kind, l.entry AS entry, t.name AS name FROM {db}.creature_quest_{table} AS l
LEFT JOIN {db}.creature_template AS t ON t.entry = l.entry WHERE l.quest = %s
UNION ALL
SELECT 'go' AS kind, l.entry AS entry, t.name AS name FROM {db}.gameobject_quest_{table} AS l
LEFT JOIN {db}.gameobject_template AS t ON t.entry = l.entry WHERE l.quest = %s
ORDER BY kind DESC, entry
"""


class QuestTemplates(FieldEditing):
    EDIT_OWNER = "quest_template"
    EDIT_TABLE = "quest_template"
    EDIT_KEY_COLUMN = "entry"
    EDIT_FIELDS = QUEST

    def __init__(self, pool: ConnectionPool, settings: SettingsOwner, references: ReferenceOwner) -> None:
        self._pool = pool
        self._settings = settings
        self._references = references

    def affects(self, key: int, row: Row) -> dict[str, dict[str, list[Any]]]:
        del row
        return {"quest": {"entries": [key]}}

    def _db(self) -> str:
        return quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))

    def detail(self, entry: int) -> dict[str, Any] | None:
        columns = ", ".join(quote_identifier(f.column) for f in QUEST)
        row = fetch_one(
            self._pool,
            f"SELECT entry, Title, ignored, {columns} FROM {self._db()}.quest_template WHERE entry = %s",
            (entry,),
        )
        if row is None:
            return None
        values = {f.column: int(row[f.column]) for f in QUEST}
        return {
            "entry": entry,
            "title": "" if row["Title"] is None else str(row["Title"]),
            "ignored": bool(row["ignored"]),
            "fields": {
                "shown": [field_document(f) for f in SHOWN],
                "shown_more": [field_document(f) for f in SHOWN_MORE],
                "rewards": [field_document(f) for f in REWARDS],
                "rewards_more": [field_document(f) for f in REWARDS_MORE],
            },
            "values": values,
            "labels": self._labels(values),
            "starters": self._givers(entry, "starter"),
            "enders": self._givers(entry, "finisher"),
        }

    def _labels(self, values: dict[str, int]) -> dict[str, dict[str, str]]:
        wanted: dict[str, set[int]] = {}
        for f in QUEST:
            value = values[f.column]
            if f.widget == "reference" and f.reference and value != 0:
                wanted.setdefault(f.reference, set()).add(abs(value))
        return {
            kind: {str(id): label for id, label in self._references.labels(kind, sorted(ids)).items()}
            for kind, ids in wanted.items()
        }

    def _givers(self, entry: int, table: str) -> list[dict[str, Any]]:
        rows = fetch_all(self._pool, _GIVERS.format(db=self._db(), table=table), (entry, entry))
        return [
            {
                "kind": str(r["kind"]),
                "entry": int(r["entry"]),
                "name": "" if r["name"] is None else str(r["name"]),
            }
            for r in rows
        ]
