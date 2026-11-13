# web/

Klientens HTML, CSS och JavaScript (ES-moduler, inget byggsteg). Serveras av nginx.
three.js och Leaflet är låsta i `tools/web-vendor/package-lock.json` och kopieras till `web/vendor/`
av `make vendor` (körs av `make up`); `index.html` hittar det via en importmap. Ingen CDN.

Läs uppifrån och ned från `main.js`. Varje ansvar har en ägare:

| Katalog/fil | Ansvar |
| --- | --- |
| `main.js` | Entrypoint: bygger delarna, kopplar händelser, startar 3D-vyn när inställningarna finns. Adressen kan ange kamerans start: `/#map=0&x=…&y=…&z=…&facing=…&pitch=…` |
| `events/` | En `EventSource` för hela sidan; skickar vidare per ämne (settings, status). |
| `settings/` | `LiveSettings` (klientens kopia av inställningarna) och inställningstabellen. |
| `status/` | Statuspanelen. |
| `renderer/world_view.js` | 3D-vyn: renderare, scen och frame-loop (kamera → minimap → ljus → uniforms → streaming → himmel → rendering → statistik). |
| `renderer/coordinates.js` | Världsaxlar ↔ three.js-axlar, tiles och avstånd (samma tal som `libs/wdt/geometry.py`). |
| `renderer/map_catalog.js` | Vad cachen har: manifestets sökvägar, kartornas tiles och ljus. |
| `renderer/scene_uniforms.js` | Ljus- och dimvärden som alla material delar, och dimmans GLSL. |
| `camera/` | Flygkameran och dess tangenter. |
| `lights/` | `lights.lit` utvärderat vid kameran och tiden (klientens regler) och himmelsvalvet. |
| `streaming/` | Buffringsringarna, prioriteringen och laddköerna; `wmo_streamer.js` (WMO placements, models, instances, group culling) , `residency.js` (the GPU memory budget: nothing is released before it is reached, then farthest and least recently used first) and `load_failures.js` (failed loads with their file, shown in the stats box). |
| `terrain/` | Fin tile, WDL-tile, terrängshadern och den delade texturarrayen. |
| `liquid/` | Vätskans material. |
| `workers/` | Web Workers som hämtar och avkodar; huvudtråden laddar bara upp till GPU:n. Model GLBs are merged per material in the worker and sent as one buffer; texture mip chains are made there too. |
| `renderer/gpu_uploader.js` | Draws every shader program variant once at start-up (new meshes are not pre-drawn: that stalled, see the file). |
| `models/` | Model textures shared by all models (`model_textures.js`, layers of the texture pool), the merged-mesh table layout and packed geometry (`mesh_table.js`, `packed_geometry.js`), the texture size classes (`texture_sizes.js`). |
| `mdx/` | MDX models (doodads, NPCs, GOs, worn items) and their instanced material; a model variant carries a display's replaceable textures and geosets. |
| `spawns/spawn_markers.js` | Markers for spawns drawn without a model. |
| `renderer/texture_pool.js` | Textures as layers of texture-array pages (creating a texture costs 3-60 ms under ANGLE/Vulkan). |
| `renderer/first_draw_budget.js` | How much new geometry may reach the GPU per frame. |
| `streaming/placement_store.js`, `streaming/doodad_streamer.js` | Tile placements (WMOs and doodads, once by `unique_id`); the doodads fed to a `ModelStreamer`. |
| `streaming/model_streamer.js` | Instanced model variants for doodads and spawns: one InstancedMesh per part, planned on a grid a slice per frame, released by the Residency. |
| `streaming/spawn_store.js`, `streaming/spawn_streamer.js` | NPC and GO spawns per tile from the app; models (with worn items at attachment points) through a `ModelStreamer`, markers where no model is drawn. |
| `wmo/` | WMO models (template and instances, built in slices) and their material: exterior lit by the sun, interior texture x light map, work light. |
| `workers/ram_tier.js` | The RAM tier: decoded tiles, models and textures kept in the tab's memory (`streaming.ram_budget_mb`), least recently used out first. |
| `commands/` | The command box (Enter, lower left), the command owner (`.help`) and `.tel` (teleport by name, search, coords, jump; across maps). |
| `camera/address.js` | The camera position in the page address: read at start, written after a teleport. |
| `stats/` | The stats box (hidden by default, I toggles it; shows the camera position), GPU-tiden (`EXT_disjoint_timer_query_webgl2`) och GPU-minnesräkningen. |
| `minimap/` | Minimappen: liten kvadrat uppe till höger som följer kameran, `m` full screen, `Esc` back, `M` hides the small one. Tiles via loader-workern. |

Färg: klienten ljussätter och blandar i sitt eget (gamma-)färgrum och
`lights.lit` är gjord för det, så three.js färghantering är avstängd och
inget konverteras på vägen ut.

**Bor inte här:** extraherad data (ligger i `cache/` och serveras under `/cache/`).
