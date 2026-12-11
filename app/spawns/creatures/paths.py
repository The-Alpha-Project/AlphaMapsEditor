#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The owners of NPC waypoint paths for editing (step 4, path nodes): creature_movement (a spawn's own
path, key its spawn id) and creature_movement_template (an entry's path, shared by every spawn of the entry
that walks waypoints without a path of its own; key the entry). Both InnoDB, primary key (key, point).

EditOwner contract (app/edits/service.py): one field, "points", the whole path as a list of nodes in
walking order, each [point, x, y, z, orientation, waittime, wander_distance, script_id]. `point` is the
node's identity on the page (its stored number, or a negative number for a node added on the page); a save
replaces the key's rows with the listed nodes numbered 1..n, every other column kept as listed. An empty
list removes the path. script_id may be {"emote": id} instead of a number: "play this emote at the point";
the save writes the point with the editor's own one-row emote script for it (waypoint_scripts.py
emote_script, made once in creature_movement_scripts, same transaction), so what is stored and logged is
always a script id.

    paths = CreaturePaths(settings)              EDIT_OWNER "creature_movement"
    templates = CreatureTemplatePaths(settings)  EDIT_OWNER "creature_movement_template"
    templates.users(entry) -> int                the spawns walking the entry's path (the save's confirmation)

creature_movement_special is never written (read only, like alpha-core's special paths).
"""

import math
from typing import Any

from app.database.pool import ConnectionPool
from app.database.queries import Row, Transaction, fetch_one, quote_identifier
from app.edits.sql import sql_literal, table_name
from app.settings.owner import SettingsOwner
from app.spawns.creatures.owner import WORLD_DATABASE_SETTING
from app.spawns.creatures.waypoint_scripts import MAX_EMOTE, emote_script
from app.spawns.creatures.waypoint_scripts import TABLE as SCRIPTS_TABLE

FIELD = "points"
COLUMNS = (
    "position_x",
    "position_y",
    "position_z",
    "orientation",
    "waittime",
    "wander_distance",
    "script_id",
)
MAX_NODES = 2000  # far above alpha-core's longest path; guards against a runaway page
UINT32 = 2**32 - 1
UINT24 = 2**24 - 1
DIGITS = 4  # floats compared and written at this many decimals (alpha-core's columns are FLOAT)

_ENTRY = """CASE WHEN s.spawn_entry1 <> 0 THEN s.spawn_entry1 WHEN s.spawn_entry2 <> 0 THEN s.spawn_entry2
                 WHEN s.spawn_entry3 <> 0 THEN s.spawn_entry3 ELSE s.spawn_entry4 END"""


class PathRefused(ValueError):
    """A path the owner does not accept."""


class CreaturePaths:
    EDIT_OWNER = "creature_movement"
    EDIT_KEY_COLUMN = "id"
    TABLE = "creature_movement"
    KIND = "keys"  # what the page reloads after a save: the spawn
    EDIT_KEY_OF: str | None = (
        "creature"  # a new spawn's path comes under its temporary key (app/edits/service.py)
    )

    def __init__(self, settings: SettingsOwner) -> None:
        self._settings = settings

    def _database(self) -> str:
        return str(self._settings.get_value(WORLD_DATABASE_SETTING))

    def _table(self) -> str:
        return f"{quote_identifier(self._database())}.{quote_identifier(self.TABLE)}"

    def edit_tables(self) -> list[tuple[str, str]]:
        return [(self._database(), self.TABLE), (self._database(), SCRIPTS_TABLE)]

    def log_table(self, column: str) -> tuple[str, str]:
        del column
        return self._database(), self.TABLE

    def edit_value(self, column: str, value: object) -> list[list[Any]]:
        if column != FIELD:
            raise PathRefused(f"{column} cannot be edited here")
        if not isinstance(value, list):
            raise PathRefused("a path is a list of nodes")
        if len(value) > MAX_NODES:
            raise PathRefused(f"a path has at most {MAX_NODES} nodes")
        return [_node(item) for item in value]

    def lock_row(self, tx: Transaction, key: int, columns: list[str]) -> Row | None:
        for column in columns:
            if column != FIELD:
                raise PathRefused(f"{column} cannot be edited here")
        listed = ", ".join(quote_identifier(column) for column in COLUMNS)
        key_column = quote_identifier(self.EDIT_KEY_COLUMN)
        rows = tx.fetch_all(
            f"SELECT point, {listed} FROM {self._table()} WHERE {key_column} = %s ORDER BY point FOR UPDATE",
            (key,),
        )
        nodes = [[int(row["point"]), *(row[column] for column in COLUMNS)] for row in rows]
        return {self.EDIT_KEY_COLUMN: key, FIELD: [_node(node) for node in nodes]}

    def check_row(self, tx: Transaction, key: int, values: dict[str, Any], current: Row) -> None:
        del tx, key, current
        points = [node[0] for node in values[FIELD]]
        if len(set(points)) != len(points):
            raise PathRefused("a node is listed twice")

    def update_row(self, tx: Transaction, key: int, values: dict[str, Any], current: Row) -> None:
        del current
        key_column = quote_identifier(self.EDIT_KEY_COLUMN)
        tx.execute(f"DELETE FROM {self._table()} WHERE {key_column} = %s", (key,))
        listed = ", ".join(quote_identifier(column) for column in COLUMNS)
        marks = ", ".join(["%s"] * (len(COLUMNS) + 2))
        emotes: dict[int, int] = {}
        for number, node in enumerate(values[FIELD], start=1):
            script = node[7]
            if isinstance(script, dict):
                emote = int(script["emote"])
                if emote not in emotes:
                    emotes[emote] = emote_script(tx, self._database(), emote)
                script = emotes[emote]
            tx.execute(
                f"INSERT INTO {self._table()} ({key_column}, point, {listed}) VALUES ({marks})",
                (key, number, *node[1:7], script),
            )

    def affects(self, key: int, row: Row) -> dict[str, dict[str, list[Any]]]:
        del row
        return {"creature_path": {self.KIND: [key]}}

    def patch_statements(self, rows: list[dict[str, Any]]) -> list[str]:
        lines = []
        for row in rows:
            table = table_name(row["database"], row["table"])
            key = row["key"][self.EDIT_KEY_COLUMN]
            column = f"`{self.EDIT_KEY_COLUMN}`"
            lines.append(f"DELETE FROM {table} WHERE {column} = {sql_literal(key)};")
            if row["value"]:
                values = ", ".join(
                    "(" + ", ".join(sql_literal(v) for v in (key, number, *node[1:])) + ")"
                    for number, node in enumerate(row["value"], start=1)
                )
                names = ", ".join(f"`{name}`" for name in COLUMNS)
                lines.append(f"INSERT INTO {table} ({column}, `point`, {names}) VALUES {values};")
            lines.append(f"  -- was: {len(row['was'])} nodes")
        return lines


class CreatureTemplatePaths(CreaturePaths):
    EDIT_OWNER = "creature_movement_template"
    EDIT_KEY_COLUMN = "entry"
    TABLE = "creature_movement_template"
    KIND = "entries"
    EDIT_KEY_OF = None  # keyed by the entry

    def __init__(self, pool: ConnectionPool, settings: SettingsOwner) -> None:
        super().__init__(settings)
        self._pool = pool

    def users(self, entry: int) -> int:
        """The spawns that walk the entry's path: waypoint movement (type 2), the entry as theirs, and no
        creature_movement path of their own (alpha-core's lookup: the spawn's own path first)."""
        database = quote_identifier(self._database())
        row = fetch_one(
            self._pool,
            f"SELECT COUNT(*) AS n FROM {database}.spawns_creatures AS s WHERE ({_ENTRY}) = %s "
            f"AND s.movement_type = 2 AND NOT EXISTS (SELECT 1 FROM {database}.creature_movement AS m "
            "WHERE m.id = s.spawn_id)",
            (entry,),
        )
        return 0 if row is None else int(row["n"])


def _node(item: object) -> list[Any]:
    """[point, x, y, z, orientation, waittime, wander_distance, script_id], checked and rounded."""
    if not isinstance(item, list) or len(item) != len(COLUMNS) + 1:
        raise PathRefused(f"a node is [point, {', '.join(COLUMNS)}]")
    point = item[0]
    if isinstance(point, bool) or not isinstance(point, int):
        raise PathRefused(f"a node's point is a whole number, not {point!r}")
    x, y, z, orientation = (_finite(name, value) for name, value in zip(COLUMNS[:4], item[1:5], strict=True))
    if not -1e5 <= x <= 1e5 or not -1e5 <= y <= 1e5 or not -1e5 <= z <= 1e5:
        raise PathRefused("a node lies outside the world")
    wait = _whole("waittime", item[5], UINT32)
    wander = _finite("wander_distance", item[6])
    if wander < 0:
        raise PathRefused("wander_distance is not negative")
    script = _script(item[7])
    return [point, x, y, z, orientation, wait, wander, script]


def _script(value: object) -> int | dict[str, int]:
    """A script id, or {"emote": id}: the editor's emote script for that emote (written by the save)."""
    if isinstance(value, dict):
        if set(value) != {"emote"}:
            raise PathRefused('a point\'s script is a number or {"emote": id}')
        emote = _whole("emote", value["emote"], MAX_EMOTE)
        if emote == 0:
            raise PathRefused("no emote: the script id is 0")
        return {"emote": emote}
    return _whole("script_id", value, UINT24)


def _finite(name: str, value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(float(value)):
        raise PathRefused(f"{name} is a finite number")
    return round(float(value), DIGITS)


def _whole(name: str, value: object, high: int) -> int:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not float(value).is_integer():
        raise PathRefused(f"{name} is a whole number")
    if not 0 <= int(value) <= high:
        raise PathRefused(f"{name} must lie within 0-{high}")
    return int(value)
