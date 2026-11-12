#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Which maps exist: Map.dbc rows whose WDT is in the client.

    find_maps(game, only=None) -> list[MapSource]

A map's key is its WDT directory in lower case (azeroth, kalimdor, ...);
the terrain and minimap steps both name their output directories by it.
Two Map.dbc rows can share a directory (Test and test), so a MapSource
carries every id that points at it.
"""

import logging
from dataclasses import dataclass

from libs.dbc.reader import DbcFile
from libs.dbc.tables import read_map
from libs.mpq.game_data import GameData

MAP_DBC = "DBFilesClient\\Map.dbc"

log = logging.getLogger("extractor.maps")


@dataclass(frozen=True, slots=True)
class MapSource:
    key: str  # the WDT directory in lower case
    directory: str  # as written in Map.dbc
    name: str
    ids: tuple[int, ...]

    @property
    def wdt(self) -> str:
        return f"World\\Maps\\{self.directory}\\{self.directory}.wdt"


def find_maps(game: GameData, only: list[str] | None = None) -> list[MapSource]:
    """Maps in Map.dbc whose WDT exists, one per directory (case-insensitive), sorted by key.

    only: limit to these WDT directories (tests); None = every map.
    """
    wanted = None if only is None else {name.lower() for name in only}
    rows = read_map(DbcFile.parse(game.read(MAP_DBC)))
    by_key: dict[str, MapSource] = {}
    for row in sorted(rows, key=lambda item: item.id):
        key = row.directory.lower()
        if wanted is not None and key not in wanted:
            continue
        if key in by_key:
            known = by_key[key]
            by_key[key] = MapSource(key, known.directory, known.name, (*known.ids, row.id))
            continue
        source = MapSource(key, row.directory, row.name, (row.id,))
        if not game.exists(source.wdt):
            log.info("map %d %s has no WDT; skipped", row.id, row.directory)
            continue
        by_key[key] = source
    return [by_key[key] for key in sorted(by_key)]
