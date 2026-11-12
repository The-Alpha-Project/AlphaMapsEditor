#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Running a step's work items in parallel worker processes.

    run_pool(work, tasks, workers, data_dir, label, batch) -> list of results, in completion order

Each worker opens its own GameData once (open_game_data), since archive
handles cannot cross processes, and `work` reaches it via worker_game().
Work that only reads the cache passes data_dir=None and skips that (about
2 s per worker to index the archives).
The pool uses forkserver, so workers start from a clean interpreter
instead of a copy of the parent.
"""

import logging
import multiprocessing
from collections.abc import Callable
from pathlib import Path

from libs.mpq.game_data import GameData

PROGRESS_MIN = 500  # no progress lines for small batches

log = logging.getLogger("extractor.pool")

_worker_game: GameData | None = None


def run_pool[T, R](
    work: Callable[[T], R], tasks: list[T], workers: int, data_dir: Path | None, label: str, batch: int
) -> list[R]:
    """batch: tasks handed to a worker at a time; larger for many small tasks."""
    if not tasks:
        return []
    results: list[R] = []
    progress_every = max(PROGRESS_MIN, len(tasks) // 10)
    context = multiprocessing.get_context("forkserver")
    initializer = None if data_dir is None else open_game_data
    initargs = () if data_dir is None else (str(data_dir),)
    with context.Pool(workers, initializer=initializer, initargs=initargs) as pool:
        for result in pool.imap_unordered(work, tasks, chunksize=batch):
            results.append(result)
            if len(results) % progress_every == 0:
                log.info("%s: %d / %d", label, len(results), len(tasks))
    assert len(results) == len(tasks)
    return results


def open_game_data(data_dir: str) -> None:
    """Pool initializer: one GameData per worker process."""
    global _worker_game
    _worker_game = GameData(Path(data_dir))


def worker_game() -> GameData:
    assert _worker_game is not None, "not inside a run_pool worker"
    return _worker_game
