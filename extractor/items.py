#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Item models a unit wears: helmets, shoulder pads and weapons (ItemDisplayInfo).

    items = ItemComponents.load(game)
    items.npc_equipment(race, sex, npc_items)  -> (list of worn models, warnings)
    items.item_display(display_id)             -> {"models": [...], "textures": [...]} or None

A port of the 0.5.3 client (Common/ComponentCore: CompUtilGetObjComponents,
AddSubcomponentPrefixes, DecorateComponentFileNames; CompDecorationCore.cpp;
DBClient/StatConstants.cpp: g_geometryComponentLookups, g_itemPaths):

  * an item display names up to two models and their textures; each is
    looked for under Item\\ObjectComponents\\<folder of the inventory type>\\
  * a helmet worn by a humanoid is named per race and sex:
    Helm_X.mdx -> Helm_X_<ChrRaces prefix><M|F>.mdx (then the sex-less "U")
  * the models link to the unit's attachment points by inventory type:
    head 11; shoulders 6 (first model) and 5 (second); weapons by
    LINKS_BY_INVENTORY_TYPE (first for the main hand, alternate for the off hand)

An NPC's helmet and shoulders come from its display (CreatureDisplayInfoExtra
items 0 and 1, InitializeNPCItems); its weapons from the server (alpha-core's
creature_equip_template), so those are resolved per item display at run time.
The models' texture goes on replaceable slot 2 (all item models use it).
"""

from dataclasses import dataclass

from extractor.models.paths import mdx_name, model_relative
from extractor.steps.textures import output_relative as texture_relative
from libs.dbc.reader import DbcFile
from libs.dbc.tables import ItemDisplayInfoRow, read_item_display_info
from libs.mpq.game_data import GameData

ITEMS_DIRECTORY = "Item\\ObjectComponents\\"
HEAD, SHOULDER, SHIELD = 1, 3, 14
FOLDERS = {HEAD: "Head", SHOULDER: "Shoulder", SHIELD: "Shield"}  # weapons: "Weapon"
HEAD_LINK = 11
SHOULDER_LINKS = (6, 5)
SEX_SUFFIX = ("M", "F")
CHR_RACES_PREFIX_FIELD = 5


@dataclass(frozen=True)
class WornModel:
    attachment: int
    model: str  # GLB path relative to the models step
    texture: str | None  # PNG path relative to the textures step

    def to_json(self) -> dict[str, object]:
        return {"attachment": self.attachment, "model": self.model, "texture": self.texture}


@dataclass(frozen=True)
class ItemComponents:
    game: GameData
    displays: dict[int, ItemDisplayInfoRow]
    race_prefixes: dict[int, str]

    @classmethod
    def load(cls, game: GameData) -> ItemComponents:
        def table(name: str) -> DbcFile:
            return DbcFile.parse(game.read(f"DBFilesClient\\{name}.dbc"))

        displays = {row.id: row for row in read_item_display_info(table("ItemDisplayInfo"))}
        races = table("ChrRaces")
        prefixes = {
            races.uint32(row, 0): races.string(row, CHR_RACES_PREFIX_FIELD)
            for row in range(races.record_count)
        }
        return cls(game=game, displays=displays, race_prefixes=prefixes)

    def npc_equipment(
        self, race: int, sex: int, npc_items: tuple[int, ...]
    ) -> tuple[list[WornModel], list[str]]:
        """The helmet and shoulder models of a humanoid NPC display (items 0 and 1)."""
        worn: list[WornModel] = []
        warnings: list[str] = []
        head, shoulder = (npc_items + (0, 0))[:2]
        if head:
            worn.extend(self._worn(head, HEAD, (HEAD_LINK,), warnings, decorate=(race, sex)))
        if shoulder:
            worn.extend(self._worn(shoulder, SHOULDER, SHOULDER_LINKS, warnings, decorate=None))
        return worn, warnings

    def item_display(self, display_id: int) -> dict[str, list[str | None]] | None:
        """A weapon or shield display's models and textures, wherever they are found."""
        row = self.displays.get(display_id)
        if row is None:
            return None
        models: list[str | None] = []
        textures: list[str | None] = []
        for index in range(2):
            found = None
            for folder in ("Weapon", "Shield"):
                found = self._component(row, index, folder, decorate=None)
                if found is not None:
                    break
            models.append(found[0] if found else None)
            textures.append(found[1] if found else None)
        return {"models": models, "textures": textures}

    def _worn(
        self,
        display_id: int,
        inventory_type: int,
        links: tuple[int, ...],
        warnings: list[str],
        decorate: tuple[int, int] | None,
    ) -> list[WornModel]:
        row = self.displays.get(display_id)
        if row is None:
            warnings.append(f"item display {display_id} does not exist")
            return []
        worn = []
        for index, link in enumerate(links):
            if not row.models[index]:
                continue
            found = self._component(row, index, FOLDERS[inventory_type], decorate)
            if found is None:
                warnings.append(f"item display {display_id}: model {row.models[index]!r} is missing")
                continue
            worn.append(WornModel(attachment=link, model=found[0], texture=found[1]))
        return worn

    def _component(
        self, row: ItemDisplayInfoRow, index: int, folder: str, decorate: tuple[int, int] | None
    ) -> tuple[str, str | None] | None:
        """(model GLB, texture PNG) of model `index` in the folder, or None if the model is not there."""
        name = row.models[index]
        if not name:
            return None
        directory = f"{ITEMS_DIRECTORY}{folder}\\"
        stem = name.rsplit(".", 1)[0] if "." in name else name
        candidates = [f"{stem}.mdx"]
        if decorate is not None:
            race, sex = decorate
            prefix = self.race_prefixes.get(race, "")
            candidates = [
                f"{stem}_{prefix}{SEX_SUFFIX[sex] if sex < 2 else 'U'}.mdx",
                f"{stem}_{prefix}U.mdx",
            ]
        model = next((directory + c for c in candidates if self.game.exists(mdx_name(directory + c))), None)
        if model is None:
            return None
        texture_name = row.model_textures[index]
        texture = None
        if texture_name:
            file_name = texture_name if texture_name.lower().endswith(".blp") else f"{texture_name}.blp"
            blp = directory + file_name
            texture = texture_relative(blp) if self.game.exists(blp) else None
        return model_relative(model), texture
