# extractor/

CLI-pipeline som bakar speldatan till `cache/` innan arbetet börjar (`make extract`).

- `main.py` – läses uppifrån och ned: kontrollera indata, kör stegen i ordning, skriv `manifest.json` sist.
- `steps/` – ett steg per fil (textures, terrain, minimap, models, lookups). Läggs till i steg 2.

Speldatan monteras skrivskyddat på `/data/wow` från `WOW_DATA_PATH` i `.env`.
Extractorn är inkrementell: ett steg hoppar över filer vars källa och stegversion inte ändrats.

**Bor inte här:** formatläsning (ligger i `libs/`), något som rör databasen eller Flask.
