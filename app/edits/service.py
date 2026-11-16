#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one way in for writing alpha-core's data (step 4.3): every save goes through here, and every row
through its owner (the GO spawn owner first; templates, NPCs and quests later).

    service = EditService(pool, log_database, owners, hub)
    service.check(changes) -> list[Conflict]                 what a save would refuse now (nothing is written)
    save_or_conflicts(service, changes, client) -> Saved | list[Conflict]   all or nothing
    service.batch(batch_id) -> dict | None                   a saved batch: affected places and its changes
    service.patch(batch_id, reverse) -> str | None           the batch as SQL (or the SQL that undoes it)
    service.publish_latest()        at start-up: the newest batch id to the hub, so every page's first
                                    "edits" event is a baseline, not a batch

A change is {owner, key, field, loaded, value}: loaded is the value the page was shown, value the one to
write.

Save, in one transaction on one connection (alpha-core's world database and our own log database are on the
same MariaDB server, so one transaction spans both):
  1. every table written must be InnoDB, or the whole save is refused (MyISAM cannot roll back; decided
     2026-11-16: no edits to MyISAM tables for now, and alpha-core's engines are never changed);
  2. each touched row is locked (SELECT ... FOR UPDATE) and every edited column compared with `loaded`; any
     difference, or a row that is gone, is a conflict: everything is rolled back and the conflicts answered;
  3. the owner checks the new values (types, ranges, references) and updates the row by its primary key;
  4. the stored values are read back, and the batch and each change written to the change log
     (edit_batch, edit_change in the log database, both InnoDB);
  5. after the commit the hub gets topic "edits" at the batch id: other pages fetch the batch and reload the
     places it touched.
"""

import json
import math
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any, Protocol

from app.database.pool import ConnectionPool
from app.database.queries import Row, Transaction, fetch_all, fetch_one, quote_identifier, transaction
from app.events.hub import EventHub
from app.spawns.gameobjects.owner import EditRefused
from libs.wdt.geometry import tile_of

TOPIC = "edits"
_ENGINE_SQL = "SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = %s AND TABLE_NAME = %s"


class EditOwner(Protocol):
    """What an owner offers the edit service (app/spawns/gameobjects/owner.py)."""

    EDIT_KEY_COLUMN: str

    def edit_table(self) -> tuple[str, str]: ...
    def edit_value(self, column: str, value: object) -> int | float: ...
    def lock_row(self, tx: Transaction, key: int, columns: list[str]) -> Row | None: ...
    def check_row(self, tx: Transaction, key: int, values: dict[str, int | float], current: Row) -> None: ...
    def update_row(self, tx: Transaction, key: int, values: dict[str, int | float]) -> None: ...
    def place_of(self, row: Row) -> tuple[int, float, float]: ...


@dataclass(frozen=True)
class Change:
    owner: str
    key: int
    field: str
    loaded: Any
    value: Any


@dataclass(frozen=True)
class Conflict:
    owner: str
    key: int
    field: str
    loaded: Any
    current: Any  # None when the row is gone
    mine: Any
    reason: str  # "changed" | "gone"


@dataclass(frozen=True)
class Saved:
    batch: int
    rows: dict[str, dict[str, dict[str, Any]]]  # owner -> key -> {column: stored value}
    affected: dict[str, Any] = field(default_factory=dict)


class EditError(ValueError):
    """A save refused as a whole (bad input, a MyISAM table, a value the owner does not accept)."""


class EditService:
    def __init__(
        self, pool: ConnectionPool, log_database: str, owners: Mapping[str, EditOwner], hub: EventHub
    ) -> None:
        self._pool = pool
        self._log = quote_identifier(log_database)
        self._log_name = log_database
        self._owners = owners
        self._hub = hub

    def publish_latest(self) -> None:
        found = fetch_one(self._pool, f"SELECT COALESCE(MAX(id), 0) AS id FROM {self._log}.edit_batch")
        self._hub.publish(TOPIC, int(found["id"]) if found is not None else 0)

    # --- reading ------------------------------------------------------------------------------

    def check(self, changes: list[Change]) -> list[Conflict]:
        rows = self._group(changes)
        with transaction(self._pool) as tx:
            conflicts, _ = self._compare(tx, rows)  # nothing written; the locks end with the transaction
        return conflicts

    def batch(self, batch_id: int) -> dict[str, Any] | None:
        head = fetch_one(
            self._pool,
            f"SELECT id, saved_at, client, affected FROM {self._log}.edit_batch WHERE id = %s",
            (batch_id,),
        )
        if head is None:
            return None
        changes = fetch_all(
            self._pool,
            f"SELECT owner, db_name, table_name, row_key, column_name, old_value, new_value "
            f"FROM {self._log}.edit_change WHERE batch_id = %s ORDER BY id",
            (batch_id,),
        )
        return {
            "id": int(head["id"]),
            "saved_at": head["saved_at"].isoformat(),
            "client": head["client"],
            "affected": json.loads(head["affected"]),
            "changes": [
                {
                    "owner": row["owner"],
                    "database": row["db_name"],
                    "table": row["table_name"],
                    "key": json.loads(row["row_key"]),
                    "column": row["column_name"],
                    "old": json.loads(row["old_value"]),
                    "new": json.loads(row["new_value"]),
                }
                for row in changes
            ],
        }

    def patch(self, batch_id: int, reverse: bool = False) -> str | None:
        found = self.batch(batch_id)
        if found is None:
            return None
        rows: dict[tuple[str, str, str], list[dict[str, Any]]] = {}
        for change in found["changes"]:
            ident = (change["database"], change["table"], json.dumps(change["key"], sort_keys=True))
            rows.setdefault(ident, []).append(change)
        kind = "reverse patch (undoes" if reverse else "patch (applies"
        lines = [
            f"-- AlphaMapsEdit {kind} batch {found['id']}, saved {found['saved_at']} by {found['client']})",
            "START TRANSACTION;",
        ]
        for (database, table, key_text), changes in rows.items():
            key = json.loads(key_text)
            sets = ", ".join(
                f"{quote_identifier(c['column'])} = {sql_literal(c['old'] if reverse else c['new'])}"
                for c in changes
            )
            was = ", ".join(
                f"{c['column']} {sql_literal(c['new'] if reverse else c['old'])}" for c in changes
            )
            where = " AND ".join(
                f"{quote_identifier(column)} = {sql_literal(value)}" for column, value in key.items()
            )
            lines.append(
                f"UPDATE {quote_identifier(database)}.{quote_identifier(table)} SET {sets} WHERE {where};"
            )
            lines.append(f"  -- was: {was}")
        lines.append("COMMIT;")
        return "\n".join(lines) + "\n"

    # --- saving -------------------------------------------------------------------------------

    def save(self, changes: list[Change], client: str) -> Saved:
        rows = self._group(changes)
        with transaction(self._pool) as tx:
            self._require_innodb(tx, rows)
            conflicts, current = self._compare(tx, rows)
            if conflicts:
                raise _Rollback(conflicts)
            stored: dict[str, dict[str, dict[str, Any]]] = {}
            places: list[tuple[str, int, tuple[int, float, float]]] = []
            for (owner_name, key), wanted in rows.items():
                owner = self._owners[owner_name]
                values = {
                    column: self._value(owner, column, change.value) for column, change in wanted.items()
                }
                owner.check_row(tx, key, values, current[(owner_name, key)])
                places.append((owner_name, key, owner.place_of(current[(owner_name, key)])))
                owner.update_row(tx, key, values)
                after = owner.lock_row(tx, key, list(values))
                assert after is not None
                places.append((owner_name, key, owner.place_of(after)))
                stored.setdefault(owner_name, {})[str(key)] = {column: after[column] for column in values}
            batch = self._write_log(tx, rows, current, stored, places, client)
        self._hub.publish(TOPIC, batch)
        return Saved(batch=batch, rows=stored, affected=_affected(places))

    def _require_innodb(self, tx: Transaction, rows: Mapping[tuple[str, int], Any]) -> None:
        tables = {self._owners[owner].edit_table() for owner, _ in rows}
        tables |= {(self._log_name, "edit_batch"), (self._log_name, "edit_change")}
        for database, table in sorted(tables):
            found = tx.fetch_one(_ENGINE_SQL, (database, table))
            if found is None:
                raise EditError(f"{database}.{table} does not exist")
            if str(found["ENGINE"]).lower() != "innodb":
                raise EditError(
                    f"{database}.{table} is {found['ENGINE']}, which cannot roll back: "
                    "edits to it are refused for now"
                )

    def _compare(
        self, tx: Transaction, rows: Mapping[tuple[str, int], dict[str, Change]]
    ) -> tuple[list[Conflict], dict[tuple[str, int], Row]]:
        conflicts: list[Conflict] = []
        current: dict[tuple[str, int], Row] = {}
        for (owner_name, key), wanted in rows.items():
            owner = self._owners[owner_name]
            row = owner.lock_row(tx, key, list(wanted))
            if row is None:
                conflicts.extend(
                    Conflict(owner_name, key, c.field, c.loaded, None, c.value, "gone")
                    for c in wanted.values()
                )
                continue
            current[(owner_name, key)] = row
            for column, change in wanted.items():
                now = owner.edit_value(column, row[column])
                if not _same(now, self._value(owner, column, change.loaded)):
                    conflicts.append(
                        Conflict(owner_name, key, column, change.loaded, now, change.value, "changed")
                    )
        return conflicts, current

    def _value(self, owner: EditOwner, column: str, value: object) -> int | float:
        try:
            return owner.edit_value(column, value)
        except EditRefused as error:
            raise EditError(str(error)) from error

    def _group(self, changes: list[Change]) -> dict[tuple[str, int], dict[str, Change]]:
        if not changes:
            raise EditError("nothing to save")
        rows: dict[tuple[str, int], dict[str, Change]] = {}
        for change in changes:
            if change.owner not in self._owners:
                raise EditError(f"no owner {change.owner!r} takes edits")
            row = rows.setdefault((change.owner, change.key), {})
            if change.field in row:
                raise EditError(f"{change.owner} {change.key} {change.field} is in the save twice")
            row[change.field] = change
        return rows

    def _write_log(
        self,
        tx: Transaction,
        rows: Mapping[tuple[str, int], dict[str, Change]],
        current: Mapping[tuple[str, int], Row],
        stored: Mapping[str, Mapping[str, Mapping[str, Any]]],
        places: list[tuple[str, int, tuple[int, float, float]]],
        client: str,
    ) -> int:
        tx.execute(
            f"INSERT INTO {self._log}.edit_batch (client, affected) VALUES (%s, %s)",
            (client[:64], json.dumps(_affected(places))),
        )
        found = tx.fetch_one("SELECT LAST_INSERT_ID() AS id")
        assert found is not None
        batch = int(found["id"])
        for (owner_name, key), wanted in rows.items():
            owner = self._owners[owner_name]
            database, table = owner.edit_table()
            row_key = json.dumps({owner.EDIT_KEY_COLUMN: key})
            for column in wanted:
                old = owner.edit_value(column, current[(owner_name, key)][column])
                new = stored[owner_name][str(key)][column]
                tx.execute(
                    f"INSERT INTO {self._log}.edit_change (batch_id, owner, db_name, table_name, row_key,"
                    " column_name,"
                    " old_value, new_value) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                    (batch, owner_name, database, table, row_key, column, json.dumps(old), json.dumps(new)),
                )
        return batch


class _Rollback(Exception):
    def __init__(self, conflicts: list[Conflict]) -> None:
        super().__init__("conflicts")
        self.conflicts = conflicts


def save_or_conflicts(service: EditService, changes: list[Change], client: str) -> Saved | list[Conflict]:
    """service.save, with the conflicts it rolled back for answered instead of raised."""
    try:
        return service.save(changes, client)
    except _Rollback as rollback:
        return rollback.conflicts


def _same(a: object, b: object) -> bool:
    if isinstance(a, float) or isinstance(b, float):
        return math.isclose(float(a), float(b), rel_tol=0.0, abs_tol=1e-6)  # type: ignore[arg-type]
    return a == b


def _affected(places: list[tuple[str, int, tuple[int, float, float]]]) -> dict[str, Any]:
    """The rows and the tiles they stood in, before and after: what other pages reload."""
    keys: dict[str, list[int]] = {}
    tiles: dict[str, list[list[int]]] = {}
    for owner, key, (map_id, x, y) in places:
        if key not in keys.setdefault(owner, []):
            keys[owner].append(key)
        row, col = tile_of(x, y)
        tile = [map_id, row, col]
        if tile not in tiles.setdefault(owner, []):
            tiles[owner].append(tile)
    return {"keys": keys, "tiles": tiles}


def sql_literal(value: object) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, (int, float)):
        return repr(value)
    text = str(value).replace("\\", "\\\\").replace("'", "\\'")
    return f"'{text}'"
