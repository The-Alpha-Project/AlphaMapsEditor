# extractor/

CLI-pipeline som bakar speldatan till `cache/` innan arbetet börjar (`make extract`).

- `main.py` – läses uppifrån och ned: läs inställningar, kontrollera indata, kör stegen i ordning, skriv `manifest.json` sist.
- `options.py` – `extract.workers` och `extract.png_compress_level` från inställningsdatabasen; `--workers` och `--png-level` går före (`make extract EXTRACT_ARGS="--workers 8"`).
- `steps/` – ett steg per fil. Klart: `textures.py` (BLP2 → PNG) `terrain.py` (WDT-tiles → mesh, alfa- och skuggatlas, höjdkarta) `minimap.py` (minimap-tiles → PNG-tilepyramid per karta) `liquid.py` (MCLQ → vätskeytor per typ), `models.py` (WMO och MDX → GLB) `placements.py` (MDDF/MODF → manifest per tile) `lookups.py` (displayId → modell och texturer) `wmo_minimaps.py` (WMO-minimap-tiles → en bild per grupp) `wdl.py` (WDL → grov GLB per tile) och `lights.py` (lights.lit → ljus och dimma som JSON).
- `models/` – omvandling modell → GLB: `paths.py` (sökvägar och textur-URI), `wmo.py` och `mdx.py`.
- `humanoid.py` – vilka geoset och vilken hårtextur en humanoid display visar (en portering av klientens logik).
- `maps.py` – kartorna i Map.dbc som har en WDT; terräng och minimap namnger sina kataloger efter dem.
- `pool.py` – kör ett stegs uppgifter i parallella processer, med en `GameData` per process.
- `state.py` – inkrementella körningar: ett steg gör bara om filer vars källarkiv, stegversion eller parametrar ändrats.
- `output.py` – atomisk skrivning och förkomprimering (.gz och .br) av allt utom PNG; brotli kvalitet 11 upp till 256 KB, 9 över det.
- `manifest.py` – `cache/manifest.json`.

Speldatan monteras skrivskyddat på `/data/wow` från `WOW_DATA_PATH` i `.env`.

En källfil som inte går att avkoda loggas, hoppas över och listas under `skipped` i manifestet.
Den sparas i stegets `.state.json` med sha256 för sina byte och provas inte igen förrän de ändras.
Sådant som inte stoppar ett steg men är värt att titta på (till exempel texturer som en tile
nämner men klienten saknar) listas under `warnings`.
Alla andra fel stoppar körningen, och då skrivs inget manifest.

**Bor inte här:** formatläsning (ligger i `libs/`) och Flask.
