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
| `streaming/` | Buffringsringarna, prioriteringen och laddköerna. |
| `terrain/` | Fin tile, WDL-tile, terrängshadern och den delade texturarrayen. |
| `liquid/` | Vätskans material. |
| `workers/` | Web Workers som hämtar och avkodar; huvudtråden laddar bara upp till GPU:n. |
| `stats/` | Statistikrutan, GPU-tiden (`EXT_disjoint_timer_query_webgl2`) och GPU-minnesräkningen. |
| `minimap/` | Minimappen: liten kvadrat uppe till höger som följer kameran, `M` fullbild, `Esc` tillbaka. Tiles via loader-workern. |

Färg: klienten ljussätter och blandar i sitt eget (gamma-)färgrum och
`lights.lit` är gjord för det, så three.js färghantering är avstängd och
inget konverteras på vägen ut.

**Bor inte här:** extraherad data (ligger i `cache/` och serveras under `/cache/`).
