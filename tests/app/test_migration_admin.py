#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-

from pathlib import Path

import pytest

from app.bootstrap.migration_admin import plan_promotion, promote, status_rows
from app.bootstrap.migrations import MigrationError


def settings(tmp_path: Path, approved: list[str], pending: list[str]) -> Path:
    (tmp_path / "pending").mkdir()
    for name in approved:
        (tmp_path / name).write_text("SELECT 1;")
    for name in pending:
        (tmp_path / "pending" / name).write_text("SELECT 1;")
    return tmp_path


def test_promotes_only_the_named_files(tmp_path: Path) -> None:
    root = settings(tmp_path, ["001_a.sql"], ["002_b.sql", "003_c.sql"])
    moves = promote(["002"], root)
    assert [move.target.name for move in moves] == ["002_b.sql"]
    assert (root / "002_b.sql").is_file()
    assert sorted(path.name for path in (root / "pending").iterdir()) == ["003_c.sql"]


def test_several_numbers_in_one_go(tmp_path: Path) -> None:
    root = settings(tmp_path, ["001_a.sql"], ["002_b.sql", "003_c.sql"])
    promote(["003", "002"], root)
    assert not list((root / "pending").iterdir())


@pytest.mark.parametrize(
    ("numbers", "message"),
    [
        ([], "name the migrations"),
        (["*"], "not a three-digit"),
        (["2"], "not a three-digit"),
        (["pending"], "not a three-digit"),
        (["004"], "004 not in pending/"),
        (["001"], "001 already in sql/settings/"),
        (["003"], "002 would stay in pending/ below 003"),
    ],
)
def test_refuses_and_moves_nothing(tmp_path: Path, numbers: list[str], message: str) -> None:
    root = settings(tmp_path, ["001_a.sql"], ["002_b.sql", "003_c.sql"])
    with pytest.raises(MigrationError, match=message):
        promote(numbers, root)
    assert sorted(path.name for path in (root / "pending").iterdir()) == ["002_b.sql", "003_c.sql"]


def test_a_bad_number_stops_the_good_ones_too(tmp_path: Path) -> None:
    root = settings(tmp_path, ["001_a.sql"], ["002_b.sql"])
    with pytest.raises(MigrationError):
        plan_promotion(["002", "009"], root)
    assert (root / "pending" / "002_b.sql").is_file()


def test_status_per_database(tmp_path: Path) -> None:
    root = settings(tmp_path, ["001_a.sql", "002_b.sql", "003_c.sql"], ["004_d.sql"])
    rows = {row.version: row for row in status_rows(root, test={1, 2, 3, 4}, real={1, 3, 7})}
    assert (rows[1].state, rows[1].test, rows[1].real) == ("approved", "applied", "applied")
    assert rows[2].real == "SKIPPED"  # below the real database's highest, never applied: it never will be
    assert (rows[4].state, rows[4].test, rows[4].real) == ("pending", "applied", "-")
    assert rows[7].state == "no file"


def test_status_without_databases(tmp_path: Path) -> None:
    root = settings(tmp_path, ["001_a.sql"], ["002_b.sql"])
    rows = status_rows(root, test=None, real=set())
    assert [(row.test, row.real) for row in rows] == [("no database", "not yet"), ("no database", "-")]
