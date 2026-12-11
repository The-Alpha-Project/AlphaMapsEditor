#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Editing a table by its column table (step 4, NPC step B): the save service's owner contract
(app/edits/service.py EditOwner) for an owner whose columns are described by Field rows
(app/spawns/creatures/types.py). The owner keeps owning its table; this only spares writing the same checks
for every column by hand.

    class CreatureTemplates(FieldEditing):
        EDIT_TABLE = "creature_template"; EDIT_KEY_COLUMN = "entry"; EDIT_FIELDS = TEMPLATE
        EDIT_PAIRS = (("level_min", "level_max"), ...)     a minimum not above its maximum
        EDIT_DEFAULTS = {...} | None                      a missing row is made on the first edit
                                                          (creature_addon), from these defaults (alpha-core's)
        def affects(self, key, row): ...                  what the page reloads after a save
        EDIT_ROWS = True                                  rows added and deleted too (below)
        EDIT_ROW_REQUIRED = (...)                         the columns a new row must have
        EDIT_ROW_FIXED = (...)                            key-widget columns a new row sets (the map)
        def delete_refused(self, tx, key) -> str | None:  why the row cannot be deleted, or None

Rows added and deleted (edit UI step 3, as app/spawns/gameobjects/owner.py does for its own table): the
pseudo-column ROW_FIELD ("__exists"), False -> {column: value} adds a row under a temporary negative key (the
database gives the real one, answered by update_row), True -> False deletes one. A new row's columns are
checked as edits of them are; the row read back is its whole row. The SQL patch is an INSERT or a DELETE.

A value is checked by its field: a key never changes; a whole number, a decimal number (finite) and a
reference within the field's range (defaults 0 to 2^32 - 1); a text within its length; a checkbox 0 or 1; a
dropdown one of its options; flags a whole number; spells a space-separated list of ids (empty: NULL). A
reference must exist where its kind has a table to look in (REFERENCE_TABLES). The tables are alpha-core's
world database's (by the setting alpha_core.world_database), the dbc's for the dbc kinds.
"""

import math
from typing import Any

from app.database.queries import Row, Transaction, quote_identifier
from app.edits.sql import sql_literal, table_name, update_statements, upsert_statements
from app.settings.owner import SettingsOwner
from app.spawns.creatures.types import UINT32, Field

WORLD_SETTING = "alpha_core.world_database"
DBC_SETTING = "alpha_core.dbc_database"
MISSING = "__missing"  # a row made from the defaults: the update inserts it
ROW_FIELD = "__exists"  # a row's existence (app/edits/service.py)

# reference kind -> (database setting, table, id column): checked to exist when not 0 (or negative)
REFERENCE_TABLES = {
    "creature": (WORLD_SETTING, "creature_template", "entry"),
    "item": (WORLD_SETTING, "item_template", "entry"),
    "equipment": (WORLD_SETTING, "creature_equip_template", "entry"),
    "creature_spells": (WORLD_SETTING, "creature_spells", "entry"),
    "faction": (DBC_SETTING, "FactionTemplate", "ID"),
    "spell": (DBC_SETTING, "Spell", "ID"),
    "creature_display": (DBC_SETTING, "CreatureDisplayInfo", "ID"),
    "emote": (DBC_SETTING, "Emotes", "ID"),
    "quest": (WORLD_SETTING, "quest_template", "entry"),
}


class FieldEditRefused(ValueError):
    """A value or column the owner does not accept."""


class FieldEditing:
    EDIT_TABLE: str
    EDIT_KEY_COLUMN: str
    EDIT_FIELDS: list[Field]
    EDIT_PAIRS: tuple[tuple[str, str], ...] = ()
    EDIT_DEFAULTS: dict[str, Any] | None = None
    EDIT_ROWS = False
    EDIT_ROW_REQUIRED: tuple[str, ...] = ()
    EDIT_ROW_FIXED: tuple[str, ...] = ()
    _settings: SettingsOwner

    def delete_refused(self, tx: Transaction, key: int) -> str | None:
        """Why the row cannot be deleted (a reference that would be left pointing at nothing), or None."""
        del tx, key
        return None

    def _edit_db(self, setting: str = WORLD_SETTING) -> str:
        return quote_identifier(str(self._settings.get_value(setting)))

    def _edit_field(self, column: str) -> Field:
        for found in self.EDIT_FIELDS:
            if found.column == column:
                if found.widget == "key":
                    raise FieldEditRefused(f"{column} is the row's key: never changed")
                return found
        raise FieldEditRefused(f"{column} cannot be edited here")

    def edit_tables(self) -> list[tuple[str, str]]:
        return [(str(self._settings.get_value(WORLD_SETTING)), self.EDIT_TABLE)]

    def log_table(self, column: str) -> tuple[str, str]:
        return self.edit_tables()[0]

    def edit_value(self, column: str, value: object) -> int | float | str | bool | dict[str, Any] | None:
        if column == ROW_FIELD and self.EDIT_ROWS:
            return _row_value(value)
        found = self._edit_field(column)
        if found.widget in ("text", "spells"):
            return _text_value(found, value)
        return _number_value(found, value)

    def lock_row(self, tx: Transaction, key: int, columns: list[str]) -> Row | None:
        if ROW_FIELD in columns and self.EDIT_ROWS:
            if len(columns) > 1:
                raise FieldEditRefused(f"{ROW_FIELD} goes alone: a new row carries its columns")
            if key < 0:  # a temporary key: the row is not there yet
                return {ROW_FIELD: False}
            key_column = quote_identifier(self.EDIT_KEY_COLUMN)
            found = tx.fetch_one(
                f"SELECT * FROM {self._edit_db()}.{self.EDIT_TABLE} WHERE {key_column} = %s FOR UPDATE",
                (key,),
            )
            return None if found is None else {**found, ROW_FIELD: dict(found)}
        if key < 0:
            raise FieldEditRefused("a row not saved yet is edited with its row")
        for column in columns:
            self._edit_field(column)
        for low, high in self.EDIT_PAIRS:  # both, for the check that the minimum is not above the maximum
            if low in columns or high in columns:
                columns = list(dict.fromkeys([*columns, low, high]))
        listed = ", ".join(quote_identifier(column) for column in columns)
        key_column = quote_identifier(self.EDIT_KEY_COLUMN)
        row = tx.fetch_one(
            f"SELECT {key_column}, {listed} FROM {self._edit_db()}.{self.EDIT_TABLE} WHERE {key_column} = %s "
            "FOR UPDATE",
            (key,),
        )
        if row is None and self.EDIT_DEFAULTS is not None:
            return {
                self.EDIT_KEY_COLUMN: key,
                MISSING: True,
                **{column: self.EDIT_DEFAULTS.get(column) for column in columns},
            }
        return row

    def check_row(self, tx: Transaction, key: int, values: dict[str, Any], current: Row) -> None:
        if ROW_FIELD in values and self.EDIT_ROWS:
            self._check_existence(tx, key, values[ROW_FIELD])
            return
        for column, value in values.items():
            found = self._edit_field(column)
            if found.widget != "reference" or not found.reference or not isinstance(value, int) or value <= 0:
                continue
            source = REFERENCE_TABLES.get(found.reference)
            if source is None:
                continue
            setting, table, id_column = source
            if (
                tx.fetch_one(
                    f"SELECT {id_column} FROM {self._edit_db(setting)}.{table} WHERE {id_column} = %s",
                    (value,),
                )
                is None
            ):
                raise FieldEditRefused(f"{column}: {table} has no row {value}")
        for low, high in self.EDIT_PAIRS:
            first = values[low] if low in values else current.get(low)
            second = values[high] if high in values else current.get(high)
            if first is not None and second is not None and float(first) > float(second):
                raise FieldEditRefused(f"{low} is above {high}")

    def _check_existence(self, tx: Transaction, key: int, wanted: object) -> None:
        if isinstance(wanted, dict):
            if key >= 0:
                raise FieldEditRefused("a new row has a temporary (negative) key")
            missing = [column for column in self.EDIT_ROW_REQUIRED if column not in wanted]
            if missing:
                raise FieldEditRefused(f"a new row needs {', '.join(missing)}")
            values: dict[str, Any] = {}
            for column, value in wanted.items():
                if column in self.EDIT_ROW_FIXED:
                    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= UINT32:
                        raise FieldEditRefused(f"{column} is a whole number")
                    continue
                values[column] = self.edit_value(column, value)
            self.check_row(tx, key, values, values)
        elif wanted is False:
            why = self.delete_refused(tx, key)
            if why is not None:
                raise FieldEditRefused(why)
        else:
            raise FieldEditRefused(f"{ROW_FIELD}: a new row, or false to delete")

    def update_row(self, tx: Transaction, key: int, values: dict[str, Any], current: Row) -> int | None:
        """Writes the row; answers the new key when a row was added."""
        if ROW_FIELD in values and self.EDIT_ROWS:
            wanted = values[ROW_FIELD]
            if isinstance(wanted, dict):
                row = {column: value for column, value in wanted.items() if column != self.EDIT_KEY_COLUMN}
                names = ", ".join(quote_identifier(column) for column in row)
                marks = ", ".join(["%s"] * len(row))
                tx.execute(
                    f"INSERT INTO {self._edit_db()}.{self.EDIT_TABLE} ({names}) VALUES ({marks})",
                    tuple(row.values()),
                )
                found = tx.fetch_one("SELECT LAST_INSERT_ID() AS id")
                assert found is not None
                return int(found["id"])
            tx.execute(
                f"DELETE FROM {self._edit_db()}.{self.EDIT_TABLE} "
                f"WHERE {quote_identifier(self.EDIT_KEY_COLUMN)} = %s",
                (key,),
            )
            return None
        if current.get(MISSING):  # the first edit of a row that did not exist: it is made
            row = {**(self.EDIT_DEFAULTS or {}), **values, self.EDIT_KEY_COLUMN: key}
            names = ", ".join(quote_identifier(column) for column in row)
            marks = ", ".join(["%s"] * len(row))
            tx.execute(
                f"INSERT INTO {self._edit_db()}.{self.EDIT_TABLE} ({names}) VALUES ({marks})",
                tuple(row.values()),
            )
            return None
        assignments = ", ".join(f"{quote_identifier(column)} = %s" for column in values)
        tx.execute(
            f"UPDATE {self._edit_db()}.{self.EDIT_TABLE} SET {assignments} "
            f"WHERE {quote_identifier(self.EDIT_KEY_COLUMN)} = %s",
            (*values.values(), key),
        )
        return None

    def patch_statements(self, rows: list[dict[str, Any]]) -> list[str]:
        # a table whose rows are made on the first edit: the patch must make the row where it is missing
        columns = [row for row in rows if row["column"] != ROW_FIELD]
        lines = update_statements(columns) if self.EDIT_DEFAULTS is None else upsert_statements(columns)
        for row in rows:  # an added row as an INSERT, a deleted one as a DELETE (and back, reversed)
            if row["column"] != ROW_FIELD:
                continue
            table = table_name(row["database"], row["table"])
            if isinstance(row["value"], dict):
                names = list(row["value"])
                lines.append(
                    f"INSERT INTO {table} ({', '.join(f'`{c}`' for c in names)}) VALUES "
                    f"({', '.join(sql_literal(row['value'][c]) for c in names)});"
                )
            elif isinstance(row["was"], dict):
                key = row["was"][self.EDIT_KEY_COLUMN]
                lines.append(f"DELETE FROM {table} WHERE `{self.EDIT_KEY_COLUMN}` = {sql_literal(key)};")
        return lines


def _row_value(value: object) -> bool | dict[str, Any]:
    """A row's existence: False, True, or the row itself (its values as JSON has them; a new row's columns
    are checked by check_row)."""
    if isinstance(value, bool):
        return value
    if not isinstance(value, dict):
        raise FieldEditRefused(f"{ROW_FIELD} is a row or true/false")
    row: dict[str, Any] = {}
    for column, item in value.items():
        if item is None or isinstance(item, (bool, int, float, str)):
            row[str(column)] = item
        else:  # Decimal and the like, as read from the database
            row[str(column)] = float(item) if hasattr(item, "__float__") else str(item)
    return row


def _text_value(found: Field, value: object) -> str | None:
    if found.widget == "spells":
        if value is None or value == "":
            return None
        parts = str(value).split()
        if not all(part.isdigit() for part in parts):
            raise FieldEditRefused(f"{found.column} is a list of spell ids")
        return " ".join(parts)
    if value is None:
        return ""
    if not isinstance(value, str):
        raise FieldEditRefused(f"{found.column} is text")
    limit = found.max_length or 255
    if len(value) > limit:
        raise FieldEditRefused(f"{found.column} is at most {limit} characters")
    return value


def _number_value(found: Field, value: object) -> int | float:
    column = found.column
    if isinstance(value, bool):
        value = int(value)
    if not isinstance(value, (int, float)) or not math.isfinite(float(value)):
        raise FieldEditRefused(f"{column} is a finite number")
    number = float(value)
    if found.widget == "float":
        low = found.min if found.min is not None else -math.inf
        high = found.max if found.max is not None else math.inf
        if not low <= number <= high:
            raise FieldEditRefused(f"{column} must lie within {low:g}-{high:g}")
        return number
    if not number.is_integer():
        raise FieldEditRefused(f"{column} is a whole number")
    whole = int(number)
    if found.widget == "bool" and whole not in (0, 1):
        raise FieldEditRefused(f"{column} is 0 or 1")
    if found.widget == "select" and whole not in {option for option, _ in found.options}:
        raise FieldEditRefused(f"{column} must be one of {[option for option, _ in found.options]}")
    if found.widget in ("bool", "select"):
        return whole
    low = int(found.min) if found.min is not None else 0
    high = int(found.max) if found.max is not None else UINT32
    if not low <= whole <= high:
        raise FieldEditRefused(f"{column} must lie within {low}-{high}")
    return whole
