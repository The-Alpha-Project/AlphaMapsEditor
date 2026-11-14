#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of NPC movement data (alpha_world), read only.

    owner = CreatureMovement(server_pool, settings)
    owner.in_tile(map_id, row, col) -> MovementTile

What alpha-core moves and how (step 3.8 report; alpha-core MovementManager.py, WaypointMovement.py,
WanderingMovement.py, GroupMovement.py, WorldDatabaseManager.CreatureMovementHolder):

    movement_type 0   idle
    movement_type 1   wander within spawns_creatures.wander_distance yards of the spawn
    movement_type 2   waypoints: creature_movement by spawn id, else creature_movement_template by entry,
                      else creature_movement_special by entry; walked in point order from the point
                      nearest the spawn, round and round, waiting waittime milliseconds at each point
    creature_groups   formation members follow their leader at dist yards and angle radians

A spawn of type 0 or 1 can still have a creature_movement path of its own: only server scripts walk it
("script only", drawn dimmed). The entry is spawn_entry1, else the first non-zero (as the spawn owner).
alpha-core's schema is never changed; every query is per tile and by primary key.
"""

from dataclasses import dataclass

from app.database.pool import ConnectionPool
from app.database.queries import Row, fetch_all, quote_identifier
from app.settings.owner import SettingsOwner
from app.spawns.creatures.owner import WORLD_DATABASE_SETTING
from app.spawns.tiles import tile_bounds

IDLE, WANDER, WAYPOINTS = 0, 1, 2
ALWAYS_RUN = 0x02000000  # creature_template.flags_extra (CREATURE_FLAG_EXTRA_ALWAYS_RUN): runs its waypoints

_SPAWNS = """
SELECT s.spawn_id, s.position_x, s.position_y, s.position_z, s.orientation, s.movement_type,
       s.wander_distance, s.ignored, x.entry, t.flags_extra
FROM (SELECT s.*, CASE WHEN s.spawn_entry1 <> 0 THEN s.spawn_entry1
                       WHEN s.spawn_entry2 <> 0 THEN s.spawn_entry2
                       WHEN s.spawn_entry3 <> 0 THEN s.spawn_entry3
                       ELSE s.spawn_entry4 END AS entry
      FROM {db}.spawns_creatures AS s) AS x
JOIN {db}.spawns_creatures AS s ON s.spawn_id = x.spawn_id
LEFT JOIN {db}.creature_template AS t ON t.entry = x.entry
WHERE s.map = %s
  AND s.position_x > %s AND s.position_x <= %s
  AND s.position_y > %s AND s.position_y <= %s
ORDER BY s.spawn_id
"""
_POINTS = """
SELECT {key} AS owner, point, position_x, position_y, position_z, orientation, waittime
FROM {db}.{table}
WHERE {key} IN ({ids})
ORDER BY {key}, point
"""
_FORMATIONS = """
SELECT g.member_guid, g.leader_guid, g.dist, g.angle, l.position_x, l.position_y, l.position_z
FROM {db}.creature_groups AS g
JOIN {db}.spawns_creatures AS l ON l.spawn_id = g.leader_guid
WHERE g.member_guid IN ({ids}) AND g.member_guid <> g.leader_guid
"""


@dataclass(frozen=True)
class Waypoint:
    point: int
    position: tuple[float, float, float]  # world axes
    orientation: float  # radians; 0 and 100 mean "do not turn"
    wait_ms: int


@dataclass(frozen=True)
class Path:
    spawn_id: int
    position: tuple[float, float, float]  # the spawn's
    source: str  # "guid", "entry" or "special" (the table it came from)
    script_only: bool  # a path of a spawn that does not walk waypoints by itself
    ignored: bool
    points: tuple[Waypoint, ...]
    orientation: float = 0.0  # the spawn's facing
    always_run: bool = False  # walks its waypoints at run speed (creature_template.flags_extra)


@dataclass(frozen=True)
class Wanderer:
    spawn_id: int
    position: tuple[float, float, float]
    radius: float
    ignored: bool
    orientation: float = 0.0


@dataclass(frozen=True)
class FormationLink:
    member_id: int
    leader_id: int
    member_position: tuple[float, float, float]
    leader_position: tuple[float, float, float]
    distance: float
    angle: float


@dataclass(frozen=True)
class MovementTile:
    paths: tuple[Path, ...]
    wanderers: tuple[Wanderer, ...]
    formations: tuple[FormationLink, ...]


class CreatureMovement:
    def __init__(self, pool: ConnectionPool, settings: SettingsOwner) -> None:
        self._pool = pool
        self._settings = settings

    def in_tile(self, map_id: int, row: int, col: int) -> MovementTile:
        bounds = tile_bounds(row, col)
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        spawns = fetch_all(
            self._pool,
            _SPAWNS.format(db=database),
            (map_id, bounds.x_min, bounds.x_max, bounds.y_min, bounds.y_max),
        )
        if not spawns:
            return MovementTile((), (), ())
        by_guid = self._points(database, "creature_movement", "id", [int(s["spawn_id"]) for s in spawns])
        walkers = [
            s for s in spawns if int(s["movement_type"]) == WAYPOINTS and int(s["spawn_id"]) not in by_guid
        ]
        entries = sorted({int(s["entry"]) for s in walkers if s["entry"]})
        by_entry = self._points(database, "creature_movement_template", "entry", entries)
        by_special = self._points(database, "creature_movement_special", "id", entries)
        return MovementTile(
            paths=tuple(_paths(spawns, by_guid, by_entry, by_special)),
            wanderers=tuple(
                Wanderer(
                    int(s["spawn_id"]),
                    _position(s),
                    float(s["wander_distance"]),
                    bool(s["ignored"]),
                    float(s["orientation"]),
                )
                for s in spawns
                if int(s["movement_type"]) == WANDER and float(s["wander_distance"]) > 0
            ),
            formations=tuple(self._formations(database, spawns)),
        )

    def _points(self, database: str, table: str, key: str, ids: list[int]) -> dict[int, tuple[Waypoint, ...]]:
        if not ids:
            return {}
        rows = fetch_all(
            self._pool,
            _POINTS.format(db=database, table=table, key=key, ids=", ".join(["%s"] * len(ids))),
            tuple(ids),
        )
        found: dict[int, list[Waypoint]] = {}
        for row in rows:
            found.setdefault(int(row["owner"]), []).append(
                Waypoint(
                    point=int(row["point"]),
                    position=(float(row["position_x"]), float(row["position_y"]), float(row["position_z"])),
                    orientation=float(row["orientation"]),
                    wait_ms=int(row["waittime"]),
                )
            )
        return {owner: tuple(points) for owner, points in found.items()}

    def _formations(self, database: str, spawns: list[Row]) -> list[FormationLink]:
        positions = {int(s["spawn_id"]): _position(s) for s in spawns}
        rows = fetch_all(
            self._pool,
            _FORMATIONS.format(db=database, ids=", ".join(["%s"] * len(positions))),
            tuple(positions),
        )
        return [
            FormationLink(
                member_id=int(row["member_guid"]),
                leader_id=int(row["leader_guid"]),
                member_position=positions[int(row["member_guid"])],
                leader_position=(
                    float(row["position_x"]),
                    float(row["position_y"]),
                    float(row["position_z"]),
                ),
                distance=float(row["dist"]),
                angle=float(row["angle"]),
            )
            for row in rows
        ]


def _paths(
    spawns: list[Row],
    by_guid: dict[int, tuple[Waypoint, ...]],
    by_entry: dict[int, tuple[Waypoint, ...]],
    by_special: dict[int, tuple[Waypoint, ...]],
) -> list[Path]:
    """Each spawn's path as alpha-core looks it up (CreatureMovementHolder.get_waypoints_for_creature)."""
    paths = []
    for spawn in spawns:
        spawn_id = int(spawn["spawn_id"])
        entry = int(spawn["entry"] or 0)
        walks = int(spawn["movement_type"]) == WAYPOINTS
        if spawn_id in by_guid:
            source, points = "guid", by_guid[spawn_id]
        elif walks and entry in by_entry:
            source, points = "entry", by_entry[entry]
        elif walks and entry in by_special:
            source, points = "special", by_special[entry]
        else:
            continue
        always_run = bool(int(spawn["flags_extra"] or 0) & ALWAYS_RUN)
        paths.append(
            Path(
                spawn_id,
                _position(spawn),
                source,
                not walks,
                bool(spawn["ignored"]),
                points,
                float(spawn["orientation"]),
                always_run,
            )
        )
    return paths


def _position(row: Row) -> tuple[float, float, float]:
    return (float(row["position_x"]), float(row["position_y"]), float(row["position_z"]))
