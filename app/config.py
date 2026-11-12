#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Configuration that must exist before the database can be reached.

Read once from environment variables (docker compose passes them from .env).
Everything else is a setting in the settings database, owned by app/settings/.
"""

import os
from dataclasses import dataclass
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
SETTINGS_SQL_DIR = PROJECT_ROOT / "sql" / "settings"
CACHE_DIR = PROJECT_ROOT / "cache"

REQUIRED_VARIABLES = ("DB_HOST", "DB_PORT", "DB_USER", "DB_PASSWORD", "DB_NAME")


class ConfigError(Exception):
    """The environment is missing or has invalid values."""


@dataclass(frozen=True)
class DatabaseConfig:
    host: str
    port: int
    user: str
    password: str
    settings_database: str


@dataclass(frozen=True)
class AppConfig:
    database: DatabaseConfig
    settings_sql_dir: Path
    cache_dir: Path


def load_config() -> AppConfig:
    """Read the environment. Raises ConfigError naming every problem at once."""
    missing = [name for name in REQUIRED_VARIABLES if not os.environ.get(name)]
    if missing:
        raise ConfigError(f"Missing environment variables: {', '.join(missing)} (see .env.example)")

    port_text = os.environ["DB_PORT"]
    if not port_text.isdigit():
        raise ConfigError(f"DB_PORT must be a number, got {port_text!r}")

    database = DatabaseConfig(
        host=os.environ["DB_HOST"],
        port=int(port_text),
        user=os.environ["DB_USER"],
        password=os.environ["DB_PASSWORD"],
        settings_database=os.environ["DB_NAME"],
    )
    return AppConfig(database=database, settings_sql_dir=SETTINGS_SQL_DIR, cache_dir=CACHE_DIR)
