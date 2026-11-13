#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Spawn owners and the lookup owner without a database: rows in, answers out."""

import json
import math
from pathlib import Path

import pytest

from app.lookups.owner import LookupOwner
from app.spawns.creatures.owner import CreatureSpawn
from app.spawns.creatures.owner import _spawn as creature_from_row
from app.spawns.gameobjects.owner import _spawn as gameobject_from_row
from app.spawns.gameobjects.owner import sent_rotation
from app.spawns.routes import effective_scale, tile_document
from app.spawns.tiles import tile_bounds
from libs.wdt.geometry import tile_of


def test_tile_bounds_hold_what_tile_of_counts() -> None:
    bounds = tile_bounds(49, 31)
    assert tile_of(-9464.1, 72.72) == (49, 31)
    assert bounds.x_min < -9464.1 <= bounds.x_max
    assert bounds.y_min < 72.72 <= bounds.y_max
    assert tile_of(bounds.x_max, bounds.y_max) == (49, 31)  # the upper edges belong to the tile
    with pytest.raises(ValueError):
        tile_bounds(64, 0)


def test_rotation_from_orientation_when_the_quaternion_is_empty() -> None:
    # As alpha-core's GameObjectManager: z and w from half the orientation when both are 0.
    x, y, z, w = sent_rotation(math.pi / 2, (0.0, 0.0, 0.0, 0.0))
    assert (x, y) == (0.0, 0.0)
    assert z == pytest.approx(math.sin(math.pi / 4))
    assert w == pytest.approx(math.cos(math.pi / 4))
    assert sent_rotation(1.0, (0.1, 0.2, 0.3, 0.4)) == (0.1, 0.2, 0.3, 0.4)


def _creature_row(**overrides: object) -> dict[str, object]:
    row: dict[str, object] = {
        "spawn_id": 7,
        "spawn_entry1": 0,
        "spawn_entry2": 68,
        "spawn_entry3": 0,
        "spawn_entry4": 69,
        "position_x": -9466.0,
        "position_y": 74.0,
        "position_z": 57.0,
        "orientation": 1.5,
        "ignored": 0,
        "movement_type": 0,
        "wander_distance": 0.0,
        "entry": 68,
        "name": "Stormwind Guard",
        "subname": None,
        "scale": 0.0,
        "display_id1": 0,
        "display_id2": 3258,
        "display_id3": 3259,
        "display_id4": 0,
    }
    row.update(overrides)
    return row


def test_creature_shows_its_first_entry_and_display() -> None:
    spawn = creature_from_row(_creature_row())
    assert spawn.entries == (68, 69)
    assert spawn.entry == 68
    assert spawn.displays == (3258, 3259)
    assert spawn.display_id == 3258
    assert spawn.subname == ""


def test_creature_without_template_has_no_display() -> None:
    spawn = creature_from_row(_creature_row(entry=None, name=None))
    assert spawn.entry is None
    assert spawn.display_id is None


def _write_lookups(cache: Path) -> None:
    lookups = cache / "lookups" / "v2"
    lookups.mkdir(parents=True)
    dirs = {"models_dir": "models/v5", "textures_dir": "textures/v1"}
    creatures = {
        "3258": {
            "model": "character/human/male/humanmale.glb",
            "scale": 1.0,
            "textures": [None, None, None],
            "humanoid": {
                "baked": "textures/bakednpctextures/guard.png",
                "hair_texture": "hair.png",
                "geosets": [0, 1, 101],
            },
        },
        "1060": {
            "model": "creature/cow/cow.glb",
            "scale": 1.5,
            "textures": ["creature/cow/cow.png", None, None],
            "humanoid": None,
        },
        "4": {"model": None, "scale": 1.0, "textures": [None, None, None], "humanoid": None},
    }
    gameobjects = {
        "199": {"model": "world/firewood.glb", "source": "World\\Firewood.mdx"},
        "5": {"model": "world/wmo/ship.glb", "source": "World\\wmo\\Ship.wmo"},
    }
    (lookups / "creature_displays.json").write_text(json.dumps({**dirs, "displays": creatures}))
    (lookups / "gameobject_displays.json").write_text(json.dumps({**dirs, "displays": gameobjects}))
    manifest = {"complete": True, "generated_at": "t1", "steps": {"lookups": {"path": "lookups/v2"}}}
    (cache / "manifest.json").write_text(json.dumps(manifest))


def test_lookup_owner_resolves_paths_and_slots(tmp_path: Path) -> None:
    _write_lookups(tmp_path)
    owner = LookupOwner(tmp_path)
    guard = owner.creature_display(3258)
    assert guard is not None and guard.humanoid
    assert guard.model == "models/v5/character/human/male/humanmale.glb"
    assert guard.textures == {1: "textures/v1/textures/bakednpctextures/guard.png", 6: "textures/v1/hair.png"}
    assert guard.geosets == (0, 1, 101)
    cow = owner.creature_display(1060)
    assert (
        cow is not None and cow.textures == {11: "textures/v1/creature/cow/cow.png"} and cow.geosets is None
    )
    assert owner.creature_display(4) is not None and owner.creature_display(4).model is None  # type: ignore[union-attr]
    assert owner.creature_display(999999) is None
    ship = owner.gameobject_display(5)
    assert ship is not None and ship.wmo
    fire = owner.gameobject_display(199)
    assert fire is not None and not fire.wmo and fire.model == "models/v5/world/firewood.glb"


def test_lookup_owner_without_cache(tmp_path: Path) -> None:
    assert LookupOwner(tmp_path).creature_display(1) is None


def test_scale_from_template_or_display(tmp_path: Path) -> None:
    _write_lookups(tmp_path)
    owner = LookupOwner(tmp_path)
    cow = owner.creature_display(1060)
    spawn = creature_from_row(_creature_row(scale=0.0))
    assert effective_scale(spawn, cow) == 1.5
    assert effective_scale(creature_from_row(_creature_row(scale=2.0)), cow) == 2.0
    assert effective_scale(spawn, None) == 1.0


def test_tile_document_lists_each_display_once(tmp_path: Path) -> None:
    _write_lookups(tmp_path)
    creatures: list[CreatureSpawn] = [
        creature_from_row(_creature_row(spawn_id=1)),
        creature_from_row(_creature_row(spawn_id=2, ignored=1)),
    ]
    gameobjects = [
        gameobject_from_row(
            {
                "spawn_id": 3,
                "spawn_entry": 22772,
                "spawn_positionX": 1.0,
                "spawn_positionY": 2.0,
                "spawn_positionZ": 3.0,
                "spawn_orientation": 0.0,
                "spawn_rotation0": 0.0,
                "spawn_rotation1": 0.0,
                "spawn_rotation2": 0.0,
                "spawn_rotation3": 0.0,
                "spawn_state": 1,
                "ignored": 0,
                "entry": 22772,
                "type": 8,
                "displayId": 199,
                "name": "Cozy Fire",
                "size": 1.24,
            }
        )
    ]
    document = tile_document(0, 49, 31, creatures, gameobjects, LookupOwner(tmp_path))
    assert [c["id"] for c in document["creatures"]] == [1, 2]
    assert document["creatures"][1]["ignored"] is True
    assert list(document["creature_displays"]) == ["3258"]
    assert document["creature_displays"]["3258"]["geosets"] == [0, 1, 101]
    assert document["gameobjects"][0]["rotation"] == [0.0, 0.0, 0.0, 1.0]
    assert document["gameobjects"][0]["scale"] == 1.24
    assert document["gameobject_displays"]["199"] == {"model": "models/v5/world/firewood.glb", "wmo": False}
    json.dumps(document)  # plain JSON
