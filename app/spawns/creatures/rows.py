#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Whole NPC spawn rows (edit UI step 3): what a new spawn must have, and what refers to a spawn by its id,
for the delete dialog and the delete's own check. Adding and deleting the row itself is the field mixin's
(app/edits/field_owner.py, ROW_FIELD); the spawn owner (owner.py) says which columns and what refuses a
delete.

    references_to(reader, database, spawn_id) -> list[Reference]  what names this spawn by its id
    blocking(references) -> list[Reference]                        those that refuse a delete

What refers to an NPC spawn by its id in alpha-core (WorldDatabaseManager.py; script/ScriptManager.py,
ConditionChecker.py):
    pool_creature.guid                        MyISAM: a delete is refused (ignore the spawn instead)
    creature_groups.leader_guid, member_guid  a formation: a delete is refused (the group would lead or
                                              follow a spawn that is not there); the editor does not edit
                                              formations yet
    creature_addon.guid, creature_movement.id the spawn's own look and path: deleted with it (by their owners,
                                              in the same save: web/inspector/spawn_inspector.js)
    npc_gossip.npc_guid                       its gossip text: listed, stays (read only by guid)
    *_scripts with target_type 9 (TARGET_T_CREATURE_WITH_GUID) and target_param1 = the spawn: listed, stay
    conditions with type 52 (CONDITION_DB_GUID) and the spawn in value1-4: listed, stay (the id may as well be
        a game object's: the two id ranges overlap)
"""

from collections.abc import Callable

from app.database.queries import Row, quote_identifier
from app.spawns.gameobjects.rows import SCRIPT_TABLES, Reader, Reference

TARGET_CREATURE_WITH_GUID = 9
CONDITION_DB_GUID = 52
REQUIRED_COLUMNS = ("spawn_entry1", "map", "position_x", "position_y", "position_z", "orientation")
FORMATION = "creature_groups"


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
    for table, sql, params, describe in _QUERIES:
        if table == "*_scripts":
            for script in (name for name in SCRIPT_TABLES if name in engines):
                for row in reader.fetch_all(
                    sql.format(db=db, table=quote_identifier(script)), params(spawn_id)
                ):
                    found.append(Reference(script, engines[script], *describe(row, spawn_id)))
        elif table in engines:
            for row in reader.fetch_all(sql.format(db=db), params(spawn_id)):
                found.append(Reference(table, engines[table], *describe(row, spawn_id)))
    return found


def _formation(row: Row, spawn_id: int) -> tuple[str, str]:
    if int(row["leader_guid"]) == spawn_id and int(row["member_guid"]) != spawn_id:
        return f"member {row['member_guid']}", "leads a formation"
    return f"leader {row['leader_guid']}", "walks in a formation"


# (table, query, its parameters, (row, spawn id) -> (which row, what it does with the spawn))
_QUERIES: tuple[
    tuple[str, str, Callable[[int], tuple[int, ...]], Callable[[Row, int], tuple[str, str]]], ...
] = (
    (
        "pool_creature",
        "SELECT pool_entry, description FROM {db}.pool_creature WHERE guid = %s",
        lambda spawn: (spawn,),
        lambda row, _: (f"pool {row['pool_entry']}", f"pool member ({row['description']})"),
    ),
    (
        FORMATION,
        "SELECT leader_guid, member_guid FROM {db}.creature_groups "
        "WHERE leader_guid = %s OR member_guid = %s",
        lambda spawn: (spawn, spawn),
        _formation,
    ),
    (
        "npc_gossip",
        "SELECT textid FROM {db}.npc_gossip WHERE npc_guid = %s",
        lambda spawn: (spawn,),
        lambda row, _: (f"text {row['textid']}", "its gossip text"),
    ),
    (
        "*_scripts",
        "SELECT id, command FROM {db}.{table} WHERE target_type = %s AND target_param1 = %s",
        lambda spawn: (TARGET_CREATURE_WITH_GUID, spawn),
        lambda row, _: (f"id {row['id']}, command {row['command']}", "targets it"),
    ),
    (
        "conditions",
        "SELECT condition_entry FROM {db}.conditions "
        "WHERE type = %s AND %s IN (value1, value2, value3, value4)",
        lambda spawn: (CONDITION_DB_GUID, spawn),
        lambda row, _: (f"condition {row['condition_entry']}", "checks a spawn with this id"),
    ),
)


def blocking(references: list[Reference]) -> list[Reference]:
    """The references that refuse a delete: a MyISAM table (no part in the transaction) or a formation."""
    return [r for r in references if r.engine.lower() != "innodb" or r.table == FORMATION]
