#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""SQL text for the edit log's patches (app/edits/service.py patch): literals and UPDATEs by primary key.

sql_literal(value) -> str
update_statements(rows) -> list[str]   rows: [{database, table, key: {column: value}, column, value, was}]
                                       one UPDATE per table and key, the old values in a comment
"""

from typing import Any

from app.database.queries import quote_identifier


def sql_literal(value: object) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, (int, float)):
        return repr(value)
    text = str(value).replace("\\", "\\\\").replace("'", "\\'")
    return f"'{text}'"


def table_name(database: str, table: str) -> str:
    return f"{quote_identifier(database)}.{quote_identifier(table)}"


def where_key(key: dict[str, Any]) -> str:
    return " AND ".join(f"{quote_identifier(column)} = {sql_literal(value)}" for column, value in key.items())


def update_statements(rows: list[dict[str, Any]]) -> list[str]:
    grouped: dict[tuple[str, str, str], list[dict[str, Any]]] = {}
    for row in rows:
        ident = (row["database"], row["table"], where_key(row["key"]))
        grouped.setdefault(ident, []).append(row)
    lines = []
    for (database, table, where), changes in grouped.items():
        sets = ", ".join(f"{quote_identifier(c['column'])} = {sql_literal(c['value'])}" for c in changes)
        was = ", ".join(f"{c['column']} {sql_literal(c['was'])}" for c in changes)
        lines.append(f"UPDATE {table_name(database, table)} SET {sets} WHERE {where};")
        lines.append(f"  -- was: {was}")
    return lines


def upsert_statements(rows: list[dict[str, Any]]) -> list[str]:
    """As update_statements, for a table whose row may not exist yet (made on its first edit: creature_addon):
    INSERT ... ON DUPLICATE KEY UPDATE, so the patch applies whether or not the row is there (its other
    columns then take the table's defaults)."""
    grouped: dict[tuple[str, str, str], list[dict[str, Any]]] = {}
    keys: dict[tuple[str, str, str], dict[str, Any]] = {}
    for row in rows:
        ident = (row["database"], row["table"], where_key(row["key"]))
        grouped.setdefault(ident, []).append(row)
        keys[ident] = row["key"]
    lines = []
    for ident, changes in grouped.items():
        database, table, _ = ident
        columns = {**keys[ident], **{c["column"]: c["value"] for c in changes}}
        names = ", ".join(quote_identifier(column) for column in columns)
        values = ", ".join(sql_literal(value) for value in columns.values())
        sets = ", ".join(f"{quote_identifier(c['column'])} = {sql_literal(c['value'])}" for c in changes)
        was = ", ".join(f"{c['column']} {sql_literal(c['was'])}" for c in changes)
        lines.append(
            f"INSERT INTO {table_name(database, table)} ({names}) VALUES ({values}) "
            f"ON DUPLICATE KEY UPDATE {sets};"
        )
        lines.append(f"  -- was: {was}")
    return lines
