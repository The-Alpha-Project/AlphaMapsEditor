#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Adding and deleting NPC spawns (and a spawn's addon row with it) through the edit service, on a fake
transaction (edit UI step 3)."""

import re
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import pytest

import app.edits.service as service_module
from app.edits.field_owner import FieldEditRefused
from app.edits.service import Change, EditService
from app.events.hub import EventHub
from app.spawns.creatures.addons import CreatureAddons
from app.spawns.creatures.owner import NEW_SPAWN_DEFAULTS, CreatureSpawns
from app.spawns.creatures.paths import CreaturePaths
from app.spawns.creatures.rows import blocking, references_to
from libs.wdt.geometry import tile_of

NEW = {
    "spawn_entry1": 241,
    **NEW_SPAWN_DEFAULTS,
    "mana_percent": 0.0,
    "map": 0,
    "position_x": -9462.0,
    "position_y": 1.0,
    "position_z": 63.85,
    "orientation": 1.5,
}
REMY = 80326


class _Settings:
    def get_value(self, key: str) -> object:
        return "alpha_world_test"


class _World:
    """A tiny spawns_creatures and creature_addon, a pool table and a formation table, answering the SQL the
    owners send."""

    def __init__(self, pooled: frozenset[int] = frozenset(), grouped: frozenset[int] = frozenset()) -> None:
        self.tables: dict[str, dict[int, dict[str, Any]]] = {
            "spawns_creatures": {REMY: {"spawn_id": REMY, **NEW}},
            "creature_addon": {REMY: {"guid": REMY, "display_id": 0, "stand_state": 1}},
        }
        self.pooled = pooled
        self.grouped = grouped
        self.last = 0
        self.written: list[str] = []
        self.paths: dict[int, list[tuple[Any, ...]]] = {}

    def fetch_one(self, sql: str, params: tuple[Any, ...] = ()) -> dict[str, Any] | None:
        if "information_schema" in sql:
            return {"ENGINE": "InnoDB"}
        if "LAST_INSERT_ID" in sql:
            return {"id": self.last}
        if "creature_template" in sql:
            return {"entry": params[0]} if params[0] in (241, 6) else None
        for table, rows in self.tables.items():
            if f"`alpha_world_test`.{table} WHERE" in sql:
                found = rows.get(params[0])
                return dict(found) if found is not None else None
        raise AssertionError(sql)

    def fetch_all(self, sql: str, params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
        if "information_schema" in sql:
            return [
                {"name": "pool_creature", "engine": "MyISAM"},
                {"name": "creature_groups", "engine": "InnoDB"},
                {"name": "npc_gossip", "engine": "InnoDB"},
            ]
        if "pool_creature" in sql:
            return [{"pool_entry": 12, "description": "a pool"}] if params[0] in self.pooled else []
        if "creature_groups" in sql:
            return [{"leader_guid": 1, "member_guid": params[0]}] if params[0] in self.grouped else []
        if "npc_gossip" in sql:
            return [{"textid": 8}] if params[0] == REMY else []
        if "creature_movement" in sql:
            columns = ("x", "y", "z", "o", "w", "d", "s")
            return [
                {
                    "point": n,
                    **dict(
                        zip(
                            (
                                "position_x",
                                "position_y",
                                "position_z",
                                "orientation",
                                "waittime",
                                "wander_distance",
                                "script_id",
                            ),
                            node[2:],
                            strict=True,
                        )
                    ),
                }
                for n, node in enumerate(self.paths.get(params[0], []), start=1)
                if columns
            ]
        raise AssertionError(sql)

    def execute(self, sql: str, params: tuple[Any, ...] = ()) -> int:
        self.written.append(sql)
        if "creature_movement" in sql:
            if sql.startswith("DELETE"):
                self.paths.pop(params[0], None)
            else:
                self.paths.setdefault(params[0], []).append(params)
            return 1
        for table, rows in self.tables.items():
            if sql.startswith(f"INSERT INTO `alpha_world_test`.{table}"):
                columns = re.findall(r"`(\w+)`", sql.split("(", 1)[1].split(")")[0])
                self.last = 4100001
                key = "spawn_id" if table == "spawns_creatures" else "guid"
                rows[self.last] = {key: self.last, **dict(zip(columns, params, strict=True))}
            elif sql.startswith(f"DELETE FROM `alpha_world_test`.{table}"):
                del rows[params[0]]
        if "edit_batch" in sql:
            self.last = 7
        return 1


def _service(monkeypatch: pytest.MonkeyPatch, world: _World) -> EditService:
    @contextmanager
    def fake_transaction(pool: object) -> Iterator[_World]:
        yield world

    monkeypatch.setattr(service_module, "transaction", fake_transaction)
    owners = {
        "creature": CreatureSpawns(None, _Settings()),  # type: ignore[arg-type]
        "creature_addon": CreatureAddons(None, _Settings()),  # type: ignore[arg-type]
        "creature_movement": CreaturePaths(_Settings()),  # type: ignore[arg-type]
    }
    return EditService(None, "alphamapsedit_test", owners, EventHub())  # type: ignore[arg-type]


def test_a_new_npc_gets_its_real_id_its_tile_and_is_answered_under_its_temporary_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = _World()
    saved = _service(monkeypatch, world).save([Change("creature", -1, "__exists", False, NEW)], "test")
    row = saved.rows["creature"]["-1"]["__exists"]
    assert row["spawn_id"] == 4100001 and row["spawn_entry1"] == 241 and row["movement_type"] == 0
    assert world.tables["spawns_creatures"][4100001]["position_z"] == 63.85
    assert saved.affected["creature"]["keys"] == [4100001]
    assert saved.affected["creature"]["tiles"] == [[0, *tile_of(-9462.0, 1.0)]]


def test_a_new_npc_needs_its_place_a_known_type_and_a_temporary_id(monkeypatch: pytest.MonkeyPatch) -> None:
    service = _service(monkeypatch, _World())
    without_place = {k: v for k, v in NEW.items() if k != "position_z"}
    with pytest.raises(FieldEditRefused, match="needs position_z"):
        service.save([Change("creature", -1, "__exists", False, without_place)], "test")
    with pytest.raises(FieldEditRefused, match="creature_template has no row 99999"):
        service.save([Change("creature", -1, "__exists", False, {**NEW, "spawn_entry1": 99999})], "test")
    with pytest.raises(FieldEditRefused, match="Respawn|spawntimesecsmin is above"):
        service.save([Change("creature", -1, "__exists", False, {**NEW, "spawntimesecsmin": 900})], "test")
    with pytest.raises(ValueError, match="alone"):
        service.save(
            [Change("creature", -1, "__exists", False, NEW), Change("creature", -1, "movement_type", 0, 1)],
            "test",
        )


def test_a_pooled_or_formation_npc_cannot_be_deleted(monkeypatch: pytest.MonkeyPatch) -> None:
    world = _World(pooled=frozenset({REMY}))
    with pytest.raises(FieldEditRefused, match=r"pool_creature \(MyISAM\) pool 12"):
        _service(monkeypatch, world).save([Change("creature", REMY, "__exists", True, False)], "test")
    world = _World(grouped=frozenset({REMY}))
    with pytest.raises(FieldEditRefused, match="walks in a formation"):
        _service(monkeypatch, world).save([Change("creature", REMY, "__exists", True, False)], "test")
    assert REMY in world.tables["spawns_creatures"]


def test_an_npc_and_its_addon_go_together_and_the_reverse_patch_inserts_them(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = _World()
    spawns = CreatureSpawns(None, _Settings())  # type: ignore[arg-type]
    saved = _service(monkeypatch, world).save(
        [
            Change("creature", REMY, "__exists", True, False),
            Change("creature_addon", REMY, "__exists", True, False),
        ],
        "test",
    )
    assert REMY not in world.tables["spawns_creatures"] and REMY not in world.tables["creature_addon"]
    assert saved.affected["creature"]["gone"] == [REMY]
    old = {"spawn_id": REMY, **NEW}
    reverse = spawns.patch_statements(
        [
            {
                "database": "alpha_world_test",
                "table": "spawns_creatures",
                "key": {"spawn_id": REMY},
                "column": "__exists",
                "value": old,
                "was": False,
            }
        ]
    )
    assert reverse[0].startswith(
        "INSERT INTO `alpha_world_test`.`spawns_creatures` (`spawn_id`, `spawn_entry1`"
    )
    forward = CreatureAddons(None, _Settings()).patch_statements(  # type: ignore[arg-type]
        [
            {
                "database": "alpha_world_test",
                "table": "creature_addon",
                "key": {"guid": REMY},
                "column": "__exists",
                "value": False,
                "was": {"guid": REMY, "stand_state": 1},
            }
        ]
    )
    assert forward == [f"DELETE FROM `alpha_world_test`.`creature_addon` WHERE `guid` = {REMY};"]


def test_the_references_name_gossip_and_formations() -> None:
    found = references_to(_World(grouped=frozenset({REMY})), "alpha_world_test", REMY)
    assert [(r.table, r.why) for r in found] == [
        ("creature_groups", "walks in a formation"),
        ("npc_gossip", "its gossip text"),
    ]
    assert [r.table for r in blocking(found)] == ["creature_groups"]


def test_a_new_npcs_own_looks_and_path_are_written_under_its_real_id(monkeypatch: pytest.MonkeyPatch) -> None:
    world = _World()
    path = [[-1, -9462.0, 1.0, 63.85, 0.0, 6000, 0.0, 0], [-2, -9450.0, 5.0, 63.9, 0.0, 0, 0.0, 0]]
    saved = _service(monkeypatch, world).save(
        [  # the dependent rows first, as a page may send them: the spawn still goes first
            Change("creature_addon", -1, "stand_state", 0, 1),
            Change("creature_movement", -1, "points", [], path),
            Change("creature", -1, "__exists", False, NEW),
        ],
        "test",
    )
    assert world.tables["creature_addon"][4100001]["stand_state"] == 1
    assert [node[1] for node in world.paths[4100001]] == [1, 2]
    assert world.paths[4100001][0][6] == 6000
    assert saved.rows["creature_addon"]["-1"]["stand_state"] == 1
    assert saved.affected["creature_path"]["keys"] == [4100001]


def test_a_new_npcs_own_row_needs_the_npc_in_the_same_save(monkeypatch: pytest.MonkeyPatch) -> None:
    with pytest.raises(ValueError, match="belongs to a new creature row that is not in the save"):
        _service(monkeypatch, _World()).save([Change("creature_addon", -1, "stand_state", 0, 1)], "test")
