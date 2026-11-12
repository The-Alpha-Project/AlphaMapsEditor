#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""One tile of an alpha WDT: the ADT that later versions keep in its own file.

    read_tile(source, entry, doodad_names, wmo_names) -> Tile     names: the WDT's MDNM and MONM

A tile starts at its MAIN offset with five chunks in fixed order, and
MAIN's size covers exactly these:

    MHDR   64 bytes: offsets of the others, counted from MHDR's data
    MCIN   256 x (offset, size, flags, async id); offsets are absolute in the file
    MTEX   texture names, NUL-terminated
    MDDF   doodad placements, 36 bytes each (libs/wdt/placement.py)
    MODF   WMO placements, 64 bytes each

The 256 MCNK chunks follow and are found through MCIN. Each is read on
its own, so a tile costs about 2 MB of reads however large the WDT is.
"""

import struct
from dataclasses import dataclass

from libs.wdt.chunks import Chunk, RandomAccess, WdtError, read_chunk, split_names
from libs.wdt.geometry import CHUNKS_PER_SIDE, CHUNKS_PER_TILE
from libs.wdt.mcnk import TerrainChunk, parse_chunk
from libs.wdt.placement import DoodadPlacement, WmoPlacement, parse_doodads, parse_wmos

MHDR_SIZE = 64
MCIN_ENTRY = struct.Struct("<IIII")
MDDF_ENTRY_SIZE = 36
MODF_ENTRY_SIZE = 64
MAX_MCNK_SIZE = 1 << 20  # largest seen is about 9 KB


@dataclass(frozen=True, slots=True)
class TileEntry:
    row: int
    col: int
    offset: int
    size: int


@dataclass(frozen=True)
class Tile:
    row: int
    col: int
    textures: tuple[str, ...]  # MTEX, as written (backslashes, mixed case)
    doodads: tuple[DoodadPlacement, ...]
    wmos: tuple[WmoPlacement, ...]
    chunks: tuple[TerrainChunk, ...]  # 256, chunk k at index_y = k // 16, index_x = k % 16


def read_tile(source: RandomAccess, entry: TileEntry, doodad_names: list[str], wmo_names: list[str]) -> Tile:
    header = _read_header(source, entry)
    mcin, mtex, mddf, modf = header
    textures = tuple(split_names(source.read(mtex.data_offset, mtex.size)))
    if mddf.size % MDDF_ENTRY_SIZE or modf.size % MODF_ENTRY_SIZE:
        raise WdtError(f"tile {entry.row}_{entry.col}: MDDF {mddf.size} / MODF {modf.size} bytes")
    return Tile(
        row=entry.row,
        col=entry.col,
        textures=textures,
        doodads=tuple(parse_doodads(source.read(mddf.data_offset, mddf.size), doodad_names)),
        wmos=tuple(parse_wmos(source.read(modf.data_offset, modf.size), wmo_names)),
        chunks=_read_chunks(source, mcin, entry, len(textures)),
    )


def _read_header(source: RandomAccess, entry: TileEntry) -> tuple[Chunk, Chunk, Chunk, Chunk]:
    mhdr = read_chunk(source, entry.offset, "MHDR")
    if mhdr.size != MHDR_SIZE:
        raise WdtError(f"tile {entry.row}_{entry.col}: MHDR is {mhdr.size} bytes")
    mcin = read_chunk(source, mhdr.end, "MCIN")
    mtex = read_chunk(source, mcin.end, "MTEX")
    mddf = read_chunk(source, mtex.end, "MDDF")
    modf = read_chunk(source, mddf.end, "MODF")
    if modf.end != entry.offset + entry.size:
        raise WdtError(
            f"tile {entry.row}_{entry.col}: header ends at {modf.end}, MAIN says {entry.offset + entry.size}"
        )
    if mcin.size != MCIN_ENTRY.size * CHUNKS_PER_TILE:
        raise WdtError(f"tile {entry.row}_{entry.col}: MCIN is {mcin.size} bytes")
    offsets = struct.unpack_from("<IIIIII", source.read(mhdr.data_offset, 24))
    expected = (mcin.offset, mtex.offset, mddf.offset, modf.offset)
    found = tuple(mhdr.data_offset + offsets[index] for index in (0, 1, 3, 5))
    if found != expected:
        raise WdtError(f"tile {entry.row}_{entry.col}: MHDR offsets {found} != chunks at {expected}")
    return mcin, mtex, mddf, modf


def _read_chunks(
    source: RandomAccess, mcin: Chunk, entry: TileEntry, texture_count: int
) -> tuple[TerrainChunk, ...]:
    table = source.read(mcin.data_offset, mcin.size)
    chunks = []
    for index in range(CHUNKS_PER_TILE):
        offset, size, _flags, _async = MCIN_ENTRY.unpack_from(table, MCIN_ENTRY.size * index)
        if not 0 < size <= MAX_MCNK_SIZE or offset + size > source.size:
            raise WdtError(f"tile {entry.row}_{entry.col}: MCIN[{index}] = ({offset}, {size})")
        index_y, index_x = divmod(index, CHUNKS_PER_SIDE)
        chunk = parse_chunk(source.read(offset, size), index_x, index_y)
        for layer in chunk.layers:
            if layer.texture >= texture_count:
                raise WdtError(
                    f"tile {entry.row}_{entry.col} chunk {index}: texture {layer.texture} of {texture_count}"
                )
        chunks.append(chunk)
    return tuple(chunks)
