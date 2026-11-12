#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Writing files into cache/.

    write_atomic(path, data)          temp file + rename, so a reader never sees half a file
    write_served(path, data)          write_atomic, plus .gz and .br next to it
    remove_served(path)               the file and its compressed siblings
    remove_old_versions(step_dir, keep)   v<N> directories other than keep

nginx serves .gz / .br with gzip_static / brotli_static and never
compresses on the fly, so everything nginx serves is compressed here.
Formats that are already compressed (PNG) are exempt: gzip and brotli win
about 1 % on them and the extra files would double the cache's file count.

Brotli quality 11 is used up to BROTLI_BEST_LIMIT bytes and quality 9
above it: on a 1.1 MB terrain mesh, 11 takes 2.5 s for 341 KB and 9 takes
0.05 s for 421 KB, so 11 would dominate the terrain step's time.
"""

import gzip
import logging
import os
import re
import shutil
from pathlib import Path

import brotli

ALREADY_COMPRESSED_SUFFIXES = frozenset({".png"})
COMPRESSED_SUFFIXES = (".gz", ".br")
BROTLI_BEST_LIMIT = 256 * 1024
VERSION_DIR = re.compile(r"^v\d+$")

log = logging.getLogger("extractor.output")


def write_atomic(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    temporary.write_bytes(data)
    os.replace(temporary, path)


def write_served(path: Path, data: bytes) -> None:
    write_atomic(path, data)
    if path.suffix.lower() in ALREADY_COMPRESSED_SUFFIXES:
        return
    write_atomic(path.with_name(path.name + ".gz"), gzip.compress(data, compresslevel=9, mtime=0))
    quality = 11 if len(data) <= BROTLI_BEST_LIMIT else 9
    write_atomic(path.with_name(path.name + ".br"), brotli.compress(data, quality=quality))


def remove_served(path: Path) -> None:
    for candidate in (path, *(path.with_name(path.name + suffix) for suffix in COMPRESSED_SUFFIXES)):
        candidate.unlink(missing_ok=True)


def remove_old_versions(step_dir: Path, keep: str) -> None:
    """After a successful run: delete the step's other v<N> directories."""
    for child in sorted(step_dir.iterdir()):
        if child.is_dir() and VERSION_DIR.match(child.name) and child.name != keep:
            log.info("removing old output %s", child)
            shutil.rmtree(child)
