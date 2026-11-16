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
        ("spawn_animprogress", 5),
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
    assert result.affected["keys"] == {"gameobject": [26242]}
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
