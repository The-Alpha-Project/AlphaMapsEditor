#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The NPC column table (app/spawns/creatures/types.py): every field has a known widget and what it needs."""

from app.references.owner import KINDS
from app.spawns.creatures.types import FIELDS, field_document

WIDGETS = {"number", "float", "text", "bool", "select", "flags", "reference", "spells", "key"}


def test_every_field_is_complete() -> None:
    for table, fields in FIELDS.items():
        columns = [f.column for f in fields]
        assert len(columns) == len(set(columns)), table
        for f in fields:
            assert f.widget in WIDGETS, (table, f.column)
            if f.widget == "select":
                assert f.options, (table, f.column)
            if f.widget == "flags":
                assert f.bits and all(bit & (bit - 1) == 0 for bit, _ in f.bits), (table, f.column)
            if f.widget == "reference":
                assert f.reference in KINDS, (table, f.column, f.reference)
            document = field_document(f)
            assert document["column"] == f.column and isinstance(document["options"], list)


def test_template_covers_alpha_core_columns() -> None:
    """alpha-core's creature_template columns (etc/databases/world/world.sql, checked 2026-11-17)."""
    expected = """
        entry display_id1 display_id2 display_id3 display_id4 mount_display_id name subname static_flags
        gossip_menu_id level_min level_max faction npc_flags speed_walk speed_run scale
        detection_range call_for_help_range leash_range rank xp_multiplier damage_school
        damage_variance damage_multiplier health_multiplier mana_multiplier armor_multiplier
        base_attack_time ranged_attack_time unit_class unit_flags dynamic_flags beast_family
        trainer_type trainer_spell trainer_class trainer_race type type_flags loot_id
        pickpocket_loot_id skinning_loot_id holy_res fire_res nature_res frost_res shadow_res
        arcane_res spell_id1 spell_id2 spell_id3 spell_id4 spell_list_id pet_spell_list_id auras
        gold_min gold_max ai_name movement_type inhabit_type civilian racial_leader regeneration
        equipment_id trainer_id vendor_id mechanic_immune_mask school_immune_mask flags_extra
        script_name
    """.split()
    assert sorted(f.column for f in FIELDS["template"]) == sorted(expected)
    spawn = """spawn_id spawn_entry1 spawn_entry2 spawn_entry3 spawn_entry4 map position_x position_y
    position_z orientation spawntimesecsmin spawntimesecsmax wander_distance health_percent mana_percent
    movement_type spawn_flags visibility_mod ignored""".split()
    assert sorted(f.column for f in FIELDS["spawn"]) == sorted(spawn)
    addon = "display_id mount_display_id equipment_id stand_state sheath_state emote_state auras".split()
    assert sorted(f.column for f in FIELDS["addon"]) == sorted(addon)


def test_field_owner_checks_values_by_widget() -> None:
    import pytest

    from app.edits.field_owner import FieldEditRefused
    from app.spawns.creatures.addons import CreatureAddons
    from app.spawns.creatures.owner import CreatureSpawns
    from app.spawns.creatures.templates import CreatureTemplates

    template = CreatureTemplates.__new__(CreatureTemplates)
    spawns = CreatureSpawns.__new__(CreatureSpawns)
    addons = CreatureAddons.__new__(CreatureAddons)
    assert template.edit_value("scale", 2) == 2.0
    assert template.edit_value("name", "Remy") == "Remy"
    assert template.edit_value("civilian", True) == 1
    assert template.edit_value("rank", 3) == 3
    assert template.edit_value("auras", " 1 22  ") == "1 22"
    assert template.edit_value("auras", "") is None
    assert addons.edit_value("mount_display_id", -1) == -1
    assert spawns.edit_value("orientation", 6.2) == 6.2
    for owner, column, value in (
        (template, "entry", 5),  # a key
        (template, "rank", 9),  # not an option
        (template, "level_min", 0),  # below its minimum
        (template, "level_min", 2.5),  # not whole
        (template, "name", "x" * 101),  # too long
        (template, "auras", "1 x"),  # not spell ids
        (spawns, "map", 1),  # a key
        (spawns, "health_percent", 150),  # out of range
        (addons, "mount_display_id", -2),  # below -1
        (template, "no_such_column", 1),
    ):
        with pytest.raises(FieldEditRefused):
            owner.edit_value(column, value)
    assert addons.EDIT_DEFAULTS is not None and addons.EDIT_DEFAULTS["sheath_state"] == 1
