#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""GET /api/references/<kind>?search=<text>&limit=<n> -> [{id, label}]
the editor's lazy searches (read only).

Kinds and sources: app/references/owner.py. A number searches by id.
"""

from flask import Blueprint, Response, jsonify, request

from app.references.owner import ReferenceOwner


def build_references_blueprint(owner: ReferenceOwner) -> Blueprint:
    blueprint = Blueprint("references", __name__)

    def search(kind: str) -> tuple[Response, int]:
        try:
            limit = int(request.args.get("limit", "20"))
            hits = owner.search(kind, request.args.get("search", ""), limit)
        except ValueError as error:
            return jsonify({"error": str(error)}), 400
        return jsonify([{"id": hit.id, "label": hit.label} for hit in hits]), 200

    blueprint.add_url_rule("/api/references/<kind>", view_func=search, methods=["GET"])
    return blueprint
