#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The terrain step on a small real map: outputs, indexes and incremental reruns."""

import json
from pathlib import Path

from PIL import Image

from extractor.maps import find_maps
from extractor.options import ExtractOptions
from extractor.steps import terrain
from libs.mpq.game_data import GameData
from libs.terrain.mesh import decode_mesh
from libs.wdt.wdt import WdtFile

SMALL_MAP = "RazorfenKraulInstance"  # 6 tiles


def test_bake_and_rerun(game_data: GameData, tmp_path: Path) -> None:
    (tmp_path / "terrain" / "v0").mkdir(parents=True)  # an older version, to be removed
    options = ExtractOptions(workers=2, png_compress_level=1)

    first = terrain.run(game_data, tmp_path, options, maps=[SMALL_MAP])
    assert (first.written, first.unchanged, first.skipped, first.warnings) == (6, 0, [], [])
    assert not (tmp_path / "terrain" / "v0").exists()

    output = tmp_path / first.path
    maps = json.loads((output / "maps.json").read_text())["maps"]
    assert maps == [
        {
            "key": "razorfenkraulinstance",
            "directory": SMALL_MAP,
            "name": maps[0]["name"],
            "ids": [47],
            "tiles": 6,
            "global_wmo": False,
        }
    ]
    tiles = json.loads((output / "razorfenkraulinstance/tiles.json").read_text())["tiles"]
    row, col, low, high = tiles[0]
    assert low <= high
    base = output / f"razorfenkraulinstance/{row}_{col}"
    mesh = decode_mesh(base.with_name(base.name + ".mesh").read_bytes())
    assert (mesh.row, mesh.col) == (row, col)
    assert (
        base.with_name(base.name + ".mesh.br").is_file() and base.with_name(base.name + ".mesh.gz").is_file()
    )
    with Image.open(base.with_name(base.name + ".alpha.png")) as atlas:
        assert (atlas.size, atlas.mode) == ((1056, 1056), "RGB")
    document = json.loads(base.with_name(base.name + ".json").read_text())
    assert len(document["chunks"]) == 256
    assert all(path.endswith(".png") and path == path.lower() for path in document["textures"])
    assert (output / "layout.bin").is_file()

    second = terrain.run(game_data, tmp_path, options, maps=[SMALL_MAP])
    assert (second.written, second.unchanged) == (0, 6)

    relevel = terrain.run(
        game_data, tmp_path, ExtractOptions(workers=2, png_compress_level=6), maps=[SMALL_MAP]
    )
    assert (relevel.written, relevel.unchanged) == (6, 0)


def test_missing_textures_are_listed(game_data: GameData) -> None:
    """Kalidar names KalidarMoss.blp, which the client does not have."""
    with game_data.open("World\\Maps\\Kalidar\\Kalidar.wdt") as source:
        wdt = WdtFile(source)
        for entry in wdt.tiles():
            tile = wdt.read_tile(entry.row, entry.col)
            if "Tileset\\Kalidar\\KalidarMoss.blp" in tile.textures:
                break
        else:
            raise AssertionError("no Kalidar tile names KalidarMoss.blp")
    document = json.loads(json.dumps(terrain.tile_document(tile, game_data)))
    missing = [document["textures"][index] for index in document["missing"]]
    assert "tileset/kalidar/kalidarmoss.png" in missing


def test_maps_from_map_dbc(game_data: GameData) -> None:
    sources = find_maps(game_data)
    by_key = {source.key: source for source in sources}
    assert by_key["test"].ids == (13, 29)  # two Map.dbc rows, one directory
    assert "scotttest" not in by_key  # no WDT
    assert len(sources) == 20
