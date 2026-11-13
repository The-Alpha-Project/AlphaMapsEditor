#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The owners the spawn routes need, built once by bootstrap()."""

from dataclasses import dataclass

from app.lookups.owner import LookupOwner
from app.spawns.creatures.owner import CreatureSpawns
from app.spawns.gameobjects.owner import GameObjectSpawns


@dataclass(frozen=True)
class SpawnServices:
    creatures: CreatureSpawns
    gameobjects: GameObjectSpawns
    lookups: LookupOwner
