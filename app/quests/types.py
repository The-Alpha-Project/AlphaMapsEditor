#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""What a quest's visibility and reward columns mean (alpha_world.quest_template), as alpha-core reads them
(QuestManager.check_quest_requirements, update_dialog_display_status, ActiveQuest.reward_*,
Formulas.quest_xp_reward; docs/EDIT_UI_PROPOSAL.md section 4). Only these are edited: titles, texts,
objectives, start items, scripts and the rest of quest design are out of scope. No database.

    SHOWN, SHOWN_MORE, REWARDS, REWARDS_MORE    [Field] in the panel's order (creatures/types.py Field)
    QUEST = all of them                          the columns the quest owner edits
"""

from app.spawns.creatures.types import UINT32, Field

UINT8, UINT16, UINT24 = 255, 65535, 16777215
INT24 = 8388607

# 0.5.3's races and classes as bits (ChrRaces.dbc, ChrClasses.dbc: bit = 1 << (id - 1)); 0 means every one
RACES = (
    (1, "Human"),
    (2, "Orc"),
    (4, "Dwarf"),
    (8, "Night Elf"),
    (16, "Undead"),
    (32, "Tauren"),
    (64, "Gnome"),
    (128, "Troll"),
)
CLASSES = (
    (1, "Warrior"),
    (2, "Paladin"),
    (4, "Hunter"),
    (8, "Rogue"),
    (16, "Priest"),
    (64, "Shaman"),
    (128, "Mage"),
    (256, "Warlock"),
    (1024, "Druid"),
)
METHODS = ((2, "Normal"), (1, "Turned off"), (0, "Completes at once"))
SPECIAL_FLAGS = ((1, "Repeatable"),)
QUEST_FLAGS = ((0x2, "Party accept"), (0x8, "Can be shared"))

SHOWN = [
    Field(
        "MinLevel",
        "From level",
        "number",
        max=UINT8,
        note="not offered below it; a grey ! from 4 levels below",
    ),
    Field(
        "QuestLevel",
        "Quest level",
        "number",
        max=UINT8,
        note="a yellow ! up to 7 levels above; trivial beyond",
    ),
    Field(
        "PrevQuestId",
        "After quest",
        "reference",
        reference="quest",
        min=-INT24,
        max=INT24,
        note="above 0: that quest done (rewarded); below 0: that quest in the log",
    ),
    Field("RequiredRaces", "Races", "flags", bits=RACES, max=UINT16, note="none ticked: every race"),
    Field("RequiredClasses", "Classes", "flags", bits=CLASSES, max=UINT16, note="none ticked: every class"),
    Field(
        "SpecialFlags",
        "Repeatable",
        "flags",
        bits=SPECIAL_FLAGS,
        max=UINT8,
        note="taken again after the reward",
    ),
]
SHOWN_MORE = [
    Field("RequiredSkill", "Skill needed", "number", max=UINT16, note="a SkillLine id; 0: none"),
    Field("RequiredSkillValue", "Skill at least", "number", max=UINT16),
    Field(
        "RequiredCondition",
        "Condition",
        "number",
        max=UINT24,
        note="a conditions entry that must hold; 0: none",
    ),
    Field(
        "ExclusiveGroup",
        "Only one of a group",
        "number",
        min=-INT24,
        max=INT24,
        note="above 0: one of the group blocks the rest; below 0: all of the group first",
    ),
    Field(
        "NextQuestId",
        "Unlocks",
        "reference",
        reference="quest",
        min=-INT24,
        max=INT24,
        note="gives the other quest this one as its prerequisite",
    ),
    Field(
        "NextQuestInChain",
        "Next in chain",
        "reference",
        reference="quest",
        max=UINT24,
        note="offered right after the reward",
    ),
    Field("LimitTime", "Time limit", "number", max=UINT32, unit="seconds", note="0: none"),
    Field("Method", "Quest state", "select", options=METHODS),
    Field(
        "QuestFlags", "Flags", "flags", bits=QUEST_FLAGS, max=UINT16, note="alpha-core reads only these two"
    ),
]
REWARDS = [
    Field(
        "RewOrReqMoney",
        "Money",
        "number",
        min=-2147483647,
        max=2147483647,
        unit="copper",
        note="paid at hand-in; negative: a fee the player pays",
    ),
    Field("RewXP", "Experience", "number", max=UINT24, note="full up to quest level +5, then less"),
    *[
        f
        for i in range(1, 5)
        for f in (
            Field(f"RewItemId{i}", f"Always gets {i}", "reference", reference="item", max=UINT24),
            Field(f"RewItemCount{i}", f"Always gets {i}: how many", "number", max=UINT16),
        )
    ],
    *[
        f
        for i in range(1, 7)
        for f in (
            Field(f"RewChoiceItemId{i}", f"Chooses one of {i}", "reference", reference="item", max=UINT24),
            Field(f"RewChoiceItemCount{i}", f"Chooses one of {i}: how many", "number", max=UINT16),
        )
    ],
]
REWARDS_MORE = [
    *[
        f
        for i in range(1, 6)
        for f in (
            Field(
                f"RewRepFaction{i}",
                f"Reputation {i}: faction",
                "number",
                max=UINT16,
                note="a Faction.dbc id; alpha-core gives it, the 0.5.3 client does not show it",
            ),
            Field(f"RewRepValue{i}", f"Reputation {i}: amount", "number", min=-INT24, max=INT24),
        )
    ],
    Field(
        "RewSpellCast",
        "Spell cast at hand-in",
        "reference",
        reference="spell",
        max=UINT24,
        note="the quest giver casts it on the player",
    ),
]
QUEST = [*SHOWN, *SHOWN_MORE, *REWARDS, *REWARDS_MORE]
