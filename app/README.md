# app/

The Flask API. It answers only what changes (settings, status, spawns, movement, locations);
everything static is served by nginx.

Read `main.py` top-down: `create_app()` → `load_config()` → `bootstrap()` → `register_routes()`.

| Directory/file | Responsibility |
| --- | --- |
| `config.py` | Reads the `.env` variables (only what is needed before the database is reached). |
| `database/` | Connection pool and query helpers (`fetch_all`, `fetch_one`, `execute`, `transaction`). No ORM. |
| `bootstrap/` | Start-up, migrations of the settings database, the CLI for `make db-init/db-migrate`. |
| `status/` | Checks (MariaDB, settings database, alpha-core, cache), the status board and `/api/status`. |
| `events/` | SSE: the event hub and `/api/events`. |
| `settings/` | `SettingsOwner`, the one owner of the settings tables, and `/api/settings`. |
| `world/` | Tile manifests and height queries (step 3). |
| `spawns/` | Spawns per map tile, `GET /api/spawns/<map>/<row>_<col>` (`routes.py`). `creatures/owner.py` owns NPC spawns (adding and deleting rows too, `creatures/rows.py` knowing what refers to a spawn, `GET /api/creatures/<id>/references`; a new spawn's panel from `GET /api/creature-templates/<entry>/new-spawn`) (with `creature_addon`: display, equipment, sheath, stand and emote states; one spawn's every column for the NPC inspector, `GET /api/creatures/<spawn id>`, put together in `creatures/detail.py`), `creatures/templates.py` `creature_template`, `creatures/addons.py` `creature_addon`, `creatures/quest_links.py` the creature quest relations, `creatures/types.py` what every NPC column means, `creatures/equipment.py` their weapons and where they hang, `gameobjects/owner.py` GO spawns and one spawn's whole record for the GO inspector (`GET /api/gameobjects/<spawn id>`: spawn and template columns, the quests it starts and ends, its pools; names and data labels as alpha-core reads them in `gameobjects/types.py`), its edit rules (also adding and deleting rows: `gameobjects/rows.py`, which knows what refers to a spawn), and `gameobjects/templates.py` the template search (`GET /api/gameobject-templates`), `overview.py` every spawn of a map as a point for the minimap (`GET /api/spawns/<map>/overview`, through both owners), `creatures/paths.py` the path owners (writing points, and a point's emote as the editor's own script: `creatures/waypoint_scripts.py`, `GET /api/waypoint-scripts`), `creatures/emotes.py` the emote dropdowns (`GET /api/emotes`), `creatures/movement.py` waypoint paths, wanderers and formations (which groups move in formation, whose leader walks) (`GET /api/movement/<map>/<row>_<col>`). All read only. |
| `edits/` | `EditService`, the one way in for writing alpha-core's data: one transaction per save with row locks and a conflict check, InnoDB tables only, the change log in our database, SQL patches, the `edits` SSE topic (`POST /api/edits`, `/api/edits/check`, `GET /api/edits/<batch>`, `/patch.sql`). Each row goes through its owner (the GO spawn owner's edit rules; owners described by column tables share `field_owner.py`, which also adds and deletes whole rows). |
| `quests/` | `QuestTemplates`: a quest's own settings in the NPC and GO panels (`owner.py`; what each column means, the races and classes as bits, `types.py`), `GET /api/quests/<entry>` (its fields, values, labels and every NPC and GO that starts and ends it). Saved through the edit service like every other owner. |
| `wowhead/` | `WowheadReferences`: the Wowhead Classic reference, handed over by the bookmarklet from the user's own browser or pasted (the editor fetches nothing): `bookmarklet.py` checks the bookmarklet's payload, `parse.py` reads a page's map data or coordinate lines, `owner.py` keeps it in our database, converts zone % to world yards (`zone_bounds.json`: 1.12 bounds) with per-zone calibration against our spawns, and finds the gaps; `routes.py` `/api/wowhead/...`. |
| `references/` | `ReferenceOwner`: names for the numbers the editor shows and its lazy searches (quests, spells, factions, displays, traps; made-up names for locks, loot templates, events and page texts), `GET /api/references/<kind>`. Read only. |
| `locations/` | `LocationOwner`: alpha-core's worldports for `.tel` (exact, prefix, fuzzy) and `.tel search`, `GET /api/locations/find` and `/search`, and a map's locations for the minimap, `GET /api/locations?map=`. Read only. |
| `areas/` | `AreaOwner`: AreaTable's names placed where the terrain cache's chunks name them, for the minimap, `GET /api/areas?map=`; the area and zone at a point (the panels' Place), `GET /api/areas/at?map=&x=&y=`. Read only. |
| `search/` | `SearchOwner`: the one search of the world's objects, `GET /api/search` and the settings filter `GET /api/search/settings` (`owner.py`); the query language (`query.py`) and the name matching every search uses (`matching.py`: .tel tiers, word searches, guarded regexes). Read only. |
| `factions/` | `FactionOwner`: FactionTemplate and ChrRaces, an NPC's reaction (hostile, neutral, friendly) by alpha-core's check against every playable race. Read only. |
| `lookups/` | `LookupOwner`, the one owner of display lookups: display id → model, textures, geosets, worn items and attachment points, and emote id → animation (from the extractor's lookup files). |
| `cache/` | `CacheWarmer`: optional warming of the OS page cache with `cache/` at start (`cache.warm_on_start`). |

Rule: every table has exactly one owner class. Everything else goes through the owner.

**Does not live here:** format reading (`libs/`), static files (`web/`), SQL migrations (`sql/`).
