#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Typed rows for the 0.5.3 DBC tables the editor reads from the client.

    read_map(dbc) -> list[MapRow]
    read_creature_model_data(dbc) -> list[CreatureModelDataRow]
    read_creature_display_info(dbc) -> list[CreatureDisplayInfoRow]
    read_creature_display_info_extra(dbc) -> list[CreatureDisplayInfoExtraRow]
    read_gameobject_display_info(dbc) -> list[GameObjectDisplayInfoRow]
    read_char_hair_geosets / read_character_facial_hair_styles / read_item_display_info /
    read_helmet_geoset_vis_data / read_char_texture_variations / read_chr_race_flags
                                                    what humanoid geosets and hair depend on
    read_emotes(dbc) -> list[EmoteRow], read_emote_anims(dbc) -> list[EmoteAnimRow]
                                                    an emote state's animation (Unit_C.cpp GetEmoteAnimation)

Field orders for the character tables follow the 0.5.3 client's own
record definitions (DB/DBClient/AutoCode in its source), checked against
the record sizes here.

Each table checks the client's exact field count and record size first, so
a different client build fails loudly instead of being misread. Only
fields verified against the 0.5.3 files are named; the rest are left out
rather than guessed.

Map and the display tables are also in alpha_dbc (same rows), but the
extractor runs without a database and resolves them into file paths.
CreatureModelData is not in alpha_dbc at all.
"""

from dataclasses import dataclass

from libs.dbc.reader import DbcError, DbcFile


@dataclass(frozen=True, slots=True)
class MapRow:
    id: int
    directory: str  # World\Maps\<directory>\<directory>.wdt
    pvp: int
    is_in_map: int
    name: str  # enUS


@dataclass(frozen=True, slots=True)
class CreatureModelDataRow:
    id: int  # CreatureDisplayInfo.ModelID points here
    flags: int
    model_path: str  # e.g. Creature\Kobold\Kobold.mdx
    size_class: int
    model_scale: float
    blood_id: int


def read_map(dbc: DbcFile) -> list[MapRow]:
    require_shape(dbc, "Map", field_count=13, record_size=52)
    return [
        MapRow(
            id=dbc.uint32(row, 0),
            directory=dbc.string(row, 1),
            pvp=dbc.uint32(row, 2),
            is_in_map=dbc.uint32(row, 3),
            name=dbc.string(row, 4),
        )
        for row in range(dbc.record_count)
    ]


@dataclass(frozen=True, slots=True)
class CreatureDisplayInfoRow:
    id: int
    model_id: int  # CreatureModelData
    sound_id: int
    extra_id: int  # CreatureDisplayInfoExtra; 0 for non-humanoids
    scale: float
    alpha: int
    texture_variations: tuple[str, str, str]  # file names in the model's directory, or ""
    blood_id: int


@dataclass(frozen=True, slots=True)
class CreatureDisplayInfoExtraRow:
    id: int
    race: int
    gender: int
    skin: int
    face: int
    hair_style: int
    hair_color: int
    facial_hair: int
    items: tuple[int, ...]  # 10 NPC item displays
    bake_name: str  # file name in textures\BakedNpcTextures\, or ""


@dataclass(frozen=True, slots=True)
class GameObjectDisplayInfoRow:
    id: int
    model_path: str
    sounds: tuple[int, ...]  # 10


def read_creature_display_info(dbc: DbcFile) -> list[CreatureDisplayInfoRow]:
    require_shape(dbc, "CreatureDisplayInfo", field_count=10, record_size=40)
    return [
        CreatureDisplayInfoRow(
            id=dbc.uint32(row, 0),
            model_id=dbc.uint32(row, 1),
            sound_id=dbc.uint32(row, 2),
            extra_id=dbc.uint32(row, 3),
            scale=dbc.float32(row, 4),
            alpha=dbc.uint32(row, 5),
            texture_variations=(dbc.string(row, 6), dbc.string(row, 7), dbc.string(row, 8)),
            blood_id=dbc.uint32(row, 9),
        )
        for row in range(dbc.record_count)
    ]


def read_creature_display_info_extra(dbc: DbcFile) -> list[CreatureDisplayInfoExtraRow]:
    require_shape(dbc, "CreatureDisplayInfoExtra", field_count=19, record_size=76)
    return [
        CreatureDisplayInfoExtraRow(
            id=dbc.uint32(row, 0),
            race=dbc.uint32(row, 1),
            gender=dbc.uint32(row, 2),
            skin=dbc.uint32(row, 3),
            face=dbc.uint32(row, 4),
            hair_style=dbc.uint32(row, 5),
            hair_color=dbc.uint32(row, 6),
            facial_hair=dbc.uint32(row, 7),
            items=tuple(dbc.uint32(row, field) for field in range(8, 18)),
            bake_name=dbc.string(row, 18),
        )
        for row in range(dbc.record_count)
    ]


def read_gameobject_display_info(dbc: DbcFile) -> list[GameObjectDisplayInfoRow]:
    require_shape(dbc, "GameObjectDisplayInfo", field_count=12, record_size=48)
    return [
        GameObjectDisplayInfoRow(
            id=dbc.uint32(row, 0),
            model_path=dbc.string(row, 1),
            sounds=tuple(dbc.uint32(row, field) for field in range(2, 12)),
        )
        for row in range(dbc.record_count)
    ]


@dataclass(frozen=True, slots=True)
class CharHairGeosetRow:
    race: int
    sex: int
    variation: int  # hair style
    geoset: int
    show_scalp: bool


@dataclass(frozen=True, slots=True)
class FacialHairStyleRow:
    race: int
    sex: int
    variation: int  # facial hair style
    beard: int
    moustache: int
    sideburn: int


@dataclass(frozen=True, slots=True)
class ItemDisplayInfoRow:
    id: int
    models: tuple[str, str]
    model_textures: tuple[str, str]
    geoset_groups: tuple[int, int, int, int]
    flags: int
    helmet_geoset_vis: int
    textures: tuple[str, ...]  # 8 texture regions: upper arm, lower arm, hand, upper torso, lower torso,
    #                           upper leg, lower leg, foot


@dataclass(frozen=True, slots=True)
class HelmetGeosetVisRow:
    id: int
    default_flags: tuple[int, ...]  # 32, indexed by race
    preferred_flags: tuple[int, ...]
    hide_flags: tuple[int, ...]


@dataclass(frozen=True, slots=True)
class CharTextureVariationRow:
    race: int
    sex: int
    section: int  # 0 skin ... 6 hair, 7 / 8 scalp, 9 / 10 facial hair
    variation: int
    color: int
    is_npc: bool
    texture: str


def read_char_hair_geosets(dbc: DbcFile) -> list[CharHairGeosetRow]:
    require_shape(dbc, "CharHairGeosets", field_count=6, record_size=24)
    return [
        CharHairGeosetRow(
            race=dbc.uint32(row, 1),
            sex=dbc.uint32(row, 2),
            variation=dbc.uint32(row, 3),
            geoset=dbc.uint32(row, 4),
            show_scalp=bool(dbc.uint32(row, 5)),
        )
        for row in range(dbc.record_count)
    ]


def read_character_facial_hair_styles(dbc: DbcFile) -> list[FacialHairStyleRow]:
    require_shape(dbc, "CharacterFacialHairStyles", field_count=6, record_size=24)
    return [
        FacialHairStyleRow(
            race=dbc.uint32(row, 0),
            sex=dbc.uint32(row, 1),
            variation=dbc.uint32(row, 2),
            beard=dbc.uint32(row, 3),
            moustache=dbc.uint32(row, 4),
            sideburn=dbc.uint32(row, 5),
        )
        for row in range(dbc.record_count)
    ]


def read_item_display_info(dbc: DbcFile) -> list[ItemDisplayInfoRow]:
    require_shape(dbc, "ItemDisplayInfo", field_count=25, record_size=100)
    return [
        ItemDisplayInfoRow(
            id=dbc.uint32(row, 0),
            models=(dbc.string(row, 1), dbc.string(row, 2)),
            model_textures=(dbc.string(row, 3), dbc.string(row, 4)),
            geoset_groups=(dbc.uint32(row, 7), dbc.uint32(row, 8), dbc.uint32(row, 9), dbc.uint32(row, 10)),
            flags=dbc.uint32(row, 11),
            helmet_geoset_vis=dbc.uint32(row, 15),
            textures=tuple(dbc.string(row, field) for field in range(16, 24)),
        )
        for row in range(dbc.record_count)
    ]


def read_helmet_geoset_vis_data(dbc: DbcFile) -> list[HelmetGeosetVisRow]:
    require_shape(dbc, "HelmetGeosetVisData", field_count=97, record_size=388)
    return [
        HelmetGeosetVisRow(
            id=dbc.uint32(row, 0),
            default_flags=tuple(dbc.uint32(row, 1 + race) for race in range(32)),
            preferred_flags=tuple(dbc.uint32(row, 33 + race) for race in range(32)),
            hide_flags=tuple(dbc.uint32(row, 65 + race) for race in range(32)),
        )
        for row in range(dbc.record_count)
    ]


def read_char_texture_variations(dbc: DbcFile) -> list[CharTextureVariationRow]:
    require_shape(dbc, "CharTextureVariationsV2", field_count=8, record_size=32)
    return [
        CharTextureVariationRow(
            race=dbc.uint32(row, 1),
            sex=dbc.uint32(row, 2),
            section=dbc.uint32(row, 3),
            variation=dbc.uint32(row, 4),
            color=dbc.uint32(row, 5),
            is_npc=bool(dbc.uint32(row, 6)),
            texture=dbc.string(row, 7),
        )
        for row in range(dbc.record_count)
    ]


def read_chr_race_flags(dbc: DbcFile) -> dict[int, int]:
    """ChrRaces id -> flags (0x02: the race shows no boots)."""
    require_shape(dbc, "ChrRaces", field_count=25, record_size=100)
    return {dbc.uint32(row, 0): dbc.uint32(row, 1) for row in range(dbc.record_count)}


def read_creature_model_data(dbc: DbcFile) -> list[CreatureModelDataRow]:
    require_shape(dbc, "CreatureModelData", field_count=14, record_size=56)
    return [
        CreatureModelDataRow(
            id=dbc.uint32(row, 0),
            flags=dbc.uint32(row, 1),
            model_path=dbc.string(row, 2),
            size_class=dbc.uint32(row, 3),
            model_scale=dbc.float32(row, 4),
            blood_id=dbc.uint32(row, 5),
        )
        for row in range(dbc.record_count)
    ]


@dataclass(frozen=True, slots=True)
class EmoteRow:
    id: int
    anim_id: int  # EmoteAnims id, 0: none
    flags: int  # EmoteFlags; 0x2: the client never plays it as an emote state (Unit_C.cpp PlayEmoteAnimation)


@dataclass(frozen=True, slots=True)
class EmoteAnimRow:
    id: int
    name: str  # the animation's name (Object_C.cpp g_animationNames), matched to the model's sequences


def read_emotes(dbc: DbcFile) -> list[EmoteRow]:
    require_shape(dbc, "Emotes", field_count=5, record_size=20)
    return [
        EmoteRow(id=dbc.uint32(row, 0), anim_id=dbc.uint32(row, 1), flags=dbc.uint32(row, 2))
        for row in range(dbc.record_count)
    ]


def read_emote_anims(dbc: DbcFile) -> list[EmoteAnimRow]:
    require_shape(dbc, "EmoteAnims", field_count=3, record_size=12)
    return [EmoteAnimRow(id=dbc.uint32(row, 0), name=dbc.string(row, 2)) for row in range(dbc.record_count)]


def require_shape(dbc: DbcFile, table: str, field_count: int, record_size: int) -> None:
    if dbc.field_count != field_count or dbc.record_size != record_size:
        raise DbcError(
            f"{table}: expected {field_count} fields / {record_size} bytes per record, "
            f"got {dbc.field_count} / {dbc.record_size} (different client build?)"
        )
