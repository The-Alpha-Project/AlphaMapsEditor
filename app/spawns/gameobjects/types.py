#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Names for game object numbers, as alpha-core reads them (read only, for the GO inspector).

    type_name(type) -> str                      GameObjectTypes (utils/constants/MiscCodes.py)
    state_name(state) -> str                    GameObjectStates
    flag_names(flags) -> list[str]              GameObjectFlags (utils/constants/MiscFlags.py)
    spawn_flag_names(flags) -> list[str]        ObjectSpawnFlags (utils/constants/UnitCodes.py)
    map_group(type, data1, data8, quest) -> str "quest" | "door" | "chest" | "other" (the minimap's colours)
    data_labels(type) -> dict[int, str]         what alpha-core's manager for the type reads from
                                                gameobject_template.data0..9 (game/world/managers/objects/
                                                gameobjects/managers/*.py, GameObjectLootManager.py)

A data field alpha-core does not read for the type has no label; the page shows it as dataN when it is not 0.
"""

TYPE_NAMES = {
    0: "Door",
    1: "Button",
    2: "Quest giver",
    3: "Chest",
    4: "Binder",
    5: "Generic",
    6: "Trap",
    7: "Chair",
    8: "Spell focus",
    9: "Text",
    10: "Goober",
    11: "Transport",
    12: "Area damage",
    13: "Camera",
    14: "Map object",
    15: "MO transport",
    16: "Duel arbiter",
    17: "Fishing node",
    18: "Ritual",
}

STATE_NAMES = {
    0: "Active (used, e.g. a door open)",
    1: "Ready (e.g. a door closed)",
    2: "Active, alternative",
}

# GameObjectFlags: the first three exist in 0.5.3; alpha-core notes that the others do not.
FLAG_NAMES = {
    0x01: "In use",
    0x02: "Locked",
    0x04: "Untargetable",
    0x08: "Transport (not in 0.5.3)",
    0x10: "No interact (not in 0.5.3)",
    0x20: "No despawn (not in 0.5.3)",
    0x40: "Triggered (not in 0.5.3)",
}

SPAWN_FLAG_NAMES = {
    0x01: "Active",
    0x02: "Disabled (alpha-core does not spawn it)",
    0x04: "Random respawn time",
    0x08: "Dynamic respawn time",
    0x10: "Force dynamic elite (creatures only)",
    0x20: "Evade out of home area (creatures only)",
    0x40: "Not visible (creatures only)",
}

_LOCK = "Lock"
_AUTO_CLOSE = "Auto close (65536 x seconds)"

DATA_LABELS: dict[int, dict[int, str]] = {
    0: {0: "Starts open", 1: _LOCK, 2: _AUTO_CLOSE, 3: "No damage immune"},
    1: {0: "Starts open", 1: _LOCK, 2: _AUTO_CLOSE, 3: "Linked trap"},
    2: {0: _LOCK},
    3: {
        0: _LOCK,
        1: "Loot template",
        2: "Restock time",
        4: "Min restock (mining node)",
        5: "Max restock (mining node)",
        6: "Event",
        7: "Linked trap",
        8: "Quest",
        9: "Minimum level",
    },
    6: {
        0: _LOCK,
        1: "Minimum level",
        2: "Radius x 2",
        3: "Spell",
        4: "Charges",
        5: "Cooldown",
        6: "Auto close (seconds)",
        7: "Start delay",
    },
    7: {0: "Slots", 1: "Height"},
    8: {0: "Spell focus type", 1: "Radius x 2", 2: "Linked trap"},
    10: {
        0: _LOCK,
        1: "Quest",
        2: "Event",
        3: "Auto close",
        4: "Custom animation",
        5: "Consumable",
        6: "Cooldown",
        7: "Page text",
    },
    11: {3: "Auto close"},
    13: {0: _LOCK, 1: "Cinematic", 2: "Event"},
    18: {
        0: "Participants (with the caster)",
        1: "Summon spell",
        2: "Channel spell",
        3: "Persistent",
        4: "Caster target spell",
        5: "Caster target spell targets",
        6: "Casters grouped",
    },
}


def type_name(type_id: int) -> str:
    return TYPE_NAMES.get(type_id, f"Unknown ({type_id})")


def state_name(state: int) -> str:
    return STATE_NAMES.get(state, f"Unknown ({state})")


def _names(flags: int, names: dict[int, str]) -> list[str]:
    found = [name for bit, name in names.items() if flags & bit]
    rest = flags & ~sum(names)
    if rest:
        found.append(f"0x{rest:x} (unknown)")
    return found


def flag_names(flags: int) -> list[str]:
    return _names(flags, FLAG_NAMES)


def spawn_flag_names(flags: int) -> list[str]:
    return _names(flags, SPAWN_FLAG_NAMES)


def map_group(type_id: int, data1: int, data8: int, quest: bool) -> str:
    """The minimap's group, the first that fits: "quest" (starts or ends a quest, a quest giver, a chest or a
    goober naming a quest: data8, data1), "door" (a door), "chest" (a chest: also herbs and ore), "other"."""
    if quest or type_id == 2 or (type_id == 3 and data8 != 0) or (type_id == 10 and data1 != 0):
        return "quest"
    if type_id == 0:
        return "door"
    if type_id == 3:
        return "chest"
    return "other"


def data_labels(type_id: int) -> dict[int, str]:
    return DATA_LABELS.get(type_id, {})


# How each labelled data field is edited (step 4): a reference kind (app/references/owner.py: a lazy search
# with names), "bool" (0 or 1), "seconds65536" (65536 x seconds, edited in seconds), "chair_height" (0-2) or
# "number".
# The camera's cinematic has no name source: a plain number.
_REFERENCE_LABELS = {
    _LOCK: "lock",
    "Loot template": "loot",
    "Linked trap": "gameobject_trap",
    "Quest": "quest",
    "Event": "event",
    "Spell": "spell",
    "Summon spell": "spell",
    "Channel spell": "spell",
    "Caster target spell": "spell",
    "Spell focus type": "spell_focus",
    "Page text": "page_text",
}
_BOOL_LABELS = {
    "Starts open",
    "No damage immune",
    "Custom animation",
    "Consumable",
    "Persistent",
    "Caster target spell targets",
    "Casters grouped",
}


def data_widget(type_id: int, index: int) -> str:
    label = data_labels(type_id).get(index)
    if label is None:
        return "number"
    if label in _REFERENCE_LABELS:
        return _REFERENCE_LABELS[label]
    if label in _BOOL_LABELS:
        return "bool"
    if label == _AUTO_CLOSE:
        return "seconds65536"
    if type_id == 7 and index == 1:
        return "chair_height"
    return "number"


def data_fields(type_id: int) -> list[dict[str, object]]:
    """data0..9 of a type: [{index, label (None when alpha-core does not read it), widget}]."""
    labels = data_labels(type_id)
    return [{"index": i, "label": labels.get(i), "widget": data_widget(type_id, i)} for i in range(10)]
