#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of the Wowhead Classic reference (2026-12-11): where Wowhead says an NPC or object stands
and walks, handed over by the Wowhead bookmarklet from the user's own browser (app/wowhead/bookmarklet.py) or
pasted by the user from its page (app/wowhead/parse.py); the editor fetches nothing. Kept in our database
(wowhead_reference, wowhead_calibration: works offline; pasting again refreshes one), given in world yards.

Coordinates: Wowhead's are % of a zone's map in the 1.12 client (Classic Era keeps them). A point's place:
    x = top - y% / 100 * (top - bottom)        y = left - x% / 100 * (left - right)
with the zone's WorldMapArea bounds in yards (zone_bounds.json, from the 5.4.8 client: for the zones
Cataclysm did not redraw the same as 1.12's; the 0.5.3 client's own are whole ADT tiles and differ). A zone
Cataclysm redrew (REDRAWN), or any zone once enough references match our spawns, is calibrated: a
least-squares fit x = a + b * y%, y = c + d * x% over pairs of a Wowhead point and our nearest spawn of the
same entry (within PAIR_YARDS); the fit replaces the bounds when it is better. Heights are not Wowhead's: the
page puts each point on our floor (renderer/floor_near.js).

    wowhead = WowheadReferences(settings_pool, alpha_pool, settings)
    wowhead.import_text(text, kind, entry, map_id, source=None) -> dict   the paste (or the bookmarklet's page
                                                             text) read, stored, converted; ValueError with a
                                                             reason when nothing could be read
    wowhead.reference(kind, entry, map_id) -> dict | None    by entry, else by name (match "entry" or "name")
    wowhead.references(map_id) -> list[dict]                 every stored reference on a map (the overlay)
    wowhead.gaps(map_id) -> list[dict]                       NPCs with a Wowhead path that walk no path here
    wowhead.calibration() -> list[dict]                      per zone: pairs, the error before and after
"""

import hashlib
import json
import statistics
from pathlib import Path
from typing import Any

from app.database.pool import ConnectionPool
from app.database.queries import execute, fetch_all, fetch_one, quote_identifier, transaction
from app.settings.owner import SettingsOwner
from app.spawns.creatures.owner import WORLD_DATABASE_SETTING
from app.wowhead.parse import Point, normalise, parse

BOUNDS_FILE = Path(__file__).with_name("zone_bounds.json")
# Zones whose map Cataclysm redrew (split, merged or flooded): their 5.4.8 bounds are not 1.12's.
REDRAWN = {
    16: "Azshara",
    17: "The Barrens",
    33: "Stranglethorn Vale",
    267: "Hillsbrad Foothills",
    400: "Thousand Needles",
}
PAIR_YARDS = 60.0  # a Wowhead point and our spawn of the same entry nearer than this are a calibration pair
MIN_PAIRS = 3
KINDS = {"npc", "object"}

_SPAWNS = {
    "npc": """SELECT s.spawn_id AS id, s.position_x AS x, s.position_y AS y FROM {db}.spawns_creatures AS s
              WHERE s.map = %s AND %s IN (s.spawn_entry1, s.spawn_entry2, s.spawn_entry3, s.spawn_entry4)""",
    "object": """SELECT s.spawn_id AS id, s.spawn_positionX AS x, s.spawn_positionY AS y
                 FROM {db}.spawns_gameobjects AS s
                 WHERE s.spawn_map = %s AND s.spawn_entry = %s""",
}
_NAMES = {
    "npc": "SELECT entry, name FROM {db}.creature_template WHERE entry = %s",
    "object": "SELECT entry, name FROM {db}.gameobject_template WHERE entry = %s",
}
_WALKS = """
SELECT s.spawn_id AS id, s.position_x AS x, s.position_y AS y, s.position_z AS z,
       s.movement_type AS movement_type,
       (SELECT COUNT(*) FROM {db}.creature_movement AS m WHERE m.id = s.spawn_id) AS own,
       (SELECT COUNT(*) FROM {db}.creature_movement_template AS t WHERE t.entry = %s) AS shared
FROM {db}.spawns_creatures AS s
WHERE s.map = %s AND s.ignored = 0 AND %s IN (s.spawn_entry1, s.spawn_entry2, s.spawn_entry3, s.spawn_entry4)
"""


class WowheadReferences:
    def __init__(
        self, settings_pool: ConnectionPool, alpha_pool: ConnectionPool, settings: SettingsOwner
    ) -> None:
        self._settings_pool = settings_pool
        self._alpha_pool = alpha_pool
        self._settings = settings
        data = json.loads(BOUNDS_FILE.read_text())
        self._bounds: dict[int, dict[str, Any]] = {int(k): v for k, v in data["zones"].items()}
        self._names = {normalise(v["name"]): k for k, v in self._bounds.items()}
        for zone, name in REDRAWN.items():
            self._names.setdefault(normalise(name), zone)

    def _db(self) -> str:
        return quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))

    # --- reading a paste
    # -------------------------------------------------------------------------------------

    def import_text(
        self, text: str, kind: str | None, entry: int | None, map_id: int | None, source: str | None = None
    ) -> dict[str, Any]:
        """source names where the text came from when not a paste ("bookmarklet"); stored as the format."""
        parsed = parse(text, self._names)
        kind = parsed.kind or kind
        entry = parsed.entry or entry
        if kind not in KINDS or entry is None:
            raise ValueError(
                "Which NPC or object is this? Paste the whole page (its address names it), or paste "
                "from the NPC's own panel."
            )
        if parsed.empty:
            raise ValueError(
                "No coordinates found. Paste the page's source (Ctrl+U, Ctrl+A, Ctrl+C), or lines of "
                "x, y in % of the zone's map."
            )
        if any(zone.zone is None for zone in parsed.zones):
            guessed = self._zone_of(kind, entry, map_id)
            if guessed is None:
                raise ValueError(
                    'Which zone are these coordinates in? Add a line naming it ("Elwynn Forest").'
                )
            for zone in parsed.zones:
                if zone.zone is None:
                    zone.zone = guessed
        unknown = [zone.zone for zone in parsed.zones if zone.zone not in self._bounds]
        if unknown:
            raise ValueError(
                f"Zone {unknown[0]} has no map bounds here (instances and new zones are not known)."
            )
        name = parsed.name or self._name(kind, entry)
        stored = {"zones": [{"zone": z.zone, "points": z.points, "paths": z.paths} for z in parsed.zones]}
        digest = hashlib.sha1(text.encode()).hexdigest()
        execute(
            self._settings_pool,
            """INSERT INTO wowhead_reference (kind, entry, name, format, data, source_sha1)
               VALUES (%s, %s, %s, %s, %s, %s)
               ON DUPLICATE KEY UPDATE name = VALUES(name), format = VALUES(format), data = VALUES(data),
                   source_sha1 = VALUES(source_sha1), pasted_at = CURRENT_TIMESTAMP""",
            (kind, entry, name, source or parsed.format, json.dumps(stored), digest),
        )
        self.calibrate({zone.zone for zone in parsed.zones if zone.zone is not None})
        found = self.reference(kind, entry, None)
        assert found is not None
        return found

    def _zone_of(self, kind: str, entry: int, map_id: int | None) -> int | None:
        """The zone our first spawn of the entry stands in, by the zones' bounds (text without a zone)."""
        if map_id is None:
            return None
        spawns = fetch_all(self._alpha_pool, _SPAWNS[kind].format(db=self._db()), (map_id, entry))
        for spawn in spawns:
            for zone, b in self._bounds.items():
                if (
                    b["map"] == map_id
                    and b["bottom"] <= spawn["x"] <= b["top"]
                    and b["right"] <= spawn["y"] <= b["left"]
                ):
                    if zone not in REDRAWN:
                        return zone
        return None

    def _name(self, kind: str, entry: int) -> str | None:
        row = fetch_one(self._alpha_pool, _NAMES[kind].format(db=self._db()), (entry,))
        return None if row is None else str(row["name"])

    # --- reading the stored references ---------------------------------------------------------------------

    def _rows(self, where: str = "", params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
        return fetch_all(
            self._settings_pool,
            "SELECT kind, entry, name, format, data, pasted_at FROM wowhead_reference "
            f"{where} ORDER BY kind, entry",
            params,
        )

    def _fits(self) -> dict[int, dict[str, Any]]:
        return {
            int(r["zone"]): r for r in fetch_all(self._settings_pool, "SELECT * FROM wowhead_calibration")
        }

    def to_world(self, zone: int, point: Point, fits: dict[int, dict[str, Any]]) -> tuple[float, float]:
        fit = fits.get(zone)
        if fit is not None and fit["use_fit"]:
            return (fit["a"] + fit["b"] * point[1], fit["c"] + fit["d"] * point[0])
        b = self._bounds[zone]
        return (
            b["top"] - point[1] / 100 * (b["top"] - b["bottom"]),
            b["left"] - point[0] / 100 * (b["left"] - b["right"]),
        )

    def _document(
        self, row: dict[str, Any], fits: dict[int, dict[str, Any]], map_id: int | None
    ) -> dict[str, Any]:
        data = json.loads(row["data"])
        points: list[list[float]] = []
        paths: list[list[list[float]]] = []
        zones = []
        maps = set()
        for zone in data["zones"]:
            number = int(zone["zone"])
            bounds = self._bounds.get(number)
            if bounds is None:
                continue
            maps.add(bounds["map"])
            if map_id is not None and bounds["map"] != map_id:
                continue

            def convert(p: list[float], z: int = number) -> list[float]:
                return [round(v, 2) for v in self.to_world(z, (p[0], p[1]), fits)]

            points.extend(convert(p) for p in zone["points"])
            paths.extend([convert(p) for p in path] for path in zone["paths"])
            fit = fits.get(number)
            zones.append(
                {
                    "zone": number,
                    "name": bounds["name"],
                    "map": bounds["map"],
                    "redrawn": number in REDRAWN,
                    "calibrated": bool(fit and fit["use_fit"]),
                    "error": None
                    if fit is None
                    else fit["median_after" if fit["use_fit"] else "median_before"],
                }
            )
        return {
            "kind": row["kind"],
            "entry": int(row["entry"]),
            "name": row["name"],
            "format": row["format"],
            "pasted_at": str(row["pasted_at"]),
            "maps": sorted(maps),
            "points": points,
            "paths": paths,
            "zones": zones,
        }

    def reference(self, kind: str, entry: int, map_id: int | None) -> dict[str, Any] | None:
        fits = self._fits()
        rows = self._rows("WHERE kind = %s AND entry = %s", (kind, entry))
        match = "entry"
        if not rows:
            name = self._name(kind, entry)
            rows = [] if name is None else self._rows("WHERE kind = %s AND name = %s", (kind, name))
            match = "name"
        if not rows:
            return None
        return {**self._document(rows[0], fits, map_id), "match": match}

    def references(self, map_id: int) -> list[dict[str, Any]]:
        fits = self._fits()
        found = [self._document(row, fits, map_id) for row in self._rows()]
        return [doc for doc in found if map_id in doc["maps"] and (doc["points"] or doc["paths"])]

    def gaps(self, map_id: int) -> list[dict[str, Any]]:
        """NPCs with a Wowhead path on this map whose spawns here walk none (movement type not 2; a path
        they have but do not walk is named: unused_path "own" or "shared")."""
        out = []
        for doc in self.references(map_id):
            if doc["kind"] != "npc" or not doc["paths"]:
                continue
            spawns = fetch_all(
                self._alpha_pool, _WALKS.format(db=self._db()), (doc["entry"], map_id, doc["entry"])
            )
            for spawn in spawns:
                if spawn["movement_type"] == 2:  # it walks a path (its own, else its type's)
                    continue
                first = doc["paths"][0][0]
                out.append(
                    {
                        "spawn": int(spawn["id"]),
                        "entry": doc["entry"],
                        "name": doc["name"],
                        "position": [spawn["x"], spawn["y"], spawn["z"]],
                        "points": len(doc["paths"][0]),
                        "movement_type": int(spawn["movement_type"]),
                        "unused_path": "own" if spawn["own"] else "shared" if spawn["shared"] else None,
                        "from_path": round(
                            ((spawn["x"] - first[0]) ** 2 + (spawn["y"] - first[1]) ** 2) ** 0.5, 1
                        ),
                    }
                )
        return out

    # --- calibration ---------------------------------------------------------------------------------------

    def calibrate(self, zones: set[int]) -> None:
        """Pairs of a Wowhead point and our nearest spawn of the same entry, per zone; a fit when enough."""
        rows = self._rows()
        no_fit: dict[int, dict[str, Any]] = {}
        for zone in zones:
            bounds = self._bounds[zone]
            pairs: list[tuple[Point, float, float]] = []  # (% point, our x, our y)
            for row in rows:
                for item in json.loads(row["data"])["zones"]:
                    if int(item["zone"]) != zone:
                        continue
                    spawns = fetch_all(
                        self._alpha_pool,
                        _SPAWNS[row["kind"]].format(db=self._db()),
                        (bounds["map"], row["entry"]),
                    )
                    for p in item["points"]:
                        wx, wy = self.to_world(zone, (p[0], p[1]), no_fit)
                        near = min(
                            spawns, key=lambda s: (s["x"] - wx) ** 2 + (s["y"] - wy) ** 2, default=None
                        )
                        if (
                            near is not None
                            and ((near["x"] - wx) ** 2 + (near["y"] - wy) ** 2) ** 0.5 <= PAIR_YARDS
                        ):
                            pairs.append(((p[0], p[1]), float(near["x"]), float(near["y"])))
            if not pairs:
                continue
            before = [
                (
                    (sx - self.to_world(zone, p, no_fit)[0]) ** 2
                    + (sy - self.to_world(zone, p, no_fit)[1]) ** 2
                )
                ** 0.5
                for p, sx, sy in pairs
            ]
            fit = _fit(pairs) if len(pairs) >= MIN_PAIRS else None
            after = before
            if fit is not None:
                a, b, c, d = fit
                after = [
                    ((sx - (a + b * p[1])) ** 2 + (sy - (c + d * p[0])) ** 2) ** 0.5 for p, sx, sy in pairs
                ]
            use = fit is not None and (
                zone in REDRAWN or statistics.median(after) < statistics.median(before) * 0.8
            )
            a, b, c, d = fit if fit is not None else (0.0, 0.0, 0.0, 0.0)
            with transaction(self._settings_pool) as tx:
                tx.execute(
                    """REPLACE INTO wowhead_calibration (zone, a, b, c, d, pairs, median_before, median_after,
                           max_after, use_fit) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                    (
                        zone,
                        a,
                        b,
                        c,
                        d,
                        len(pairs),
                        round(statistics.median(before), 2),
                        round(statistics.median(after), 2),
                        round(max(after), 2),
                        1 if use else 0,
                    ),
                )

    def calibration(self) -> list[dict[str, Any]]:
        out = []
        for zone, fit in sorted(self._fits().items()):
            out.append(
                {
                    "zone": zone,
                    "name": self._bounds.get(zone, {}).get("name"),
                    "pairs": fit["pairs"],
                    "median_before": fit["median_before"],
                    "median_after": fit["median_after"],
                    "max_after": fit["max_after"],
                    "calibrated": bool(fit["use_fit"]),
                    "redrawn": zone in REDRAWN,
                }
            )
        return out


def _fit(pairs: list[tuple[Point, float, float]]) -> tuple[float, float, float, float] | None:
    """Least squares x = a + b * y%, y = c + d * x% (each axis on its own); None when the points bunch up."""

    def line(xs: list[float], ys: list[float]) -> tuple[float, float] | None:
        mean_x, mean_y = statistics.fmean(xs), statistics.fmean(ys)
        spread = sum((x - mean_x) ** 2 for x in xs)
        if spread < 1.0:  # % squared: the points lie within about a percent of each other on this axis
            return None
        slope = sum((x - mean_x) * (y - mean_y) for x, y in zip(xs, ys, strict=True)) / spread
        return mean_y - slope * mean_x, slope

    across = line([p[1] for p, _, _ in pairs], [sx for _, sx, _ in pairs])
    down = line([p[0] for p, _, _ in pairs], [sy for _, _, sy in pairs])
    if across is None or down is None:
        return None
    return (across[0], across[1], down[0], down[1])
