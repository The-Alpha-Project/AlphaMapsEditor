#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""HTTP route for the search. All work goes through SearchOwner (read only).

GET /api/search?q=<query>&map=<current map>&ignored=0|1&limit=<per type, default 100>
    200 {"query", "total", "counts": {type: n}, "on_map": [[type, id]],
         "hits": [{type, id, entry, name, subname, map, x, y, z, ignored}]}
        types "npc", "go", "tel"; hits on the current map first, at most `limit` per type; on_map: every match
        on the current map
    400 {"error", "position"}   an invalid query: the message and where (0-based)

GET /api/search/settings?q=<query>
    200 {"keys": [setting key]}   the settings whose name, label, description or group match (every one for an
                                  empty query); 400 as above
"""

from typing import Any

from flask import Blueprint, Response, jsonify, request

from app.search.owner import QueryError, SearchOwner

MAX_LIMIT = 1000


def build_search_blueprint(owner: SearchOwner) -> Blueprint:
    blueprint = Blueprint("search", __name__)

    def search() -> tuple[Response, int]:
        text = request.args.get("q", "")
        try:
            map_id = int(request.args.get("map", "0"))
            limit = min(max(int(request.args.get("limit", "100")), 1), MAX_LIMIT)
        except ValueError:
            return jsonify({"error": "map and limit must be numbers", "position": None}), 400
        try:
            result = owner.search(text, map_id, request.args.get("ignored") == "1", limit)
        except QueryError as error:
            return jsonify({"error": error.message, "position": error.position}), 400
        document: dict[str, Any] = {
            "query": text,
            "total": result.total,
            "counts": result.counts,
            "on_map": [list(key) for key in result.on_map],
            "hits": [
                {
                    "type": hit.type,
                    "id": hit.id,
                    "entry": hit.entry,
                    "name": hit.name,
                    "subname": hit.subname,
                    "map": hit.map_id,
                    "x": hit.x,
                    "y": hit.y,
                    "z": hit.z,
                    "ignored": hit.ignored,
                }
                for hit in result.hits
            ],
        }
        return jsonify(document), 200

    blueprint.add_url_rule("/api/search", view_func=search, methods=["GET"])

    def settings() -> tuple[Response, int]:
        try:
            keys = owner.settings(request.args.get("q", ""))
        except QueryError as error:
            return jsonify({"error": error.message, "position": error.position}), 400
        return jsonify({"keys": keys}), 200

    blueprint.add_url_rule("/api/search/settings", view_func=settings, methods=["GET"])
    return blueprint
