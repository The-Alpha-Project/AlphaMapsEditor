#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""HTTP routes for settings. All work goes through SettingsOwner.

GET /api/settings          {"version": N, "settings": [...]}
PUT /api/settings/<key>    body {"value": "..."}  ->  the updated setting
"""

from typing import Any

from flask import Blueprint, Response, jsonify, request

from app.settings.owner import Setting, SettingNotFoundError, SettingsOwner
from app.settings.values import SettingValueError


def build_settings_blueprint(owner: SettingsOwner) -> Blueprint:
    blueprint = Blueprint("settings", __name__)

    def list_settings() -> Response:
        version = owner.version()
        settings = [setting_to_json(setting) for setting in owner.list_settings()]
        return jsonify({"version": version, "settings": settings})

    def update_setting(key: str) -> tuple[Response, int]:
        body = request.get_json(silent=True)
        if not isinstance(body, dict) or not isinstance(body.get("value"), str):
            return jsonify({"error": 'body must be JSON: {"value": "<text>"}'}), 400
        try:
            setting = owner.update(key, body["value"])
        except SettingNotFoundError:
            return jsonify({"error": f"unknown setting {key}"}), 404
        except SettingValueError as error:
            return jsonify({"error": str(error)}), 400
        return jsonify(setting_to_json(setting)), 200

    blueprint.add_url_rule("/api/settings", view_func=list_settings, methods=["GET"])
    blueprint.add_url_rule("/api/settings/<key>", view_func=update_setting, methods=["PUT"])
    return blueprint


def setting_to_json(setting: Setting) -> dict[str, Any]:
    return {
        "key": setting.key,
        "category": setting.category,
        "type": setting.value_type,
        "value": setting.value,
        "default": setting.default_value,
        "live": setting.is_live,
        "pending_restart": setting.pending_restart,
        "min": setting.rules.min_value,
        "max": setting.rules.max_value,
        "allowed": list(setting.rules.allowed_values),
        "description": setting.description,
    }
