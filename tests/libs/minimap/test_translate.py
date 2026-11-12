#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""md5translate.txt: synthetic edge cases and the real 0.5.3 file."""

from collections import Counter

import numpy as np
import pytest

from libs.blp.decoder import decode
from libs.minimap.translate import TranslateError, parse_translate
from libs.mpq.game_data import GameData
from libs.wdt.wdt import WdtFile

TRANSLATE = "textures\\Minimap\\md5translate.txt"
HASH = "0123456789abcdef0123456789abcdef.blp"


def test_tile_names_are_column_then_row() -> None:
    text = f"dir: Azeroth\nAzeroth\\map31_49.blp\t{HASH}\n\ndir: wmo\\x\nwmo\\x\\y_000_00.blp\t{HASH}\n"
    translation = parse_translate(text)
    assert [(tile.directory, tile.row, tile.col) for tile in translation.tiles] == [("Azeroth", 49, 31)]
    assert translation.tiles[0].blp == "textures\\Minimap\\" + HASH
    assert translation.other == (("wmo\\x\\y_000_00.blp", HASH),)


def test_malformed_lines_are_errors() -> None:
    with pytest.raises(TranslateError, match="line 1"):
        parse_translate("Azeroth\\map31_49.blp c215.blp")
    with pytest.raises(TranslateError, match="outside"):
        parse_translate(f"Azeroth\\map64_00.blp\t{HASH}")


@pytest.fixture(scope="module")
def real_tiles(game_data: GameData) -> Counter[str]:
    translation = parse_translate(game_data.read(TRANSLATE).decode("latin-1"))
    assert all(game_data.exists(tile.blp) for tile in translation.tiles)
    return Counter(tile.directory for tile in translation.tiles)


def test_real_file(real_tiles: Counter[str]) -> None:
    assert real_tiles["Azeroth"] == 701 and real_tiles["Kalimdor"] == 951
    assert real_tiles["RazorfenDownsInstance"] == 24 and real_tiles["WailingCavernsInstance"] == 1


@pytest.mark.parametrize(
    ("directory", "wdt_directory"),
    [
        ("Kalimdor", "Kalimdor"),
        ("RazorfenDownsInstance", "RazorfenDowns"),
        ("RazorfenKraul", "RazorfenKraulInstance"),
    ],
)
def test_tiles_match_the_wdt(game_data: GameData, directory: str, wdt_directory: str) -> None:
    translation = parse_translate(game_data.read(TRANSLATE).decode("latin-1"))
    minimap = {(tile.row, tile.col) for tile in translation.tiles if tile.directory == directory}
    with game_data.open(f"World\\Maps\\{wdt_directory}\\{wdt_directory}.wdt") as source:
        terrain = {(entry.row, entry.col) for entry in WdtFile(source).tiles()}
    assert minimap == terrain


def test_images_run_east_and_south(game_data: GameData) -> None:
    """A tile's right edge continues in the next column, its bottom edge in the next row."""
    translation = parse_translate(game_data.read(TRANSLATE).decode("latin-1"))
    blp = {(tile.row, tile.col): tile.blp for tile in translation.tiles if tile.directory == "Azeroth"}

    def pixels(row: int, col: int) -> np.ndarray:
        return decode(game_data.read(blp[(row, col)])).rgba[:, :, :3].astype(np.int32)

    here, east, south = pixels(49, 31), pixels(49, 32), pixels(50, 31)
    as_named = np.abs(here[:, -1] - east[:, 0]).mean() + np.abs(here[-1, :] - south[0, :]).mean()
    transposed = np.abs(here[-1, :] - east[0, :]).mean() + np.abs(here[:, -1] - south[:, 0]).mean()
    assert as_named < transposed / 2


def test_wmo_tile_names() -> None:
    from libs.minimap.translate import wmo_tiles

    text = f"dir: wmo\\x\nwmo\\X\\Inn_012_01_02.blp\t{HASH}\n"
    tiles = wmo_tiles(parse_translate(text))
    assert list(tiles) == ["World\\wmo\\X\\Inn.wmo"]
    (tile,) = tiles["World\\wmo\\X\\Inn.wmo"]
    assert (tile.group, tile.x, tile.y) == (12, 1, 2)


def test_real_wmo_tiles(game_data: GameData) -> None:
    from libs.minimap.translate import wmo_tiles

    tiles = wmo_tiles(parse_translate(game_data.read(TRANSLATE).decode("latin-1")))
    existing = [path for path in tiles if game_data.exists(path)]
    assert (len(tiles), len(existing)) == (182, 181)  # TanarisRuins03 is not a WMO
    assert sum(len(items) for items in tiles.values()) == 2408
