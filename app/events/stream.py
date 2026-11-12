#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Server-Sent Events stream built on EventHub.

Wire format, one event per changed topic:

    event: settings
    data: {"topic": "settings", "version": 7}

The browser reacts by fetching /api/settings (or /api/status) again.
"""

import json
import time
from collections.abc import Iterator

from app.events.hub import EventHub

KEEPALIVE_SECONDS = 15.0
# A stream ends after this long; EventSource in the browser reconnects by
# itself. That puts an upper bound on the loop and frees the thread.
MAX_STREAM_SECONDS = 30 * 60
RECONNECT_DELAY_MS = 2000


def format_event(topic: str, version: int) -> str:
    data = json.dumps({"topic": topic, "version": version})
    return f"event: {topic}\ndata: {data}\n\n"


def event_stream(hub: EventHub, max_seconds: float = MAX_STREAM_SECONDS) -> Iterator[str]:
    """Yield SSE text: the current versions first, then every change."""
    yield f"retry: {RECONNECT_DELAY_MS}\n\n"
    known = hub.snapshot()
    for topic, version in sorted(known.items()):
        yield format_event(topic, version)

    deadline = time.monotonic() + max_seconds
    while time.monotonic() < deadline:
        wait = min(KEEPALIVE_SECONDS, max(0.0, deadline - time.monotonic()))
        current = hub.wait_for_change(known, wait)
        if current == known:
            yield ": keepalive\n\n"
            continue
        for topic, version in sorted(current.items()):
            if known.get(topic) != version:
                yield format_event(topic, version)
        known = current
