#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of named locations: alpha-core's worldports, read only.

    owner = LocationOwner(pool, settings)
    owner.find(name)   -> LocationMatch | None    what `.tel <name>` goes to
    owner.search(text) -> list[Location]          what `.tel search <text>` lists
    owner.on_map(map_id) -> list[Location]        every location of a map (the full-screen minimap)

alpha_world.worldports is the table alpha-core's own `.tel` reads (1 522
named positions on 17 maps). The matching copies PyPandariaEmu's `.tel`
(its TeleportRepository.get and .search), not alpha-core's:

  find: the whole name, trimmed, case-insensitive, in three tiers, the first
        that matches wins:
          1. exact:  the name equals a location's name
          2. prefix: the alphabetically first name starting with it
          3. fuzzy:  the closest name by difflib (get_close_matches, cutoff 0.7)
        No match gives None.
  search: every name containing the text, case-insensitive, alphabetical.

Unlike PyPandariaEmu, the text is matched literally (its SQL LIKE treated
% and _ in the input as wildcards). Two worldports can share a name
(Feralas1); the one with the lowest entry is used, as an exact query would
return first. The table is read at most every CACHE_SECONDS: it is small, and
the fuzzy tier needs all names anyway.
"""

import difflib
import threading
import time
from dataclasses import dataclass

from app.database.pool import ConnectionPool
from app.database.queries import fetch_all, quote_identifier
from app.settings.owner import SettingsOwner

WORLD_DATABASE_SETTING = "alpha_core.world_database"
FUZZY_CUTOFF = 0.7  # PyPandariaEmu's (and its legacy find_teleport's) cutoff
CACHE_SECONDS = 30.0


@dataclass(frozen=True)
class Location:
    entry: int
    name: str
    map_id: int
    x: float
    y: float
    z: float
    orientation: float


@dataclass(frozen=True)
class LocationMatch:
    location: Location
    tier: str  # "exact", "prefix" or "fuzzy"


class LocationOwner:
    def __init__(self, pool: ConnectionPool, settings: SettingsOwner) -> None:
        self._pool = pool
        self._settings = settings
        self._lock = threading.Lock()
        self._cached: tuple[float, list[Location]] | None = None

    def find(self, name: str) -> LocationMatch | None:
        return find_location(self.all(), name)

    def search(self, text: str) -> list[Location]:
        needle = text.strip().casefold()
        return [location for location in self.all() if needle in location.name.casefold()]

    def on_map(self, map_id: int) -> list[Location]:
        return [location for location in self.all() if location.map_id == map_id]

    def all(self) -> list[Location]:
        """Every worldport, alphabetical (case-insensitive), then by entry."""
        with self._lock:
            if self._cached is not None and time.monotonic() - self._cached[0] < CACHE_SECONDS:
                return self._cached[1]
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        rows = fetch_all(self._pool, f"SELECT entry, name, map, x, y, z, o FROM {database}.worldports")
        locations = [
            Location(
                entry=int(row["entry"]),
                name=str(row["name"]),
                map_id=int(row["map"]),
                x=float(row["x"]),
                y=float(row["y"]),
                z=float(row["z"]),
                orientation=float(row["o"]),
            )
            for row in rows
        ]
        locations.sort(key=lambda location: (location.name.casefold(), location.entry))
        with self._lock:
            self._cached = (time.monotonic(), locations)
        return locations


def find_location(locations: list[Location], name: str) -> LocationMatch | None:
    """PyPandariaEmu's three tiers over `locations` (alphabetical, as all() returns them)."""
    wanted = name.strip().casefold()
    if not wanted:
        return None
    for location in locations:
        if location.name.casefold() == wanted:
            return LocationMatch(location, "exact")
    for location in locations:
        if location.name.casefold().startswith(wanted):
            return LocationMatch(location, "prefix")
    by_name: dict[str, Location] = {}
    for location in locations:
        by_name.setdefault(location.name.casefold(), location)
    close = difflib.get_close_matches(wanted, list(by_name), n=1, cutoff=FUZZY_CUTOFF)
    return LocationMatch(by_name[close[0]], "fuzzy") if close else None
