# libs/

Delade bibliotek för spelets filformat (0.5.3), använda av både extractor och app.

Regel: ett bibliotek tar emot `bytes` och returnerar enkel data (dataclasses, listor,
numpy-arrayer). Det vet ingenting om Flask, databasen eller projektets sökvägar.

| Katalog | Format |
| --- | --- |
| `mpq/` | MPQ-arkiv (0.5.3: ofta en fil per arkiv, t.ex. `*.wdt.MPQ`) |
| `dbc/` | WDBC |
| `blp/` | BLP1-texturer |
| `wdt/` | Alpha-WDT med inbäddade ADT/MCNK |
| `wmo/` | WMO v14 |
| `mdx/` | MDX-modeller |
| `gltf/` | Skrivare för glTF/GLB |

Tomma i steg 1; byggs i steg 2, verifierade mot riktiga filer.

**Bor inte här:** filsökvägar, databasfrågor, HTTP.
