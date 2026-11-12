#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The GLB container: a 12-byte header, a JSON chunk and an optional BIN chunk.

    encode_glb(document, binary) -> bytes
    decode_glb(data) -> (document, binary)          for tests and tools

Both chunks are padded to 4 bytes, JSON with spaces and BIN with zeros,
as the glTF 2.0 specification requires.
"""

import json
import struct
from typing import Any

MAGIC = 0x46546C67  # "glTF"
VERSION = 2
CHUNK_JSON = 0x4E4F534A
CHUNK_BIN = 0x004E4942
_HEADER = struct.Struct("<III")
_CHUNK = struct.Struct("<II")


class GlbError(Exception):
    """Data that is not a valid GLB container."""


def encode_glb(document: dict[str, object], binary: bytes) -> bytes:
    text = json.dumps(document, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    text += b" " * (-len(text) % 4)
    chunks = _CHUNK.pack(len(text), CHUNK_JSON) + text
    if binary:
        padded = binary + bytes(-len(binary) % 4)
        chunks += _CHUNK.pack(len(padded), CHUNK_BIN) + padded
    return _HEADER.pack(MAGIC, VERSION, _HEADER.size + len(chunks)) + chunks


def decode_glb(data: bytes) -> tuple[dict[str, Any], bytes]:
    """The JSON document (parsed, so Any) and the BIN chunk."""
    if len(data) < _HEADER.size + _CHUNK.size:
        raise GlbError(f"{len(data)} bytes is too short for a GLB")
    magic, version, length = _HEADER.unpack_from(data, 0)
    if magic != MAGIC or version != VERSION or length != len(data):
        raise GlbError(f"bad GLB header: magic {magic:#x}, version {version}, length {length} of {len(data)}")
    size, kind = _CHUNK.unpack_from(data, _HEADER.size)
    if kind != CHUNK_JSON:
        raise GlbError(f"first chunk is {kind:#x}, not JSON")
    start = _HEADER.size + _CHUNK.size
    document = json.loads(data[start : start + size].decode("utf-8"))
    binary = b""
    position = start + size
    if position < len(data):
        size, kind = _CHUNK.unpack_from(data, position)
        if kind != CHUNK_BIN:
            raise GlbError(f"second chunk is {kind:#x}, not BIN")
        binary = data[position + _CHUNK.size : position + _CHUNK.size + size]
    if not isinstance(document, dict):
        raise GlbError("the JSON chunk is not an object")
    return document, binary
