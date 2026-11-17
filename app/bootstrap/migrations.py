#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Create and migrate AlphaMapsEdit's own settings database.

Files in sql/settings/ are named NNN_description.sql. NNN is the version.
A file runs once: after it succeeds its version is stored in schema_version,
and later runs only apply files with a higher version. That makes migrate()
safe to call on every start (the app does, and its status monitor again every
check).

sql/settings/pending/ holds the migrations of a step not approved yet: only the
test settings database gets them (`make test-db`, app/bootstrap/test_world.py
passes pending_dir); the app never reads that folder. Approving the step moves
them up into sql/settings/, and the real settings database takes them on its
next check. A pending migration dropped before approval is simply deleted.

This module never touches alpha-core's databases.
"""

import logging
import re
from dataclasses import dataclass
from pathlib import Path

from app.config import DatabaseConfig
from app.database.pool import ConnectionPool
from app.database.queries import execute, fetch_one, quote_identifier
from app.database.scripts import run_sql_script

log = logging.getLogger(__name__)

MIGRATION_NAME = re.compile(r"^(\d{3})_[a-z0-9_]+\.sql$")
MAX_MIGRATION_FILES = 999
MIGRATION_LOCK_NAME = "alphamapsedit_migrate"
MIGRATION_LOCK_TIMEOUT_SECONDS = 30
# migrate() holds the lock on one connection and works on another: server pools need at least this.
MIGRATION_CONNECTIONS = 2


class MigrationError(Exception):
    """A migration file is invalid or failed to apply."""


@dataclass(frozen=True)
class MigrationFile:
    version: int
    path: Path


@dataclass(frozen=True)
class MigrationResult:
    database_created: bool
    applied_versions: list[int]
    schema_version: int


def list_migration_files(directory: Path) -> list[MigrationFile]:
    """All migration files in version order. Rejects bad names and duplicates."""
    if not directory.is_dir():
        raise MigrationError(f"migration directory not found: {directory}")
    paths = sorted(directory.glob("*.sql"))
    if len(paths) > MAX_MIGRATION_FILES:
        raise MigrationError(f"more than {MAX_MIGRATION_FILES} files in {directory}")

    files: list[MigrationFile] = []
    for path in paths:
        match = MIGRATION_NAME.match(path.name)
        if match is None:
            raise MigrationError(f"bad migration file name (want NNN_name.sql): {path.name}")
        files.append(MigrationFile(version=int(match.group(1)), path=path))

    versions = [migration.version for migration in files]
    if len(versions) != len(set(versions)):
        raise MigrationError(f"two migration files share a version number in {directory}")
    return files


def database_exists(server_pool: ConnectionPool, name: str) -> bool:
    row = fetch_one(
        server_pool,
        "SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = %s",
        (name,),
    )
    return row is not None


def current_schema_version(server_pool: ConnectionPool, database: str) -> int:
    """Highest applied version, or 0 if schema_version does not exist yet."""
    table = fetch_one(
        server_pool,
        "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = %s AND TABLE_NAME = %s",
        (database, "schema_version"),
    )
    if table is None:
        return 0
    row = fetch_one(
        server_pool,
        f"SELECT COALESCE(MAX(version), 0) AS version FROM {quote_identifier(database)}.schema_version",
    )
    assert row is not None, "MAX() always returns a row"
    return int(row["version"])


def migrate(
    config: DatabaseConfig,
    server_pool: ConnectionPool,
    migrations_dir: Path,
    create_if_missing: bool,
    pending_dir: Path | None = None,
) -> MigrationResult:
    """Bring the settings database up to the newest file in migrations_dir (and pending_dir: the test
    settings database only).

    Holds a MariaDB named lock while working, so two processes cannot run the
    same migration at once.
    """
    assert server_pool.max_size >= MIGRATION_CONNECTIONS, "migrate() needs a lock and a work connection"
    files = list_migration_files(migrations_dir)
    if pending_dir is not None and pending_dir.is_dir():
        files = sorted([*files, *list_migration_files(pending_dir)], key=lambda migration: migration.version)
        versions = [migration.version for migration in files]
        if len(versions) != len(set(versions)):
            raise MigrationError(f"a pending migration in {pending_dir} shares a version number")
    with server_pool.connection() as lock_conn:
        with lock_conn.cursor() as cursor:
            cursor.execute(
                "SELECT GET_LOCK(%s, %s) AS got", (MIGRATION_LOCK_NAME, MIGRATION_LOCK_TIMEOUT_SECONDS)
            )
            got_lock = cursor.fetchone()
        if got_lock is None or got_lock["got"] != 1:
            raise MigrationError("timed out waiting for another process to finish migrating")
        try:
            return _migrate_locked(config, server_pool, files, create_if_missing)
        finally:
            with lock_conn.cursor() as cursor:
                cursor.execute("SELECT RELEASE_LOCK(%s)", (MIGRATION_LOCK_NAME,))


def _migrate_locked(
    config: DatabaseConfig, server_pool: ConnectionPool, files: list[MigrationFile], create_if_missing: bool
) -> MigrationResult:
    database = config.settings_database
    created = False
    if not database_exists(server_pool, database):
        if not create_if_missing:
            raise MigrationError(f"database {database} does not exist (run make db-init)")
        log.info("creating settings database %s", database)
        execute(
            server_pool,
            f"CREATE DATABASE {quote_identifier(database)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci",
        )
        created = True

    version = current_schema_version(server_pool, database)
    applied: list[int] = []
    for migration in files:
        if migration.version <= version:
            continue
        _apply_one(config, server_pool, migration)
        applied.append(migration.version)
        version = migration.version
    return MigrationResult(database_created=created, applied_versions=applied, schema_version=version)


def _apply_one(config: DatabaseConfig, server_pool: ConnectionPool, migration: MigrationFile) -> None:
    database = config.settings_database
    log.info("applying migration %s", migration.path.name)
    script = migration.path.read_text(encoding="utf-8")
    try:
        run_sql_script(config, database, script)
    except Exception as error:
        raise MigrationError(f"{migration.path.name} failed: {error}") from error
    execute(
        server_pool,
        f"INSERT INTO {quote_identifier(database)}.schema_version (version, filename) VALUES (%s, %s)",
        (migration.version, migration.path.name),
    )
