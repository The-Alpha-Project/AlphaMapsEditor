# cache/

Genereras av `make extract`. Ligger inte i git (bara denna fil och `.gitkeep`).
Serveras skrivskyddat av nginx under `/cache/` med långa cache-headers.

```text
cache/
├── manifest.json (+ .gz, .br)   stegens versioner och sökvägar; skrivs sist
├── textures/v1/                 en PNG per BLP-textur, sökväg i gemener med /
│   └── .state.json              vad som bakats, för inkrementella körningar
└── terrain/v1/
    ├── layout.bin               texturkoordinater och atlaskoordinater, samma för alla tiles
    ├── maps.json                kartorna: katalog, Map.dbc-id, antal tiles, global WMO
    └── <karta>/                 WDT-katalogen i gemener, t.ex. azeroth/
        ├── tiles.json           tilesen med lägsta och högsta höjd
        ├── <rad>_<kol>.mesh     positioner, normaler, lagertexturer, index (libs/terrain/mesh.py)
        ├── <rad>_<kol>.json     texturlista och lager per chunk
        ├── <rad>_<kol>.alpha.png    alfaatlas, lager 1–3 i R, G, B (libs/terrain/layout.py)
        ├── <rad>_<kol>.shadow.png   skuggatlas
        └── <rad>_<kol>.height   kompakt höjdkarta för appen (libs/terrain/heightmap.py)
```

En full extrahering tar ungefär 4,9 GB: texturerna 0,7 GB och terrängen 4,2 GB.

Varje steg skriver under `<steg>/v<stegversion>/`. När versionen höjs byts
sökvägen, så webbläsaren kan cacha filerna för alltid; den gamla katalogen tas
bort när en körning lyckats.

`manifest.json` skrivs sist och bara när alla steg lyckats. Saknas den visar
statussidan "Cachen är inte extraherad".

`make clean-cache` tömmer katalogen.
