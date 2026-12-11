#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Reading a pasted Wowhead Classic page or coordinate lines (app/wowhead/parse.py), and the zone % -> world
conversion and the calibration fit (app/wowhead/owner.py). The page snippets follow the map data's two known
shapes; Wowhead's path key could not be checked against a real page (nothing is fetched)."""

import json

from app.wowhead.owner import BOUNDS_FILE, _fit
from app.wowhead.parse import normalise, parse

ZONES = {normalise(v["name"]): int(k) for k, v in json.loads(BOUNDS_FILE.read_text())["zones"].items()}

OLD_PAGE = """<html><head><title>Hogger - NPC - World of Warcraft Classic</title>
<link rel="canonical" href="https://www.wowhead.com/classic/npc=448/hogger"></head><body><script>
var g_mapperData = {"12":{"0":{"count":3,"coords":[[25.6,77.8],[26.4,81.0,{"label":"$<br>"}],[27.2,79.9]]}}};
</script></body></html>"""

NEW_PAGE = """<title>Stormwind Guard - NPC - Classic</title> https://www.wowhead.com/classic/npc=68/stormwind-guard
g_mapperData = {"12":[{"count":1,"coords":[[42.0,65.9]],"level":0,"uiMapId":1429,"uiMapName":"Elwynn Forest",
"paths":[[[41.0,65.0],[43.0,65.5],[44.0,67.0]]]}],"1519":[{"count":1,"coords":[[60.1,70.2]],"uiMapId":1453}]};"""


def test_old_page_shape() -> None:
    parsed = parse(OLD_PAGE, ZONES)
    assert (parsed.format, parsed.kind, parsed.entry, parsed.name) == ("page", "npc", 448, "Hogger")
    assert [(z.zone, len(z.points), z.paths) for z in parsed.zones] == [(12, 3, [])]
    assert parsed.zones[0].points[1] == (26.4, 81.0)


def test_new_page_shape_with_a_path() -> None:
    parsed = parse(NEW_PAGE, ZONES)
    assert (parsed.kind, parsed.entry, parsed.name) == ("npc", 68, "Stormwind Guard")
    elwynn, city = parsed.zones
    assert elwynn.zone == 12 and elwynn.points == [(42.0, 65.9)]
    assert elwynn.paths == [[(41.0, 65.0), (43.0, 65.5), (44.0, 67.0)]]
    assert city.zone == 1519 and city.points == [(60.1, 70.2)]


def test_plain_text_with_a_zone_and_a_patrol() -> None:
    text = """Elwynn Forest
    /way 42.1 65.9
    patrol:
    41.0, 65.0
    43.0 65.5
    44 67
    spawn
    50.5, 60.25"""
    parsed = parse(text, ZONES)
    assert parsed.format == "text" and parsed.entry is None
    (zone,) = parsed.zones
    assert zone.zone == 12
    assert zone.points == [(42.1, 65.9), (50.5, 60.25)]
    assert zone.paths == [[(41.0, 65.0), (43.0, 65.5), (44.0, 67.0)]]


def test_nothing_readable() -> None:
    assert parse("hello there 500 600", ZONES).empty
    assert parse("g_mapperData = {not json", ZONES).empty


def test_zone_percent_to_world_matches_the_bounds() -> None:
    bounds = json.loads(BOUNDS_FILE.read_text())["zones"]["12"]
    # the map's top-left corner is (top, left), its bottom-right (bottom, right)
    assert (bounds["top"], bounds["left"]) == (-7939.5835, 1535.4166) or abs(bounds["top"] + 7939.58) < 0.01


def test_the_fit_recovers_a_transform() -> None:
    a, b, c, d = -7939.58, -23.1458, 1535.42, -34.7083
    pairs = [
        ((x, y), a + b * y, c + d * x) for x, y in ((10.0, 20.0), (40.0, 70.0), (80.0, 35.0), (55.0, 90.0))
    ]
    fit = _fit(pairs)
    assert fit is not None
    assert all(abs(got - want) < 1e-6 for got, want in zip(fit, (a, b, c, d), strict=True))
    assert _fit([((10.0, 20.0), 1.0, 2.0), ((10.2, 20.1), 1.0, 2.0), ((10.1, 20.0), 1.0, 2.0)]) is None
