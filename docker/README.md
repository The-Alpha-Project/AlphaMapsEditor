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
