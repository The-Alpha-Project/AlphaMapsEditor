# AlphaMapsEdit

A web-based editor for creature and game object spawns in the world database of
[alpha-core](https://github.com/The-Alpha-Project/alpha-core) (World of Warcraft 0.5.3).

Background and architecture: [docs/](docs/).

## Getting started

```bash
cp .env.example .env     # fill in MariaDB and WOW_DATA_PATH
make deps                # docker, compose and curl are present
make build
make up                  # http://127.0.0.1:$HTTP_PORT (run make vendor first: three.js into web/vendor/)
make extract             # bakes the game data into cache/ (step 2)
```

`make` without a target lists every command.

## Services

| Service | Role |
| --- | --- |
| nginx | Serves `web/` and `cache/` (pre-compressed) and proxies `/api/` to app. |
| app | Flask + gunicorn: settings, status, SSE, spawns, movement, locations. |
| extractor | Runs on demand: extraction, tests, lint. |

MariaDB is external; there is no database container. At start the app creates and
migrates its own settings database (`DB_NAME`). alpha-core's databases (`alpha_world`,
`alpha_dbc`) are only read; when they are missing the status page shows "waiting for
alpha-core" and the app connects by itself once they appear.

## Settings migrations

New settings migrations go in `sql/settings/pending/` and run only on the test settings database
until the step is approved. Approve them by number only: `make promote-migration N="043 044"`.
Never move `pending/` as a whole: the real settings database applies a file in `sql/settings/` within
minutes, and that cannot be undone. `make migrations-status` shows where each one stands. Details:
[sql/](sql/).

## Directories

Every top-level directory has its own README: [app/](app/), [libs/](libs/), [extractor/](extractor/),
[web/](web/), [sql/](sql/), [docker/](docker/), [tests/](tests/), [cache/](cache/).
