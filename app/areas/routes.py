#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""HTTP routes for area names. All work goes through AreaOwner.

GET /api/areas?map=<id>   {"map", "areas": [{number, name, zone, x, y, chunks}]}   zones first, then by size
"""

from flask import Blueprint, Response, jsonify, request

from app.areas.owner import AreaOwner


def build_areas_blueprint(owner: AreaOwner) -> Blueprint:
    blueprint = Blueprint("areas", __name__)

    def areas() -> tuple[Response, int]:
        map_id = request.args.get("map", "")
        if not map_id.isdigit():
            return jsonify({"error": "map must be a number"}), 400
        labels = owner.labels(int(map_id))
        return jsonify(
            {
                "map": int(map_id),
                "areas": [
                    {
                        "number": a.number,
                        "name": a.name,
                        "zone": a.zone,
                        "x": a.x,
                        "y": a.y,
                        "chunks": a.chunks,
                    }
                    for a in labels
                ],
            }
        ), 200

    blueprint.add_url_rule("/api/areas", view_func=areas, methods=["GET"])
    return blueprint
