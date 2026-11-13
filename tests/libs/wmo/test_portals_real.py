#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""WMO portals (MOPV, MOPT, MOPR) and each group's portal range in its MOGP header."""

from libs.mpq.game_data import GameData
from libs.wmo.portals import read_portals
from libs.wmo.wmo import read_wmo

INN = "World\\wmo\\Azeroth\\Buildings\\GoldshireInn\\GoldshireInn.wmo"
ORGRIMMAR = "World\\wmo\\Kalimdor\\Ogrimmar\\Ogrimmar.wmo"


def test_group_ranges_cover_every_reference(game_data: GameData) -> None:
    """Read as two u16 after a padding u32, the groups' portal ranges tile MOPR exactly."""
    for name in (INN, ORGRIMMAR):
        wmo = read_wmo(game_data.read(name))
        portals = read_portals(wmo.root)
        ranges = sorted(
            (group.portal_start, group.portal_count) for group in wmo.groups if group.portal_count
        )
        covered = 0
        for start, count in ranges:
            assert start == covered, (name, start, covered)
            covered += count
        assert covered == len(portals.references), name


def test_references_name_existing_groups_and_portals(game_data: GameData) -> None:
    wmo = read_wmo(game_data.read(ORGRIMMAR))
    portals = read_portals(wmo.root)
    assert (len(portals.portals), len(portals.references)) == (209, 418)
    assert all(group < len(wmo.groups) and side in (-1, 1) for _portal, group, side in portals.references)
    assert all(count >= 3 for _start, count, _normal, _d in portals.portals)


def test_inn_reaches_the_outside_through_one_portal(game_data: GameData) -> None:
    """Goldshire inn: group 0 leads through portal 0 into group 11, an outdoor group (0x08)."""
    wmo = read_wmo(game_data.read(INN))
    portals = read_portals(wmo.root)
    first = wmo.groups[0]
    references = portals.references[first.portal_start : first.portal_start + first.portal_count]
    assert (0, 11, 1) in references
    assert wmo.groups[11].flags & 0x08
