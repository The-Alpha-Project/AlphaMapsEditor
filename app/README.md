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
| `spawns/` | Spawns per map tile, `GET /api/spawns/<map>/<row>_<col>` (`routes.py`). `creatures/owner.py` owns NPC spawns (with `creature_addon`), `creatures/equipment.py` their weapons and where they hang, `gameobjects/owner.py` GO spawns, `creatures/movement.py` waypoint paths, wanderers and formations (which groups move in formation, whose leader walks) (`GET /api/movement/<map>/<row>_<col>`). All read only. |
| `locations/` | `LocationOwner`: alpha-core's worldports for `.tel` (exact, prefix, fuzzy) and `.tel search`, `GET /api/locations/find` and `/search`. Read only. |
| `lookups/` | `LookupOwner`, the one owner of display lookups: display id → model, textures, geosets, worn items and attachment points (from the extractor's lookup files). |

Regel: varje tabell har exakt en ägarklass. Allt annat går via ägaren.

**Bor inte här:** formatläsning (`libs/`), statiska filer (`web/`), SQL-migreringar (`sql/`).
