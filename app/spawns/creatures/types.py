#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""What every NPC column means and how the panel shows (later: edits) it, as alpha-core reads it. No database.

    SPAWN, ADDON, EQUIPMENT, TEMPLATE      [Field] per table, in the panel's order
    field_document(field) -> dict          the field as the page gets it (GET /api/creatures/<id> "fields")

A Field: column, label, widget, and what the widget needs:
    number      whole number (min, max, unit)          float     decimal number (min, max, unit)
    text        free text (max length)                 bool      0 or 1
    select      one of `options` [(value, label)]      flags     a bitmask of `bits` [(bit, label)]
    reference   a lazy search with names (app/references/owner.py kind `reference`; 0 = none, or `zero`)
    spells      a space-separated list of spell ids (auras)
    key         the row's key: never edited
`note` explains a column whose meaning is not plain. Names are alpha-core's (utils/constants/UnitCodes.py,
MiscCodes.py, SpellCodes.py; game/world/managers/objects/units/creature/CreatureManager.py), with the 0.5.3
client's where alpha-core has none (rank, sheath state).
"""

from dataclasses import asdict, dataclass, field
from typing import Any

UINT8, INT16, UINT16, UINT24, UINT32 = 255, 32767, 65535, 16777215, 4294967295


@dataclass(frozen=True)
class Field:
    column: str
    label: str
    widget: str
    options: tuple[tuple[int, str], ...] = ()
    bits: tuple[tuple[int, str], ...] = ()
    reference: str | None = None
    zero: str = "none"
    min: float | None = None
    max: float | None = None
    unit: str = ""
    note: str = ""
    max_length: int = 0
    extra: dict[str, Any] = field(default_factory=dict)


def field_document(found: Field) -> dict[str, Any]:
    document = asdict(found)
    document["options"] = [list(pair) for pair in found.options]
    document["bits"] = [list(pair) for pair in found.bits]
    return document


MOVEMENT_TYPES = ((0, "Idle"), (1, "Wander"), (2, "Waypoints"))
SPAWN_FLAGS = (
    (0x01, "Active"),
    (0x02, "Disabled (alpha-core does not spawn it)"),
    (0x04, "Random respawn time"),
    (0x08, "Dynamic respawn time"),
    (0x10, "Force dynamic elite"),
    (0x20, "Evade out of home area"),
    (0x40, "Not visible"),
)
STAND_STATES = (
    (0, "Standing"),
    (1, "Sitting"),
    (2, "Sitting on a chair"),
    (3, "Sleeping"),
    (4, "Sitting on a low chair"),
    (5, "Sitting on a medium chair"),
    (6, "Sitting on a high chair"),
    (7, "Dead"),
    (8, "Kneeling"),
)
SHEATH_STATES = ((0, "Unarmed"), (1, "Melee weapons"), (2, "Ranged weapon"))
RANKS = ((0, "Normal"), (1, "Elite"), (2, "Rare elite"), (3, "Boss"), (4, "Rare"))
SCHOOLS = ((0, "Physical"), (1, "Holy"), (2, "Fire"), (3, "Nature"), (4, "Frost"), (5, "Shadow"))
UNIT_CLASSES = ((0, "None"), (1, "Warrior"), (2, "Paladin"), (4, "Rogue"), (8, "Mage"))
CLASSES = (
    (0, "None"),
    (1, "Warrior"),
    (2, "Paladin"),
    (3, "Hunter"),
    (4, "Rogue"),
    (5, "Priest"),
    (7, "Shaman"),
    (8, "Mage"),
    (9, "Warlock"),
    (11, "Druid"),
)
RACES = (
    (0, "None"),
    (1, "Human"),
    (2, "Orc"),
    (3, "Dwarf"),
    (4, "Night elf"),
    (5, "Undead"),
    (6, "Tauren"),
    (7, "Gnome"),
    (8, "Troll"),
)
CREATURE_TYPES = (
    (0, "None"),
    (1, "Beast"),
    (2, "Dragonkin"),
    (3, "Demon"),
    (4, "Elemental"),
    (5, "Giant"),
    (6, "Undead"),
    (7, "Humanoid"),
    (8, "Critter"),
    (9, "Mechanical"),
    (10, "Not specified"),
)
FAMILIES = (
    (0, "None"),
    (1, "Wolf"),
    (2, "Cat"),
    (3, "Spider"),
    (4, "Bear"),
    (5, "Boar"),
    (6, "Crocolisk"),
    (7, "Carrion bird"),
    (8, "Crab"),
    (9, "Gorilla"),
    (10, "Horse"),
    (11, "Raptor"),
    (12, "Tallstrider"),
    (15, "Felhunter"),
    (16, "Voidwalker"),
    (17, "Succubus"),
    (19, "Doomguard"),
    (20, "Scorpid"),
    (21, "Turtle"),
    (23, "Imp"),
)
TRAINER_TYPES = ((0, "General"), (1, "Talents"), (2, "Trade skills"), (3, "Pet"))
INHABIT = ((1, "Ground"), (2, "Water"), (3, "Ground and water"), (4, "Air"), (7, "Anywhere"))
NPC_FLAGS = (
    (0x01, "Vendor"),
    (0x02, "Quest giver"),
    (0x04, "Flight master"),
    (0x08, "Trainer"),
    (0x10, "Binder"),
    (0x20, "Banker"),
    (0x40, "Tabard designer"),
    (0x80, "Petitioner"),
)
STATIC_FLAGS = (
    (0x1, "Mountable"),
    (0x2, "No XP"),
    (0x4, "No loot"),
    (0x8, "Unkillable"),
    (0x10, "Tameable"),
    (0x20, "Immune to players"),
    (0x40, "Immune to NPCs"),
    (0x80, "Can wield loot"),
    (0x100, "Sessile (rooted)"),
    (0x200, "Unselectable"),
    (0x400, "No auto regeneration"),
    (0x800, "No corpse"),
    (0x1000, "Raid corpse"),
    (0x2000, "Creator loot"),
    (0x4000, "No defense"),
    (0x8000, "No spell defense"),
    (0x10000, "Tabard vendor"),
    (0x20000, "Combat ping"),
)
UNIT_FLAGS = (
    (0x1, "Frozen (4)"),
    (0x4, "Frozen"),
    (0x8, "Player controlled"),
    (0x10, "Pet can rename"),
    (0x20, "Pet can abandon"),
    (0x40, "Plus mob"),
    (0x100, "Immune to players"),
    (0x200, "Immune to NPCs"),
    (0x400, "Looting"),
    (0x800, "Pet in combat"),
    (0x1000, "Mount icon"),
    (0x2000, "Mount"),
    (0x4000, "Dead"),
    (0x8000, "Sneak"),
    (0x10000, "Ghost"),
    (0x20000, "Pacified"),
    (0x40000, "Rotation disabled"),
    (0x80000, "In combat"),
    (0x100000, "Taxi flight"),
    (0x200000, "Disarmed"),
    (0x400000, "Confused"),
    (0x800000, "Fleeing"),
    (0x1000000, "Possessed"),
    (0x2000000, "Combat logging"),
)
TYPE_FLAGS = (
    (0x1, "Tameable"),
    (0x2, "Visible to ghosts"),
    (0x4, "Boss"),
    (0x8, "No wound animation"),
    (0x10, "Hide faction tooltip"),
    (0x20, "Unknown (0x20)"),
    (0x40, "Spell attackable"),
)
FLAGS_EXTRA = (
    (0x1, "Instance bind"),
    (0x2, "No aggro"),
    (0x4, "No parry"),
    (0x8, "Summon guard"),
    (0x10, "No block"),
    (0x20, "No crushing blows"),
    (0x40, "Fixed z"),
    (0x80, "Invisible"),
    (0x100, "Not tauntable"),
    (0x200, "Aggro zone"),
    (0x400, "Guard"),
    (0x800, "No threat list"),
    (0x1000, "Keep positive auras on evade"),
    (0x2000, "Always crush"),
    (0x4000, "Immune to area effects"),
    (0x8000, "Chase without backing"),
    (0x10000, "No assist"),
    (0x20000, "No target"),
    (0x40000, "Only visible to friendly"),
    (0x80000, "PvP"),
    (0x100000, "Can assist"),
    (0x200000, "Large view range"),
    (0x400000, "Gigantic view range"),
    (0x800000, "Infinite view range"),
    (0x1000000, "No movement pause"),
    (0x2000000, "Always run"),
    (0x4000000, "No unreachable evade"),
)
REGENERATION = ((0x1, "Health"), (0x2, "Power"))
SCHOOL_BITS = tuple((1 << value, label) for value, label in SCHOOLS)

SPAWN = [
    Field("spawn_id", "Spawn id", "key"),
    *[
        Field(
            f"spawn_entry{i}",
            "NPC type" if i == 1 else f"Or spawns as ({i - 1})",
            "reference",
            reference="creature",
            note="alpha-core picks one of the non-zero entries at random each time it spawns"
            if i == 1
            else "",
        )
        for i in range(1, 5)
    ],
    Field("map", "Map", "key", note="moving to another map comes with the move tool"),
    Field("position_x", "x", "float", min=-20000, max=20000, unit="yards"),
    Field("position_y", "y", "float", min=-20000, max=20000, unit="yards"),
    Field("position_z", "z", "float", min=-20000, max=20000, unit="yards"),
    Field("orientation", "Orientation", "float", min=-12.57, max=12.57, unit="radians"),
    Field("spawntimesecsmin", "Shortest respawn", "number", min=0, max=UINT32, unit="seconds"),
    Field("spawntimesecsmax", "Longest respawn", "number", min=0, max=UINT32, unit="seconds"),
    Field("movement_type", "Movement", "select", options=MOVEMENT_TYPES),
    Field("wander_distance", "Wander radius", "float", min=0, max=1000, unit="yards"),
    Field("health_percent", "Health", "float", min=0, max=100, unit="%"),
    Field("mana_percent", "Mana", "float", min=0, max=100, unit="%"),
    Field("spawn_flags", "Spawn flags", "flags", bits=SPAWN_FLAGS),
    Field("visibility_mod", "Visibility modifier", "float", min=0, max=10000),
    Field(
        "ignored", "Turned off", "bool", note="ignored: alpha-core does not spawn it (content not in 0.5.3)"
    ),
]

ADDON = [
    Field(
        "display_id",
        "Model (this spawn only)",
        "reference",
        reference="creature_display",
        zero="the NPC type's",
    ),
    Field(
        "mount_display_id",
        "Mount",
        "reference",
        reference="creature_display",
        min=-1,
        max=INT16,
        zero="none",
        note="-1: the NPC type's mount; 0: none",
    ),
    Field(
        "equipment_id",
        "Holds (this spawn only)",
        "reference",
        reference="equipment",
        min=-1,
        max=2147483647,
        note="-1 or 0: the NPC type's set",
    ),
    Field("stand_state", "Pose", "select", options=STAND_STATES),
    Field(
        "sheath_state",
        "Weapons",
        "select",
        options=SHEATH_STATES,
        note="alpha-core swaps 0 and 1 for the weapon mode (app/spawns/creatures/equipment.py)",
    ),
    Field(
        "emote_state",
        "Keeps doing",
        "select",
        options=((0, "Nothing"),),
        note="the emotes the client plays as a state (detail.py fills the options from Emotes.dbc)",
    ),
    Field("auras", "Auras", "spells", note="spell ids, space-separated"),
]

EQUIPMENT = [
    Field(f"equipentry{i}", label, "reference", reference="item")
    for i, label in ((1, "Main hand"), (2, "Off hand"), (3, "Ranged"))
]

TEMPLATE = [
    Field("entry", "Entry", "key"),
    Field("name", "Name", "text", max_length=100),
    Field("subname", "Subtitle", "text", max_length=100),
    *[
        Field(
            f"display_id{i}",
            f"Model {i}",
            "reference",
            reference="creature_display",
            note="alpha-core picks one of the non-zero displays at random" if i == 1 else "",
        )
        for i in range(1, 5)
    ],
    Field("mount_display_id", "Mount", "reference", reference="creature_display", max=UINT16),
    Field("scale", "Scale", "float", min=0, max=100, note="0: the display's own scale"),
    Field("level_min", "Lowest level", "number", min=1, max=UINT8),
    Field("level_max", "Highest level", "number", min=1, max=UINT8),
    Field("faction", "Faction", "reference", reference="faction", max=UINT16),
    Field("rank", "Rank", "select", options=RANKS),
    Field("type", "Creature type", "select", options=CREATURE_TYPES),
    Field("type_flags", "Type flags", "flags", bits=TYPE_FLAGS),
    Field("beast_family", "Beast family", "select", options=FAMILIES),
    Field("unit_class", "Unit class", "select", options=UNIT_CLASSES),
    Field("npc_flags", "What it does", "flags", bits=NPC_FLAGS),
    Field("static_flags", "Behaviour flags", "flags", bits=STATIC_FLAGS),
    Field("unit_flags", "Unit flags", "flags", bits=UNIT_FLAGS),
    Field(
        "dynamic_flags",
        "Dynamic flags",
        "number",
        min=0,
        max=UINT32,
        note="sent as UNIT_DYNAMIC_FLAGS; alpha-core names no bits",
    ),
    Field("flags_extra", "Extra flags", "flags", bits=FLAGS_EXTRA),
    Field(
        "gossip_menu_id", "Gossip menu", "number", min=0, max=UINT24, note="gossip_menu has no names: an id"
    ),
    Field("speed_walk", "Walk speed", "float", min=0, max=100),
    Field("speed_run", "Run speed", "float", min=0, max=100),
    Field("detection_range", "Detection range", "float", min=0, max=1000, unit="yards"),
    Field("call_for_help_range", "Call for help range", "float", min=0, max=1000, unit="yards"),
    Field("leash_range", "Leash range", "float", min=0, max=10000, unit="yards"),
    Field("xp_multiplier", "XP multiplier", "float", min=0, max=1000),
    Field("health_multiplier", "Health multiplier", "float", min=0, max=1000),
    Field("mana_multiplier", "Mana multiplier", "float", min=0, max=1000),
    Field("armor_multiplier", "Armor multiplier", "float", min=0, max=1000),
    Field("damage_school", "Damage school", "select", options=SCHOOLS),
    Field("damage_multiplier", "Damage multiplier", "float", min=0, max=1000),
    Field("damage_variance", "Damage variance", "float", min=0, max=1),
    Field("base_attack_time", "Attack time", "number", min=0, max=UINT32, unit="ms"),
    Field("ranged_attack_time", "Ranged attack time", "number", min=0, max=UINT32, unit="ms"),
    *[
        Field(f"{school}_res", f"{school.capitalize()} resistance", "number", min=-INT16, max=INT16)
        for school in ("holy", "fire", "nature", "frost", "shadow", "arcane")
    ],
    Field("school_immune_mask", "School immunities", "flags", bits=SCHOOL_BITS),
    Field(
        "mechanic_immune_mask",
        "Mechanic immunities",
        "number",
        min=0,
        max=UINT32,
        note="a bitmask of spell mechanics; alpha-core's names are not certain for 0.5.3",
    ),
    *[Field(f"spell_id{i}", f"Spell {i}", "reference", reference="spell") for i in range(1, 5)],
    Field("spell_list_id", "Spell list", "reference", reference="creature_spells", max=UINT32),
    Field("pet_spell_list_id", "Pet spell list", "number", min=0, max=UINT24),
    Field("auras", "Auras", "spells", note="spell ids, space-separated"),
    Field("loot_id", "Loot", "reference", reference="creature_loot"),
    Field("pickpocket_loot_id", "Pickpocket loot", "reference", reference="pickpocketing_loot"),
    Field("skinning_loot_id", "Skinning loot", "reference", reference="skinning_loot"),
    Field("gold_min", "Least money dropped", "number", min=0, max=UINT24, unit="copper"),
    Field("gold_max", "Most money dropped", "number", min=0, max=UINT24, unit="copper"),
    Field("equipment_id", "Equipment set", "reference", reference="equipment", max=UINT24),
    Field("trainer_type", "Trainer type", "select", options=TRAINER_TYPES),
    Field("trainer_spell", "Trainer spell", "reference", reference="spell"),
    Field("trainer_class", "Trainer class", "select", options=CLASSES),
    Field("trainer_race", "Trainer race", "select", options=RACES),
    Field(
        "trainer_id", "Trainer list", "number", min=0, max=UINT24, note="an id (trainer tables have no names)"
    ),
    Field(
        "vendor_id", "Vendor list", "number", min=0, max=UINT24, note="an id (vendor tables have no names)"
    ),
    Field(
        "movement_type",
        "Movement type",
        "select",
        options=MOVEMENT_TYPES,
        note="the spawn's own movement type is what alpha-core uses",
    ),
    Field("inhabit_type", "Lives on or in", "select", options=INHABIT),
    Field("regeneration", "Regenerates", "flags", bits=REGENERATION),
    Field("civilian", "Civilian", "bool"),
    Field("racial_leader", "Racial leader", "bool"),
    Field("ai_name", "AI", "text", max_length=64),
    Field("script_name", "Script", "text", max_length=64),
]

FIELDS = {"spawn": SPAWN, "addon": ADDON, "equipment": EQUIPMENT, "template": TEMPLATE}
