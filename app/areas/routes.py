#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""HTTP routes for area names. All work goes through AreaOwner.

GET /api/areas?map=<id>   {"map", "areas": [{number, name, zone, x, y, chunks}]}   zones first, then by size
GET /api/areas/at?map=<id>&x=<x>&y=<y>   {"area", "zone"}   the names where (x, y) lies (null where unknown)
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

    def area_at() -> tuple[Response, int]:
        map_id = request.args.get("map", "")
        try:
            x = float(request.args.get("x", ""))
            y = float(request.args.get("y", ""))
        except ValueError:
            return jsonify({"error": "x and y must be numbers"}), 400
        if not map_id.isdigit():
            return jsonify({"error": "map must be a number"}), 400
        area, zone = owner.at(int(map_id), x, y)
        return jsonify({"area": area, "zone": zone}), 200

    blueprint.add_url_rule("/api/areas", view_func=areas, methods=["GET"])
    blueprint.add_url_rule("/api/areas/at", view_func=area_at, methods=["GET"])
    return blueprint
