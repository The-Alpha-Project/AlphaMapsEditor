#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Saving edits without a database: the GO spawn owner's rules and the edit service's transaction (a fake)."""

import re
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import pytest

import app.edits.service as service_module
from app.edits.service import Change, EditError, EditService, save_or_conflicts, sql_literal
from app.events.hub import EventHub
from app.spawns.gameobjects.owner import EditRefused, GameObjectSpawns
from app.spawns.gameobjects.quest_links import GameObjectQuestLinks, QuestLinkRefused
from app.spawns.gameobjects.templates import GameObjectTemplates, TemplateEditRefused
from app.spawns.gameobjects.types import data_fields


class _Settings:
    def get_value(self, key: str) -> object:
        return "alpha_world"


class _Tx:
    """Answers the service's and the owner's SQL from a dict row; records what is written."""

    def __init__(self, row: dict[str, Any], engines: dict[tuple[str, str], str]) -> None:
        self.row = row
        self.engines = engines
        self.written: list[tuple[str, tuple[Any, ...]]] = []

    def fetch_one(self, sql: str, params: tuple[Any, ...] = ()) -> dict[str, Any] | None:
        if "information_schema" in sql:
            return {"ENGINE": self.engines.get((params[0], params[1]), "InnoDB")}
        if "FOR UPDATE" in sql:
            return dict(self.row)
        if "LAST_INSERT_ID" in sql:
            return {"id": 42}
        if "gameobject_template" in sql:
            return {"entry": params[0]} if params[0] == 3658 else None
        raise AssertionError(sql)

    def fetch_all(self, sql: str, params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
        raise AssertionError(sql)

    def execute(self, sql: str, params: tuple[Any, ...] = ()) -> int:
        self.written.append((sql, params))
        if sql.startswith("UPDATE"):
            columns = re.findall(r"`(\w+)` = %s", sql)
            self.row.update(zip(columns, params[:-1], strict=True))
        return 1


def _row() -> dict[str, Any]:
    return {
        "spawn_map": 0,
        "spawn_positionX": -9463.14,
        "spawn_positionY": -2.22515,
        "spawn_positionZ": 63.8205,
        "spawn_state": 1,
        "spawn_spawntimemin": 60,
        "spawn_spawntimemax": 60,
        "ignored": 0,
        "spawn_entry": 1560,
    }


def _service(monkeypatch: pytest.MonkeyPatch, tx: _Tx) -> tuple[EditService, EventHub]:
    @contextmanager
    def fake_transaction(pool: object) -> Iterator[_Tx]:
        yield tx

    monkeypatch.setattr(service_module, "transaction", fake_transaction)
    hub = EventHub()
    owner = GameObjectSpawns(None, _Settings())  # type: ignore[arg-type]
    return EditService(None, "alphamapsedit", {"gameobject": owner}, hub), hub  # type: ignore[arg-type]


def test_the_owner_refuses_what_it_does_not_take() -> None:
    owner = GameObjectSpawns(None, _Settings())  # type: ignore[arg-type]
    assert owner.edit_value("spawn_positionX", -9463) == -9463.0
    assert owner.edit_value("ignored", True) == 1
    for column, value in [
        ("spawn_animprogress", 300),
        ("spawn_map", 1),
        ("spawn_state", 3),
        ("spawn_flags", 0x10),
        ("spawn_positionZ", 1e9),
        ("spawn_spawntimemin", 1.5),
        ("spawn_entry", 0),
        ("spawn_orientation", "north"),
    ]:
        with pytest.raises(EditRefused):
            owner.edit_value(column, value)


def test_a_save_updates_the_row_logs_it_and_tells_the_hub(monkeypatch: pytest.MonkeyPatch) -> None:
    tx = _Tx(_row(), {})
    service, hub = _service(monkeypatch, tx)
    result = save_or_conflicts(
        service,
        [
            Change("gameobject", 26242, "spawn_positionX", -9463.14, -9462.64),
            Change("gameobject", 26242, "spawn_state", 1, 0),
        ],
        "test",
    )
    assert not isinstance(result, list)
    assert result.batch == 42
    assert result.rows == {"gameobject": {"26242": {"spawn_positionX": -9462.64, "spawn_state": 0}}}
    assert result.affected["gameobject"]["keys"] == [26242]
    assert result.affected["gameobject"]["tiles"] == [[0, 49, 32]]
    logged = [params for sql, params in tx.written if "edit_change" in sql]
    assert [(p[5], p[6], p[7]) for p in logged] == [
        ("spawn_positionX", "-9463.14", "-9462.64"),
        ("spawn_state", "1", "0"),
    ]
    assert hub.snapshot() == {"edits": 42}


def test_a_changed_row_is_a_conflict_and_nothing_is_written(monkeypatch: pytest.MonkeyPatch) -> None:
    row = _row()
    row["spawn_spawntimemin"] = row["spawn_spawntimemax"] = 120  # someone else saved meanwhile
    tx = _Tx(row, {})
    service, hub = _service(monkeypatch, tx)
    result = save_or_conflicts(service, [Change("gameobject", 26242, "spawn_spawntimemin", 60, 300)], "test")
    assert isinstance(result, list) and len(result) == 1
    assert (result[0].field, result[0].current, result[0].mine, result[0].reason) == (
        "spawn_spawntimemin",
        120,
        300,
        "changed",
    )
    assert tx.written == []
    assert hub.snapshot() == {}


def test_a_myisam_table_refuses_the_whole_save(monkeypatch: pytest.MonkeyPatch) -> None:
    tx = _Tx(_row(), {("alpha_world", "spawns_gameobjects"): "MyISAM"})
    service, _ = _service(monkeypatch, tx)
    with pytest.raises(EditError, match="MyISAM"):
        service.save([Change("gameobject", 26242, "spawn_state", 1, 0)], "test")
    assert tx.written == []


def test_rules_across_columns_and_tables(monkeypatch: pytest.MonkeyPatch) -> None:
    service, _ = _service(monkeypatch, _Tx(_row(), {}))
    with pytest.raises(EditRefused, match="above"):
        service.save([Change("gameobject", 26242, "spawn_spawntimemin", 60, 90)], "test")
    with pytest.raises(EditRefused, match="no entry"):
        service.save([Change("gameobject", 26242, "spawn_entry", 1560, 1)], "test")
    tx = _Tx(_row(), {})
    service, _ = _service(monkeypatch, tx)
    service.save([Change("gameobject", 26242, "spawn_entry", 1560, 3658)], "test")
    assert tx.row["spawn_entry"] == 3658


def test_sql_literals() -> None:
    assert sql_literal(None) == "NULL"
    assert sql_literal(True) == "1"
    assert sql_literal(-9462.64) == "-9462.64"
    assert sql_literal("it's") == "'it\\'s'"


def test_the_template_owner_takes_text_numbers_and_ranges() -> None:
    owner = GameObjectTemplates(None, _Settings())  # type: ignore[arg-type]
    assert owner.edit_value("name", "Old Chest") == "Old Chest"
    assert owner.edit_value("size", 2) == 2.0
    assert owner.edit_value("data3", 4294967295) == 4294967295
    for column, value in [
        ("name", "x" * 101),
        ("name", 5),
        ("type", 19),
        ("flags", 0x80),
        ("size", 0),
        ("data0", -1),
        ("data0", 1.5),
        ("script_name", "y" * 65),
        ("entry", 1),
    ]:
        with pytest.raises(TemplateEditRefused):
            owner.edit_value(column, value)


def test_quest_lists_are_sorted_sets_and_patch_as_deletes_and_inserts() -> None:
    owner = GameObjectQuestLinks(_Settings())  # type: ignore[arg-type]
    assert owner.edit_value("starts", [249, 248, 249]) == [248, 249]
    with pytest.raises(QuestLinkRefused):
        owner.edit_value("starts", [0])
    with pytest.raises(QuestLinkRefused):
        owner.edit_value("other", [1])
    lines = owner.patch_statements(
        [
            {
                "database": "alpha_world",
                "table": "gameobject_quest_starter",
                "key": {"entry": 31},
                "column": "starts",
                "value": [248, 300],
                "was": [248, 249],
            }
        ]
    )
    assert (
        lines[0]
        == "DELETE FROM `alpha_world`.`gameobject_quest_starter` WHERE `entry` = 31 AND `quest` IN (249);"
    )
    assert (
        lines[1]
        == "INSERT INTO `alpha_world`.`gameobject_quest_starter` (`entry`, `quest`) VALUES (31, 300);"
    )
    assert owner.edit_tables() == [
        ("alpha_world", "gameobject_quest_starter"),
        ("alpha_world", "gameobject_quest_finisher"),
    ]


def test_data_fields_are_edited_by_their_meaning() -> None:
    chest = {field["index"]: field["widget"] for field in data_fields(3)}
    assert (chest[0], chest[1], chest[7], chest[8], chest[3]) == (
        "lock",
        "loot",
        "gameobject_trap",
        "quest",
        "number",
    )
    door = {field["index"]: field["widget"] for field in data_fields(0)}
    assert (door[0], door[2]) == ("bool", "seconds65536")
    assert data_fields(7)[1]["widget"] == "chair_height"
    assert data_fields(13)[1] == {"index": 1, "label": "Cinematic", "widget": "number"}  # no name source
