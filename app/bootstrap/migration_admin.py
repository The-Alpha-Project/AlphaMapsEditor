#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Approving settings migrations one by one, and seeing where each one stands.

    python3.15 -m app.bootstrap.migration_admin promote 043 044   (make promote-migration N="043 044")
    python3.15 -m app.bootstrap.migration_admin status TEST_DB    (make migrations-status)

promote moves exactly the named files from sql/settings/pending/ up into sql/settings/, where the real
settings database takes them on the app's next status check (app/bootstrap/migrations.py). It never moves
pending/ as a whole: every number must be named, and it checks them all before it moves any. It refuses:
  - no number, or something that is not a three-digit number;
  - a number with no file in pending/, or one that is already in sql/settings/;
  - a number while a lower one stays in pending/: migrate() applies only versions above the database's
    highest, so the lower one would never run on the real database once the higher one has.

status lists every migration file as pending (in pending/), approved (in sql/settings/) and, for the test
and the real settings database, whether schema_version records it. It also names versions a database
recorded with no file, and approved files a database skipped (below its highest version, never applied).
"""

import re
import sys
from dataclasses import dataclass
from pathlib import Path

import pymysql

from app.bootstrap.migrations import MIGRATION_CONNECTIONS, MigrationError, list_migration_files
from app.config import ConfigError, load_config
from app.database.pool import ConnectionPool
from app.database.queries import fetch_all, fetch_one, quote_identifier

NUMBER = re.compile(r"^\d{3}$")


@dataclass(frozen=True)
class Move:
    source: Path
    target: Path


def plan_promotion(numbers: list[str], settings_dir: Path) -> list[Move]:
    """The moves for exactly these numbers, or MigrationError naming what is wrong. Moves nothing."""
    if not numbers:
        raise MigrationError('name the migrations to promote, e.g. N="043 044"')
    bad = [number for number in numbers if NUMBER.match(number) is None]
    if bad:
        raise MigrationError(f"not a three-digit migration number: {', '.join(bad)}")
    wanted = {int(number) for number in numbers}
    pending = {m.version: m.path for m in list_migration_files(settings_dir / "pending")}
    approved = {migration.version for migration in list_migration_files(settings_dir)}
    missing = sorted(version for version in wanted if version not in pending)
    if missing:
        where = ["already in sql/settings/" if v in approved else "not in pending/" for v in missing]
        raise MigrationError("; ".join(f"{v:03d} {w}" for v, w in zip(missing, where, strict=True)))
    left_below = sorted(v for v in pending if v not in wanted and v < max(wanted))
    if left_below:
        raise MigrationError(
            f"{', '.join(f'{v:03d}' for v in left_below)} would stay in pending/ below {max(wanted):03d}: "
            "the real database would never apply it. Promote it too, or renumber."
        )
    return [Move(pending[v], settings_dir / pending[v].name) for v in sorted(wanted)]


def promote(numbers: list[str], settings_dir: Path) -> list[Move]:
    moves = plan_promotion(numbers, settings_dir)
    for move in moves:
        move.source.rename(move.target)
    return moves


@dataclass(frozen=True)
class Row:
    version: int
    name: str
    state: str  # "pending" or "approved", or "no file" for a version a database recorded without one
    test: str
    real: str


def applied_versions(server_pool: ConnectionPool, database: str) -> set[int] | None:
    """The versions schema_version records, or None when the database or the table does not exist."""
    table = fetch_one(
        server_pool,
        "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = %s AND TABLE_NAME = %s",
        (database, "schema_version"),
    )
    if table is None:
        return None
    rows = fetch_all(server_pool, f"SELECT version FROM {quote_identifier(database)}.schema_version")
    return {int(row["version"]) for row in rows}


def _cell(version: int, state: str, applied: set[int] | None, takes_pending: bool) -> str:
    if applied is None:
        return "no database"
    if version in applied:
        return "applied"
    if state == "pending" and not takes_pending:
        return "-"
    return "SKIPPED" if applied and version < max(applied) else "not yet"


def status_rows(settings_dir: Path, test: set[int] | None, real: set[int] | None) -> list[Row]:
    """One row per file and per recorded version without a file. Only the test database takes pending/."""
    files = {m.version: (m.path.name, "approved") for m in list_migration_files(settings_dir)}
    files |= {m.version: (m.path.name, "pending") for m in list_migration_files(settings_dir / "pending")}
    recorded = (test or set()) | (real or set())
    for version in recorded - files.keys():
        files[version] = ("", "no file")
    return [
        Row(version, name, state, _cell(version, state, test, True), _cell(version, state, real, False))
        for version, (name, state) in sorted(files.items())
    ]


def print_status(rows: list[Row], test_name: str, real_name: str) -> None:
    width = max((len(row.name) for row in rows), default=4)
    print(f"{'file':<{width}}  {'state':<9} {test_name:<20} {real_name}")
    for row in rows:
        name = row.name or f"{row.version:03d} (recorded, no file)"
        print(f"{name:<{width}}  {row.state:<9} {row.test:<20} {row.real}")


def _status(test_name: str) -> int:
    config = load_config()
    server_pool = ConnectionPool(config.database, database=None, max_size=MIGRATION_CONNECTIONS)
    real_name = config.database.settings_database
    if real_name == test_name:
        raise ConfigError(f"DB_NAME is the test settings database {test_name}: run without the test env")
    test = applied_versions(server_pool, test_name)
    real = applied_versions(server_pool, real_name)
    print_status(status_rows(config.settings_sql_dir, test, real), test_name, real_name)
    return 0


def main(argv: list[str]) -> int:
    try:
        if len(argv) >= 1 and argv[0] == "promote":
            for move in promote(" ".join(argv[1:]).split(), load_config().settings_sql_dir):
                print(f"promoted {move.source.name}: pending/ -> sql/settings/")
            return 0
        if len(argv) == 2 and argv[0] == "status":
            return _status(argv[1])
    except (ConfigError, MigrationError, pymysql.MySQLError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    usage = "usage: python3.15 -m app.bootstrap.migration_admin {promote NNN [NNN ...] | status TEST_DB}"
    print(usage, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
