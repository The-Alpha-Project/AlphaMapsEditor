#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""GET /api/events: the single SSE endpoint for all topics (settings, status)."""

from flask import Blueprint, Response

from app.events.hub import EventHub
from app.events.stream import event_stream


def build_events_blueprint(hub: EventHub) -> Blueprint:
    blueprint = Blueprint("events", __name__)

    def events() -> Response:
        return Response(
            event_stream(hub),
            mimetype="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    blueprint.add_url_rule("/api/events", view_func=events, methods=["GET"])
    return blueprint
