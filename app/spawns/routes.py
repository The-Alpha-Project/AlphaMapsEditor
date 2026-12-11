#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""HTTP routes for spawns. The spawn owners say what stands where; the lookup
owner says what each display looks like.

GET /api/spawns/<map>/<row>_<col>
    {"map", "row", "col",
     "creatures":   [{id, entry, entries, name, subname, position, orientation,
                      display, displays, scale, ignored, movement_type, wander_distance,
                      weapons: [{attachment, model, texture}], stand_state,
                      emote: null | {state, animation, problem}, mount: null | {display, exists}}],
     "gameobjects": [{id, entry, exists, name, type, position, rotation, orientation, display, scale,
                      state, ignored, rotation_stored}],
     "creature_displays":   {id: {model, textures: {slot: path}, geosets, humanoid,
                                  equipment: [{attachment, model, texture}],
                                  attachments: {id: [x, y, z]}, alpha,
                                  collision_height}},
     "gameobject_displays": {id: {model, wmo, effect_only, invisible}}}

stand_state and emote come from creature_addon (app/spawns/creatures/owner.py). emote is null without an
emote state; otherwise animation is what the 0.5.3 client plays for it (Unit_C.cpp PlayEmoteAnimation,
GetEmoteAnimation) and problem says why it plays nothing: "not_in_emotes" (no Emotes.dbc row: the client
ignores it), "never_as_state" (EmoteFlags 0x2) or "no_animation" (no EmoteAnims row: the client stands).
The page applies the client's last rule itself: a sleeping unit plays no emote. mount is the
template's or the addon's mount display (app/spawns/creatures/owner.py); its display is in creature_displays,
and exists is false when 0.5.3 lacks it (alpha-core then does not mount the creature).

Positions and rotations are in world axes (x north, y west, z up); paths are
relative to /cache/. Ignored spawns are included with ignored = true: the page
decides whether to show them (spawns.show_ignored). A display the lookups do not
know comes back with model null, so the page shows a marker. Two kinds the
client draws nothing for: effect_only, a model of particle emitters and ribbons
only (marked when render.show_effect_markers is on), and invisible, display 0:
a real object with no model at all, such as a trap or trigger (marked, faint,
when render.show_invisible_objects is on).

GET /api/spawns/<map>/overview     (the full-screen minimap's overlay, read only; app/spawns/overview.py)
    {"map", "creatures":   [[id, entry, x, y, z, ignored, quests, reaction]],
            "gameobjects": [[id, entry, x, y, z, ignored, quests, group]],
     "creature_names": {entry: [name, subname]}, "gameobject_names": {entry: [name, ""]}}
    every spawn of the map; entry 0 when the template is missing; ignored 0 or 1; quests: 1 starts, 2 ends a
    quest not ignored (the *_quest_starter / *_quest_finisher tables); reaction 0 hostile, 1 neutral,
    2 friendly, -1 unknown (app/factions/owner.py); group 0 chest, 1 door, 2 quest, 3 other (map_group)

GET /api/quest-links/<creature|gameobject>/<entry>   (the minimap's quest list, read only)
    {"kind", "entry", "starts": [{quest, title | null, ignored}], "ends": [...]}   through the spawn owner

GET /api/creatures/<spawn_id>       (the NPC inspector, read only; 404 when no such spawn)
    app/spawns/creatures/detail.py: every column of the spawn, its addon, equipment set and template with what
    each means (app/spawns/creatures/types.py), names for the ids, quests, path, group and pools

POST /api/creatures/<spawn_id>/look   (the NPC draft in 3D, read only; nothing is written)
    body {"spawn": {column: value}, "addon": {...}, "template": {...},
          "equipment": {set entry: {column: value}}}: the draft's values over the stored ones
    -> {"creature": the spawn as a tile document has it, "creature_displays": {id: display}}: display, scale,
    weapons, mount, stand and emote state as they would be. A negative spawn id is a spawn not saved yet: the
    draft's spawn values (spawn_entry1 its NPC type) over a new spawn's defaults.

GET /api/creature-templates/<entry>/new-spawn?map=<map>&id=<temporary id>
    the detail document of an NPC spawn not saved yet (edit UI step 3): as GET /api/creatures/<id>, the spawn
    at its defaults (creatures/owner.py NEW_SPAWN_DEFAULTS), no addon, path or pools, "new": true
GET /api/creatures/<spawn id>/references
    [{table, engine, row, why, blocks}]: what names this NPC spawn by its id (creatures/rows.py); blocks: a
    pool (MyISAM) or a formation, so a delete is refused

GET /api/gameobjects/<spawn_id>     (the GO inspector, read only; 404 when no such spawn)
    {"id", "entry", "map", "position", "orientation",
     "rotation": {"stored": [spawn_rotation0..3], "sent": [x, y, z, w]},
     "spawn":    {"respawn_min", "respawn_max", "anim_progress", "state", "state_name", "flags",
                  "flag_names", "visibility_mod", "ignored",
                  "pools": [{kind ("spawn" | "entry"), pool, chance, description, flags}]},
     "template": null | {"entry", "name", "type", "type_name", "display", "faction", "flags", "flag_names",
                  "size", "data": [{index, value, label | null}], "min_gold", "max_gold", "script_name"},
     "display":  null | {"id", "model", "source", "wmo", "effect_only", "invisible"},
     "quests":   {"starts": [{quest, title | null, ignored}], "ends": [...]}}
Names and data labels are alpha-core's (app/spawns/gameobjects/types.py). template is null when
gameobject_template lacks the entry; display is null without a template.

GET /api/gameobject-templates?search=<text>&limit=<n>   (the lazy search of a spawn's entry, read only)
    [{entry, name, type, type_name, display, size, display_doc: {model, wmo, effect_only, invisible}}]
    by entry (a number) or by the words of the name; display_doc is as in the tile document.

GET /api/gameobject-templates/<entry>/new-spawn?map=<map>&id=<temporary id>
    the detail document of a spawn not saved yet (step 4.5a): the template and its quests, the spawn
    columns at their defaults (owner.py NEW_SPAWN_DEFAULTS), "new": true; the page's draft holds the rest
GET /api/gameobjects/<spawn id>/references
    [{table, engine, row, why, blocks}]: what names this spawn by its id (rows.py); blocks: a MyISAM table,
    so a delete is refused

GET /api/gameobject-displays/<display id>
    a display as the tile document has it (a template's display in the draft)

GET /api/movement/<map>/<row>_<col>     (app/spawns/creatures/movement.py)
GET /api/creature-paths/template/<entry>   {entry, users}: the spawns walking an entry's shared path
GET /api/waypoint-scripts?ids=1,2       {"scripts": {id: {emote, commands}}}: what path points' scripts do
    (app/spawns/creatures/waypoint_scripts.py; emote: the emote of a one-row EMOTE script, else null)
GET /api/emotes                         {"states": [[id, name]], "one_off": [[id, name]], "animations":
    {id: animation}, "pause_seconds"}: the emote dropdowns (app/spawns/creatures/emotes.py)
    {"map", "row", "col",
     "paths":      [{spawn, position, orientation, source ("guid" | "entry" | "special"), script_only,
                     ignored, always_run, points: [[point, x, y, z, orientation, wait_ms]]}],
     "wanderers":  [{spawn, position, orientation, radius, ignored}],
     "formations": [{member, leader, member_position, leader_position, distance, angle}]}
for the NPC spawns in the tile.
"""

from typing import Any

from flask import Blueprint, Response, jsonify, request

from app.database.queries import Row
from app.lookups.owner import CreatureDisplay, GameObjectDisplay, LookupOwner, WornModel
from app.references.owner import KINDS, ReferenceOwner
from app.spawns.creatures.detail import creature_detail_document, new_creature_document
from app.spawns.creatures.emotes import emote_choices
from app.spawns.creatures.equipment import Item, place_weapons, weapon_mode
from app.spawns.creatures.movement import MovementTile
from app.spawns.creatures.owner import CreatureSpawn, QuestLink
from app.spawns.creatures.owner import _spawn as _creature_spawn
from app.spawns.creatures.rows import blocking
from app.spawns.creatures.waypoint_scripts import PAUSE_SECONDS
from app.spawns.gameobjects.owner import GameObjectDetail, GameObjectSpawn
from app.spawns.gameobjects.types import (
    TYPE_NAMES,
    data_fields,
    flag_names,
    spawn_flag_names,
    state_name,
    type_name,
)
from app.spawns.overview import overview_document
from app.spawns.services import SpawnServices

EMOTE_NEVER_AS_STATE = 0x2  # EmoteFlags: Unit_C.cpp PlayEmoteAnimation returns without playing it


def build_spawns_blueprint(services: SpawnServices) -> Blueprint:
    blueprint = Blueprint("spawns", __name__)

    def tile(map_id: int, row: int, col: int) -> tuple[Response, int]:
        try:
            creatures = services.creatures.in_tile(map_id, row, col)
            gameobjects = services.gameobjects.in_tile(map_id, row, col)
        except ValueError as error:
            return jsonify({"error": str(error)}), 400
        slots = services.equipment.slots([spawn.equipment for spawn in creatures])
        document = tile_document(map_id, row, col, creatures, gameobjects, services.lookups, slots)
        return jsonify(document), 200

    def movement(map_id: int, row: int, col: int) -> tuple[Response, int]:
        try:
            found = services.movement.in_tile(map_id, row, col)
        except ValueError as error:
            return jsonify({"error": str(error)}), 400
        return jsonify(movement_document(map_id, row, col, found)), 200

    def gameobject(spawn_id: int) -> tuple[Response, int]:
        found = services.gameobjects.detail(spawn_id)
        if found is None:
            return jsonify({"error": f"no game object spawn {spawn_id}"}), 404
        count = services.gameobject_templates.spawn_count(found.entry)
        return jsonify(gameobject_detail_document(found, services.lookups, services.references, count)), 200

    blueprint.add_url_rule("/api/spawns/<int:map_id>/<int:row>_<int:col>", view_func=tile, methods=["GET"])
    _add_minimap_routes(blueprint, services)

    blueprint.add_url_rule("/api/gameobjects/<int:spawn_id>", view_func=gameobject, methods=["GET"])
    _add_creature_routes(blueprint, services)
    _add_editor_routes(blueprint, services)

    blueprint.add_url_rule(
        "/api/movement/<int:map_id>/<int:row>_<int:col>", view_func=movement, methods=["GET"]
    )

    def template_path_users(entry: int) -> tuple[Response, int]:
        return jsonify({"entry": entry, "users": services.creature_template_paths.users(entry)}), 200

    blueprint.add_url_rule(
        "/api/creature-paths/template/<int:entry>", view_func=template_path_users, methods=["GET"]
    )

    _add_path_routes(blueprint, services)
    return blueprint


def _add_path_routes(blueprint: Blueprint, services: SpawnServices) -> None:
    """What path points' scripts do, and the emote dropdowns."""

    def waypoint_scripts() -> tuple[Response, int]:
        text = request.args.get("ids", "")
        try:
            ids = [int(part) for part in text.split(",") if part.strip()]
        except ValueError:
            return jsonify({"error": "ids: script ids separated by commas"}), 400
        found = services.waypoint_scripts.summaries(ids)
        return jsonify({"scripts": {str(key): value for key, value in found.items()}}), 200

    def emotes() -> tuple[Response, int]:
        animations = {str(e.emote_id): e.animation for e in services.lookups.emotes() if e.animation}
        return jsonify(
            {
                "states": emote_choices(services.lookups, as_state=True),
                "one_off": emote_choices(services.lookups, as_state=False),
                "animations": animations,
                "pause_seconds": PAUSE_SECONDS,
            }
        ), 200

    blueprint.add_url_rule("/api/waypoint-scripts", view_func=waypoint_scripts, methods=["GET"])
    blueprint.add_url_rule("/api/emotes", view_func=emotes, methods=["GET"])


def _add_creature_routes(blueprint: Blueprint, services: SpawnServices) -> None:
    """The NPC inspector's routes: one spawn's record, and its look with a draft's values."""

    def creature(spawn_id: int) -> tuple[Response, int]:
        document = creature_detail_document(spawn_id, services)
        if document is None:
            return jsonify({"error": f"no creature spawn {spawn_id}"}), 404
        return jsonify(document), 200

    blueprint.add_url_rule("/api/creatures/<int:spawn_id>", view_func=creature, methods=["GET"])

    def new_creature(entry: int) -> tuple[Response, int]:
        try:
            map_id = int(request.args.get("map", "0"))
            temp_id = int(request.args.get("id", "-1"))
        except ValueError:
            return jsonify({"error": "map and id are numbers"}), 400
        document = new_creature_document(entry, map_id, min(temp_id, -1), services)
        if document is None:
            return jsonify({"error": f"no creature_template {entry}"}), 404
        return jsonify(document), 200

    blueprint.add_url_rule(
        "/api/creature-templates/<int:entry>/new-spawn", view_func=new_creature, methods=["GET"]
    )

    def creature_references(spawn_id: int) -> tuple[Response, int]:
        found = services.creatures.references(spawn_id)
        stops = set(map(id, blocking(found)))
        return jsonify(
            [
                {"table": r.table, "engine": r.engine, "row": r.row, "why": r.why, "blocks": id(r) in stops}
                for r in found
            ]
        ), 200

    blueprint.add_url_rule(
        "/api/creatures/<int:spawn_id>/references", view_func=creature_references, methods=["GET"]
    )

    def creature_look(spawn_id: int) -> tuple[Response, int]:
        body = request.get_json(silent=True) or {}
        document = creature_look_document(spawn_id, body, services)
        if document is None:
            return jsonify({"error": f"no creature spawn {spawn_id}"}), 404
        return jsonify(document), 200

    blueprint.add_url_rule(
        "/api/creatures/<int(signed=True):spawn_id>/look", view_func=creature_look, methods=["POST"]
    )


def _add_minimap_routes(blueprint: Blueprint, services: SpawnServices) -> None:
    """The minimap's read-only routes: a map's spawns as points, an entry's quests."""

    def overview(map_id: int) -> tuple[Response, int]:
        creatures = services.creatures.overview(map_id)
        gameobjects = services.gameobjects.overview(map_id)
        return jsonify(overview_document(map_id, creatures, gameobjects, services.factions.reactions())), 200

    blueprint.add_url_rule("/api/spawns/<int:map_id>/overview", view_func=overview, methods=["GET"])

    def quest_links(kind: str, entry: int) -> tuple[Response, int]:
        if kind == "creature":
            starts, ends = services.creature_quests.quests(entry)
        elif kind == "gameobject":
            starts, ends = services.gameobjects.quests(entry)
        else:
            return jsonify({"error": "kind must be creature or gameobject"}), 400
        return jsonify({"kind": kind, "entry": entry, "starts": _quests(starts), "ends": _quests(ends)}), 200

    blueprint.add_url_rule("/api/quest-links/<kind>/<int:entry>", view_func=quest_links, methods=["GET"])


def gameobject_detail_document(
    detail: GameObjectDetail,
    lookups: LookupOwner,
    references: ReferenceOwner | None = None,
    spawn_count: int = 0,
) -> dict[str, Any]:
    template = detail.template
    display = None
    if template is not None:
        found = lookups.gameobject_display(template.display_id)
        display = {
            "id": template.display_id,
            "model": found.model if found is not None else None,
            "source": found.source if found is not None else None,
            "wmo": found.wmo if found is not None else False,
            "effect_only": found.effect_only if found is not None else False,
            "invisible": template.display_id == 0,
        }
    return {
        "id": detail.spawn_id,
        "entry": detail.entry,
        "map": detail.map_id,
        "position": list(detail.position),
        "orientation": detail.orientation,
        "rotation": {"stored": list(detail.rotation_columns), "sent": list(detail.rotation)},
        "spawn": {
            "respawn_min": detail.respawn_min,
            "respawn_max": detail.respawn_max,
            "anim_progress": detail.anim_progress,
            "state": detail.state,
            "state_name": state_name(detail.state),
            "flags": detail.spawn_flags,
            "flag_names": spawn_flag_names(detail.spawn_flags),
            "visibility_mod": detail.visibility_mod,
            "ignored": detail.ignored,
            "pools": [
                {
                    "kind": p.kind,
                    "pool": p.pool,
                    "chance": p.chance,
                    "description": p.description,
                    "flags": p.flags,
                }
                for p in detail.pools
            ],
        },
        "template": _template_document(detail, references, spawn_count),
        "display": display,
        "quests": {"starts": _quests(detail.starts), "ends": _quests(detail.ends)},
        # data0..9 of every type ({index, label, widget}), for a type changed in the draft (step 4)
        "type_fields": {str(t): data_fields(t) for t in TYPE_NAMES},
        "type_names": {str(t): name for t, name in TYPE_NAMES.items()},
    }


def _template_document(
    detail: GameObjectDetail, references: ReferenceOwner | None, spawn_count: int
) -> dict[str, Any] | None:
    template = detail.template
    if template is None:
        return None
    fields = data_fields(template.type)
    wanted: dict[str, list[int]] = {"faction": [template.faction], "display": [template.display_id]}
    for item, value in zip(fields, template.data, strict=True):
        if item["widget"] in KINDS:
            wanted.setdefault(str(item["widget"]), []).append(value)
    names = (
        {kind: references.labels(kind, ids) for kind, ids in wanted.items()} if references is not None else {}
    )
    return {
        "entry": template.entry,
        "name": template.name,
        "type": template.type,
        "type_name": type_name(template.type),
        "display": template.display_id,
        "display_label": names.get("display", {}).get(template.display_id),
        "faction": template.faction,
        "faction_label": names.get("faction", {}).get(template.faction),
        "flags": template.flags,
        "flag_names": flag_names(template.flags),
        "size": template.size,
        "data": [
            {
                "index": item["index"],
                "value": value,
                "label": item["label"],
                "widget": item["widget"],
                "ref_label": names.get(str(item["widget"]), {}).get(value),
            }
            for item, value in zip(fields, template.data, strict=True)
        ],
        "min_gold": template.min_gold,
        "max_gold": template.max_gold,
        "script_name": template.script_name,
        "spawn_count": spawn_count,
    }


def _quests(links: tuple[QuestLink, ...]) -> list[dict[str, Any]]:
    return [{"quest": q.quest, "title": q.title, "ignored": q.ignored} for q in links]


def _add_editor_routes(blueprint: Blueprint, services: SpawnServices) -> None:
    """The editor's game object routes: template search, a new spawn's detail, references, displays."""

    def templates() -> tuple[Response, int]:
        text = request.args.get("search", "")
        try:
            limit = int(request.args.get("limit", "20"))
        except ValueError:
            return jsonify({"error": "limit is a number"}), 400
        hits = services.gameobject_templates.search(text, limit)
        return jsonify(
            [
                {
                    "entry": hit.entry,
                    "name": hit.name,
                    "type": hit.type,
                    "type_name": type_name(hit.type),
                    "display": hit.display_id,
                    "size": hit.size,
                    "display_doc": _gameobject_display(
                        hit.display_id, services.lookups.gameobject_display(hit.display_id)
                    ),
                }
                for hit in hits
            ]
        ), 200

    def display(display_id: int) -> tuple[Response, int]:
        return jsonify(_gameobject_display(display_id, services.lookups.gameobject_display(display_id))), 200

    def new_spawn(entry: int) -> tuple[Response, int]:
        try:
            map_id = int(request.args.get("map", "0"))
            temp_id = int(request.args.get("id", "-1"))
        except ValueError:
            return jsonify({"error": "map and id are numbers"}), 400
        found = services.gameobjects.new_detail(entry, map_id, temp_id)
        if found is None:
            return jsonify({"error": f"no gameobject_template {entry}"}), 404
        count = services.gameobject_templates.spawn_count(entry)
        document = gameobject_detail_document(found, services.lookups, services.references, count)
        document["new"] = True
        return jsonify(document), 200

    def references(spawn_id: int) -> tuple[Response, int]:
        found = services.gameobjects.references(spawn_id)
        return jsonify(
            [
                {
                    "table": r.table,
                    "engine": r.engine,
                    "row": r.row,
                    "why": r.why,
                    "blocks": r.engine.lower() != "innodb",
                }
                for r in found
            ]
        ), 200

    blueprint.add_url_rule("/api/gameobject-templates", view_func=templates, methods=["GET"])
    blueprint.add_url_rule(
        "/api/gameobject-templates/<int:entry>/new-spawn", view_func=new_spawn, methods=["GET"]
    )
    blueprint.add_url_rule(
        "/api/gameobjects/<int:spawn_id>/references", view_func=references, methods=["GET"]
    )
    blueprint.add_url_rule("/api/gameobject-displays/<int:display_id>", view_func=display, methods=["GET"])


def movement_document(map_id: int, row: int, col: int, found: MovementTile) -> dict[str, Any]:
    return {
        "map": map_id,
        "row": row,
        "col": col,
        "paths": [
            {
                "spawn": path.spawn_id,
                "position": list(path.position),
                "source": path.source,
                "script_only": path.script_only,
                "ignored": path.ignored,
                # [point, x, y, z, orientation, waittime, wander_distance, script_id]: a node as the path
                # owners edit it (app/spawns/creatures/paths.py)
                "points": [
                    [p.point, *p.position, p.orientation, p.wait_ms, p.wander_distance, p.script_id]
                    for p in path.points
                ],
                "entry": path.entry,
                "orientation": path.orientation,
                "always_run": path.always_run,
            }
            for path in found.paths
        ],
        # {script id: {"emote": id | null, "commands": n}}: what a point's script does (waypoint_scripts.py)
        "scripts": {str(key): value for key, value in found.scripts.items()},
        "wanderers": [
            {
                "spawn": w.spawn_id,
                "position": list(w.position),
                "radius": w.radius,
                "ignored": w.ignored,
                "orientation": w.orientation,
            }
            for w in found.wanderers
        ],
        "formations": [
            {
                "member": f.member_id,
                "leader": f.leader_id,
                "member_position": list(f.member_position),
                "leader_position": list(f.leader_position),
                "distance": f.distance,
                "angle": f.angle,
                "moves": f.moves,
                "leader_orientation": f.leader_orientation,
                "leader_walks": f.leader_walks,
                "leader_always_run": f.leader_always_run,
            }
            for f in found.formations
        ],
    }


def tile_document(
    map_id: int,
    row: int,
    col: int,
    creatures: list[CreatureSpawn],
    gameobjects: list[GameObjectSpawn],
    lookups: LookupOwner,
    slots: dict[tuple[int, int], tuple[Item | None, Item | None, Item | None]] | None = None,
) -> dict[str, Any]:
    creature_displays: dict[int, CreatureDisplay | None] = {}
    for spawn in creatures:
        for display_id in (spawn.display_id, spawn.mount_display_id):
            if display_id is not None and display_id not in creature_displays:
                creature_displays[display_id] = lookups.creature_display(display_id)
    gameobject_displays: dict[int, GameObjectDisplay | None] = {}
    for go in gameobjects:
        if go.display_id is not None and go.display_id not in gameobject_displays:
            gameobject_displays[go.display_id] = lookups.gameobject_display(go.display_id)
    return {
        "map": map_id,
        "row": row,
        "col": col,
        "creatures": [
            _creature(
                spawn,
                creature_displays.get(spawn.display_id or -1),
                weapons(spawn, slots or {}, lookups),
                emote_document(spawn.emote_state, lookups),
                mount_document(spawn.mount_display_id, creature_displays),
            )
            for spawn in creatures
        ],
        "gameobjects": [_gameobject(go) for go in gameobjects],
        "creature_displays": {str(key): _creature_display(value) for key, value in creature_displays.items()},
        "gameobject_displays": {
            str(key): _gameobject_display(key, value) for key, value in gameobject_displays.items()
        },
    }


def weapons(
    spawn: CreatureSpawn,
    slots: dict[tuple[int, int], tuple[Item | None, Item | None, Item | None]],
    lookups: LookupOwner,
) -> list[WornModel]:
    """The weapon models the client shows on this NPC, at their attachment points."""
    items = slots.get(spawn.equipment)
    if items is None:
        return []
    shown = []
    for slot, attachment in place_weapons(items, weapon_mode(spawn.sheath_state)):
        item = items[slot]
        model = lookups.item_model(item.display_id) if item is not None else None
        if model is not None:
            shown.append(WornModel(attachment=attachment, model=model.model, texture=model.texture))
    return shown


def effective_scale(spawn: CreatureSpawn, display: CreatureDisplay | None) -> float:
    """OBJECT_FIELD_SCALE_X as alpha-core sets it: the template's, else the display's, else 1."""
    if spawn.template_scale != 0:
        return spawn.template_scale
    return display.scale if display is not None else 1.0


def _worn(models: list[WornModel] | tuple[WornModel, ...]) -> list[dict[str, Any]]:
    return [{"attachment": m.attachment, "model": m.model, "texture": m.texture} for m in models]


def emote_document(emote_state: int, lookups: LookupOwner) -> dict[str, Any] | None:
    """An NPC's emote state as the client plays it, or None without one."""
    if emote_state == 0:
        return None
    emote = lookups.emote(emote_state)
    problem = None
    if emote is None:
        problem = "not_in_emotes"
    elif emote.flags & EMOTE_NEVER_AS_STATE:
        problem = "never_as_state"
    elif emote.animation is None:
        problem = "no_animation"
    animation = emote.animation if emote is not None and problem is None else None
    return {"state": emote_state, "animation": animation, "problem": problem}


def mount_document(
    mount_display_id: int | None, displays: dict[int, CreatureDisplay | None]
) -> dict[str, Any] | None:
    """None when not mounted; else the mount's display and whether the client could show it: alpha-core
    mounts only on a display the 0.5.3 CreatureDisplayInfo has, with a model."""
    if mount_display_id is None:
        return None
    display = displays.get(mount_display_id)
    return {"display": mount_display_id, "exists": display is not None and display.model is not None}


def _creature(
    spawn: CreatureSpawn,
    display: CreatureDisplay | None,
    worn: list[WornModel],
    emote: dict[str, Any] | None,
    mount: dict[str, Any] | None = None,
) -> dict[str, Any]:
    return {
        "id": spawn.spawn_id,
        "entry": spawn.entry,
        "entries": list(spawn.entries),
        "name": spawn.name,
        "subname": spawn.subname,
        "position": list(spawn.position),
        "orientation": spawn.orientation,
        "display": spawn.display_id,
        "displays": list(spawn.displays),
        "scale": effective_scale(spawn, display),
        "ignored": spawn.ignored,
        "movement_type": spawn.movement_type,
        "wander_distance": spawn.wander_distance,
        "weapons": _worn(worn),
        "stand_state": spawn.stand_state,
        "emote": emote,
        "mount": mount,
    }


def _gameobject(spawn: GameObjectSpawn) -> dict[str, Any]:
    return {
        "id": spawn.spawn_id,
        "entry": spawn.entry,
        "exists": spawn.exists,
        "name": spawn.name,
        "type": spawn.type,
        "position": list(spawn.position),
        "rotation": list(spawn.rotation),
        "orientation": spawn.orientation,
        "display": spawn.display_id,
        "scale": spawn.scale,
        "state": spawn.state,
        "ignored": spawn.ignored,
        "rotation_stored": list(spawn.stored_rotation),
    }


def _creature_display(display: CreatureDisplay | None) -> dict[str, Any]:
    if display is None:
        return {
            "model": None,
            "textures": {},
            "geosets": None,
            "humanoid": False,
            "equipment": [],
            "attachments": {},
            "alpha": 255,
            "collision_height": None,
        }
    return {
        "model": display.model,
        "textures": {str(slot): path for slot, path in display.textures.items()},
        "geosets": list(display.geosets) if display.geosets is not None else None,
        "humanoid": display.humanoid,
        "equipment": _worn(display.equipment),
        "attachments": {str(key): list(value) for key, value in display.attachments.items()},
        "alpha": display.alpha,
        "collision_height": display.collision_height,
    }


def _gameobject_display(display_id: int, display: GameObjectDisplay | None) -> dict[str, Any]:
    if display is None:
        return {"model": None, "wmo": False, "effect_only": False, "invisible": display_id == 0}
    return {
        "model": display.model,
        "wmo": display.wmo,
        "effect_only": display.effect_only,
        "invisible": False,
    }


def creature_look_document(
    spawn_id: int, draft: dict[str, Any], services: SpawnServices
) -> dict[str, Any] | None:
    """One NPC as a tile document would show it with the draft's values (app/spawns/creatures/owner.py _spawn,
    tile_document's helpers): what the page needs to draw a draft display, scale, equipment, mount or
    state."""
    if spawn_id < 0:  # a spawn not saved yet: the draft names its NPC type
        spawn_draft = _numbers(draft.get("spawn"))
        new = services.creatures.new_row(int(spawn_draft.get("spawn_entry1") or 0), 0, spawn_id)
        found: tuple[Row, list[Row]] | None = (new, [])
    else:
        found = services.creatures.detail(spawn_id)
    if found is None:
        return None
    spawn_row = {**found[0], **_numbers(draft.get("spawn"))}
    entries = [int(spawn_row[f"spawn_entry{i}"] or 0) for i in range(1, 5)]
    entry = next((e for e in entries if e), 0)
    template = services.creature_templates.get(entry) if entry else None
    template = None if template is None else {**template, **_numbers(draft.get("template"))}
    addon_row = services.creature_addons.get(spawn_id) if spawn_id >= 0 else None
    addon_draft = _numbers(draft.get("addon"))
    if addon_row is None and addon_draft:
        addon_row = {**(services.creature_addons.EDIT_DEFAULTS or {}), "guid": spawn_id}
    addon = None if addon_row is None else {**addon_row, **addon_draft}
    row: dict[str, Any] = {
        **{
            k: spawn_row[k]
            for k in (
                "spawn_id",
                "position_x",
                "position_y",
                "position_z",
                "orientation",
                "ignored",
                "movement_type",
                "wander_distance",
            )
        },
        **{f"spawn_entry{i}": entries[i - 1] for i in range(1, 5)},
        "entry": entry if template is not None else None,
        "name": "" if template is None else template["name"],
        "subname": "" if template is None else template["subname"],
        "scale": 0 if template is None else template["scale"],
        **{f"display_id{i}": 0 if template is None else template[f"display_id{i}"] for i in range(1, 5)},
        "equipment_id": 0 if template is None else template["equipment_id"],
        "template_mount": 0 if template is None else template["mount_display_id"],
        "addon": None if addon is None else spawn_id,
        "addon_display": None if addon is None else addon["display_id"],
        "addon_equipment": None if addon is None else addon["equipment_id"],
        "sheath_state": None if addon is None else addon["sheath_state"],
        "stand_state": None if addon is None else addon["stand_state"],
        "emote_state": None if addon is None else addon["emote_state"],
        "addon_mount": None if addon is None else addon["mount_display_id"],
    }
    spawn = _creature_spawn(row)
    overrides = {}
    for set_entry, columns in (draft.get("equipment") or {}).items():
        stored = services.equipment.row(int(set_entry)) or {}
        merged = {**stored, **_numbers(columns)}
        overrides[int(set_entry)] = [int(merged.get(f"equipentry{n}") or 0) for n in (1, 2, 3)]
    slots = services.equipment.slots([spawn.equipment], overrides)
    displays: dict[int, CreatureDisplay | None] = {}
    for display_id in (spawn.display_id, spawn.mount_display_id):
        if display_id is not None:
            displays[display_id] = services.lookups.creature_display(display_id)
    return {
        "creature": _creature(
            spawn,
            displays.get(spawn.display_id or -1),
            weapons(spawn, slots, services.lookups),
            emote_document(spawn.emote_state, services.lookups),
            mount_document(spawn.mount_display_id, displays),
        ),
        "creature_displays": {str(key): _creature_display(value) for key, value in displays.items()},
    }


def _numbers(values: object) -> dict[str, Any]:
    """A draft's {column: value}, only plain numbers and texts (the page sends what its draft holds)."""
    if not isinstance(values, dict):
        return {}
    return {str(k): v for k, v in values.items() if isinstance(v, (int, float, str)) or v is None}
