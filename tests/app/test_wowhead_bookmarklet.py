#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The Wowhead bookmarklet's payload (app/wowhead/bookmarklet.py) turned into page text and read
(app/wowhead/parse.py). Nothing is fetched, not even here: the fixtures in build/fixtures/ are what the
user's own browser saved (wowhead_npc_<entry>.json / wowhead_object_<entry>.json from the receiving page's
"Save for tests", and the pages themselves as .html); the tests that read them are skipped until then."""

import json
from pathlib import Path

import pytest

from app.wowhead.bookmarklet import page_text
from app.wowhead.owner import BOUNDS_FILE
from app.wowhead.parse import normalise, parse

ZONES = {normalise(v["name"]): int(k) for k, v in json.loads(BOUNDS_FILE.read_text())["zones"].items()}
FIXTURES = Path(__file__).resolve().parents[2] / "build" / "fixtures"

PAYLOAD = {
    "v": 1,
    "url": "https://www.wowhead.com/classic/npc=1976/stormwind-city-patroller",
    "title": "Stormwind City Patroller - NPC - World of Warcraft Classic",
    "name": "Stormwind City Patroller",
    "mapper": {"1519": [{"count": 2, "coords": [[60.1, 70.2], [61.0, 71.5]], "uiMapId": 1453}]},
    "scripts": [],
}


def test_payload_with_map_data() -> None:
    parsed = parse(page_text(PAYLOAD), ZONES)
    assert (parsed.format, parsed.kind, parsed.entry, parsed.name) == (
        "page",
        "npc",
        1976,
        "Stormwind City Patroller",
    )
    assert [(zone.zone, zone.points) for zone in parsed.zones] == [(1519, [(60.1, 70.2), (61.0, 71.5)])]


def test_payload_with_only_the_scripts() -> None:
    script = 'var g_mapperData = {"12":{"0":{"count":1,"coords":[[42.0,65.9]]}}};\nnew Mapper(g_mapperData);'
    payload = {
        **PAYLOAD,
        "url": "https://www.wowhead.com/classic/object=1617/silverleaf",
        "name": "Silverleaf",
        "mapper": None,
        "scripts": [script],
    }
    parsed = parse(page_text(payload), ZONES)
    assert (parsed.kind, parsed.entry, parsed.name) == ("object", 1617, "Silverleaf")
    assert parsed.zones[0].zone == 12 and parsed.zones[0].points == [(42.0, 65.9)]


def test_name_falls_back_to_the_title() -> None:
    parsed = parse(page_text({**PAYLOAD, "name": None}), ZONES)
    assert parsed.name == "Stormwind City Patroller"


@pytest.mark.parametrize(
    ("payload", "message"),
    [
        (None, "another version"),
        ({**PAYLOAD, "v": 2}, "another version"),
        ({**PAYLOAD, "url": "https://www.wowhead.com/npc=1976"}, "Only Wowhead Classic"),
        ({**PAYLOAD, "url": "https://www.wowhead.com/classic/item=2589"}, "Only Wowhead Classic"),
        ({**PAYLOAD, "url": "https://evil.example/classic/npc=1"}, "Only Wowhead Classic"),
        ({**PAYLOAD, "mapper": [1, 2]}, "map data"),
        ({**PAYLOAD, "scripts": [1]}, "scripts"),
    ],
)
def test_refused(payload: object, message: str) -> None:
    with pytest.raises(ValueError, match=message):
        page_text(payload)


def _fixtures(pattern: str) -> list[Path]:
    return sorted(FIXTURES.glob(pattern)) if FIXTURES.is_dir() else []


@pytest.mark.parametrize("path", _fixtures("wowhead_*.json"), ids=lambda path: path.name)
def test_saved_payload(path: Path) -> None:
    parsed = parse(page_text(json.loads(path.read_text())), ZONES)
    assert parsed.kind in {"npc", "object"} and parsed.entry is not None
    assert not parsed.empty, f"{path.name}: no positions read ({parsed.format})"
    assert all(zone.zone is not None for zone in parsed.zones)


@pytest.mark.parametrize("path", _fixtures("wowhead_*.html"), ids=lambda path: path.name)
def test_saved_page(path: Path) -> None:
    parsed = parse(path.read_text(errors="replace"), ZONES)
    assert parsed.format == "page", f"{path.name}: no g_mapperData in the saved page"
    assert not parsed.empty
