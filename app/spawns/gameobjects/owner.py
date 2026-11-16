#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of game object spawns (alpha_world.spawns_gameobjects), read only.

    owner = GameObjectSpawns(server_pool, settings)
    owner.in_tile(map_id, row, col) -> list[GameObjectSpawn]
    owner.detail(spawn_id) -> GameObjectDetail | None
        every column of the spawn and its template, the quests it starts and ends and its pools (GO inspector)

Queried per map and filtered on x/y without an index, like the creatures.

Rotation as alpha-core sends GAMEOBJECT_ROTATION (GameObjectManager.py):
spawn_rotation0 and 1 as they are, and 2 and 3 from the orientation
(sin and cos of half of it) when both are 0. The client turns the object by
that quaternion and scales it by the template's size
(GameObject_C.cpp: CGGameObject_C::UpdateMatrix).
"""

import math
from dataclasses import dataclass

from app.database.pool import ConnectionPool
from app.database.queries import Row, fetch_all, fetch_one, quote_identifier
from app.settings.owner import SettingsOwner
from app.spawns.creatures.owner import WORLD_DATABASE_SETTING
from app.spawns.tiles import tile_bounds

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
class QuestLink:
    quest: int
    title: str | None  # None when quest_template has no such quest
    ignored: bool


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


class GameObjectSpawns:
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
