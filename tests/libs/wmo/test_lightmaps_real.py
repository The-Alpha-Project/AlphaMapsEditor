#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Light maps (MOLV, MOLD) of the Goldshire inn's interior groups."""

import numpy as np

from libs.mpq.game_data import GameData
from libs.wmo.lightmaps import LIGHTMAP_SIDE, read_lightmaps
from libs.wmo.wmo import read_wmo

INN = "World\\wmo\\Azeroth\\Buildings\\GoldshireInn\\GoldshireInn.wmo"


def test_interior_groups_have_light_maps(game_data: GameData) -> None:
    inn = read_wmo(game_data.read(INN))
    interiors = [group for group in inn.groups if not group.flags & 0x48]
    assert interiors
    for group in interiors:
        lightmaps = read_lightmaps(group)
        assert lightmaps is not None
        assert lightmaps.uv.shape == (len(group.positions), 2)
        assert all(image.shape == (LIGHTMAP_SIDE, LIGHTMAP_SIDE, 3) for image in lightmaps.images)
        assert max(batch.light_map for batch in group.batches) < len(lightmaps.images)
        # Light-map uv lies on the image, and the maps are not blank.
        assert lightmaps.uv.min() >= -0.01 and lightmaps.uv.max() <= 1.01
        assert np.mean([image.mean() for image in lightmaps.images]) > 10


def test_exterior_groups_have_none(game_data: GameData) -> None:
    inn = read_wmo(game_data.read(INN))
    for group in inn.groups:
        if group.flags & 0x48:
            assert read_lightmaps(group) is None
