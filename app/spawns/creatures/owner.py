#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of NPC spawns (alpha_world.spawns_creatures), read only.

    owner = CreatureSpawns(server_pool, settings)
    owner.in_tile(map_id, row, col) -> list[CreatureSpawn]
    owner.overview(map_id) -> list[MapPoint]   every spawn of the map (None: of every map) as a point
    owner.detail(spawn_id) -> (row, pools) | None   every spawn column and its pools (the NPC inspector)
    owner.new_row(entry, map_id, temp_id) -> Row     a spawn not saved yet as its row would be:
                                                    NEW_SPAWN_DEFAULTS, mana 100 % when its NPC type has
                                                    mana, else 0 (the page's draft holds its place)
    owner.references(spawn_id) -> [Reference]       what names the spawn by its id (rows.py), for the delete
                                                    dialog

Editing (NPC step B, edit UI step 3): every column by its field (app/edits/field_owner.py), and whole rows:
a new spawn (ROW_FIELD with its columns, under a temporary negative key) and a delete, refused while a pool
(MyISAM) or a formation names the spawn (rows.py).

Queried per map (the table's only index) and filtered on x/y without an
index (decided in step 2, measured at about 24 ms per tile over the network).
alpha-core's schema is never changed.

Which creature a spawn shows: alpha-core picks one of spawn_entry1-4 and one
of the template's display_id1-4 at random each time it spawns
(CreatureSpawn.py, CreatureUtils.generate_creature_display_id). The editor
picks the first non-zero of each, so the view is stable, and lists them all.
A creature_addon row for the spawn (guid = spawn_id) overrides the display
when it sets one, and adds equipment and the sheath state
(app/spawns/creatures/equipment.py), the stand state and the emote state:
alpha-core keeps those only per spawn in creature_addon (no template field)
and sends them when the creature is created (CreatureManager.py:
UNIT_FIELD_BYTES_1's stand state byte, UNIT_EMOTE_STATE). The mount: the
template's mount_display_id, replaced by the addon's when that is above 0
(CreatureManager.py; UnitManager.mount, which mounts only on a display the
0.5.3 CreatureDisplayInfo has: checked by the routes against the lookups).
Scale as alpha-core sets OBJECT_FIELD_SCALE_X (CreatureManager.py): the
template's scale, or the display's when the template says 0; the 0.5.3
client draws that scale as it is (Unit_C.cpp: GetScale()).
"""

from dataclasses import dataclass
from typing import Any

from app.database.pool import ConnectionPool
from app.database.queries import Row, Transaction, fetch_all, fetch_one, quote_identifier
from app.edits.field_owner import ROW_FIELD, FieldEditing
from app.settings.owner import SettingsOwner
from app.spawns.creatures.rows import REQUIRED_COLUMNS, blocking, references_to
from app.spawns.creatures.types import SPAWN as SPAWN_FIELDS
from app.spawns.gameobjects.rows import Reference
from app.spawns.overview import MapPoint, quest_bits, quest_entries
from app.spawns.tiles import tile_bounds
from libs.wdt.geometry import tile_of

WORLD_DATABASE_SETTING = "alpha_core.world_database"

# A new spawn's columns before it is placed (edit UI step 3): the most common values of alpha-core's spawns
# (2026-12-10: respawn 300 s for 21 855 of 38 542 spawns not ignored, health 100 %, flags 0, visibility 0),
# but standing still where it is put (the most common is wandering 5 yards: a placed NPC is placed to stand
# there). Mana is not a default: 100 % when the NPC type has mana, else 0 (new_row, _MANA_SQL).
NEW_SPAWN_DEFAULTS: dict[str, Any] = {
    "spawn_entry2": 0,
    "spawn_entry3": 0,
    "spawn_entry4": 0,
    "spawntimesecsmin": 300,
    "spawntimesecsmax": 300,
    "wander_distance": 0.0,
    "health_percent": 100.0,
    "movement_type": 0,
    "spawn_flags": 0,
    "visibility_mod": 0.0,
    "ignored": 0,
}

_SQL = """
SELECT s.spawn_id, s.spawn_entry1, s.spawn_entry2, s.spawn_entry3, s.spawn_entry4,
       s.position_x, s.position_y, s.position_z, s.orientation, s.ignored,
       s.movement_type, s.wander_distance,
       t.entry, t.name, t.subname, t.scale,
       t.display_id1, t.display_id2, t.display_id3, t.display_id4, t.equipment_id,
       t.mount_display_id AS template_mount,
       a.guid AS addon, a.display_id AS addon_display, a.equipment_id AS addon_equipment, a.sheath_state,
       a.stand_state, a.emote_state, a.mount_display_id AS addon_mount
FROM {db}.spawns_creatures AS s
LEFT JOIN {db}.creature_template AS t ON t.entry = CASE
    WHEN s.spawn_entry1 <> 0 THEN s.spawn_entry1
    WHEN s.spawn_entry2 <> 0 THEN s.spawn_entry2
    WHEN s.spawn_entry3 <> 0 THEN s.spawn_entry3
    ELSE s.spawn_entry4 END
LEFT JOIN {db}.creature_addon AS a ON a.guid = s.spawn_id
WHERE s.map = %s
  AND s.position_x > %s AND s.position_x <= %s
  AND s.position_y > %s AND s.position_y <= %s
ORDER BY s.spawn_id
"""

_OVERVIEW_SQL = """
SELECT s.spawn_id, s.map, s.position_x, s.position_y, s.position_z, s.ignored, t.entry, t.name, t.subname,
       t.faction
FROM {db}.spawns_creatures AS s
LEFT JOIN {db}.creature_template AS t ON t.entry = CASE
    WHEN s.spawn_entry1 <> 0 THEN s.spawn_entry1
    WHEN s.spawn_entry2 <> 0 THEN s.spawn_entry2
    WHEN s.spawn_entry3 <> 0 THEN s.spawn_entry3
    ELSE s.spawn_entry4 END
{where}
ORDER BY s.spawn_id
"""

_POOLS_SQL = """
SELECT 'spawn' AS kind, pool_entry, chance, description, flags FROM {db}.pool_creature WHERE guid = %s
UNION ALL
SELECT 'entry' AS kind, pool_entry, chance, description, flags FROM {db}.pool_creature_template WHERE id = %s
"""

_QUESTS_SQL = """
SELECT r.quest, q.Title AS title, q.ignored AS quest_ignored
FROM {db}.{table} AS r
LEFT JOIN {db}.quest_template AS q ON q.entry = r.quest
WHERE r.entry = %s
ORDER BY r.quest
"""


# Whether an NPC type has mana as alpha-core gives it (StatManager._get_creature_base_stats: the class's mana
# at its level from creature_classlevelstats, times the type's mana_multiplier), at its lowest level.
_MANA_SQL = """
SELECT t.mana_multiplier,
       (SELECT c.mana FROM {db}.creature_classlevelstats AS c
        WHERE c.class = t.unit_class AND c.level = LEAST(t.level_min, 255) LIMIT 1) AS mana
FROM {db}.creature_template AS t WHERE t.entry = %s
"""


@dataclass(frozen=True)
class QuestLink:
    quest: int
    title: str | None  # None when quest_template has no such quest
    ignored: bool


@dataclass(frozen=True)
class CreatureSpawn:
    spawn_id: int
    entries: tuple[int, ...]  # the non-zero spawn_entry1-4
    entry: int | None  # the shown template, None when it does not exist
    name: str
    subname: str
    position: tuple[float, float, float]  # world axes
    orientation: float  # radians around z, 0 = north (+x)
    displays: tuple[int, ...]  # the template's non-zero display_id1-4
    display_id: int | None  # the shown display (creature_addon's, else the template's first)
    template_scale: float  # 0 = use the display's scale
    ignored: bool
    movement_type: int
    wander_distance: float
    equipment: tuple[int, int]  # the template's and the addon's equipment_id (0 = none)
    sheath_state: int | None  # creature_addon's, None without an addon row
    stand_state: int = 0  # creature_addon's (0 standing, 1 sitting, 3 sleeping, 7 dead, 8 kneeling ...)
    emote_state: int = 0  # creature_addon's Emotes id, 0: none
    mount_display_id: int | None = None  # the mount's creature display, None: not mounted


class CreatureSpawns(FieldEditing):
    # Editing (NPC step B, app/edits/field_owner.py): every spawns_creatures column but the key and the map
    EDIT_OWNER = "creature"
    EDIT_TABLE = "spawns_creatures"
    EDIT_KEY_COLUMN = "spawn_id"
    EDIT_FIELDS = SPAWN_FIELDS
    EDIT_PAIRS = (("spawntimesecsmin", "spawntimesecsmax"),)
    EDIT_ROWS = True
    EDIT_ROW_REQUIRED = REQUIRED_COLUMNS
    EDIT_ROW_FIXED = ("map",)

    def affects(self, key: int, row: Row) -> dict[str, dict[str, list[Any]]]:
        """The spawn; for a row added or deleted also its tile, and a deleted one as gone (pages drop it)."""
        if row.get(ROW_FIELD) is False:  # not there: a new row's temporary key (nothing), or one deleted
            return {} if key < 0 else {"creature": {"keys": [key], "gone": [key]}}
        if isinstance(row.get(ROW_FIELD), dict):
            tile_row, tile_col = tile_of(float(row["position_x"]), float(row["position_y"]))
            return {"creature": {"keys": [key], "tiles": [[int(row["map"]), tile_row, tile_col]]}}
        return {"creature": {"keys": [key]}}

    def delete_refused(self, tx: Transaction, key: int) -> str | None:
        refused = blocking(references_to(tx, str(self._settings.get_value(WORLD_DATABASE_SETTING)), key))
        if not refused:
            return None
        listed = "; ".join(f"{r.table} ({r.engine}) {r.row}: {r.why}" for r in refused)
        return f"spawn {key} cannot be deleted: {listed}. Ignore the spawn instead"

    def __init__(self, pool: ConnectionPool, settings: SettingsOwner) -> None:
        self._pool = pool
        self._settings = settings

    def in_tile(self, map_id: int, row: int, col: int) -> list[CreatureSpawn]:
        bounds = tile_bounds(row, col)
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        rows = fetch_all(
            self._pool,
            _SQL.format(db=database),
            (map_id, bounds.x_min, bounds.x_max, bounds.y_min, bounds.y_max),
        )
        return [_spawn(row) for row in rows]

    def detail(self, spawn_id: int) -> tuple[Row, list[Row]] | None:
        """Every column of the spawn and its pools (pool_creature by guid, pool_creature_template by the
        entry;
        both MyISAM), or None when there is no such spawn."""
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        row = fetch_one(
            self._pool, f"SELECT * FROM {database}.spawns_creatures WHERE spawn_id = %s", (spawn_id,)
        )
        if row is None:
            return None
        entry = next((int(row[f"spawn_entry{i}"]) for i in range(1, 5) if int(row[f"spawn_entry{i}"])), 0)
        pools = fetch_all(self._pool, _POOLS_SQL.format(db=database), (spawn_id, entry))
        return row, pools

    def new_row(self, entry: int, map_id: int, temp_id: int) -> Row:
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        found = fetch_one(self._pool, _MANA_SQL.format(db=database), (entry,)) if entry else None
        has_mana = (
            found is not None and float(found["mana_multiplier"] or 0) > 0 and int(found["mana"] or 0) > 0
        )
        return {
            "spawn_id": temp_id,
            "spawn_entry1": entry,
            **NEW_SPAWN_DEFAULTS,
            "mana_percent": 100.0 if has_mana else 0.0,
            "map": map_id,
            "position_x": 0.0,
            "position_y": 0.0,
            "position_z": 0.0,
            "orientation": 0.0,
        }

    def references(self, spawn_id: int) -> list[Reference]:
        pool = self._pool

        class _PoolReader:
            def fetch_all(self, sql: str, params: tuple[Any, ...] = ()) -> list[Row]:
                return fetch_all(pool, sql, params)

        return references_to(_PoolReader(), str(self._settings.get_value(WORLD_DATABASE_SETTING)), spawn_id)

    def overview(self, map_id: int | None) -> list[MapPoint]:
        """Every spawn of a map as a point (the minimap), or of every map with None (the search)."""
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        where, params = ("WHERE s.map = %s", (map_id,)) if map_id is not None else ("", ())
        rows = fetch_all(self._pool, _OVERVIEW_SQL.format(db=database, where=where), params)
        starts, ends = quest_entries(
            self._pool, database, "creature_quest_starter", "creature_quest_finisher"
        )
        points = []
        for row in rows:
            entry = None if row["entry"] is None else int(row["entry"])
            points.append(
                MapPoint(
                    spawn_id=int(row["spawn_id"]),
                    entry=entry,
                    name=str(row["name"] or ""),
                    subname=str(row["subname"] or ""),
                    x=float(row["position_x"]),
                    y=float(row["position_y"]),
                    z=float(row["position_z"]),
                    ignored=bool(row["ignored"]),
                    quests=quest_bits(entry, starts, ends),
                    faction=None if row["faction"] is None else int(row["faction"]),
                    map_id=int(row["map"]),
                )
            )
        return points


def _spawn(row: Row) -> CreatureSpawn:
    entries = _non_zero(row, "spawn_entry", 4)
    displays = _non_zero(row, "display_id", 4) if row["entry"] is not None else ()
    has_addon = row["addon"] is not None
    addon_display = int(row["addon_display"] or 0) if has_addon else 0
    return CreatureSpawn(
        spawn_id=int(row["spawn_id"]),
        entries=entries,
        entry=int(row["entry"]) if row["entry"] is not None else None,
        name=str(row["name"] or ""),
        subname=str(row["subname"] or ""),
        position=(float(row["position_x"]), float(row["position_y"]), float(row["position_z"])),
        orientation=float(row["orientation"]),
        displays=displays,
        display_id=addon_display or (displays[0] if displays else None),
        template_scale=float(row["scale"] or 0.0),
        ignored=bool(row["ignored"]),
        movement_type=int(row["movement_type"]),
        wander_distance=float(row["wander_distance"]),
        equipment=(
            int(row["equipment_id"] or 0),
            max(int(row["addon_equipment"] or 0), 0) if has_addon else 0,
        ),
        sheath_state=int(row["sheath_state"]) if has_addon else None,
        stand_state=int(row.get("stand_state") or 0) if has_addon else 0,
        emote_state=int(row.get("emote_state") or 0) if has_addon else 0,
        mount_display_id=_mount(row, has_addon),
    )


def _mount(row: Row, has_addon: bool) -> int | None:
    addon_mount = int(row.get("addon_mount") or 0) if has_addon else 0
    if addon_mount > 0:
        return addon_mount
    template_mount = int(row.get("template_mount") or 0)
    return template_mount if template_mount > 0 else None


def _non_zero(row: Row, prefix: str, count: int) -> tuple[int, ...]:
    values = (int(row[f"{prefix}{number}"] or 0) for number in range(1, count + 1))
    return tuple(value for value in values if value != 0)
