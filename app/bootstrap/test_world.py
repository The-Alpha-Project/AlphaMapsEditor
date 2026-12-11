#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The test copy of alpha-core's world database, for automated tests that save (step 4): `make test-db`.

    DB_NAME=alphamapsedit_test python3.15 -m app.bootstrap.test_world recreate [source] [target]

Drops and makes `target` (default alpha_world_test) again as a copy of `source` (default alpha_world):
every table with its own definition and engine (CREATE TABLE ... LIKE, so MyISAM stays MyISAM), then its
rows. The source is only read. Then the settings database named by DB_NAME (it must be a test one: it ends
with _test) is dropped and made again with every migration, the pending ones too (sql/settings/pending/: a
step not approved yet, app/bootstrap/migrations.py), so a pending migration dropped before approval leaves
nothing behind; its alpha_core.world_database setting points at the copy, so an app
started with that DB_NAME (`make test-stack`) reads and writes only the copy, and logs its edits in the
test settings database.
"""

import logging
import sys

import pymysql

from app.bootstrap.migrations import MIGRATION_CONNECTIONS, migrate
from app.config import load_config
from app.database.pool import ConnectionPool
from app.database.queries import execute, fetch_all, quote_identifier

TEST_SUFFIX = "_test"
WORLD_SETTING = "alpha_core.world_database"

log = logging.getLogger(__name__)


def recreate(source: str, target: str) -> None:
    config = load_config()
    settings_database = config.database.settings_database
    if not target.endswith(TEST_SUFFIX) or not settings_database.endswith(TEST_SUFFIX):
        raise SystemExit(
            f"refused: {target} and DB_NAME ({settings_database}) must both end with {TEST_SUFFIX}"
        )
    if source == target:
        raise SystemExit("refused: the source and the copy are the same database")
    pool = ConnectionPool(config.database, database=None, max_size=MIGRATION_CONNECTIONS)
    src, dst = quote_identifier(source), quote_identifier(target)
    tables = fetch_all(
        pool,
        "SELECT TABLE_NAME AS name FROM information_schema.TABLES "
        "WHERE TABLE_SCHEMA = %s AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME",
        (source,),
    )
    if not tables:
        raise SystemExit(f"{source} has no tables")
    execute(pool, f"DROP DATABASE IF EXISTS {dst}")
    execute(pool, f"CREATE DATABASE {dst} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci")
    for row in tables:
        table = quote_identifier(str(row["name"]))
        execute(pool, f"CREATE TABLE {dst}.{table} LIKE {src}.{table}")
        execute(pool, f"INSERT INTO {dst}.{table} SELECT * FROM {src}.{table}")
    log.info("copied %d tables from %s to %s", len(tables), source, target)

    execute(pool, f"DROP DATABASE IF EXISTS {quote_identifier(settings_database)}")
    migrate(
        config.database,
        pool,
        config.settings_sql_dir,
        create_if_missing=True,
        pending_dir=config.settings_sql_dir / "pending",
    )
    settings = quote_identifier(settings_database)
    execute(
        pool, f"UPDATE {settings}.settings SET value = %s WHERE setting_key = %s", (target, WORLD_SETTING)
    )
    execute(pool, f"UPDATE {settings}.settings_version SET version = version + 1 WHERE id = 1")
    log.info("%s now reads and writes %s", settings_database, target)


def main(argv: list[str]) -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    if not argv or argv[0] != "recreate" or len(argv) > 3:
        print("usage: python3.15 -m app.bootstrap.test_world recreate [source] [target]", file=sys.stderr)
        return 2
    source = argv[1] if len(argv) > 1 else "alpha_world"
    target = argv[2] if len(argv) > 2 else "alpha_world" + TEST_SUFFIX
    try:
        recreate(source, target)
    except pymysql.MySQLError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
