#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Adding and deleting game object spawns through the edit service, on a fake transaction (step 4.5a)."""

import re
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import pytest

import app.edits.service as service_module
from app.edits.service import Change, EditService
from app.events.hub import EventHub
from app.spawns.gameobjects.owner import EditRefused, GameObjectSpawns

NEW = {
    "spawn_entry": 3658,
    "spawn_map": 0,
    "spawn_positionX": -9462.0,
    "spawn_positionY": 1.0,
    "spawn_positionZ": 63.85,
    "spawn_orientation": 1.5,
    "spawn_rotation0": 0.0,
    "spawn_rotation1": 0.0,
    "spawn_rotation2": 0.0,
    "spawn_rotation3": 0.0,
    "spawn_spawntimemin": 300,
    "spawn_spawntimemax": 300,
    "spawn_animprogress": 100,
    "spawn_state": 1,
    "spawn_flags": 0,
    "spawn_visibility_mod": 0.0,
    "ignored": 0,
}


class _Settings:
    def get_value(self, key: str) -> object:
        return "alpha_world_test"


class _World:
    """A tiny spawns_gameobjects, a pool table and a script table, answering the SQL the owner sends."""

    def __init__(self, pooled: set[int], scripted: set[int]) -> None:
        self.rows: dict[int, dict[str, Any]] = {26242: {"spawn_id": 26242, **NEW, "spawn_entry": 1560}}
        self.pooled = pooled
        self.scripted = scripted
        self.next_id = 4000011
        self.last = 0
        self.written: list[str] = []

    def fetch_one(self, sql: str, params: tuple[Any, ...] = ()) -> dict[str, Any] | None:
        if "information_schema" in sql:
            return {"ENGINE": "InnoDB"}
        if "LAST_INSERT_ID" in sql:
            return {"id": self.last}
        if "FROM `alpha_world_test`.spawns_gameobjects WHERE spawn_id" in sql:
            found = self.rows.get(params[0])
            return dict(found) if found is not None else None
        if "gameobject_template" in sql:
            return {"entry": params[0]}
        raise AssertionError(sql)

    def fetch_all(self, sql: str, params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
        if "information_schema" in sql:
            return [
                {"name": "pool_gameobject", "engine": "MyISAM"},
                {"name": "event_scripts", "engine": "InnoDB"},
            ]
        if "pool_gameobject" in sql:
            return [{"pool_entry": 3405, "description": "a pool"}] if params[0] in self.pooled else []
        if "event_scripts" in sql:
            spawn = params[len(params) - 3]
            return (
                [{"id": 2609, "command": 11, "datalong": spawn, "target_type": 0, "target_param1": 0}]
                if spawn in self.scripted
                else []
            )
        raise AssertionError(sql)

    def execute(self, sql: str, params: tuple[Any, ...] = ()) -> int:
        self.written.append(sql)
        if sql.startswith("INSERT INTO `alpha_world_test`.spawns_gameobjects"):
            columns = re.findall(r"`(\w+)`", sql.split("(", 1)[1].split(")")[0])
            self.last = self.next_id
            self.rows[self.last] = {"spawn_id": self.last, **dict(zip(columns, params, strict=True))}
        elif sql.startswith("DELETE FROM `alpha_world_test`.spawns_gameobjects"):
            del self.rows[params[0]]
        elif "LAST_INSERT_ID" not in sql and "edit_" in sql and "edit_batch" in sql:
            self.last = 7
        return 1


def _service(monkeypatch: pytest.MonkeyPatch, world: _World) -> EditService:
    @contextmanager
    def fake_transaction(pool: object) -> Iterator[_World]:
        yield world

    monkeypatch.setattr(service_module, "transaction", fake_transaction)
    owner = GameObjectSpawns(None, _Settings())  # type: ignore[arg-type]
    return EditService(None, "alphamapsedit_test", {"gameobject": owner}, EventHub())  # type: ignore[arg-type]


def test_a_new_spawn_gets_its_real_id_and_is_answered_under_its_temporary_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = _World(set(), set())
    saved = _service(monkeypatch, world).save([Change("gameobject", -1, "__exists", False, NEW)], "test")
    row = saved.rows["gameobject"]["-1"]["__exists"]
    assert row["spawn_id"] == 4000011 and row["spawn_entry"] == 3658
    assert world.rows[4000011]["spawn_positionZ"] == 63.85
    assert saved.affected["gameobject"]["keys"] == [4000011]


def test_a_new_spawn_needs_its_place_and_a_temporary_id(monkeypatch: pytest.MonkeyPatch) -> None:
    service = _service(monkeypatch, _World(set(), set()))
    without_place = {k: v for k, v in NEW.items() if k != "spawn_positionZ"}
    with pytest.raises(EditRefused, match="needs spawn_positionZ"):
        service.save([Change("gameobject", -1, "__exists", False, without_place)], "test")
    with pytest.raises(ValueError, match="alone"):
        service.save(
            [Change("gameobject", -1, "__exists", False, NEW), Change("gameobject", -1, "spawn_state", 1, 0)],
            "test",
        )


def test_a_pooled_spawn_cannot_be_deleted(monkeypatch: pytest.MonkeyPatch) -> None:
    world = _World({26242}, set())
    with pytest.raises(EditRefused, match="pool_gameobject \\(MyISAM\\) pool 3405"):
        _service(monkeypatch, world).save([Change("gameobject", 26242, "__exists", True, False)], "test")
    assert 26242 in world.rows


def test_a_delete_with_only_innodb_references_goes_and_its_reverse_inserts_the_row(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = _World(set(), {26242})
    owner = GameObjectSpawns(None, _Settings())  # type: ignore[arg-type]
    assert [r.table for r in owner.references_to(world, 26242)] == ["event_scripts"]
    _service(monkeypatch, world).save([Change("gameobject", 26242, "__exists", True, False)], "test")
    assert 26242 not in world.rows
    old = {"spawn_id": 26242, **NEW}
    reverse = owner.patch_statements(
        [
            {
                "database": "alpha_world_test",
                "table": "spawns_gameobjects",
                "key": {"spawn_id": 26242},
                "column": "__exists",
                "value": old,
                "was": False,
            }
        ]
    )
    assert reverse[0].startswith(
        "INSERT INTO `alpha_world_test`.`spawns_gameobjects` (`spawn_id`, `spawn_entry`"
    )
    forward = owner.patch_statements(
        [
            {
                "database": "alpha_world_test",
                "table": "spawns_gameobjects",
                "key": {"spawn_id": 26242},
                "column": "__exists",
                "value": False,
                "was": old,
            }
        ]
    )
    assert forward == ["DELETE FROM `alpha_world_test`.`spawns_gameobjects` WHERE `spawn_id` = 26242;"]
