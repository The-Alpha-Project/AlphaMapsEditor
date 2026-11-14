#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Animation tracks, sequences and global sequences of an MDX model, as the 0.5.3 client reads them.

    sequences(model)          -> list[Sequence]      SEQS
    global_sequences(model)   -> list[int]           GLBS (lengths in milliseconds)
    still_time(model)         -> int                 the start of the first Stand sequence, else of the first
    read_track(raw, offset, kind) -> (Track, next offset)

Layouts (Engine/Source/MDLFile: Sequences.cpp, BinHandlers.cpp; Tempest/c4quaternioncompressed.h):

    SEQS   count (u32), 140 bytes per sequence: name[80], start, end (i32), move speed, flags (1: NonLooping),
           bounds radius, min and max (floats), frequency, replay start and end, blend time
    GLBS   one u32 length per global sequence
    track  key count (u32), interpolation (u32: 0 none, 1 linear, 2 hermite, 3 bezier), global
           sequence (i32, -1 none), then per key: time (i32), the value, and from hermite on an in
           and an out tangent of the same kind. A value is 1 float (scalars), 3 floats (vectors) or a
           packed quaternion (8 bytes): x the top 22 bits signed x 2^-21, y and z the next two 21-bit
           fields signed x 2^-20, w = sqrt(1 - x^2 - y^2 - z^2) (0 when that is about 0), never
           negative.

The client evaluates a track per sequence over the keys inside [start, end]: none there gives the
default (identity); one key holds; otherwise the key at or before the time and the next one,
wrapping from the last to the first (web/mdx/mdx_tracks.js).
"""

import math
import struct
from dataclasses import dataclass
from enum import IntEnum

from libs.mdx.model import MdxError, MdxModel

_SEQUENCE_SIZE = 140
_FREQUENCY_AT = 124  # name[80], start, end, move speed, flags, bounds radius, min[3], max[3]
_TRACK = struct.Struct("<IIi")
MAX_KEYS = 1 << 16


class Kind(IntEnum):
    SCALAR = 1
    VECTOR = 3
    QUATERNION = 4  # packed in 8 bytes, unpacked to (x, y, z, w)


class Interpolation(IntEnum):
    NONE = 0
    LINEAR = 1
    HERMITE = 2
    BEZIER = 3


@dataclass(frozen=True)
class Sequence:
    name: str
    start: int
    end: int
    flags: int = 0  # 1: NonLooping (MDLFile/Sequences.cpp)
    move_speed: float = 0.0  # yards a second the animation covers (the client scales Walk and Run by it)
    frequency: float = 0.0  # share of picks among the animation's variations (0: an equal share of the rest)
    replay: tuple[int, int] = (
        0,
        0,
    )  # extra loops before the next pick: drawn from [low, high] when it starts


@dataclass(frozen=True)
class Key:
    time: int
    value: tuple[float, ...]
    in_tangent: tuple[float, ...] | None = None
    out_tangent: tuple[float, ...] | None = None


@dataclass(frozen=True)
class Track:
    interpolation: int
    global_sequence: int  # -1: the model's sequences
    keys: tuple[Key, ...]


def sequences(model: MdxModel) -> list[Sequence]:
    raw = model.chunks.get("SEQS", b"")
    if len(raw) < 4:
        return []
    count = struct.unpack_from("<I", raw, 0)[0]
    if 4 + count * _SEQUENCE_SIZE > len(raw):
        raise MdxError(f"SEQS says {count} sequences in {len(raw)} bytes")
    found = []
    for index in range(count):
        offset = 4 + index * _SEQUENCE_SIZE
        name = raw[offset : offset + 80].split(b"\0", 1)[0].decode("latin-1")
        start, end, speed, flags = struct.unpack_from("<iifI", raw, offset + 80)
        frequency, replay_low, replay_high = struct.unpack_from("<fII", raw, offset + _FREQUENCY_AT)
        found.append(
            Sequence(
                name,
                int(start),
                int(end),
                int(flags),
                float(speed),
                float(frequency),
                (replay_low, replay_high),
            )
        )
    return found


def global_sequences(model: MdxModel) -> list[int]:
    raw = model.chunks.get("GLBS", b"")
    if len(raw) % 4:
        raise MdxError(f"GLBS is {len(raw)} bytes")
    return [int(value) for value in struct.unpack_from(f"<{len(raw) // 4}I", raw, 0)]


def still_sequence(model: MdxModel) -> Sequence | None:
    """The sequence a frozen model shows: the first named Stand..., else the first."""
    found = sequences(model)
    for sequence in found:
        if sequence.name.lower().startswith("stand"):
            return sequence
    return found[0] if found else None


def still_time(model: MdxModel) -> int:
    sequence = still_sequence(model)
    return sequence.start if sequence is not None else 0


def read_track(raw: bytes, offset: int, kind: Kind) -> tuple[Track, int]:
    """The track whose header starts at offset (after its tag); returns it and the offset after it."""
    if offset + _TRACK.size > len(raw):
        raise MdxError(f"track header at {offset} runs past the end")
    count, interpolation, global_sequence = _TRACK.unpack_from(raw, offset)
    if count > MAX_KEYS or interpolation > Interpolation.BEZIER:
        raise MdxError(f"track at {offset}: {count} keys, interpolation {interpolation}")
    value_size = 8 if kind == Kind.QUATERNION else 4 * kind
    spline = interpolation >= Interpolation.HERMITE
    key_size = 4 + value_size * (3 if spline else 1)
    cursor = offset + _TRACK.size
    if cursor + count * key_size > len(raw):
        raise MdxError(f"track at {offset}: {count} keys of {key_size} bytes run past the end")
    keys = []
    for _ in range(count):
        time = struct.unpack_from("<i", raw, cursor)[0]
        values = [_value(raw, cursor + 4 + index * value_size, kind) for index in range(3 if spline else 1)]
        keys.append(Key(int(time), values[0], values[1] if spline else None, values[2] if spline else None))
        cursor += key_size
    return Track(int(interpolation), int(global_sequence), tuple(keys)), cursor


def _value(raw: bytes, offset: int, kind: Kind) -> tuple[float, ...]:
    if kind != Kind.QUATERNION:
        return tuple(float(value) for value in struct.unpack_from(f"<{int(kind)}f", raw, offset))
    return unpack_quaternion(struct.unpack_from("<q", raw, offset)[0])


def unpack_quaternion(packed: int) -> tuple[float, float, float, float]:
    """C4QuaternionCompressed -> (x, y, z, w)."""
    x = (packed >> 42) * 0.000000476837158203125
    raw_y = ((packed << 22) & 0xFFFFFFFFFFFFFFFF) >> 43
    y = (raw_y - (1 << 21) if raw_y & (1 << 20) else raw_y) * 0.00000095367431640625
    raw_z = packed & 0x1FFFFF
    z = (raw_z - (1 << 21) if raw_z & (1 << 20) else raw_z) * 0.00000095367431640625
    magnitude = x * x + y * y + z * z
    w = 0.0 if abs(magnitude - 1.0) < 0.00000095367432 else math.sqrt(max(0.0, 1.0 - magnitude))
    return (x, y, z, w)
