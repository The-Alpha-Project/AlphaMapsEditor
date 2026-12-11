#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one way in for writing alpha-core's data (step 4.3): every save goes through here, and every row
through its owner (the GO spawn owner, the GO template owner, the GO quest relations; the NPC spawn,
template, addon, equipment set and quest relation owners; quests later).

    service = EditService(pool, log_database, owners, hub)
    service.check(changes) -> list[Conflict]                 what a save would refuse now (nothing is written)
    save_or_conflicts(service, changes, client) -> Saved | list[Conflict]   all or nothing
    service.batch(batch_id) -> dict | None                   a saved batch: what it touched and its changes
    service.patch(batch_id, reverse) -> str | None           the batch as SQL (or the SQL that undoes it)
    service.publish_latest()        at start-up: the newest batch id to the hub, so every page's first
                                    "edits" event is a baseline, not a batch

A change is {owner, key, field, loaded, value}: loaded is the value the page was shown, value the one to
write. A value is a number, a text, (quest relations) a list of numbers, or (ROW_FIELD, "__exists") a row's
existence: False -> {column: value} adds a row under a temporary negative key (the owner's update answers the
real key; the saved rows are answered under the temporary key, so the page can swap them), True -> False
deletes one. Existence is compared as present or absent; the log keeps the whole row, for the patches.
A row of an owner keyed by another owner's key (EDIT_KEY_OF: an NPC's addon and its own path, keyed by the
spawn id) may come under a new spawn's temporary key (edit UI step 4): it is written after the spawn, under
the real key the spawn got, in the same transaction; it has nothing to conflict with (the spawn is new).

Save, in one transaction on one connection (alpha-core's world database and our own log database are on the
same MariaDB server, so one transaction spans both):
  1. every table written must be InnoDB, or the whole save is refused (MyISAM cannot roll back; decided
     2026-11-16: no edits to MyISAM tables for now, and alpha-core's engines are never changed);
  2. each touched row is locked (SELECT ... FOR UPDATE) and every edited column compared with `loaded`; any
     difference, or a row that is gone, is a conflict: everything is rolled back and the conflicts answered;
  3. the owner checks the new values (types, ranges, references) and writes the row;
  4. the stored values are read back, and the batch and each change written to the change log
     (edit_batch, edit_change in the log database, both InnoDB);
  5. after the commit the hub gets topic "edits" at the batch id: other pages fetch the batch and reload what
     it touched (affected: {"gameobject": {"keys": [spawn ids], "tiles": [[map, row, col]],
     "entries": [...]}}).
"""

import json
import math
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any, Protocol

from app.database.pool import ConnectionPool
from app.database.queries import Row, Transaction, fetch_all, fetch_one, quote_identifier, transaction
from app.edits.sql import sql_literal
from app.events.hub import EventHub

TOPIC = "edits"
ROW_FIELD = "__exists"
_ENGINE_SQL = "SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = %s AND TABLE_NAME = %s"

__all__ = ["Change", "Conflict", "EditError", "EditService", "Saved", "save_or_conflicts", "sql_literal"]


# A column's value: a number, a text, a list of ids (a quest list) or NULL; a row's existence
# (ROW_FIELD): true, false or the row itself.
# A waypoint path (app/spawns/creatures/paths.py): a list of nodes, each a list.
type EditValue = int | float | str | list[int] | list[list[Any]] | bool | dict[str, Any] | None


class EditOwner(Protocol):
    """What an owner offers the edit service (app/spawns/gameobjects/owner.py and its neighbours)."""

    EDIT_KEY_COLUMN: str
    # optional: EDIT_KEY_OF = "<owner>": its key is that owner's (a new row's temporary key maps over)

    def edit_tables(self) -> list[tuple[str, str]]: ...
    def log_table(self, column: str) -> tuple[str, str]: ...
    def edit_value(self, column: str, value: object) -> EditValue: ...
    def lock_row(self, tx: Transaction, key: int, columns: list[str]) -> Row | None: ...
    def check_row(self, tx: Transaction, key: int, values: dict[str, Any], current: Row) -> None: ...
    def update_row(self, tx: Transaction, key: int, values: dict[str, Any], current: Row) -> int | None: ...
    def affects(self, key: int, row: Row) -> dict[str, dict[str, list[Any]]]: ...
    def patch_statements(self, rows: list[dict[str, Any]]) -> list[str]: ...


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
        kind = "reverse patch (undoes" if reverse else "patch (applies"
        lines = [
            f"-- AlphaMapsEdit {kind} batch {found['id']}, saved {found['saved_at']} by {found['client']})",
            "START TRANSACTION;",
        ]
        by_owner: dict[str, list[dict[str, Any]]] = {}
        for change in found["changes"]:
            by_owner.setdefault(change["owner"], []).append(
                {
                    "database": change["database"],
                    "table": change["table"],
                    "key": change["key"],
                    "column": change["column"],
                    "value": change["old"] if reverse else change["new"],
                    "was": change["new"] if reverse else change["old"],
                }
            )
        for owner_name, rows in by_owner.items():
            owner = self._owners.get(owner_name)
            if owner is None:
                raise EditError(f"no owner {owner_name!r} to write the patch of batch {batch_id}")
            lines.extend(owner.patch_statements(rows))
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
            affected: dict[str, dict[str, list[Any]]] = {}
            keys: dict[tuple[str, int], int] = {}  # a temporary key -> the row's real key
            for (owner_name, key), wanted in rows.items():
                owner = self._owners[owner_name]
                target = key
                if self._dependent(owner, key):  # a new spawn's own row: under the key the spawn just got
                    target = keys[(owner.EDIT_KEY_OF, key)]  # type: ignore[attr-defined]
                    locked = owner.lock_row(tx, target, list(wanted))
                    if locked is None:
                        raise EditError(f"{owner_name} {key}: no row to write for the new spawn")
                    current[(owner_name, key)] = locked
                before = current[(owner_name, key)]
                values = {
                    column: self._value(owner, column, change.value) for column, change in wanted.items()
                }
                owner.check_row(tx, target, values, before)
                _merge(affected, owner.affects(target, before))
                real = owner.update_row(tx, target, values, before)
                keys[(owner_name, key)] = target if real is None else real
                after = owner.lock_row(tx, keys[(owner_name, key)], list(values))
                if after is None and values.get(ROW_FIELD) is False:
                    after = {ROW_FIELD: False}  # deleted
                assert after is not None
                _merge(affected, owner.affects(keys[(owner_name, key)], after))
                stored.setdefault(owner_name, {})[str(key)] = {
                    column: owner.edit_value(column, after[column]) for column in values
                }
            batch = self._write_log(tx, rows, current, stored, affected, client, keys)
        self._hub.publish(TOPIC, batch)
        return Saved(batch=batch, rows=stored, affected=affected)

    def _require_innodb(self, tx: Transaction, rows: Mapping[tuple[str, int], Any]) -> None:
        tables = {table for owner, _ in rows for table in self._owners[owner].edit_tables()}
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

    def _dependent(self, owner: EditOwner, key: int) -> bool:
        """A row keyed by a new spawn's temporary key (written after it, under its real key)."""
        return key < 0 and getattr(owner, "EDIT_KEY_OF", None) is not None

    def _compare(
        self, tx: Transaction, rows: Mapping[tuple[str, int], dict[str, Change]]
    ) -> tuple[list[Conflict], dict[tuple[str, int], Row]]:
        conflicts: list[Conflict] = []
        current: dict[tuple[str, int], Row] = {}
        for (owner_name, key), wanted in rows.items():
            owner = self._owners[owner_name]
            if self._dependent(
                owner, key
            ):  # new: nothing to conflict with (save() locks it under its real key)
                continue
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
                loaded = self._value(owner, column, change.loaded)
                if column == ROW_FIELD:
                    now, loaded = bool(now), bool(loaded)  # present or absent
                if not _same(now, loaded):
                    conflicts.append(
                        Conflict(owner_name, key, column, change.loaded, now, change.value, "changed")
                    )
        return conflicts, current

    def _value(self, owner: EditOwner, column: str, value: object) -> EditValue:
        try:
            return owner.edit_value(column, value)
        except ValueError as error:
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
        # a new row first, then the rest: a new spawn's own rows need its real key (_dependent)
        new = {k: v for k, v in rows.items() if ROW_FIELD in v and isinstance(v[ROW_FIELD].value, dict)}
        for owner_name, key in rows:
            parent = getattr(self._owners[owner_name], "EDIT_KEY_OF", None)
            if key < 0 and parent is not None:
                added = rows.get((parent, key), {}).get(ROW_FIELD)
                if added is None or not isinstance(added.value, dict):
                    raise EditError(
                        f"{owner_name} {key} belongs to a new {parent} row that is not in the save"
                    )
        return {**new, **{k: v for k, v in rows.items() if k not in new}}

    def _write_log(
        self,
        tx: Transaction,
        rows: Mapping[tuple[str, int], dict[str, Change]],
        current: Mapping[tuple[str, int], Row],
        stored: Mapping[str, Mapping[str, Mapping[str, Any]]],
        affected: dict[str, dict[str, list[Any]]],
        client: str,
        keys: Mapping[tuple[str, int], int],
    ) -> int:
        tx.execute(
            f"INSERT INTO {self._log}.edit_batch (client, affected) VALUES (%s, %s)",
            (client[:64], json.dumps(affected)),
        )
        found = tx.fetch_one("SELECT LAST_INSERT_ID() AS id")
        assert found is not None
        batch = int(found["id"])
        for (owner_name, key), wanted in rows.items():
            owner = self._owners[owner_name]
            row_key = json.dumps({owner.EDIT_KEY_COLUMN: keys[(owner_name, key)]})
            for column in wanted:
                database, table = owner.log_table(column)
                old = owner.edit_value(column, current[(owner_name, key)][column])
                new = stored[owner_name][str(key)][column]
                tx.execute(
                    f"INSERT INTO {self._log}.edit_change (batch_id, owner, db_name, table_name, row_key,"
                    " column_name, old_value, new_value) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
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


def _merge(into: dict[str, dict[str, list[Any]]], more: Mapping[str, Mapping[str, list[Any]]]) -> None:
    for kind, lists in more.items():
        target = into.setdefault(kind, {})
        for name, items in lists.items():
            found = target.setdefault(name, [])
            for item in items:
                if item not in found:
                    found.append(item)
