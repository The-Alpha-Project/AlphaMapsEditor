# AlphaMapsEdit – uppdrag

Du ska bygga ett nytt projekt, **AlphaMapsEdit**: en webbaserad editor för NPC:er (creatures) och gameobjects (GO) i världsdatabasen för emulatorn **alpha-core** (World of Warcraft 0.5.3).

Arbetet görs i tre steg. **Stanna efter varje steg**, sammanfatta vad som gjorts och vad som återstår, och vänta på mitt godkännande innan du går vidare. Om något är oklart eller om du måste göra ett antagande som är svårt att ändra senare: fråga hellre än att gissa.

---

## 1. Bakgrund och referensprojekt

Alla mina World of Warcraft-projekt ligger i `~/projekt/World of Warcraft/`. Läs igenom följande **innan** du skriver kod:

| Projekt | Vad du ska titta på |
| --- | --- |
| `PyPandariaEmu` (PPE) | Kartvisarna och Dashboard-exemplet (minimap och 3D-karta för Mists of Pandaria 5.4.8). Egna bibliotek för MPQ, DBC och texturer. |
| `pandaria_548_docker` | Referens för hur Docker-miljön byggs upp: **katalogstrukturen och framför allt Makefile** ska tas över. |

Viktigt om PPE: biblioteken är skrivna för 5.4.8. 0.5.3 skiljer sig mycket (se avsnitt 6). Återanvänd idéer och struktur där det går, inte kod rakt av utan att verifiera formatet.

Jag är inte nöjd med gränssnittet i PPE. I det här projektet ska vi i första skedet **bara visa världen**.

---

## 2. Förhållningslinjer

> ”Den enklaste lösningen vinner alltid, men den behöver alltid vara så komplex som uppgiften kräver. Varken mer eller mindre.”

1. **Snabbt att arbeta i.** Uppstart får vara seg, arbetet får inte vara det. Allt dyrt görs i förväg av extractorn; Flask hanterar bara det som ändras.
2. **Tydlighet före kompakthet.** Jag föredrar lite mer kod som är tydlig framför kompakt, ”pythonisk” kod. Av två val vinner tydlighet, om det inte finns en mycket bra anledning. Koden ska gå att förstå och ändra om en månad, av mig eller någon annan.
3. **Top-down.** Varje entrypoint ska gå att läsa uppifrån och ned: `main()` → `bootstrap()` → `register_routes()`. Ingen dold registrering eller magi.
4. **En väg in / internt API.** Varje tabell eller resurs har exakt **en** ägarklass. Exempel: en klass äger creature-spawns, en annan GO-spawns. Andra delar som vill spawna eller editera går via ägaren, aldrig direkt mot databasen.
5. **DRY och KISS.** Formatläsning finns en gång, i `libs/`, och används av både extractor och app.
6. **Inga designmönster av slentrian.** Ett mönster används bara som ett medvetet val, och då dokumenterat i koden.
7. **Katalogstruktur efter ansvar.** Liknande områden grupperas. Inte en `server/`-katalog med allt i.

### NASA:s 10 regler som riktlinjer

| Regel (anpassad) | Tillämpning |
| --- | --- |
| Enkelt kontrollflöde | Ingen rekursion, inga dolda hopp, tidiga `return` vid fel |
| Begränsade loopar | Varje loop har en känd övre gräns, särskilt vid binärparsning |
| Korta funktioner | Riktvärde högst ~60 rader, en uppgift per funktion |
| Assertions | Kontrollera indata och formatantaganden (magic bytes, storlekar) |
| Minsta scope | Inga globala tillstånd utöver konfiguration |
| Kontrollera returvärden | Inga tysta `except`; fel loggas eller lyfts med kontext |
| Ingen metaprogrammering | Inga metaklasser, ingen dynamisk import, inga egna magiska decorators |
| Varningar som fel | Linter och typkontroll körs via Makefile och ska vara rena |

### Kodkonventioner

- **Alla** `.py`-filer börjar med:

```python
#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
```

- Typhints överallt, `dataclass` för data som flyttas mellan lager.
- En fil har ett ansvar; filnamnet säger vad den äger.
- Varje toppkatalog har en kort `README.md`: vad som bor här och vad som inte gör det.

---

## 3. Teknikval

| Område | Val |
| --- | --- |
| Språk | Python 3.15 |
| API | Flask + gunicorn (bara små JSON-svar: spawns, inställningar) |
| Statiska filer | nginx, förkomprimerade (gzip/brotli), långa cache-headers |
| Databas | MariaDB på **extern** server. **Ingen SQLite.** |
| Databasåtkomst | **Ingen ORM.** Handskriven, parametriserad SQL i ägarklasserna via en egen liten `database/`-modul med anslutningspool och hjälpfunktioner (`fetch_all`, `fetch_one`, `execute`). |
| DB-drivrutin | PyMySQL, eller MariaDB Connector/Python om det finns wheel för 3.15 |
| 3D | three.js (WebGL2) |
| Minimap | Leaflet med `CRS.Simple` |
| Live-uppdatering | Server-Sent Events |
| Miljö | Docker + docker compose + Makefile, efter mönster från `pandaria_548_docker` |

Kontrollera i steg 1 att alla beroenden har wheels för Python 3.15 och rapportera eventuella problem.

---

## 4. Katalogstruktur

Utgå från detta. Justera efter `pandaria_548_docker` där det är rimligt, och motivera avvikelser.

```text
AlphaMapsEdit/
├── Makefile
├── docker-compose.yml
├── .env.example
├── docker/                  # en Dockerfile per tjänst, nginx.conf
├── sql/
│   └── settings/            # 001_schema.sql, 002_defaults.sql ...
├── libs/                    # delade bibliotek, vet inget om Flask/DB
│   ├── mpq/
│   ├── dbc/
│   ├── blp/
│   ├── wdt/                 # alpha-WDT med inbäddade ADT
│   ├── wmo/                 # v14
│   ├── mdx/                 # alphans modellformat
│   └── gltf/                # skrivare för glTF/GLB
├── extractor/               # CLI-pipeline
│   ├── main.py
│   └── steps/               # textures.py, terrain.py, models.py, minimap.py, lookups.py
├── app/                     # Flask
│   ├── main.py
│   ├── bootstrap/           # uppstart, DB-kontroller, migreringar
│   ├── database/            # pool och frågehjälpare
│   ├── settings/            # ägare av inställningar + SSE
│   ├── world/               # tile-manifest, höjdfrågor
│   └── spawns/
│       ├── creatures/       # ägare av creature-spawns
│       └── gameobjects/     # ägare av GO-spawns
├── web/                     # klientens JS
│   ├── main.js
│   ├── renderer/
│   ├── streaming/           # prioritering, buffringsringar
│   ├── camera/
│   └── minimap/
├── tests/                   # speglar libs/, extractor/, app/
└── cache/                   # genereras av extractorn (volym, ej i git)
```

Regel för `libs/`: ett bibliotek tar emot bytes och returnerar enkel data (dataclasses, listor, numpy-arrayer). Det vet ingenting om Flask, databasen eller projektets sökvägar.

Spelets datafiler (MPQ) monteras som en **skrivskyddad volym** och ligger aldrig i repot eller i en image.

---

## 5. Databaser, inställningar och uppstart

### Databaser

| Databas | Ägare | Editorns åtkomst |
| --- | --- | --- |
| alpha-cores världsdatabas | alpha-core | Läs; skriv endast via spawn-ägarna |
| alpha-cores DBC-databas | alpha-core | Endast läs (innehåller mycket men inte allt) |
| AlphaMapsEdit-inställningar | AlphaMapsEdit | Läs och skriv via `app/settings/` |

Verifiera databasnamn och tabeller mot alpha-cores egen konfiguration och SQL-filer; anta inget.

### Inställningar

- `.env` innehåller **bara** det som måste finnas innan databasen nås: DB-värd, port, användare, lösenord, databasnamn och sökväg till speldatan.
- Allt annat ligger i inställningsdatabasen. Varje inställning har en kolumn som anger om den kan ändras live eller kräver omstart.
- Så många inställningar som möjligt ska kunna ändras **utan sidomladdning**: när en live-inställning ändras skickar Flask en händelse via SSE (”settings changed, version N”), och klienten hämtar om och tillämpar.

### Standardinställningar från Dashboard-exemplet

Läs ut följande från Dashboard-exemplet i PPE och lägg dem som startvärden i `sql/settings/002_defaults.sql`:

- kamerans hastighet
- LOD-nivåer och avstånd
- dimmans avstånd
- spawnavstånd (hur långt bort saker laddas in)
- visningssätt för spawns: markör eller modell med textur
- vad som laddas: GO, NPC och doodads, var för sig eller samtidigt

### Uppstart (första och varje gång)

1. Läs `.env`.
2. Kontrollera anslutning till MariaDB.
3. Saknas inställningsdatabasen: skapa den och kör SQL-filerna i `sql/settings/` i nummerordning.
4. Finns den: kör bara filer nyare än versionen i tabellen `schema_version` (idempotent).
5. Kontrollera alpha-cores databaser. Saknas de: starta ändå i läget **”väntar på alpha-core”** med tydlig status, och koppla upp automatiskt när de finns, så att allt fungerar direkt. Editorn skapar **inte** alpha-cores databaser.
6. Kontrollera att `cache/` är färdigextraherad; annars visa status och föreslå `make extract`.

### Ändringar och omladdning

- Varje ändring som en spawn-ägare gör loggas även i editorns egen databas och kan exporteras som en SQL-patch.
- alpha-core saknar stöd för att ladda om spawns utan omstart. **Editorn** ska själv ladda om så mycket som möjligt utan omstart. Ändringar syns i spelet först efter omstart av alpha-core.

---

## 6. 0.5.3-formaten

| Bibliotek | 0.5.3 | 5.4.8 (PPE) |
| --- | --- | --- |
| `mpq` | Äldre, enklare MPQ; många filer ligger som en fil per arkiv (t.ex. `*.wdt.MPQ`) | Nyare MPQ med utökade tabeller |
| `dbc` | WDBC | WDBC/WDB2 med andra fält |
| `blp` | BLP2 (rättat efter undersökningen i steg 2; först antaget BLP1) | BLP2 |
| `wdt` | Monolitisk WDT med inbäddade ADT/MCNK | Separata ADT-filer |
| `wmo` | v14 | v17 |
| `mdx` | MDX (Warcraft 3-släkt) | M2 |

Verifiera varje format mot de faktiska filerna innan du skriver parsern. Skriv tester mot riktiga filer.

---

## 7. Förextrahering

Allt som inte ändras under arbete bakas av extractorn till `cache/` och serveras statiskt av nginx:

| Data | Bakas till |
| --- | --- |
| Texturer (BLP2) | PNG (ev. WebP); DXT direkt till GPU:n är en möjlig senare optimering |
| Modeller (MDX) och byggnader (WMO v14) | glTF/GLB |
| Terräng | Binära vertex-, normal- och indexbuffrar per chunk |
| Terrängens texturlager | Alphamaps per chunk + sammansatt textur för långt håll |
| Doodad- och WMO-placeringar | Manifest per tile (JSON) |
| Höjddata | Kompakt höjdkarta per tile |
| DBC-uppslag som saknas i alpha-cores DBC-databas | JSON |
| Minimap | Tiles extraheras, sätts ihop och byggs till en PNG-tilepyramid |

- Förkomprimera allt utom PNG. Lägg stegversionen i sökvägarna: `cache/<steg>/v<stegversion>/...` (beslut i steg 2.3).
- Extractorn är **inkrementell**: varje steg hoppar över filer vars källa och stegversion inte ändrats.
- Spawns förextraheras **inte**; de hämtas per tile-område via Flask med index på kartid och x/y-position.

---

## 8. Gränssnitt (det enda som finns i det här skedet)

- 3D-vyn fyller hela sidan.
- En **liten kvadratisk minimap** i övre högra hörnet, minimalistisk, likt spelets men kvadratisk. Den följer kameran och visar position och riktning.
- Tangenten **`M`** växlar mellan liten minimap och fullbildskarta (`M` igen eller `Esc` går tillbaka).
- Minimap och 3D-vy använder samma världskoordinater.
- Inga editeringsverktyg ännu. De bestäms när gränssnittet är på plats.

---

## 9. Streaming i 3D

- Start i **Goldshire** med Dashboard-exemplets standardinställningar.
- Det som är framför kameran laddas först. Terräng, byggnader, doodads, NPC och GO följer samma prioritering.

| Zon | Innehåll | Tillstånd |
| --- | --- | --- |
| 1. Ritbuffer | Det som syns i kamerans synfält inom ritavståndet | Laddat och ritas |
| 2. Förladdningsring | En cirkel runt kameran ut till förladdningsradien | Laddat, ritas inte |
| 3. Utkastningsradie | Utanför en radie större än förladdningsradien | Släpps från minnet |

- Utkastningsradien är större än förladdningsradien (hysteres), så att tiles inte laddas och släpps om och om igen vid en gräns.
- Laddkön sorteras efter avstånd viktat med vinkeln mot kamerans riktning: nära och framför först, nära och bakom sedan, långt bort sist. Kön räknas om när kameran flyttats eller vridits mer än en tröskel, inte varje bildruta. Antalet samtidiga hämtningar är begränsat.
- Radier, trösklar och antal samtidiga hämtningar är live-inställningar.

---

## 10. Steg

### Steg 1 – Miljön

1. Läs `pandaria_548_docker` och PPE:s Dashboard-exempel. Sammanfatta kort vad du tar över.
2. Skapa katalogstrukturen med `README.md` per toppkatalog.
3. Makefile efter mönster från `pandaria_548_docker`, med minst: `build`, `up`, `down`, `restart`, `logs`, `shell`, `db-init`, `db-migrate`, `extract`, `test`, `lint`, `clean-cache`.
4. `docker-compose.yml` med tjänsterna nginx, app och extractor. Ingen databascontainer; MariaDB är extern.
5. `.env.example` med bara det minimum som anges ovan.
6. `app/database/`, `app/bootstrap/` och SQL-filerna för inställningsdatabasen, inklusive `schema_version` och standardvärdena.
7. `app/settings/` som ägare av inställningar, med SSE.
8. En tom sida som visar status för databaser (inställningar, alpha-core) och cache.
9. Rapportera om alla beroenden fungerar på Python 3.15.

**Klart när:** `make build && make up` startar miljön, inställningsdatabasen skapas och populeras automatiskt, statussidan visar korrekt läge, och en ändrad live-inställning syns i webbläsaren utan sidomladdning.

### Steg 2 – Format och extractor

1. Undersök 0.5.3-klientens filer och alpha-cores databaser: vad finns i DBC-databasen, vad saknas, och vilka tabeller äger creature- och GO-spawns.
2. `libs/mpq` och `libs/dbc`, med tester mot riktiga filer.
3. `libs/blp` och extractorsteget för texturer till PNG.
4. `libs/wdt` och terrängsteget: binära buffrar och höjdkartor.
5. Minimap: extrahera, sätt ihop och bygg tilepyramiden.
6. `libs/wmo`, `libs/mdx`, `libs/gltf` och modellsteget.

**Klart när:** `make extract` producerar en komplett och inkrementell `cache/` för minst Eastern Kingdoms, och testerna går igenom.

### Steg 3 – 3D-världen

1. Terräng och kamera i Goldshire med streaming och buffringsringar.
2. Liten minimap uppe till höger med `M` för fullbild.
3. WMO-byggnader.
4. MDX-doodads, instansierade.
5. NPC och GO från databasen, enligt inställningen markör eller modell med textur.

**Klart när:** sidan öppnas direkt i Goldshire, det som är framför kameran ritas först, världen laddas mjukt när kameran rör sig, och minimappen följer med.
