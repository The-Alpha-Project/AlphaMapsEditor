#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""HTTP routes for named locations. All work goes through LocationOwner.

GET /api/locations/find?name=<text>     {"match": {entry, name, map, x, y, z, orientation, tier} | null}
GET /api/locations/search?text=<text>   {"locations": [{entry, name, map, x, y, z, orientation}]}
"""

from typing import Any

from flask import Blueprint, Response, jsonify, request

from app.locations.owner import Location, LocationOwner


def build_locations_blueprint(owner: LocationOwner) -> Blueprint:
    blueprint = Blueprint("locations", __name__)

    def find() -> Response:
        match = owner.find(request.args.get("name", ""))
        if match is None:
            return jsonify({"match": None})
        return jsonify({"match": {**location_json(match.location), "tier": match.tier}})

    def search() -> Response:
        return jsonify(
            {
                "locations": [
                    location_json(location) for location in owner.search(request.args.get("text", ""))
                ]
            }
        )

    blueprint.add_url_rule("/api/locations/find", view_func=find, methods=["GET"])
    blueprint.add_url_rule("/api/locations/search", view_func=search, methods=["GET"])
    return blueprint


def location_json(location: Location) -> dict[str, Any]:
    return {
        "entry": location.entry,
        "name": location.name,
        "map": location.map_id,
        "x": location.x,
        "y": location.y,
        "z": location.z,
        "orientation": location.orientation,
    }
