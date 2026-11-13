# libs/

Delade bibliotek för spelets filformat (0.5.3), använda av både extractor och app.

Regel: ett bibliotek tar emot `bytes` (eller, för stora filer som WDT, något med
`size` och `read(offset, längd)`) och returnerar enkel data (dataclasses, listor,
numpy-arrayer). Det vet ingenting om Flask, databasen eller projektets sökvägar.

| Katalog | Format |
| --- | --- |
| `mpq/` | MPQ v0-arkiv och `GameData`, ägaren som hittar en fil oavsett arkiv |
| `dbc/` | WDBC |
| `blp/` | BLP2-texturer |
| `wdt/` | Alpha-WDT med inbäddade ADT/MCNK; `geometry.py` vet var terrängens punkter ligger i världen |
| `minimap/` | `md5translate.txt`: vilken hashad BLP som är vilken minimap-tile |
| `terrain/` | Projektets egna terrängformat i `cache/`: mesh, höjdkarta, alfa- och skuggatlas, layout, vätskeytor |
| `lit/` | `lights.lit`: ljus, dimma och himmel över dygnet, med klientens interpolering |
| `wdl/` | WDL: grov höjdkarta (`MARE`) och meshen med kjolar för terräng på långt håll |
| `wmo/` | WMO v14: rot (`MOMO`) och grupper (`MOGP`, each batch with its vertex base from the header tables); light maps (`lightmaps.py`: MOLV, MOLD); oavkodade chunkar sparas i `raw` |
| `mdx/` | MDX-modeller (VERS 1300): statisk geometri, material och texturer; alla chunkar sparas oavkodade för ben och animationer senare |; `attachments.py` reads the attachment points (ATCH, PIVT) in the bind pose
| `gltf/` | GLB-skrivare (`builder.py`), behållaren (`glb.py`) och axelbytet spel → glTF (`axes.py`); valideras med `make validate-gltf` |

Byggs i steg 2, testade mot riktiga 0.5.3-filer (`tests/libs/`). Klara: `mpq/`, `dbc/`, `blp/`, `wdt/`, `terrain/`, `minimap/`, `gltf/`, `wmo/`, `mdx/`, `wdl/`, `lit/`.

`GameData` tar datakatalogen som argument; biblioteket vet inte var den är monterad.

**Bor inte här:** filsökvägar, databasfrågor, HTTP.

`ktx2/`: KTX2 files (writer and reader) for the GPU-ready textures; `blp/levels.py` gives a BLP's own mip levels in a GPU format.
