#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The GO inspector's detail without a database: rows in, the endpoint's document out."""

from pathlib import Path

from app.lookups.owner import LookupOwner
from app.spawns.gameobjects.owner import _detail
from app.spawns.gameobjects.types import data_labels, flag_names, spawn_flag_names, type_name
from app.spawns.routes import gameobject_detail_document
from tests.app.test_spawns import _write_lookups


def _row(**overrides: object) -> dict[str, object]:
    row: dict[str, object] = {
        "spawn_id": 42495,
        "spawn_entry": 31,
        "spawn_map": 0,
        "spawn_positionX": -9253.08,
        "spawn_positionY": -3404.9,
        "spawn_positionZ": 104.348,
        "spawn_orientation": 0.5,
        "spawn_rotation0": 0.0,
        "spawn_rotation1": 0.0,
        "spawn_rotation2": 0.0,
        "spawn_rotation3": 0.0,
        "spawn_spawntimemin": 2,
        "spawn_spawntimemax": 5,
        "spawn_animprogress": 100,
        "spawn_state": 1,
        "spawn_flags": 0x0C,
        "spawn_visibility_mod": None,
        "ignored": 0,
        "entry": 31,
        "type": 3,
        "displayId": 199,
        "name": "Old Chest",
        "faction": 0,
        "flags": 0x02,
        "size": 1.2,
        **{f"data{i}": 0 for i in range(10)},
        "data1": 9597,
        "mingold": 1,
        "maxgold": 9,
        "script_name": "",
    }
    row.update(overrides)
    return row


def test_detail_document_names_and_labels(tmp_path: Path) -> None:
    _write_lookups(tmp_path)
    detail = _detail(
        _row(),
        [{"quest": 248, "title": "Looking Further", "quest_ignored": 0}],
        [{"quest": 7, "title": None, "quest_ignored": 0}],
        [{"kind": "spawn", "pool_entry": 327, "chance": 0.0, "description": "Mushrooms", "flags": 0}],
    )
    document = gameobject_detail_document(detail, LookupOwner(tmp_path))
    assert document["id"] == 42495 and document["map"] == 0
    assert document["rotation"]["stored"] == [0.0, 0.0, 0.0, 0.0]
    assert document["rotation"]["sent"][2] != 0.0  # from the orientation, as alpha-core sends it
    spawn = document["spawn"]
    assert spawn["respawn_min"] == 2 and spawn["respawn_max"] == 5 and spawn["visibility_mod"] is None
    assert spawn["flag_names"] == ["Random respawn time", "Dynamic respawn time"]
    assert spawn["pools"][0]["pool"] == 327
    template = document["template"]
    assert template["type_name"] == "Chest" and template["flag_names"] == ["Locked"]
    assert template["data"][1] == {
        "index": 1,
        "value": 9597,
        "label": "Loot template",
        "widget": "loot",
        "ref_label": None,
    }
    assert template["data"][3]["label"] is None  # alpha-core does not read data3 of a chest
    assert document["display"]["model"] == "models/v5/world/firewood.glb"
    assert document["quests"]["starts"] == [{"quest": 248, "title": "Looking Further", "ignored": False}]
    assert document["quests"]["ends"][0]["title"] is None  # a relation to a quest the template lacks


def test_detail_without_template(tmp_path: Path) -> None:
    missing = {key: None for key in ("entry", "type", "displayId", "name", "faction", "flags", "size")}
    detail = _detail(_row(**missing), [], [], [])
    document = gameobject_detail_document(detail, LookupOwner(tmp_path))
    assert document["template"] is None and document["display"] is None
    assert document["entry"] == 31


def test_names() -> None:
    assert type_name(0) == "Door" and type_name(99) == "Unknown (99)"
    assert flag_names(0x05) == ["In use", "Untargetable"]
    assert flag_names(0x100) == ["0x100 (unknown)"]
    assert spawn_flag_names(0x02) == ["Disabled (alpha-core does not spawn it)"]
    assert data_labels(5) == {}
