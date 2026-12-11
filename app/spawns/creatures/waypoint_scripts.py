#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""What a path point's script does, and the emote scripts the path owners write (alpha_world
creature_movement_scripts, InnoDB, no primary key).

alpha-core (WaypointMovement.py) runs a point's script_id when the NPC arrives there, from
creature_movement_scripts (ScriptHandler SCRIPT_TYPE_CREATURE_MOVEMENT). Command 1 (EMOTE) plays the emote
in datalong (or one of datalong-datalong4 at random) and pauses the NPC's walk 6 seconds
(CreatureAI.player_interacted); it is skipped in combat. The scripts are read at alpha-core's start.

A script is "an emote" here when it is one row: command 1, no delay, only datalong set, no condition, the NPC
itself as target. Every other script is shown as it is and never changed.

    summaries(fetch, database, ids) -> {id: {"emote": int | None, "commands": int}}
        fetch(sql, params) -> rows: a pool's or a transaction's
    emote_script(tx, database, emote) -> script id   the editor's own one-row script for the emote: found by
        its comment, else made (the next free id); never changed or removed afterwards, so a path, its saved
        batch and its patch keep meaning the same
    WaypointScripts(pool, settings).summaries(ids)   GET /api/waypoint-scripts?ids=
"""

from collections.abc import Callable, Sequence
from typing import Any

from app.database.pool import ConnectionPool
from app.database.queries import Row, Transaction, fetch_all, quote_identifier
from app.settings.owner import SettingsOwner
from app.spawns.creatures.owner import WORLD_DATABASE_SETTING

TABLE = "creature_movement_scripts"
EMOTE_COMMAND = 1
PAUSE_SECONDS = 6  # CreatureAI.player_interacted(pause_seconds=6) in the EMOTE command
MAX_EMOTE = 1000  # Emotes.dbc ids are far below
MAX_IDS = 500
_MARK = "AlphaMapsEdit: emote {emote} at a path point"
_SIMPLE = (
    f"command = {EMOTE_COMMAND} AND delay = 0 AND datalong2 = 0 AND datalong3 = 0 AND datalong4 = 0 "
    "AND dataint = 0 AND condition_id = 0 AND target_type = 0"
)


def summaries(
    fetch: Callable[[str, tuple[object, ...]], Sequence[Row]], database: str, ids: list[int]
) -> dict[int, dict[str, Any]]:
    wanted = sorted({int(i) for i in ids if i})[:MAX_IDS]
    if not wanted:
        return {}
    marks = ", ".join(["%s"] * len(wanted))
    rows = fetch(
        f"SELECT id, COUNT(*) AS commands, SUM({_SIMPLE}) AS simple, MIN(datalong) AS emote "
        f"FROM {quote_identifier(database)}.{TABLE} WHERE id IN ({marks}) GROUP BY id",
        tuple(wanted),
    )
    found: dict[int, dict[str, Any]] = {}
    for row in rows:
        commands = int(row["commands"])
        simple = commands == 1 and int(row["simple"] or 0) == 1 and int(row["emote"]) > 0
        found[int(row["id"])] = {"emote": int(row["emote"]) if simple else None, "commands": commands}
    for missing in set(wanted) - set(found):
        found[missing] = {"emote": None, "commands": 0}
    return found


def emote_script(tx: Transaction, database: str, emote: int) -> int:
    table = f"{quote_identifier(database)}.{TABLE}"
    mark = _MARK.format(emote=emote)
    row = tx.fetch_one(f"SELECT MIN(id) AS id FROM {table} WHERE comments = %s AND {_SIMPLE}", (mark,))
    if row is not None and row["id"] is not None:
        return int(row["id"])
    top = tx.fetch_one(f"SELECT COALESCE(MAX(id), 0) AS id FROM {table} FOR UPDATE", ())
    script = (0 if top is None else int(top["id"])) + 1
    tx.execute(
        f"INSERT INTO {table} (id, delay, priority, command, datalong, comments) "
        "VALUES (%s, 0, 0, %s, %s, %s)",
        (script, EMOTE_COMMAND, emote, mark),
    )
    return script


class WaypointScripts:
    def __init__(self, pool: ConnectionPool, settings: SettingsOwner) -> None:
        self._pool = pool
        self._settings = settings

    def summaries(self, ids: list[int]) -> dict[int, dict[str, Any]]:
        database = str(self._settings.get_value(WORLD_DATABASE_SETTING))
        return summaries(lambda sql, params: fetch_all(self._pool, sql, params), database, ids)
