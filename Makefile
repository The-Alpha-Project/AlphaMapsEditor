# Makefile for AlphaMapsEdit (pattern from pandaria_5.4.8_docker)
MAKEFLAGS += --silent

# --- Load environment variables ---
ifneq ("$(wildcard .env)","")
    include .env
    export
endif

# Files the extractor writes in cache/ should belong to you, not root.
export HOST_UID := $(shell id -u)
export HOST_GID := $(shell id -g)

DOCKER_COMPOSE := docker compose
APP := app
TOOLS := extractor
TOOLS_RUN := $(DOCKER_COMPOSE) run --rm $(TOOLS)
PYTHON := python3.15
# glTF-Validator runs in Node; the image tag and tools/gltf-validator/package-lock.json pin it.
NODE_IMAGE := node:22.11.0-alpine
NODE_RUN := docker run --rm -u $(HOST_UID):$(HOST_GID) -e HOME=/tmp -v "$(CURDIR):/srv" \
            -w /srv/tools/gltf-validator $(NODE_IMAGE)
GLTF_SAMPLES := build/gltf-samples
# Browser libraries: tools/web-vendor/package-lock.json pins them; make vendor copies the files
# web/ imports into web/vendor/ (served by nginx through the importmap in index.html, no CDN).
VENDOR_RUN := docker run --rm -u $(HOST_UID):$(HOST_GID) -e HOME=/tmp -v "$(CURDIR):/srv" \
              -w /srv/tools/web-vendor $(NODE_IMAGE)
VENDOR_STAMP := web/vendor/.stamp
THREE_PACKAGE := tools/web-vendor/node_modules/three
LEAFLET_PACKAGE := tools/web-vendor/node_modules/leaflet

.DEFAULT_GOAL := help
.PHONY: help deps check env build build-nocache up down restart logs status shell \
        db-init db-migrate promote-migration migrations-status test-db test-stack test-stack-down extract test test-web lint validate-gltf clean-cache vendor

help:
	@echo "Available commands:"
	@echo ""
	@echo "=== Build & Setup ==="
	@echo "  make deps           - Verify required dependencies on this machine"
	@echo "  make build          - Build all images (nginx, app, extractor)"
	@echo "  make build-nocache  - Build all images without cache"
	@echo "  make vendor         - Copy the pinned browser libraries (three.js, Leaflet) into web/vendor/"
	@echo ""
	@echo "=== Services ==="
	@echo "  make up             - Start nginx and app (http://127.0.0.1:$(HTTP_PORT))"
	@echo "  make down           - Stop and remove containers"
	@echo "  make restart        - Restart nginx and app (picks up code changes)"
	@echo "  make logs           - Follow logs for nginx and app"
	@echo "  make status         - Print the startup status as JSON"
	@echo ""
	@echo "=== Database (settings DB; never touches alpha-core's databases) ==="
	@echo "  make db-init        - Create the settings DB if missing and run all migrations"
	@echo "  make db-migrate     - Run migrations newer than schema_version (DB must exist)"
	@echo "  make promote-migration N=\"043 044\" - Approve exactly these pending migrations (moves only them up)"
	@echo "  make migrations-status - Each migration: pending/approved, applied in the test and the real settings DB"
	@echo ""
	@echo "=== Data ==="
	@echo "  make extract        - Bake game data from WOW_DATA_PATH into cache/"
	@echo "                       EXTRACT_ARGS=\"--workers 8 --png-level 1\" overrides the settings"
	@echo "  make clean-cache    - Delete everything in cache/"
	@echo ""
	@echo "=== Development ==="
	@echo "  make check          - Everything below in order: deps, test, lint, validate-gltf"
	@echo "  make test           - Run pytest"
	@echo "  make lint           - Run ruff and mypy (must be clean)"
	@echo "  make validate-gltf  - Run glTF-Validator on sample GLBs and every GLB in cache/ (models, wdl)"
	@echo "  make shell          - Open a shell in the extractor (tool) container"

# --- Guards ---
env:
	@if [ ! -f .env ]; then \
		echo "Error: .env is missing. Run: cp .env.example .env  and edit it."; \
		exit 1; \
	fi

# Run before committing: stops at the first failing part.
check: deps
	$(MAKE) test
	$(MAKE) test-web
	$(MAKE) lint
	$(MAKE) validate-gltf
	@echo "check: test, test-web, lint and glTF validation passed"

deps:
	@echo "Checking required dependencies..."
	@if ! command -v docker >/dev/null 2>&1; then \
		echo "Error: docker is not installed."; exit 1; \
	fi
	@if ! docker compose version >/dev/null 2>&1; then \
		echo "Error: docker compose is missing."; exit 1; \
	fi
	@if ! command -v curl >/dev/null 2>&1; then \
		echo "Error: curl is not installed (used by make status)."; exit 1; \
	fi
	@echo "All dependencies are present."

# --- Build ---
build: env
	$(DOCKER_COMPOSE) --profile tools build

build-nocache: env
	$(DOCKER_COMPOSE) --profile tools build --no-cache

vendor: $(VENDOR_STAMP)

# Redone only when the lock file changes. npm runs in the Node container, never on the host.
$(VENDOR_STAMP): tools/web-vendor/package-lock.json
	$(VENDOR_RUN) npm ci --silent --no-audit --no-fund
	mkdir -p web/vendor/three
	cp $(THREE_PACKAGE)/build/three.module.js $(THREE_PACKAGE)/build/three.core.js \
	   $(THREE_PACKAGE)/LICENSE web/vendor/three/
	mkdir -p web/vendor/leaflet
	cp $(LEAFLET_PACKAGE)/dist/leaflet-src.esm.js $(LEAFLET_PACKAGE)/dist/leaflet.css \
	   $(LEAFLET_PACKAGE)/LICENSE web/vendor/leaflet/
	touch $(VENDOR_STAMP)
	@echo "vendor: three.js $$(grep -o '"version": "[^"]*"' $(THREE_PACKAGE)/package.json) in web/vendor/three/"
	@echo "vendor: Leaflet $$(grep -o '"version": "[^"]*"' $(LEAFLET_PACKAGE)/package.json) in web/vendor/leaflet/"

# --- Services ---
up: env $(VENDOR_STAMP)
	mkdir -p cache
	$(DOCKER_COMPOSE) up -d nginx $(APP)
	@echo "AlphaMapsEdit: http://127.0.0.1:$(HTTP_PORT)"

down: env
	$(DOCKER_COMPOSE) down

restart: env
	$(DOCKER_COMPOSE) restart nginx $(APP)

logs: env
	$(DOCKER_COMPOSE) logs -f nginx $(APP)

status: env
	curl -fsS http://127.0.0.1:$(HTTP_PORT)/api/status; echo

# --- Database ---
db-init: env
	$(TOOLS_RUN) $(PYTHON) -m app.bootstrap.cli init

db-migrate: env
	$(TOOLS_RUN) $(PYTHON) -m app.bootstrap.cli migrate

# Approving pending settings migrations: by number only, never pending/ as a whole (app/bootstrap/migration_admin.py).
# The real settings DB applies a promoted file on the app's next status check, within minutes.
promote-migration: env
	$(TOOLS_RUN) $(PYTHON) -m app.bootstrap.migration_admin promote "$(N)"

migrations-status: env
	$(TOOLS_RUN) $(PYTHON) -m app.bootstrap.migration_admin status $(TEST_SETTINGS_DB)

# --- Test copy (step 4): automated tests that save write only to alpha_world_test, through a second stack ---
# test-db: alpha_world_test made again from alpha_world (only read), and the test settings database
# alphamapsedit_test pointed at it. test-stack: that app (and its nginx) on TEST_PORT; test-stack-down stops it.
TEST_PORT ?= 8056
TEST_SETTINGS_DB := alphamapsedit_test
TEST_ENV := DB_NAME=$(TEST_SETTINGS_DB) HTTP_PORT=$(TEST_PORT)

test-db: env
	$(TEST_ENV) $(TOOLS_RUN) $(PYTHON) -m app.bootstrap.test_world recreate
	@# A running test app announces the edits log's newest batch only at start: after the log is made again, other
	@# pages would skip its new batches 1, 2, ... as seen (web/edits/edit_sync.js). Restarted (nothing when stopped).
	-$(TEST_ENV) $(DOCKER_COMPOSE) -p alphamapsedit-test restart $(APP)

test-stack: test-db
	$(TEST_ENV) $(DOCKER_COMPOSE) -p alphamapsedit-test up -d --force-recreate nginx $(APP)
	@echo "AlphaMapsEdit test stack (alpha_world_test): http://127.0.0.1:$(TEST_PORT)"

test-stack-down: env
	$(TEST_ENV) $(DOCKER_COMPOSE) -p alphamapsedit-test down

# --- Data ---
extract: env
	mkdir -p cache
	$(TOOLS_RUN) $(PYTHON) -m extractor.main $(EXTRACT_ARGS)

clean-cache:
	@echo "Deleting cache/ contents..."
	find cache -mindepth 1 -not -name .gitkeep -not -name README.md -delete

# --- Development ---
test: env
	$(TOOLS_RUN) $(PYTHON) -m pytest

# The page's plain-data modules (no DOM, no three.js) in Node: tests/web/*.test.mjs.
test-web:
	docker run --rm -u $(HOST_UID):$(HOST_GID) -v "$(CURDIR):/srv:ro" -w /srv $(NODE_IMAGE) \
		sh -c "node --test tests/web/*.test.mjs"

lint: env
	$(TOOLS_RUN) sh -c "ruff check . && ruff format --check . && mypy"

# Samples from libs/gltf, plus every GLB the extractor wrote (cache/models, cache/wdl).
validate-gltf: env
	$(TOOLS_RUN) sh -c "PYTHONPATH=. $(PYTHON) tools/gltf-validator/samples.py $(GLTF_SAMPLES)"
	$(NODE_RUN) npm ci --silent --no-audit --no-fund
	$(NODE_RUN) node validate.mjs /srv/$(GLTF_SAMPLES) \
		$(if $(wildcard cache/models),/srv/cache/models) $(if $(wildcard cache/wdl),/srv/cache/wdl)

shell: env
	$(TOOLS_RUN) /bin/bash
