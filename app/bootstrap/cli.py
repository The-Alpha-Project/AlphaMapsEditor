#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Command line for the settings database: `make db-init` and `make db-migrate`.

    python3.15 -m app.bootstrap.cli init      create if missing, then migrate
    python3.15 -m app.bootstrap.cli migrate   migrate only; fails if the database is missing

The app runs the same migration on every start, so these are for doing it by
hand (e.g. to see errors directly in the terminal).
"""

import logging
import sys

import pymysql

from app.bootstrap.migrations import MIGRATION_CONNECTIONS, MigrationError, migrate
from app.config import ConfigError, load_config
from app.database.pool import ConnectionPool

COMMANDS = ("init", "migrate")


def main(argv: list[str]) -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    if len(argv) != 1 or argv[0] not in COMMANDS:
        print(f"usage: python3.15 -m app.bootstrap.cli {{{'|'.join(COMMANDS)}}}", file=sys.stderr)
        return 2

    try:
        config = load_config()
        server_pool = ConnectionPool(config.database, database=None, max_size=MIGRATION_CONNECTIONS)
        result = migrate(
            config.database, server_pool, config.settings_sql_dir, create_if_missing=argv[0] == "init"
        )
    except (ConfigError, MigrationError, pymysql.MySQLError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1

    database = config.database.settings_database
    if result.database_created:
        print(f"created database {database}")
    if result.applied_versions:
        print(f"applied versions: {', '.join(str(v) for v in result.applied_versions)}")
    else:
        print("nothing to apply")
    print(f"{database} is at schema version {result.schema_version}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
