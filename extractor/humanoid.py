#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Which geosets of a humanoid base model a display shows, and its hair texture.

    tables = HumanoidTables.load(game)
    geosets, warnings = tables.geosets(race, sex, hair_style, facial_hair, items)
    tables.hair_texture(race, sex, hair_style, hair_color) -> game texture name or ""

A humanoid base model (Character\\Human\\Male\\HumanMale.mdx, ...) holds
every variant as its own geoset: 0 the body, 1-99 hair styles (1 is the
bare scalp), then a hundred per section: 1xx beard, 2xx sideburns,
3xx moustache, 4xx gloves, 5xx boots, 7xx ears, 8xx sleeves, 9xx pants,
10xx doublet, 11xx pant doublet, 12xx tabard, 13xx robe (legs), 14xx loincloth.
Section s with value n shows geoset 100 * s + n.

This is a port of the 0.5.3 client's own logic (Common/ComponentCore/
CharacterCustomizationCore.cpp: CharGeosetInfo, CCharGeoset; Unit_C.cpp:
InitializeExtendedDisplay, InitializeNPCItems; ComponentCore.cpp:
HeadGeosetHideCharGeosets), including its tables. Defaults for what a
display does not set come from the same code: ears 2, gloves and boots 1,
the rest 1 or hidden. Items are the display's ten NPCItemDisplay slots
(ItemDisplayInfo ids), which change clothing geosets by priority and can
hide others; a helmet can hide hair, facial hair and ears.
"""

from dataclasses import dataclass, field

from libs.dbc.reader import DbcFile
from libs.dbc.tables import (
    ItemDisplayInfoRow,
    read_char_hair_geosets,
    read_char_texture_variations,
    read_character_facial_hair_styles,
    read_chr_race_flags,
    read_helmet_geoset_vis_data,
    read_item_display_info,
)
from libs.mpq.game_data import GameData

SECTIONS = 15
HAIR, BEARD, SIDEBURN, MOUSTACHE, EAR = 0, 1, 2, 3, 7
DEFAULT_GEOSETS = (0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 0, 1, 0, 0)  # s_defaultGeosets
DEFAULT_OFFSETS = (1, 1, 1, 1, 1, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0)  # g_defaultGeosetIDOffsets, s_baseGeosets
NPC_EAR = 2
GROUPS = 9  # clothing groups: gloves, boots, sleeves, pants, doublet, pant doublet, tabard, robe, loincloth
SECTION_OF_GROUP = (4, 5, 8, 9, 10, 11, 12, 13, 14)  # s_clothingGeosetRanges
NPC_SLOT_TYPES = (1, 3, 4, 5, 6, 7, 8, 9, 10, 19)  # g_NPCItemDisplayInvTypes: head .. tabard
FEET, LEGS = 8, 7
GROUPS_PER_ITEM = {  # g_geosetGroupsPerItem, by inventory type; -1 = none
    4: (2, 4, -1, -1),
    5: (2, 4, 7, 6),
    7: (5, 3, 7, 8),
    8: (1, -1, -1, -1),
    10: (0, -1, -1, -1),
    19: (6, -1, -1, -1),
    20: (2, 4, 7, -1),
}
ITEM_PRIORITIES = {5: {2: 10, 4: 10, 5: 10}, 20: {2: 11}}  # s_itemGeosetPriorities
OVERRIDE_PRIORITIES = {5: {4}, 20: {4}}  # s_overridePriorities
INVENTORY_DISABLES = {  # s_inventoryAndGeosetDisables: inventory type -> group -> groups (bits) to hide
    5: {6: 48, 7: 122},
    7: {7: 106},
    8: {1: 8},
    10: {0: 4},
    19: {6: 48},
    20: {6: 48, 7: 122},
}
GROUP_DISABLES = {7: 2}  # s_geosetGroupDisables: a robe turns boots back to their base
HELMET_SECTIONS = (HAIR, BEARD, SIDEBURN, MOUSTACHE, EAR)  # mask 0x8F
LEG_LOWER = 6  # index of the lower-leg region among ItemDisplayInfo's 8 textures (TCS_LEGLOWER - 2)
RACE_HAS_NO_BOOTS = 0x02
HAIR_SECTION = 6  # CharTextureVariationsV2 section of the hair texture


@dataclass
class _Clothing:
    """CharGeosetInfo: the item side of the clothing groups."""

    highest: list[int] = field(default_factory=lambda: [-1] * GROUPS)
    current: list[int] = field(default_factory=lambda: [1] * GROUPS)
    flags: list[int] = field(default_factory=lambda: [0] * GROUPS)  # 1 hide the group, 2 force its base

    def changed(self) -> bool:
        return self.current != [1] * GROUPS or any(self.flags)


@dataclass(frozen=True)
class HumanoidTables:
    hair: dict[
        tuple[int, int], list[int]
    ]  # (race, sex) -> signed geoset per hair style (negative: show scalp)
    facial: dict[tuple[int, int], list[tuple[int, int, int]]]  # -> (beard, sideburn, moustache) per style
    items: dict[int, ItemDisplayInfoRow]
    helmets: dict[int, tuple[tuple[int, ...], tuple[int, ...], tuple[int, ...]]]  # default, preferred, hide
    hair_textures: dict[tuple[int, int, int, int], str]  # (race, sex, style, colour) -> texture
    race_flags: dict[int, int]

    @classmethod
    def load(cls, game: GameData) -> HumanoidTables:
        def table(name: str) -> DbcFile:
            return DbcFile.parse(game.read(f"DBFilesClient\\{name}.dbc"))

        hair: dict[tuple[int, int], dict[int, int]] = {}
        for row in read_char_hair_geosets(table("CharHairGeosets")):
            hair.setdefault((row.race, row.sex), {})[row.variation] = (
                -row.geoset if row.show_scalp else row.geoset
            )
        facial: dict[tuple[int, int], dict[int, tuple[int, int, int]]] = {}
        for style in read_character_facial_hair_styles(table("CharacterFacialHairStyles")):
            entry = (style.beard + 1, style.sideburn + 1, style.moustache + 1)
            facial.setdefault((style.race, style.sex), {})[style.variation] = entry
        textures = {
            (row.race, row.sex, row.variation, row.color): row.texture
            for row in read_char_texture_variations(table("CharTextureVariationsV2"))
            if row.section == HAIR_SECTION and row.texture
        }
        return cls(
            hair={key: _dense(styles, 0) for key, styles in hair.items()},
            facial={key: _dense(styles, (1, 1, 1)) for key, styles in facial.items()},
            items={row.id: row for row in read_item_display_info(table("ItemDisplayInfo"))},
            helmets={
                row.id: (row.default_flags, row.preferred_flags, row.hide_flags)
                for row in read_helmet_geoset_vis_data(table("HelmetGeosetVisData"))
            },
            hair_textures=textures,
            race_flags=read_chr_race_flags(table("ChrRaces")),
        )

    def geosets(
        self, race: int, sex: int, hair_style: int, facial_hair: int, items: tuple[int, ...]
    ) -> tuple[list[int], list[str]]:
        """Sorted geoset ids to show, and warnings (unknown item displays)."""
        current = [0] * SECTIONS
        beard, sideburn, moustache = self._facial(race, sex, facial_hair)
        for section, value in ((BEARD, beard), (SIDEBURN, sideburn), (MOUSTACHE, moustache), (EAR, NPC_EAR)):
            _show(current, section, value)
        for section in SECTION_OF_GROUP:
            _show(current, section, DEFAULT_OFFSETS[section])
        for section in SECTION_OF_GROUP:  # ClearGeosets
            _show(current, section, 0)
        hair = self._hair(race, sex, hair_style)
        _show(current, HAIR, abs(hair))
        preferred = [0] * SECTIONS
        preferred[HAIR], preferred[BEARD], preferred[SIDEBURN], preferred[MOUSTACHE] = (
            abs(hair),
            beard,
            sideburn,
            moustache,
        )
        preferred[EAR] = NPC_EAR
        warnings = self._apply_items(current, preferred, race, items)
        visible = {0} | {100 * section + value for section, value in enumerate(current) if value}
        if hair < 0:
            visible.add(1)  # the scalp
        return sorted(visible), warnings

    def hair_texture(self, race: int, sex: int, hair_style: int, hair_color: int) -> str:
        return self.hair_textures.get((race, sex, hair_style, hair_color), "")

    # --- the parts of the port ------------------------------------------------

    def _hair(self, race: int, sex: int, style: int) -> int:
        styles = self.hair.get((race, sex), [])
        return styles[style % len(styles)] if styles else 0

    def _facial(self, race: int, sex: int, style: int) -> tuple[int, int, int]:
        styles = self.facial.get((race, sex), [])
        return (
            styles[style % len(styles)]
            if styles
            else (DEFAULT_OFFSETS[1], DEFAULT_OFFSETS[2], DEFAULT_OFFSETS[3])
        )

    def _apply_items(
        self, current: list[int], preferred: list[int], race: int, items: tuple[int, ...]
    ) -> list[str]:
        """InitializeNPCItems, then CommitWorkingGeosetInfo."""
        warnings = []
        clothing = _Clothing()
        for slot, display in enumerate(items):
            if not display:
                continue
            item = self.items.get(display)
            if item is None:
                warnings.append(f"item display {display} does not exist")
                continue
            self._wear(clothing, item, NPC_SLOT_TYPES[slot], race)
            if slot == 0:
                self._hide_under_helmet(current, preferred, item, race)
        if clothing.changed():
            for group, section in enumerate(SECTION_OF_GROUP):
                if clothing.flags[group] & 1:
                    current[section] = 0
                else:
                    _show(current, section, 1 if clothing.flags[group] & 2 else clothing.current[group])
        return warnings

    def _wear(self, clothing: _Clothing, item: ItemDisplayInfoRow, inventory_type: int, race: int) -> None:
        """CharGeosetInfo::UpdateGeosetDisplay.

        Take the item's geosets, hide pants under a lower-leg texture, then apply the disables.
        """
        if self.race_flags.get(race, 0) & RACE_HAS_NO_BOOTS and inventory_type == FEET:
            return
        _take_geosets(clothing, item, inventory_type)
        leg_lower = bool(item.textures[LEG_LOWER])
        if inventory_type == FEET and leg_lower:
            clothing.flags[3] |= 1
        elif inventory_type == LEGS and not clothing.flags[3] and leg_lower:
            clothing.flags[3] |= 1
        _apply_disables(clothing, inventory_type)

    def _hide_under_helmet(
        self, current: list[int], preferred: list[int], item: ItemDisplayInfoRow, race: int
    ) -> None:
        """HeadGeosetHideCharGeosets."""
        helmet = self.helmets.get(item.helmet_geoset_vis)
        if helmet is None:
            return
        default_flags, preferred_flags, _hide = helmet
        for section in HELMET_SECTIONS:
            flag = 1 << section
            current[section] = 0
            if not default_flags[race] & flag and preferred[section]:
                if preferred_flags[race] & flag:
                    current[section] = preferred[section]
            else:
                current[section] = DEFAULT_OFFSETS[section]


def _take_geosets(clothing: _Clothing, item: ItemDisplayInfoRow, inventory_type: int) -> None:
    for index, group in enumerate(GROUPS_PER_ITEM.get(inventory_type, ())):
        if group < 0:
            continue
        geoset = item.geoset_groups[index]
        priority = ITEM_PRIORITIES.get(inventory_type, {}).get(group, 0)
        if priority >= clothing.highest[group]:
            clothing.highest[group] = priority
            if geoset or group in OVERRIDE_PRIORITIES.get(inventory_type, set()):
                clothing.current[group] = geoset + 1


def _apply_disables(clothing: _Clothing, inventory_type: int) -> None:
    for group in range(GROUPS):
        if clothing.current[group] <= 1:
            continue
        for target in _bits(GROUP_DISABLES.get(group, 0)):
            clothing.flags[target] |= 2
        disables = INVENTORY_DISABLES.get(inventory_type, {}).get(group, 0)
        if 5 <= group <= 7:
            disables |= 1 << FEET
        for target in _bits(disables):
            clothing.flags[target] |= 1


def _show(current: list[int], section: int, value: int) -> None:
    """CCharGeoset::ShowGeosetSection's bookkeeping: 0 means the section's default."""
    current[section] = value if value else int(not DEFAULT_GEOSETS[section])


def _bits(mask: int) -> list[int]:
    return [bit for bit in range(GROUPS) if mask & (1 << bit)]


def _dense[T](by_variation: dict[int, T], filler: T) -> list[T]:
    """Variations 0..max as a list, as the client sizes its arrays."""
    if not by_variation:
        return []
    return [by_variation.get(index, filler) for index in range(max(by_variation) + 1)]
