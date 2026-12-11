#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The minimap's data: the overview document, the NPC reaction rule, the game object groups, area labels."""

from app.areas.owner import AreaInfo, chunk_at, chunk_centre, labels_of, names_at
from app.factions.owner import FactionTemplate, reaction
from app.spawns.gameobjects.types import map_group
from app.spawns.overview import MapPoint, overview_document


def test_overview_is_compact_and_names_each_entry_once() -> None:
    creatures = [
        MapPoint(1, 7, "Guard", "Stormwind", -8833.04, 622.66, 93.0, False, quests=1, faction=11),
        MapPoint(2, 7, "Guard", "Stormwind", -8830.0, 620.0, 93.0, True, faction=999),
        MapPoint(3, None, "", "", 1.0, 2.0, 3.0, False),
    ]
    gameobjects = [
        MapPoint(9, 31, "Chest", "", 5.0, 6.0, 7.0, False, group="chest"),
        MapPoint(10, None, "", "", 0, 0, 0, False),
    ]
    document = overview_document(0, creatures, gameobjects, {11: "friendly"})
    assert document["creatures"] == [
        [1, 7, -8833.0, 622.7, 93.0, 0, 1, 2],
        [2, 7, -8830.0, 620.0, 93.0, 1, 0, -1],
        [3, 0, 1.0, 2.0, 3.0, 0, 0, -1],
    ]
    assert document["gameobjects"] == [[9, 31, 5.0, 6.0, 7.0, 0, 0, 0], [10, 0, 0, 0, 0, 0, 0, 3]]
    assert document["creature_names"] == {"7": ["Guard", "Stormwind"]}
    assert document["gameobject_names"] == {"31": ["Chest", ""]}


def _template(
    tid: int, faction: int, group: int, friends: int, enemies: int, **lists: frozenset[int]
) -> FactionTemplate:
    return FactionTemplate(
        tid,
        faction,
        group,
        friends,
        enemies,
        lists.get("enemy_ids", frozenset()),
        lists.get("friend_ids", frozenset()),
    )


# FactionGroup bits as in 0.5.3: 1 player, 2 alliance, 4 horde, 8 monster.
HUMAN = _template(1, 1, 1 | 2, 2, 4 | 8)
ORC = _template(2, 2, 1 | 4, 4, 2 | 8)
RACES = [HUMAN, ORC]


def test_reaction_against_every_playable_race() -> None:
    monster = _template(14, 7, 8, 0, 1)
    guard = _template(11, 72, 2, 2, 4 | 8)
    boar = _template(44, 50, 0, 0, 0)
    assert reaction(monster, RACES) == "hostile"
    assert reaction(guard, RACES) == "friendly"  # friendly to humans, hostile to orcs
    assert reaction(boar, RACES) == "neutral"
    named = _template(90, 60, 0, 0, 0, enemy_ids=frozenset({1, 2}))
    assert reaction(named, RACES) == "hostile"  # by the Enemies list, as alpha-core checks it


def test_game_object_groups() -> None:
    assert map_group(3, 100, 0, False) == "chest"
    assert map_group(3, 100, 55, False) == "quest"
    assert map_group(0, 0, 0, False) == "door"
    assert map_group(10, 5, 0, False) == "quest"
    assert map_group(5, 0, 0, True) == "quest"
    assert map_group(8, 0, 0, False) == "other"


def test_area_labels_stand_on_their_own_chunks_zones_first() -> None:
    areas = {1: AreaInfo(1, "Zone", 0), 2: AreaInfo(2, "Town", 1), 3: AreaInfo(3, "Unknown parent", 77)}
    a, b, c = chunk_centre(30, 30, 0), chunk_centre(30, 30, 17), chunk_centre(30, 30, 255)
    labels = labels_of({1: [a, c], 2: [b], 3: [a], 99: [c]}, areas)
    assert [label.name for label in labels] == ["Zone", "Town", "Unknown parent"]
    zone = labels[0]
    assert (
        zone.zone
        and zone.chunks == 3
        and (zone.x, zone.y) in {(round(p[0], 1), round(p[1], 1)) for p in (a, b, c)}
    )
    assert (labels[1].x, labels[1].y) == (round(b[0], 1), round(b[1], 1))


def test_chunk_at_inverts_chunk_centre() -> None:
    for row, col, index in ((32, 48, 0), (32, 48, 255), (31, 50, 17), (0, 63, 128)):
        assert chunk_at(*chunk_centre(row, col, index)) == (row, col, index)


def test_names_at() -> None:
    areas = {1: AreaInfo(1, "Elwynn Forest", 0), 2: AreaInfo(2, "Goldshire", 1), 3: AreaInfo(3, "Lost", 77)}
    assert names_at(2, areas) == ("Goldshire", "Elwynn Forest")
    assert names_at(1, areas) == ("Elwynn Forest", None)
    assert names_at(3, areas) == ("Lost", None)
    assert names_at(0, areas) == (None, None)
    assert names_at(None, areas) == (None, None)
