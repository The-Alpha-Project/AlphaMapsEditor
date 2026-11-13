#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of game object spawns (alpha_world.spawns_gameobjects), read only.

    owner = GameObjectSpawns(server_pool, settings)
    owner.in_tile(map_id, row, col) -> list[GameObjectSpawn]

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
from app.database.queries import Row, fetch_all, quote_identifier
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
