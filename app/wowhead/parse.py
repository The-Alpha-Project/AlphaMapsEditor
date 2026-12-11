#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Reading a Wowhead Classic NPC or object page's map data (the Wowhead reference, 2026-12-11): the text the
bookmarklet's payload makes (app/wowhead/bookmarklet.py: the user's own browser was on the page) or what the
user pastes. The editor fetches nothing: Wowhead's terms (ZAM's EULA) allow its pages only through ZAM's own
software or a generally available web browser.

Accepted, in this order:
  page source   the page's HTML (view-source, or "Save page"): its map data `g_mapperData = {...};` is JSON
                keyed by zone (AreaTable id), each zone {floor: {count, coords}} (older pages) or [{count,
                coords, uiMapId, uiMapName, level}] (newer ones); coords are [x %, y %] on the zone's map,
                sometimes with a third item (a dict of details). A patrol path, where a page has one, is a
                list of such points under a key named like a path ("paths", "path", "lines", "waypoints").
                The entry comes from the page's address (npc=448, object=1617), the name from its title.
  plain text    lines of two numbers 0-100 (x and y in % of the zone's map): "52.3, 61.2", "52.3 61.2" or
                "/way 52.3 61.2"; a line naming a zone starts that zone's points; a line with "path" or
                "patrol" starts a path (its points in order), one with "spawn" or "position" ends it.
The shape of Wowhead's path data could not be checked against a real page here (no fetching): the reader
takes any path-named list of points and says which format it read.

    parse(text, zone_names) -> Parsed     zone_names: {normalised name: zone id} for plain text
"""

import html
import json
import re
from dataclasses import dataclass, field

type Point = tuple[float, float]

_ENTRY = re.compile(r"\b(npc|object)=(\d+)")
_TITLE = re.compile(r"<title>\s*([^<]+?)\s*-\s*(?:NPC|Object)\b", re.IGNORECASE)
_MAPPER = re.compile(r"g_mapperData\s*=\s*")
_PAIR = re.compile(
    r"^\s*(?:/way\s+)?(?:#\d+\s+)?(\d{1,3}(?:\.\d+)?)\s*[,;\s]\s*(\d{1,3}(?:\.\d+)?)\s*$", re.IGNORECASE
)
_PATH_KEYS = {"paths", "path", "lines", "waypoints"}
_COORD_KEYS = {"coords"}


@dataclass
class Zone:
    zone: int | None
    points: list[Point] = field(default_factory=list)
    paths: list[list[Point]] = field(default_factory=list)


@dataclass
class Parsed:
    format: str
    kind: str | None = None  # "npc" or "object", from the page's address
    entry: int | None = None
    name: str | None = None
    zones: list[Zone] = field(default_factory=list)

    @property
    def empty(self) -> bool:
        return not any(zone.points or zone.paths for zone in self.zones)


def normalise(name: str) -> str:
    return re.sub(r"[^a-z]", "", name.lower())


def parse(text: str, zone_names: dict[str, int]) -> Parsed:
    found = _ENTRY.search(text)
    kind, entry = (found.group(1), int(found.group(2))) if found else (None, None)
    title = _TITLE.search(text)
    name = html.unescape(title.group(1)) if title else None
    mapper = _MAPPER.search(text)
    if mapper is not None:
        try:
            data, _ = json.JSONDecoder().raw_decode(text[mapper.end() :])
        except ValueError:
            data = None
        if isinstance(data, dict):
            return Parsed("page", kind, entry, name, _mapper_zones(data))
    return Parsed("text", kind, entry, name, _text_zones(text, zone_names))


def _point(item: object) -> Point | None:
    if not isinstance(item, list) or len(item) < 2:
        return None
    x, y = item[0], item[1]
    if (
        not isinstance(x, int | float)
        or not isinstance(y, int | float)
        or isinstance(x, bool)
        or isinstance(y, bool)
    ):
        return None
    if not (0 <= x <= 100 and 0 <= y <= 100):
        return None
    return (float(x), float(y))


def _points(items: object) -> list[Point]:
    if not isinstance(items, list):
        return []
    return [p for p in (_point(item) for item in items) if p is not None]


def _mapper_zones(data: dict[str, object]) -> list[Zone]:
    zones = []
    for key, value in data.items():
        zone = Zone(int(key) if str(key).isdigit() else None)
        _collect(value, zone)
        if zone.points or zone.paths:
            zones.append(zone)
    return zones


def _collect(value: object, zone: Zone) -> None:
    """Every coords list (positions) and every path-named list (paths) under a zone's value."""
    items = value if isinstance(value, list) else []
    if isinstance(value, dict):
        for key, item in value.items():
            lowered = str(key).lower()
            if lowered in _COORD_KEYS:
                zone.points.extend(_points(item))
            elif lowered in _PATH_KEYS:
                zone.paths.extend(_paths_of(item))
            else:
                items.append(item)
    for item in items:
        _collect(item, zone)


def _paths_of(item: object) -> list[list[Point]]:
    """One path (a list of points), or several (a list of lists of points, or of {coords})."""
    direct = _points(item)
    if len(direct) >= 2:
        return [direct]
    if not isinstance(item, list):
        return []
    paths = [_points(sub.get("coords") if isinstance(sub, dict) else sub) for sub in item]
    return [path for path in paths if len(path) >= 2]


class _TextReader:
    """Plain lines: zones, positions and paths in the order they come."""

    def __init__(self, zone_names: dict[str, int]) -> None:
        self.zone_names = zone_names
        self.zones: list[Zone] = []
        self.current = Zone(None)
        self.path: list[Point] | None = None

    def close_path(self) -> None:
        if self.path is not None and len(self.path) >= 2:
            self.current.paths.append(self.path)
        self.path = None

    def close_zone(self) -> None:
        self.close_path()
        if self.current.points or self.current.paths:
            self.zones.append(self.current)

    def line(self, line: str) -> None:
        pair = _PAIR.match(line)
        if pair is not None:
            point = (float(pair.group(1)), float(pair.group(2)))
            if 0 <= point[0] <= 100 and 0 <= point[1] <= 100:
                (self.path if self.path is not None else self.current.points).append(point)
            return
        named = _zone_in(line, self.zone_names)
        if named is not None:
            self.close_zone()
            self.current = Zone(named)
        lowered = line.lower()
        if "path" in lowered or "patrol" in lowered:
            self.close_path()
            self.path = []
        elif "spawn" in lowered or "position" in lowered:
            self.close_path()


def _text_zones(text: str, zone_names: dict[str, int]) -> list[Zone]:
    reader = _TextReader(zone_names)
    for raw in text.splitlines():
        if raw.strip():
            reader.line(raw.strip())
    reader.close_zone()
    return reader.zones


def _zone_in(line: str, zone_names: dict[str, int]) -> int | None:
    flat = normalise(line)
    best: tuple[int, int] | None = None  # (length of the name matched, zone)
    for name, zone in zone_names.items():
        if len(name) >= 4 and name in flat and (best is None or len(name) > best[0]):
            best = (len(name), zone)
    return None if best is None else best[1]
