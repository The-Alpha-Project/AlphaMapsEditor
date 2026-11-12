# app/

Flask-API:t. Svarar bara på det som ändras (inställningar, status, senare spawns);
allt statiskt serveras av nginx.

Läs `main.py` uppifrån och ned: `create_app()` → `load_config()` → `bootstrap()` → `register_routes()`.

| Katalog/fil | Ansvar |
| --- | --- |
| `config.py` | Läser `.env`-variablerna (bara det som behövs innan databasen nås). |
| `database/` | Anslutningspool och frågehjälpare (`fetch_all`, `fetch_one`, `execute`, `transaction`). Ingen ORM. |
| `bootstrap/` | Uppstart, migreringar av inställningsdatabasen, CLI för `make db-init/db-migrate`. |
| `status/` | Kontroller (MariaDB, inställnings-DB, alpha-core, cache), statustavlan och `/api/status`. |
| `events/` | SSE: händelsenavet och `/api/events`. |
| `settings/` | `SettingsOwner` – enda ägaren av inställningstabellerna – och `/api/settings`. |
| `world/` | Tile-manifest och höjdfrågor (steg 3). |
| `spawns/creatures/`, `spawns/gameobjects/` | Ägare av creature- respektive GO-spawns (steg 3). |

Regel: varje tabell har exakt en ägarklass. Allt annat går via ägaren.

**Bor inte här:** formatläsning (`libs/`), statiska filer (`web/`), SQL-migreringar (`sql/`).
