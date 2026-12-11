#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The weapons NPCs carry, and where they hang (read only).

    owner = CreatureEquipment(pool, settings)
    slots = owner.slots([(template equipment id, addon equipment id), ...])
                                              -> {pair: (main hand, off hand, ranged) Item | None each}
    placed = place_weapons(slots[pair], weapon_mode(sheath_state)) -> [(slot, attachment id)]

As alpha-core (CreatureManager.get_virtual_equipment_entries,
VirtualItemUtils): the template's equipment_id, then the spawn's
creature_addon equipment_id, each creature_equip_template row replacing the
entries it sets (> 0); each entry is an item_template whose display_id,
inventory_type and sheath reach the client as the unit's virtual items.

Where they hang, as the 0.5.3 client (Unit_C.cpp: AttachVirtualMonsterWeapons,
AddObjectComponentBySlot, s_sheathePoints, s_savedSheathToAttachPoints;
StatConstants.cpp: g_geometryComponentLookups): in normal mode the main and
off hand weapons are in the hands (the off hand uses its type's alternate
link) and a ranged weapon is not shown; sheathed, the melee weapons hang at
their sheath points; in ranged mode the ranged weapon is in hand and the
melee weapons are sheathed. The weapon mode is alpha-core's: creature_addon
sheath_state with 0 and 1 swapped, normal without an addon row.
"""

from dataclasses import dataclass
from typing import Any

from app.database.pool import ConnectionPool
from app.database.queries import Row, fetch_all, fetch_one, quote_identifier
from app.edits.field_owner import FieldEditing
from app.settings.owner import SettingsOwner
from app.spawns.creatures.types import EQUIPMENT

WORLD_DATABASE_SETTING = "alpha_core.world_database"  # as app/spawns/creatures/owner.py
MAIN_HAND, OFF_HAND, RANGED = 0, 1, 2
NORMAL_MODE, SHEATHED_MODE, RANGED_MODE = 0, 1, 2
# g_geometryComponentLookups: inventory type -> (link, alternate link) of the first model
HAND_LINKS = {
    13: (1, 2),
    14: (0, 0),
    15: (2, 2),
    17: (1, 1),
    21: (1, 1),
    22: (2, 2),
    23: (2, 2),
    25: (1, 1),
    26: (1, 1),
}
# s_sheathePoints[hand][sheath type] -> saved point; s_savedSheathToAttachPoints[saved point] -> attachment id
SHEATHE_POINTS = ((0, 1, 4, 5, 7, 0, 0, 0, 0), (0, 2, 3, 6, 7, 0, 0, 0, 0))
SAVED_SHEATHE_ATTACHMENTS = (-1, 26, 27, 30, 31, 32, 33, 28)


@dataclass(frozen=True)
class Item:
    entry: int
    display_id: int
    inventory_type: int
    sheath: int


def weapon_mode(addon_sheath_state: int | None) -> int:
    """alpha-core: 0.5.3's sheathed and normal modes are swapped against creature_addon's values."""
    if addon_sheath_state is None:
        return NORMAL_MODE
    return addon_sheath_state ^ 1 if addon_sheath_state < 2 else addon_sheath_state


def place_weapons(slots: tuple[Item | None, Item | None, Item | None], mode: int) -> list[tuple[int, int]]:
    """(slot, attachment id) for each weapon the client shows in this weapon mode."""
    placed: list[tuple[int, int]] = []
    for slot, item in enumerate(slots):
        if item is None or item.inventory_type not in HAND_LINKS:
            continue
        links = HAND_LINKS[item.inventory_type]
        if slot == RANGED:
            if mode == RANGED_MODE:
                placed.append((slot, links[0]))
            continue
        if mode == NORMAL_MODE:
            placed.append((slot, links[1] if slot == OFF_HAND else links[0]))
            continue
        point = SHEATHE_POINTS[slot][item.sheath] if item.sheath < len(SHEATHE_POINTS[slot]) else 0
        if point:
            placed.append((slot, SAVED_SHEATHE_ATTACHMENTS[point]))
    return placed


class CreatureEquipment(FieldEditing):
    # Editing an equipment set (NPC step B, app/edits/field_owner.py): creature_equip_template by its entry,
    # shared by every template and addon naming it (a save of it asks first)
    EDIT_OWNER = "creature_equipment"
    EDIT_TABLE = "creature_equip_template"
    EDIT_KEY_COLUMN = "entry"
    EDIT_FIELDS = EQUIPMENT

    def affects(self, key: int, row: Row) -> dict[str, dict[str, list[Any]]]:
        del row
        return {"creature": {"equipment": [key]}}

    def users(self, entry: int) -> int:
        """How many spawns carry this set: by their template's equipment_id or their addon's."""
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        found = fetch_one(
            self._pool,
            f"SELECT COUNT(*) AS n FROM {database}.spawns_creatures AS s "
            f"LEFT JOIN {database}.creature_addon AS a ON a.guid = s.spawn_id "
            f"LEFT JOIN {database}.creature_template AS t ON t.entry = CASE WHEN s.spawn_entry1 <> 0 "
            "THEN s.spawn_entry1 WHEN s.spawn_entry2 <> 0 THEN s.spawn_entry2 WHEN s.spawn_entry3 <> 0 "
            "THEN s.spawn_entry3 ELSE s.spawn_entry4 END "
            "WHERE (a.equipment_id > 0 AND a.equipment_id = %s) "
            "OR ((a.equipment_id IS NULL OR a.equipment_id <= 0) AND t.equipment_id = %s)",
            (entry, entry),
        )
        return int(found["n"]) if found is not None else 0

    def __init__(self, pool: ConnectionPool, settings: SettingsOwner) -> None:
        self._pool = pool
        self._settings = settings

    def row(self, entry: int) -> Row | None:
        """An equipment set's row (creature_equip_template: equipentry1-3), for the NPC panel."""
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        return fetch_one(
            self._pool, f"SELECT * FROM {database}.creature_equip_template WHERE entry = %s", (entry,)
        )

    def slots(
        self, equipment: list[tuple[int, int]], overrides: dict[int, list[int]] | None = None
    ) -> dict[tuple[int, int], tuple[Item | None, Item | None, Item | None]]:
        """(template equipment id, addon equipment id) -> the three virtual item slots. overrides: a set's
        three entries as a draft has them (the NPC look preview), instead of the stored ones."""
        ids = sorted({value for pair in equipment for value in pair if value > 0})
        if not ids:
            return {}
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        marks = ", ".join(["%s"] * len(ids))
        rows = fetch_all(
            self._pool,
            f"SELECT entry, equipentry1, equipentry2, equipentry3 FROM {database}.creature_equip_template "
            f"WHERE entry IN ({marks})",
            ids,
        )
        templates = {int(row["entry"]): [int(row[f"equipentry{n}"]) for n in (1, 2, 3)] for row in rows}
        templates.update(overrides or {})
        entries_by_pair: dict[tuple[int, int], list[int]] = {}
        for pair in set(equipment):
            entries = [0, 0, 0]
            for equipment_id in pair:
                for index, entry in enumerate(templates.get(equipment_id, ())):
                    if entry > 0:
                        entries[index] = entry
            entries_by_pair[pair] = entries
        items = self._items({entry for entries in entries_by_pair.values() for entry in entries if entry > 0})
        return {
            pair: (items.get(entries[0]), items.get(entries[1]), items.get(entries[2]))
            for pair, entries in entries_by_pair.items()
        }

    def _items(self, entries: set[int]) -> dict[int, Item]:
        if not entries:
            return {}
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        ordered = sorted(entries)
        marks = ", ".join(["%s"] * len(ordered))
        rows = fetch_all(
            self._pool,
            f"SELECT entry, display_id, inventory_type, sheath FROM {database}.item_template "
            f"WHERE entry IN ({marks})",
            ordered,
        )
        return {
            int(row["entry"]): Item(
                entry=int(row["entry"]),
                display_id=int(row["display_id"]),
                inventory_type=int(row["inventory_type"]),
                sheath=int(row["sheath"]),
            )
            for row in rows
        }
