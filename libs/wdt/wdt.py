#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""A map's alpha WDT, read one tile at a time.

    wdt = WdtFile(source)                  source: anything with size and read(offset, length)
    wdt.tiles() -> list[TileEntry]         tiles that exist, by row then column
    wdt.read_tile(row, col) -> Tile
    wdt.doodad_names, wdt.wmo_names        the map's MDNM and MONM lists
    wdt.global_wmo                         the WMO of a WMO-only map (dungeons), else None

The file opens with MVER (18), MPHD, MAIN (64 x 64 x 16 bytes: tile
offset, size, flags, padding), MDNM and MONM. MPHD holds the name counts
and the offsets of MDNM and MONM; each count is twice the number of names
in 0.5.3. A WMO-only map follows MONM with one MODF; most such maps have
no tiles, but RazorfenDowns has both.

Only these headers are read when the file is opened: about 70 KB, even
for the 750 MB Azeroth.wdt.
"""

import struct

from libs.wdt.chunks import Chunk, RandomAccess, WdtError, peek_tag, read_chunk, split_names
from libs.wdt.geometry import MAP_TILES
from libs.wdt.placement import WmoPlacement, parse_wmos
from libs.wdt.tile import Tile, TileEntry, read_tile

WDT_VERSION = 18
MAIN_ENTRY = struct.Struct("<IIII")
MPHD_COUNTS = struct.Struct("<IIII")  # doodad count, MDNM offset, WMO count, MONM offset


class WdtFile:
    def __init__(self, source: RandomAccess) -> None:
        self._source = source
        mver = read_chunk(source, 0, "MVER")
        version = struct.unpack("<I", source.read(mver.data_offset, 4))[0]
        if mver.size != 4 or version != WDT_VERSION:
            raise WdtError(f"WDT version {version}, expected {WDT_VERSION}")
        mphd = read_chunk(source, mver.end, "MPHD")
        main = read_chunk(source, mphd.end, "MAIN")
        mdnm = read_chunk(source, main.end, "MDNM")
        monm = read_chunk(source, mdnm.end, "MONM")
        self.doodad_names = split_names(source.read(mdnm.data_offset, mdnm.size))
        self.wmo_names = split_names(source.read(monm.data_offset, monm.size))
        self._check_mphd(mphd, mdnm, monm)
        self.global_wmo: WmoPlacement | None = None
        if peek_tag(source, monm.end) == "MODF":
            modf = read_chunk(source, monm.end, "MODF")
            placements = parse_wmos(source.read(modf.data_offset, modf.size), self.wmo_names)
            if len(placements) != 1:
                raise WdtError(f"a global MODF with {len(placements)} placements")
            self.global_wmo = placements[0]
        self._tiles = self._parse_main(main)

    def tiles(self) -> list[TileEntry]:
        return sorted(self._tiles.values(), key=lambda entry: (entry.row, entry.col))

    def has_tile(self, row: int, col: int) -> bool:
        return (row, col) in self._tiles

    def read_tile(self, row: int, col: int) -> Tile:
        entry = self._tiles.get((row, col))
        if entry is None:
            raise WdtError(f"no tile {row}_{col} in this map")
        return read_tile(self._source, entry, self.doodad_names, self.wmo_names)

    def _check_mphd(self, mphd: Chunk, mdnm: Chunk, monm: Chunk) -> None:
        if mphd.size < MPHD_COUNTS.size:
            raise WdtError(f"MPHD is {mphd.size} bytes")
        counts = MPHD_COUNTS.unpack(self._source.read(mphd.data_offset, MPHD_COUNTS.size))
        expected = (2 * len(self.doodad_names), mdnm.offset, 2 * len(self.wmo_names), monm.offset)
        if counts != expected:
            raise WdtError(f"MPHD {counts} does not match the name lists {expected}")

    def _parse_main(self, main: Chunk) -> dict[tuple[int, int], TileEntry]:
        if main.size != MAIN_ENTRY.size * MAP_TILES * MAP_TILES:
            raise WdtError(f"MAIN is {main.size} bytes")
        table = self._source.read(main.data_offset, main.size)
        tiles: dict[tuple[int, int], TileEntry] = {}
        for index in range(MAP_TILES * MAP_TILES):
            offset, size, _flags, _pad = MAIN_ENTRY.unpack_from(table, MAIN_ENTRY.size * index)
            if offset == 0:
                continue
            if offset + size > self._source.size:
                raise WdtError(f"MAIN[{index}] = ({offset}, {size}) runs past the end of the file")
            row, col = divmod(index, MAP_TILES)
            tiles[(row, col)] = TileEntry(row, col, offset, size)
        return tiles
