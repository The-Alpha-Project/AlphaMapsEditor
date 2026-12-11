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
    creature_groups   a spawn's group is the row with it as member_guid, else the first row with it as
                      leader_guid (CreatureGroupsHolder); a group whose rows' flags have 0x1 together moves in
                      formation (CreatureGroupFlags.OPTION_FORMATION_MOVE, GroupMovement): its leader walks
                      its path (by spawn id, entry or special, whatever its movement_type; none: it stands)
                      and its members, whatever their own type, keep dist yards from it at angle (radians,
                      degrees when above 2 pi) from its facing

A spawn of type 0 or 1 can still have a creature_movement path of its own: only server scripts walk it
("script only", drawn dimmed). The entry is spawn_entry1, else the first non-zero (as the spawn owner).
alpha-core's schema is never changed; every query is per tile and by primary key.
"""

from dataclasses import dataclass, field

from app.database.pool import ConnectionPool
from app.database.queries import Row, fetch_all, quote_identifier
from app.settings.owner import SettingsOwner
from app.spawns.creatures.owner import WORLD_DATABASE_SETTING
from app.spawns.creatures.waypoint_scripts import summaries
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
SELECT {key} AS owner, point, position_x, position_y, position_z, orientation, waittime, wander_distance,
       script_id
FROM {db}.{table}
WHERE {key} IN ({ids})
ORDER BY {key}, point
"""
_FORMATIONS = """
SELECT g.member_guid, g.leader_guid, g.dist, g.angle, l.position_x, l.position_y, l.position_z,
       l.orientation AS leader_orientation, t.flags_extra AS leader_flags_extra,
       EXISTS(SELECT 1 FROM {db}.creature_movement AS m WHERE m.id = l.spawn_id)
       OR EXISTS(SELECT 1 FROM {db}.creature_movement_template AS m WHERE m.entry = l.entry)
       OR EXISTS(SELECT 1 FROM {db}.creature_movement_special AS m WHERE m.id = l.entry) AS leader_has_path
FROM {db}.creature_groups AS g
JOIN (SELECT s.*, CASE WHEN s.spawn_entry1 <> 0 THEN s.spawn_entry1
                       WHEN s.spawn_entry2 <> 0 THEN s.spawn_entry2
                       WHEN s.spawn_entry3 <> 0 THEN s.spawn_entry3
                       ELSE s.spawn_entry4 END AS entry
      FROM {db}.spawns_creatures AS s) AS l ON l.spawn_id = g.leader_guid
LEFT JOIN {db}.creature_template AS t ON t.entry = l.entry
WHERE g.member_guid IN ({ids}) AND g.member_guid <> g.leader_guid
"""
_GROUPS = """
SELECT g.leader_guid, g.member_guid, g.flags
FROM {db}.creature_groups AS g
WHERE g.leader_guid IN (SELECT x.leader_guid
                        FROM (SELECT leader_guid FROM {db}.creature_groups
                              WHERE member_guid IN ({ids}) OR leader_guid IN ({ids})) AS x)
"""
FORMATION_MOVE = 0x1  # creature_groups.flags (CreatureGroupFlags.OPTION_FORMATION_MOVE)


@dataclass(frozen=True)
class Waypoint:
    point: int
    position: tuple[float, float, float]  # world axes
    orientation: float  # radians; 0 and 100 mean "do not turn"
    wait_ms: int
    wander_distance: float = 0.0  # kept as stored (editing keeps every column: app/spawns/creatures/paths.py)
    script_id: int = 0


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
    entry: int = 0  # the spawn's entry (the key of an "entry" path: creature_movement_template)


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
    moves: bool = False  # the group moves in formation (the member follows its leader)
    leader_orientation: float = 0.0
    leader_walks: bool = False  # the leader has a path (it walks it while the group moves in formation)
    leader_always_run: bool = False


@dataclass(frozen=True)
class Groups:
    """The creature groups around a tile's spawns: which spawns lead or follow a moving formation."""

    moving: frozenset[int]  # leaders of groups that move in formation
    leaders: frozenset[int]  # spawns that lead a moving formation (not members of another group)
    members: frozenset[int]  # spawns that follow the leader of a moving formation


@dataclass(frozen=True)
class MovementTile:
    paths: tuple[Path, ...]
    wanderers: tuple[Wanderer, ...]
    formations: tuple[FormationLink, ...]
    # what the points' scripts do: {script id: {"emote", "commands"}} (waypoint_scripts.py)
    scripts: dict[int, dict[str, object]] = field(default_factory=dict)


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
        groups = self._groups(database, [int(s["spawn_id"]) for s in spawns])
        by_guid = self._points(database, "creature_movement", "id", [int(s["spawn_id"]) for s in spawns])
        walkers = [s for s in spawns if _walks(s, groups) and int(s["spawn_id"]) not in by_guid]
        entries = sorted({int(s["entry"]) for s in walkers if s["entry"]})
        by_entry = self._points(database, "creature_movement_template", "entry", entries)
        by_special = self._points(database, "creature_movement_special", "id", entries)
        paths = tuple(_paths(spawns, by_guid, by_entry, by_special, groups))
        script_ids = [p.script_id for path in paths for p in path.points if p.script_id]
        scripts = summaries(
            lambda sql, params: fetch_all(self._pool, sql, params),
            str(self._settings.get_value(WORLD_DATABASE_SETTING)),
            script_ids,
        )
        return MovementTile(
            paths=paths,
            wanderers=tuple(
                Wanderer(
                    int(s["spawn_id"]),
                    _position(s),
                    float(s["wander_distance"]),
                    bool(s["ignored"]),
                    float(s["orientation"]),
                )
                for s in spawns
                if int(s["movement_type"]) == WANDER
                and float(s["wander_distance"]) > 0
                and int(s["spawn_id"]) not in groups.leaders
                and int(s["spawn_id"]) not in groups.members
            ),
            formations=tuple(self._formations(database, spawns, groups)),
            scripts=scripts,
        )

    def for_spawn(self, spawn_id: int, entry: int) -> dict[str, object]:
        """One spawn's path (by spawn id, else its entry's template or special path: {source, points, waits})
        and its group (leader, members with distance and angle, whether it moves in formation), for its
        panel."""
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        path: dict[str, object] | None = None
        for source, table, key in (
            ("guid", "creature_movement", spawn_id),
            ("entry", "creature_movement_template", entry),
            ("special", "creature_movement_special", entry),
        ):
            found = self._points(
                database, table, "id" if table != "creature_movement_template" else "entry", [key]
            )
            if key and key in found:
                points = found[key]
                path = {
                    "source": source,
                    "points": len(points),
                    "waits_ms": sum(p.wait_ms for p in points),
                    "first": list(points[0].position),
                }
                break
        rows = fetch_all(
            self._pool,
            f"SELECT g.leader_guid, g.member_guid, g.dist, g.angle, g.flags, s.spawn_id AS exists_id, "
            f"t.name AS name FROM {database}.creature_groups AS g "
            f"LEFT JOIN {database}.spawns_creatures AS s ON s.spawn_id = g.member_guid "
            f"LEFT JOIN {database}.creature_template AS t ON t.entry = s.spawn_entry1 "
            f"WHERE g.leader_guid = (SELECT COALESCE((SELECT leader_guid FROM {database}.creature_groups "
            f"WHERE member_guid = %s LIMIT 1), (SELECT leader_guid FROM {database}.creature_groups "
            "WHERE leader_guid = %s LIMIT 1)))",
            (spawn_id, spawn_id),
        )
        return {"path": path, "group": self._group(database, rows)}

    def _group(self, database: str, rows: list[Row]) -> dict[str, object] | None:
        """The group of for_spawn's rows: its leader (and name), flags (all rows' together), whether it
        walks in formation, and each member with distance, angle, its row's flags, name and whether its
        spawn exists."""
        if not rows:
            return None
        leader = int(rows[0]["leader_guid"])
        flags = 0
        members = []
        for row in rows:
            flags |= int(row["flags"])
            if int(row["member_guid"]) != leader:
                members.append(
                    {
                        "spawn": int(row["member_guid"]),
                        "distance": float(row["dist"]),
                        "angle": float(row["angle"]),
                        "flags": int(row["flags"]),
                        "name": row["name"],
                        "exists": row["exists_id"] is not None,
                    }
                )
        named = fetch_all(
            self._pool,
            f"SELECT t.name FROM {database}.spawns_creatures AS s "
            f"JOIN {database}.creature_template AS t ON t.entry = s.spawn_entry1 WHERE s.spawn_id = %s",
            (leader,),
        )
        return {
            "leader": leader,
            "leader_name": named[0]["name"] if named else None,
            "leader_exists": bool(named),
            "members": members,
            "flags": flags,
            "moving": bool(flags & FORMATION_MOVE),
            "self_row": any(int(row["member_guid"]) == leader for row in rows),
        }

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
                    wander_distance=float(row["wander_distance"]),
                    script_id=int(row["script_id"]),
                )
            )
        return {owner: tuple(points) for owner, points in found.items()}

    def _groups(self, database: str, ids: list[int]) -> Groups:
        rows = fetch_all(
            self._pool,
            _GROUPS.format(db=database, ids=", ".join(["%s"] * len(ids))),
            tuple(ids) * 2,
        )
        return groups_of(rows)

    def _formations(self, database: str, spawns: list[Row], groups: Groups) -> list[FormationLink]:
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
                moves=int(row["leader_guid"]) in groups.moving,
                leader_orientation=float(row["leader_orientation"]),
                leader_walks=bool(row["leader_has_path"]),
                leader_always_run=bool(int(row["leader_flags_extra"] or 0) & ALWAYS_RUN),
            )
            for row in rows
        ]


def groups_of(rows: list[Row]) -> Groups:
    """Moving formations from creature_groups rows (CreatureGroupsHolder, is_formation)."""
    flags: dict[int, int] = {}
    member_of: dict[int, int] = {}
    for row in rows:
        leader, member = int(row["leader_guid"]), int(row["member_guid"])
        flags[leader] = flags.get(leader, 0) | int(row["flags"])
        if member != leader:
            member_of[member] = leader
    moving = frozenset(leader for leader, value in flags.items() if value & FORMATION_MOVE)
    return Groups(
        moving=moving,
        leaders=frozenset(leader for leader in moving if leader not in member_of),
        members=frozenset(member for member, leader in member_of.items() if leader in moving),
    )


def _walks(spawn: Row, groups: Groups) -> bool:
    """Whether a spawn walks a path: type 2 outside a moving formation, or a moving formation's leader."""
    spawn_id = int(spawn["spawn_id"])
    if spawn_id in groups.members:
        return False
    return int(spawn["movement_type"]) == WAYPOINTS or spawn_id in groups.leaders


def _paths(
    spawns: list[Row],
    by_guid: dict[int, tuple[Waypoint, ...]],
    by_entry: dict[int, tuple[Waypoint, ...]],
    by_special: dict[int, tuple[Waypoint, ...]],
    groups: Groups | None = None,
) -> list[Path]:
    """Each spawn's path as alpha-core looks it up (CreatureMovementHolder.get_waypoints_for_creature)."""
    groups = groups or Groups(frozenset(), frozenset(), frozenset())
    paths = []
    for spawn in spawns:
        spawn_id = int(spawn["spawn_id"])
        entry = int(spawn["entry"] or 0)
        walks = _walks(spawn, groups)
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
                entry,
            )
        )
    return paths


def _position(row: Row) -> tuple[float, float, float]:
    return (float(row["position_x"]), float(row["position_y"]), float(row["position_z"]))
