#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Whole game object spawn rows for the GO spawn owner (step 4.5a): adding, deleting, and what refers to a
spawn.

A row's existence is the pseudo-column ROW_FIELD ("__exists") in an edit: False (no row), True (a row, as the
page knew it) or the row itself, {column: value} (a row to add, or as read back from the database).

    references_to(tx_or_pool, database, spawn_id) -> list[Reference]   what names this spawn by its id
    full_row(tx, database, spawn_id) -> Row | None                     every column, locked
    insert_row(tx, database, values) -> int                            the new spawn_id (auto_increment)
    delete_row(tx, database, spawn_id)

What refers to a game object spawn by its id in alpha-core
(game/world/managers/objects/script/ScriptHandler.py, ConditionChecker.py, ScriptManager.py; pools in
GameObjectSpawn.py):
    pool_gameobject.guid                                       MyISAM: a delete is refused
    gameobject_scripts.id                                      the spawn's own scripts (run when it is used)
    *_scripts with command 9 (respawn), 11 (open door), 12 (close door), 81 (despawn) or 82 (load) and
        datalong = the spawn, or target_type 12 (TARGET_T_GAMEOBJECT_WITH_GUID) and target_param1 = the spawn:
        event_scripts, generic_scripts, quest_start_scripts, quest_end_scripts, gameobject_scripts,
        creature_movement_scripts, creature_spells_scripts, creature_ai_scripts (InnoDB) and
        area_trigger_scripts (MyISAM: a delete is refused)
    conditions with type 50 (CONDITION_OBJECT_FIT_CONDITION) and value1 = the spawn
A delete with a reference in a MyISAM table is refused (that table cannot be part of the transaction, and the
reference would point at nothing); references in InnoDB tables are listed to the user before the delete, and
stay.
"""

from dataclasses import dataclass
from typing import Any, Protocol

from app.database.queries import Row, Transaction, quote_identifier

ROW_FIELD = "__exists"
SPAWN_COMMANDS = (9, 11, 12, 81, 82)
TARGET_GAMEOBJECT_WITH_GUID = 12
CONDITION_OBJECT_FIT_CONDITION = 50
SCRIPT_TABLES = (
    "event_scripts",
    "generic_scripts",
    "quest_start_scripts",
    "quest_end_scripts",
    "gameobject_scripts",
    "creature_movement_scripts",
    "creature_spells_scripts",
    "creature_ai_scripts",
    "area_trigger_scripts",
)
ROW_COLUMNS = (
    "spawn_entry",
    "spawn_map",
    "spawn_positionX",
    "spawn_positionY",
    "spawn_positionZ",
    "spawn_orientation",
    "spawn_rotation0",
    "spawn_rotation1",
    "spawn_rotation2",
    "spawn_rotation3",
    "spawn_spawntimemin",
    "spawn_spawntimemax",
    "spawn_animprogress",
    "spawn_state",
    "spawn_flags",
    "spawn_visibility_mod",
    "ignored",
)
REQUIRED_COLUMNS = (
    "spawn_entry",
    "spawn_map",
    "spawn_positionX",
    "spawn_positionY",
    "spawn_positionZ",
    "spawn_orientation",
)


@dataclass(frozen=True)
class Reference:
    table: str
    engine: str
    row: str  # what row: "id 4021, command 9" ...
    why: str  # what it does with the spawn


class Reader(Protocol):
    """A Transaction, or anything with fetch_all(sql, params)."""

    def fetch_all(self, sql: str, params: tuple[Any, ...] = ()) -> list[Row]: ...


def references_to(reader: Reader, database: str, spawn_id: int) -> list[Reference]:
    db = quote_identifier(database)
    engines = {
        str(row["name"]): str(row["engine"])
        for row in reader.fetch_all(
            "SELECT TABLE_NAME AS name, ENGINE AS engine FROM information_schema.TABLES "
            "WHERE TABLE_SCHEMA = %s",
            (database,),
        )
    }
    found: list[Reference] = []
    if "pool_gameobject" in engines:
        for row in reader.fetch_all(
            f"SELECT pool_entry, description FROM {db}.pool_gameobject WHERE guid = %s", (spawn_id,)
        ):
            found.append(
                Reference(
                    "pool_gameobject",
                    engines["pool_gameobject"],
                    f"pool {row['pool_entry']}",
                    f"pool member ({row['description']})",
                )
            )
    for table in SCRIPT_TABLES:
        if table not in engines:
            continue
        marks = ", ".join(["%s"] * len(SPAWN_COMMANDS))
        own = " OR id = %s" if table == "gameobject_scripts" else ""
        rows = reader.fetch_all(
            f"SELECT id, command, datalong, target_type, target_param1 FROM {db}.{quote_identifier(table)} "
            f"WHERE (command IN ({marks}) AND datalong = %s) "
            f"OR (target_type = %s AND target_param1 = %s){own}",
            (*SPAWN_COMMANDS, spawn_id, TARGET_GAMEOBJECT_WITH_GUID, spawn_id, *((spawn_id,) if own else ())),
        )
        for row in rows:
            if table == "gameobject_scripts" and int(row["id"]) == spawn_id:
                why = "its own script (run when it is used)"
            elif int(row["command"]) in SPAWN_COMMANDS and int(row["datalong"]) == spawn_id:
                why = f"command {row['command']} acts on it"
            else:
                why = f"command {row['command']} targets it"
            found.append(Reference(table, engines[table], f"id {row['id']}, command {row['command']}", why))
    if "conditions" in engines:
        for row in reader.fetch_all(
            f"SELECT condition_entry FROM {db}.conditions WHERE type = %s AND value1 = %s",
            (CONDITION_OBJECT_FIT_CONDITION, spawn_id),
        ):
            found.append(
                Reference(
                    "conditions",
                    engines["conditions"],
                    f"condition {row['condition_entry']}",
                    "checks this object",
                )
            )
    return found


def full_row(tx: Transaction, database: str, spawn_id: int) -> Row | None:
    listed = ", ".join(quote_identifier(c) for c in ("spawn_id", *ROW_COLUMNS))
    return tx.fetch_one(
        f"SELECT {listed} FROM {quote_identifier(database)}.spawns_gameobjects "
        "WHERE spawn_id = %s FOR UPDATE",
        (spawn_id,),
    )


def insert_row(tx: Transaction, database: str, values: dict[str, Any]) -> int:
    columns = [c for c in ROW_COLUMNS if c in values]
    tx.execute(
        f"INSERT INTO {quote_identifier(database)}.spawns_gameobjects "
        f"({', '.join(quote_identifier(c) for c in columns)}) VALUES ({', '.join(['%s'] * len(columns))})",
        tuple(values[c] for c in columns),
    )
    found = tx.fetch_one("SELECT LAST_INSERT_ID() AS id")
    assert found is not None
    return int(found["id"])


def delete_row(tx: Transaction, database: str, spawn_id: int) -> None:
    tx.execute(
        f"DELETE FROM {quote_identifier(database)}.spawns_gameobjects WHERE spawn_id = %s", (spawn_id,)
    )
