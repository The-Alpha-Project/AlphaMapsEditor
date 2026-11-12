#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-

from pathlib import Path

import pytest

from app.bootstrap.migrations import MigrationError, list_migration_files
from app.config import SETTINGS_SQL_DIR


def test_project_migrations_are_numbered_from_one_without_gaps() -> None:
    versions = [migration.version for migration in list_migration_files(SETTINGS_SQL_DIR)]
    assert versions == list(range(1, len(versions) + 1))


def test_bad_name_is_rejected(tmp_path: Path) -> None:
    (tmp_path / "1_schema.sql").write_text("SELECT 1;")
    with pytest.raises(MigrationError, match="bad migration file name"):
        list_migration_files(tmp_path)


def test_duplicate_version_is_rejected(tmp_path: Path) -> None:
    (tmp_path / "001_a.sql").write_text("SELECT 1;")
    (tmp_path / "001_b.sql").write_text("SELECT 1;")
    with pytest.raises(MigrationError, match="share a version"):
        list_migration_files(tmp_path)


def test_files_come_back_in_version_order(tmp_path: Path) -> None:
    for name in ("010_c.sql", "002_b.sql", "001_a.sql"):
        (tmp_path / name).write_text("SELECT 1;")
    assert [m.version for m in list_migration_files(tmp_path)] == [1, 2, 10]
