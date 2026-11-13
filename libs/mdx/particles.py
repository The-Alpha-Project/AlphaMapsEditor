#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Particle emitters of an MDX model (PRE2), with their values at the still pose.

    emitters = read_emitters(model)   -> list[ParticleEmitter]
    still = still_time(model)         -> (time, sequence end) in the model's milliseconds

0.5.3 layout (the client's MdxReadEmitters2 and CreateEmitter,
Engine/Source/Model/MdlParticleEmitter2.cpp, and MDLFile/ParticleEmitter2.cpp),
checked on every one of the 2 546 emitters in the 713 models that have them:

    PRE2   count (u32), then per emitter:
           size (u32, the whole record), node (its own size first: name[80],
           object id, parent id, flags), an unknown u32, emitter type (u32:
           1 plane, 2 sphere, 3 spline), speed, variation, latitude,
           longitude, gravity, z source, life span, emission rate, length,
           width (10 floats), rows, columns, style (u32: 0 head, 1 tail,
           2 both), tail length, middle time (floats), start / middle / end
           colour (3 x 3 floats), start / middle / end alpha (3 bytes),
           start / middle / end scale (3 floats), 12 u32 texture cells
           (head start, end, repeat for the first and second key, then the
           same for the tail), blend mode, texture, priority plane (i32),
           replaceable id, geometry model[260], recursion model[260],
           twinkle fps, on/off, scale min, max, instant velocity scale,
           tumble x / y / z min and max, drag, spin, wind x, y, z, wind time,
           follow speed 1, scale 1, speed 2, scale 2 (floats), spline point
           count (u32) and 3 floats per point, squirts (u32), then tracks up
           to the record's end: a tag (KP2E emission rate, KP2G gravity,
           KP2L latitude, KPLN longitude, KP2R variation, KP2N length,
           KP2W width, KP2S speed, KP2Z z source, KLIF life span, KVIS
           visibility), count, interpolation (0 none, 1 linear, 2 hermite,
           3 bezier), global sequence (i32, -1 none), then per key the time
           (i32) and value (float), plus in and out tangents from hermite on.
    SEQS   count (u32), 140 bytes per sequence: name[80], start, end, ...
    GLBS   one u32 length per global sequence

The node flags carry the emitter's options (CreateEmitter, SetParticleStyle,
CreateParticleMaterial): 0x8000 unlit, 0x10000 sorted by depth, 0x40000
unfogged, 0x80000 in model space, 0x100000 scale with the model,
0x200000 inherit the model's velocity, 0x400000 killed past the centre
(spheres), 0x800000 straight up only (spheres), 0x1000000 tumble both
ways, 0x2000000 the tail grows with age, 0x4000000 extruded, 0x8000000
quads in the model's xy plane, 0x10000000 projected onto the ground,
0x20000000 follows the model.

The still pose is the start of the model's first "Stand" sequence (or of
its first sequence); a track's value there replaces the static value, as
the client's animation system sets it every frame. Tracks on a global
sequence are read at its time 0. Positions are in the model's own axes
(x forward, y left, z up), as the geometry.
"""

import struct
from dataclasses import dataclass

from libs.mdx.model import MdxError, MdxModel

_NODE = struct.Struct("<I80siiI")  # size, name, object id, parent id, flags
_PIVOT = struct.Struct("<3f")
_SEQUENCE_SIZE = 140
MAX_EMITTERS = 256
MAX_KEYS = 1 << 16
# Track tag -> the static field it animates.
TRACK_FIELDS = {
    "KP2E": "rate",
    "KP2G": "gravity",
    "KP2L": "latitude",
    "KPLN": "longitude",
    "KP2R": "variation",
    "KP2N": "length",
    "KP2W": "width",
    "KP2S": "speed",
    "KP2Z": "zsource",
    "KLIF": "life",
    "KVIS": "visibility",
}
PLANE, SPHERE, SPLINE = 1, 2, 3


@dataclass(frozen=True)
class Track:
    interpolation: int
    global_sequence: int
    keys: tuple[tuple[int, float], ...]  # (time, value)


@dataclass(frozen=True)
class ParticleEmitter:
    object_id: int
    name: str
    flags: int
    emitter_type: int
    position: tuple[float, float, float]  # the node's pivot, model axes
    speed: float
    variation: float
    latitude: float
    longitude: float
    gravity: float
    zsource: float
    life: float
    rate: float
    length: float
    width: float
    rows: int
    columns: int
    style: int
    tail_length: float
    middle_time: float
    colors: tuple[tuple[float, float, float], ...]  # start, middle, end; 0..1
    alphas: tuple[int, int, int]  # 0..255
    scales: tuple[float, float, float]
    cells: tuple[int, ...]  # 12: head start, end, repeat (key 1, key 2), then the tail's
    blend_mode: int  # 0 alpha, 1 add, 2 modulate, 3 modulate 2x, 4 alpha key
    texture: int
    priority_plane: int
    replaceable_id: int
    geometry_model: str
    recursion_model: str
    twinkle: tuple[float, float, float, float]  # fps, on/off, scale min, scale max
    ivel_scale: float
    tumble: tuple[float, float, float, float, float, float]
    drag: float
    spin: float
    wind: tuple[float, float, float, float]  # x, y, z, time
    follow: tuple[float, float, float, float]
    spline: tuple[tuple[float, float, float], ...]
    squirts: int
    visibility: float  # at the still pose: 0 is off
    tracks: dict[str, Track]


def still_time(model: MdxModel) -> int:
    """The model's still pose: the start of its first Stand sequence, else of its first; 0 without any."""
    raw = model.chunks.get("SEQS", b"")
    if len(raw) < 4:
        return 0
    count = struct.unpack_from("<I", raw, 0)[0]
    if 4 + count * _SEQUENCE_SIZE > len(raw):
        raise MdxError(f"SEQS says {count} sequences in {len(raw)} bytes")
    starts: list[tuple[str, int, int]] = []
    for index in range(count):
        offset = 4 + index * _SEQUENCE_SIZE
        name = raw[offset : offset + 80].split(b"\0", 1)[0].decode("latin-1")
        start, end = struct.unpack_from("<ii", raw, offset + 80)
        starts.append((name, int(start), int(end)))
    for name, start, _end in starts:
        if name.lower().startswith("stand"):
            return start
    return starts[0][1] if starts else 0


def _sequence_end(model: MdxModel, time: int) -> int:
    raw = model.chunks.get("SEQS", b"")
    if len(raw) < 4:
        return time
    count = struct.unpack_from("<I", raw, 0)[0]
    for index in range(count):
        start, end = struct.unpack_from("<ii", raw, 4 + index * _SEQUENCE_SIZE + 80)
        if start == time:
            return int(end)
    return time


def track_value(track: Track, time: int, end: int, static: float) -> float:
    """A track's value at `time` within the sequence [time, end] (global sequences at 0)."""
    if track.global_sequence >= 0:
        time, end = 0, 1 << 30
    keys = [key for key in track.keys if time <= key[0] <= end]
    return keys[0][1] if keys else static  # the sequence's first key: at its start, or the nearest after it


def read_emitters(model: MdxModel) -> list[ParticleEmitter]:
    raw = model.chunks.get("PRE2", b"")
    if not raw:
        return []
    pivots = model.chunks.get("PIVT", b"")
    count = struct.unpack_from("<I", raw, 0)[0]
    if count > MAX_EMITTERS:
        raise MdxError(f"PRE2 says {count} emitters")
    time = still_time(model)
    end = _sequence_end(model, time)
    emitters = []
    offset = 4
    for _ in range(count):
        if offset + 4 + _NODE.size > len(raw):
            raise MdxError(f"PRE2 record at {offset} runs past the end")
        size = struct.unpack_from("<I", raw, offset)[0]
        if size < 4 + _NODE.size or offset + size > len(raw):
            raise MdxError(f"PRE2 record at {offset} has size {size}")
        emitters.append(_emitter(raw, offset, size, pivots, time, end))
        offset += size
    return emitters


class _Cursor:
    def __init__(self, raw: bytes, offset: int, end: int) -> None:
        self.raw, self.offset, self.end = raw, offset, end

    def take(self, fmt: str) -> tuple:  # type: ignore[type-arg]
        layout = struct.Struct("<" + fmt)
        if self.offset + layout.size > self.end:
            raise MdxError(f"PRE2 record ends inside a field at {self.offset}")
        values = layout.unpack_from(self.raw, self.offset)
        self.offset += layout.size
        return values

    def text(self) -> str:
        (value,) = self.take("260s")
        return str(value.split(b"\0", 1)[0].decode("latin-1"))


def _emitter(raw: bytes, offset: int, size: int, pivots: bytes, time: int, end: int) -> ParticleEmitter:
    node_size, name, object_id, _parent, flags = _NODE.unpack_from(raw, offset + 4)
    if node_size < _NODE.size or 4 + node_size + 4 > size:
        raise MdxError(f"PRE2 node at {offset} has size {node_size}")
    if object_id < 0 or (object_id + 1) * _PIVOT.size > len(pivots):
        raise MdxError(f"emitter object {object_id} has no pivot")
    cursor = _Cursor(raw, offset + 4 + node_size + 4, offset + size)
    (emitter_type,) = cursor.take("I")
    speed, variation, latitude, longitude, gravity, zsource, life, rate, length, width = cursor.take("10f")
    rows, columns, style = cursor.take("3I")
    tail_length, middle_time = cursor.take("2f")
    color = cursor.take("9f")
    alphas = cursor.take("3B")
    scales = cursor.take("3f")
    cells = cursor.take("12I")
    blend_mode, texture, priority_plane, replaceable_id = cursor.take("IIiI")
    geometry_model = cursor.text()
    recursion_model = cursor.text()
    twinkle_fps, twinkle_on_off, twinkle_min, twinkle_max, ivel_scale = cursor.take("5f")
    tumble = cursor.take("6f")
    drag, spin = cursor.take("2f")
    wind = cursor.take("4f")
    follow = cursor.take("4f")
    (spline_count,) = cursor.take("I")
    if spline_count > MAX_KEYS:
        raise MdxError(f"emitter {object_id} has {spline_count} spline points")
    spline = tuple(cursor.take("3f") for _ in range(spline_count))
    (squirts,) = cursor.take("I")
    tracks = _tracks(cursor)
    values = {
        "rate": rate,
        "gravity": gravity,
        "latitude": latitude,
        "longitude": longitude,
        "variation": variation,
        "length": length,
        "width": width,
        "speed": speed,
        "zsource": zsource,
        "life": life,
        "visibility": 1.0,
    }
    for tag, track in tracks.items():
        field_name = TRACK_FIELDS[tag]
        values[field_name] = track_value(track, time, end, values[field_name])
    return ParticleEmitter(
        object_id=object_id,
        name=name.split(b"\0", 1)[0].decode("latin-1"),
        flags=flags,
        emitter_type=emitter_type,
        position=_PIVOT.unpack_from(pivots, object_id * _PIVOT.size),
        speed=values["speed"],
        variation=values["variation"],
        latitude=values["latitude"],
        longitude=values["longitude"],
        gravity=values["gravity"],
        zsource=values["zsource"],
        life=values["life"],
        rate=values["rate"],
        length=values["length"],
        width=values["width"],
        rows=rows,
        columns=columns,
        style=style,
        tail_length=tail_length,
        middle_time=middle_time,
        colors=(color[0:3], color[3:6], color[6:9]),
        alphas=alphas,
        scales=scales,
        cells=cells,
        blend_mode=blend_mode,
        texture=texture,
        priority_plane=priority_plane,
        replaceable_id=replaceable_id,
        geometry_model=geometry_model,
        recursion_model=recursion_model,
        twinkle=(twinkle_fps, twinkle_on_off, twinkle_min, twinkle_max),
        ivel_scale=ivel_scale,
        tumble=tumble,
        drag=drag,
        spin=spin,
        wind=wind,
        follow=follow,
        spline=spline,
        squirts=squirts,
        visibility=values["visibility"],
        tracks=tracks,
    )


def _tracks(cursor: _Cursor) -> dict[str, Track]:
    tracks: dict[str, Track] = {}
    while cursor.offset < cursor.end:
        (raw_tag,) = cursor.take("4s")
        tag = raw_tag.decode("latin-1")
        if tag not in TRACK_FIELDS:
            raise MdxError(f"unknown PRE2 track {tag!r}")
        count, interpolation, global_sequence = cursor.take("IIi")
        if count > MAX_KEYS:
            raise MdxError(f"track {tag} has {count} keys")
        keys = []
        for _ in range(count):
            key_time, value = cursor.take("if")
            if interpolation >= 2:
                cursor.take("2f")
            keys.append((key_time, value))
        tracks[tag] = Track(interpolation, global_sequence, tuple(keys))
    return tracks
