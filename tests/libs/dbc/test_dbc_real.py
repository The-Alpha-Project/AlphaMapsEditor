#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Every DBC in the 0.5.3 client, plus the typed tables the editor uses."""

import pytest

from libs.dbc.reader import DbcFile
from libs.dbc.tables import read_creature_model_data, read_map
from libs.mpq.game_data import GameData

DBC_PREFIX = "DBFilesClient\\"


def load(game_data: GameData, table: str) -> DbcFile:
    return DbcFile.parse(game_data.read(f"{DBC_PREFIX}{table}.dbc"))


def dbc_names(game_data: GameData) -> list[str]:
    return sorted(name for name in game_data.names() if name.lower().endswith(".dbc"))


def test_all_109_tables_parse_and_strings_decode(game_data: GameData) -> None:
    names = dbc_names(game_data)
    assert len(names) == 109
    odd_sized = []
    for name in names:
        dbc = DbcFile.parse(game_data.read(name))
        dbc.strings.decode("utf-8")  # raises if any string is not UTF-8
        if not dbc.fields_are_uniform:
            odd_sized.append(name.removeprefix(DBC_PREFIX))
    # Byte-sized fields: CharBaseInfo 3 fields in 6 bytes, CharStartOutfit 41 in 152, SpellVisual 21 in 69.
    assert odd_sized == ["CharBaseInfo.dbc", "CharStartOutfit.dbc", "SpellVisual.dbc"]


def test_map_rows(game_data: GameData) -> None:
    maps = {row.id: row for row in read_map(load(game_data, "Map"))}
    assert len(maps) == 22
    assert (maps[0].directory, maps[0].name) == ("Azeroth", "Azeroth")
    assert (maps[1].directory, maps[1].name) == ("Kalimdor", "Kalimdor")
    assert maps[36].directory == "DeadminesInstance"


def test_every_map_with_terrain_has_wdt_and_wdl(game_data: GameData) -> None:
    without = []
    for row in read_map(load(game_data, "Map")):
        base = f"World\\Maps\\{row.directory}\\{row.directory}"
        has_wdt = game_data.exists(base + ".wdt")
        assert has_wdt == game_data.exists(base + ".wdl"), row.directory
        if not has_wdt:
            without.append(row.directory)
    # Map 29 "Test" resolves to World\Maps\test\test.wdt (map 13), as on Windows.
    assert without == ["ScottTest"]


def test_creature_model_data_paths(game_data: GameData) -> None:
    models = {row.id: row for row in read_creature_model_data(load(game_data, "CreatureModelData"))}
    assert len(models) == 232
    assert models[26].model_path == "Creature\\Kobold\\Kobold.mdx"
    assert models[26].model_scale == pytest.approx(1.0)
    assert all(row.model_path.lower().endswith(".mdx") for row in models.values())


def test_creature_display_points_at_model_data(game_data: GameData) -> None:
    """CreatureDisplayInfo 365 (Kobold, also in alpha_dbc) -> ModelID 26 -> Kobold.mdx."""
    display = load(game_data, "CreatureDisplayInfo")
    assert display.record_count == 3620
    rows = {display.uint32(row, 0): row for row in range(display.record_count)}
    kobold = rows[365]
    assert display.uint32(kobold, 1) == 26
    assert display.string(kobold, 6) == "koboldskinNormal"
