#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""NPC movement: each spawn's path is looked up as alpha-core looks it up, and the API document."""

from typing import Any

from app.spawns.creatures.movement import (
    FormationLink,
    MovementTile,
    Path,
    Wanderer,
    Waypoint,
    _paths,
    groups_of,
)
from app.spawns.routes import movement_document


def _spawn(spawn_id: int, entry: int, movement_type: int) -> dict[str, Any]:
    return {
        "spawn_id": spawn_id,
        "entry": entry,
        "movement_type": movement_type,
        "position_x": 1.0,
        "position_y": 2.0,
        "position_z": 3.0,
        "ignored": 0,
        "orientation": 0.5,
        "flags_extra": 0x02000000 if spawn_id == 2 else 0,
    }


def _points(*numbers: int) -> tuple[Waypoint, ...]:
    return tuple(Waypoint(n, (float(n), 0.0, 0.0), 0.0, 0) for n in numbers)


def test_path_lookup_order() -> None:
    spawns = [_spawn(1, 10, 2), _spawn(2, 20, 2), _spawn(3, 30, 2), _spawn(4, 40, 2), _spawn(5, 50, 1)]
    by_guid = {1: _points(1, 2), 5: _points(7)}
    by_entry = {10: _points(9), 20: _points(3, 4)}
    by_special = {20: _points(8), 30: _points(5, 6)}
    found = {path.spawn_id: path for path in _paths(spawns, by_guid, by_entry, by_special)}
    assert found[1].source == "guid" and found[1].points == _points(1, 2)  # its own path first
    assert found[2].source == "entry" and found[2].points == _points(3, 4)  # then the entry's template
    assert found[3].source == "special"  # then the entry's special path
    assert 4 not in found  # type 2 without any path: stands still
    assert found[5].script_only and found[5].source == "guid"  # a wanderer's own path: only scripts walk it
    assert not found[1].script_only
    assert found[2].always_run and not found[1].always_run and found[1].orientation == 0.5


def test_movement_document() -> None:
    tile = MovementTile(
        paths=(
            Path(1, (1.0, 2.0, 3.0), "guid", False, False, (Waypoint(1, (4.0, 5.0, 6.0), 100.0, 30000),)),
        ),
        wanderers=(Wanderer(2, (7.0, 8.0, 9.0), 5.0, True),),
        formations=(FormationLink(3, 4, (0.0, 0.0, 0.0), (1.0, 1.0, 1.0), 2.0, 1.5),),
    )
    document = movement_document(0, 49, 31, tile)
    # [point, x, y, z, orientation, waittime, wander_distance, script_id] (app/spawns/creatures/paths.py)
    assert document["paths"][0]["points"] == [[1, 4.0, 5.0, 6.0, 100.0, 30000, 0.0, 0]]
    assert document["paths"][0]["entry"] == 0
    assert document["wanderers"] == [
        {"spawn": 2, "position": [7.0, 8.0, 9.0], "radius": 5.0, "ignored": True, "orientation": 0.0}
    ]
    assert document["formations"][0]["leader"] == 4


def _row(leader: int, member: int, flags: int) -> dict[str, Any]:
    return {"leader_guid": leader, "member_guid": member, "flags": flags}


def test_moving_formations() -> None:
    rows = [
        _row(1, 1, 0),
        _row(1, 2, 1),
        _row(1, 3, 0),  # flag 0x1 on any row: the group moves in formation
        _row(4, 5, 2),
        _row(4, 6, 2),  # no 0x1: members keep their own movement
        _row(7, 8, 1),
        _row(8, 9, 1),  # 8 leads 9's group but is itself a member of 7's: it follows 7
    ]
    groups = groups_of(rows)
    assert groups.moving == {1, 7, 8}
    assert groups.leaders == {1, 7}
    assert groups.members == {2, 3, 8, 9}


def test_formation_leader_walks_and_members_do_not() -> None:
    spawns = [_spawn(1, 10, 0), _spawn(2, 20, 2), _spawn(3, 30, 1)]
    groups = groups_of([_row(1, 2, 1), _row(1, 3, 1)])
    found = {p.spawn_id: p for p in _paths(spawns, {1: _points(1), 2: _points(2)}, {}, {}, groups)}
    assert not found[1].script_only  # a type-0 leader walks its path in a moving formation
    assert found[2].script_only  # a member's own path: it follows its leader instead
