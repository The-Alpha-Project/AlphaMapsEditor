#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""EventHub: hands "topic X is now at version N" from watchers to SSE streams.

Design choice (observer over a condition variable): watcher threads publish,
every open SSE stream waits on the same threading.Condition. A stream only
learns the newest version per topic, never a backlog, so a slow browser can
never make memory grow. The browser then fetches the current state itself.
"""

import threading


class EventHub:
    def __init__(self) -> None:
        self._condition = threading.Condition()
        self._versions: dict[str, int] = {}

    def publish(self, topic: str, version: int) -> None:
        """Record a topic's version. Wakes the streams only if it changed."""
        with self._condition:
            if self._versions.get(topic) == version:
                return
            self._versions[topic] = version
            self._condition.notify_all()

    def snapshot(self) -> dict[str, int]:
        with self._condition:
            return dict(self._versions)

    def wait_for_change(self, known: dict[str, int], timeout_seconds: float) -> dict[str, int]:
        """Block until any version differs from `known`, or the timeout passes.

        Returns the current versions either way; the caller compares.
        """
        with self._condition:
            self._condition.wait_for(lambda: self._versions != known, timeout=timeout_seconds)
            return dict(self._versions)
