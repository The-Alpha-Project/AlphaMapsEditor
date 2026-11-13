#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The .tel lookup tiers (PyPandariaEmu's behaviour) over a small worldports list."""

from app.locations.owner import Location, find_location


def _locations(*names: str) -> list[Location]:
    rows = [
        Location(entry=index, name=name, map_id=0, x=0.0, y=0.0, z=0.0, orientation=0.0)
        for index, name in enumerate(names)
    ]
    return sorted(rows, key=lambda location: (location.name.casefold(), location.entry))


PLACES = _locations(
    "Goldshire", "goldblack", "goldcellar", "orgrimmar", "inorgrimar", "Ironforge", "ironarmor"
)


def test_exact_match_ignores_case_and_surrounding_spaces() -> None:
    match = find_location(PLACES, "  GOLDSHIRE ")
    assert match is not None and (match.location.name, match.tier) == ("Goldshire", "exact")


def test_prefix_takes_the_alphabetically_first_name() -> None:
    match = find_location(PLACES, "gold")
    assert match is not None and (match.location.name, match.tier) == ("goldblack", "prefix")
    match = find_location(PLACES, "iron")
    assert match is not None and match.location.name == "ironarmor"


def test_fuzzy_match_when_nothing_starts_with_the_text() -> None:
    match = find_location(PLACES, "orgrimar")
    assert match is not None and (match.location.name, match.tier) == ("orgrimmar", "fuzzy")


def test_no_match_and_empty_text() -> None:
    assert find_location(PLACES, "xyzzy") is None
    assert find_location(PLACES, "   ") is None


def test_inner_words_are_not_prefixes() -> None:
    """'grimar' is inside 'inorgrimar' but starts no name; only the fuzzy tier could find it."""
    match = find_location(PLACES, "grimmar")
    assert match is None or match.tier == "fuzzy"
