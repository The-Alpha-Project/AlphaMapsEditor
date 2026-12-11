#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""HTTP routes for saving edits (app/edits/service.py). Nothing else in the app writes alpha-core's data.

POST /api/edits          {"client", "changes": [{owner, key, field, loaded, value}]}
    200 {"batch", "rows": {owner: {key: {column: stored value}}}, "affected"}
    409 {"conflicts": [{owner, key, field, loaded, current, mine, reason ("changed" | "gone")}]}
                        nothing written
    400 {"error"}       refused as a whole (bad input, a MyISAM table, a value the owner refuses)
POST /api/edits/check    {"changes": [...]} -> {"conflicts": [...]}   a draft checked against the database now
GET  /api/edits/<batch>                  {"id", "saved_at", "client", "affected", "changes": [...]}
GET  /api/edits/<batch>/patch.sql        the batch as SQL; ?reverse=1 the SQL that undoes it
"""

from dataclasses import asdict

from flask import Blueprint, Response, jsonify, request

from app.edits.service import Change, EditService, save_or_conflicts


def build_edits_blueprint(service: EditService) -> Blueprint:
    blueprint = Blueprint("edits", __name__)

    def save() -> tuple[Response, int]:
        try:
            body = request.get_json(force=True)
            changes = _changes(body)
            client = str(body.get("client") or "unknown")
            result = save_or_conflicts(service, changes, client)
        except (ValueError, TypeError, KeyError) as error:
            return jsonify({"error": str(error)}), 400
        if isinstance(result, list):
            return jsonify({"conflicts": [asdict(conflict) for conflict in result]}), 409
        return jsonify(asdict(result)), 200

    def check() -> tuple[Response, int]:
        try:
            conflicts = service.check(_changes(request.get_json(force=True)))
        except (ValueError, TypeError, KeyError) as error:
            return jsonify({"error": str(error)}), 400
        return jsonify({"conflicts": [asdict(conflict) for conflict in conflicts]}), 200

    def batch(batch_id: int) -> tuple[Response, int]:
        found = service.batch(batch_id)
        if found is None:
            return jsonify({"error": f"no batch {batch_id}"}), 404
        return jsonify(found), 200

    def patch(batch_id: int) -> Response | tuple[Response, int]:
        reverse = request.args.get("reverse") in ("1", "true")
        text = service.patch(batch_id, reverse)
        if text is None:
            return jsonify({"error": f"no batch {batch_id}"}), 404
        name = f"alphamapsedit_batch{batch_id}{'_reverse' if reverse else ''}.sql"
        return Response(
            text, mimetype="text/plain", headers={"Content-Disposition": f'attachment; filename="{name}"'}
        )

    blueprint.add_url_rule("/api/edits", view_func=save, methods=["POST"])
    blueprint.add_url_rule("/api/edits/check", view_func=check, methods=["POST"])
    blueprint.add_url_rule("/api/edits/<int:batch_id>", view_func=batch, methods=["GET"])
    blueprint.add_url_rule("/api/edits/<int:batch_id>/patch.sql", view_func=patch, methods=["GET"])
    return blueprint


def _changes(body: object) -> list[Change]:
    if not isinstance(body, dict) or not isinstance(body.get("changes"), list):
        raise ValueError("expected {changes: [...]}")
    found = []
    for item in body["changes"]:
        if not isinstance(item, dict):
            raise ValueError("a change is an object")
        found.append(
            Change(
                owner=str(item["owner"]),
                key=int(item["key"]),
                field=str(item["field"]),
                loaded=item.get("loaded"),
                value=item.get("value"),
            )
        )
    return found
