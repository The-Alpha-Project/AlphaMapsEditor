#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Run a whole .sql file (several statements) on a dedicated connection.

Only migrations use this. Multi-statement mode is never enabled on pooled
connections, so a parameter can never smuggle in a second statement there.
"""

from pymysql.constants import CLIENT

from app.config import DatabaseConfig
from app.database.pool import open_connection

# A migration file with more statements than this is almost certainly a mistake.
MAX_STATEMENTS_PER_SCRIPT = 10_000


def run_sql_script(config: DatabaseConfig, database: str, script: str) -> int:
    """Execute every statement in `script`. Returns the number of result sets read."""
    conn = open_connection(config, database, client_flag=CLIENT.MULTI_STATEMENTS)
    try:
        with conn.cursor() as cursor:
            cursor.execute(script)
            result_sets = 1
            while cursor.nextset():
                result_sets += 1
                if result_sets > MAX_STATEMENTS_PER_SCRIPT:
                    raise RuntimeError(f"script has more than {MAX_STATEMENTS_PER_SCRIPT} statements")
        return result_sets
    finally:
        conn.close()
