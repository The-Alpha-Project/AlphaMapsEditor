#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""GET /api/status: the latest snapshot from StatusBoard. Never touches the database."""

from dataclasses import asdict

from flask import Blueprint, Response, jsonify

from app.status.board import StatusBoard


def build_status_blueprint(board: StatusBoard) -> Blueprint:
    blueprint = Blueprint("status", __name__)

    def status() -> Response:
        version, snapshot = board.current()
        return jsonify({"version": version, **asdict(snapshot)})

    blueprint.add_url_rule("/api/status", view_func=status, methods=["GET"])
    return blueprint
