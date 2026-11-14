# AlphaMapsEdit – Arkitektur

Nov 12, 2026 · @Magnus Pettersson

## Syfte och omfattning

AlphaMapsEdit är en webbaserad editor för NPC:er (creatures) och gameobjects (GO) i världsdatabasen för emulatorn alpha-core, som kör World of Warcraft 0.5.3. Editorn läser alpha-cores databaser och klientens egna datafiler, och skriver ändringar tillbaka via en enda ägare per tabell.

Två vyer med olika roller:

- **Minimap (2D)** – främst för orientering: var är jag, var ligger något, hoppa dit.
- **3D-världen** – främst för editering: placera, flytta och granska spawns i sin miljö.

I det här skedet finns inget gränssnitt utöver att rita världen. 3D-vyn fyller sidan med en liten minimap uppe till höger som växlar till fullbild med M; editeringsverktygen bestäms när gränssnittet är på plats. Arkitekturen hålls därför fri från UI-antaganden: minimap och 3D-vy bygger på samma data och samma koordinatsystem, så de kan kombineras på valfritt sätt senare.

## Förhållningslinjer

> ”Den enklaste lösningen vinner alltid, men den behöver alltid vara så komplex som uppgiften kräver. Varken mer eller mindre.”

1. **Snabbt att arbeta i.** Uppstart får vara seg; arbetet får inte vara det. Allt dyrt görs i förväg av extractorn, Flask hanterar bara det som ändras.
2. **Tydlighet före kompakthet.** Hellre fler rader som går att läsa än en smart one-liner. Koden ska gå att ändra om en månad, av någon annan.
3. **Top-down.** Varje entrypoint läses uppifrån och ned: `main()` → `bootstrap()` → `register_routes()`. Ingen dold registrering.
4. **En väg in.** Varje tabell eller resurs har exakt en ägarklass. Andra delar som vill spawna eller ändra går via ägaren, aldrig direkt mot databasen.
5. **DRY via delade bibliotek.** Format­läsning (MPQ, DBC, BLP, WDT, WMO, MDX) finns en gång, i `libs/`, och används av både extractor och app.
6. **Inga designmönster av slentrian.** Ett mönster används bara som ett medvetet, dokumenterat val.

### NASA:s 10 regler som riktlinjer

| Regel (anpassad) | Hur den tillämpas |
| --- | --- |
| Enkelt kontrollflöde | Ingen rekursion, inga dolda hopp, tidiga `return` vid fel |
| Begränsade loopar | Varje loop har en känd övre gräns, särskilt vid fil- och binärparsning |
| Korta funktioner | Riktvärde högst \~60 rader, en uppgift per funktion |
| Assertions | Kontrollera indata och format­antaganden (magic bytes, storlekar) |
| Minsta scope | Variabler deklareras där de används, inga globala tillstånd utöver konfiguration |
| Kontrollera returvärden | Inga tysta `except`, fel loggas eller lyfts med kontext |
| Ingen metaprogrammering | Inga metaklasser, ingen dynamisk import, inga egna magiska decorators |
| Varningar som fel | Linter och typkontroll körs i Makefile och ska vara rena |

Regeln om ingen dynamisk minnesallokering gäller inte i Python och tas inte med.

### Kodkonventioner

- Alla `.py`-filer börjar med:

```python
#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
```

- Typhints överallt, `dataclass` för data som flyttas mellan lager.
- En fil har ett ansvar; filnamnet säger vad den äger.
- Varje toppkatalog har en kort `README.md`: vad som bor här och vad som inte gör det.

## Teknikval

### Supported browsers

Chromium (157 tested) and Firefox-based browsers (Waterfox 6.6.6, on Firefox 140, tested), on Linux with an AMD RX 580 (Mesa). Every visual check and `bench.sh` run is done in both, headless on the same GPU (`shoot.py` drives Chromium over DevTools, `shoot_fx.py` Waterfox over WebDriver BiDi), and both are reported. Requirements: WebGL 2, module workers, `OffscreenCanvas` with a 2D context in workers. GPU time needs `EXT_disjoint_timer_query_webgl2`, which Firefox does not expose; the stats box then says so.

**Image decoding in the workers.** Colour textures (model and terrain textures, minimaps) are decoded with `createImageBitmap` (default alpha handling), and every mip level is drawn from the one before into an `OffscreenCanvas` and read back with `getImageData`, which gives straight (not premultiplied) RGBA in every browser. The earlier path, resizing with `createImageBitmap(bitmap, {premultiplyAlpha: 'none', resizeWidth, ...})`, lost the alpha in Firefox's module worker: the Duskwood spider web (82 % of its texels fully transparent) came back with no transparent texel and drew as a solid sheet, and the lantern glows as rectangles. Terrain alpha and shadow maps are data, not colour, and keep `premultiplyAlpha: 'none'`.

**Failed loads** are recorded with the file (`web/streaming/load_failures.js`): the stats box lists the latest three and the console all. The first one found this way: GLBs of models without geometry have no BIN chunk, which the worker refused (FreeStandingTorch02); they now load as empty models.

| Område | Val | Motivering |
| --- | --- | --- |
| Språk | Python 3.15 | Stabil sedan 9 okt 2026; snabbare JIT och `lazy` imports för kortare uppstart |
| Webbserver (API) | Flask + gunicorn | Bara små JSON-svar för spawns och inställningar |
| Statiska filer | nginx | Serverar förextraherad data förkomprimerad, med långa cache-headers |
| Databas | MariaDB, extern server | alpha-cores databaser + editorns egen inställningsdatabas |
| Databasåtkomst | Handskriven, parametriserad SQL via egen `database/`-modul med pool | Ingen ORM: vi äger inte alpha-cores schema, SQL:en syns i ägarklassen, ingen dold lazy loading |
| DB-drivrutin | PyMySQL | Ren Python, fungerar direkt på 3.15. MariaDB Connector/Python fanns bara som 2.0.0rc2 när steg 1 byggdes |
| Appserver | gunicorn, 1 worker med `gthread` och 32 trådar | En process så att SSE-navet och statusövervakningen delas av alla förfrågningar; trådar räcker för små JSON-svar och långlivade SSE-strömmar |
| 3D-rendering | three.js (WebGL2) | Frustum culling, `InstancedMesh`, LOD, raycasting och glTF-laddare färdigt |
| Minimap | Leaflet med `CRS.Simple` | Färdig tile-visning med zoomnivåer |
| Live-uppdateringar | Server-Sent Events | Enkel push från Flask när inställningar ändras |
| Miljö | Docker + docker compose, Makefile | Samma upplägg som `pandaria_548_docker` |
| nginx-image | Byggs på `alpine` med paketet `nginx-mod-http-brotli` | Den officiella nginx-imagen saknar brotli-modulen, och `brotli_static` behövs för de förkomprimerade filerna |
| Källkod i containrarna | Monteras skrivskyddat (`app/`, `libs/`, `sql/`, `web/`), kopieras inte in | Imagen innehåller bara beroenden; en kodändring kräver `make restart`, inte `make build` |
| Verktygscontainer | `extractor`-tjänsten (profilen `tools`) kör även `db-init`, `db-migrate`, `test`, `lint` och `shell` | Har både körnings- och utvecklingsberoenden; startas bara på begäran, som verktygscontainern i `pandaria_548_docker` |

SQLAlchemy Core (utan ORM) är en möjlig mellanväg om poolhanteringen blir besvärlig, men börjar inte som standard.

## Katalogstruktur

Katalogerna grupperas efter ansvar, inte efter teknisk typ. Den som ska ändra hur NPC-spawns sparas letar i `app/spawns/creatures/`; den som ska ändra hur BLP läses letar i `libs/blp/`.

```text
AlphaMapsEdit/
├── Makefile
├── docker-compose.yml
├── .env.example
├── requirements.txt         # körningsberoenden (app + extractor)
├── requirements-dev.txt     # pytest, ruff, mypy
├── pyproject.toml           # ruff-, mypy- och pytest-inställningar
├── docs/                    # uppdrag och den här arkitekturen
├── docker/                  # en katalog per tjänst: app/, extractor/, nginx/ (Dockerfile, nginx.conf)
├── sql/
│   └── settings/            # 001_schema.sql, 002_defaults.sql ...
├── libs/                    # delade bibliotek, vet inget om Flask/DB
│   ├── mpq/
│   ├── dbc/
│   ├── blp/
│   ├── lit/                 # lights.lit: globalt ljus och områdesljus, dimma och himmel över dygnet
│   ├── wdl/                 # WDL: grov höjdkarta och meshen för terräng på långt håll
│   ├── wdt/                 # alpha-WDT med inbäddade ADT, geometri och koordinater
│   ├── minimap/             # md5translate.txt: vilken hashad BLP som är vilken minimap-tile
│   ├── terrain/             # projektets terrängformat i cache/: mesh, höjdkarta, atlas, layout och vätska
│   ├── wmo/                 # v14: rot (MOMO) och grupper (MOGP)
│   ├── mdx/                 # alphans modellformat (VERS 1300); alla chunkar sparas
│   └── gltf/                # skrivare för glTF/GLB
├── extractor/               # CLI-pipeline
│   ├── main.py
│   ├── pool.py              # processpool, en GameData per process
│   ├── maps.py              # kartorna i Map.dbc som har en WDT
│   ├── models/              # modell → GLB: paths.py, wmo.py och mdx.py
│   └── steps/               # textures.py, terrain.py, models.py, minimap.py, lookups.py
├── app/                     # Flask
│   ├── main.py
│   ├── config.py            # läser .env-variablerna
│   ├── bootstrap/           # uppstart, migreringar, CLI för db-init/db-migrate
│   ├── database/            # pool och frågehjälpare
│   ├── settings/            # ägare av inställningar, API, versionsbevakare
│   ├── events/              # SSE-nav och /api/events (delas av inställningar och status)
│   ├── status/              # kontroller, statustavla, bakgrundsövervakning, /api/status
│   ├── world/               # tile-manifest, höjdfrågor
│   └── spawns/
│       ├── creatures/       # ägare av creature-spawns
│       └── gameobjects/     # ägare av GO-spawns
├── web/                     # klientens JS
│   ├── index.html, styles.css
│   ├── main.js
│   ├── events/              # SSE-klient med återanslutning
│   ├── settings/            # live-inställningar och inställningstabellen
│   ├── status/              # statuspanelen
│   ├── renderer/
│   ├── streaming/           # prioritering, buffringsringar
│   ├── camera/
│   └── minimap/
├── tests/                   # speglar libs/, extractor/, app/
└── cache/                   # genereras av extractorn (volym, ej i git)
```

Spelets datafiler (MPQ) monteras som en skrivskyddad volym och ligger aldrig i repot eller i en image.

`app/status/` och `app/events/` ligger utanför `bootstrap/` och `settings/` eftersom de lever under hela körningen: statusen kontrolleras om med jämna mellanrum (så att ”väntar på alpha-core” går över av sig själv), och samma SSE-ström bär både inställnings- och statushändelser. `web/events/`, `web/settings/` och `web/status/` är klientdelarna till dem.

## Dataflöde

&#91;embedded content: dataflöde · förberedelse och arbete\]

Extractorn bakar speldatan till `cache/` innan arbetet börjar. Under arbetet hämtar webbläsaren allt statiskt från nginx och pratar bara med Flask om det som ändras: spawns och inställningar.

## Delade bibliotek och 0.5.3-formaten

Regeln för `libs/`: ett bibliotek tar emot bytes och returnerar enkel data (dataclasses, listor, numpy-arrayer). Det vet ingenting om Flask, databasen eller projektets sökvägar. Då kan extractor, app och tester använda samma kod, och varje bibliotek kan testas för sig.

0.5.3 skiljer sig mycket från MoP (5.4.8). Från PyPandariaEmu återanvänds främst idéer och struktur, inte kod rakt av.

| Bibliotek | 0.5.3 | MoP 5.4.8 (PyPandariaEmu) | Återanvändning |
| --- | --- | --- | --- |
| `mpq` | MPQ v0 med zlib; åtta basarkiv med krypterad listfile, plus en fil per arkiv (t.ex. `*.wdt.MPQ`) utan listfile | Nyare MPQ-versioner med utökade tabeller | Delvis: grundläsning, hash och dekomprimering |
| `dbc` | WDBC | WDBC/WDB2 med andra fält | Hög: läsaren, nya fältdefinitioner |
| `blp` | BLP2 (palett och DXT1/3/5) | BLP2 | Medel: samma format, men alfavarianterna måste verifieras |
| `wdt` | Monolitisk WDT (MVER 18) med inbäddade ADT/MCNK; normaler lagrade som (−y, z, −x) | Separata ADT-filer | Låg: idén med splat-atlas (16×16 block om 66×66) från Dashboard-exemplet |
| `wmo` | v14 | v17 | Låg |
| `mdx` | MDX (`MDLX`, VERS 1300, Warcraft 3-släkt) | M2 | Ingen |

Detaljerna om filerna, `alpha_dbc` och spawn-tabellerna står i [FORMAT_053.md](FORMAT_053.md).

**Speldata-ägaren.** `libs/mpq/game_data.py` (`GameData`) är den enda vägen till spelets filer. Den svarar på ”ge mig fil X” oavsett om filen ligger i ett basarkiv (hittad via listfile), i ett enskilt `<namn>.MPQ` på disk (där filen bara heter `Azeroth.wdt`), eller som lös fil (`md5translate.txt`). Katalogträdet matchas skiftlägesokänsligt, som på Windows. Filer läses med slumpvis åtkomst: bara de sektorer som en läsning berör packas upp.

**WDT läses per tile.** En kontinents WDT är ungefär 750 MB okomprimerat och läses aldrig in hel. Parsern hoppar till en tile via `MAIN`-offseten och läser bara den tilens chunkar, med begränsade loopar och kontroller av chunk-taggar och storlekar. `WdtFile` tar vad som helst med `size` och `read(offset, längd)`, så den läser direkt ur MPQ-filen.

**Koordinater.** Världsaxlarna är databasens: x norrut, y västerut, z uppåt (högerhänt). `libs/wdt/geometry.py` är den enda platsen som vet hur tile, chunk och punkt ligger i världen. three.js-axlarna (x österut, y uppåt, z söderut) är en ren rotation av dem: (x, y, z)₃ = (−y, z, −x). Klienten roterar därför en grupp och behöver aldrig spegla eller vända trianglarnas ordning.

## Förextrahering

Allt som inte ändras medan man arbetar bakas av extractorn innan webbläsaren öppnas. Resultatet hamnar i `cache/` och serveras statiskt av nginx.

| Data | Bakas till | Vinst |
| --- | --- | --- |
| Texturer (BLP2) | PNG (ev. WebP för storleken) | Webbläsaren kan läsa dem. Möjlig senare optimering: lämna DXT-texturerna komprimerade och ladda dem direkt till GPU:n (`WEBGL_compressed_texture_s3tc`), vilket sparar avkodning och minne |
| Modeller (MDX) och byggnader (WMO v14) | glTF/GLB | three.js laddar dem direkt; kan öppnas i Blender för felsökning |
| Terräng | En binär fil per tile med positions-, normal-, lager- och indexbuffrar; chunkarna ligger efter varandra i den | Laddas rakt in på GPU:n, ingen beräkning i klienten |
| Terrängens texturlager | Alfakartor per chunk i en atlas per tile (PNG), skuggkarta i en egen atlas, texturlista per tile (JSON). Långt håll: minimap-tiles (steg 2.5) | Billig LOD |
| Doodad- och WMO-placeringar | Manifest per tile (JSON) | Klienten vet direkt vad som ska hämtas |
| Höjddata | Kompakt höjdkarta per tile | Snabb markhöjd vid placering av spawns, även i Flask |
| DBC-uppslag som saknas i `alpha_dbc` | JSON (t.ex. `CreatureModelData`: modell-id → `.mdx`) | Se Uppslag nedan |
| Minimap | PNG-tilepyramid | Se Minimap |

Allt utom PNG komprimeras i förväg (gzip och brotli), så att nginx skickar filerna utan att komprimera i farten. PNG är redan komprimerat, och gzip eller brotli vinner bara ungefär 1 % på det. Brotli körs med kvalitet 11 upp till 256 KB och kvalitet 9 över det: för en terrängmesh på 1,1 MB tar kvalitet 11 2,5 s (341 KB) och kvalitet 9 0,05 s (421 KB).

**Modellerna i cache.** `cache/models/v<n>/<sökväg i gemener>.glb`, en GLB per modell (inte per display). Texturerna refereras med relativ URI till `cache/textures/v<n>/`. Därför ingår texturstegets version i modellstegets parametrar: byter texturerna version byggs alla GLB om. En WMO blir en nod per grupp och en primitiv per batch; kollisionstrianglar tas inte med. Doodad-set och doodads (modell, transform i glTF-axlar, färg) och WMO:ns ambientfärg ligger i scenens `extras`. En grupp med vätska får en barnnod `liquid` med platta celler och ett enkelt material per typ (vatten, magma, slem), med typen i `extras.liquid`. `MOCV` (inbakat ljus) är inte `COLOR_0`, eftersom ytterdelarnas färger är nollställda och three.js då skulle göra allt svart; den ligger i stället i det egna attributet `_MOCV`.

**Doodads (step 3.4).** Terrain doodads (MDDF, from the tile placements, kept once by `unique_id`) and the doodads of placed WMOs (doodad set 0 and the placement's set, transformed by the WMO) are drawn as one `InstancedMesh` per model part. Light, as the client's static entities (`MapDoodadDef.cpp`, approximated): outside, the sun as on the terrain; inside a WMO, the doodad's MODD colour from the client's fixed interior direction plus half of it as ambient; the work light shows plain texture. All MDX blend modes (alpha test at 0.75, blend, add, add alpha, modulate, modulate 2x). The six materials with a replaceable texture (set per display) are drawn untextured until displays come in 3.5. Distances: `lod.doodad_render_radius` (500) and `lod.doodad_preload_radius` (800).

**NPCs and GOs (step 3.5).** The app reads `spawns_creatures` and `spawns_gameobjects` per map tile (`GET /api/spawns/<map>/<row>_<col>`: by map, x/y filtered without an index, about 25 ms per tile over the network) and resolves each display through one lookup owner (`app/lookups/owner.py`, which reads the extractor's lookup files). As alpha-core: a spawn shows its first non-zero `spawn_entry` and the template's first non-zero display (alpha-core picks at random; the editor stays stable and lists them all), `creature_addon` (guid = spawn_id) may override the display and sets the weapon mode, the scale is the template's or the display's when that is 0, and a game object turns by its quaternion (from the orientation when `spawn_rotation2` and `3` are 0) and scales by its template size. The page draws each NPC display as an instanced model variant (its skins on replaceable slots 11-13; a humanoid's baked texture on 1, hair on 6, and only its geosets), game objects as their model, and a marker (a small diamond, yellow for NPCs and blue for GOs) wherever no model is drawn: marker mode, beyond `lod.model_render_radius`, a display without a model, or while the model loads. Helmets and shoulder pads (the display's NPC items) and the server's weapons (`creature_equip_template` via the template's and the addon's `equipment_id`) are item models at the base model's attachment points (`ATCH`/`PIVT`, read in the lookups step), placed in the bind pose as the client's link table and sheath rules say (`app/spawns/creatures/equipment.py`). Approximations: no animations (weapons point the way the bind pose holds them), units are lit by the sun indoors too, mounts and display alpha are not drawn, and the seven game object displays that are WMOs (ships, a moonwell) show as markers. The client fills replaceable textures only on units, so game objects and doodads with an empty replaceable slot stay untextured, as in the client. Ignored spawns are hidden; `spawns.show_ignored` shows them dimmed (`spawns.ignored_brightness`).

**Doodad light and billboards (after 3.5).** As the client (`MapLoad.cpp`: `CreateMapObjDefGroupDoodads`): a WMO doodad exists only through a group's doodad references (`MODR`; every doodad of every 0.5.3 WMO is referenced) and is interior-lit (its `MODD` colour) when an interior group references it, sun-lit otherwise. Before, every WMO doodad was interior-lit, which turned the statues on Stormwind's gate bridge dark. Vertices hung on billboarded bones (`BONE` flag 0x08: a lantern's glow quad, the three flames of a candelabra) turn to face the camera around their own bone's pivot in the vertex shader; the pivot is per vertex (GLB attribute `_PIVOT`, from GNDX/MTGC/MATS and PIVT), because one geoset can hold several flames on several bones. The layers keep their own blend (the glows are alpha or additive blends without depth writes). Drawn fixed, a glow quad showed as a faint rectangle at slanted angles, where small mip levels average its alpha out. Lock-axis billboards are not handled. Game objects the client draws nothing for come in two kinds: real objects with display 0 (traps, triggers) get a small, pale, half-transparent marker, so they can be found and selected (`render.show_invisible_objects`, on); models of particle emitters or ribbons only get none unless `render.show_effect_markers` (off) is on. Terrain placements are also created through each chunk's `MCRF` in the client; all 155 913 doodads in Azeroth are referenced there, and a few WMO listings are not (checked, not yet acted on).

**WMO light (decided in step 3.3, replacing the 2.6e decision).** As the 0.5.3 client (`WorldClient/MapObjRender.cpp`):

- **Interior or exterior** is decided by `flags & 0x48`: a group with 0x08 or 0x40 is exterior, any other group is interior. *The 2.6e rule (interior = no 0x08) was wrong:* it made 197 exterior groups interior, among them 93 of Stormwind's 313. Fixed in models v4.
- **Per batch, not per group.** The MOGP header holds two tables of four batch ranges (interior, exterior). An interior group draws its interior batches unlit and its exterior batches (125 groups have some: windows and the like) lit by the sun; an exterior group draws all its batches lit by the sun.
- **Interior light is the light map** (MOLM/MOLD/MOLV, DXT1 256 x 256 per map, present in all 2 864 interior groups): texture x light map. This is the client's default; MOCV is used only by its vertex-light option, offered as the live setting `render.wmo_interior_light = vertex` (texture x MOCV x 2). `render.wmo_interior_ambient` adds the WMO's own ambient colour (MOHD) times the factor; the client adds none, so the default is now 0.
- **Work light:** `render.work_light` (off by default) still draws interiors as plain texture.
- **A batch's indices count from its range's vertex start** (`gxBatch.vertStart` in the header tables), as the client draws them. *Read from vertex 0 until models v5*, 4 225 of 56 604 batches took the vertices (and uv) of other batches: windows showed the roof's texture and Stormwind's streets and bridges were missing. Read correctly, every batch's triangles have the batch's own material in MOPY (0 mismatches over all WMOs; the earlier note that 3 964 batches differ from MOPY was this error).


**MDX i cache.** Varje MDX blir en GLB med en nod per geoset och en primitiv per materiallager. Utbytbara texturer (varelsehud, hår, karaktärshud) får ingen textur i GLB:n utan `extras.replaceable` med sitt id; klienten fyller i dem från uppslagsdatan. Geoset med animerad synlighet markeras `alpha_animated` i nodens `extras`; inget geoset i 0.5.3 är statiskt dolt.

**Additiva material.** glTF saknar additiv blandning. MDX har 1 158 additiva lager i 661 modeller (WMO har inga). De skrivs som `alphaMode: BLEND` med `extras.blend` = `add` eller `add_alpha` (och `modulate`/`modulate2x` för de 27 modulerande). Förslag för steg 3: klienten läser `extras.blend` och sätter three.js `AdditiveBlending` (respektive `MultiplyBlending`) och `depthWrite: false`. En vanlig glTF-läsare visar dem som vanlig alfablandning, vilket ser något mörkare ut men aldrig fel placerat.

**Uppslagsdatan i cache.** `cache/lookups/v<n>/creature_displays.json` ger för varje varelsedisplay modellens GLB, skalor, de tre hudtexturerna (för utbytbara id 11, 12 och 13) och för humanoider rasdata, den bakade texturen (utbytbart id 1), hårtexturen (id 6) och listan över geoset som ska visas. Basmodellen innehåller alla frisyrer, skägg och klädvarianter som egna geoset; urvalet är en portering av klientens egen logik (`extractor/humanoid.py`), och klienten döljer de geoset som inte står i listan. `gameobject_displays.json` ger GO-displayernas GLB, och `creature_model_data.json` är tabellen som saknas i `alpha_dbc`. Sökvägarna är relativa till `models_dir` och `textures_dir`, som står i filerna. Därför ingår modell- och texturstegens versioner i uppslagsstegets parametrar. Uppslagsägaren i appen läser dessa filer, så resten av koden behöver inte veta varifrån svaret kommer.

**Placeringarna i cache.** `cache/placements/v<n>/<karta>/<rad>_<kol>.json` listar tilens WMO- och doodad-placeringar med GLB-sökväg, världsposition och en färdig transform i glTF-axlar; `global.json` har en WMO-kartas enda WMO, placerad med offset 0 i stället för kartans mitt (klientens regel, verifierad mot instansernas spawns). Samma placering kan stå i flera tiles: 3 240 WMO-referenser gäller 2 570 placeringar och 287 201 doodad-referenser 270 840. Alla 17 031 upprepningar har identisk modell och transform, så klienten tar bort dubbletter via `unique_id` för både WMO och doodads.

**WMO-minimaps i cache.** `cache/wmo_minimaps/v1/<wmo-sökväg>/<grupp>.png` är en bild per WMO-grupp, ihopsatt av klientens tiles, och `index.json` anger per WMO (nyckel: modellens GLB-sökväg) gruppernas bilder och gränsboxar. Pixel (kolumn, rad) motsvarar WMO-lokalt x = min x + kolumn/2, y = min y + (höjd − rad)/2; klienten placerar bilden med WMO:ns placering, som GLB:n. Visas när kameran är inne i en byggnad, eller som karta för RazorfenDowns.

**Terräng på långt håll i cache.** `cache/wdl/v1/<karta>/<rad>_<kol>.glb` är en grov mesh per tile i glTF-axlar. Noden är förflyttad till tilens origo, precis som terrängen. Ytan och kjolarna är en enda dubbelsidig primitiv, texturerad med tilens minimap-bild (`cache/minimap/v<n>/<karta>/6/<kol>_<rad>.png`, relativ URI). `tiles.json` anger kjolarnas djup och om minimap-bilden finns; 72 tiles saknar den och är grå. Minimap- och terrängstegens versioner ingår i stegets parametrar.

**Dataproblem i cache.** Steget `issues` läser varje WDT i klienten och skriver `cache/issues/v1/issues.json`: WMO som ingen karta placerar (`wmo_never_placed`) och terrängchunkar med hål som ingen placerad WMO täcker (`terrain_hole_without_building`). Sidans datalogg (`web/issues/data_issues.js`) lägger in dem under samma namn.

**Ljus och dimma i cache.** `cache/lights/v1/<karta>.json` innehåller det globala ljuset och områdesljusen, med världsposition, radie och avtoningsavstånd i yards, och för var och en de fyra varianterna (normalt, storm, under vatten, storm under vatten): 18 färgspår, dimslut, dimstart och himmelsvärden över dygnet. Klienten utvärderar spåren för vald tid på dygnet med klientens regler (`libs/lit/lit.py` visar dem) och lägger områdesljusen ovanpå det globala efter avstånd. En karta utan ljus får vitt ljus och ingen dimma.

Förslag för steg 3: en live-inställning för tid på dygnet (standard middag) och en för att stänga av dimman i arbetsläge, på samma sätt som arbetsljuset för WMO-interiörer.

**Vätskan i cache.** `cache/liquid/v1/<karta>/<rad>_<kol>.liquid` har ett ytnät per vätsketyp: två trianglar per cell som ritas, över cellens fyra hörnhöjder, i samma tile-lokala koordinater som terrängen. Klienten färgar ytorna efter typ, utan flöde eller vågor. Tiles utan vätska får ingen fil, och `<karta>/tiles.json` listar de som har.

**Terrängen i cache.** `cache/terrain/v1/` innehåller `layout.bin` (texturkoordinater och atlaskoordinater, samma för alla tiles), `maps.json` och per karta `tiles.json` samt fem filer per tile: `.mesh`, `.json`, `.alpha.png`, `.shadow.png` och `.height`. Formaten beskrivs i `libs/terrain/`. Appen läser `.height` för markhöjden, med samma triangelindelning som den ritade terrängen. Tile-JSON:en anger texturerna som sökvägar under texturstegets katalog, så terrängsteget beror inte på texturstegets version.

Varje steg skriver under `cache/<steg>/v<stegversion>/`, till exempel `cache/textures/v1/creature/kobold/koboldskinnormal.png` med sökvägen i gemener och `/`. Det finns ingen hash per fil. När ett stegs utdata ändras höjs stegversionen, och då byts sökvägen, så webbläsaren kan cacha filerna för alltid. `manifest.json` (no-cache) anger varje stegs version och sökväg och listar källfiler som hoppats över.

**Uppslag.** Appen har en enda ägare för alla uppslag (displayId → modell, modell → sökväg osv.). Den läser från `alpha_dbc` där tabellen finns och från extractorns JSON för resten. Ingen annan kod vet varifrån svaret kommer.

Spawns förextraheras **inte**, eftersom de ändras. De hämtas per tile-område via Flask: frågan använder alpha-cores index på karta och filtrerar x/y utan index (se Beslut).

Extractorn är inkrementell. Varje steg gör bara om filer vars källarkiv, stegversion eller parametrar har ändrats, till exempel PNG-nivån. Antalet processer och PNG-nivån är inställningar (`extract.workers`, `extract.png_compress_level`) som gäller från nästa körning.

## Streaming i 3D-världen

Klienten startar i Goldshire med Dashboard-exemplets standardinställningar och laddar det som är framför kameran först. Terräng, byggnader, doodads och spawns följer samma prioritering.

Tre zoner runt kameran:

| Zon | Innehåll | Tillstånd |
| --- | --- | --- |
| 1. Ritbuffer | Det som syns i kamerans synfält inom ritavståndet | Laddat och ritas |
| 2. Förladdningsring | En cirkel runt kameran ut till förladdningsradien | Laddat, ritas inte |
| 3. Utkastningsradie | Allt utanför en radie som är större än förladdningsradien | Släpps från minnet |

Utkastningsradien är större än förladdningsradien (hysteres), så att tiles inte laddas och släpps om och om igen när kameran står på en gräns.

**Terräng på långt håll (WDL).** Bortom förladdningsradien ritas en grov tile från `cache/wdl/` i stället för den fina terrängen. Den är 17 × 17 + 16 × 16 punkter (cirka 28 KB) mot 37 120 punkter (cirka 1,1 MB), och texturen är tilens minimap-bild.

| Zon | Fin terräng | WDL-tile |
| --- | --- | --- |
| Ritbufferten | Ritas | Ritas inte |
| Förladdningsringen | Laddad, ritas inte | Kan finnas kvar från tidigare och tas bort |
| Bortom förladdningsradien | Ritas inte | Ritas inom ritavståndet för WDL (eget, större värde) |

- **Övergång:** när en fin tile är laddad ersätter den WDL-tilen på samma plats. Kjolarna längs WDL-tilens kanter (djup per tile, minst 10 yards) döljer sprickan mot den fina grannen.
- **Minne och laddning:** WDL-tiles är så små att alla tiles inom WDL-avståndet kan hållas laddade. Hela Azeroth är cirka 685 · 28 KB ≈ 19 MB okomprimerat.
- **Inställningar:** WDL:s ritavstånd blir en live-inställning i steg 3.

Laddkön sorteras efter avstånd viktat med vinkeln mot kamerans riktning: nära och framför först, nära och bakom sedan, långt bort sist. Kön räknas om när kameran flyttats eller vridits mer än en tröskel, inte varje bildruta. Antalet samtidiga hämtningar är begränsat.

Radier, trösklar och antal samtidiga hämtningar är inställningar i databasen och kan ändras live.

### Standardinställningar från Dashboard-exemplet

Följande värden hämtas från Dashboard-exemplet i PyPandariaEmu och blir startvärden i inställningsdatabasen. Alla kan ändras live.

- Kamerans hastighet
- LOD-nivåer och avstånd
- Dimmans avstånd
- Spawnavstånd: hur långt bort saker laddas in
- Visningssätt för spawns: markör eller modell med textur
- Vad som laddas: GO, NPC och doodads, var för sig eller samtidigt

## Minimap

Minimappen är till för orientering och byggs som en tilepyramid, likt Google Maps.

Nivåerna numreras som Leaflets zoom:

- **Zoom 6:** originaltiles, en per ADT-tile (256 px för 533,33 yards), sparade som PNG.
- **Zoom 5 till 0:** fyra tiles slås ihop och halveras till en (2×2-medelvärde), tills zoom 0 rymmer hela kartan på 64×64 tiles i en enda tile. Där en del saknas är tilen genomskinlig.
- **Sökväg:** `cache/minimap/v1/<karta>/<z>/<x>_<y>.png`, där x är kolumnen (österut) och y raden (söderut). `maps.json` anger koordinatöversättningen och varje kartas tiles.
- **Visning:** Leaflet 1.9.4 med `CRS.Simple`, så inget eget kartsystem behöver skrivas. Tilesen hämtas och avkodas av samma Web Workers som terrängen och ritas på canvas (ett eget `GridLayer`); bara tiles som minimap-steget skrivit begärs, så inga 404.
- **Koordinater:** samma världskoordinater som 3D-vyn, så att ett klick på kartan kan flytta 3D-kameran (eller tvärtom) när UI:t bestäms.

Samma tiles kan återanvändas som marktextur för avlägsen terräng i 3D-vyn, vilket ger en billig LOD.

Minimap-tilesen i 0.5.3-klienten måste extraheras och sättas ihop till en sammanhängande karta innan pyramiden byggs. Det görs i extractorns minimap-steg (`extractor/steps/minimap.py`). Där läser `libs/minimap/translate.py` `md5translate.txt`. Pyramiden byggs för de 8 kartor som har minimap-tiles och terräng. Instansernas WMO-minimaps (`dir: wmo\...`) är inte med än.

### Placering i gränssnittet

- **Normalläge:** en liten kvadratisk minimap i övre högra hörnet, minimalistisk, likt spelets men kvadratisk. Den följer kameran och visar kamerans position och riktning.
- **Full screen:** `m` switches between the small minimap and the full-screen map; `m` again (or `Esc`) goes back. `M` (Shift+m) hides and shows the small minimap; the full-screen map still opens while it is hidden. The keys are compared case-sensitively.
- Båda lägena använder samma tilepyramid; den lilla kartan visar en närmare zoomnivå, fullbild tillåter fri zoom och panorering.
- Storlek, zoomnivå och snabbtangent är inställningar i databasen (`minimap.size_px`, `minimap.zoom`, `minimap.toggle_key`, `minimap.hide_key`), liksom fullbildens startzoom (`minimap.full_zoom`). Alla är live.
- Kartor utan minimap-tiles (instanserna) visar ingen minimap.

## Databaser, inställningar och uppstart

### Databaser

| Databas | Ägare | Editorns åtkomst |
| --- | --- | --- |
| alpha-cores världsdatabas | alpha-core | Läs; skriv endast via spawn-ägarna |
| alpha-cores DBC-databas (om den finns) | alpha-core | Endast läs |
| AlphaMapsEdit-inställningar | AlphaMapsEdit | Läs och skriv via `settings/` |

### Inställningar

- `.env` innehåller bara det som måste finnas innan databasen nås: DB-värd, port, användare, lösenord, databasnamn och sökväg till speldatan.
- Allt annat ligger i inställningsdatabasen. Varje inställning har en kolumn som anger om den kan ändras live eller kräver omstart.
- När en live-inställning ändras skickar Flask en händelse via Server-Sent Events (”settings changed, version N”). Klienten hämtar om och tillämpar utan sidomladdning.

### Uppstart

1. Läs `.env`.
2. Kontrollera anslutning till MariaDB.
3. Saknas inställningsdatabasen: skapa den och kör SQL-filerna i `sql/settings/` i nummerordning.
4. Finns den: kör bara de filer som är nyare än versionen i `schema_version`.
5. Kontrollera alpha-cores databaser. Saknas de startar editorn ändå, i läget ”väntar på alpha-core” med tydlig status, och kopplar upp sig när de finns. Editorn skapar inte alpha-cores databaser.
6. Kontrollera att `cache/` är färdigextraherad; annars visas status och `make extract` föreslås.

### Ändringslogg

Varje ändring som en spawn-ägare gör loggas även i editorns egen databas. Loggen kan exporteras som en SQL-patch. Det skyddar arbetet om alpha-cores egna DB-uppdateringar skriver över tabellerna, och gör ändringar delbara. alpha-core läser spawns vid uppstart, så ändringar syns i spelet först efter omstart eller omladdning av emulatorn.

## Faser

Varje delsteg ska ge något som går att köra och se.

1. **Steg 1 – Miljön**
   1. Katalogstruktur, Makefile, docker-compose (nginx, app, extractor) efter mönster från `pandaria_548_docker`.
   2. `database/`-modul, uppstartskontroller och migreringar för inställningsdatabasen.
   3. Inställningsägaren med SSE och en tom sida som visar status för databaser och cache.
2. **Steg 2 – Format och extractor**
   1. Undersök 0.5.3-klientens filer och alpha-cores databaser (finns `alpha_dbc`?).
   2. `libs/mpq` och `libs/dbc`, med tester mot riktiga filer.
   3. `libs/blp` och extractorsteget för texturer till PNG.
   4. `libs/wdt` och terrängsteget till binära buffrar och höjdkartor (klart).
   5. Minimap-pyramiden (klart).
   5b. Vätska (`MCLQ` i varje MCNK): först platta ytor per typ (hav, flod, magma), inga effekter (klart).
   6. Modeller, i fyra delar med stopp efter varje:
      - 6a. `libs/gltf`: GLB-skrivare, validerad med glTF-Validator (`make validate-gltf`) (klart).
      - 6b. `libs/wmo` (v14): geometri, material, grupper och doodad-set (`MODD`/`MODS`) (klart).
      - 6c. `libs/mdx`: statisk geometri i viloposen (`GEOS`, `MTLS`, `TEXS`). Alla chunkar läses generiskt så att `BONE`, `SEQS` och `PIVT` kan tolkas senare utan omskrivning (klart).
      - 6d. WMO-minimaps från klientens tiles för alla 181 WMO som har några: RazorfenDowns och byggnaderna i världen (klart). De tio instanser som saknar tiles: se Framtida steg.
      - 6e. WMO-vätska (`MLIQ`, 135 grupper, t.ex. Stormwinds kanaler) med samma enkla platta ytor och typer som 2.5b (klart).

      En GLB per modell, inte per display. Texturbyten per display (`CreatureDisplayInfo` och bakade NPC-texturer) görs i klienten i steg 3 med hjälp av uppslagsdatan (displayId → modell och texturer).
   7. `libs/wdl` och terräng på långt håll från WDL (`MAOF`/`MARE`) (klart).
   8. `lights.lit` per karta till dimma och ljus (0.5.3 har ingen `Light.dbc`) (klart).

   Hela steg 2 blir klart innan steg 3 påbörjas.
3. **Steg 3 – 3D-världen**
   1. Terräng (fin och WDL), vätska, kamera och streaming med buffringsringarna i Goldshire; terrängshader med lager, alfakartor och skugga; ljus och dimma från `lights.lit` (klart).
   2. Liten kvadratisk minimap uppe till höger; `M` växlar till fullbild, `Esc` tillbaka (klart).
   3. WMO buildings with liquid, light maps for interiors (as the client) and the work light (done).
   4. MDX doodads (trees, fences, rocks, WMO furniture), instanced per model, duplicates removed via `unique_id` (done).
   5. NPCs and GOs from the database as a model or a marker (done). Humanoid NPCs are drawn as their race and sex base model with their baked texture, hair and geosets; helmets, shoulder pads and the weapons the server gives them are item models at the model's attachment points, in the bind pose. Animations come later.
   6b. Command box and `.tel` (done, inserted before the rest of 3.6, since it makes testing anywhere easier):
      - **Command box** (`web/commands/command_box.js`): Enter opens a small input in the lower left corner, Enter sends (and closes, as a game chat), Esc closes; up and down walk the history. While it is open the input has the focus, and every other key handler (camera, minimap, stats box) ignores keys typed into an input. Output lines (echo, results, errors, match lists) show above it for `ui.command_output_seconds` (10).
      - **One owner for commands** (`web/commands/commands.js`): parses `.<name> <arguments>` and dispatches to registered commands; `.help` lists them. More commands (`.go x y z`, NPC commands) register the same way. Commands and output are in English.
      - **`.tel`**, the behaviour of PyPandariaEmu's `.tel` (its command, not its code), over alpha-core's `worldports` (the table alpha-core's own `.tel` reads; 1 522 places on 17 maps), through one owner for location search (`app/locations/owner.py`, `GET /api/locations/find` and `/search`):
        - `.tel <name>`: the whole text, trimmed, case-insensitive; exact name, else the alphabetically first name starting with it, else the closest name by difflib (cutoff 0.7); else "No teleport location named '<name>'." Only the start of a name counts as a prefix, not a word inside it. One place is chosen, never a list. Extra: the answer names the map and, for a prefix or fuzzy match, says so. Unlike PyPandariaEmu, `%` and `_` in the text are matched literally, and two places with the same name (Feralas1) give the lower entry.
        - `.tel search <text>`: every name containing the text, alphabetical, with its map ("Found N: ..."; 40 shown).
        - `.tel coords <map> <x> <y> <z> [orientation]` and `.tel jump <f|s|z> <delta> ...` (forward and sideways relative to the camera's facing, up absolute), with PyPandariaEmu's messages.
        - `.tel add` and `.tel del` are refused: the editor never changes alpha-core's tables.
        - alpha-core's own `.tel` differs: it takes only the first word, matches it anywhere in a name and picks the closest of those.
      - **`.time`** (added during 3.7), the behaviour of PyPandariaEmu's `.set time HH:MM | noon | midnight | sunrise | sunset` (its command, not its code) as a command of its own: `.time 20:30`, `.time 6` (a whole hour) and PPE's four presets (12:00, 00:00, 06:00, 18:00); hours 0-23, minutes 00-59, otherwise the usage line. `.time` alone says the current time and whether it is the default. `.time reset` (or `.time default`) goes back to `render.time_of_day`; PPE has no such command (its override lasts until the server restarts). It changes this page's view only (`WorldView.timeOverride`), never the stored setting, and light, fog, sky and water colours follow in the next frame. Unlike PPE's server clock the time then stands still: all motion waits for the play key. `web/commands/time_commands.js`.
      - **Teleport** (`WorldView.teleport`): the camera goes `camera.teleport_height` (2) yards above the place. Another map: the old map's tiles, buildings, doodads, spawns, markers and minimap are released (each streamer's `dispose()`), the new map is built and loaded, the minimap switched; the renderer, texture pool, loaders and RAM tier, model and terrain textures and warmed programs stay. Instances work, including those that are only a global WMO (Wailing Caverns, the Stormwind Jail). The page address is updated after every teleport (`web/camera/address.js`).
 Goal: flight p99 under 16.6 ms and worst frame under 33 ms, measured in Chromium and Waterfox.
      - A RAM tier between the GPU and the network (done): decoded worker results (terrain and far tiles, model buffers, texture mip chains) stay in the tab's memory after first use, least recently used first out, within `streaming.ram_budget_mb` (0 = automatic: 32 GB in Firefox-based browsers, 8 GB in Chromium); identical requests in flight share one answer (`web/workers/ram_tier.js`, in the loader pool). Measured per-tab limits, one tab allocating 256 MB buffers until it failed: Chromium 157 about 16 GB (the renderer's limit), Waterfox 6.6 more than the 48 GB tried; the default is half of Chromium's. Flying the benchmark route to Stormwind and back with a 700 MB GPU budget (so that much was released): every request on the way back came from RAM (921 MB held), p99 6.7 → 3.9 ms in Chromium and 21.3 → 14.3 ms in Waterfox, worst frame 28.7 → 17.7 ms in Chromium.
      - GPU-ready DXT textures (done): a new extractor step, `gpu_textures`, writes a KTX2 file beside every texture PNG (`cache/gpu_textures/v1/<path>.ktx2`, `libs/ktx2`, `libs/blp/levels.py`). DXT textures keep the BLP's own blocks and mip levels (8 412 BC1, 1 118 BC1A with 1-bit alpha, 2 645 BC2; 0.5.3 has no DXT5); palette textures (9 367) become RGBA8 from the BLP's own levels. The worker hands the levels over as they are (no image decode, no mip generation), and the texture pool writes them with `compressedTexSubImage3D` into pages per format, width x height (half of the textures are not square), level count and wrap; a class's first page holds a quarter of a page's layers and the second half. Model textures use it whenever the browser has `WEBGL_compressed_texture_s3tc`, otherwise (or when a KTX2 file is missing) the PNG path. The models step's GLBs are unchanged: the PNG URL maps to the KTX2 URL. PNG stays for the minimap, debugging and terrain textures (the terrain texture array is still RGBA; a later step). Firefox-based browsers write at most `streaming.texture_upload_mb_firefox` (1) MB of texture data per frame, Chromium `streaming.texture_upload_mb` (4). Goldshire and Stormwind: the pool allocates 729 MB, of which 379 MB in use (was 986 MB allocated with the PNG path); GPU memory in use at the start 566 MB (was 728). Waterfox, 3 flights: median 3.4-3.5 ms, p99 19.2-20.6 ms, worst 30-33.5 ms (before: 3.8, 21-22, 31-39 ms); the frames over 16 ms are now nearly all deep in Stormwind, where the draw calls are the limit.
      - Order of the rest (decided 2026-11-14): 1 binary animation tracks, 2 merging per material, 3 preload with a progress bar, 4 optional page-cache warming; goal in Waterfox with animations off, and Stormwind measured with play on; a report after each.
      - 1. Binary animation tracks (done): every MDX track's keys go into one float32 accessor per model (models v19, extractor `_Tracks`: per key time, value and tangents, in time order; all 23 712 tracks in 0.5.3 are, and every time is below 2^24); track extras say where (offset, count, stride, width). The loader worker binds them to views of one array (`mdx_tracks.js` bindTracks; the animation job hands the page one buffer; texture animations get their own small copies), and `evaluateTrack` finds a sequence's keys by bisection. The JSON keys were filtered again whenever a model's rows switched sequence (Stand, Walk, a state, a variation): posing the human male went from 0.53 to 0.04 ms. A bones row is written in one loop (`mdx_pose.js` writeSkin). Old and new agree within 9e-4 over 444 834 evaluations of six models (6-decimal JSON against float32); models 1 151 -> 973 MB, animated characters about half. Measured (Waterfox): flight p99 19.86 -> 17.44 ms, worst 28.9 -> 30.9 ms (no frame over 33 ms; run-to-run spread of a few ms); Stormwind trade district playing, median frame 12.18 -> 10.76 ms, p99 15.76 -> 15.34 ms, worst 22.7 -> 18.4 ms. Posing still fills its 2 ms budget, but with 23 rows a frame at 0.11 ms instead of 10 at 0.23 ms, so skeletons are posed more often.
      - 2. Merging per material (done, WMOs): a material used by several groups of a WMO is also drawn as merged batches (`wmo/wmo_model.js` planBatches, PlacedBatches): the groups using it ordered by 64-yard cell and cut at 2 MB of vertex data, so a batch's first upload fits `streaming.first_draw_mb`. The batch's vertices are its groups' meshes one after another; each placed copy has its own index buffer holding the triangles of its groups shown now (portal culling, frustum, reach and first-draw budget per group, as before), rewritten only when that set changes. A batch takes over from its groups' own meshes once the budget lets its vertices up; the groups' meshes stay for raycasts (floors). No materials are transparent in these batches' WMOs, so drawing order is unchanged; a batch is not frustum-culled per mesh inside a shown group (about 4 % more triangles). Waterfox has no `WEBGL_multi_draw`, hence the index rewrite. Stormwind from its gate: 1 259 meshes in view, 428 materials, 368 of them single (interior groups with their own light map, left as they are); draw calls 1 508 -> 779 at the flight's slow spot, 1 312 -> 781 trade district, 1 179 -> 682 inside the gate, 1 066 -> 643 cathedral square; Goldshire and Undercity (light-mapped interiors) unchanged. Screenshots with and without batches are identical in eight views (at most one pixel over 8/255). Waterfox flight (three runs): p99 16.1 / 17.1 / 17.0 ms, worst 32.2 / 30.3 / 28.6 ms, no frame over 33 ms, 25-40 frames over 16 ms; Stormwind trade district standing 6.9 -> 5.7 ms, playing 10.8 -> 9.4 ms (p99 15.3 -> 12.6). The slow frames left (entering Stormwind and at about 250 yards) are about 22 ms apart with 10-15 ms of the page's own work: rendering 5.5-7 ms, the doodad streamer 2-5 ms and the spawn streamer's culling about 1.5 ms (each streamer has its own `streaming.attach_budget_ms`, 4 ms), the rest waiting for Firefox's GPU process.
      - One streaming budget per frame (done, after item 2): terrain attaching, WMO placing, and the doodad and spawn model streamers (planning, writing, building) used to have `streaming.attach_budget_ms` each, and entering Stormwind they added up. They now share it (`web/streaming/streaming_budget.js`: each takes what is left this frame and records what it spent; each gets at least 0.5 ms, so none stands still), at most about 5.5 ms a frame instead of 16. Waterfox flight (three runs): p99 16.5 / 16.5 / 15.9 ms, worst 26.2 / 28.6 / 26.8 ms, 25-30 frames over 16 ms: the goal is met in every run. Stormwind trade district standing 5.1 ms, playing 9.0 ms (p99 12.2).
      - 3. Preloading at start-up behind a progress bar (done): `web/renderer/start_preload.js`. When the page opens the view is covered by a bar while the area around the camera loads; meanwhile the frame's streaming budget is `streaming.preload_budget_ms` (30) and the first-draw budget `streaming.preload_first_draw_mb` (64), and the camera turns round in eight steps, each once nothing is outstanding for five frames (fetches queued or running, models and buildings being built, textures waiting for the GPU, objects waiting for their first draw), so what lies on every side is uploaded too; then it faces where it started. The work area is what the streamers' own radii already load; no separate radius setting was needed. `streaming.start_preload` (on) and `streaming.preload_max_seconds` (90); keys do not move the camera meanwhile; not run again after a teleport. It takes 4-7 s (Goldshire start 4.3-6.1 s, Stormwind trade district 7.1 s). A full turn right after opening, Waterfox, fps cap off: Goldshire p99 6.8 ms, worst 8.4 ms, no frame over 16 ms (without the preload p99 14.3, worst 42.4 ms, 7 over 16 and 2 over 33 ms); Stormwind p99 13, worst 15 ms (without: 17 and 39 ms). Flight (three runs, after the preload): p99 15.7 / 15.0 / 15.4 ms, worst 26.9 / 30.4 / 30.8 ms, 20-24 frames over 16 ms. One spike at about 255 yards remains in every run.
      - 4. Optional OS page-cache warming (done): `app/cache/warmer.py`. With `cache.warm_on_start` on (off by default) the app reads the current version of every step in the manifest once in a background thread when it starts (terrain, GPU textures and models first), up to `cache.warm_max_gb` (8); the app's `cache/` mount is the same files nginx serves, so they are in the host's page cache before anyone asks. The thread waits until the settings database answers. Measured after evicting `cache/` from the page cache (`posix_fadvise` DONTNEED on those files only): warming reads 129 375 files, 8.0 GB in 21-25 s; Waterfox flight cold p99 16.8 / 16.5 ms, 32-33 frames over 16 ms, worst 31.6 / 33.8 ms; warmed p99 15.1 / 15.7 / 16.3 ms, 16-26 frames over 16 ms, worst 37.0 / 29.4 / 35.2 ms; the start-up preload took 4.6-4.8 s either way. On this NVMe disk the gain is small; it matters more on slower disks. The start-up preload's settling became 300 ms with nothing outstanding (and five frames): with a cold disk short gaps with nothing in flight ended it after 2.5 s.
      - The one spike left in every flight (about 30 ms at about 250 yards, 29-37 ms over the runs) is outside the page's frame code (its own work there is 3-4 ms): a Gecko profile shows 22 of 32 samples on the page's main thread in an incremental major garbage collection (sweeping) between frames. Not a shader compile (no new program then). Producing less garbage while streaming is the way to remove it; not done in 3.6.
      - The slow frame at about 100 yards (done): not garbage collection. A Chrome trace of the flight shows 3 major GCs on the main thread in the whole flight (7 ms at most) and minor ones of about 3 ms; the workers' GCs (up to 26 ms) do not block frames. The frame was texture writes: worker results arriving together (about 14 MB within a few milliseconds) were written into the texture pool straight from the message handlers, outside `frame()`, and past Chrome's command-buffer transfer memory one `texSubImage3D` waited for the GPU process (`WaitForToken`) for 10-47 ms. Model textures are now queued and written inside the frame within `streaming.texture_upload_mb` (4) per frame. Chromium, 3 flights: worst 27-34 ms, nothing at 100 yards (before: 36-94 ms there). A few single writes still wait 9-30 ms when a burst arrives; DXT textures (a quarter of the bytes) are the next step against that.
      - Dense Stormwind views during the flight (about 25 ms): split CPU from GPU and propose fixes (merging per material, portal culling).
      - Portal culling (done, moved forward after TXAN because of Undercity's lamp chains rising through the ground above the city): as the client (`WorldScene.cpp`: CullMapObjDefGroup; `MapObjRender.cpp`: IntRender, ExtRender, RRenderThruPortals; `MapLoad.cpp`: CreateMapObjDefGroupDoodads; `MapEntity.cpp`: LinkEntity), every nearby building is walked each frame: from outside its outdoor groups in view and the walk through their portals, from inside the walk from the camera's groups and then, only through the outdoor portals' rectangles, its outdoor groups and every other building (none in view: not drawn). A group not reached is not drawn; a WMO doodad (its groups are its MODR references, models v12) is drawn only while one of its groups is reached and its bounding sphere overlaps a rectangle that group was reached through; a unit (NPC or GO) is linked, as the client links it, to the interior WMO group whose floor is below it (a ray from 1.5 yards above it, `CMap::LinkEntity`), and culled the same way. The camera's group also comes from portals the ray down crosses before a floor (VectorIntersectPortals: a stairwell or balcony puts the camera in both groups). Culled instances keep their slot in their instanced mesh with a zero matrix, so nothing is rewritten. Draw calls: Stormwind trade district 1 963 -> 1 161, Undercity inside 1 433 -> 634, the Goldshire inn inside 736 -> 474, Goldshire start in work mode 724 -> 478, the Cleft 788 -> 398. Waterfox flight: median 3.34 ms, p99 18.5 ms, worst 28.8 ms (no frame over 33 ms for the first time). The walk costs about 0.5-1 ms of CPU in Goldshire. By the client's rules some doodads hang in one group's space but belong (MODR) to another the walk does not reach: the Goldshire inn's two hall chandeliers are not drawn from the ground floor below them (decided: an editor rule also draws a doodad through the groups whose box holds it; see Deviations from the client). The terrain's own doodads (MDDF) are linked by the same ray as units (`World.cpp`: CMap::LinkEntity) and culled the same way: few stand inside buildings (in the Goldshire views one of 3 400, a small table upstairs in the inn, drawn from outside only through the inn's portals). Linking runs 0.5 ms a frame per streamer and again when the placed buildings change.
      - Waterfox profiled (Gecko profiler, findings before any fix): Firefox draws WebGL remotely. The page records its WebGL calls and sends them to the parent process (`PWebGL::Msg_DispatchCommands`), where the CanvasRenderer thread runs them on its own GL context (OpenGL on Mesa, no ANGLE); each paint then waits synchronously for the frame (`PWebGL::Msg_GetFrontBuffer`). In a profiled flight the page's main thread spent about 53 % of its time in that wait and about 16 % in our frame code; the CanvasRenderer thread was executing our commands about 58 % of the time. So a Waterfox frame costs about its draw calls and uploads run one after another in another process, not our JavaScript, which is why it is 3-8 times slower than Chromium (which runs them on a GPU process thread in parallel with the next frame). The longest frames (47-104 ms under the profiler) were the CanvasRenderer executing commands for the whole frame; which GL calls could not be named (no native symbols). Without the profiler, three flights: median 3.8 ms, p99 21-22 ms, worst 31-39 ms; the 96.8 ms frame did not come back, and one run with 81 frames over 40 ms was taken while the GPU was shared with the tester's own browsers. Proposed, not done: fewer draw calls (merging per material and portal culling, the Stormwind item, help Waterfox most), DXT textures (fewer bytes through the IPC), and a smaller number of texture writes per frame in Firefox (`streaming.texture_upload_mb`).

   7. Visual fidelity (after 3.6), in this order (the largest visible errors first); for each part the report says what the client does, what we do, with screenshots in both browsers:
      1. Real liquid textures (done), as the client's source says (`WorldScene.cpp`: RenderWater, RenderOcean, RenderMagma; `MapWater.cpp`; `MapObjRender.cpp`: RenderLiquid_0), shown as a still frame (frame 1 of 30; a loop is 1.25 seconds):
         - Terrain river: opaque; the light's water colours 2 -> 3 by the vertex's depth byte above water (/ 9 x 0.2142857, capped at 1) and by the distance from the camera under it (squared / 225: fully the deep colour from 15 yards) (corrected with the underwater rules: part 1 used the distance always), lit by the sun from above, plus the lake texture at world x, y * 0.14 (texture blend Add).
         - Terrain ocean: opaque; water colours 0 -> 1 by the vertex's depth byte (* 21/36 * 0.0375, capped at 1; the deepest row at 75 % brightness), lit, plus the ocean texture at world x, y * 0.11. (Rivers and oceans had their colours swapped before.)
         - Terrain magma: the lava texture at the vertex's s, t * 3/256, unlit, opaque (scrolling 0.025 per second comes with the play key). Terrain slime: not drawn, as the client's `CChunkLiquid::Render` has no case for it.
         - WMO water: one texture per liquid cell plus a colour (Add): outside the light's water colour 3, lit; inside the liquid material's diffuse colour, unlit. Texture `lake_a`, or `fast_a` (fast water) for liquid type 8, which only one group in the client has (outside, in Stormwind). WMO magma (Ironforge, Blackrock) and slime (Undercity): their texture at the vertex's s, t / 256, unlit.
         - The liquid textures are model textures (the texture pool and its KTX2/DXT path). `lake_a` and `ocean_h` are nearly black (their alpha is the client's specular mask), so water is mostly its depth colour; `fast_a` and slime are bright.
         - Not done: the client's optional specular water shader (`Ocean0.bls`) and the river's colour by depth when the camera is under water.
         - Data: the liquid step (v2) keeps every vertex's depth byte or magma s, t; the models step (v8) gives WMO liquids their texture coordinates and texture set.
      2. Particles (done): every MDX particle emitter (`PRE2`; fire in fireplaces and braziers, chimney smoke, torches, candles, spell glows on NPCs), simulated when a model loads and then kept still, so it looks like a still from the game. As the client's source says (`Services/ParticleSystem2.cpp`, `ParticleEmitters.cpp`, `ParticleMisc.cpp`; `Model/MdlParticleEmitter2.cpp`, `ModelAnim.cpp`):
         - Reading (`libs/mdx/particles.py`): the 0.5.3 record (see FORMAT_053), with the values of its tracks (emission rate, speed, visibility and so on) at the still pose: the start of the first Stand sequence. The models step (v9) writes the emitters in each GLB's scene extras with their texture's URI; emitters off at the still pose are left out, spline emitters (30), emitters of models or emitters (32) and replaceable textures with a warning.
         - Simulation (`web/particles/particle_simulation.js`), per model, once: the emitter at its pivot, turned a quarter turn about z; plane and sphere emitters with the client's rules for where a particle is born and how it moves (speed and variation, latitude, longitude, z source, wind, gravity, drag); at most life x rate x 1.15 alive; two key segments for colour, alpha, scale and texture cell; twinkle. It runs for the emitter's life span plus a second (at most 31 s) in steps of 1/30 s, with a seed per model and emitter, so every load and every instance looks the same.
         - Drawing (`web/particles/particle_material.js`): one part per emitter in the model's instanced mesh, so a fire costs one draw call per emitter for all its instances. A particle is a quad facing the camera (or along the model's xy plane, flag 0x8000000), 2 x scale wide, turned by its spin; a tail runs back along its velocity on screen. Blend modes as the client's: alpha, add, modulate, modulate 2x, alpha key; lit unless flag 0x8000, fogged unless 0x40000, no depth writes but for alpha key. Textures through the texture pool and its DXT path. Drawn after the models' own layers, not sorted per particle.
         - Not done: spline emitters, particles that are models, child emitters, ribbons (`RIBB`, 95 models), sorting by depth (flag 0x10000, mostly smoke), and the kill flag of sphere emitters. Tilted models tilt their smoke (the client's world-space particles keep rising straight up).
         - Setting `render.particles` (on, live).
         - Cost in Waterfox: Goldshire start and the overview +24 draw calls, frame time within the noise between runs (start with fog 2.84 ms with particles, 3.13 ms without). Inside the Goldshire inn (34 candelabras) +26 calls and +1.0 ms CPU; a hall with 8 braziers +12 calls and +0.5 ms CPU. Flight: median 3.50 ms, p99 20.3 ms, worst 38 ms with particles; 3.42, 24.7 and 51.6 ms without in the same session.
      3. Texture animations (done): `TXAN` read as the client does (`libs/mdx/texture_animations.py`; tracks, sequences and global sequences in `libs/mdx/tracks.py`, the one reader bones will use in 3.7b), written by the models step (v11) in each GLB with its sequences, and evaluated in the browser by `web/mdx/mdx_tracks.js` (the client's key choice per sequence, wrapping, step / linear / hermite / bezier, slerp and squad for rotations; a global sequence of length 0 stays at time 0, as in the client, so some waterfalls never scroll in 0.5.3). A layer's uv goes through the client's texture matrix: moved by the translation, scaled about (0.5, 0.5), turned about it. Still pose: the start of the Stand sequence, global sequences at 0. 57 files and 160 layers use it (waterfalls, lava rocks, Undercity's slime, force fields); of the 127 in world models only 6 differ from the identity at the still pose (`UndercitySlimeFalls01` layer 14 moves 0.605 in v, four Blackfathom waterfalls 0.7, `DalaranDome` almost a whole turn), so the still view hardly changes; the motion comes with the play key. Cost: two dot products per vertex in every MDX material, no new programs. Waterfox flights (2 runs): median 3.36-3.56 ms, p99 19.9-20.1 ms, worst 42-47 ms (the worst frame varies from run to run, 31-52 ms in earlier runs).
      4. The play key (done): `render.play_key` (P) starts all motion (`web/animation/play_clock.js`, one clock); `render.play_mode` loop (P again stops) or timed (`render.play_seconds`, then everything stands where it is); motion stops where it is, it does not jump back to the still pose. What moves: liquids (the client's 30-frame loop of 1.25 s, frames acquired on the first play; terrain magma scrolls u by frac(t x 0.025); fast water has only 16 frames in 0.5.3, see Deviations), texture animations, particles (the simulations step on and are written in place into geometry sized for the emitter's most particles), and skeletons within `render.play_radius` (150 yards). Skeletons: the loader worker keeps each animated model's vertex groups (numbered across the model) and the inverse of every group's still matrix; on its first play the model's tracks come from the worker (an `animation` job, so standing models never parse them); each frame the model is posed by the client's rules for each phase clock its drawn instances use, and every group's matrix times its still inverse goes into a float texture (three texels per group, one row per clock) that the MDX shader reads (`SKINNED`: position, normal and billboard pivot). Instances are spread over `render.play_clocks` (4) phase-shifted clocks by their key, so a crowd does not move in step, and each part is still one draw call. A skeleton is posed at most 30 times a second within a shared budget of 2 ms a frame, the longest waiting first. Cost while playing (Waterfox, uncapped): Stormwind trade district 6.8 -> 8.8 ms CPU, Goldshire 3.5 -> 5.4 ms (50-56 skeletons). Standing still, the flight is unchanged (median 3.66 ms, p99 21.2 ms, worst 36.6 ms). Worn items follow their creature's attachment points on its phase clock (moved whenever its skeleton is posed again). Particles follow their emitter's node: each emitter has a row of its own in the bones texture (its node's matrix times its still inverse) that the particle shader applies to the particles and their velocities; all live particles move with the node, where the client emits into world space and older particles stay behind (a kobold's candle flame stays on the candle). Game objects play the sequence the client picks (`Object_C.cpp`: every object starts on "Stand"; `GameObject_C.cpp` CGGameObject_C_TypeAnimated: SetSequence, UpdateState, HandleAnimFinished), found by the first word of the sequence name: the state-driven types (door, button, quest giver, chest, trap, spell focus, text, goober, transport, area damage, fishing node, ritual) in the ready state 1 play Closed, restarted whenever it ends, else Open played backwards once and held at its start, else Stand restarted; in the active state 0 Opened, else Open held at its end, else Stand; every other type plays Stand (once and held at its end when it is NonLooping, models v16 keep the sequence flags). The still pose is that sequence's start (its end when held there), posed in the loader worker; game object variants are per model and choice. Global sequences always run. `render.play_still_go_types` (default empty) is a manual override: instances of the listed types read an extra last row of the bones texture that always holds the still pose. Of the game object spawns that are not ignored, about 8 700 move while playing (mostly ore veins, a few herbs, spell-focus fires); no chest, crate, door or book does (the one moving door model is Razorfen's force field in its own Closed sequence). Not yet while playing: geoset alpha and colour animation, walking NPCs (step 3.8).
      - Order decided 2026-11-13 after the Orgrimmar fix: part 3 (TXAN), then 3.7b, then part 4 (the play key), then the rest of 3.6 measured with animations on.
      - Underwater rules (done, from testing 2026-11-13), as the client (`WorldScene.cpp`: PrepareRenderLiquid; `DayNight.cpp`: SetColors, SetFogColors, DayNightRenderSky; `MapWater.cpp`: RenderRiver0V): the camera's liquid is found each frame at the camera lowered to its near plane's lowest corner (`web/liquid/camera_liquid.js`: the nearest liquid surface straight above that point, from a 32 x 32 grid of each liquid mesh's triangles; 0.01-0.07 ms). In river or ocean water the light, fog and colours come from the lights' water variant (Azeroth's global light: fog to 166.7 yards from -0.5 of it, fog colour 255C5C at noon); in the ocean the fog colour and ambient light darken with depth to half at 30 yards and the direct light to three quarters; in magma and slime the client's fixed lights (magma fog C83400 to 27 yards, slime fog 00FF00 to 50 yards). The sky is not drawn in liquid: the screen clears to the fog colour. Fog is by the distance from the camera, so it is the same in every direction. Found on the way: the client colours a river by the vertex's depth byte when the camera is above the water (/ 9 x 0.2142857, capped at 1) and by the distance from the camera only when it is in river water; 3.7 part 1 had used the distance always (fixed: shallow shores light, deep water dark). Not detected: terrain slime (the client draws no surface for it).
      - Added from testing 2026-11-13: right after TXAN, the client's portal culling of a WMO's interior doodads and NPCs (Undercity's lamp chains rise through the ground above the city when seen from outside; the client draws interior doodads and units only through portals), then the client's underwater rules (the light's underwater fog and colours, river colour by depth under water, fog by distance from the camera in all directions). NPCs have closed eyes in the bind pose (the blink is bone-animated): a test case for 3.7b's Stand pose.
      - **3.7b Skeletal animations** for NPCs, GOs and doodads. First a study and report, as for the liquids, before building: how the 0.5.3 client evaluates MDX animation (the BONE hierarchy, translation / rotation / scale tracks and their interpolation, SEQS, global sequences, animated geoset visibility, attachments: particles and glows on bones); how it maps to glTF skins and animations and three.js; a performance plan for Waterfox (animate only what is near and visible, keep draw calls down). Defaults: animations off, but models posed in frame 0 of their Stand sequence instead of the bind pose, so a frozen view looks like the game; motion starts with the play key. NPC movement along waypoints is a later, separate step.
         - Approved plan (2026-11-13): no glTF skins or animations in the GLBs. three.js skins at most 4 bones per vertex while the client averages up to 7 per matrix group (48 geosets have 5-7), glTF has no bezier keys and its cubic spline is not the client's squad for rotations, and three.js cannot instance skinned meshes. The raw tracks travel in the GLB extras (models v13: every bone, helper, attachment and emitter node with its parent, flags, pivot and tracks; each geoset's matrix groups; each vertex's group as `_GROUP`), evaluated by the client-exact `web/mdx/mdx_tracks.js`, posed by `web/mdx/mdx_pose.js` (M = M_parent x T(pivot) x T(t) x R x S x T(-pivot); a vertex takes the average of its group's bone matrices), and later skinned in our own shader from a texture of group matrices.
         - Frozen pose (done): the loader worker poses each model once at the start of its Stand sequence, so every instance shares the posed geometry, instancing and draw calls stay as they were, and the tracks never reach the page. 103 of the 5 349 models with bones have no Stand sequence and take frame 0 of their first sequence (an orca's `SwimSlowOld`, helmets' `Attack1HPierce`, ...); one has no sequence at all and keeps the bind pose. NPCs now have their eyes open (the bind pose closes them), stand with their arms down, and worn items (helmets, shoulders, weapons from the display and equipment data, at the client's attachment points since 3.5) move to the posed attachment points as soon as the creature's model is loaded (William Pestle's eye patch sits on his eye). Particle emitters start from their node's posed pivot (a kobold's head candle). The GLBs grew from 814 to 1 149 MB (the tracks, as JSON). Cost: the first version posed on the main thread and parsed the tracks there (flight worst frame 136.5 ms); posed in the worker, Waterfox flights (2 runs) give median 3.9-4.0 ms, p99 21.5 ms, worst 35.6-42.9 ms, against 3.7, 19.1 and 36.5 ms before: to be profiled in the rest of 3.6 (storing the tracks as binary is the obvious remedy). Completed (part 4, step 1): each geoset's alpha and colour at the pose (GEOA tracks, else the static values, clamped; alpha 0 hides the geoset; colour and alpha multiply the layer colour), the bones of a hidden geoset not placed with their subtree (they keep the bind pose, where the client keeps their last matrices), and billboarded vertices keeping their bind-pose offset around the posed pivot (the client replaces a billboarded bone's rotation). Of the 5 524 models with nodes or geoset tracks, 391 look different from the first frozen pose: 81 hide geosets at Stand frame 0 that were drawn (banshee, dreadlord, earth elemental, ent, goblin shredder), 209 tint geosets (ghosts, totems, the Eye of Kilrogg), 1 has a partly transparent geoset, 27 have visible geosets on bones held back with a hidden geoset, 222 have billboards in a posed hierarchy (the night elf and undead player models' eye glows).
         - Play key additions (part 4, decided 2026-11-13): a small number of phase-offset clocks per variant (a setting, e.g. 4) so crowds do not move in step while draw calls stay low.
      - Bugs found with camera lines from testing:
         - Orgrimmar, `#map=1&x=1786.3&y=-4335.4&z=-9.4` and `#x=1826.8&y=-4331.8&z=-12.5`: an orange terrain surface with stair-stepped walls lay over the floor of the Cleft of Shadow. Neither WDL nor wrongly read holes: Orgrimmar's five tiles have no holes at all, and the terrain runs through the city 1-4 yards above the Cleft's WMO floor. The client hides it with its viewer rule (`WorldScene.cpp`: LocateViewer3; `Map.cpp`: LocateViewerMapObjs; `MapObjRender.cpp`: IntRender, RRenderThruPortals): a ray from the camera straight down; when it meets an interior WMO group before the terrain, the building is drawn through its portals from that group and the terrain only inside the screen rectangles of portals into outdoor groups (none in view: no terrain). Done (`web/wmo/wmo_portals.js`, models v10 with portals in the WMO GLBs, the MOGP portal fields fixed): the terrain (fine, WDL, terrain liquid) has its own layer; inside an interior group the frame is the sky, then the terrain cut to the portal rectangles (scissor), then everything else. Two editor additions for the flying camera, which the client's camera never needed: a group is outdoor with 0x08 or 0x40 (`flags & 0x48`, the client's lighting test; with 0x08 alone the terrain around Stormwind vanished when flying over it), and with the terrain first the camera still counts as inside when it is within the box of the interior group whose floor lies below it and either that building's interior roof is right above or the floor lies at most 6 yards under the terrain. A scan of Orgrimmar (2 601 points 1.5 yards above the ground, 4 yards apart) leaves no point where terrain covers an interior floor while the camera counts as outside; Ironforge, Undercity, Stormwind and the Goldshire inn look as before, and through the inn's door the terrain still shows. Not limited to the rectangles yet (the client limits them too): the outside's WMOs, doodads and spawns. Cost in Waterfox: locating the camera 0.03 ms in Stormwind, 0.26 ms in the Cleft (the terrain is tested only in the chunk under the camera); inside, the extra passes cost about 0.8 ms of CPU and halve the triangles. Flight: median 3.58 ms, p99 19.9 ms, worst 31.1 ms.
         - Same place, other questions: the pink and purple fire is the data (`MediumBrazierPurple01`, `SmallBrazierPurple01`: emitter colours 255, 0, 234 to 253, 235, 255, `FlameLickSmallMagicBlue`, additive as blend mode 1, plus an additive `purple_glow` layer). The dark grey overhang with purple torn shapes is WMO geometry, an awning whose cloth edges are cut by its texture's alpha, in an interior group lit as the client lights interiors (texture x (MOCV x 2 + ambient)).
         - Duskwood spider web, `#x=-10275.6&y=519.3&z=42.5&facing=4.46&pitch=0.06`: fixed before 3.6. The web (geoset 2 of `duskwoodtreecanopy02`, alpha blend, double-sided) drew as a solid sheet in Firefox-based browsers because the worker's decode lost the texture's alpha there (see Supported browsers); the lantern-glow rectangles had the same cause. Lock-axis billboards were not involved.

   **Defaults for look and motion (decided after 3.5).** The look is always as in the game by default: the client's real liquid textures, fire and smoke as particles, everything drawn. Motion is off by default: "animation" means all motion (NPC and GO animations, NPC movement, liquid texture animation and scrolling, texture animations, particle motion), and a still frame is shown until the play key starts it. Playing a single object comes with the selection and editing step.
   Uppgifter när steg 3 är klart:
   - The stats box (`render.stats_box`) defaults to off (done early, after 3.5, migration 011); `render.stats_toggle_key` (I) shows and hides it on the page, and it shows the camera position as a link fragment (`#x=...&pitch=...`).

   8. NPC movement (step 3.8, decided 2026-11-14 after the movement report; before the rest of 3.6):
      - What alpha-core moves (read only, `app/spawns/creatures/movement.py`): `spawns_creatures.movement_type` 0 idle, 1 wander within `wander_distance` yards of the spawn, 2 waypoints; a type-2 spawn's path is `creature_movement` by spawn id, else `creature_movement_template` by entry, else `creature_movement_special` by entry (`CreatureMovementHolder.get_waypoints_for_creature`), walked in point order from the point nearest the spawn, round and round, waiting `waittime` ms at a point and turning to its orientation when one is set (not 0 or 100) and it waits; walking speed is the server's 2.5 yards a second for every creature (7.0 with the always-run flag; the template's speeds are never read); wanderers walk to random points in their circle, 0-8 moves in a row, then rest 4-10 s; `creature_groups` members follow their leader at a distance and angle. The 0.5.3 client moves a unit along the server's straight path and lets collision keep it on the terrain or a WMO floor (`Movement.cpp`), playing Walk while it moves.
      - 3.8a Paths shown (done): `render.paths_key` (O) shows and hides, for the NPCs within `render.paths_radius` (150 yards), every waypoint path as a line through its points (closed for type 2, which walks it round and round), a dot per point, the point numbers and waits within `render.paths_label_radius` (60 yards; points on one spot share a label, "5 / 15"), a dashed line from the spawn to the point it starts at, one colour per NPC; a spawn's own path when it does not walk by itself (502 such paths; only server scripts walk them) dimmed, hidden with `render.paths_show_script` off; a wander circle on the ground (sampled from the terrain under it, at the spawn's height where that is far from the ground, inside a building); a thin line from each formation member to its leader. Data per tile from `GET /api/movement/<map>/<row>_<col>` (about 45 ms), fetched only while the view is on. `web/paths/path_view.js` merges each tile's lines and dots into at most six draw calls and rebuilds them only when the shown NPCs change (checked 5 times a second); an NPC's drawing is hidden while portal culling hides its creature, and with it when it is ignored. Labels are sprites (one draw call each, only near the camera). Cost at a Goldshire farm (Waterfox): +30 draw calls, the update at most 0.16 ms.
      - 3.8b NPCs walk while playing (done): a walker's place is a pure function of the play clock's seconds and its route (`web/movement/npc_routes.js`): a waypoint route is one leg from the spawn to its nearest point, then a closed cycle of legs (walk, then the point's wait, facing the point's orientation when it has one and waits, else the way it came), searched by time; a wanderer's legs are drawn from a generator seeded per spawn by alpha-core's rules (rest 4-10 s, 0-8 moves to uniform random points in the circle, rest 4-10 s) and kept once drawn, so the same second always gives the same place. Nothing steps from frame to frame: an NPC coming into view stands where its route has taken it, and stopping play leaves everyone where they are. `web/movement/npc_walkers.js` places every walker whose model instance exists; within `render.play_radius` it also stands on the floor (`PortalView.floorAt`: from 1.5 yards above the route's height down to 6 below, so the terrain over Undercity or a span over the walker is never seen; a WMO floor, indoor or outdoor, before the terrain when it is higher or within 1.5 yards of the route's height, as the client's collision keeps a unit on what it walks on; a floor under a liquid gives the liquid's surface; cached per yard, cleared when buildings change, a lookup at most every other frame within 0.5 ms because one costs about 0.8 ms in Stormwind; the route's own height until then) and plays Walk (Run for the always-run flag) while moving and Stand while waiting. The bones texture now has a block of rows per motion (stand, walk, run) per phase clock, plus the still row; an instance's row is its motion's block at its phase clock (`model_streamer.js` rowOf, set in place by setMotion), and only posed rows are uploaded. Walk and Run play at speed / (the sequence's move speed x the model's scale), the client's `DetermineWalkRunTimeScale` (models v17 keep each sequence's move speed). A walker is linked to its WMO group again after every yard, so portal culling follows it through doors (checked on a Goldshire route into a building: hidden from outside while in, shown again once out; this found and fixed a bug where an instance whose link was cleared stayed hidden). Worn items follow the host's current matrix and row. Instanced-mesh bounds are refreshed for moved instances. Cost (Waterfox, CPU per frame, median): Goldshire 2.1 standing, 6.0 playing without walkers, 5.7-6.2 with them; Stormwind trade district 5.8 standing, 8.4 playing without walkers, 10.0 with them; the walkers' own update 0.28 ms (Goldshire, 256 placed, about 22 walking) and 0.45 ms (Stormwind). Most of the playing cost is posing skeletons (the evaluation of JSON tracks), for the rest of 3.6 (binary tracks). NPCs drawn as markers stay at their spawns.
      - 3.8b floor check (done): every walker near the camera was sampled along its route. Undercity (22 walkers, 2 977 samples): nobody rises to the terrain above the city; 1 382 of 1 399 samples with something above stay within a yard of the route. The Cleft of Shadow (4 walkers): the terrain lies 1-1.4 yards above the floor at two spots of c1903's route, where "the higher surface" put it on the terrain; a WMO floor near the route's height now wins. Stormwind: 1 909 spots with a floor under a deck or span (a 5-yard grid over the city): from the lower floor 1 908 stay on it (the miss: a span 2.5 yards up), from the deck 1 905 stay on the deck (4 have a liquid surface just above it); guards walk the floor of the gate tunnel under the wall. Undercity's Hepzibah Sedgewick crosses the slime canal at its surface while the floor found was the canal bed 4 yards down: a floor under a liquid now gives the liquid's surface (`CameraLiquid.surfaceOver`). Where no floor lies in the window the route's height is kept (Stormwind's c79792 walks through a house whose 0.5.3 floor is 19 yards above its route; Orgrimmar's c7941 on the ramps of the zeppelin tower). A lookup costs about 0.33 ms in Undercity.
      - 3.8c formation members follow their leader (done). alpha-core (`CreatureGroupsHolder`, `CreatureGroupManager`, `GroupMovement.py`): a spawn's group is the `creature_groups` row with it as member, else the first row with it as leader; a group whose rows' flags together have 0x1 (OPTION_FORMATION_MOVE) moves in formation, and then every member's movement is the group's, overriding wander and waypoints: the leader walks its path (by spawn id, entry or special, whatever its movement type; none: it stands) and each member keeps `dist` yards from it at `angle` from its facing (degrees when above 2 pi), stepping towards that slot every update. 230 groups move in formation (1 347 rows); their leaders: 155 type 2 with a path, 37 of type 0 or 1 that walk a path only because they lead (shown dimmed in 3.8a, now drawn as walked), 38 without a path that stand; 480 members follow (311 of type 0, 94 that no longer wander, 75 of type 2 whose own paths are now drawn dimmed). The API marks each formation link (`moves`, the leader's facing, whether it walks, its always-run flag) and leaves members and leaders out of the wanderers (`app/spawns/creatures/movement.py`: `groups_of`). A member's place is again a pure function of the clock (`FormationRoute` in `web/movement/npc_routes.js`): its slot from the leader's route (`turnAt` gives the leader's facing, the one before and when it changed), first a walk from its spawn into the slot, and when the leader turns a straight walk from the old slot to the new one at the leader's speed, so nothing jumps (a Node check: at most twice the walking step per 20 ms, while crossing as the leader walks on). Members use the leader's motion and speed; one waits until its leader's tile is loaded. Checked in Waterfox: Princess and her two piglets at the Brackwell pumpkin patch (one each side), Christina and her children along a Stormwind canal (13 members in that view); the walkers' update in Stormwind 0.66 ms (was 0.45: more walkers and floor lookups).
      - 3.8d stand and emote states, Stand variations (done). alpha-core keeps a spawn's stand state and emote state only in `creature_addon` (no template field) and sends them when the creature is created (`UNIT_FIELD_BYTES_1`'s stand-state byte, `UNIT_EMOTE_STATE`); the app now sends `stand_state` and the emote state resolved as the client plays it (`app/spawns/routes.py` emote_document: Emotes.dbc joined with EmoteAnims, lookups v5 `emotes.json`; not in Emotes.dbc, EmoteFlags 0x2 or no animation: nothing played, `problem` says which). The client's rules (`Unit_C.cpp` s_standStateAnims, ChooseAnimation, PlayEmoteAnimation, GetEmoteAnimation): sitting plays SitGround, sleeping Sleep, the chair states SitChairLow/Med/High, dead Death held at its end, kneeling KneelLoop (2, sitting on a chair, shows standing); an emote state plays its animation and again whenever it ends, over the stand state except on a sleeping unit; animations are found by the first word of a sequence's name, case aside. A standing NPC with a state gets its own rows in its model's bones texture (`mdx/mdx_model.js` stateRow: per state one row per phase clock after the still row; the texture grows), posed at the state's frozen pose as soon as they are made, playing or not (`ModelStreamer.poseStates`, 0.03 ms a frame in Stormwind), so the injured guards and Thuros Lightfingers sit even when frozen; while walking a unit plays Walk or Run and its state again when it stops. Stand variations while playing, by the client's pick (`mdx_tracks.js` StandSchedule; Engine `Anim/Interface.cpp` SetSeqFrequencies, `Anim/Transform.cpp` PickRandomSequence, RandomInRange, SetSequence; `Unit_C.cpp` OnPickNextStandHandler): the primary (the shortest name) always gets an equal share of what the given frequencies leave of 32767, a variation its own frequency x 32767 or that share; a sequence plays 1 + its replay count (low + (rand() >> 2) % (high - low)) times, then the next pick. Models v18 keep each sequence's frequency and replay range. Checked in Node (Boar: 84.2 / 5.3 / 10.5 %, Human Var 3 with replay 3-10 plays 4-10 times) and in Waterfox (Goldshire: wolves, deer, horses, children, men and women all switch variations). Counts (non-ignored spawns): 192 get a state (Sleep 94, KneelLoop 41, SitGround 21, ReadyUnarmed 13, Death 9, UseStandingLoop 8, EmoteDance 2, Stun, EmoteShout, EmoteSalute and EmoteWave 1 each); 14 keep standing because their model lacks the animation (noted `animation_missing`: three kobolds' EmoteWork, children, centaurs and a dryad asleep, ...); 433 emote states are not in 0.5.3's Emotes.dbc and one has flag 0x2, ignored as the client does and noted `emote_not_played`. Goldshire itself has none (no one sits at the inn's tables in alpha-core's data); the nearest are two Thuros Lightfingers sitting (one walks a path and sits at its stops), then the Stormwind Stockade's injured guards. Transitions (SitGroundDown, KneelStart, ...) and blending between sequences are not done.

### Speed before memory (guideline for step 3)

Fast and without stalls always comes before low memory use:

- Loaded tiles, models and textures are cached and not loaded again when the camera turns back.
- Preload earlier and more, release late: nothing leaves the GPU until GPU memory passes `streaming.memory_budget_mb` (live, default 3 072 MB), and then what is farthest away and least recently used goes first (`web/streaming/residency.js`). Only loads that have not finished are dropped by distance.
- New objects reach the GPU a slice per frame before they are shown (`web/renderer/gpu_uploader.js`), and decoding, merging and mip chains are made in the Web Workers.
- Measure frame time and the longest frame while moving, not only standing still (the flight in `bench.sh`).

### Prestanda i steg 3

Samma mätning efter varje delsteg, så att det syns vad byggnader, doodads och NPC kostar. Headless Chromium på värddatorn (AMD RX 580 via ANGLE/Vulkan), 1600 × 900, `render.fps_cap = 0`, utan vsync och bildtak, efter 15 sekunder när laddkön är tom. Bildtid är tiden mellan bildrutor, CPU är tiden i frame-loopen, GPU är `EXT_disjoint_timer_query_webgl2` runt renderingen. Vyerna: *start* är `world.start_*` i Goldshire, *mark* är `/#x=-9520&y=60&z=90&facing=0.6&pitch=-0.18`; var och en med dimma och i arbetsläge (utan dimma, WDL ut till 3 000 yards).

| Delsteg | Vy | Bildtid | CPU | GPU | Ritanrop | Trianglar | GPU-minne |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 3.1 | start, dimma | 0,72 ms (1 391 fps) | 0,62 ms | 0,51 ms | 12 | 278 766 | 109 MB |
| 3.1 | start, arbetsläge | 0,87 ms (1 147 fps) | 0,80 ms | 0,64 ms | 43 | 314 478 | 109 MB |
| 3.1 | mark, dimma | 0,87 ms (1 150 fps) | 0,73 ms | 0,64 ms | 14 | 408 024 | 108 MB |
| 3.1 | mark, arbetsläge | 1,05 ms (956 fps) | 0,95 ms | 0,80 ms | 48 | 447 152 | 108 MB |
| 3.2 | start, dimma | 0,71 ms (1 404 fps) | 0,56 ms | 0,50 ms | 12 | 278 766 | 109 MB |
| 3.2 | start, arbetsläge | 0,83 ms (1 202 fps) | 0,75 ms | 0,61 ms | 43 | 314 478 | 109 MB |
| 3.2 | mark, dimma | 0,87 ms (1 153 fps) | 0,71 ms | 0,64 ms | 14 | 408 024 | 108 MB |
| 3.2 | mark, arbetsläge | 1,06 ms (944 fps) | 0,95 ms | 0,81 ms | 48 | 447 152 | 108 MB |
| 3.3 | start, fog | 0.76 ms (1 312 fps) | 0.69 ms | 0.54 ms | 96 | 298 439 | 518 MB |
| 3.3 | start, work mode | 1.21 ms (823 fps) | 1.12 ms | 0.84 ms | 458 | 387 158 | 518 MB |
| 3.3 | ground, fog | 0.94 ms (1 071 fps) | 0.85 ms | 0.70 ms | 147 | 428 185 | 523 MB |
| 3.3 | ground, work mode | 1.11 ms (903 fps) | 1.03 ms | 0.85 ms | 214 | 471 426 | 523 MB |
| 3.3 | Stormwind gate, fog | 3.45 ms (291 fps) | 3.34 ms | 0.90 ms | 1 381 | 462 706 | 503 MB |
| 3.4 | start, fog | 1.07 ms (933 fps) | 1.00 ms | 0.92 ms | 319 | 490 043 | 704 MB |
| 3.4 | start, work mode | 1.38 ms (724 fps) | 1.31 ms | 1.19 ms | 681 | 578 762 | 704 MB |
| 3.4 | ground, fog | 1.26 ms (793 fps) | 1.19 ms | 1.13 ms | 373 | 629 758 | 711 MB |
| 3.4 | ground, work mode | 1.44 ms (695 fps) | 1.36 ms | 1.26 ms | 440 | 672 999 | 711 MB |
| 3.4 | Stormwind gate, fog | 3.34 ms | 3.24 ms | 1.16 ms | 1 681 | 677 451 | 696 MB |
| 3.4 | Stormwind trade district, fog | 3.82 ms | 3.73 ms | 1.07 ms | 1 805 | 914 161 | 682 MB |
| 3.5 | start, fog | 1.08 ms (930 fps) | 0.99 ms | 0.91 ms | 337 | 499 471 | 728 MB |
| 3.5 | start, work mode | 1.36 ms (732 fps) | 1.29 ms | 1.22 ms | 699 | 588 190 | 728 MB |
| 3.5 | ground, fog | 1.32 ms (759 fps) | 1.24 ms | 1.17 ms | 483 | 651 639 | 735 MB |
| 3.5 | ground, work mode | 1.45 ms (690 fps) | 1.36 ms | 1.30 ms | 550 | 694 880 | 735 MB |
| 3.5 | Stormwind gate, fog | 3.34 ms | 3.24 ms | 1.18 ms | 1 700 | 685 035 | 706 MB |
| 3.5 | Stormwind trade district, fog | 4.35 ms | 4.25 ms | 1.14 ms | 1 952 | 945 389 | 728 MB |
| 3.5, alpha fix, Chromium | start, fog | 1.18 ms | 1.10 ms | 0.93 ms | 338 | 499 471 | 728 MB |
| 3.5, alpha fix, Chromium | ground, work mode | 1.23 ms | 1.14 ms | 0.90 ms | 551 | 694 880 | 735 MB |
| 3.5, alpha fix, Waterfox | start, fog | 3.13 ms | 1.27 ms | – | 338 | 499 471 | 728 MB |
| 3.5, alpha fix, Waterfox | start, work mode | 3.50 ms | 2.66 ms | – | 700 | 588 190 | 728 MB |
| 3.5, alpha fix, Waterfox | ground, fog | 3.11 ms | 1.49 ms | – | 484 | 651 639 | 735 MB |
| 3.5, alpha fix, Waterfox | ground, work mode | 3.59 ms | 2.45 ms | – | 551 | 694 880 | 735 MB |

From 3.3 on, a flight is measured too (`bench.sh`): the camera flies 2.1 km in a straight line at 150 yards/s, 160 yards up, from Duskwood's edge over Goldshire into Stormwind, starting outside Stormwind's preload radius, so the city loads during the flight. Reported: median, 99th percentile and worst frame.

| Step | Flight | Median | p99 | Worst | Frames > 33 ms |
| --- | --- | --- | --- | --- | --- |
| 3.3, first version | 2.1 km, fog | 0.7 ms | 7.4 ms | 59 ms | 1-3 |
| 3.3, done | 2.1 km, fog | 0.6 ms | 6.3-7.3 ms | 17-71 ms | 0-1 (one first-draw stall in about half of the runs) |
| before 3.4, stall fixed | 2.1 km, fog | 0.6-0.7 ms | 5.6-6.3 ms | 12-18 ms | 0 (in 4 of 4 runs) |
| 3.4, with doodads | 2.1 km, fog | 0.3-0.4 ms | 6.4-6.7 ms | 36-42 ms | 1 (one frame at about 100 yards, outside the frame's own work; see below) |
| 3.5, with NPCs and GOs | 2.1 km, fog | 0.4 ms | 6.7 ms | 32.3 ms | 0 (the slowest frames are deep in Stormwind, at 2 060-2 120 yards) |
| 3.5, alpha fix, Chromium (3 runs) | 2.1 km, fog | 0.4-0.5 ms | 7.1-9.0 ms | 36-94 ms | 1-2 (the frame at about 110 yards in every run) |
| 3.5, alpha fix, Waterfox | 2.1 km, fog | 3.5 ms | 21.6 ms | 34.5 ms | 1 (72 frames over 16 ms, mostly in Stormwind) |
| 3.6, texture upload queue, Chromium (3 runs) | 2.1 km, fog | 0.4 ms | 6.7-7.3 ms | 27-34 ms | 0-1 (none at 100 yards) |
| 3.6, texture upload queue, Waterfox (2 runs) | 2.1 km, fog | 3.5-3.7 ms | 19.7-19.8 ms | 30-36 ms | 0-1 |
| 3.6, DXT textures, Waterfox (3 runs) | 2.1 km, fog | 3.4-3.5 ms | 19.2-20.6 ms | 30-33.5 ms | 0-1 (over 16 ms: nearly all in Stormwind) |
| 3.7.1, liquid textures, Waterfox (2 runs) | 2.1 km, fog | 3.6 ms | 21.1-22.1 ms | 34-39 ms | 1 |
| 3.7.2, particles on, Waterfox | 2.1 km, fog | 3.5 ms | 20.3 ms | 38 ms | 1 (57 frames over 16 ms) |
| 3.7.2, particles off, Waterfox (same session) | 2.1 km, fog | 3.4 ms | 24.7 ms | 51.6 ms | 1 (95 frames over 16 ms) |
| 3.6.1, binary animation tracks, Waterfox | 2.1 km, fog | 3.5 ms | 17.4 ms | 30.9 ms | 0 (45 frames over 16 ms, nearly all entering Stormwind; before: 19.9 ms p99, 28.9 ms worst) |
| 3.6.2, WMO batches per material, Waterfox (3 runs) | 2.1 km, fog | 3.3-3.5 ms | 16.1-17.1 ms | 28.6-32.2 ms | 0 (25-40 frames over 16 ms) |
| 3.6, one streaming budget per frame, Waterfox (3 runs) | 2.1 km, fog | 3.5-3.7 ms | 15.9-16.5 ms | 26.2-28.6 ms | 0 (25-30 frames over 16 ms) |
| 3.6.3, start-up preload, Waterfox (3 runs) | 2.1 km, fog | 3.4-3.6 ms | 15.0-15.7 ms | 26.9-30.8 ms | 0 (20-24 frames over 16 ms) |

**Step 3.4 (doodads), what was found on the way.**

- three.js 0.186's `updateMatrixWorld` recurses into every child whatever `matrixWorldAutoUpdate` says; with Stormwind and its doodads that walk cost 10-34 ms per frame. The scene's walk is off (`scene.matrixWorldAutoUpdate = false`); placed objects compute their world matrix once, the sky its own each frame. Stormwind's CPU per frame fell from 5-6 to 3-4 ms.
- A liquid first coming into view compiled its program mid-flight (88 ms); every program the view uses (WMO, MDX, liquid, the texture pool's flush) is now drawn once at start-up.
- New geometry is spread over frames by `streaming.first_draw_mb` (live, 4 MB per frame): an object never drawn becomes visible when the frame's budget allows.
- Texture pool pages written ahead of use are sampled once per frame (`TexturePool.flush`), so ANGLE applies the queued uploads a frame's worth at a time.
- The doodad plan (which instances are drawn) walks a 64-yard grid near the camera, a slice per frame, and rewrites instance buffers a few models per frame.
- Left: one frame of 36-42 ms at about 100 yards into the flight in most runs; none of the frame's own steps take that long, so it is outside the frame's work (garbage collection or the browser's compositor). Inside Stormwind, the densest views reach about 25 ms frames during the flight (rendering about 10 ms plus a doodad slice); standing still there costs 3.2-3.7 ms of CPU, below the 8 ms at which merging per material would be proposed.

**The first-draw stall (fixed before 3.4).** What was measured and ruled out, in order:

- Geometry upload and VAO creation: 0.1-0.2 ms per first draw. Not the cause.
- Creating textures: 3-5 ms per new 256 x 256 texture, now and then 10-60 ms (ANGLE/Vulkan), while writing into an existing texture costs under 0.1 ms. Fixed with the TexturePool (`web/renderer/texture_pool.js`): model textures, light maps, terrain atlases and WDL minimaps are layers of texture arrays allocated a page at a time, with mip chains made in the worker. A page is allocated with its levels but without a `generateMipmap` pass.
- The scene's own `matrixAutoUpdate` forced three.js's matrix walk into every placed object each frame (10-14 ms with Stormwind in the scene). Fixed: the scene's matrix is fixed.
- Pre-drawing every new mesh into a 1 x 1 target (the uploader) then stalled 40-120 ms at about 200 yards in every flight, unchanged with a byte cap, a scissored draw in the main framebuffer or flushing written pages each frame. Without the pre-draw (meshes upload on their first visible draw, shader programs still warmed at start-up) the worst frame was 11-18 ms in every run. Pre-drawing is removed.

The GPU memory column now includes model textures (300 MB with Stormwind) and the terrain texture array allocated once for every terrain texture (128 MB).

Minimappen (3.2) ritas av webbläsaren utanför WebGL och syns därför inte i GPU-tiden; bildtiden visar att den inte kostar något mätbart.

## Deviations from the client

Every rule the editor uses that the 0.5.3 client does not have, and why. Plain gaps (something the client does that is not done yet) are listed with each step; this list is for rules of our own. Keep it updated whenever such a rule is added or removed.

| Rule | Where | Why |
| --- | --- | --- |
| A WMO group is outdoor with flag 0x08 **or 0x40** (`flags & 0x48`) when finding the camera's group, for the portals that lead outside and for the groups a building is walked from when seen from outside; the client tests 0x08 alone | `web/wmo/wmo_portals.js` | 0.5.3 marks most outdoor city parts with 0x40 only (Stormwind: 4 groups with 0x08, 93 with only 0x40; Orgrimmar's canyon). The client's camera stays near a player on the ground; ours flies, and with 0x08 alone all of Elwynn vanished when flying over Stormwind. 0x48 is the client's own test for exterior lighting |
| With the terrain below the camera before any WMO floor, the camera still counts as inside an interior group when it is within that group's box and either the same building's interior roof is right above it or the floor lies at most 6 yards under the terrain | `web/wmo/wmo_portals.js` | Orgrimmar's terrain runs 1-4 yards above the Cleft of Shadow's floor, under its roof and where it is open to the canyon. A player there walks on the WMO floor with the camera below that terrain, so the client never meets the case; our camera can be above it |
| A WMO doodad also counts as part of every group whose box holds its position, so it is drawn while such a group is reached (and it lies in that group's portal rectangle); the client links a doodad only to its MODR groups | `web/wmo/wmo_model.js`, `web/wmo/wmo_portals.js` | A data quirk: some doodads are listed under a room they do not hang in (the Goldshire inn's two hall chandeliers hang over the ground floor, where the walk from below never reaches the hall). We cannot confirm the client's visual result, and a visibly vanishing object reads as a bug. Decided 2026-11-13 |
| A walker whose floor lies under a liquid walks on the liquid's surface with its Walk animation; a WMO floor within 1.5 yards of the route's height beats terrain above it | `web/movement/npc_walkers.js`, `web/wmo/wmo_portals.js` | The client keeps a unit on what it collides with and swims it in deep liquid (with its swim animation, from the server's movement flags); we have only the route, so the surface stands in for swimming, and the route's height chooses between a WMO floor and terrain that runs just above it (the Cleft of Shadow) |
| Stand variations come from one schedule per display and phase clock, seeded by the display and the clock; NPCs of one display on one clock vary together | `web/mdx/mdx_model.js` standSchedule, `web/mdx/mdx_tracks.js` StandSchedule | The client draws from one shared rand() per unit as it goes; a seeded schedule makes the pose a pure function of the play clock, and posing a skeleton per NPC costs too much (instances share their model's bones rows, as for walking) |
| No blending between sequences (the client blends over each sequence's blend time, 150 ms by default) and no sit-down or stand-up transitions | `web/mdx/mdx_model.js` | Every row shows one sequence at one time; a state is shown as already reached |
| A formation member stands exactly in its slot; it walks from its spawn into it when play starts, and straight across to its new slot when the leader turns | `web/movement/npc_routes.js` | alpha-core steps a member towards its slot every update with smoothing, a look-ahead, faster catching up when lagging and a teleport when far behind; that depends on update timing, while the walkers' place must be a pure function of the play clock (3.8b) |
| Fast water (`fast_a`, one Stormwind group) cycles its 16 frames on the 30-frame liquid clock | `web/liquid/liquid_material.js` | 0.5.3 ships 16 of the 30 frames the client asks for; what the client shows for the missing 17-30 is not known from its source, so the 16 repeat |
| WMO magma and slime: in a cell whose texture coordinate spans more than 2 repeats, the corners on the far side of the jump move by whole repeats to continue the gradient beside them | `libs/wmo/liquid.py` (models v15) | A data quirk: Ironforge's lava ring round the Great Forge stores u modulo 10 (0.26 beside 9.73), and another Ironforge flow and two Blackrock cells have painted outliers. The client interpolates straight across, so one column of cells squeezes about 10 repeats into a band of stripes (reported 2026-11-13). Every corner keeps its texel; 28 of the 0.5.3 client's cells change (6 in R_connect02, 14 in Ironforge group 127, 2+2 in Blackrock) |
| A game object's sequence is the one the client picks for its type and its spawn state, from the first frame on: the client would have played a fallback Open backwards (or a NonLooping Stand) once at load and then held it; here it is held from the start. `render.play_still_go_types` can freeze whole types | `web/mdx/mdx_tracks.js` (goSequence), `web/streaming/spawn_streamer.js` | The editor shows no state changes and has no load moment worth playing; holding the end result is what the client shows a moment after it loads. Decided by the user 2026-11-14 (follow the client exactly; override by type, default none) |
| A wanderer's moves come from a generator seeded per spawn, and every random point is taken | `web/movement/npc_routes.js` | alpha-core draws from the server's generator and drops points the map or navigation rejects. A fixed seed makes every load and every look at the same second show the same walk (decided by the user 2026-11-14); the editor has no navigation mesh to reject points with |
| Walking starts at the spawn when play first starts; every walker's place is a pure function of the play clock | `web/movement/npc_walkers.js` | alpha-core's NPCs walk from server start and only near players. An editor needs a repeatable picture and no drift (decided by the user 2026-11-14) |
| One walk and run rate per model (from its first walker's scale) | `web/mdx/mdx_model.js` moveRates | The client scales each unit's Walk by its own scale. Instances share a model's bones rows; models whose walkers differ in scale would need rows per scale. Instances of one display almost always share a scale |
| Motion is off by default: liquids show frame 1 of 30, particles are simulated a few seconds and then kept still, models stand still; the play key (3.7 part 4) starts it | liquids, particles, models | An editor shows a still that looks like the game; motion costs frames and distracts while placing things. Decided after 3.5 |
| Particles are simulated once per model in model space with a fixed seed per model and emitter, so every instance and every load looks the same | `web/particles/particle_simulation.js` | The client simulates every instance in world space with its own random seed. A shared, stable simulation costs one draw call per emitter for all instances and makes screenshots repeatable; the price: tilted models tilt their smoke |
| A spawn shows the template's first non-zero display, always | `app/spawns` | alpha-core picks one of up to four at random per spawn; an editor must look the same on every load (the others are listed) |
| Markers: a diamond for spawns without a drawn model (marker mode, far away, no model, loading), faint markers for invisible game objects (`render.show_invisible_objects`), optional markers for effect-only objects | `web/spawns`, `web/streaming/spawn_streamer.js` | The client draws nothing for these; in an editor every object must be findable |
| Ignored spawns are hidden, or shown dimmed (`spawns.show_ignored`) | `web/streaming/spawn_streamer.js` | alpha-core skips them; the editor can show them to edit them |
| The work light (`render.work_light`) and work mode without fog (`render.fog_enabled`) | renderer settings | Seeing everything plainly while editing; off by default except as chosen in the settings |
| `.time` overrides the time of day for the page only, and the time then stands still | `web/commands/time_commands.js` | PyPandariaEmu's command moves a running server clock; here all motion waits for the play key |

Approximations of the client's rules (not rules of our own) are noted where they are made: doodad light (`web/mdx/mdx_material.js`), units lit by the sun indoors (`web/streaming/spawn_streamer.js`), weapons in the bind pose until 3.7b.

## Kända risker

- **Several users at once (known item for multi-user use).** AlphaMapsEdit may be used by more than one person at a time. Clients need not be kept in step with each other, except when something is saved (step 4 and later: a save must reach, or at least warn, the others). Today the live settings are global: a change made in one browser reaches every open client through SSE (`app/settings`, `web/settings`), so one person's change of, say, fog or the time of day changes everyone's view; `.time` is per view (it overrides the time of day for that page only). Before several people use it, decide which settings are per user or per page and which stay shared.

- **Large WMOs (measured in 3.3).** Stormwind's GLB is 48 MB with 336 nodes. Loading it no longer stalls: the worker merges its batches per material and sends one buffer (receiving it took 26-28 ms as one object per primitive, now under 3 ms), the template and each instance are built in slices within `streaming.attach_budget_ms`, and every shader variant is compiled and used once at start-up (a first use mid-flight cost 39 ms). Splitting it per group was not needed.
- **Drawing Stormwind costs CPU.** Inside the gate: 1 381 draw calls and 3.3 ms of CPU in three.js per frame (GPU 0.9 ms). Groups outside the view, beyond `lod.wmo_render_radius` or beyond the fog are culled whole. Further options if needed: merge exterior batches per material across groups, or use the client's portals for interiors.
- **One remaining stall.** In about half of the flights, one first draw of a new WMO mesh stalls 30-70 ms on the GPU side (no shader compile, no texture-array write at that moment). Not yet explained.

## Framtida steg

Byggs inte nu, men ingenting görs som stänger dörren för dem. Allt är avstängt som standard via inställningar: AlphaMapsEdit är ett verktyg, inte en spelklient.

- **Animerade terränglager** (lava och liknande: lagerflaggan 0x40 med riktning och hastighet, och 0x80 utan ljus) som klientens `MapChunkRender.cpp`.
- **Sol och moln på himlen:** klientens solsida och mörkare motsida på himmelsvalvet (`DNSky`), sol, måne och molnlager (molnbanden 9–13).
- **Ljus under vattenytan:** vattenvarianterna i `lights.lit` och klientens mörkning efter djup när kameran är under ytan.
- **Vattnets djupfärg:** färgen från nära till djup (banden 14–17) efter vattendjupet, som klientens vattentextur.

- **Animationer** för MDX-modeller (motion is off by default and starts with the play key, see 3.7). `libs/mdx` läser alla chunkar generiskt (`BONE`, `SEQS`, `PIVT` finns kvar oavkodade), och `libs/gltf` kan ta skelett och animationer i samma GLB (publik `add_accessor`, `extra_attributes` för `JOINTS_0`/`WEIGHTS_0`).
- **Shiny water:** the client's optional specular water shader (`Shaders\Pixel\Ocean0.bls`, `CMap::EnableSpecularWater`), as a setting whose default is the client's.
- **River colour under water:** the client colours a river by its depth when the camera is in the liquid, and by the distance from the camera otherwise (`CChunkLiquid::RenderRiver0V`); only the second is done.
- **Playing a single object** (its animation, particles or movement) with the selection and editing step; until then the play key (3.7) starts all motion at once.
- **Waypoint routes on the map** (the 3D view has them since 3.8a; NPC movement is step 3.8).
- **Swimming:** walkers in liquid swim (the model's swim sequence, the body at the client's swim depth) instead of walking on the surface (3.8b floor check, see Deviations from the client).
- **Data issues report (step 4):** a list, and later a view, of data problems the renderer finds: route points far from any floor (Stormwind's c79792 walks through a house whose floor is 19 yards above its route), spawns below the ground, missing models, broken displays. Collected since 3.8c in `web/issues/data_issues.js` (in memory per page, each case once; `window.alphaMapsIssues()`): `route_without_floor` and `model_failed` from the renderer, and from the extractor's `issues` step (`cache/issues/v1/issues.json`, read once per page) `wmo_never_placed` (78 of the client's 492 WMOs, among them Blackrock.wmo with the Molten Span, 76 groups; OilPlatform.wmo is unreadable) and `terrain_hole_without_building` (29 chunks: hole blocks no placed WMO's box covers within 2 yards, such as the Blackrock Mountain doorway in tile 45_34).
- **Viewer for unplaced WMOs and models:** a simple view of one model at a time, on its own (no map), for the WMOs no map places and the models no spawn or placement uses; every WMO already has a GLB in the cache.
- **Egenrenderade minimaps för instanser utan minimap i klienten.** Tio av elva instans-WMO (bland annat Blackfathom, Gnomeregan, Scarlet Monastery, Uldaman, Wailing Caverns och Sunken Temple) saknar minimap-tiles. De kan renderas ovanifrån från WMO-geometrin och texturerna, per grupp, i samma format som klientens WMO-minimaps (128 yards per 256 px).

## Beslut och öppna frågor

### Beslut

| Fråga | Beslut |
| --- | --- |
| UI för minimap och 3D | 3D-vyn fyller sidan; liten kvadratisk minimap uppe till höger, `m` växlar till fullbild, `M` döljer den lilla (se Minimap). Kameran: W/A/S/D, Q (eller Space) upp, E (eller C) ned (`camera.up_key`, `camera.down_key`) |
| Editeringsverktyg | Sparas tills gränssnittet är på plats |
| alpha-cores DBC-databas | 62 av klientens 109 DBC-filer finns, med exakt samma radantal. Det som saknas och behövs (främst `CreatureModelData`) bakas av extractorn till JSON. En ägare i appen döljer varifrån uppslag kommer |
| Minimap-tiles i 0.5.3 | Måste extraheras och sättas ihop innan de renderas |
| Återanvändning från Dashboard-exemplet | Kamerahastighet, LOD, dimavstånd, spawnavstånd, markör eller textur, och vad som laddas (GO, NPC, doodads) blir standardinställningar (se Streaming) |
| Mönster från `pandaria_548_docker` | Katalogstrukturen och framför allt Makefile tas över |
| Omladdning av spawns | alpha-core saknar stöd; editorn ska själv ladda om så mycket som möjligt utan omstart. Ändringar i spelet kräver fortfarande omstart av alpha-core |
| Wheels för Python 3.15 | Finns för Flask, gunicorn, PyMySQL, numpy, Pillow, brotli, pytest, ruff och mypy (kontrollerat i steg 1) |
| Terrängens storlek på disk | `.mesh` behåller positionerna, och originalen ligger kvar bredvid `.gz` och `.br` (4,2 GB för terrängen). Diskutrymme är inget problem, och three.js klickträff mot terrängen ska fungera direkt |
| Vätska | Eget delsteg 2.5b direkt efter minimap-pyramiden: platta ytor per typ först. 0.5.3 har bara flod och hav. From 3.7: the client's textures and rules; water and ocean are opaque, as the 0.5.3 client draws them (see-through water came in later clients; decided 2026-11-13) |
| Index för spawns | alpha-cores spawn-tabeller har bara index på karta. Editorn frågar per karta och filtrerar x/y utan index; alpha-cores schema ändras inte och ingen speglad tabell skapas. Blir det för långsamt föreslås ett rutnät per karta i minnet hos spawn-ägaren, först när mätningarna visat behovet. Uppmätt mot den riktiga servern (MariaDB 13.0, över nätverket): 24 ms per tile, 26 ms för 3×3 tiles, 100–120 ms för en hel kontinent, 64 tiles på 0,3 s med 8 parallella frågor. Inget rutnät behövs |
| Texturformat | 0.5.3 använder BLP2, inte BLP1. Cacheformat nu: PNG. DXT direkt till GPU:n är en möjlig senare optimering |
| Ignorerade spawns (`ignored = 1`) | Innehåll som inte finns i 0.5.3. Dolda som standard; en live-inställning visar dem, och då ritas de nedtonade så att de syns som särskilda |
| Spawns på kartor som saknas i 0.5.3 | Till exempel karta 289. Loggas och hoppas över |
| Humanoida NPC | Ritas i steg 3 med sin bakade textur från `textures\BakedNpcTextures\` på basmodellen för ras och kön, inte som markör: alla använda humanoida displayer har en sådan textur. De fyra displayerna 1644, 1759, 1760 och 2962 saknar sin `CreatureDisplayInfoExtra`-rad och rapporteras som varning |
| 3D-vyns färgrum | Klientens: ljus, blandning och dimma räknas i gamma-rummet som `lights.lit`-färgerna är gjorda för. three.js färghantering är avstängd |
| Terrängens ljus (steg 3.1) | Som klientens `MapChunkRender.cpp`: textur × min(ambient + direkt · N·L, 1), sedan skuggkartan mot skuggfärgen (ambient/3) med ljusets skuggopacitet, sedan linjär dimma. Texturerna upprepas 8 gånger per chunk. Alfa- och skuggkartan läses från texel 0 till 62,5 per chunk som klientens texturmatris; rad och kolumn 63 används aldrig |
| Dimma och ritavstånd | Dimman slutar vid ljusets dimslut eller `render.view_distance`, det som är närmast, och börjar vid start-skalan gånger det; färgen är himmelsband 5. Med dimma klipps allt vid dimslutet, som klientens farclip. `render.fog_enabled = false` är arbetsläget: WDL ritas då ut till `render.wdl_distance`. Kartor utan `lights.lit` får vitt ljus och dimma från `render.fog_color` |
| Tid på dygnet | `render.time_of_day` i timmar, standard 12. Ljusets riktning följer klientens tabell (`SetDirection`) |
| Terrängens texturer i GPU:n | En delad texturarray (256², börjar med 64 lager, dubblas vid behov). Alfakartorna (RGB) och skuggkartan (A) slås ihop till en RGBA-atlas per tile i workern |
| Inställningar som kräver omstart | Inga i nuläget; alla är live. Kolumnen `is_live` och markeringen ”väntar på omstart” finns för när det behövs |

### Kvar att besvara

- [x] Finns wheels för Python 3.15 för alla beroenden? Ja, se Beslut.
