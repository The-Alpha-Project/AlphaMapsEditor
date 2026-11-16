#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of looking up what a number refers to, for the editor's lazy searches (step 4), read only.

    owner = ReferenceOwner(pool, settings)
    owner.search(kind, text, limit) -> list[Reference]   by id (a number) or by the words of its name
    owner.labels(kind, ids) -> {id: label}               the names shown beside the numbers in a panel
    KINDS                                                the kinds and their sources

Kinds and their sources (alpha-core's world database and alpha_dbc, by the names in the settings):
    quest            quest_template (entry, Title)
    gameobject_trap  gameobject_template where type = 6 (Trap) (entry, name)
    spell            Spell.dbc (ID, Name_enUS)
    spell_focus      SpellFocusObject.dbc (ID, Name_enUS)
    faction          FactionTemplate.dbc joined with Faction.dbc (the template's ID, the faction's Name_enUS)
    display          GameObjectDisplayInfo.dbc (ID, ModelName)
    lock             Lock.dbc, which has no names: one made up from its four slots, "Pick Lock 25, Open"
                     (LockType
                     names and the skill needed) or "Key: <item name>" (item_template)
    loot             gameobject_loot_template, which has no names: one made up from its items, "3 items: Linen
                     Cloth, ..."; searched by an item's name
    event            event_scripts, which has no names: its first comment ("" when none)
    page_text        page_text: its first words
The camera's cinematic (CinematicSequences.dbc) has no name and nothing to make one from: a plain number.
"""

from dataclasses import dataclass

from app.database.pool import ConnectionPool
from app.database.queries import fetch_all, quote_identifier
from app.settings.owner import SettingsOwner

WORLD_SETTING = "alpha_core.world_database"
DBC_SETTING = "alpha_core.dbc_database"
MAX_LIMIT = 50
LABEL_WORDS = 8  # of a page text or an event comment
KEY_LOCK = (
    1  # Lock.dbc Type: 1 an item (Index: the item), 2 a lock type (Index: LockType, Skill: the skill needed)
)
TYPE_LOCK = 2


@dataclass(frozen=True)
class Reference:
    id: int
    label: str


# kind -> (database setting, table, id column, name column, extra condition)
_NAMED = {
    "quest": (WORLD_SETTING, "quest_template", "entry", "Title", ""),
    "gameobject_trap": (WORLD_SETTING, "gameobject_template", "entry", "name", "type = 6"),
    "spell": (DBC_SETTING, "Spell", "ID", "Name_enUS", ""),
    "spell_focus": (DBC_SETTING, "SpellFocusObject", "ID", "Name_enUS", ""),
    "display": (DBC_SETTING, "GameObjectDisplayInfo", "ID", "ModelName", ""),
    "event": (WORLD_SETTING, "event_scripts", "id", "comments", ""),
    "page_text": (WORLD_SETTING, "page_text", "entry", "text", ""),
}
KINDS = (*_NAMED, "faction", "lock", "loot")


class ReferenceOwner:
    def __init__(self, pool: ConnectionPool, settings: SettingsOwner) -> None:
        self._pool = pool
        self._settings = settings

    def _db(self, setting: str) -> str:
        return quote_identifier(str(self._settings.get_value(setting)))

    def search(self, kind: str, text: str, limit: int = 20) -> list[Reference]:
        limit = max(1, min(limit, MAX_LIMIT))
        words = text.split()
        if kind not in KINDS:
            raise ValueError(f"no reference kind {kind!r}")
        if not words:
            return []
        if len(words) == 1 and words[0].isdigit():
            found = self.labels(kind, [int(words[0])])
            return [Reference(id, label) for id, label in found.items()]
        if kind == "lock":
            locks = self._locks(None)
            hits = [Reference(id, label) for id, label in locks.items() if _matches(label, words)]
            return hits[:limit]
        if kind == "loot":
            return self._loot_search(words, limit)
        if kind == "faction":
            sql, params = self._faction_sql("WHERE " + _like("fa.Name_enUS", words), limit, words)
        else:
            setting, table, id_column, name_column, extra = _NAMED[kind]
            condition = _like(name_column, words) + (f" AND {extra}" if extra else "")
            sql = (
                f"SELECT {id_column} AS id, MIN({name_column}) AS name FROM {self._db(setting)}.{table} "
                f"WHERE {condition} GROUP BY {id_column} "
                f"ORDER BY CHAR_LENGTH(MIN({name_column})), {id_column} "
                "LIMIT %s"
            )
            params = (*_patterns(words), limit)
        return [
            Reference(int(row["id"]), _short(kind, row["name"])) for row in fetch_all(self._pool, sql, params)
        ]

    def labels(self, kind: str, ids: list[int]) -> dict[int, str]:
        wanted = sorted({id for id in ids if id})
        if not wanted:
            return {}
        if kind == "lock":
            return self._locks(wanted)
        if kind == "loot":
            return self._loot_labels(wanted)
        marks = ", ".join(["%s"] * len(wanted))
        if kind == "faction":
            sql, params = self._faction_sql(f"WHERE f.ID IN ({marks})", len(wanted), [], wanted)
        elif kind in _NAMED:
            setting, table, id_column, name_column, extra = _NAMED[kind]
            condition = f"{id_column} IN ({marks})" + (f" AND {extra}" if extra else "")
            sql = (
                f"SELECT {id_column} AS id, MIN({name_column}) AS name FROM {self._db(setting)}.{table} "
                f"WHERE {condition} GROUP BY {id_column}"
            )
            params = tuple(wanted)
        else:
            raise ValueError(f"no reference kind {kind!r}")
        return {int(row["id"]): _short(kind, row["name"]) for row in fetch_all(self._pool, sql, params)}

    def _faction_sql(
        self, where: str, limit: int, words: list[str], ids: list[int] | None = None
    ) -> tuple[str, tuple[object, ...]]:
        dbc = self._db(DBC_SETTING)
        sql = (
            f"SELECT f.ID AS id, COALESCE(fa.Name_enUS, '') AS name FROM {dbc}.FactionTemplate AS f "
            f"LEFT JOIN {dbc}.Faction AS fa ON fa.ID = f.Faction {where} ORDER BY f.ID LIMIT %s"
        )
        return sql, (*(ids or []), *_patterns(words), limit)

    # Lock.dbc has no names: one is made from its slots.
    def _locks(self, ids: list[int] | None) -> dict[int, str]:
        dbc = self._db(DBC_SETTING)
        world = self._db(WORLD_SETTING)
        condition = f"WHERE l.ID IN ({', '.join(['%s'] * len(ids))})" if ids else ""
        rows = fetch_all(
            self._pool, f"SELECT * FROM {dbc}.Lock AS l {condition} ORDER BY l.ID", tuple(ids or ())
        )
        types = {
            int(r["ID"]): str(r["Name_enUS"])
            for r in fetch_all(self._pool, f"SELECT ID, Name_enUS FROM {dbc}.LockType")
        }
        items_wanted = {
            int(row[f"Index_{slot}"])
            for row in rows
            for slot in range(1, 5)
            if int(row[f"Type_{slot}"]) == KEY_LOCK
        }
        items: dict[int, str] = {}
        if items_wanted:
            marks = ", ".join(["%s"] * len(items_wanted))
            items = {
                int(r["entry"]): str(r["name"])
                for r in fetch_all(
                    self._pool,
                    f"SELECT entry, name FROM {world}.item_template WHERE entry IN ({marks})",
                    tuple(items_wanted),
                )
            }
        labels = {}
        for row in rows:
            parts = []
            for slot in range(1, 5):
                kind, index, skill = (int(row[f"{name}_{slot}"]) for name in ("Type", "Index", "Skill"))
                if kind == KEY_LOCK and index:
                    parts.append(f"Key: {items.get(index, f'item {index}')}")
                elif kind == TYPE_LOCK and index:
                    parts.append(f"{types.get(index, f'lock type {index}')}{f' {skill}' if skill else ''}")
            labels[int(row["ID"])] = ", ".join(parts) or "(empty lock)"
        return labels

    # gameobject_loot_template has no names: its items name it.
    def _loot_labels(self, ids: list[int]) -> dict[int, str]:
        world = self._db(WORLD_SETTING)
        marks = ", ".join(["%s"] * len(ids))
        rows = fetch_all(
            self._pool,
            f"SELECT l.entry AS id, COALESCE(i.name, CONCAT('item ', l.item)) AS name "
            f"FROM {world}.gameobject_loot_template AS l "
            f"LEFT JOIN {world}.item_template AS i ON i.entry = l.item "
            f"WHERE l.entry IN ({marks}) AND l.mincountOrRef > 0 "
            "ORDER BY l.entry, l.ChanceOrQuestChance DESC",
            tuple(ids),
        )
        items: dict[int, list[str]] = {}
        for row in rows:
            items.setdefault(int(row["id"]), []).append(str(row["name"]))
        return {
            id: f"{len(names)} item{'s' if len(names) != 1 else ''}: {', '.join(names[:3])}"
            + (", ..." if len(names) > 3 else "")
            for id, names in items.items()
        }

    def _loot_search(self, words: list[str], limit: int) -> list[Reference]:
        world = self._db(WORLD_SETTING)
        rows = fetch_all(
            self._pool,
            f"SELECT DISTINCT l.entry AS id FROM {world}.gameobject_loot_template AS l "
            f"JOIN {world}.item_template AS i ON i.entry = l.item WHERE {_like('i.name', words)} "
            "ORDER BY l.entry LIMIT %s",
            (*_patterns(words), limit),
        )
        labels = self._loot_labels([int(row["id"]) for row in rows])
        return [Reference(id, label) for id, label in labels.items()]


def _patterns(words: list[str]) -> list[str]:
    return [
        f"%{w.replace(chr(92), chr(92) * 2).replace('%', chr(92) + '%').replace('_', chr(92) + '_')}%"
        for w in words
    ]


def _like(column: str, words: list[str]) -> str:
    return " AND ".join(f"{column} LIKE %s" for _ in words)


def _matches(label: str, words: list[str]) -> bool:
    lower = label.lower()
    return all(word.lower() in lower for word in words)


def _short(kind: str, name: object) -> str:
    text = str(name or "")
    if kind in ("page_text", "event"):
        words = text.split()
        text = " ".join(words[:LABEL_WORDS]) + (" ..." if len(words) > LABEL_WORDS else "")
    return text
