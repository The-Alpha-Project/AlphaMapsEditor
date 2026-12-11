#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Wowhead Classic reference routes (2026-12-11). Nothing here fetches from Wowhead: the user's browser
hands the page's map data over (the bookmarklet), or the user pastes the page.

POST /api/wowhead/bookmarklet       the bookmarklet's payload (app/wowhead/bookmarklet.py) -> the reference;
                                    400 {error} when it could not be read
POST /api/wowhead/import            {text, kind?, entry?, map?}: the pasted page read and stored -> the
                                    reference;
                                    400 {error} when nothing could be read
GET  /api/wowhead/<kind>/<entry>?map=   one reference (by entry, else by name) in world yards; 404 when none
GET  /api/wowhead?map=              every stored reference on a map (the overlay)
GET  /api/wowhead/gaps?map=         NPCs with a Wowhead path that walk no path here
GET  /api/wowhead/calibration       per zone: pairs and the error before and after the fit, in yards
"""

from collections.abc import Callable
from typing import Any

from flask import Blueprint, Response, jsonify, request

from app.wowhead.bookmarklet import page_text
from app.wowhead.owner import KINDS, WowheadReferences

MAX_PASTE = 8_000_000  # characters: a saved page with its scripts is a few MB


def _map_arg() -> int | None:
    value = request.args.get("map")
    return int(value) if value is not None and value.lstrip("-").isdigit() else None


def _import(wowhead: WowheadReferences) -> tuple[Response, int]:
    body = request.get_json(silent=True) or {}
    text = body.get("text")
    if not isinstance(text, str) or not text.strip():
        return jsonify({"error": "Paste the page (or its coordinates) first."}), 400
    if len(text) > MAX_PASTE:
        return jsonify({"error": "That is more than a page."}), 400
    kind = body.get("kind") if body.get("kind") in KINDS else None
    entry = body.get("entry") if isinstance(body.get("entry"), int) else None
    map_id = body.get("map") if isinstance(body.get("map"), int) else None
    try:
        return jsonify(wowhead.import_text(text, kind, entry, map_id)), 200
    except ValueError as error:
        return jsonify({"error": str(error)}), 400


def _bookmarklet(wowhead: WowheadReferences) -> tuple[Response, int]:
    if (request.content_length or 0) > MAX_PASTE:
        return jsonify({"error": "That is more than a page."}), 400
    try:
        text = page_text(request.get_json(silent=True))
        return jsonify(wowhead.import_text(text, None, None, None, source="bookmarklet")), 200
    except ValueError as error:
        return jsonify({"error": str(error)}), 400


def build_wowhead_blueprint(wowhead: WowheadReferences) -> Blueprint:
    blueprint = Blueprint("wowhead", __name__)

    def one(kind: str, entry: int) -> tuple[Response, int]:
        found = wowhead.reference(kind, entry, _map_arg()) if kind in KINDS else None
        if found is None:
            return jsonify({"error": f"no Wowhead reference for {kind} {entry}"}), 404
        return jsonify(found), 200

    def per_map(read: Callable[[int], list[dict[str, Any]]]) -> Callable[[], tuple[Response, int]]:
        def answer() -> tuple[Response, int]:
            map_id = _map_arg()
            if map_id is None:
                return jsonify({"error": "map= is needed"}), 400
            return jsonify(read(map_id)), 200

        answer.__name__ = f"wowhead_{read.__name__}"
        return answer

    blueprint.add_url_rule(
        "/api/wowhead/import", "import", view_func=lambda: _import(wowhead), methods=["POST"]
    )
    blueprint.add_url_rule(
        "/api/wowhead/bookmarklet", "bookmarklet", view_func=lambda: _bookmarklet(wowhead), methods=["POST"]
    )
    blueprint.add_url_rule("/api/wowhead/gaps", view_func=per_map(wowhead.gaps), methods=["GET"])
    blueprint.add_url_rule(
        "/api/wowhead/calibration", "calibration", view_func=lambda: (jsonify(wowhead.calibration()), 200)
    )
    blueprint.add_url_rule("/api/wowhead/<kind>/<int:entry>", view_func=one, methods=["GET"])
    blueprint.add_url_rule("/api/wowhead", view_func=per_map(wowhead.references), methods=["GET"])
    return blueprint
