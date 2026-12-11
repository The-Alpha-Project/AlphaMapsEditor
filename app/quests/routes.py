#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Quest routes (the edit UI pass, step 5), read only; edits go through POST /api/edits.

GET /api/quests/<entry>      a quest's visibility and reward settings, its title and what starts and ends it
                             (app/quests/owner.py detail); 404 when there is no such quest
"""

from flask import Blueprint, Response, jsonify

from app.quests.owner import QuestTemplates


def build_quests_blueprint(quests: QuestTemplates) -> Blueprint:
    blueprint = Blueprint("quests", __name__)

    def quest(entry: int) -> tuple[Response, int]:
        found = quests.detail(entry)
        if found is None:
            return jsonify({"error": f"no quest {entry}"}), 404
        return jsonify(found), 200

    blueprint.add_url_rule("/api/quests/<int:entry>", view_func=quest, methods=["GET"])
    return blueprint
