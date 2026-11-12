#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Typed rows for the 0.5.3 DBC tables the editor reads from the client.

    read_map(dbc) -> list[MapRow]
    read_creature_model_data(dbc) -> list[CreatureModelDataRow]

Each table checks the client's exact field count and record size first, so
a different client build fails loudly instead of being misread. Only
fields verified against the 0.5.3 files are named; the rest are left out
rather than guessed.

Map is also in alpha_dbc, but the extractor runs without a database and
needs the map directories. CreatureModelData is not in alpha_dbc at all.
"""

from dataclasses import dataclass

from libs.dbc.reader import DbcError, DbcFile


@dataclass(frozen=True, slots=True)
class MapRow:
    id: int
    directory: str  # World\Maps\<directory>\<directory>.wdt
    pvp: int
    is_in_map: int
    name: str  # enUS


@dataclass(frozen=True, slots=True)
class CreatureModelDataRow:
    id: int  # CreatureDisplayInfo.ModelID points here
    flags: int
    model_path: str  # e.g. Creature\Kobold\Kobold.mdx
    size_class: int
    model_scale: float
    blood_id: int


def read_map(dbc: DbcFile) -> list[MapRow]:
    require_shape(dbc, "Map", field_count=13, record_size=52)
    return [
        MapRow(
            id=dbc.uint32(row, 0),
            directory=dbc.string(row, 1),
            pvp=dbc.uint32(row, 2),
            is_in_map=dbc.uint32(row, 3),
            name=dbc.string(row, 4),
        )
        for row in range(dbc.record_count)
    ]


def read_creature_model_data(dbc: DbcFile) -> list[CreatureModelDataRow]:
    require_shape(dbc, "CreatureModelData", field_count=14, record_size=56)
    return [
        CreatureModelDataRow(
            id=dbc.uint32(row, 0),
            flags=dbc.uint32(row, 1),
            model_path=dbc.string(row, 2),
            size_class=dbc.uint32(row, 3),
            model_scale=dbc.float32(row, 4),
            blood_id=dbc.uint32(row, 5),
        )
        for row in range(dbc.record_count)
    ]


def require_shape(dbc: DbcFile, table: str, field_count: int, record_size: int) -> None:
    if dbc.field_count != field_count or dbc.record_size != record_size:
        raise DbcError(
            f"{table}: expected {field_count} fields / {record_size} bytes per record, "
            f"got {dbc.field_count} / {dbc.record_size} (different client build?)"
        )
