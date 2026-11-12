# AlphaMapsEdit

Webbaserad editor för creature- och GO-spawns i världsdatabasen för
[alpha-core](https://github.com/The-Alpha-Project/alpha-core) (World of Warcraft 0.5.3).

Bakgrund och arkitektur: [docs/](docs/).

## Kom igång

```bash
cp .env.example .env     # fyll i MariaDB och WOW_DATA_PATH
make deps               # docker, compose och curl finns
make build
make up                  # http://127.0.0.1:$HTTP_PORT (kör make vendor först: three.js till web/vendor/)
make extract             # bakar speldatan till cache/ (steg 2)
```

`make` utan mål listar alla kommandon.

## Tjänster

| Tjänst | Roll |
| --- | --- |
| nginx | Serverar `web/` och `cache/` (förkomprimerat) och proxar `/api/` till app. |
| app | Flask + gunicorn: inställningar, status, SSE (senare spawns). |
| extractor | Körs på begäran: extraktion, tester, lint. |

MariaDB är extern; det finns ingen databascontainer. Vid start skapar och migrerar
appen sin egen inställningsdatabas (`DB_NAME`). alpha-cores databaser (`alpha_world`,
`alpha_dbc`) läses bara; saknas de visar statussidan "väntar på alpha-core" och appen
kopplar upp automatiskt när de dyker upp.

## Kataloger

Varje toppkatalog har en egen README: [app/](app/), [libs/](libs/), [extractor/](extractor/),
[web/](web/), [sql/](sql/), [docker/](docker/), [tests/](tests/), [cache/](cache/).
