#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""A small, bounded pool of PyMySQL connections.

Design choice (object pool): opening a MariaDB connection costs a TCP connect
plus an authentication round trip. Requests and the background watchers reuse
connections instead. The pool is bounded so a burst of requests cannot open
an unlimited number of connections.

A connection that raised an error is closed, never returned to the pool.
"""

import queue
import threading
from collections.abc import Iterator
from contextlib import contextmanager

import pymysql
import pymysql.cursors
from pymysql.connections import Connection

from app.config import DatabaseConfig

CONNECT_TIMEOUT_SECONDS = 5
CHECKOUT_TIMEOUT_SECONDS = 10

type DbConnection = Connection[pymysql.cursors.DictCursor]


class PoolExhaustedError(Exception):
    """All connections stayed busy for CHECKOUT_TIMEOUT_SECONDS."""


def open_connection(config: DatabaseConfig, database: str | None, client_flag: int = 0) -> DbConnection:
    """Open one connection. Rows come back as dicts; autocommit is on."""
    return pymysql.connect(
        host=config.host,
        port=config.port,
        user=config.user,
        password=config.password,
        database=database,
        charset="utf8mb4",
        autocommit=True,
        connect_timeout=CONNECT_TIMEOUT_SECONDS,
        cursorclass=pymysql.cursors.DictCursor,
        client_flag=client_flag,
    )


class ConnectionPool:
    """Bounded pool for one database (or for the server, if database is None)."""

    def __init__(self, config: DatabaseConfig, database: str | None, max_size: int = 8) -> None:
        assert max_size > 0, "pool needs at least one connection"
        self._config = config
        self._database = database
        self._max_size = max_size
        self._idle: queue.LifoQueue[DbConnection] = queue.LifoQueue(maxsize=max_size)
        self._open_count = 0
        self._lock = threading.Lock()

    @property
    def database(self) -> str | None:
        return self._database

    @property
    def max_size(self) -> int:
        return self._max_size

    @contextmanager
    def connection(self) -> Iterator[DbConnection]:
        """Borrow a connection. It goes back to the pool only if no error was raised."""
        conn = self._checkout()
        healthy = False
        try:
            yield conn
            healthy = True
        finally:
            if healthy:
                self._idle.put_nowait(conn)
            else:
                self._discard(conn)

    def _checkout(self) -> DbConnection:
        try:
            conn = self._idle.get_nowait()
        except queue.Empty:
            return self._open_or_wait()
        conn.ping(reconnect=True)
        return conn

    def _open_or_wait(self) -> DbConnection:
        with self._lock:
            may_open = self._open_count < self._max_size
            if may_open:
                self._open_count += 1
        if may_open:
            return self._open_counted()
        try:
            conn = self._idle.get(timeout=CHECKOUT_TIMEOUT_SECONDS)
        except queue.Empty as error:
            raise PoolExhaustedError(f"no free connection to {self._database or 'server'}") from error
        conn.ping(reconnect=True)
        return conn

    def _open_counted(self) -> DbConnection:
        try:
            return open_connection(self._config, self._database)
        except Exception:
            with self._lock:
                self._open_count -= 1
            raise

    def _discard(self, conn: DbConnection) -> None:
        with self._lock:
            self._open_count -= 1
        if conn.open:
            conn.close()
