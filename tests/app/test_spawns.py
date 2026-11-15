#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Spawn owners and the lookup owner without a database: rows in, answers out."""

import json
import math
from pathlib import Path

import pytest

from app.lookups.owner import LookupOwner
from app.spawns.creatures.equipment import (
    NORMAL_MODE,
    RANGED_MODE,
    SHEATHED_MODE,
    Item,
    place_weapons,
    weapon_mode,
)
from app.spawns.creatures.owner import CreatureSpawn
from app.spawns.creatures.owner import _spawn as creature_from_row
from app.spawns.gameobjects.owner import _spawn as gameobject_from_row
from app.spawns.gameobjects.owner import sent_rotation
from app.spawns.routes import effective_scale, emote_document, mount_document, tile_document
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
        "equipment_id": 0,
        "addon": None,
        "addon_display": None,
        "addon_equipment": None,
        "sheath_state": None,
        "stand_state": None,
        "emote_state": None,
        "template_mount": 0,
        "addon_mount": None,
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


def test_creature_addon_overrides_the_display_and_adds_equipment() -> None:
    spawn = creature_from_row(
        _creature_row(equipment_id=5, addon=7, addon_display=1985, addon_equipment=-1, sheath_state=0)
    )
    assert spawn.display_id == 1985
    assert spawn.equipment == (5, 0)  # -1 in creature_addon means none
    assert spawn.sheath_state == 0
    plain = creature_from_row(_creature_row(equipment_id=5))
    assert plain.display_id == 3258 and plain.sheath_state is None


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
                "equipment": [{"attachment": 11, "model": "item/helm_hum.glb", "texture": "item/helm.png"}],
            },
        },
        "1060": {
            "model": "creature/cow/cow.glb",
            "scale": 1.5,
            "alpha": 128,
            "textures": ["creature/cow/cow.png", None, None],
            "humanoid": None,
        },
        "4": {"model": None, "scale": 1.0, "textures": [None, None, None], "humanoid": None},
    }
    gameobjects = {
        "199": {"model": "world/firewood.glb", "source": "World\\Firewood.mdx"},
        "5": {"model": "world/wmo/ship.glb", "source": "World\\wmo\\Ship.wmo"},
    }
    attachments = {"character/human/male/humanmale.glb": {"11": [0.0, 2.0, -0.05]}}
    items = {"20": {"models": ["item/sword.glb", None], "textures": ["item/sword.png", None]}}
    (lookups / "creature_displays.json").write_text(
        json.dumps(
            {
                **dirs,
                "displays": creatures,
                "attachments": attachments,
                "collision_heights": {"creature/cow/cow.glb": 1.8},
            }
        )
    )
    (lookups / "item_displays.json").write_text(json.dumps({**dirs, "displays": items}))
    (lookups / "gameobject_displays.json").write_text(json.dumps({**dirs, "displays": gameobjects}))
    emotes = {
        "28": {"animation": "EmoteWork", "flags": 16388},
        "13": {"animation": None, "flags": 25090},
        "50": {"animation": None, "flags": 0},
    }
    (lookups / "emotes.json").write_text(json.dumps({"emotes": emotes}))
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
    assert guard.equipment[0].attachment == 11
    assert guard.equipment[0].model == "models/v5/item/helm_hum.glb"
    assert guard.attachments == {11: (0.0, 2.0, -0.05)}
    sword = owner.item_model(20)
    assert sword is not None and sword.texture == "textures/v1/item/sword.png"
    assert owner.item_model(21) is None
    cow = owner.creature_display(1060)
    assert (
        cow is not None and cow.textures == {11: "textures/v1/creature/cow/cow.png"} and cow.geosets is None
    )
    assert cow.alpha == 128 and guard.alpha == 255  # a display without the field is opaque
    assert cow.collision_height == 1.8 and guard.collision_height is None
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
    assert document["gameobject_displays"]["199"] == {
        "model": "models/v5/world/firewood.glb",
        "wmo": False,
        "effect_only": False,
        "invisible": False,
    }
    json.dumps(document)  # plain JSON


def test_weapons_in_hand_sheathed_and_ranged() -> None:
    sword = Item(entry=1, display_id=10, inventory_type=13, sheath=3)  # one-hand, hip
    shield = Item(entry=2, display_id=11, inventory_type=14, sheath=4)
    bow = Item(entry=3, display_id=12, inventory_type=15, sheath=0)
    slots = (sword, shield, bow)
    assert weapon_mode(None) == NORMAL_MODE
    assert weapon_mode(1) == NORMAL_MODE  # creature_addon's default
    assert weapon_mode(0) == SHEATHED_MODE
    assert weapon_mode(2) == RANGED_MODE
    assert place_weapons(slots, NORMAL_MODE) == [(0, 1), (1, 0)]  # sword in the right hand, shield on the arm
    assert place_weapons(slots, SHEATHED_MODE) == [(0, 32), (1, 28)]  # left hip, shield on the back
    assert place_weapons(slots, RANGED_MODE) == [(0, 32), (1, 28), (2, 2)]
    off_hand_sword = (None, sword, None)
    assert place_weapons(off_hand_sword, NORMAL_MODE) == [(1, 2)]  # the alternate link: left hand


def test_display_zero_is_invisible(tmp_path: Path) -> None:
    _write_lookups(tmp_path)
    trap = gameobject_from_row(
        {
            "spawn_id": 4,
            "spawn_entry": 2061,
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
            "entry": 2061,
            "type": 6,
            "displayId": 0,
            "name": "Campfire Damage",
            "size": 1.0,
        }
    )
    document = tile_document(0, 49, 31, [], [trap], LookupOwner(tmp_path))
    assert document["gameobject_displays"]["0"] == {
        "model": None,
        "wmo": False,
        "effect_only": False,
        "invisible": True,
    }


def test_stand_and_emote_states_come_from_the_addon() -> None:
    spawn = creature_from_row(_creature_row(addon=7, sheath_state=1, stand_state=1, emote_state=28))
    assert (spawn.stand_state, spawn.emote_state) == (1, 28)
    plain = creature_from_row(_creature_row())
    assert (plain.stand_state, plain.emote_state) == (0, 0)


def test_the_addon_mount_replaces_the_template_mount_when_above_zero() -> None:
    assert creature_from_row(_creature_row()).mount_display_id is None
    assert creature_from_row(_creature_row(template_mount=207)).mount_display_id == 207
    with_addon = _creature_row(template_mount=207, addon=7, sheath_state=1, addon_mount=2328)
    assert creature_from_row(with_addon).mount_display_id == 2328
    # The addon's default (-1) keeps the template's mount.
    addon_none = _creature_row(template_mount=207, addon=7, sheath_state=1, addon_mount=-1)
    assert creature_from_row(addon_none).mount_display_id == 207


def test_a_mount_the_client_lacks_is_marked(tmp_path: Path) -> None:
    _write_lookups(tmp_path)
    owner = LookupOwner(tmp_path)
    displays = {1060: owner.creature_display(1060), 4: owner.creature_display(4), 9991: None}
    assert mount_document(None, displays) is None
    assert mount_document(1060, displays) == {"display": 1060, "exists": True}
    assert mount_document(4, displays) == {"display": 4, "exists": False}  # no model
    assert mount_document(9991, displays) == {"display": 9991, "exists": False}  # not in 0.5.3


def test_emote_states_as_the_client_plays_them(tmp_path: Path) -> None:
    _write_lookups(tmp_path)
    lookups = LookupOwner(tmp_path)
    assert emote_document(0, lookups) is None
    assert emote_document(28, lookups) == {"state": 28, "animation": "EmoteWork", "problem": None}
    assert emote_document(13, lookups) == {"state": 13, "animation": None, "problem": "never_as_state"}
    assert emote_document(50, lookups) == {"state": 50, "animation": None, "problem": "no_animation"}
    # 233 (alpha-core's most used emote state) is not in 0.5.3's Emotes.dbc: the client ignores it.
    assert emote_document(233, lookups) == {"state": 233, "animation": None, "problem": "not_in_emotes"}
