#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""A map's lights.lit: the global light and area lights, with fog, over the day.

    lights = read_lit(data)                          -> list[Light]; lights[0] is the global light
    color_at(markers, time) -> (r, g, b)             the client's interpolation
    value_at(times, values, time) -> float           the same for fog and sky values

Layout, from the 0.5.3 client's own reader (Common/LightsAndFog.cpp):

    i32 version (0x80000004; anything else and the client uses no lights), i32 light count
    count x 64 bytes: chunk (2 i32), chunk radius (i32), location (3 float),
                      radius, dropoff (float), name (32 bytes)
    count x 4 x 5456 bytes: normal, storm, under water, storm under water; each:
        i32 marker count per band (18)
        18 x 32 markers: i32 time, colour B G R A
        32 float fog end, 32 float fog start scaler      (times: band 7's markers)
        i32 highlight sky
        4 x 32 float sky data                            (times: band 9's markers)
        i32 cloud mask

Bands: 0 direct (sun) colour, 1 ambient, 2-7 sky (6 colours), 8 shadow
opacity, 9-13 cloud (9 is the sun and moon colour), 14-17 water.
Time runs 0..2880 over a day (half minutes); tracks wrap around midnight.

Locations, radii, dropoffs and fog ends are in 1/36 yard. An area light's
world position (Common/DayNight.cpp, ResetLightPos) is

    x = offset - location_z / 36,   y = offset - location_x / 36,   z = location_y / 36

with offset 17066.67 on maps with terrain and 0 on dungeons (maps with a
global WMO), as for WMO placements. An area light applies fully within its
radius and fades out linearly to its dropoff (DoAreaLights).
"""

import struct
from dataclasses import dataclass

import numpy as np

VERSION = 0x80000004
UNITS_PER_YARD = 36.0
DAY = 2880
BANDS = 18
MARKERS = 32
BAND_NAMES = (
    "direct",
    "ambient",
    "sky0",
    "sky1",
    "sky2",
    "sky3",
    "sky4",
    "sky5",
    "shadow",
    "cloud0",
    "cloud1",
    "cloud2",
    "cloud3",
    "cloud4",
    "water0",
    "water1",
    "water2",
    "water3",
)
FOG_BAND = 7
SKY_BAND = 9
_HEADER = struct.Struct("<II")
_LIST = struct.Struct("<3i3f2f32s")
_ITEM_SIZE = BANDS * 4 + BANDS * MARKERS * 8 + MARKERS * 4 * 2 + 4 + 4 * MARKERS * 4 + 4  # 5456
VARIANTS = ("normal", "storm", "water", "storm_water")


class LitError(Exception):
    """Not a lights.lit the 0.5.3 client would use."""


Marker = tuple[int, tuple[int, int, int]]  # time, (r, g, b)


@dataclass(frozen=True)
class LightData:
    bands: tuple[tuple[Marker, ...], ...]  # 18 bands of markers
    fog: tuple[tuple[int, float, float], ...]  # time, fog end (yards), fog start scaler
    sky: tuple[tuple[int, float, float, float, float], ...]  # time, sky data
    highlight_sky: int
    cloud_mask: int


@dataclass(frozen=True)
class Light:
    name: str
    chunk: tuple[int, int]
    chunk_radius: int
    location: tuple[float, float, float]  # as stored, 1/36 yard
    radius: float  # yards
    dropoff: float  # yards
    data: dict[str, LightData]  # VARIANTS

    def world_position(self, offset: float) -> tuple[float, float, float]:
        x, y, z = (value / UNITS_PER_YARD for value in self.location)
        return offset - z, offset - x, y


def read_lit(data: bytes) -> list[Light]:
    if len(data) < _HEADER.size:
        raise LitError(f"{len(data)} bytes")
    version, count = _HEADER.unpack_from(data)
    if version != VERSION:
        raise LitError(f"version {version:#x}; the client only reads {VERSION:#x}")
    expected = _HEADER.size + count * (_LIST.size + 4 * _ITEM_SIZE)
    if len(data) != expected:
        raise LitError(f"{len(data)} bytes for {count} lights, expected {expected}")
    lights = []
    data_offset = _HEADER.size + count * _LIST.size
    for index in range(count):
        cx, cy, chunk_radius, lx, ly, lz, radius, dropoff, name = _LIST.unpack_from(
            data, _HEADER.size + index * _LIST.size
        )
        items = {}
        for variant_index, variant in enumerate(VARIANTS):
            items[variant] = _item(data, data_offset + (index * 4 + variant_index) * _ITEM_SIZE)
        lights.append(
            Light(
                name=name.split(b"\0", 1)[0].decode("latin-1"),
                chunk=(cx, cy),
                chunk_radius=chunk_radius,
                location=(lx, ly, lz),
                radius=radius / UNITS_PER_YARD,
                dropoff=dropoff / UNITS_PER_YARD,
                data=items,
            )
        )
    return lights


def color_at(markers: tuple[Marker, ...], time: int) -> tuple[int, int, int]:
    """CalcIndividualLightColor for a colour band: integer interpolation, wrapping at midnight."""
    color = (255, 255, 255)
    for index, (start, first) in enumerate(markers):
        following = (index + 1) % len(markers)
        end, second = markers[following]
        moment = time
        if end <= start:
            if start > moment > end:
                continue
            end += DAY
            if moment < start:
                moment += DAY
        elif moment < start or moment > end:
            continue
        width = end - start
        step = moment - start
        if width == 0:
            return first
        color = tuple(int(a + step * (b - a) / width) for a, b in zip(first, second, strict=True))  # type: ignore[assignment]
    return color


def value_at(times: list[int], values: list[float], time: int) -> float:
    """The same interpolation for fog and sky values."""
    result = values[0] if values else 0.0
    for index, start in enumerate(times):
        following = (index + 1) % len(times)
        end = times[following]
        moment = time
        if end <= start:
            if start > moment > end:
                continue
            end += DAY
            if moment < start:
                moment += DAY
        elif moment < start or moment > end:
            continue
        width = end - start
        result = (
            values[index]
            if width == 0
            else values[index] + (values[following] - values[index]) * (moment - start) / width
        )
    return result


def _item(data: bytes, offset: int) -> LightData:
    counts = struct.unpack_from(f"<{BANDS}i", data, offset)
    if any(not 0 <= count <= MARKERS for count in counts):
        raise LitError(f"marker counts {counts} at {offset}")
    markers_at = offset + BANDS * 4
    raw = np.frombuffer(data, np.uint8, BANDS * MARKERS * 8, markers_at).reshape(BANDS, MARKERS, 8)
    times = raw[..., :4].copy().view("<i4")[..., 0]
    bands = tuple(
        tuple(
            (int(times[band, n]), (int(raw[band, n, 6]), int(raw[band, n, 5]), int(raw[band, n, 4])))
            for n in range(counts[band])
        )
        for band in range(BANDS)
    )
    fog_at = markers_at + BANDS * MARKERS * 8
    fog_end = struct.unpack_from(f"<{MARKERS}f", data, fog_at)
    fog_scaler = struct.unpack_from(f"<{MARKERS}f", data, fog_at + MARKERS * 4)
    (highlight_sky,) = struct.unpack_from("<i", data, fog_at + MARKERS * 8)
    sky = np.frombuffer(data, "<f4", 4 * MARKERS, fog_at + MARKERS * 8 + 4).reshape(4, MARKERS)
    (cloud_mask,) = struct.unpack_from("<i", data, fog_at + MARKERS * 8 + 4 + 4 * MARKERS * 4)
    fog = tuple(
        (bands[FOG_BAND][n][0], fog_end[n] / UNITS_PER_YARD, fog_scaler[n]) for n in range(counts[FOG_BAND])
    )
    sky_values = tuple(
        (bands[SKY_BAND][n][0], float(sky[0, n]), float(sky[1, n]), float(sky[2, n]), float(sky[3, n]))
        for n in range(counts[SKY_BAND])
    )
    return LightData(bands, fog, sky_values, highlight_sky, cloud_mask)
