#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-

import threading

from app.events.hub import EventHub
from app.events.stream import event_stream, format_event


def test_publish_same_version_is_not_a_change() -> None:
    hub = EventHub()
    hub.publish("settings", 3)
    known = hub.snapshot()
    hub.publish("settings", 3)
    assert hub.wait_for_change(known, timeout_seconds=0.01) == known


def test_waiter_wakes_on_publish() -> None:
    hub = EventHub()
    hub.publish("settings", 1)
    known = hub.snapshot()
    timer = threading.Timer(0.05, hub.publish, args=("settings", 2))
    timer.start()
    assert hub.wait_for_change(known, timeout_seconds=5) == {"settings": 2}
    timer.join()


def test_stream_sends_current_versions_first() -> None:
    hub = EventHub()
    hub.publish("status", 4)
    hub.publish("settings", 9)
    stream = event_stream(hub, max_seconds=0)
    assert next(stream).startswith("retry:")
    assert next(stream) == format_event("settings", 9)
    assert next(stream) == format_event("status", 4)


def test_stream_ends_after_max_seconds() -> None:
    hub = EventHub()
    assert len(list(event_stream(hub, max_seconds=0))) == 1  # only the retry line
