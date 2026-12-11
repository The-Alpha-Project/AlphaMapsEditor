#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one owner of display lookups: display id -> model and textures.

    owner = LookupOwner(cache_dir)
    owner.creature_display(display_id) -> CreatureDisplay | None
    owner.gameobject_display(display_id) -> GameObjectDisplay | None
    owner.item_model(display_id) -> ItemModel | None      (a weapon or shield, the first model)
    owner.emote(emote_id) -> Emote | None                 (Emotes.dbc: its animation and flags)
    owner.emotes() -> [Emote]                             (every Emotes.dbc row)

Callers never learn where an answer comes from. Today every answer comes from
the extractor's lookup files (cache/lookups/v<n>/, extractor/steps/lookups.py),
because alpha_dbc lacks CreatureModelData and the files already join the
tables with the model and texture paths. The files are read on first use and
again whenever the cache manifest changes (a new `make extract`).

Paths in the answers are relative to cache/, so the web page fetches
/cache/<path>. Replaceable texture ids are the client's: 11, 12 and 13 the
creature skins (CGUnit_C::InitializeTextureVariations), 1 a humanoid's baked
texture and 6 its hair; an item model's texture goes on slot 2.

A humanoid display also says which helmet and shoulder models it wears, at
which attachment points; every creature display carries its model's
attachment points (bind pose, glTF axes, yards before scaling), so the page
can place those and the weapons the server gives (extractor/items.py).
"""

import json
import logging
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)

MANIFEST = "manifest.json"
STEP = "lookups"
SKIN_SLOTS = (11, 12, 13)
BAKED_SLOT = 1
HAIR_SLOT = 6


@dataclass(frozen=True)
class WornModel:
    attachment: int  # the host model's attachment id
    model: str  # GLB path under cache/
    texture: str | None  # PNG path under cache/, for replaceable slot 2


@dataclass(frozen=True)
class ItemModel:
    model: str
    texture: str | None


@dataclass(frozen=True)
class CreatureDisplay:
    display_id: int
    model: str | None  # GLB path under cache/, None when the model is missing
    scale: float  # CreatureDisplayInfo scale, used when the template's scale is 0
    textures: dict[int, str] = field(default_factory=dict)  # replaceable id -> PNG under cache/
    geosets: tuple[int, ...] | None = None  # shown geosets of a humanoid; None shows all
    humanoid: bool = False
    equipment: tuple[WornModel, ...] = ()  # helmet and shoulders of a humanoid
    attachments: dict[int, tuple[float, float, float]] = field(default_factory=dict)
    alpha: int = 255  # CreatureDisplayInfo's model alpha (0-255): the whole unit this see-through
    collision_height: float | None = None  # the model's CLID box height, unscaled (swims deeper than 0.75 x)


@dataclass(frozen=True)
class GameObjectDisplay:
    display_id: int
    model: str | None
    wmo: bool  # the model is a WMO (ships, a moonwell), not an MDX
    effect_only: bool = False  # the model has no geometry (particle emitters, ribbons)
    source: str | None = None  # the client's model path (GameObjectDisplayInfo), e.g. World\\...\\Chest02.mdx


@dataclass(frozen=True)
class Emote:
    emote_id: int
    animation: str | None  # the EmoteAnims name (a model sequence's first word), None when it has none
    flags: int  # EmoteFlags


@dataclass
class _Tables:
    stamp: str
    creatures: dict[str, Any]
    gameobjects: dict[str, Any]
    items: dict[str, Any]
    attachments: dict[str, Any]
    emotes: dict[str, Any]
    models_dir: str
    textures_dir: str
    collision_heights: dict[str, float] = field(default_factory=dict)


class LookupOwner:
    def __init__(self, cache_dir: Path) -> None:
        self._cache_dir = cache_dir
        self._lock = threading.Lock()
        self._tables: _Tables | None = None

    def creature_display(self, display_id: int) -> CreatureDisplay | None:
        tables = self._current()
        row = tables.creatures.get(str(display_id)) if tables else None
        if tables is None or row is None:
            return None
        return _creature_display(display_id, row, tables)

    def creature_display_names(self) -> dict[int, str]:
        """Every creature display named by its model and skin ("dragonwhelp: dragonwhelpskinblack"), or by
        "no model" (the reference owner's creature_display kind)."""
        tables = self._current()
        if tables is None:
            return {}
        names = {}
        for key, row in tables.creatures.items():
            model = row.get("model")
            name = Path(model).stem if model else "no model"
            skins = [Path(texture).stem for texture in (row.get("textures") or []) if texture]
            names[int(key)] = f"{name}: {skins[0]}" if skins and skins[0] != name else name
        return names

    def gameobject_display(self, display_id: int) -> GameObjectDisplay | None:
        tables = self._current()
        row = tables.gameobjects.get(str(display_id)) if tables else None
        if tables is None or row is None:
            return None
        model = f"{tables.models_dir}/{row['model']}" if row.get("model") else None
        wmo = str(row.get("source", "")).lower().endswith(".wmo")
        return GameObjectDisplay(
            display_id=display_id,
            model=model,
            wmo=wmo,
            effect_only=bool(row.get("effect_only")),
            source=str(row["source"]) if row.get("source") else None,
        )

    def item_model(self, display_id: int) -> ItemModel | None:
        tables = self._current()
        row = tables.items.get(str(display_id)) if tables else None
        if tables is None or row is None or not row["models"][0]:
            return None
        texture = row["textures"][0]
        return ItemModel(
            model=f"{tables.models_dir}/{row['models'][0]}",
            texture=f"{tables.textures_dir}/{texture}" if texture else None,
        )

    def emote(self, emote_id: int) -> Emote | None:
        tables = self._current()
        row = tables.emotes.get(str(emote_id)) if tables else None
        if row is None:
            return None
        return Emote(
            emote_id=emote_id, animation=row.get("animation") or None, flags=int(row.get("flags") or 0)
        )

    def emotes(self) -> list[Emote]:
        """Every Emotes.dbc row, by id."""
        tables = self._current()
        if tables is None:
            return []
        return [
            Emote(emote_id=int(key), animation=row.get("animation") or None, flags=int(row.get("flags") or 0))
            for key, row in sorted(tables.emotes.items(), key=lambda item: int(item[0]))
        ]

    def _current(self) -> _Tables | None:
        """The lookup tables of the current cache, re-read when the manifest changed."""
        manifest_path = self._cache_dir / MANIFEST
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            log.warning("cannot read %s: %s", manifest_path, error)
            return None
        stamp = str(manifest.get("generated_at", ""))
        with self._lock:
            if self._tables is None or self._tables.stamp != stamp:
                self._tables = self._load(manifest, stamp)
            return self._tables

    def _load(self, manifest: dict[str, Any], stamp: str) -> _Tables | None:
        step = manifest.get("steps", {}).get(STEP)
        if not step:
            log.warning("the cache has no %s step", STEP)
            return None
        directory = self._cache_dir / step["path"]
        creatures = json.loads((directory / "creature_displays.json").read_text(encoding="utf-8"))
        gameobjects = json.loads((directory / "gameobject_displays.json").read_text(encoding="utf-8"))
        items = json.loads((directory / "item_displays.json").read_text(encoding="utf-8"))
        emotes_path = directory / "emotes.json"
        emotes = (
            json.loads(emotes_path.read_text(encoding="utf-8")) if emotes_path.exists() else {"emotes": {}}
        )
        log.info("lookups loaded from %s", directory)
        return _Tables(
            stamp=stamp,
            creatures=creatures["displays"],
            gameobjects=gameobjects["displays"],
            items=items["displays"],
            attachments=creatures.get("attachments", {}),
            collision_heights=creatures.get("collision_heights", {}),
            emotes=emotes["emotes"],
            models_dir=creatures["models_dir"],
            textures_dir=creatures["textures_dir"],
        )


def _creature_display(display_id: int, row: dict[str, Any], tables: _Tables) -> CreatureDisplay:
    def texture(path: str | None) -> str | None:
        return f"{tables.textures_dir}/{path}" if path else None

    textures: dict[int, str] = {}
    for slot, path in zip(SKIN_SLOTS, row.get("textures") or (), strict=False):
        if (url := texture(path)) is not None:
            textures[slot] = url
    humanoid = row.get("humanoid")
    geosets: tuple[int, ...] | None = None
    equipment: list[WornModel] = []
    if humanoid:
        for worn in humanoid.get("equipment") or ():
            equipment.append(
                WornModel(
                    attachment=int(worn["attachment"]),
                    model=f"{tables.models_dir}/{worn['model']}",
                    texture=texture(worn.get("texture")),
                )
            )
        if (baked := texture(humanoid.get("baked"))) is not None:
            textures[BAKED_SLOT] = baked
        if (hair := texture(humanoid.get("hair_texture"))) is not None:
            textures[HAIR_SLOT] = hair
        geosets = tuple(humanoid.get("geosets") or ())
    return CreatureDisplay(
        display_id=display_id,
        model=f"{tables.models_dir}/{row['model']}" if row.get("model") else None,
        scale=float(row.get("scale") or 1.0),
        alpha=int(row.get("alpha", 255)),
        collision_height=tables.collision_heights.get(row.get("model") or ""),
        textures=textures,
        geosets=geosets,
        humanoid=bool(humanoid),
        equipment=tuple(equipment),
        attachments={
            int(key): (float(x), float(y), float(z))
            for key, (x, y, z) in (tables.attachments.get(row.get("model") or "", {})).items()
        },
    )
