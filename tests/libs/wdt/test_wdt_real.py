#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The WDT reader on the real 0.5.3 maps, with Goldshire as the reference tile."""

from collections.abc import Iterator

import numpy as np
import pytest

from libs.mpq.game_data import GameData
from libs.wdt.geometry import CHUNK_VERTICES, UNIT, tile_of
from libs.wdt.tile import Tile
from libs.wdt.wdt import WdtFile

GOLDSHIRE = (-9464.1, 72.7223, 56.466)  # alpha_world.worldports #593


def wdt_name(directory: str) -> str:
    return f"World\\Maps\\{directory}\\{directory}.wdt"


@pytest.fixture(scope="module")
def goldshire(game_data: GameData) -> Iterator[Tile]:
    with game_data.open(wdt_name("Azeroth")) as source:
        yield WdtFile(source).read_tile(49, 31)


@pytest.mark.parametrize(
    ("directory", "tiles", "global_wmo"),
    [
        ("Azeroth", 685, False),
        ("Kalimdor", 951, False),
        ("DeadminesInstance", 36, False),
        ("RazorfenDowns", 24, True),  # both terrain and a global WMO
        ("Blackfathom", 0, True),
        ("UnderMine", 0, False),  # empty
    ],
)
def test_map_headers(game_data: GameData, directory: str, tiles: int, global_wmo: bool) -> None:
    with game_data.open(wdt_name(directory)) as source:
        wdt = WdtFile(source)
        assert len(wdt.tiles()) == tiles
        assert (wdt.global_wmo is not None) == global_wmo


def test_azeroth_names(game_data: GameData) -> None:
    with game_data.open(wdt_name("Azeroth")) as source:
        wdt = WdtFile(source)
        assert (len(wdt.doodad_names), len(wdt.wmo_names)) == (1545, 244)
        assert wdt.has_tile(*tile_of(GOLDSHIRE[0], GOLDSHIRE[1]))


def test_goldshire_tile(goldshire: Tile) -> None:
    assert (goldshire.doodad_count, goldshire.wmo_count) == (1252, 9)
    assert len(goldshire.textures) == 8
    assert goldshire.textures[2] == "Tileset\\Elwynn\\ElwynnGrassBase.blp"
    assert [(chunk.index_x, chunk.index_y) for chunk in goldshire.chunks[:17:16]] == [(0, 0), (0, 1)]
    # Hole bits run (i // 2) * 4 + j // 2: chunk 191's bottom row continues in chunk 207 below it.
    assert (goldshire.chunks[191].holes, goldshire.chunks[207].holes) == (0xB000, 0x0003)


def test_height_at_the_goldshire_teleport(goldshire: Tile) -> None:
    chunk = goldshire.chunks[189]  # index_y 11, index_x 13
    assert (chunk.index_y, chunk.index_x) == (11, 13)
    nearest_centre = chunk.heights[81 + 7 * 8 + 6]  # inner vertex (7.5, 6.5), 0.3 yards away
    assert nearest_centre == pytest.approx(GOLDSHIRE[2], abs=0.05)


def test_normals_match_the_terrain_slope(goldshire: Tile) -> None:
    """World normals from MCNR agree with normals computed from the heights."""
    errors = []
    for chunk in goldshire.chunks:
        outer = chunk.heights[:81].astype(np.float64).reshape(9, 9)
        # x grows north (row i goes south), y grows west (column j goes east).
        d_dx = -(outer[2:, 1:-1] - outer[:-2, 1:-1]) / (2 * UNIT)
        d_dy = -(outer[1:-1, 2:] - outer[1:-1, :-2]) / (2 * UNIT)
        expected = np.stack([-d_dx, -d_dy, np.ones_like(d_dx)], axis=-1)
        expected /= np.linalg.norm(expected, axis=-1, keepdims=True)
        stored = chunk.normals[:81].astype(np.float64).reshape(9, 9, 3)[1:-1, 1:-1] / 127
        errors.append(((expected - stored) ** 2).sum(axis=-1).ravel())
    assert np.concatenate(errors).mean() < 0.002


def test_layers_alpha_and_shadow(goldshire: Tile) -> None:
    chunk = goldshire.chunks[189]
    assert len(chunk.layers) == 4
    assert chunk.layers[0].flags == 0 and all(layer.flags & 0x100 for layer in chunk.layers[1:])
    assert chunk.alpha.shape == (3, 64, 64)
    assert set(np.unique(chunk.alpha) % 17) == {0}  # 4-bit values scaled to 0..255
    assert chunk.shadow.shape == (64, 64) and chunk.shadow.dtype == bool
    assert chunk.heights.shape == (CHUNK_VERTICES,) and chunk.normals.shape == (CHUNK_VERTICES, 3)


def test_alpha_nibbles_are_low_first(goldshire: Tile) -> None:
    """Pixels inside a byte and across bytes differ alike only with the low nibble first."""
    inside = across = 0
    for chunk in goldshire.chunks:
        maps = chunk.alpha.astype(np.int16)
        inside += int(np.abs(maps[:, :, 0::2] - maps[:, :, 1::2]).sum())
        across += int(np.abs(maps[:, :, 1:-1:2] - maps[:, :, 2::2]).sum())
    assert across < 1.1 * inside


def test_river_heights_meet_at_chunk_edges(goldshire: Tile) -> None:
    """The 9 x 9 liquid grid runs like the terrain: shared edges have equal heights."""
    rivers = {index: chunk.liquids[0] for index, chunk in enumerate(goldshire.chunks) if chunk.liquids}
    assert rivers and all(liquid.kind == 0x04 for liquid in rivers.values())
    compared = 0
    for index, liquid in rivers.items():
        south = rivers.get(index + 16)
        if south is not None and index < 240:
            edge = (liquid.heights[8, :] < 1e30) & (south.heights[0, :] < 1e30)
            np.testing.assert_allclose(liquid.heights[8, edge], south.heights[0, edge], atol=0.01)
            compared += int(edge.sum())
    assert compared > 0


def test_river_and_ocean_in_one_chunk(game_data: GameData) -> None:
    with game_data.open(wdt_name("Azeroth")) as source:
        chunk = WdtFile(source).read_tile(37, 33).chunks[141]
    assert [liquid.kind for liquid in chunk.liquids] == [0x04, 0x08]  # stored in flag order
    ocean = chunk.liquids[1]
    assert ocean.drawn.any() and float(np.abs(ocean.heights[ocean.heights < 1e30]).max()) == 0.0
