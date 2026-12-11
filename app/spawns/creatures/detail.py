#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""One NPC spawn's whole record for its panel (GET /api/creatures/<spawn id>), put together from the owners of
each table; read only. No queries of its own.

    creature_detail_document(spawn_id, services) -> dict | None   None: no such spawn
    new_creature_document(entry, map_id, temp_id, services) -> dict | None   a spawn not saved yet ("new":
        true): its NPC type's record and the spawn at the new spawn's defaults (owner.py new_row); None: no
        such NPC type

    {"id", "map", "entry" (the shown one: spawn_entry1, else the first non-zero), "position", "orientation",
     "fields":  {"spawn" | "addon" | "equipment" | "template": [field]}   app/spawns/creatures/types.py
     "values":  {"spawn": {column: value}, "addon": {…} | null, "equipment": {…} | null,
                 "template": {…} | null}
     "equipment_entry", "equipment_source" ("addon" | "template" | null): the set the NPC carries
     "labels":  {reference kind: {id: label}}   names for the ids shown (app/references/owner.py)
     "spawn_count": spawns of the template (what a template edit affects)
     "equipment_users": spawns carrying the equipment set (what an edit of the set affects)
     "addon_defaults": the values a spawn without a creature_addon row behaves as (its row starts from them)
     "quests":  {"starts": [{quest, title, ignored}], "ends": [...]}
     "movement": {"path": {source, points, waits_ms, first} | null,
                  "group": {leader, leader_name, leader_exists, members: [{spawn, distance, angle, flags,
                            name, exists}], flags, moving, self_row} | null}
     "pools":   [{kind, pool, chance, description, flags}]  (MyISAM: shown, not editable)
     "display": {"id", "model"}   the display it shows (the addon's, else the template's first)}
"""

from decimal import Decimal
from typing import TYPE_CHECKING, Any

from app.database.queries import Row
from app.spawns.creatures.emotes import emote_choices
from app.spawns.creatures.owner import QuestLink
from app.spawns.creatures.types import FIELDS, field_document

if TYPE_CHECKING:
    from app.spawns.services import SpawnServices


def _plain(value: object) -> object:
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, bytes):
        return value.decode("utf-8", "replace")
    return value


def _values(row: Row | None, table: str) -> dict[str, object] | None:
    if row is None:
        return None
    return {f.column: _plain(row.get(f.column)) for f in FIELDS[table]}


def creature_detail_document(spawn_id: int, services: SpawnServices) -> dict[str, Any] | None:
    found = services.creatures.detail(spawn_id)
    if found is None:
        return None
    return _document(spawn_id, found[0], found[1], services)


def new_creature_document(
    entry: int, map_id: int, temp_id: int, services: SpawnServices
) -> dict[str, Any] | None:
    if services.creature_templates.get(entry) is None:
        return None
    document = _document(temp_id, services.creatures.new_row(entry, map_id, temp_id), [], services)
    document["new"] = True
    return document


def _document(spawn_id: int, spawn_row: Row, pools: list[Row], services: SpawnServices) -> dict[str, Any]:
    entry = next(
        (int(spawn_row[f"spawn_entry{i}"]) for i in range(1, 5) if int(spawn_row[f"spawn_entry{i}"])), 0
    )
    template = services.creature_templates.get(entry) if entry else None
    addon = services.creature_addons.get(spawn_id) if spawn_id >= 0 else None
    equipment_entry, source = None, None
    if addon is not None and int(addon["equipment_id"]) > 0:
        equipment_entry, source = int(addon["equipment_id"]), "addon"
    elif template is not None and int(template["equipment_id"]) > 0:
        equipment_entry, source = int(template["equipment_id"]), "template"
    equipment = services.equipment.row(equipment_entry) if equipment_entry else None
    values = {
        "spawn": _values(spawn_row, "spawn"),
        "addon": _values(addon, "addon"),
        "equipment": _values(equipment, "equipment"),
        "template": _values(template, "template"),
    }
    starts, ends = services.creature_quests.quests(entry) if entry else ((), ())
    display_id = (
        int(addon["display_id"])
        if addon is not None and int(addon["display_id"])
        else (int(template["display_id1"]) if template is not None else 0)
    )
    display = services.lookups.creature_display(display_id) if display_id else None
    return {
        "id": spawn_id,
        "map": int(spawn_row["map"]),
        "entry": entry,
        "position": [float(spawn_row[f"position_{axis}"]) for axis in "xyz"],
        "orientation": float(spawn_row["orientation"]),
        "fields": _fields(services),
        "values": values,
        "equipment_entry": equipment_entry,
        "equipment_source": source,
        "labels": _labels(values, services),
        "spawn_count": services.creature_templates.spawn_count(entry) if template is not None else 0,
        "equipment_users": services.equipment.users(equipment_entry) if equipment_entry else 0,
        "addon_defaults": services.creature_addons.EDIT_DEFAULTS,
        "quests": {"starts": [_quest(q) for q in starts], "ends": [_quest(q) for q in ends]},
        "movement": services.movement.for_spawn(spawn_id, entry)
        if spawn_id >= 0
        else {"path": None, "group": None},
        "pools": [
            {
                "kind": p["kind"],
                "pool": int(p["pool_entry"]),
                "chance": float(p["chance"]),
                "description": str(p["description"] or ""),
                "flags": int(p["flags"]),
            }
            for p in pools
        ],
        "display": {"id": display_id, "model": None if display is None else display.model},
    }


def _quest(link: QuestLink) -> dict[str, Any]:
    return {"quest": link.quest, "title": link.title, "ignored": link.ignored}


def _fields(services: SpawnServices) -> dict[str, list[dict[str, Any]]]:
    """The field documents, with the emote state's options from Emotes.dbc (emotes.py)."""
    documents = {table: [field_document(f) for f in fields] for table, fields in FIELDS.items()}
    for document in documents["addon"]:
        if document["column"] == "emote_state":
            document["options"] = [*document["options"], *emote_choices(services.lookups, as_state=True)]
    return documents


def _labels(
    values: dict[str, dict[str, object] | None], services: SpawnServices
) -> dict[str, dict[str, str]]:
    wanted: dict[str, set[int]] = {}
    for table, fields in FIELDS.items():
        row = values[table]
        if row is None:
            continue
        for f in fields:
            value = row.get(f.column)
            if f.widget == "reference" and isinstance(value, int) and value > 0 and f.reference:
                wanted.setdefault(f.reference, set()).add(value)
            elif f.widget == "spells" and value:
                ids = {int(part) for part in str(value).split() if part.isdigit()}
                wanted.setdefault("spell", set()).update(ids)
    return {
        kind: {str(id): label for id, label in services.references.labels(kind, sorted(ids)).items()}
        for kind, ids in wanted.items()
    }
