#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""lights.lit: the client's layout, positions and interpolation."""

import pytest

from libs.lit.lit import DAY, LitError, color_at, read_lit, value_at
from libs.mpq.game_data import GameData
from libs.wdt.placement import TILE_OFFSET


def test_azeroth(game_data: GameData) -> None:
    lights = read_lit(game_data.read("World\\Maps\\Azeroth\\lights.lit"))
    assert len(lights) == 56 and lights[0].name == "Global Light" and lights[0].chunk == (-1, -1)
    duskwood = next(light for light in lights if light.name == "DuskWood")
    x, y, _z = duskwood.world_position(TILE_OFFSET)
    assert -11200 < x < -10200 and -600 < y < 600  # Duskwood, south of Elwynn
    assert duskwood.radius < duskwood.dropoff
    noon = lights[0].data["normal"]
    top = color_at(noon.bands[2], DAY // 2)
    assert top[2] > top[0]  # a blue sky at noon: colours are stored B G R A


def test_rejected_version(game_data: GameData) -> None:
    with pytest.raises(LitError, match="0x80000003"):
        read_lit(game_data.read("World\\Maps\\UnderMine\\lights.lit"))


def test_interpolation_wraps_at_midnight() -> None:
    markers = ((600, (0, 0, 0)), (2400, (240, 120, 60)))
    assert color_at(markers, 1500) == (120, 60, 30)
    # from 2400 round to 600 the next day is 1080 units; 0:00 is 480 in, with integer steps as the client
    assert color_at(markers, 0) == (133, 66, 33)
    assert value_at([600, 2400], [100.0, 400.0], 1500) == pytest.approx(250.0)
