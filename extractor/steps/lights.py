#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Extractor step: each map's lights.lit -> JSON with the global and area lights, fog and sky.

    run(game, cache_dir, options, maps=None) -> StepResult

Output under cache/lights/v<VERSION>/:

    <map>.json   {"map", "dungeon", "day": 2880, "bands": [18 names], "lights": [...]}
                 lights[0] is the global light; each area light has its world position
                 (offset 0 on dungeons, like their global WMO), radius and dropoff in yards.
                 Per light four variants (normal, storm, water, storm_water), each with
                 18 colour bands of [time, r, g, b] markers, fog [time, end yards, start
                 scaler], sky [time, 4 values], highlight_sky and cloud_mask.
    maps.json    which maps have lights

The client evaluates the tracks at its time of day with the client's rules
(libs/lit/lit.py: color_at, value_at): the global light, then area lights
by distance, each full within its radius and fading out to its dropoff.
A map without lights.lit (or with one the client rejects, like UnderMine's
version 0x80000003) gets white light and no fog, as in the client.
"""

import json
import time
from pathlib import Path

from extractor.maps import find_maps
from extractor.options import ExtractOptions
from extractor.output import remove_old_versions, write_served
from extractor.state import STATE_FILE, StepState, source_fingerprint
from extractor.step import StepResult
from libs.lit.lit import BAND_NAMES, DAY, VARIANTS, Light, LightData, LitError, read_lit
from libs.mpq.game_data import GameData
from libs.wdt.placement import GLOBAL_OFFSET, TILE_OFFSET
from libs.wdt.wdt import WdtFile

STEP = "lights"
VERSION = 1
INDEX = "maps.json"


def run(
    game: GameData, cache_dir: Path, options: ExtractOptions, maps: list[str] | None = None
) -> StepResult:
    started = time.perf_counter()
    output_dir = cache_dir / STEP / f"v{VERSION}"
    result = StepResult(step=STEP, version=VERSION, path=f"{STEP}/v{VERSION}")
    state = StepState.load(output_dir / STATE_FILE, STEP, VERSION, {})
    written: list[str] = []
    for source in find_maps(game, maps):
        name = f"World\\Maps\\{source.directory}\\lights.lit"
        if not game.exists(name):
            continue
        output = f"{source.key}.json"
        fingerprint = _fingerprint(game, name) + "|" + _fingerprint(game, source.wdt)
        if state.is_current(output_dir, output, fingerprint):
            result.unchanged += 1
            written.append(source.key)
            continue
        try:
            lights = read_lit(game.read(name))
        except LitError as error:
            result.warnings.append(f"{name}: {error}; the client uses no lights there")
            continue
        with game.open(source.wdt) as wdt_file:
            dungeon = WdtFile(wdt_file).global_wmo is not None
        data = json.dumps(map_document(source.key, lights, dungeon), separators=(",", ":")).encode("utf-8")
        write_served(output_dir / output, data)
        state.record(output, fingerprint)
        result.written += 1
        result.output_bytes += len(data)
        written.append(source.key)
    state.prune(output_dir, {f"{key}.json" for key in written})
    write_served(output_dir / INDEX, json.dumps({"maps": sorted(written)}).encode("utf-8"))
    state.save(output_dir / STATE_FILE)
    remove_old_versions(cache_dir / STEP, keep=output_dir.name)
    result.seconds = time.perf_counter() - started
    return result


def map_document(key: str, lights: list[Light], dungeon: bool) -> dict[str, object]:
    offset = GLOBAL_OFFSET if dungeon else TILE_OFFSET
    entries = []
    for index, light in enumerate(lights):
        entry: dict[str, object] = {"name": light.name, "global": index == 0}
        if index > 0:
            entry["position"] = [round(value, 3) for value in light.world_position(offset)]
            entry["radius"] = round(light.radius, 3)
            entry["dropoff"] = round(light.dropoff, 3)
        entry["variants"] = {variant: _data(light.data[variant]) for variant in VARIANTS}
        entries.append(entry)
    return {"map": key, "dungeon": dungeon, "day": DAY, "bands": list(BAND_NAMES), "lights": entries}


def _data(data: LightData) -> dict[str, object]:
    return {
        "bands": [[[time_, *color] for time_, color in band] for band in data.bands],
        "fog": [[time_, round(end, 3), round(scaler, 4)] for time_, end, scaler in data.fog],
        "sky": [[time_, *(round(value, 4) for value in values)] for time_, *values in data.sky],
        "highlight_sky": data.highlight_sky,
        "cloud_mask": data.cloud_mask,
    }


def _fingerprint(game: GameData, name: str) -> str:
    location = game.locate(name)
    assert location is not None, name
    return source_fingerprint(location.container)
