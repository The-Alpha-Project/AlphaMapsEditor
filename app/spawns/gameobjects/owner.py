#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of game object spawns (alpha_world.spawns_gameobjects), read only.

    owner = GameObjectSpawns(server_pool, settings)
    owner.in_tile(map_id, row, col) -> list[GameObjectSpawn]
    owner.overview(map_id) -> list[MapPoint]   every spawn of the map (None: of every map) as a point
    owner.quests(entry) -> (starts, ends)       the QuestLinks of a template (the minimap's quest list)
    owner.new_detail(entry, map_id, temp_id) -> GameObjectDetail | None
        a spawn not saved yet: its template and quests, the spawn columns at NEW_SPAWN_DEFAULTS (the page's
        draft holds the rest; step 4.5a)
    owner.references(spawn_id) -> [Reference]
        what names the spawn by its id (rows.py), for the delete dialog
    owner.detail(spawn_id) -> GameObjectDetail | None
        every column of the spawn and its template, the quests it starts and ends and its pools (GO inspector)

Editing (step 4.3; through app/edits/service.py only, inside its transaction; the EditOwner contract there):
    EDIT_OWNER "gameobject", key the spawn id; edit_value(column, value) -> the value as stored, or raises
    EditRefused (EDITABLE_COLUMNS only); lock_row (SELECT ... FOR UPDATE); check_row (rules across columns
    and tables); update_row; affects (the spawn and its tiles, before and after); patch_statements.
    Adding and deleting (step 4.5a, app/spawns/gameobjects/rows.py): the pseudo-column ROW_FIELD, False -> a
    row {column: value} for a new spawn (its key a temporary negative id; the database gives the real one),
    True -> False to delete one (refused while a MyISAM table refers to it: references_to).

Queried per map and filtered on x/y without an index, like the creatures.

Rotation as alpha-core sends GAMEOBJECT_ROTATION (GameObjectManager.py):
spawn_rotation0 and 1 as they are, and 2 and 3 from the orientation
(sin and cos of half of it) when both are 0. The client turns the object by
that quaternion and scales it by the template's size
(GameObject_C.cpp: CGGameObject_C::UpdateMatrix).
"""

import math
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from app.database.pool import ConnectionPool
from app.database.queries import Row, Transaction, fetch_all, fetch_one, quote_identifier
from app.edits.sql import sql_literal, table_name, update_statements
from app.settings.owner import SettingsOwner
from app.spawns.creatures.owner import WORLD_DATABASE_SETTING, QuestLink
from app.spawns.gameobjects.rows import (
    REQUIRED_COLUMNS,
    ROW_COLUMNS,
    ROW_FIELD,
    Reader,
    Reference,
    delete_row,
    full_row,
    insert_row,
    references_to,
)
from app.spawns.gameobjects.types import map_group
from app.spawns.overview import MapPoint, quest_bits, quest_entries
from app.spawns.tiles import tile_bounds
from libs.wdt.geometry import tile_of

_SQL = """
SELECT s.spawn_id, s.spawn_entry, s.spawn_positionX, s.spawn_positionY, s.spawn_positionZ,
       s.spawn_orientation, s.spawn_rotation0, s.spawn_rotation1, s.spawn_rotation2, s.spawn_rotation3,
       s.spawn_state, s.ignored,
       t.entry, t.type, t.displayId, t.name, t.size
FROM {db}.spawns_gameobjects AS s
LEFT JOIN {db}.gameobject_template AS t ON t.entry = s.spawn_entry
WHERE s.spawn_map = %s
  AND s.spawn_positionX > %s AND s.spawn_positionX <= %s
  AND s.spawn_positionY > %s AND s.spawn_positionY <= %s
ORDER BY s.spawn_id
"""

_OVERVIEW_SQL = """
SELECT s.spawn_id, s.spawn_map, s.spawn_positionX, s.spawn_positionY, s.spawn_positionZ, s.ignored,
       t.entry, t.type, t.name, t.data1, t.data8
FROM {db}.spawns_gameobjects AS s
LEFT JOIN {db}.gameobject_template AS t ON t.entry = s.spawn_entry
{where}
ORDER BY s.spawn_id
"""


_DETAIL_SQL = """
SELECT s.spawn_id, s.spawn_entry, s.spawn_map, s.spawn_positionX, s.spawn_positionY, s.spawn_positionZ,
       s.spawn_orientation, s.spawn_rotation0, s.spawn_rotation1, s.spawn_rotation2, s.spawn_rotation3,
       s.spawn_spawntimemin, s.spawn_spawntimemax, s.spawn_animprogress, s.spawn_state, s.spawn_flags,
       s.spawn_visibility_mod, s.ignored,
       t.entry, t.type, t.displayId, t.name, t.faction, t.flags, t.size,
       t.data0, t.data1, t.data2, t.data3, t.data4, t.data5, t.data6, t.data7, t.data8, t.data9,
       t.mingold, t.maxgold, t.script_name
FROM {db}.spawns_gameobjects AS s
LEFT JOIN {db}.gameobject_template AS t ON t.entry = s.spawn_entry
WHERE s.spawn_id = %s
"""

# gameobject_quest_starter / gameobject_quest_finisher: which quests a game object entry starts and ends.
_QUESTS_SQL = """
SELECT r.quest, q.Title AS title, q.ignored AS quest_ignored
FROM {db}.{table} AS r
LEFT JOIN {db}.quest_template AS q ON q.entry = r.quest
WHERE r.entry = %s
ORDER BY r.quest
"""

# A spawn is in a pool by its guid (pool_gameobject) or by its entry (pool_gameobject_template).
_POOLS_SQL = """
SELECT 'spawn' AS kind, pool_entry, chance, description, flags
FROM {db}.pool_gameobject WHERE guid = %s
UNION ALL
SELECT 'entry' AS kind, pool_entry, chance, description, flags
FROM {db}.pool_gameobject_template WHERE id = %s
"""


@dataclass(frozen=True)
class PoolLink:
    kind: str  # "spawn" (pool_gameobject, by spawn id) or "entry" (pool_gameobject_template)
    pool: int
    chance: float
    description: str
    flags: int


@dataclass(frozen=True)
class GameObjectTemplate:
    entry: int
    type: int
    display_id: int
    name: str
    faction: int
    flags: int
    size: float
    data: tuple[int, ...]  # data0..data9
    min_gold: int
    max_gold: int
    script_name: str


@dataclass(frozen=True)
class GameObjectDetail:
    spawn_id: int
    entry: int
    map_id: int
    position: tuple[float, float, float]
    orientation: float
    rotation_columns: tuple[float, float, float, float]  # spawn_rotation0..3 as stored
    rotation: tuple[float, float, float, float]  # as alpha-core sends it (sent_rotation)
    respawn_min: int  # spawn_spawntimemin, seconds
    respawn_max: int
    anim_progress: int
    state: int
    spawn_flags: int
    visibility_mod: float | None
    ignored: bool
    template: GameObjectTemplate | None  # None when gameobject_template lacks the entry
    starts: tuple[QuestLink, ...]
    ends: tuple[QuestLink, ...]
    pools: tuple[PoolLink, ...]


@dataclass(frozen=True)
class GameObjectSpawn:
    spawn_id: int
    entry: int  # spawn_entry, even when its template is missing
    exists: bool  # the template exists
    name: str
    type: int
    position: tuple[float, float, float]  # world axes
    orientation: float
    rotation: tuple[float, float, float, float]  # quaternion x, y, z, w in world axes
    display_id: int | None
    scale: float
    state: int
    ignored: bool
    stored_rotation: tuple[float, float, float, float] = (0.0, 0.0, 0.0, 0.0)  # spawn_rotation0..3 as stored


# A new spawn's columns before it is placed: the most common values of alpha-core's spawns (2026-11-16:
# respawn 300 s for 9 198 of 23 839 spawns not ignored, anim progress 100, state 1 Ready, flags 0,
# visibility 0).
NEW_SPAWN_DEFAULTS: dict[str, Any] = {
    "spawn_spawntimemin": 300,
    "spawn_spawntimemax": 300,
    "spawn_animprogress": 100,
    "spawn_state": 1,
    "spawn_flags": 0,
    "spawn_visibility_mod": 0.0,
    "ignored": 0,
    "spawn_rotation0": 0.0,
    "spawn_rotation1": 0.0,
    "spawn_rotation2": 0.0,
    "spawn_rotation3": 0.0,
}


class EditRefused(ValueError):
    """An edit the owner does not accept: unknown field, wrong type or out of range."""


EDIT_OWNER = "gameobject"
SPAWN_FLAGS_FOR_GAMEOBJECTS = 0x0F  # ObjectSpawnFlags 0x10-0x40 are for creatures only
SPAWN_STATES = (0, 1, 2)
FLOAT_COLUMNS = (
    "spawn_positionX",
    "spawn_positionY",
    "spawn_positionZ",
    "spawn_orientation",
    "spawn_rotation0",
    "spawn_rotation1",
    "spawn_rotation2",
    "spawn_rotation3",
)
COORDINATE_LIMIT = 20000.0  # yards; every 0.5.3 map lies within 17 066 of its centre
VISIBILITY_LIMIT = 10000.0  # yards
ROTATION_LIMIT = 1.0
ORIENTATION_LIMIT = 4 * math.pi
RESPAWN_LIMIT = 2**31 - 1
EDITABLE_COLUMNS = (
    "spawn_animprogress",
    "spawn_visibility_mod",
    *FLOAT_COLUMNS,
    "spawn_spawntimemin",
    "spawn_spawntimemax",
    "spawn_state",
    "spawn_flags",
    "ignored",
    "spawn_entry",
)

# Whole-number columns: what is accepted, and the rule said when not.
_INT_RULES: dict[str, tuple[Callable[[int], bool], str]] = {
    "ignored": (lambda n: n in (0, 1), "0 or 1"),
    "spawn_state": (lambda n: n in SPAWN_STATES, "0, 1 or 2"),
    "spawn_flags": (
        lambda n: n >= 0 and not n & ~SPAWN_FLAGS_FOR_GAMEOBJECTS,
        "only Active, Disabled, Random and Dynamic respawn (0x0F)",
    ),
    "spawn_spawntimemin": (lambda n: abs(n) <= RESPAWN_LIMIT, "out of range"),
    "spawn_spawntimemax": (lambda n: abs(n) <= RESPAWN_LIMIT, "out of range"),
    "spawn_entry": (lambda n: 0 < n < 2**24, "a gameobject_template entry"),
    "spawn_animprogress": (lambda n: 0 <= n <= 255, "0-255"),
}

_LOCK_SQL = (
    "SELECT spawn_map, spawn_positionX, spawn_positionY, {columns} FROM {db}.spawns_gameobjects "
    "WHERE spawn_id = %s FOR UPDATE"
)
_TEMPLATE_EXISTS_SQL = "SELECT entry FROM {db}.gameobject_template WHERE entry = %s"


class GameObjectSpawns:
    EDIT_KEY_COLUMN = "spawn_id"

    def __init__(self, pool: ConnectionPool, settings: SettingsOwner) -> None:
        self._pool = pool
        self._settings = settings

    def in_tile(self, map_id: int, row: int, col: int) -> list[GameObjectSpawn]:
        bounds = tile_bounds(row, col)
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        rows = fetch_all(
            self._pool,
            _SQL.format(db=database),
            (map_id, bounds.x_min, bounds.x_max, bounds.y_min, bounds.y_max),
        )
        return [_spawn(row) for row in rows]

    def overview(self, map_id: int | None) -> list[MapPoint]:
        """Every spawn of a map as a point (the minimap), or of every map with None (the search)."""
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        where, params = ("WHERE s.spawn_map = %s", (map_id,)) if map_id is not None else ("", ())
        rows = fetch_all(self._pool, _OVERVIEW_SQL.format(db=database, where=where), params)
        starts, ends = quest_entries(
            self._pool, database, "gameobject_quest_starter", "gameobject_quest_finisher"
        )
        points = []
        for row in rows:
            entry = None if row["entry"] is None else int(row["entry"])
            quests = quest_bits(entry, starts, ends)
            group = (
                None
                if row["type"] is None
                else map_group(int(row["type"]), int(row["data1"] or 0), int(row["data8"] or 0), quests != 0)
            )
            points.append(
                MapPoint(
                    spawn_id=int(row["spawn_id"]),
                    entry=entry,
                    name=str(row["name"] or ""),
                    subname="",
                    x=float(row["spawn_positionX"]),
                    y=float(row["spawn_positionY"]),
                    z=float(row["spawn_positionZ"]),
                    ignored=bool(row["ignored"]),
                    quests=quests,
                    group=group,
                    map_id=int(row["spawn_map"]),
                )
            )
        return points

    def quests(self, entry: int) -> tuple[tuple[QuestLink, ...], tuple[QuestLink, ...]]:
        """The quests a template starts and ends, read only."""
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        found = [
            tuple(
                _quest(row)
                for row in fetch_all(
                    self._pool, _QUESTS_SQL.format(db=database, table=quote_identifier(table)), (entry,)
                )
            )
            for table in ("gameobject_quest_starter", "gameobject_quest_finisher")
        ]
        return found[0], found[1]

    def detail(self, spawn_id: int) -> GameObjectDetail | None:
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        row = fetch_one(self._pool, _DETAIL_SQL.format(db=database), (spawn_id,))
        if row is None:
            return None
        entry = int(row["spawn_entry"])
        quests = {
            table: fetch_all(
                self._pool, _QUESTS_SQL.format(db=database, table=quote_identifier(table)), (entry,)
            )
            for table in ("gameobject_quest_starter", "gameobject_quest_finisher")
        }
        pools = fetch_all(self._pool, _POOLS_SQL.format(db=database), (spawn_id, entry))
        return _detail(row, quests["gameobject_quest_starter"], quests["gameobject_quest_finisher"], pools)

    def new_detail(self, entry: int, map_id: int, temp_id: int) -> GameObjectDetail | None:
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        template = fetch_one(
            self._pool,
            f"SELECT entry, type, displayId, name, faction, flags, size, data0, data1, data2, data3, data4, "
            f"data5, data6, data7, data8, data9, mingold, maxgold, script_name "
            f"FROM {database}.gameobject_template "
            "WHERE entry = %s",
            (entry,),
        )
        if template is None:
            return None
        row: Row = {
            **template,
            **NEW_SPAWN_DEFAULTS,
            "spawn_id": temp_id,
            "spawn_entry": entry,
            "spawn_map": map_id,
            "spawn_positionX": 0.0,
            "spawn_positionY": 0.0,
            "spawn_positionZ": 0.0,
            "spawn_orientation": 0.0,
        }
        quests = {
            table: fetch_all(
                self._pool, _QUESTS_SQL.format(db=database, table=quote_identifier(table)), (entry,)
            )
            for table in ("gameobject_quest_starter", "gameobject_quest_finisher")
        }
        return _detail(row, quests["gameobject_quest_starter"], quests["gameobject_quest_finisher"], [])

    def references(self, spawn_id: int) -> list[Reference]:
        pool = self._pool

        class _PoolReader:
            def fetch_all(self, sql: str, params: tuple[Any, ...] = ()) -> list[Row]:
                return fetch_all(pool, sql, params)

        return self.references_to(_PoolReader(), spawn_id)

    # --- Editing --------------------------------------------------------------------------

    def edit_tables(self) -> list[tuple[str, str]]:
        return [(str(self._settings.get_value(WORLD_DATABASE_SETTING)), "spawns_gameobjects")]

    def log_table(self, column: str) -> tuple[str, str]:
        return self.edit_tables()[0]

    def edit_value(self, column: str, value: object) -> int | float | bool | dict[str, Any] | None:
        """The value as it is stored, for the draft's and the database's values alike."""
        if column == ROW_FIELD:
            return self._row_value(value)
        if column not in EDITABLE_COLUMNS:
            raise EditRefused(f"{column} cannot be edited here")
        if column == "spawn_visibility_mod":  # nullable; alpha-core does not read it
            if value is None:
                return None
            number = float(_number(column, value, float))
            if not math.isfinite(number) or not 0 <= number <= VISIBILITY_LIMIT:
                raise EditRefused(f"{column} must lie within 0-{VISIBILITY_LIMIT:g}")
            return number
        if column in FLOAT_COLUMNS:
            number = float(_number(column, value, float))
            limit = (
                COORDINATE_LIMIT
                if column.startswith("spawn_position")
                else ORIENTATION_LIMIT
                if column == "spawn_orientation"
                else ROTATION_LIMIT
            )
            if not math.isfinite(number) or abs(number) > limit:
                raise EditRefused(f"{column} must lie within ±{limit:g}")
            return number
        number = int(_number(column, value, int))
        accepted, rule = _INT_RULES[column]
        if not accepted(number):
            raise EditRefused(f"{column}: {rule}")
        return number

    def _row_value(self, value: object) -> bool | dict[str, Any]:
        """A row's existence: False, True, or the row itself with every column checked."""
        if isinstance(value, bool):
            return value
        if not isinstance(value, dict):
            raise EditRefused(f"{ROW_FIELD} is a row or true/false")
        row: dict[str, Any] = {}
        for column, item in value.items():
            if column == "spawn_id":
                row[column] = int(item)
            elif column == "spawn_map":
                if isinstance(item, bool) or not isinstance(item, int) or not 0 <= item < 2**16:
                    raise EditRefused("spawn_map is a map id")
                row[column] = item
            elif column in ROW_COLUMNS:
                row[column] = self.edit_value(column, item)
            else:
                raise EditRefused(f"a spawn has no column {column}")
        return row

    def references_to(self, reader: Reader, spawn_id: int) -> list[Reference]:
        return references_to(reader, str(self._settings.get_value(WORLD_DATABASE_SETTING)), spawn_id)

    def lock_row(self, tx: Transaction, spawn_id: int, columns: list[str]) -> Row | None:
        if ROW_FIELD in columns:
            if len(columns) > 1:
                raise EditRefused(f"{ROW_FIELD} goes alone: a new row carries its columns")
            if spawn_id < 0:  # a temporary id: the row is not there yet
                return {ROW_FIELD: False}
            found = full_row(tx, str(self._settings.get_value(WORLD_DATABASE_SETTING)), spawn_id)
            return None if found is None else {**found, ROW_FIELD: dict(found)}
        if spawn_id < 0:
            raise EditRefused("a spawn not saved yet is edited with its row")
        for column in columns:
            if column not in EDITABLE_COLUMNS:
                raise EditRefused(f"{column} cannot be edited here")
        respawn = ("spawn_spawntimemin", "spawn_spawntimemax")
        if any(column in respawn for column in columns):  # both, for the min <= max check
            columns = list(dict.fromkeys([*columns, *respawn]))
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        listed = ", ".join(quote_identifier(column) for column in columns)
        return tx.fetch_one(_LOCK_SQL.format(db=database, columns=listed), (spawn_id,))

    def check_row(self, tx: Transaction, spawn_id: int, values: dict[str, Any], current: Row) -> None:
        if ROW_FIELD in values:
            self._check_existence(tx, spawn_id, values[ROW_FIELD])
            return
        if "spawn_entry" in values:
            database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
            if tx.fetch_one(_TEMPLATE_EXISTS_SQL.format(db=database), (values["spawn_entry"],)) is None:
                raise EditRefused(f"gameobject_template has no entry {values['spawn_entry']}")
        if "spawn_spawntimemin" in values or "spawn_spawntimemax" in values:
            low = (
                values["spawn_spawntimemin"]
                if "spawn_spawntimemin" in values
                else current["spawn_spawntimemin"]
            )
            high = (
                values["spawn_spawntimemax"]
                if "spawn_spawntimemax" in values
                else current["spawn_spawntimemax"]
            )
            if int(low) > int(high):
                raise EditRefused("spawntimemin is above spawntimemax")

    def _check_existence(self, tx: Transaction, spawn_id: int, wanted: object) -> None:
        if isinstance(wanted, dict):
            if spawn_id >= 0:
                raise EditRefused("a new spawn has a temporary (negative) id")
            missing = [column for column in REQUIRED_COLUMNS if column not in wanted]
            if missing:
                raise EditRefused(f"a new spawn needs {', '.join(missing)}")
            self.check_row(tx, spawn_id, {k: v for k, v in wanted.items() if k != "spawn_map"}, wanted)
        elif wanted is False:
            refused = [r for r in self.references_to(tx, spawn_id) if r.engine.lower() != "innodb"]
            if refused:
                listed = "; ".join(f"{r.table} ({r.engine}) {r.row}: {r.why}" for r in refused)
                raise EditRefused(
                    f"spawn {spawn_id} cannot be deleted: {listed}. Those tables cannot take part in "
                    "the transaction; ignore the spawn instead"
                )
        else:
            raise EditRefused(f"{ROW_FIELD}: a new row, or false to delete")

    def update_row(self, tx: Transaction, spawn_id: int, values: dict[str, Any], current: Row) -> int | None:
        """Writes the row; answers the new spawn id when a row was added."""
        if ROW_FIELD in values:
            database_name = str(self._settings.get_value(WORLD_DATABASE_SETTING))
            if isinstance(values[ROW_FIELD], dict):
                return insert_row(tx, database_name, values[ROW_FIELD])
            delete_row(tx, database_name, spawn_id)
            return None
        del current
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        assignments = ", ".join(f"{quote_identifier(column)} = %s" for column in values)
        tx.execute(
            f"UPDATE {database}.spawns_gameobjects SET {assignments} WHERE spawn_id = %s",
            (*values.values(), spawn_id),
        )
        return None

    def affects(self, spawn_id: int, row: Row) -> dict[str, dict[str, list[Any]]]:
        """The spawn, and the tile it stands in (asked before and after a save: a move touches both)."""
        if "spawn_positionX" not in row:  # a row not there (not added yet, or deleted)
            return {}
        tile_row, tile_col = tile_of(float(row["spawn_positionX"]), float(row["spawn_positionY"]))
        return {EDIT_OWNER: {"keys": [spawn_id], "tiles": [[int(row["spawn_map"]), tile_row, tile_col]]}}

    def patch_statements(self, rows: list[dict[str, Any]]) -> list[str]:
        """UPDATEs by spawn id; an added row as an INSERT, a deleted one as a DELETE (and back, reversed)."""
        lines = update_statements([row for row in rows if row["column"] != ROW_FIELD])
        for row in rows:
            if row["column"] != ROW_FIELD:
                continue
            table = table_name(row["database"], row["table"])
            if isinstance(row["value"], dict):
                columns = list(row["value"])
                lines.append(
                    f"INSERT INTO {table} ({', '.join(f'`{c}`' for c in columns)}) VALUES "
                    f"({', '.join(sql_literal(row['value'][c]) for c in columns)});"
                )
            elif isinstance(row["was"], dict):
                lines.append(f"DELETE FROM {table} WHERE `spawn_id` = {sql_literal(row['was']['spawn_id'])};")
        return lines


def sent_rotation(
    orientation: float, rotation: tuple[float, float, float, float]
) -> tuple[float, float, float, float]:
    """The quaternion alpha-core sends for these spawn columns."""
    x, y, z, w = rotation
    if z == 0 and w == 0:
        z, w = math.sin(orientation / 2.0), math.cos(orientation / 2.0)
    return x, y, z, w


def _spawn(row: Row) -> GameObjectSpawn:
    exists = row["entry"] is not None
    orientation = float(row["spawn_orientation"])
    columns = (
        float(row["spawn_rotation0"]),
        float(row["spawn_rotation1"]),
        float(row["spawn_rotation2"]),
        float(row["spawn_rotation3"]),
    )
    return GameObjectSpawn(
        spawn_id=int(row["spawn_id"]),
        entry=int(row["spawn_entry"]),
        exists=exists,
        name=str(row["name"] or "") if exists else "",
        type=int(row["type"]) if exists else -1,
        position=(
            float(row["spawn_positionX"]),
            float(row["spawn_positionY"]),
            float(row["spawn_positionZ"]),
        ),
        orientation=orientation,
        rotation=sent_rotation(orientation, columns),
        display_id=int(row["displayId"]) if exists else None,
        scale=float(row["size"]) if exists else 1.0,
        state=int(row["spawn_state"]),
        ignored=bool(row["ignored"]),
        stored_rotation=(columns[0], columns[1], columns[2], columns[3]),
    )


def _detail(row: Row, starts: list[Row], ends: list[Row], pools: list[Row]) -> GameObjectDetail:
    spawn = _spawn(row)
    columns = tuple(float(row[f"spawn_rotation{i}"]) for i in range(4))
    template = None
    if row["entry"] is not None:
        template = GameObjectTemplate(
            entry=int(row["entry"]),
            type=int(row["type"]),
            display_id=int(row["displayId"]),
            name=str(row["name"] or ""),
            faction=int(row["faction"]),
            flags=int(row["flags"]),
            size=float(row["size"]),
            data=tuple(int(row[f"data{i}"]) for i in range(10)),
            min_gold=int(row["mingold"]),
            max_gold=int(row["maxgold"]),
            script_name=str(row["script_name"] or ""),
        )
    visibility = row["spawn_visibility_mod"]
    return GameObjectDetail(
        spawn_id=spawn.spawn_id,
        entry=spawn.entry,
        map_id=int(row["spawn_map"]),
        position=spawn.position,
        orientation=spawn.orientation,
        rotation_columns=(columns[0], columns[1], columns[2], columns[3]),
        rotation=spawn.rotation,
        respawn_min=int(row["spawn_spawntimemin"]),
        respawn_max=int(row["spawn_spawntimemax"]),
        anim_progress=int(row["spawn_animprogress"]),
        state=spawn.state,
        spawn_flags=int(row["spawn_flags"]),
        visibility_mod=float(visibility) if visibility is not None else None,
        ignored=spawn.ignored,
        template=template,
        starts=tuple(_quest(quest) for quest in starts),
        ends=tuple(_quest(quest) for quest in ends),
        pools=tuple(
            PoolLink(
                kind=str(pool["kind"]),
                pool=int(pool["pool_entry"]),
                chance=float(pool["chance"]),
                description=str(pool["description"] or ""),
                flags=int(pool["flags"]),
            )
            for pool in pools
        ),
    )


def _quest(row: Row) -> QuestLink:
    title = row["title"]
    return QuestLink(
        quest=int(row["quest"]),
        title=str(title) if title is not None else None,
        ignored=bool(row["quest_ignored"]),
    )


def _number(column: str, value: object, kind: type) -> float:
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, (int, float)):
        if kind is int and isinstance(value, float) and not value.is_integer():
            raise EditRefused(f"{column} is a whole number")
        return value
    raise EditRefused(f"{column} is a number")
