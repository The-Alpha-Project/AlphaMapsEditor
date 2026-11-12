#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Random access to one file inside an MPQ archive.

    MpqFile.size
    MpqFile.read(offset, length) -> bytes   only the sectors that cover the range
    MpqFile.read_all() -> bytes

A file is stored as fixed-size sectors (4096 bytes in 0.5.3), each
compressed on its own, so a range read decompresses only the sectors it
touches. This is what lets the WDT parser read one tile of a 750 MB map
without loading the map. A few recently used sectors are kept, because
neighbouring reads (chunk header, then chunk body) usually share a sector.
"""

import os
import struct
import threading
from collections import OrderedDict

from libs.mpq.compression import decompress_sector
from libs.mpq.crypto import decrypt, file_key
from libs.mpq.errors import MpqError
from libs.mpq.tables import FLAG_FIX_KEY, FLAG_IMPLODE, BlockEntry

SECTOR_CACHE_SIZE = 16


class MpqFile:
    """Read-only view of one archive entry. The owning archive must stay open."""

    def __init__(self, fd: int, name: str, block: BlockEntry, sector_size: int) -> None:
        if block.flags & FLAG_IMPLODE:
            raise MpqError(f"{name}: PKWARE implode is not supported")
        self.name = name
        self._fd = fd
        self._block = block
        self._sector_size = sector_size
        self._key = self._encryption_key()
        self._sector_count = (block.file_size + sector_size - 1) // sector_size
        self._offsets: tuple[int, ...] | None = None
        self._cache: OrderedDict[int, bytes] = OrderedDict()
        self._lock = threading.Lock()

    @property
    def size(self) -> int:
        return self._block.file_size

    def read_all(self) -> bytes:
        return self.read(0, self.size)

    def read(self, offset: int, length: int) -> bytes:
        if offset < 0 or length < 0 or offset + length > self.size:
            raise MpqError(f"{self.name}: read {offset}+{length} outside file of {self.size} bytes")
        if length == 0:
            return b""
        if self._block.single_unit:
            return self._single_unit()[offset : offset + length]
        first = offset // self._sector_size
        last = (offset + length - 1) // self._sector_size
        parts = [self._sector(index) for index in range(first, last + 1)]
        start = offset - first * self._sector_size
        return b"".join(parts)[start : start + length]

    # --- sectors ---------------------------------------------------------

    def _sector(self, index: int) -> bytes:
        with self._lock:
            cached = self._cache.get(index)
            if cached is not None:
                self._cache.move_to_end(index)
                return cached
        data = self._load_sector(index)
        with self._lock:
            self._cache[index] = data
            if len(self._cache) > SECTOR_CACHE_SIZE:
                self._cache.popitem(last=False)
        return data

    def _load_sector(self, index: int) -> bytes:
        assert 0 <= index < self._sector_count
        expected = min(self._sector_size, self.size - index * self._sector_size)
        if self._block.compressed:
            offsets = self._sector_offsets()
            start, end = offsets[index], offsets[index + 1]
        else:
            start = index * self._sector_size
            end = start + expected
        raw = self._pread(start, end - start)
        if self._key is not None:
            raw = decrypt(raw, (self._key + index) & 0xFFFFFFFF)
        if not self._block.compressed:
            return raw
        return decompress_sector(raw, expected)

    def _sector_offsets(self) -> tuple[int, ...]:
        """The table of n+1 sector start offsets that precedes compressed data."""
        if self._offsets is not None:
            return self._offsets
        count = self._sector_count + 1
        raw = self._pread(0, count * 4)
        if self._key is not None:
            raw = decrypt(raw, (self._key - 1) & 0xFFFFFFFF)
        offsets = struct.unpack(f"<{count}I", raw)
        if offsets[0] != count * 4 or offsets[-1] > self._block.compressed_size:
            raise MpqError(f"{self.name}: corrupt sector offset table (wrong name or key?)")
        if any(offsets[i] > offsets[i + 1] for i in range(count - 1)):
            raise MpqError(f"{self.name}: sector offsets are not increasing")
        self._offsets = offsets
        return offsets

    def _single_unit(self) -> bytes:
        """Whole file stored as one unit; cached as sector 0."""
        with self._lock:
            cached = self._cache.get(0)
        if cached is not None:
            return cached
        raw = self._pread(0, self._block.compressed_size)
        if self._key is not None:
            raw = decrypt(raw, self._key)
        data = decompress_sector(raw, self.size) if self._block.compressed else raw
        with self._lock:
            self._cache[0] = data
        return data

    # --- helpers ---------------------------------------------------------

    def _encryption_key(self) -> int | None:
        if not self._block.encrypted:
            return None
        fix_key = bool(self._block.flags & FLAG_FIX_KEY)
        return file_key(self.name, self._block.offset, self._block.file_size, fix_key)

    def _pread(self, relative_offset: int, length: int) -> bytes:
        """Read from the block's position in the archive; positional, so thread-safe."""
        if relative_offset + length > self._block.compressed_size:
            raise MpqError(f"{self.name}: read past end of stored block")
        data = os.pread(self._fd, length, self._block.offset + relative_offset)
        if len(data) != length:
            raise MpqError(f"{self.name}: archive truncated ({len(data)} of {length} bytes)")
        return data
