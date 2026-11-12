#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Extractor options: settings database first, command line on top.

    load_options(argv) -> ExtractOptions

The settings live in the settings database (extract.workers,
extract.png_compress_level). The extractor migrates that database the same
way the app does, then reads them. A command-line option overrides its
setting. If the database cannot be reached, every option must be given on
the command line; nothing falls back to a hidden default.
"""

import argparse
import logging
from dataclasses import dataclass

import pymysql

from app.bootstrap.migrations import MIGRATION_CONNECTIONS, MigrationError, migrate
from app.config import ConfigError, load_config
from app.database.pool import ConnectionPool, PoolExhaustedError
from app.settings.owner import SettingNotFoundError, SettingsOwner

log = logging.getLogger("extractor.options")

SETTING_WORKERS = "extract.workers"
SETTING_PNG_LEVEL = "extract.png_compress_level"


class OptionsError(Exception):
    """Options could not be determined."""


@dataclass(frozen=True, slots=True)
class ExtractOptions:
    workers: int
    png_compress_level: int


def parse_arguments(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="extractor", description="Bake 0.5.3 game data into cache/.")
    parser.add_argument("--workers", type=int, help=f"overrides the setting {SETTING_WORKERS}")
    parser.add_argument("--png-level", type=int, help=f"overrides the setting {SETTING_PNG_LEVEL}")
    return parser.parse_args(argv)


def load_options(argv: list[str]) -> ExtractOptions:
    args = parse_arguments(argv)
    workers: int | None = args.workers
    png_level: int | None = args.png_level
    if workers is None or png_level is None:
        settings = read_settings()
        workers = workers if workers is not None else settings[SETTING_WORKERS]
        png_level = png_level if png_level is not None else settings[SETTING_PNG_LEVEL]
    if not 1 <= workers <= 64:
        raise OptionsError(f"workers must be 1-64, got {workers}")
    if not 0 <= png_level <= 9:
        raise OptionsError(f"PNG level must be 0-9, got {png_level}")
    return ExtractOptions(workers=workers, png_compress_level=png_level)


def read_settings() -> dict[str, int]:
    try:
        config = load_config()
        server_pool = ConnectionPool(config.database, database=None, max_size=MIGRATION_CONNECTIONS)
        migrate(config.database, server_pool, config.settings_sql_dir, create_if_missing=True)
        pool = ConnectionPool(config.database, database=config.database.settings_database, max_size=1)
        owner = SettingsOwner(pool)
        values = {key: owner.get_value(key) for key in (SETTING_WORKERS, SETTING_PNG_LEVEL)}
    except (
        ConfigError,
        MigrationError,
        SettingNotFoundError,
        PoolExhaustedError,
        pymysql.MySQLError,
    ) as error:
        raise OptionsError(
            f"cannot read extractor settings from the settings database ({error}); "
            "fix DB_* in .env, or pass --workers and --png-level"
        ) from error
    result: dict[str, int] = {}
    for key, value in values.items():
        if not isinstance(value, int) or isinstance(value, bool):
            raise OptionsError(f"setting {key} is not an integer: {value!r}")
        result[key] = value
    log.info("settings: %s", result)
    return result
