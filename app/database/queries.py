#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Query helpers. Owner classes write their SQL by hand and call these.

Always pass values as params (%s placeholders), never by string formatting.
Database and table names cannot be parameters; use quote_identifier().
"""

import re
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from typing import Any

from app.database.pool import ConnectionPool, DbConnection

type Row = dict[str, Any]
type Params = Sequence[Any]

IDENTIFIER_PATTERN = re.compile(r"^[A-Za-z0-9_]{1,64}$")


def quote_identifier(name: str) -> str:
    """Return `name` quoted for SQL. Only plain identifiers are accepted."""
    if not IDENTIFIER_PATTERN.match(name):
        raise ValueError(f"not a plain SQL identifier: {name!r}")
    return f"`{name}`"


def fetch_all(pool: ConnectionPool, sql: str, params: Params = ()) -> list[Row]:
    with pool.connection() as conn:
        return _fetch_all(conn, sql, params)


def fetch_one(pool: ConnectionPool, sql: str, params: Params = ()) -> Row | None:
    with pool.connection() as conn:
        return _fetch_one(conn, sql, params)


def execute(pool: ConnectionPool, sql: str, params: Params = ()) -> int:
    """Run a write statement. Returns the number of affected rows."""
    with pool.connection() as conn:
        return _execute(conn, sql, params)


class Transaction:
    """The same helpers, bound to one connection inside BEGIN ... COMMIT."""

    def __init__(self, conn: DbConnection) -> None:
        self._conn = conn

    def fetch_all(self, sql: str, params: Params = ()) -> list[Row]:
        return _fetch_all(self._conn, sql, params)

    def fetch_one(self, sql: str, params: Params = ()) -> Row | None:
        return _fetch_one(self._conn, sql, params)

    def execute(self, sql: str, params: Params = ()) -> int:
        return _execute(self._conn, sql, params)


@contextmanager
def transaction(pool: ConnectionPool) -> Iterator[Transaction]:
    """Commit if the block finishes, roll back if it raises."""
    with pool.connection() as conn:
        conn.begin()
        try:
            yield Transaction(conn)
        except BaseException:
            conn.rollback()
            raise
        conn.commit()


def _fetch_all(conn: DbConnection, sql: str, params: Params) -> list[Row]:
    with conn.cursor() as cursor:
        cursor.execute(sql, params)
        return list(cursor.fetchall())


def _fetch_one(conn: DbConnection, sql: str, params: Params) -> Row | None:
    with conn.cursor() as cursor:
        cursor.execute(sql, params)
        return cursor.fetchone()


def _execute(conn: DbConnection, sql: str, params: Params) -> int:
    with conn.cursor() as cursor:
        return cursor.execute(sql, params)
