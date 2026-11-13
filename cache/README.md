# cache/

Genereras av `make extract`. Ligger inte i git (bara denna fil och `.gitkeep`).
Serveras skrivskyddat av nginx under `/cache/` med långa cache-headers.

```text
cache/
├── manifest.json (+ .gz, .br)   stegens versioner och sökvägar; skrivs sist
├── textures/v1/                 en PNG per BLP-textur, sökväg i gemener med /
│   └── .state.json              vad som bakats, för inkrementella körningar
└── terrain/v2/
    ├── layout.bin               texturkoordinater och atlaskoordinater, samma för alla tiles
    │                            (v2: atlasen läses som klienten, texel 0 till 62,5 per chunk)
    ├── maps.json                kartorna: katalog, Map.dbc-id, antal tiles, global WMO
    └── <karta>/                 WDT-katalogen i gemener, t.ex. azeroth/
        ├── tiles.json           tilesen med lägsta och högsta höjd
        ├── <rad>_<kol>.mesh     positioner, normaler, lagertexturer, index (libs/terrain/mesh.py)
        ├── <rad>_<kol>.json     texturlista och lager per chunk
        ├── <rad>_<kol>.alpha.png    alfaatlas, lager 1–3 i R, G, B (libs/terrain/layout.py)
        ├── <rad>_<kol>.shadow.png   skuggatlas
        └── <rad>_<kol>.height   kompakt höjdkarta för appen (libs/terrain/heightmap.py)
├── minimap/v1/
│   ├── maps.json                koordinatöversättning och varje kartas tiles
│   └── <karta>/<z>/<x>_<y>.png  Leaflet-pyramid: zoom 6 = en tile per ADT-tile, zoom 0 = hela kartan
├── gpu_textures/v1/            <path>.ktx2 beside every texture PNG: DXT blocks as they are, palette images as RGBA8
├── models/v7/
│   ├── index.json               alla modeller: sökväg → typ, källnamn och varningar
│   ├── <sökväg i gemener>.glb   en GLB per modell; texturer via relativ URI till textures/v1/
│   └── <sökväg>.lightmaps/      a WMO's light maps, <group>_<n>.png, next to its GLB
├── placements/v3/
│   └── <karta>/                 tiles.json, <rad>_<kol>.json och global.json (WMO-kartor); WMOs carry their world box
├── wmo_minimaps/v1/             index.json och <wmo-sökväg>/<grupp>.png, en bild per WMO-grupp
├── lights/v1/                   <karta>.json: ljus och dimma över dygnet, och maps.json
├── wdl/v1/                      <karta>/<rad>_<kol>.glb (terräng på långt håll) och tiles.json
├── lookups/v4/                  creature_displays.json (with attachment points and worn items),
│                                gameobject_displays.json, item_displays.json,
│                                creature_model_data.json, warnings.json
└── liquid/v1/
    ├── maps.json                kartor med vätska och vätsketyperna
    └── <karta>/
        ├── tiles.json           tiles med vätska och vilka typer
        └── <rad>_<kol>.liquid   ett ytnät per typ (libs/terrain/liquid.py)
```

En full extrahering tar ungefär 5 GB: texturerna 0,7 GB, terrängen 4,2 GB minimap 0,1 GB, vätska 0,5 GB, modeller 0,9 GB och placeringar 0,1 GB.

Varje steg skriver under `<steg>/v<stegversion>/`. När versionen höjs byts
sökvägen, så webbläsaren kan cacha filerna för alltid; den gamla katalogen tas
bort när en körning lyckats.

`manifest.json` skrivs sist och bara när alla steg lyckats. Saknas den visar
statussidan "Cachen är inte extraherad".

`make clean-cache` tömmer katalogen.
