#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Extractor step: display ids -> model GLBs and textures, as JSON for the lookup owner.

    run(game, cache_dir, options) -> StepResult

Output under cache/lookups/v<VERSION>/:

    creature_displays.json     CreatureDisplayInfo id -> model GLB, scales, the three
                               skin textures (replaceable 11, 12, 13) and, for humanoids,
                               CreatureDisplayInfoExtra with the baked texture, the hair
                               texture (replaceable 6) and which geosets to show
                               plus "attachments": model GLB -> {attachment id: [x, y, z]},
                               the bind-pose attachment points (glTF axes) of every
                               creature model, and per humanoid the helmet and shoulder
                               models it wears ("equipment", extractor/items.py), and
                               "collision_heights": model GLB -> its CLID box height (unscaled)
    gameobject_displays.json   GameObjectDisplayInfo id -> model GLB, and effect_only when the
                               model has no geometry to draw (particle emitters, ribbons)
    item_displays.json         ItemDisplayInfo id -> weapon or shield models and textures,
                               for the weapons the server gives NPCs
    creature_model_data.json   CreatureModelData, the one table alpha_dbc lacks
    emotes.json                Emotes id -> {animation: EmoteAnims name or null, flags}: what an NPC's emote
                               state plays (Unit_C.cpp GetEmoteAnimation, PlayEmoteAnimation)
    warnings.json              what was missing, so unchanged runs report it too

Paths are relative: models under "models_dir", textures under
"textures_dir", both named in each file. So the versions of the models
and textures steps are this step's parameters, and the files are rebuilt
when either changes.

One GLB per model: a display picks its textures here, and the client puts
them on the model's replaceable slots (the GLB's material extras say which
slot a layer is). A texture variation is a file name in the model's
directory. A humanoid display uses its race/gender base model with the baked texture
(replaceable 1) and its hair texture (replaceable 6). The base model holds
every hair style, beard and clothing variant as its own geoset; "geosets"
lists the ones this display shows (extractor/humanoid.py, a port of the
client's own selection), and the client hides the rest.
Displays whose model, texture or Extra row is missing are warnings.
"""

import json
import time
from collections.abc import Iterable
from pathlib import Path

import numpy as np

from extractor.humanoid import HumanoidTables
from extractor.items import ItemComponents
from extractor.models.paths import mdx_name, model_relative
from extractor.options import ExtractOptions
from extractor.output import remove_old_versions, write_served
from extractor.state import STATE_FILE, StepState, source_fingerprint
from extractor.step import StepResult
from extractor.steps import models, textures
from extractor.steps.textures import output_relative as texture_relative
from libs.dbc.reader import DbcFile
from libs.dbc.tables import (
    CreatureDisplayInfoExtraRow,
    CreatureDisplayInfoRow,
    CreatureModelDataRow,
    read_creature_display_info,
    read_creature_display_info_extra,
    read_creature_model_data,
    read_emote_anims,
    read_emotes,
    read_gameobject_display_info,
)
from libs.gltf.axes import to_gltf
from libs.mdx.attachments import read_attachments
from libs.mdx.collision import read_collision_box
from libs.mdx.model import MdxError, read_mdx
from libs.mpq.game_data import GameData

STEP = "lookups"
VERSION = 6  # 2: humanoid geosets and hair texture; 3: attachments, worn items, item displays;
# 4: effect-only game object models; 5: emotes; 6: collision heights (CLID)
DBC = "DBFilesClient\\{}.dbc"
BAKED_DIR = "textures\\BakedNpcTextures\\"
OUTPUTS = (
    "creature_displays.json",
    "gameobject_displays.json",
    "creature_model_data.json",
    "item_displays.json",
    "emotes.json",
    "warnings.json",
)
SOURCES = (
    "CreatureDisplayInfo",
    "CreatureDisplayInfoExtra",
    "CreatureModelData",
    "GameObjectDisplayInfo",
    "ItemDisplayInfo",
    "ChrRaces",
    "Emotes",
    "EmoteAnims",
)


def run(game: GameData, cache_dir: Path, options: ExtractOptions) -> StepResult:
    started = time.perf_counter()
    output_dir = cache_dir / STEP / f"v{VERSION}"
    result = StepResult(step=STEP, version=VERSION, path=f"{STEP}/v{VERSION}")
    params: dict[str, object] = {"models_version": models.VERSION, "textures_version": textures.VERSION}
    state = StepState.load(output_dir / STATE_FILE, STEP, VERSION, params)
    fingerprint = _fingerprint(game)
    if all(state.is_current(output_dir, name, fingerprint) for name in OUTPUTS):
        result.unchanged = len(OUTPUTS)
    else:
        documents, warnings = build_lookups(game)
        documents["warnings.json"] = {"warnings": warnings}
        for name, document in documents.items():
            data = json.dumps(document, separators=(",", ":")).encode("utf-8")
            write_served(output_dir / name, data)
            state.record(name, fingerprint)
            result.written += 1
            result.output_bytes += len(data)
    result.warnings.extend(json.loads((output_dir / "warnings.json").read_text(encoding="utf-8"))["warnings"])
    state.save(output_dir / STATE_FILE)
    remove_old_versions(cache_dir / STEP, keep=output_dir.name)
    result.seconds = time.perf_counter() - started
    return result


def build_lookups(game: GameData) -> tuple[dict[str, object], list[str]]:
    def table(name: str) -> DbcFile:
        return DbcFile.parse(game.read(DBC.format(name)))

    humanoids = HumanoidTables.load(game)
    items = ItemComponents.load(game)
    model_data = {row.id: row for row in read_creature_model_data(table("CreatureModelData"))}
    extras = {row.id: row for row in read_creature_display_info_extra(table("CreatureDisplayInfoExtra"))}
    dirs = {
        "models_dir": f"{models.STEP}/v{models.VERSION}",
        "textures_dir": f"{textures.STEP}/v{textures.VERSION}",
    }
    warnings: list[str] = []
    creatures = {}
    for row in read_creature_display_info(table("CreatureDisplayInfo")):
        creatures[str(row.id)] = creature_display(
            game, row, model_data.get(row.model_id), extras, humanoids, items, warnings
        )
    attachments = model_attachments(game, model_data.values(), warnings)
    collision = model_collision_heights(game, model_data.values(), warnings)
    gameobjects = {}
    for go in read_gameobject_display_info(table("GameObjectDisplayInfo")):
        source = mdx_name(go.model_path)
        exists = _is_model(source) and game.exists(source)
        if not exists:
            warnings.append(f"gameobject display {go.id}: model {go.model_path!r} is missing")
        gameobjects[str(go.id)] = {
            "model": model_relative(source) if exists else None,
            "source": go.model_path,
            "effect_only": exists and source.lower().endswith(".mdx") and not _has_geometry(game, source),
        }
    model_rows = {str(row.id): _model_data(row) for row in model_data.values()}
    documents: dict[str, object] = {
        "creature_displays.json": {
            **dirs,
            "displays": creatures,
            "attachments": attachments,
            "collision_heights": collision,
        },
        "gameobject_displays.json": {**dirs, "displays": gameobjects},
        "creature_model_data.json": {"rows": model_rows},
        "item_displays.json": {**dirs, "displays": item_displays(items)},
        "emotes.json": {"emotes": emotes(table("Emotes"), table("EmoteAnims"))},
    }
    return documents, _summarise(warnings)


def emotes(emote_table: DbcFile, anim_table: DbcFile) -> dict[str, dict[str, object]]:
    """Emotes id -> the animation its emote state plays (null: none) and its flags."""
    names = {row.id: row.name for row in read_emote_anims(anim_table)}
    return {
        str(row.id): {"animation": names.get(row.anim_id) or None, "flags": row.flags}
        for row in read_emotes(emote_table)
    }


def creature_display(
    game: GameData,
    row: CreatureDisplayInfoRow,
    model: CreatureModelDataRow | None,
    extras: dict[int, CreatureDisplayInfoExtraRow],
    humanoids: HumanoidTables,
    items: ItemComponents,
    warnings: list[str],
) -> dict[str, object]:
    entry: dict[str, object] = {"model_id": row.model_id, "scale": row.scale, "alpha": row.alpha}
    if model is None or not game.exists(model.model_path):
        warnings.append(f"creature display {row.id}: model {row.model_id} is missing")
        entry.update({"model": None, "textures": [None, None, None], "humanoid": None})
        return entry
    directory = model.model_path.rsplit("\\", 1)[0]
    skins: list[str | None] = []
    for variation in row.texture_variations:
        name = f"{directory}\\{variation}.blp" if variation else ""
        if name and not game.exists(name):
            warnings.append(f"texture variation {name!r} is missing")
            name = ""
        skins.append(texture_relative(name) if name else None)
    entry.update(
        {"model": model_relative(model.model_path), "model_scale": model.model_scale, "textures": skins}
    )
    entry["humanoid"] = _humanoid(game, row, extras, humanoids, items, warnings) if row.extra_id else None
    return entry


def _humanoid(
    game: GameData,
    row: CreatureDisplayInfoRow,
    extras: dict[int, CreatureDisplayInfoExtraRow],
    humanoids: HumanoidTables,
    items: ItemComponents,
    warnings: list[str],
) -> dict[str, object] | None:
    extra = extras.get(row.extra_id)
    if extra is None:
        warnings.append(f"humanoid display {row.id}: CreatureDisplayInfoExtra {row.extra_id} does not exist")
        return None
    baked = BAKED_DIR + extra.bake_name if extra.bake_name else ""
    if baked and not game.exists(baked):
        warnings.append(f"humanoid display {row.id}: baked texture {extra.bake_name!r} is missing")
        baked = ""
    hair = humanoids.hair_texture(extra.race, extra.gender, extra.hair_style, extra.hair_color)
    if hair and not game.exists(hair):
        warnings.append(f"humanoid display {row.id}: hair texture {hair!r} is missing")
        hair = ""
    geosets, item_warnings = humanoids.geosets(
        extra.race, extra.gender, extra.hair_style, extra.facial_hair, extra.items
    )
    warnings.extend(f"humanoid display {row.id}: {warning}" for warning in item_warnings)
    worn, worn_warnings = items.npc_equipment(extra.race, extra.gender, tuple(extra.items))
    warnings.extend(f"humanoid display {row.id}: {warning}" for warning in worn_warnings)
    return {
        "race": extra.race,
        "gender": extra.gender,
        "skin": extra.skin,
        "face": extra.face,
        "hair_style": extra.hair_style,
        "hair_color": extra.hair_color,
        "facial_hair": extra.facial_hair,
        "items": list(extra.items),
        "baked": texture_relative(baked) if baked else None,
        "hair_texture": texture_relative(hair) if hair else None,
        "geosets": geosets,
        "equipment": [model.to_json() for model in worn],
    }


def model_attachments(
    game: GameData, rows: Iterable[CreatureModelDataRow], warnings: list[str]
) -> dict[str, dict[str, list[float]]]:
    """Model GLB -> {attachment id: bind-pose position in glTF axes} for every creature model."""
    found: dict[str, dict[str, list[float]]] = {}
    for row in rows:
        source = mdx_name(row.model_path)
        if not _is_model(source) or not game.exists(source) or model_relative(source) in found:
            continue
        try:
            points = read_attachments(read_mdx(game.read(source)))
        except MdxError as error:
            warnings.append(f"attachments of {row.model_path!r}: {error}")
            continue
        if not points:
            continue
        positions = to_gltf(np.array([point.position for point in points], dtype=np.float64))
        found[model_relative(source)] = {
            str(point.id): [round(float(v), 4) for v in position]
            for point, position in zip(points, positions, strict=True)
        }
    return found


def model_collision_heights(
    game: GameData, rows: Iterable[CreatureModelDataRow], warnings: list[str]
) -> dict[str, float]:
    """Model GLB -> the height of its collision box (CLID, model units, unscaled) for every creature model
    that has one: a unit swims in liquid deeper than 0.75 x that x its scale (libs/mdx/collision.py)."""
    found: dict[str, float] = {}
    for row in rows:
        source = mdx_name(row.model_path)
        if not _is_model(source) or not game.exists(source) or model_relative(source) in found:
            continue
        try:
            box = read_collision_box(read_mdx(game.read(source)))
        except MdxError as error:
            warnings.append(f"collision box of {row.model_path!r}: {error}")
            continue
        if box is not None:
            found[model_relative(source)] = round(box[5] - box[2], 4)
    return found


def _has_geometry(game: GameData, source: str) -> bool:
    """Whether an MDX model draws any triangles (some are only particle emitters or ribbons)."""
    try:
        model = read_mdx(game.read(source))
    except MdxError:
        return True  # unreadable: the models step reports it; keep its marker
    return any(len(geoset.indices) and model.materials[geoset.material].layers for geoset in model.geosets)


def item_displays(items: ItemComponents) -> dict[str, object]:
    """ItemDisplayInfo id -> weapon or shield models and textures, for the displays that have one."""
    found: dict[str, object] = {}
    for display_id in sorted(items.displays):
        entry = items.item_display(display_id)
        if entry is not None and any(entry["models"]):
            found[str(display_id)] = entry
    return found


def _model_data(row: CreatureModelDataRow) -> dict[str, object]:
    return {
        "flags": row.flags,
        "model_path": row.model_path,
        "size_class": row.size_class,
        "model_scale": row.model_scale,
        "blood_id": row.blood_id,
    }


def _is_model(name: str) -> bool:
    return name.lower().endswith((".mdx", ".wmo"))


def _summarise(warnings: list[str]) -> list[str]:
    """Missing texture variations are many and alike: count them instead of listing each."""
    variations = [warning for warning in warnings if warning.startswith("texture variation")]
    rest = [warning for warning in warnings if not warning.startswith("texture variation")]
    if variations:
        rest.append(f"{len(variations)} creature texture variations are missing, e.g. {variations[0]}")
    return rest


def _fingerprint(game: GameData) -> str:
    """dbc.MPQ for the tables, and the archives existence checks depend on."""
    containers = set()
    for name in (
        *(DBC.format(source) for source in SOURCES),
        "Creature\\Kobold\\Kobold.mdx",
        "Creature\\Kobold\\KoboldSkinNormal.blp",
        "Item\\ObjectComponents\\Head\\Helm_Blindfold_A_01_DwM.mdx",
    ):
        location = game.locate(name)
        assert location is not None, name
        containers.add(location.container)
    return "|".join(source_fingerprint(container) for container in sorted(containers))
