#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""bootstrap(): build every long-lived object and run the startup checks.

Startup order (docs/AlphaMapsEdit_PROMPT.md, section 5):
  1. .env has already been read by load_config().
  2. Check the connection to MariaDB.
  3./4. Create the settings database if missing; apply new migrations.
  5. Check alpha-core's databases. If missing, keep running in
     "waiting for alpha-core" mode; the monitor re-checks on a timer.
  6. Check that cache/ is extracted.
  7. Warm the OS page cache with cache/ in the background when cache.warm_on_start is on.

Nothing here fails the start if the database is down: the app comes up,
shows the problem on the status page and keeps retrying.
"""

import logging
from dataclasses import dataclass

import app.spawns.gameobjects.quest_links as quest_links
import app.spawns.gameobjects.templates as templates_module
from app.areas.owner import AreaOwner
from app.cache.warmer import CacheWarmer
from app.config import AppConfig
from app.database.pool import ConnectionPool
from app.edits.service import EditOwner, EditService
from app.events.hub import EventHub
from app.factions.owner import FactionOwner
from app.locations.owner import LocationOwner
from app.lookups.owner import LookupOwner
from app.quests.owner import QuestTemplates
from app.references.owner import ReferenceOwner
from app.search.owner import SearchOwner
from app.settings.owner import SettingsOwner
from app.settings.watcher import SettingsVersionWatcher
from app.spawns.creatures.addons import CreatureAddons
from app.spawns.creatures.equipment import CreatureEquipment
from app.spawns.creatures.movement import CreatureMovement
from app.spawns.creatures.owner import CreatureSpawns
from app.spawns.creatures.paths import CreaturePaths, CreatureTemplatePaths
from app.spawns.creatures.quest_links import CreatureQuestLinks
from app.spawns.creatures.templates import CreatureTemplates
from app.spawns.creatures.waypoint_scripts import WaypointScripts
from app.spawns.gameobjects.owner import EDIT_OWNER, GameObjectSpawns
from app.spawns.gameobjects.quest_links import GameObjectQuestLinks
from app.spawns.gameobjects.templates import GameObjectTemplates
from app.spawns.services import SpawnServices
from app.status.board import StatusBoard
from app.status.monitor import StatusMonitor
from app.wowhead.owner import WowheadReferences

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Services:
    """Everything the routes need. Built once per process."""

    config: AppConfig
    hub: EventHub
    settings: SettingsOwner
    status_board: StatusBoard
    status_monitor: StatusMonitor
    settings_watcher: SettingsVersionWatcher
    spawns: SpawnServices
    locations: LocationOwner
    areas: AreaOwner
    search: SearchOwner
    edits: EditService
    wowhead: WowheadReferences


def bootstrap(config: AppConfig) -> Services:
    hub = EventHub()

    # One pool without a default database (server checks, migrations, alpha-core
    # lookups by schema name) and one bound to the settings database.
    server_pool = ConnectionPool(config.database, database=None, max_size=4)
    settings_pool = ConnectionPool(config.database, database=config.database.settings_database)

    settings = SettingsOwner(settings_pool)
    status_board = StatusBoard(hub)
    status_monitor = StatusMonitor(config, server_pool, settings, status_board)
    settings_watcher = SettingsVersionWatcher(settings, hub)
    # Spawns are read from alpha-core's world database by schema name, on their own pool.
    alpha_pool = ConnectionPool(config.database, database=None, max_size=8)
    gameobjects = GameObjectSpawns(alpha_pool, settings)
    gameobject_templates = GameObjectTemplates(alpha_pool, settings)
    lookups = LookupOwner(config.cache_dir)
    references = ReferenceOwner(alpha_pool, settings, lookups)
    spawns = SpawnServices(
        creatures=CreatureSpawns(alpha_pool, settings),
        equipment=CreatureEquipment(alpha_pool, settings),
        gameobjects=gameobjects,
        gameobject_templates=gameobject_templates,
        references=references,
        lookups=lookups,
        movement=CreatureMovement(alpha_pool, settings),
        factions=FactionOwner(alpha_pool, settings),
        creature_templates=CreatureTemplates(alpha_pool, settings),
        creature_addons=CreatureAddons(alpha_pool, settings),
        creature_quests=CreatureQuestLinks(alpha_pool, settings),
        creature_paths=CreaturePaths(settings),
        creature_template_paths=CreatureTemplatePaths(alpha_pool, settings),
        waypoint_scripts=WaypointScripts(alpha_pool, settings),
        quests=QuestTemplates(alpha_pool, settings, references),
    )
    locations = LocationOwner(alpha_pool, settings)
    areas = AreaOwner(alpha_pool, settings, config.cache_dir)
    search = SearchOwner(alpha_pool, settings, spawns.creatures, gameobjects, locations)
    # Saving edits (step 4.3): the one way in for writing alpha-core's data, with the change log in our
    # database on the same server, on its own pool (one transaction per save).
    edits_pool = ConnectionPool(config.database, database=None, max_size=2)
    owners: dict[str, EditOwner] = {
        EDIT_OWNER: gameobjects,
        templates_module.EDIT_OWNER: gameobject_templates,
        quest_links.EDIT_OWNER: GameObjectQuestLinks(settings),
        # NPCs (NPC step B): each table by its one owner, through app/edits/field_owner.py
        spawns.creatures.EDIT_OWNER: spawns.creatures,
        spawns.creature_templates.EDIT_OWNER: spawns.creature_templates,
        spawns.creature_addons.EDIT_OWNER: spawns.creature_addons,
        spawns.equipment.EDIT_OWNER: spawns.equipment,
        spawns.creature_quests.EDIT_OWNER: spawns.creature_quests,
        # waypoint paths (step 4, path nodes): a spawn's own, an entry's shared one
        spawns.creature_paths.EDIT_OWNER: spawns.creature_paths,
        spawns.creature_template_paths.EDIT_OWNER: spawns.creature_template_paths,
        # quests (the edit UI pass, step 5): visibility and rewards only
        spawns.quests.EDIT_OWNER: spawns.quests,
    }
    edits = EditService(edits_pool, config.database.settings_database, owners, hub)

    # Steps 2-6 once, synchronously, so the first page load already has a status.
    status_monitor.check_once()
    settings_watcher.poll_once()
    mode = status_board.current()[1].mode
    log.info("startup checks done, mode: %s", mode)

    try:
        edits.publish_latest()
    except (
        Exception
    ):  # the log tables come with the settings migrations; a page then starts from its first event
        log.warning("edits: could not read the newest batch", exc_info=True)

    status_monitor.start()
    settings_watcher.start()
    CacheWarmer(config.cache_dir, settings).start()

    return Services(
        config=config,
        hub=hub,
        settings=settings,
        status_board=status_board,
        status_monitor=status_monitor,
        settings_watcher=settings_watcher,
        spawns=spawns,
        locations=locations,
        areas=areas,
        search=search,
        edits=edits,
        wowhead=WowheadReferences(settings_pool, alpha_pool, settings),
    )
