#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Where models and their textures live in cache/, and how a GLB points at a texture.

    model_relative(name) -> "world/wmo/azeroth/buildings/goldshireinn/goldshireinn.glb"
    texture_uri(model, texture, models_dir, textures_dir) -> "../../../../../../textures/v1/....png"

A model's output path is its game path in lower case with / and .glb,
whether the game names it .wmo, .mdx or .mdl (MODN and some MDNM entries
say .mdl; the files are .mdx). Texture URIs are relative to the GLB and
percent-encoded, so a GLB served from cache/ finds cache/textures/v<n>/
without knowing the host. Because the URI names the textures step's
version, the models step rebuilds every GLB when that version changes.
"""

import posixpath
from collections.abc import Callable
from dataclasses import dataclass
from urllib.parse import quote

from extractor.steps.textures import output_relative as texture_relative

MODEL_SUFFIXES = (".wmo", ".mdx", ".mdl")


@dataclass(frozen=True)
class Links:
    """What the converter needs from outside: texture URIs and what exists in the client."""

    texture_uri: Callable[[str], str]
    texture_exists: Callable[[str], bool]
    model_exists: Callable[[str], bool]


def model_relative(name: str) -> str:
    lowered = name.replace("\\", "/").lower()
    for suffix in MODEL_SUFFIXES:
        if lowered.endswith(suffix):
            return lowered[: -len(suffix)] + ".glb"
    raise ValueError(f"not a model name: {name}")


def mdx_name(name: str) -> str:
    """The client file for a model name that may say .mdl."""
    if name.lower().endswith(".mdl"):
        return name[: -len(".mdl")] + ".mdx"
    return name


def texture_uri(model: str, texture: str, models_dir: str, textures_dir: str) -> str:
    """URI of texture (a game .blp name) from the GLB at models_dir/model."""
    source = posixpath.dirname(posixpath.join(models_dir, model))
    target = posixpath.join(textures_dir, texture_relative(texture))
    return quote(posixpath.relpath(target, source))


def model_uri(model: str, other: str) -> str:
    """URI of another model's GLB (both relative to the models directory) from model."""
    return quote(posixpath.relpath(other, posixpath.dirname(model)))
