# web/

Klientens HTML, CSS och JavaScript (ES-moduler, inget byggsteg). Serveras av nginx.

| Katalog/fil | Ansvar |
| --- | --- |
| `main.js` | Entrypoint: bygger delarna, kopplar händelser, laddar. |
| `events/` | En `EventSource` för hela sidan; skickar vidare per ämne (settings, status). |
| `settings/` | `LiveSettings` (klientens kopia av inställningarna) och inställningstabellen. |
| `status/` | Statuspanelen. |
| `renderer/`, `streaming/`, `camera/`, `minimap/` | 3D-vyn (steg 3). |

**Bor inte här:** extraherad data (ligger i `cache/` och serveras under `/cache/`).
