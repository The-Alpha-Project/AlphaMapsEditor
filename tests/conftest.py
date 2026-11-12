#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Shared fixtures for the format tests, which read the real 0.5.3 client.

The client's Data/ folder is mounted read-only at /data/wow in the tools
container (WOW_DATA_PATH in .env). WOW_DATA_DIR overrides that location
when running pytest outside the container. Without client data the
real-file tests are skipped with a reason, never silently passed.
"""

import os
from collections.abc import Iterator
from pathlib import Path

import pytest

from libs.mpq.game_data import GameData

DEFAULT_DATA_DIR = "/data/wow"


def data_dir() -> Path:
    return Path(os.environ.get("WOW_DATA_DIR", DEFAULT_DATA_DIR))


@pytest.fixture(scope="session")
def wow_data_dir() -> Path:
    path = data_dir()
    if not (path / "dbc.MPQ").is_file():
        pytest.skip(f"0.5.3 client data not found at {path} (set WOW_DATA_PATH in .env)")
    return path


@pytest.fixture(scope="session")
def game_data(wow_data_dir: Path) -> Iterator[GameData]:
    with GameData(wow_data_dir) as game:
        yield game
