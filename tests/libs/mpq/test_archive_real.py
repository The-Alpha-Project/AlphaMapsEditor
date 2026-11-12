#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""MpqArchive and MpqFile against the real 0.5.3 base archives."""

from pathlib import Path

import pytest

from libs.mpq.archive import MpqArchive
from libs.mpq.errors import MpqError

# Listfile sizes found in the step 2 survey.
EXPECTED_LISTFILE_SIZES = {
    "dbc.MPQ": 109,
    "fonts.MPQ": 4,
    "interface.MPQ": 179,
    "misc.MPQ": 288,
    "model.MPQ": 5545,
    "sound.MPQ": 6426,
    "speech.MPQ": 75,
    "texture.MPQ": 29601,
}


@pytest.mark.parametrize("archive_name", sorted(EXPECTED_LISTFILE_SIZES))
def test_encrypted_listfile_lists_every_file(wow_data_dir: Path, archive_name: str) -> None:
    with MpqArchive(wow_data_dir / archive_name) as archive:
        assert archive.header.format_version == 0
        assert archive.header.sector_size == 4096
        names = archive.listfile()
        assert names is not None
        assert len(names) == EXPECTED_LISTFILE_SIZES[archive_name]
        missing = [name for name in names if not archive.contains(name)]
        assert missing == []


def test_reads_dbc_by_name_case_insensitively(wow_data_dir: Path) -> None:
    with MpqArchive(wow_data_dir / "dbc.MPQ") as archive:
        exact = archive.read("DBFilesClient\\Map.dbc")
        assert exact[:4] == b"WDBC"
        assert archive.read("dbfilesclient/MAP.DBC") == exact


def test_missing_name_raises(wow_data_dir: Path) -> None:
    with MpqArchive(wow_data_dir / "dbc.MPQ") as archive:
        assert not archive.contains("DBFilesClient\\NoSuchTable.dbc")
        with pytest.raises(MpqError, match="not found"):
            archive.open("DBFilesClient\\NoSuchTable.dbc")


def test_range_reads_match_full_read_across_sectors(wow_data_dir: Path) -> None:
    with MpqArchive(wow_data_dir / "dbc.MPQ") as archive:
        mpq_file = archive.open("DBFilesClient\\Spell.dbc")  # about 3.7 MB, ~900 sectors
        full = mpq_file.read_all()
        assert len(full) == mpq_file.size
        for offset, length in ((0, 20), (4090, 12), (8191, 4098), (len(full) - 5, 5), (123457, 40000)):
            assert mpq_file.read(offset, length) == full[offset : offset + length]


def test_range_read_outside_file_raises(wow_data_dir: Path) -> None:
    with MpqArchive(wow_data_dir / "dbc.MPQ") as archive:
        mpq_file = archive.open("DBFilesClient\\Map.dbc")
        with pytest.raises(MpqError, match="outside file"):
            mpq_file.read(mpq_file.size - 2, 4)


def test_not_an_archive_raises(wow_data_dir: Path) -> None:
    with pytest.raises(MpqError, match="bad magic"):
        MpqArchive(wow_data_dir / "Wow.ini")
