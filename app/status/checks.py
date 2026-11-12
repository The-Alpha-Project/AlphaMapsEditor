#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The individual readiness checks. Each returns a CheckResult and never raises
for an expected failure (server down, database missing); unexpected errors
are caught by the monitor and reported with their message.

Messages are shown on the status page, so they are in Swedish.
"""

import json
from dataclasses import dataclass
from pathlib import Path

import pymysql

from app.bootstrap.migrations import MigrationError, migrate
from app.config import DatabaseConfig
from app.database.pool import ConnectionPool
from app.database.queries import fetch_all, fetch_one

OK = "ok"
WAITING = "waiting"
MISSING = "missing"
ERROR = "error"

# Tables AlphaMapsEdit needs from alpha-core (verified against alpha-core's
# etc/databases/world/world.sql and etc/databases/dbc/dbc.sql).
REQUIRED_WORLD_TABLES = ("spawns_creatures", "spawns_gameobjects", "creature_template", "gameobject_template")
REQUIRED_DBC_TABLES = ("Map", "AreaTable", "CreatureDisplayInfo", "GameObjectDisplayInfo")

CACHE_MANIFEST = "manifest.json"


@dataclass(frozen=True)
class CheckResult:
    state: str
    message: str


def check_mariadb(server_pool: ConnectionPool) -> CheckResult:
    try:
        row = fetch_one(server_pool, "SELECT VERSION() AS version")
    except pymysql.MySQLError as error:
        return CheckResult(WAITING, f"Cannot reach MariaDB: {error}")
    assert row is not None, "SELECT VERSION() always returns a row"
    return CheckResult(OK, f"Connected, MariaDB {row['version']}")


def check_settings_database(
    config: DatabaseConfig, server_pool: ConnectionPool, migrations_dir: Path
) -> CheckResult:
    """Create the settings database if missing and apply new migrations."""
    try:
        result = migrate(config, server_pool, migrations_dir, create_if_missing=True)
    except (MigrationError, pymysql.MySQLError) as error:
        return CheckResult(ERROR, f"Migration failed: {error}")
    message = f"{config.settings_database}, schema version {result.schema_version}"
    if result.database_created:
        message += " (created now)"
    if result.applied_versions:
        message += f", applied {', '.join(str(v) for v in result.applied_versions)}"
    return CheckResult(OK, message)


def check_alpha_database(
    server_pool: ConnectionPool, database: str, required: tuple[str, ...]
) -> CheckResult:
    """Is alpha-core's database there, with the tables we need and can read?"""
    try:
        schema = fetch_one(
            server_pool,
            "SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = %s",
            (database,),
        )
        if schema is None:
            return CheckResult(
                WAITING, f"Waiting for alpha-core: database {database} does not exist (or is not readable)"
            )
        placeholders = ", ".join(["%s"] * len(required))
        rows = fetch_all(
            server_pool,
            "SELECT TABLE_NAME FROM information_schema.TABLES "
            f"WHERE TABLE_SCHEMA = %s AND TABLE_NAME IN ({placeholders})",
            (database, *required),
        )
    except pymysql.MySQLError as error:
        return CheckResult(WAITING, f"Cannot read {database}: {error}")

    found = {row["TABLE_NAME"] for row in rows}
    missing = [table for table in required if table not in found]
    if missing:
        return CheckResult(WAITING, f"Waiting for alpha-core: {database} lacks {', '.join(missing)}")
    return CheckResult(OK, f"{database}: all {len(required)} tables present")


def check_cache(cache_dir: Path) -> CheckResult:
    """Is cache/ fully extracted? The extractor writes manifest.json last."""
    manifest_path = cache_dir / CACHE_MANIFEST
    if not manifest_path.is_file():
        return CheckResult(MISSING, "The cache is not extracted. Run: make extract")
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        return CheckResult(ERROR, f"Cannot read {CACHE_MANIFEST}: {error}")
    if not isinstance(manifest, dict) or manifest.get("complete") is not True:
        return CheckResult(MISSING, "The extraction is not complete. Run: make extract")
    return CheckResult(OK, f"Extracted, version {manifest.get('version', '?')}")
