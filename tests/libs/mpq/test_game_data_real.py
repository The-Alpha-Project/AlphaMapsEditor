#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""GameData resolves names in base archives, single-file archives and loose files."""

import struct

import pytest

from libs.mpq.errors import MpqError
from libs.mpq.game_data import GameData, Source

AZEROTH_WDT = "World\\Maps\\Azeroth\\Azeroth.wdt"
AZEROTH_WDT_SIZE = 752_069_732
TILE_SIZE = 1600.0 / 3.0


def test_base_archive_file(game_data: GameData) -> None:
    location = game_data.locate("DBFilesClient\\Map.dbc")
    assert location is not None
    assert location.source == Source.BASE_ARCHIVE
    assert location.container.name == "dbc.MPQ"
    assert game_data.read("DBFilesClient\\Map.dbc")[:4] == b"WDBC"


def test_no_name_is_in_two_base_archives(game_data: GameData) -> None:
    assert game_data.shadowed == []


def test_single_file_archive_without_path(game_data: GameData) -> None:
    location = game_data.locate("world/maps/AZEROTH/azeroth.WDT")
    assert location is not None
    assert location.source == Source.SINGLE_ARCHIVE
    assert location.container.name == "Azeroth.wdt.MPQ"
    with game_data.open(AZEROTH_WDT) as wdt:
        assert wdt.size == AZEROTH_WDT_SIZE
        tag, size, version = struct.unpack("<4sII", wdt.read(0, 12))
        assert (tag[::-1], size, version) == (b"MVER", 4, 18)


def test_wdt_tile_read_without_loading_the_map(game_data: GameData) -> None:
    """Follow MAIN to the Goldshire tile; only the sectors involved are decompressed."""
    tile_x = int(32 - 72.72 / TILE_SIZE)  # column from world y
    tile_y = int(32 - -9464.1 / TILE_SIZE)  # row from world x
    assert (tile_x, tile_y) == (31, 49)
    with game_data.open(AZEROTH_WDT) as wdt:
        main_tag, main_size = struct.unpack("<4sI", wdt.read(148, 8))
        assert (main_tag[::-1], main_size) == (b"MAIN", 64 * 64 * 16)
        entry = wdt.read(156 + (tile_y * 64 + tile_x) * 16, 16)
        tile_offset, tile_size, _flags, _pad = struct.unpack("<4I", entry)
        assert tile_offset > 500_000_000 and tile_size > 0
        mhdr_tag, mhdr_size = struct.unpack("<4sI", wdt.read(tile_offset, 8))
        assert (mhdr_tag[::-1], mhdr_size) == (b"MHDR", 64)


def test_wmo_v14_from_single_file_archive(game_data: GameData) -> None:
    name = "World\\wmo\\Azeroth\\Buildings\\GoldshireInn\\GoldshireInn.wmo"
    with game_data.open(name) as wmo:
        tag, _size, version = struct.unpack("<4sII", wmo.read(0, 12))
        assert (tag[::-1], version) == (b"MVER", 14)
        assert wmo.read(12, 4)[::-1] == b"MOMO"


def test_loose_file_and_minimap_translation(game_data: GameData) -> None:
    location = game_data.locate("textures/Minimap/md5translate.txt")
    assert location is not None
    assert location.source == Source.LOOSE
    lines = game_data.read("textures\\Minimap\\md5translate.txt").decode("latin-1").splitlines()
    assert lines[0] == "dir: Azeroth"
    _source, hashed = lines[1].split("\t")
    blp = game_data.read("textures\\Minimap\\" + hashed)
    assert blp[:4] == b"BLP2"


def test_single_file_archives_are_indexed(game_data: GameData) -> None:
    wdts = [name for name in game_data.names() if name.lower().endswith(".wdt")]
    wdls = [name for name in game_data.names() if name.lower().endswith(".wdl")]
    wmos = [name for name in game_data.names() if name.lower().endswith(".wmo")]
    assert (len(wdts), len(wdls)) == (20, 20)
    assert len(wmos) == 492  # 491 under World/wmo, plus TheramoreDocks under World/Kalimdor


def test_unknown_name_raises(game_data: GameData) -> None:
    assert game_data.locate("World\\Maps\\Nowhere\\Nowhere.wdt") is None
    with pytest.raises(MpqError, match="not found"):
        game_data.open("World\\Maps\\Nowhere\\Nowhere.wdt")
