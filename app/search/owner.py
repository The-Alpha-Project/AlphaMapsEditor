#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of searching the world's objects (the minimap's search and .find), read only.

    owner = SearchOwner(pool, settings, creatures, gameobjects, locations)
    owner.search(text, map_id, include_ignored=False, limit=100) -> SearchResult   raises QueryError
    owner.settings(text) -> [setting key]   the settings whose name, label (the name in words), description or
                                            group match the query (the Status and settings filter, edit UI
                                            step 4); the same language, without types; raises QueryError

What is searched: every NPC and game object spawn on every map (through the spawn owners' overview), every
teleport location (through the LocationOwner), and quests by title or id (quest_template, read here), which
resolve to the spawns of the NPCs and game objects that start or end them (creature_/gameobject_quest_starter
and _finisher). The query language is app/search/query.py; name matching is app/search/matching.py.

A term matches by name (an NPC's subname too), case-insensitive: a word or "phrase" is contained in it, a
/regex/ is found in it, a number is an id (a template entry or a spawn id; a quest's or a location's id). A
query that is a single word, "phrase" or number alone uses the .tel tiers instead: exact names, else names
starting with it, else names containing it, else the closest names (fuzzy). AND, OR and NOT are set operations
on the objects; NOT is relative to every object of the types the query names. Ignored spawns are left out
unless asked for.

The index is read at most every CACHE_SECONDS (about 90 000 spawns, 1 600 locations and 4 000 quests: a second
or so), so an edit shows in the search within that time.
"""

import threading
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field

from app.database.pool import ConnectionPool
from app.database.queries import fetch_all, quote_identifier
from app.locations.owner import LocationOwner
from app.search.matching import RegexBudget, RegexRefused, compile_regex, tiers
from app.search.query import And, Node, Not, Or, QueryError, Term, is_single_plain, parse, types_of
from app.settings.owner import SettingsOwner
from app.spawns.creatures.owner import WORLD_DATABASE_SETTING, CreatureSpawns
from app.spawns.gameobjects.owner import GameObjectSpawns
from app.spawns.overview import MapPoint

CACHE_SECONDS = 60.0
FUZZY_NAMES = 5
BUDGET_EVERY = 256  # names between two looks at the regex time budget

type Key = tuple[str, int]  # ("npc" | "go" | "tel", spawn id or location entry)


@dataclass(frozen=True)
class Hit:
    type: str
    id: int
    entry: int | None
    name: str
    subname: str
    map_id: int
    x: float
    y: float
    z: float
    ignored: bool


@dataclass(frozen=True)
class SearchResult:
    hits: list[Hit]  # current map first, then by name; at most `limit` per type
    counts: dict[str, int]  # per type, all of them
    on_map: list[Key]  # every match on the current map
    total: int


@dataclass
class _Named:
    """A thing with a name a term can match: a template (its spawns), a quest (its givers') or a location."""

    type: str
    id: int
    name: str
    subname: str
    keys: list[Key] = field(default_factory=list)


@dataclass
class _Index:
    hits: dict[Key, Hit]
    named: dict[str, list[_Named]]  # "npc", "go", "quest", "tel" -> things with names
    spawn_ids: dict[str, dict[int, Key]]  # "npc", "go" -> spawn id -> key
    universe: dict[str, set[Key]]  # "npc", "go", "tel" -> every key


class SearchOwner:
    def __init__(
        self,
        pool: ConnectionPool,
        settings: SettingsOwner,
        creatures: CreatureSpawns,
        gameobjects: GameObjectSpawns,
        locations: LocationOwner,
    ) -> None:
        self._pool = pool
        self._settings = settings
        self._creatures = creatures
        self._gameobjects = gameobjects
        self._locations = locations
        self._lock = threading.Lock()
        self._cached: tuple[float, _Index] | None = None

    def search(self, text: str, map_id: int, include_ignored: bool = False, limit: int = 100) -> SearchResult:
        node = parse(text)
        index = self._index()
        budget = RegexBudget()
        if is_single_plain(node):
            assert isinstance(node, Term)
            found = self._tiers(index, node)
        else:
            universe: set[Key] = set()
            for type_ in types_of(node):
                universe |= index.universe[type_]
            found = self._evaluate(index, node, universe, budget)
        hits = [index.hits[key] for key in found if include_ignored or not index.hits[key].ignored]
        hits.sort(key=lambda hit: (hit.map_id != map_id, hit.name.casefold(), hit.type, hit.id))
        counts: dict[str, int] = {}
        shown: list[Hit] = []
        for hit in hits:
            counts[hit.type] = counts.get(hit.type, 0) + 1
            if counts[hit.type] <= limit:
                shown.append(hit)
        on_map = [(hit.type, hit.id) for hit in hits if hit.map_id == map_id]
        return SearchResult(shown, counts, on_map, len(hits))

    # --- evaluating ------------------------------------------------------------------------------

    def _evaluate(self, index: _Index, node: Node, universe: set[Key], budget: RegexBudget) -> set[Key]:
        if isinstance(node, Term):
            return self._term(index, node, budget)
        if isinstance(node, Not):
            return universe - self._evaluate(index, node.operand, universe, budget)
        parts = [self._evaluate(index, operand, universe, budget) for operand in node.operands]
        if isinstance(node, And):
            return set.intersection(*parts)
        assert isinstance(node, Or)
        return set.union(*parts)

    def _term(self, index: _Index, term: Term, budget: RegexBudget) -> set[Key]:
        try:
            return self._match(index, term, budget)
        except RegexRefused as error:
            raise QueryError(str(error), term.position) from error

    def _match(self, index: _Index, term: Term, budget: RegexBudget) -> set[Key]:
        found: set[Key] = set()
        for type_ in _term_types(term):
            if term.kind == "number":
                number = int(term.value)
                for named in index.named[type_]:
                    if named.id == number:
                        found.update(named.keys)
                if type_ in index.spawn_ids and number in index.spawn_ids[type_]:
                    found.add(index.spawn_ids[type_][number])
                continue
            test = _test(term)
            for count, named in enumerate(index.named[type_]):
                if count % BUDGET_EVERY == 0:
                    budget.check()
                if test(named.name) or (named.subname and test(named.subname)):
                    found.update(named.keys)
        return found

    # --- settings ------------------------------------------------------------------------------

    def settings(self, text: str) -> list[str]:
        """The keys of the settings the query matches, in the settings' order; an empty query: every one."""
        listed = self._settings.list_settings()
        if not text.strip():
            return [setting.key for setting in listed]
        node = parse(text)
        texts = {
            setting.key: (setting.key, setting_label(setting.key), setting.description, setting.category)
            for setting in listed
        }
        budget = RegexBudget()
        found = self._settings_matching(node, texts, set(texts), budget)
        return [setting.key for setting in listed if setting.key in found]

    def _settings_matching(
        self, node: Node, texts: Mapping[str, tuple[str, ...]], universe: set[str], budget: RegexBudget
    ) -> set[str]:
        if isinstance(node, Term):
            if node.type is not None:
                raise QueryError("settings have no types (npc:, go:, quest:, tel:)", node.position)
            try:
                test = _test(node)
                budget.check()
            except RegexRefused as error:
                raise QueryError(str(error), node.position) from error
            return {key for key, parts in texts.items() if any(test(part) for part in parts)}
        if isinstance(node, Not):
            return universe - self._settings_matching(node.operand, texts, universe, budget)
        parts = [self._settings_matching(operand, texts, universe, budget) for operand in node.operands]
        return set.intersection(*parts) if isinstance(node, And) else set.union(*parts)

    def _tiers(self, index: _Index, term: Term) -> set[Key]:
        if term.kind == "number":
            return self._term(index, term, RegexBudget())
        things = [named for type_ in _term_types(term) for named in index.named[type_]]
        _tier, matched = tiers(things, lambda named: named.name, term.value, fuzzy=FUZZY_NAMES, contains=True)
        return {key for named in matched for key in named.keys}

    # --- the index -------------------------------------------------------------------------------

    def _index(self) -> _Index:
        with self._lock:
            if self._cached is not None and time.monotonic() - self._cached[0] < CACHE_SECONDS:
                return self._cached[1]
        index = self._read()
        with self._lock:
            self._cached = (time.monotonic(), index)
        return index

    def _read(self) -> _Index:
        hits: dict[Key, Hit] = {}
        named: dict[str, list[_Named]] = {"npc": [], "go": [], "quest": [], "tel": []}
        spawn_ids: dict[str, dict[int, Key]] = {"npc": {}, "go": {}}
        by_entry: dict[str, dict[int, _Named]] = {"npc": {}, "go": {}}
        for type_, points in (
            ("npc", self._creatures.overview(None)),
            ("go", self._gameobjects.overview(None)),
        ):
            for point in points:
                key = (type_, point.spawn_id)
                hits[key] = _hit(type_, point)
                spawn_ids[type_][point.spawn_id] = key
                if point.entry is None:
                    continue
                template = by_entry[type_].get(point.entry)
                if template is None:
                    template = _Named(type_, point.entry, point.name, point.subname)
                    by_entry[type_][point.entry] = template
                    named[type_].append(template)
                template.keys.append(key)
        for location in self._locations.all():
            key = ("tel", location.entry)
            hits[key] = Hit(
                "tel",
                location.entry,
                location.entry,
                location.name,
                "",
                location.map_id,
                location.x,
                location.y,
                location.z,
                False,
            )
            named["tel"].append(_Named("tel", location.entry, location.name, "", [key]))
        database = quote_identifier(str(self._settings.get_value(WORLD_DATABASE_SETTING)))
        quests = {
            int(row["entry"]): _Named("quest", int(row["entry"]), str(row["Title"] or ""), "")
            for row in fetch_all(self._pool, f"SELECT entry, Title FROM {database}.quest_template")
        }
        for type_, tables in (
            ("npc", ("creature_quest_starter", "creature_quest_finisher")),
            ("go", ("gameobject_quest_starter", "gameobject_quest_finisher")),
        ):
            for table in tables:
                for row in fetch_all(self._pool, f"SELECT entry, quest FROM {database}.{table}"):
                    quest = quests.get(int(row["quest"]))
                    template = by_entry[type_].get(int(row["entry"]))
                    if quest is not None and template is not None:
                        quest.keys.extend(template.keys)
        named["quest"] = list(quests.values())
        universe = {type_: {key for key in hits if key[0] == type_} for type_ in ("npc", "go", "tel")}
        return _Index(hits, named, spawn_ids, universe)


def setting_label(key: str) -> str:
    """A setting's name in words: "render.play_key" -> "play key" (the part after its group)."""
    return key.rsplit(".", 1)[-1].replace("_", " ")


def _term_types(term: Term) -> list[str]:
    return ["npc", "go", "quest", "tel"] if term.type is None else [term.type]


def _test(term: Term) -> Callable[[str], bool]:
    if term.kind == "regex":
        pattern = compile_regex(term.value, term.flags)
        return lambda name: pattern.search(name[:200]) is not None
    wanted = term.value.casefold()
    return lambda name: wanted in name.casefold()


def _hit(type_: str, point: MapPoint) -> Hit:
    return Hit(
        type_,
        point.spawn_id,
        point.entry,
        point.name,
        point.subname,
        point.map_id,
        point.x,
        point.y,
        point.z,
        point.ignored,
    )


__all__ = ["Hit", "QueryError", "SearchOwner", "SearchResult"]
