#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The owners the spawn routes need, built once by bootstrap()."""

from dataclasses import dataclass

from app.factions.owner import FactionOwner
from app.lookups.owner import LookupOwner
from app.quests.owner import QuestTemplates
from app.references.owner import ReferenceOwner
from app.spawns.creatures.addons import CreatureAddons
from app.spawns.creatures.equipment import CreatureEquipment
from app.spawns.creatures.movement import CreatureMovement
from app.spawns.creatures.owner import CreatureSpawns
from app.spawns.creatures.paths import CreaturePaths, CreatureTemplatePaths
from app.spawns.creatures.quest_links import CreatureQuestLinks
from app.spawns.creatures.templates import CreatureTemplates
from app.spawns.creatures.waypoint_scripts import WaypointScripts
from app.spawns.gameobjects.owner import GameObjectSpawns
from app.spawns.gameobjects.templates import GameObjectTemplates


@dataclass(frozen=True)
class SpawnServices:
    creatures: CreatureSpawns
    equipment: CreatureEquipment
    gameobjects: GameObjectSpawns
    gameobject_templates: GameObjectTemplates
    references: ReferenceOwner
    lookups: LookupOwner
    movement: CreatureMovement
    factions: FactionOwner
    creature_templates: CreatureTemplates
    creature_addons: CreatureAddons
    creature_quests: CreatureQuestLinks
    creature_paths: CreaturePaths
    creature_template_paths: CreatureTemplatePaths
    waypoint_scripts: WaypointScripts
    quests: QuestTemplates
