# docker/

One directory per service with its Dockerfile, plus the service's own configuration files.

| Directory | Service | Contents |
| --- | --- | --- |
| `app/` | app | Python 3.15 + Flask/gunicorn. Starts `app.main:create_app()`. |
| `extractor/` | extractor | Tools image: the extractor, pytest, ruff and mypy. Runs only on demand (`make extract/test/lint/shell`). |
| `nginx/` | nginx | Alpine nginx with brotli, and `nginx.conf`. |

The images hold only Python/nginx and the dependencies. The source is mounted from the host
in `docker-compose.yml`, so a code change needs `make restart`, not `make build`.

**Does not live here:** application code, SQL, game data.

## Logs and one-off runs

Every service's log is capped at 3 x 10 MB (`x-logging` in docker-compose.yml), and nginx does not log
requests for `/cache/` (thousands a minute while flying). One-off commands run as
`docker compose run --rm extractor timeout <seconds> ...`, with the timeout inside the container, so nothing
keeps running after the shell that started it is gone.
