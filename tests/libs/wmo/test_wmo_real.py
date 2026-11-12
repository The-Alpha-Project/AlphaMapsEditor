#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""v14 WMOs from the 0.5.3 client, and their placements against the terrain."""

from collections.abc import Iterator

import numpy as np
import pytest

from libs.mpq.game_data import GameData
from libs.terrain.heightmap import HeightTile, encode_heights
from libs.terrain.mesh import build_tile_mesh
from libs.wdt.geometry import tile_of
from libs.wdt.placement import placement_matrix, world_bounds
from libs.wdt.tile import Tile
from libs.wdt.wdt import WdtFile
from libs.wmo.root import WmoError
from libs.wmo.wmo import Wmo, read_wmo

INN = "World\\wmo\\Azeroth\\Buildings\\GoldshireInn\\GoldshireInn.wmo"
BROKEN = "World\\wmo\\Azeroth\\Buildings\\OilPlatform\\OilPlatform.wmo"


@pytest.fixture(scope="module")
def inn(game_data: GameData) -> Wmo:
    return read_wmo(game_data.read(INN))


@pytest.fixture(scope="module")
def goldshire(game_data: GameData) -> Iterator[Tile]:
    with game_data.open("World\\Maps\\Azeroth\\Azeroth.wdt") as source:
        yield WdtFile(source).read_tile(49, 31)


def test_goldshire_inn(inn: Wmo) -> None:
    assert len(inn.groups) == inn.root.group_count == len(inn.root.groups)
    assert all(material.version == 5 for material in inn.root.materials)
    assert [item.name for item in inn.root.doodad_sets][0] == "Set_$DefaultGlobal"
    assert inn.root.doodads and all(
        abs(np.linalg.norm(item.rotation) - 1) < 1e-3 for item in inn.root.doodads
    )
    for group in inn.groups:
        assert len(group.positions) == 3 * len(group.triangle_materials)
        drawn = sum(batch.count for batch in group.batches)
        collision = int((group.triangle_materials == 0xFF).sum())
        assert drawn == len(group.indices) and drawn // 3 + collision <= len(group.triangle_materials)
        assert all(batch.material < len(inn.root.materials) for batch in group.batches)


def test_broken_file_is_an_error(game_data: GameData) -> None:
    with pytest.raises(WmoError):
        read_wmo(game_data.read(BROKEN))


def test_placement_reproduces_the_stored_world_bounds(game_data: GameData, goldshire: Tile) -> None:
    """MODF stores each placed WMO's world box: the group boxes, rotated and moved into place."""
    checked = 0
    for placement in goldshire.wmos:
        root = read_wmo(game_data.read(placement.model)).root
        low = np.min([group.bounds[:3] for group in root.groups], axis=0)
        high = np.max([group.bounds[3:] for group in root.groups], axis=0)
        corners = np.array(
            [[x, y, z] for x in (low[0], high[0]) for y in (low[1], high[1]) for z in (low[2], high[2])]
        )
        matrix = placement_matrix(placement)
        world = corners @ matrix[:3, :3].T + matrix[:3, 3]
        stored_low, stored_high = world_bounds(placement)
        np.testing.assert_allclose(world.min(axis=0), stored_low, atol=0.1)
        np.testing.assert_allclose(world.max(axis=0), stored_high, atol=0.1)
        checked += 1
    assert checked == 9


def test_placements_stand_on_the_terrain(goldshire: Tile) -> None:
    heights = HeightTile.decode(encode_heights(49, 31, build_tile_mesh(goldshire).positions[:, 2]))
    inn = next(item for item in goldshire.wmos if "goldshireinn" in item.model)
    matrix = placement_matrix(inn)
    assert matrix[2, 3] == pytest.approx(heights.height_at(matrix[0, 3], matrix[1, 3]), abs=0.1)
    offsets = []
    for doodad in goldshire.doodads:
        matrix = placement_matrix(doodad)
        if tile_of(matrix[0, 3], matrix[1, 3]) != (49, 31):
            continue  # placed in a neighbouring tile; tiles list what overlaps them
        offsets.append(matrix[2, 3] - heights.height_at(matrix[0, 3], matrix[1, 3]))
    gaps = np.abs(np.array(offsets))
    assert np.median(gaps) < 0.05 and (gaps < 0.5).mean() > 0.85  # trees, bushes and fences on the ground


@pytest.mark.parametrize("name", [INN, "World\\wmo\\Azeroth\\Buildings\\Stormwind\\Stormwind.wmo"])
def test_batches_index_from_their_vertex_base(game_data: GameData, name: str) -> None:
    """Read from the range's vertex start (as the client), each batch's triangles have its MOPY material."""
    wmo = read_wmo(game_data.read(name))
    mismatched = 0
    exterior_in_interior = 0
    for group in wmo.groups:
        for batch in group.batches:
            used = group.indices[batch.start : batch.start + batch.count].astype(np.int64) + batch.vertex_base
            triangles = np.unique(used // 3)
            if set(group.triangle_materials[triangles].tolist()) != {batch.material}:
                mismatched += 1
            if batch.vertex_base and not group.flags & 0x48:
                exterior_in_interior += 1
    assert mismatched == 0
    if name == INN:
        assert exterior_in_interior > 0  # the windows of the inn's rooms
