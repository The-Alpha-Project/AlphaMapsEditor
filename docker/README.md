# docker/

En katalog per tjänst med dess Dockerfile, plus tjänstens egna konfigurationsfiler.

| Katalog | Tjänst | Innehåll |
| --- | --- | --- |
| `app/` | app | Python 3.15 + Flask/gunicorn. Startar `app.main:create_app()`. |
| `extractor/` | extractor | Verktygsimage: extractorn, pytest, ruff och mypy. Körs bara på begäran (`make extract/test/lint/shell`). |
| `nginx/` | nginx | Alpine-nginx med brotli, och `nginx.conf`. |

Imagerna innehåller bara Python/nginx och beroenden. Källkoden monteras från värden
i `docker-compose.yml`, så kodändringar kräver `make restart`, inte `make build`.

**Bor inte här:** applikationskod, SQL, speldata.

## Logs and one-off runs

Every service's log is capped at 3 x 10 MB (`x-logging` in docker-compose.yml), and nginx does not log
requests for `/cache/` (thousands a minute while flying). One-off commands run as
`docker compose run --rm extractor timeout <seconds> ...`, with the timeout inside the container, so nothing
keeps running after the shell that started it is gone.
