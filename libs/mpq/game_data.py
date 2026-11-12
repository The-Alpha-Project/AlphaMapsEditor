#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Owner of the client's game data: "give me file X", wherever X lives.

    with GameData(data_dir) as game:
        game.exists(r"DBFilesClient\\Map.dbc") -> bool
        game.locate(name) -> FileLocation | None
        with game.open(name) as f:      # GameFile: size, read(offset, length), read_all()
            ...
        game.read(name) -> bytes
        game.names() -> list[str]

The 0.5.3 client keeps files in three places. A name is resolved in this
order, and the first hit wins:

    1. a base archive in data_dir (dbc.MPQ, texture.MPQ, ...), indexed
       through each archive's (listfile)
    2. a single-file archive on disk named after the file it holds:
       World/Maps/Azeroth/Azeroth.wdt.MPQ holds "Azeroth.wdt", stored
       under its bare name with no listfile
    3. a loose file on disk (textures/Minimap/md5translate.txt)

The directory tree is matched case-insensitively, since the client was
built for Windows and its folder names do not match the names in the data.
"""

import os
from collections.abc import Iterator
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from types import TracebackType
from typing import Protocol, Self

from libs.mpq.archive import MpqArchive
from libs.mpq.errors import MpqError
from libs.mpq.file import MpqFile

ARCHIVE_SUFFIX = ".MPQ"
MAX_DISK_FILES = 100_000  # the 0.5.3 Data folder has about 550


class Source(StrEnum):
    BASE_ARCHIVE = "base_archive"
    SINGLE_ARCHIVE = "single_archive"
    LOOSE = "loose"


@dataclass(frozen=True, slots=True)
class FileLocation:
    name: str  # as given by the listfile or derived from the disk path
    source: Source
    container: Path  # the archive, or the loose file itself


class GameFile(Protocol):
    name: str

    @property
    def size(self) -> int: ...

    def read(self, offset: int, length: int) -> bytes: ...

    def read_all(self) -> bytes: ...

    def close(self) -> None: ...

    def __enter__(self) -> Self: ...

    def __exit__(
        self, kind: type[BaseException] | None, value: BaseException | None, trace: TracebackType | None
    ) -> None: ...


def normalize(name: str) -> str:
    return name.replace("/", "\\").upper()


class GameData:
    def __init__(self, data_dir: Path) -> None:
        if not data_dir.is_dir():
            raise MpqError(f"game data directory not found: {data_dir}")
        self.data_dir = data_dir
        self.shadowed: list[str] = []  # names found in more than one base archive
        self._archives: list[MpqArchive] = []
        self._base_index: dict[str, tuple[MpqArchive, str]] = {}
        self._single_index: dict[str, tuple[Path, str]] = {}
        self._loose_index: dict[str, tuple[Path, str]] = {}
        try:
            self._index_disk()
            self._index_base_archives()
        except BaseException:
            self.close()
            raise

    def __enter__(self) -> GameData:
        return self

    def __exit__(
        self, kind: type[BaseException] | None, value: BaseException | None, trace: TracebackType | None
    ) -> None:
        self.close()

    def close(self) -> None:
        for archive in self._archives:
            archive.close()
        self._archives = []

    # --- public ----------------------------------------------------------

    @property
    def base_archives(self) -> list[Path]:
        return [archive.path for archive in self._archives]

    def exists(self, name: str) -> bool:
        return self.locate(name) is not None

    def locate(self, name: str) -> FileLocation | None:
        key = normalize(name)
        if key in self._base_index:
            archive, original = self._base_index[key]
            return FileLocation(original, Source.BASE_ARCHIVE, archive.path)
        if key in self._single_index:
            path, original = self._single_index[key]
            return FileLocation(original, Source.SINGLE_ARCHIVE, path)
        if key in self._loose_index:
            path, original = self._loose_index[key]
            return FileLocation(original, Source.LOOSE, path)
        return None

    def open(self, name: str) -> GameFile:
        key = normalize(name)
        if key in self._base_index:
            archive, original = self._base_index[key]
            return BaseArchiveFile(archive.open(original))
        if key in self._single_index:
            return SingleArchiveFile.open(self._single_index[key][0], self._single_index[key][1])
        if key in self._loose_index:
            return LooseFile(self._loose_index[key][0], self._loose_index[key][1])
        raise MpqError(f"{name} not found in game data")

    def read(self, name: str) -> bytes:
        with self.open(name) as game_file:
            return game_file.read_all()

    def names(self) -> list[str]:
        """Every resolvable name, each once, in resolution order."""
        seen: dict[str, str] = {}
        for index in (self._base_index, self._single_index, self._loose_index):
            for key, (_container, original) in index.items():
                seen.setdefault(key, original)
        return list(seen.values())

    # --- indexing --------------------------------------------------------

    def _index_disk(self) -> None:
        for path in _walk_files(self.data_dir):
            relative = path.relative_to(self.data_dir).as_posix().replace("/", "\\")
            if path.parent == self.data_dir and path.name.upper().endswith(ARCHIVE_SUFFIX):
                self._archives.append(MpqArchive(path))  # base archive
            elif relative.upper().endswith(ARCHIVE_SUFFIX):
                inner = relative[: -len(ARCHIVE_SUFFIX)]
                self._single_index[normalize(inner)] = (path, inner)
            else:
                self._loose_index[normalize(relative)] = (path, relative)
        self._archives.sort(key=lambda archive: archive.path.name.lower())

    def _index_base_archives(self) -> None:
        for archive in self._archives:
            names = archive.listfile()
            if names is None:
                raise MpqError(f"{archive.path.name} has no (listfile); cannot index it")
            for name in names:
                key = normalize(name)
                if key in self._base_index:
                    self.shadowed.append(f"{name} ({archive.path.name})")
                    continue
                if archive.contains(name):
                    self._base_index[key] = (archive, name)


def _walk_files(root: Path) -> Iterator[Path]:
    """All regular files under root, sorted, bounded by MAX_DISK_FILES."""
    count = 0
    for directory, subdirs, files in os.walk(root):
        subdirs.sort()
        for file_name in sorted(files):
            count += 1
            if count > MAX_DISK_FILES:
                raise MpqError(f"more than {MAX_DISK_FILES} files under {root}; wrong data directory?")
            yield Path(directory) / file_name


# --- GameFile implementations --------------------------------------------


class BaseArchiveFile:
    """A file in a base archive; the archive stays open with GameData."""

    def __init__(self, inner: MpqFile) -> None:
        self.name = inner.name
        self._inner = inner

    @property
    def size(self) -> int:
        return self._inner.size

    def read(self, offset: int, length: int) -> bytes:
        return self._inner.read(offset, length)

    def read_all(self) -> bytes:
        return self._inner.read_all()

    def close(self) -> None:
        return None

    def __enter__(self) -> Self:
        return self

    def __exit__(
        self, kind: type[BaseException] | None, value: BaseException | None, trace: TracebackType | None
    ) -> None:
        self.close()


class SingleArchiveFile(BaseArchiveFile):
    """The one file in a *.wdt.MPQ-style archive; owns and closes that archive."""

    def __init__(self, archive: MpqArchive, inner: MpqFile) -> None:
        super().__init__(inner)
        self._archive = archive

    @classmethod
    def open(cls, path: Path, name: str) -> SingleArchiveFile:
        bare = name.rsplit("\\", 1)[-1]
        archive = MpqArchive(path)
        try:
            inner = archive.open(bare)
        except BaseException:
            archive.close()
            raise
        return cls(archive, inner)

    def close(self) -> None:
        self._archive.close()


class LooseFile:
    """A plain file on disk, read with positional reads."""

    def __init__(self, path: Path, name: str) -> None:
        self.name = name
        self._fd = os.open(path, os.O_RDONLY)
        self._size = os.fstat(self._fd).st_size

    @property
    def size(self) -> int:
        return self._size

    def read(self, offset: int, length: int) -> bytes:
        if offset < 0 or length < 0 or offset + length > self._size:
            raise MpqError(f"{self.name}: read {offset}+{length} outside file of {self._size} bytes")
        data = os.pread(self._fd, length, offset)
        if len(data) != length:
            raise MpqError(f"{self.name}: short read")
        return data

    def read_all(self) -> bytes:
        return self.read(0, self._size)

    def close(self) -> None:
        if self._fd >= 0:
            os.close(self._fd)
            self._fd = -1

    def __enter__(self) -> Self:
        return self

    def __exit__(
        self, kind: type[BaseException] | None, value: BaseException | None, trace: TracebackType | None
    ) -> None:
        self.close()
