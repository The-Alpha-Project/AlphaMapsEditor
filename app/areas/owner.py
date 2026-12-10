#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of area names (alpha_dbc.AreaTable) and where they lie, read only (the minimap's area names).

    owner = AreaOwner(pool, settings, cache_dir)
    owner.labels(map_id) -> list[AreaLabel]   every area of the map that some terrain chunk names
    owner.at(map_id, x, y) -> (area, zone)    the names of the area and its zone where (x, y) lies, from the
                                              terrain chunk there (None where no chunk or no area); a zone
                                              itself gives (zone, None)
    chunk_at(x, y) -> (row, col, index)       the terrain chunk holding a world (x, y)
    labels_of(chunks, areas) -> list[AreaLabel]   the placing, on plain data (tested without files)

Where an area lies comes from the terrain: every chunk names its area (MCNK's area number, kept by the
terrain step in cache/terrain/v<n>/<map>/<row>_<col>.json), and AreaTable gives each number (AreaNumber, per
continent: ContinentID is the map) its name and its zone (ParentAreaNum; 0 for a zone itself). A zone's
chunks are its own and its subzones'. A label stands on the chunk of the area nearest the centre of all its
chunks, so an area in two parts still gets a point inside one of them. Area number 0 (no area) is left out.
Read once per map and kept until the cache changes.
"""

import json
import logging
import threading
from dataclasses import dataclass
from pathlib import Path

from app.database.pool import ConnectionPool
from app.database.queries import fetch_all, quote_identifier
from app.settings.owner import SettingsOwner
from libs.wdt.geometry import CHUNK_SIZE, CHUNKS_PER_SIDE, MAP_TILES, TILE_SIZE, tile_of, tile_origin

log = logging.getLogger(__name__)

DBC_DATABASE_SETTING = "alpha_core.dbc_database"
MANIFEST = "manifest.json"
TERRAIN_STEP = "terrain"


@dataclass(frozen=True)
class AreaInfo:
    number: int
    name: str
    parent: int  # the zone's area number; 0 for a zone


@dataclass(frozen=True)
class AreaLabel:
    number: int
    name: str
    zone: bool
    x: float
    y: float
    chunks: int


def chunk_centre(row: int, col: int, index: int) -> tuple[float, float]:
    """World (x, y) of a chunk's centre; chunks run west to east, then north to south (the terrain step)."""
    x0, y0 = tile_origin(row, col)
    chunk_row, chunk_col = divmod(index, CHUNKS_PER_SIDE)
    return x0 + TILE_SIZE - (chunk_row + 0.5) * CHUNK_SIZE, y0 + TILE_SIZE - (chunk_col + 0.5) * CHUNK_SIZE


def chunk_at(x: float, y: float) -> tuple[int, int, int]:
    """The (row, col, index) of the chunk holding world (x, y): chunk_centre's inverse."""
    row, col = tile_of(x, y)
    x0, y0 = tile_origin(min(max(row, 0), MAP_TILES - 1), min(max(col, 0), MAP_TILES - 1))
    chunk_row = min(max(int((x0 + TILE_SIZE - x) // CHUNK_SIZE), 0), CHUNKS_PER_SIDE - 1)
    chunk_col = min(max(int((y0 + TILE_SIZE - y) // CHUNK_SIZE), 0), CHUNKS_PER_SIDE - 1)
    return row, col, chunk_row * CHUNKS_PER_SIDE + chunk_col


def names_at(number: int | None, areas: dict[int, AreaInfo]) -> tuple[str | None, str | None]:
    """An area number's (area, zone) names; a zone itself is (zone, None)."""
    area = None if number is None or number == 0 else areas.get(number)
    if area is None:
        return None, None
    zone = areas.get(area.parent) if area.parent != 0 else None
    return area.name, None if zone is None else zone.name


def labels_of(chunks: dict[int, list[tuple[float, float]]], areas: dict[int, AreaInfo]) -> list[AreaLabel]:
    """chunks: area number -> the centres of the chunks naming it."""
    members: dict[int, list[tuple[float, float]]] = {}
    for number, points in chunks.items():
        area = areas.get(number)
        if area is None or number == 0:  # 0: no area (AreaTable's '***On Map Dungeon***' placeholder)
            continue
        members.setdefault(number, []).extend(points)
        if area.parent != 0 and area.parent in areas:
            members.setdefault(area.parent, []).extend(points)
    labels = []
    for number, points in members.items():
        cx = sum(x for x, _ in points) / len(points)
        cy = sum(y for _, y in points) / len(points)
        x, y = min(points, key=lambda point: (point[0] - cx) ** 2 + (point[1] - cy) ** 2)
        area = areas[number]
        labels.append(AreaLabel(number, area.name, area.parent == 0, round(x, 1), round(y, 1), len(points)))
    labels.sort(key=lambda label: (not label.zone, -label.chunks))
    return labels


Places = dict[tuple[int, int, int], int]  # (row, col, chunk index) -> area number
MapAreas = tuple[list[AreaLabel], Places, dict[int, AreaInfo]]


class AreaOwner:
    def __init__(self, pool: ConnectionPool, settings: SettingsOwner, cache_dir: Path) -> None:
        self._pool = pool
        self._settings = settings
        self._cache_dir = cache_dir
        self._lock = threading.Lock()
        # map id -> (cache stamp, labels, the area number of every chunk, the map's areas)
        self._kept: dict[int, tuple[str, MapAreas]] = {}

    def labels(self, map_id: int) -> list[AreaLabel]:
        return self._map(map_id)[0]

    def at(self, map_id: int, x: float, y: float) -> tuple[str | None, str | None]:
        _, places, areas = self._map(map_id)
        return names_at(places.get(chunk_at(x, y)), areas)

    def _map(self, map_id: int) -> MapAreas:
        try:
            manifest = json.loads((self._cache_dir / MANIFEST).read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            log.warning("cannot read the cache manifest: %s", error)
            return [], {}, {}
        stamp = str(manifest.get("generated_at", ""))
        with self._lock:
            kept = self._kept.get(map_id)
            if kept is not None and kept[0] == stamp:
                return kept[1]
        step = manifest.get("steps", {}).get(TERRAIN_STEP)
        found: MapAreas = ([], {}, {}) if not step else self._read(map_id, self._cache_dir / step["path"])
        with self._lock:
            self._kept[map_id] = (stamp, found)
        return found

    def _read(self, map_id: int, terrain: Path) -> MapAreas:
        maps = json.loads((terrain / "maps.json").read_text(encoding="utf-8"))["maps"]
        key = next((entry["key"] for entry in maps if map_id in entry["ids"]), None)
        if key is None:
            return [], {}, {}
        chunks: dict[int, list[tuple[float, float]]] = {}
        places: Places = {}
        for path in (terrain / key).glob("*_*.json"):
            row, col = (int(part) for part in path.stem.split("_"))
            document = json.loads(path.read_text(encoding="utf-8"))
            for index, chunk in enumerate(document["chunks"]):
                chunks.setdefault(int(chunk["area"]), []).append(chunk_centre(row, col, index))
                places[(row, col, index)] = int(chunk["area"])
        database = quote_identifier(str(self._settings.get_value(DBC_DATABASE_SETTING)))
        rows = fetch_all(
            self._pool,
            f"SELECT AreaNumber, ParentAreaNum, AreaName_enUS FROM {database}.AreaTable "
            "WHERE ContinentID = %s",
            (map_id,),
        )
        areas = {
            int(row["AreaNumber"]): AreaInfo(  # the dbc import keeps a backslash before apostrophes
                int(row["AreaNumber"]),
                str(row["AreaName_enUS"] or "").replace("\\'", "'"),
                int(row["ParentAreaNum"]),
            )
            for row in rows
        }
        return labels_of(chunks, areas), places, areas
