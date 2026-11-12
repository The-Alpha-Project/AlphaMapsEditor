#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The textures step on a handful of real textures: output, skip list, incremental reruns."""

import json
from pathlib import Path

import numpy as np
from PIL import Image

from extractor.options import ExtractOptions, load_options
from extractor.state import content_digest
from extractor.steps import textures
from libs.blp.decoder import decode
from libs.mpq.game_data import GameData

EMPTY = "textures\\BakedNpcTextures\\311d11f14f5c9fecc06482cee0226e24.blp"
SAMPLE = [
    "Creature\\Kobold\\KoboldSkinNormal.blp",  # DXT1
    "Character\\Dwarf\\Hair00_00.blp",  # palette, 1-bit alpha
    "Character\\Goblin\\Male\\GoblinMaleSkin00_00.blp",  # DXT3
    "textures\\Minimap\\000b2d78281c8ca377f8fbc6ff06c32a.blp",  # minimap tile: left out
    EMPTY,
]


def test_selection_and_paths() -> None:
    names = [
        "A\\B.blp",
        "textures\\Minimap\\x.blp",
        "World\\Minimaps\\wmo\\y.blp",
        "c.mdx",
        "Interface\\Minimap\\Arrow.blp",
    ]
    assert textures.select_textures(names) == ["A\\B.blp", "Interface\\Minimap\\Arrow.blp"]
    assert (
        textures.output_relative("Creature\\Kobold\\KoboldSkinNormal.blp")
        == "creature/kobold/koboldskinnormal.png"
    )


def test_command_line_options_need_no_database() -> None:
    assert load_options(["--workers", "3", "--png-level", "1"]) == ExtractOptions(3, 1)


def test_bake_skip_and_rerun(game_data: GameData, tmp_path: Path) -> None:
    (tmp_path / "textures" / "v0").mkdir(parents=True)  # an older version, to be removed
    options = ExtractOptions(workers=2, png_compress_level=1)

    first = textures.run(game_data, tmp_path, options, names=SAMPLE)
    assert (first.written, first.unchanged) == (3, 0)
    assert [item.name for item in first.skipped] == [EMPTY]
    assert "no mip level 0" in first.skipped[0].reason
    assert not (tmp_path / "textures" / "v0").exists()

    png = tmp_path / first.path / "creature/kobold/koboldskinnormal.png"
    with Image.open(png) as image:
        np.testing.assert_array_equal(
            np.asarray(image.convert("RGBA")), decode(game_data.read(SAMPLE[0])).rgba
        )

    second = textures.run(game_data, tmp_path, options, names=SAMPLE)
    assert (second.written, second.unchanged, len(second.skipped)) == (0, 3, 1)
    state = json.loads((tmp_path / first.path / ".state.json").read_text())
    assert state["skipped"][EMPTY]["sha256"] == content_digest(game_data.read(EMPTY))  # not retried

    relevel = textures.run(game_data, tmp_path, ExtractOptions(workers=2, png_compress_level=6), names=SAMPLE)
    assert (relevel.written, relevel.unchanged) == (3, 0)

    fewer = textures.run(
        game_data, tmp_path, ExtractOptions(workers=1, png_compress_level=6), names=SAMPLE[:1]
    )
    assert (fewer.written, fewer.unchanged) == (0, 1)
    assert not (tmp_path / first.path / "character/dwarf/hair00_00.png").exists()  # pruned
