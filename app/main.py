#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Entry point of the Flask API. Read top-down:

    create_app()  ->  load_config()  ->  bootstrap()  ->  register_routes()

gunicorn calls create_app() (see docker/app/Dockerfile).
main() runs the same thing on Flask's development server.
"""

import logging

import pymysql
from flask import Flask, Response, jsonify

from app.areas.routes import build_areas_blueprint
from app.bootstrap.startup import Services, bootstrap
from app.config import load_config
from app.edits.routes import build_edits_blueprint
from app.events.routes import build_events_blueprint
from app.locations.routes import build_locations_blueprint
from app.quests.routes import build_quests_blueprint
from app.references.routes import build_references_blueprint
from app.search.routes import build_search_blueprint
from app.settings.routes import build_settings_blueprint
from app.spawns.routes import build_spawns_blueprint
from app.status.routes import build_status_blueprint
from app.wowhead.routes import build_wowhead_blueprint

log = logging.getLogger(__name__)

DEV_SERVER_PORT = 8000


def create_app() -> Flask:
    configure_logging()
    config = load_config()
    services = bootstrap(config)

    flask_app = Flask(__name__, static_folder=None)  # nginx serves all static files
    register_routes(flask_app, services)
    return flask_app


def register_routes(flask_app: Flask, services: Services) -> None:
    """Every route the app has. Nothing is registered anywhere else."""
    flask_app.register_blueprint(build_status_blueprint(services.status_board))
    flask_app.register_blueprint(build_settings_blueprint(services.settings))
    flask_app.register_blueprint(build_events_blueprint(services.hub))
    flask_app.register_blueprint(build_spawns_blueprint(services.spawns))
    flask_app.register_blueprint(build_locations_blueprint(services.locations))
    flask_app.register_blueprint(build_areas_blueprint(services.areas))
    flask_app.register_blueprint(build_search_blueprint(services.search))
    flask_app.register_blueprint(build_edits_blueprint(services.edits))
    flask_app.register_blueprint(build_references_blueprint(services.spawns.references))
    flask_app.register_blueprint(build_quests_blueprint(services.spawns.quests))
    flask_app.register_blueprint(build_wowhead_blueprint(services.wowhead))
    flask_app.register_error_handler(pymysql.MySQLError, database_unavailable)


def database_unavailable(error: Exception) -> tuple[Response, int]:
    """A query failed (e.g. MariaDB went away). The status page explains the rest."""
    log.warning("database error during request: %s", error)
    return jsonify({"error": "The database does not answer", "detail": str(error)}), 503


def configure_logging() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")


def main() -> None:
    create_app().run(host="0.0.0.0", port=DEV_SERVER_PORT, threaded=True)


if __name__ == "__main__":
    main()
