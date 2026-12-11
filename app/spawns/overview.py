#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""A whole map's spawns as points, for the full-screen minimap's overlay (read only).

    MapPoint   one spawn: id, entry (None when the template is missing), name, subname, x, y, z, ignored,
               quests (QUEST_STARTS | QUEST_ENDS), faction (an NPC's template faction) or group (a game
               object's)
    quest_entries(pool, db, starter, finisher) -> (starting entries, ending entries), by quests not ignored
    overview_document(map_id, creatures, gameobjects, reactions) -> dict   the route's JSON (routes.py)

The owners (CreatureSpawns.overview, GameObjectSpawns.overview) read their own tables; this module only
shapes their points compactly: one array per spawn, the names once per entry.
"""

from dataclasses import dataclass
from typing import Any

from app.database.pool import ConnectionPool
from app.database.queries import fetch_all

QUEST_STARTS = 1
QUEST_ENDS = 2
REACTIONS = {"hostile": 0, "neutral": 1, "friendly": 2}  # -1: no template or no such faction template
GROUPS = {"chest": 0, "door": 1, "quest": 2, "other": 3}


@dataclass(frozen=True)
class MapPoint:
    spawn_id: int
    entry: int | None
    name: str
    subname: str
    x: float
    y: float
    z: float
    ignored: bool
    quests: int = 0
    faction: int | None = None  # an NPC's template faction (FactionTemplate id)
    group: str | None = None  # a game object's group (app/spawns/gameobjects/types.py map_group)
    map_id: int = -1


def quest_entries(pool: ConnectionPool, db: str, starter: str, finisher: str) -> tuple[set[int], set[int]]:
    found = []
    for table in (starter, finisher):
        rows = fetch_all(
            pool,
            f"SELECT DISTINCT r.entry FROM {db}.{table} AS r "
            f"JOIN {db}.quest_template AS q ON q.entry = r.quest AND q.ignored = 0",
        )
        found.append({int(row["entry"]) for row in rows})
    return found[0], found[1]


def quest_bits(entry: int | None, starts: set[int], ends: set[int]) -> int:
    if entry is None:
        return 0
    return (QUEST_STARTS if entry in starts else 0) | (QUEST_ENDS if entry in ends else 0)


def overview_document(
    map_id: int, creatures: list[MapPoint], gameobjects: list[MapPoint], reactions: dict[int, str]
) -> dict[str, Any]:
    def names(points: list[MapPoint]) -> dict[str, list[str]]:
        found: dict[str, list[str]] = {}
        for point in points:
            if point.entry is not None:
                found.setdefault(str(point.entry), [point.name, point.subname])
        return found

    def entry(point: MapPoint) -> int:
        return 0 if point.entry is None else point.entry

    def reaction(point: MapPoint) -> int:
        found = None if point.faction is None else reactions.get(point.faction)
        return -1 if found is None else REACTIONS[found]

    def place(point: MapPoint) -> list[Any]:
        return [
            point.spawn_id,
            entry(point),
            round(point.x, 1),
            round(point.y, 1),
            round(point.z, 1),
            int(point.ignored),
            point.quests,
        ]

    return {
        "map": map_id,
        "creatures": [[*place(p), reaction(p)] for p in creatures],
        "gameobjects": [[*place(p), GROUPS.get(p.group or "other", GROUPS["other"])] for p in gameobjects],
        "creature_names": names(creatures),
        "gameobject_names": names(gameobjects),
    }
