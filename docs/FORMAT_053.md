# 0.5.3-formaten och alpha-cores databaser

Fynd från undersökningen i steg 2 (2026-11-12). Underlaget är 0.5.3-klientens `Data/` och alpha-core `dd598019` (2026-07-05): `world.sql` och `dbc.sql` med `updates.sql` inlästa. Varje påstående här är kontrollerat mot de riktiga filerna, och det som `libs/` bygger på har tester i `tests/libs/`.

## Klientens filer

`Data/` innehåller tre sorters filer:

| Var | Vad | Antal |
| --- | --- | --- |
| `Data/*.MPQ` (basarkiv) | `dbc`, `fonts`, `interface`, `misc`, `model`, `sound`, `speech`, `texture` | 8 arkiv, 42 227 filer |
| `Data/World/**/<namn>.MPQ` (enskilda arkiv) | En fil per arkiv: 20 `.wdt`, 20 `.wdl`, 492 `.wmo` | 532 arkiv |
| Lösa filer | `textures/Minimap/md5translate.txt`, `Wow.ini`, `tos.html`, `interface.MPQ.bk`, en `errorlog.txt` i en WMO-katalog | 5 |

Innehållet i basarkiven:

| Arkiv | Filer | Innehåll |
| --- | --- | --- |
| `dbc.MPQ` | 109 | `DBFilesClient\*.dbc` |
| `model.MPQ` | 5 545 | `.mdx`: World 3 969, Item 913, Spells 382, Creature 210, övrigt 71 |
| `texture.MPQ` | 29 601 | 29 598 `.blp`, 3 `.blx` (okända, gnomiska maskindelar) |
| `misc.MPQ` | 288 | 251 `.wlw` och 10 `.wlm` (vatten), 12 `lights.lit`, shaders (`.bls`), `World\dnc.db`, `world.def` |
| `interface.MPQ` | 179 | `.xml`, `.lua`, `.toc` |
| `sound.MPQ`, `speech.MPQ` | 6 426, 75 | `.wav`, `.mp3`, `.mid` |
| `fonts.MPQ` | 4 | `.ttf` |

Katalognamnen på disk stämmer inte alltid med namnen i datan. Till exempel ligger kartan `Test` (id 29) i `World/Maps/test/`. Klienten byggdes för Windows, så `GameData` matchar skiftlägesokänsligt.

## Format

| Format | 0.5.3 | Bibliotek | Status |
| --- | --- | --- | --- |
| MPQ | v0, 32-byte huvud, sektorer om 4096 byte, bara zlib | `libs/mpq` | Klart och testat |
| DBC | WDBC i alla 109 filer | `libs/dbc` | Klart och testat |
| BLP | **BLP2**, inte BLP1 (palett och DXT) | `libs/blp` | Klart och testat |
| WDT | MVER 18, monolitisk med inbäddade tiles | `libs/wdt` | Steg 2.4 |
| WDL | MVER 18, `MAOF` och `MARE` | `libs/wdl` | Senare |
| WMO | v14, rot och grupper i en enda fil | `libs/wmo` | Steg 2.6 |
| MDX | `MDLX`, VERS 1300 i alla 5 545 filer | `libs/mdx` | Steg 2.6 |
| LIT | `lights.lit` per karta (dimma och ljus) | – | Senare |

### MPQ

- **Format.** Alla arkiv är version 0. Hash- och blocktabellen är krypterade med de vanliga nycklarna. Hashtabellens storlek är en tvåpotens, mellan 16 och 65 536.
- **Komprimering.** Bara zlib (0x02) förekommer i det som lästs: alla DBC, texturer och modeller, Azeroths WDT och WMO-proven. Ingen fil använder PKWARE implode. `libs/mpq` avvisar okända metoder med ett tydligt fel.
- **Basarkiven** har en `(listfile)` och en `(attributes)`. Båda är krypterade med nyckeljustering (flaggorna `0x00030200`).
- **Ett enskilt arkiv** har tre block:
  - filen själv, lagrad under sitt namn utan sökväg (`Azeroth.wdt`, inte `World\Maps\Azeroth\Azeroth.wdt`)
  - ett okomprimerat block på 16 byte, troligen en MD5
  - `(attributes)`

  Det finns ingen listfile. Filens namn kommer därför från arkivets namn minus `.MPQ`.
- **Kryptering.** Ett krypterat ord är 4 byte. Om en sektor inte är jämnt delbar med 4 lämnas de sista 1–3 byten okrypterade.

### DBC

- **Gemensamt format.** Alla 109 filer är WDBC och alla strängar är UTF-8.
- **Fältbredd.** Fälten är 4 byte, utom i tre tabeller med fält på 1 eller 2 byte:
  - `CharBaseInfo`: 3 fält på 6 byte
  - `CharStartOutfit`: 41 fält på 152 byte
  - `SpellVisual`: 21 fält på 69 byte

  Läsaren kontrollerar därför att varje fält ryms i posten, i stället för att lita på att `field_count * 4 == record_size`.
- **Verifierade layouter** i `libs/dbc/tables.py`:

| Tabell | Fält (index) |
| --- | --- |
| `Map` (13 fält, 52 byte) | 0 id, 1 katalog, 2 pvp, 3 is_in_map, 4 namn (enUS), 5–11 övriga språk, 12 språkmask |
| `CreatureModelData` (14 fält, 56 byte) | 0 id, 1 flaggor, 2 modellsökväg (`Creature\Kobold\Kobold.mdx`), 3 storleksklass, 4 skala (float), 5 blod-id. Fält 6–13 är okontrollerade |

### BLP2

Alla 29 598 texturer börjar med `BLP2` och typ 1. Kombinationerna av kodning och alfa:

| Antal | Kodning | Alfabitar | Alfakodning | Exempel |
| --- | --- | --- | --- | --- |
| 8 054 | DXT | 0 | 0 (DXT1) | ansiktstexturer |
| 4 887 | palett | 8 | 8 | hår |
| 4 709 | DXT | 1 | 0 (DXT1 med 1-bitars alfa) | minimap-tiles |
| 4 066 | palett | 0 | 8 | ansikten |
| 3 346 | DXT | 0 | 0, utan mipmaps | minimap-tiles |
| 2 256 | DXT | 8 | 1 (DXT3) | hud |
| 1 105 | DXT | 1 | 0 | varelser |
| 389 + 359 + 13 | DXT | 8 / 0 / 1 | 1 / 0 / 0 | mipmap-flagga 2 |
| 394 + 2 | palett | 1 | 8 | hår, detaljtexturer |
| 8 + 8 + 1 | palett | 8 / 0 / 0 | 2 / 2 / 8 | partiklar |
| 1 | palett | 1 | 4 | `TaxiMap00.blp` |

Den vanligaste storleken är 256×256 (10 591 texturer), sedan 128×64 och 128×32.

**Mip 0 stämmer i alla filer.** Storleken på mip 0 är exakt vad formatet kräver i varje fil:

- palett: bredd×höjd index plus bredd×höjd×alfadjup bitar
- DXT: 8 eller 16 byte per 4×4-block

För palettbilder bestäms alfaplanet alltså bara av alfadjupet. Alfakodningen (2, 4 eller 8) är metadata utan betydelse. Paletten är BGRA, men dess fjärde byte är inte alfa. Alla bilders mått är jämnt delbara med 4.

**En fil är tom.** `textures\BakedNpcTextures\311d11f14f5c9fecc06482cee0226e24.blp` har ett DXT1-huvud på 256×256 men inga mip-nivåer, så avkodaren ger fel på den. Mappen `BakedNpcTextures` finns alltså redan i 0.5.3, vilket är användbart när humanoida NPC ska få riktiga texturer.

**Färgexpansion.** DXT-färgerna är RGB565. `libs/blp` expanderar dem med bitreplikering (31 → 255), som en GPU gör. Pillow skiftar bara (31 → 248), så vitt blir något grått. Testerna jämför mot Pillow med `ColorExpansion.SHIFT`, som ger exakt samma pixlar.

**Prestanda.** Alla 29 598 texturer gicks igenom i en körning: 29 597 avkodades och den tomma gav fel. Avkodningen tog 26 s för 868 Mpixel, och 4 s gick till att läsa och packa upp MPQ. Att koda allt till PNG med Pillow beräknas till ungefär 110 s och 0,9 GB.

**Cacheformat.** PNG. En möjlig senare optimering är att lämna DXT-texturerna komprimerade och ladda dem direkt till GPU:n.

### WDT

- **Storlek.** `Azeroth.wdt` är 752 MB okomprimerat (300 MB i arkivet), med 685 använda tiles av 64×64.
- **Toppnivå i filen:** `MVER` (18), `MPHD`, `MAIN`, `MDNM` och `MONM`.
  - `MPHD` innehåller offset och storlek för `MDNM` och `MONM`.
  - `MAIN` har 4 096 poster om 16 byte: tilens offset i filen, storlek, flaggor och utfyllnad. Raden är världens x och kolumnen världens y: `rad = int(32 - x / 533,33)`, `kolumn = int(32 - y / 533,33)`.
  - `MDNM` och `MONM` är globala listor över doodad- och WMO-namn.
- **En tile** börjar på offseten i `MAIN` och innehåller:
  - `MHDR` (64 byte)
  - `MCIN`: 256 poster med offset och storlek för varje MCNK. Offseten är absolut i filen.
  - `MTEX`: tilens texturer, NUL-separerade
  - `MDDF` (36 byte per doodad) och `MODF` (64 byte per WMO)

  Storleken i `MAIN` täcker bara huvudet. MCNK-chunkarna följer efter och hittas via `MCIN`. Goldshire-tilen (rad 49, kolumn 31) har 1 252 doodads och 9 WMO.
- **MCNK** har ett huvud på 128 byte och sedan delarna. Offseten i huvudet räknas från slutet av huvudet:
  - höjder på offset 0: 145 float utan tagg, först 9×9 yttre och sedan 8×8 inre punkter. De är absoluta, till exempel 69–109 i Goldshire.
  - normaler: 145 × 3 byte, utan tagg
  - `MCLY` (16 byte per lager) och `MCRF` (doodad- och WMO-referenser), båda med tagg
  - alfakartor: 4-bitars, 2 048 byte per extra lager
  - skuggkarta, och vätska (`MCLQ`) när den finns

  Fälten som ännu inte är kontrollerade verifieras i steg 2.4.
- **Läsning.** Parsern läser aldrig hela filen. Den hoppar via `MAIN` till en tile och läser bara den tilens chunkar. En läsning av Goldshire-tilen tar 12 ms, och processen använder som mest 66 MB.

### WMO v14

Filen innehåller `MVER` (14) och `MOMO`, en behållare med rotdatan: `MOHD`, `MOTX`, `MOMT`, `MOGN`, `MOGI`, `MOPV`, `MOPT`, `MOPR`, `MOLT`, `MODS`, `MODN`, `MODD` och `MFOG`. Efter den kommer alla `MOGP`-grupper i samma fil; Goldshire Inn har 12 grupper och är 1,6 MB. 491 WMO ligger under `World/wmo/`, och en (`TheramoreDocks`) ligger under `World/Kalimdor/`.

### MDX

Alla 5 545 filer är `MDLX` med `VERS` 1300. Chunkar med antal filer:

| Chunk | Filer |
| --- | --- |
| `MODL`, `VERS` | 5 545 |
| `SEQS` | 5 544 |
| `PIVT` | 5 524 |
| `TEXS` | 5 522 |
| `MTLS` | 5 378 |
| `GEOS`, `BONE` | 5 349 |
| `CLID` | 2 191 |
| `PRE2` | 713 |
| `GLBS` | 702 |
| `HELP` | 567 |
| `GEOA` | 340 |
| `EVTS` | 338 |
| `ATCH` | 281 |
| `CAMS` | 232 |
| `HTST` | 126 |
| `RIBB` | 95 |
| `TXAN` | 57 |
| `LITE` | 43 |

Till skillnad från WDT och WMO lagras taggarna i läsordning, inte bakvända.

## Minimap

Minimap-tiles har ingen läsbar sökväg i arkiven. Översättningen ligger i den lösa filen `textures/Minimap/md5translate.txt`, som är grupperad per katalog:

```text
dir: Azeroth
Azeroth\map00_00.blp	c21521f5111a9b4446b52deb1fa9fe9d.blp
```

- `mapXX_YY` är tilens koordinater. Målet är `textures\Minimap\<md5>.blp` i `texture.MPQ`.
- Alla 4 394 poster finns i arkivet:
  - 701 för Azeroth (WDT:n har 685 tiles)
  - 955 för Kalimdor
  - 2 404 för WMO-minimaps (`dir: wmo\...`)
  - resten för instanser
- Tilesen är 256×256 och DXT-kodade.
- Det finns också `World\Minimaps\wmo\...` med läsbara namn för en del WMO-minimaps.

## alpha_dbc

62 av klientens 109 DBC-filer finns som tabeller, och radantalet stämmer exakt för alla 62. Utöver dem finns alpha-cores egna `applied_updates` och `mdx_models_data`. Den senare har 213 rader med kort modellnamn, skala, radie och höjd, men ingen sökväg.

**Finns, och används av editorn:**

| Tabell | Används till |
| --- | --- |
| `CreatureDisplayInfo` | ModelID och texturvarianter 1–3 |
| `CreatureDisplayInfoExtra` | Humanoida NPC |
| `GameObjectDisplayInfo` | Full sökväg till `.mdx` |
| `Map`, `AreaTable`, `WMOAreaTable`, `WorldMapArea`, `WorldMapContinent` | Kartor och områden |
| `TerrainType` | Terrängtyper |

**Saknas, och behövs:**

| Tabell | Varför |
| --- | --- |
| `CreatureModelData` | ModelID → `.mdx`. Utan den går det inte att rita NPC-modeller |
| `GroundEffectTexture`, `GroundEffectDoodad` | Markvegetation |
| `AreaPOI` | Kartikoner |
| `CharTextureVariationsV2`, `CharHairGeosets`, `CharHairTextures`, `CharVariations`, `HelmetGeosetVisData` | Humanoida NPC, senare |

**Saknas, och behövs inte:** ljud, UI, animationsuppslag, namnfilter och hårdvarutabeller. Det gäller de övriga 34 av de 47.

Ingen `Light.dbc` finns i 0.5.3. Ljus och dimma ligger i `World\Maps\<karta>\lights.lit` i `misc.MPQ`.

Extractorn bakar de tabeller som saknas till JSON. En enda ägare i appen svarar på uppslagen, och resten av koden vet inte om svaret kom från `alpha_dbc` eller från JSON.

## Kartor

Det finns 22 kartor i `Map`. Alla utom `ScottTest` (25) har både WDT och WDL. `Test` (29) och `test` (13) pekar på samma `World/Maps/test/test.wdt`.

| id | Katalog | Creatures | GO |
| --- | --- | --- | --- |
| 0 | Azeroth | 18 863 | 11 851 |
| 1 | Kalimdor | 18 149 | 8 121 |
| 33 | Shadowfang | 146 | 37 |
| 34 | StormwindJail | 93 | 0 |
| 36 | DeadminesInstance | 205 | 35 |
| 43 | WailingCaverns | 243 | 119 |
| 44 | Monastery | 131 | 8 |
| 47 | RazorfenKraulInstance | 181 | 59 |
| 48 | Blackfathom | 207 | 34 |
| 70 | Uldaman | 120 | 199 |
| 109 | SunkenTemple | 149 | 23 |
| 129 | RazorfenDowns | 54 | 36 |

Antalen räknar bara spawns som inte är ignorerade. Kartorna 2, 13, 17, 30, 35, 37, 42 och 90 har inga spawns, eller bara några enstaka.

## Spawn-tabeller i alpha_world

| Tabell | Rader | `ignored = 1` | Kolumner som editorn använder |
| --- | --- | --- | --- |
| `spawns_creatures` | 57 077 | 18 534 | `spawn_id`, `spawn_entry1..4`, `map`, `position_x/y/z`, `orientation`, `wander_distance`, `movement_type`, `ignored` |
| `spawns_gameobjects` | 35 182 | 14 653 | `spawn_id`, `spawn_entry`, `spawn_map`, `spawn_positionX/Y/Z`, `spawn_orientation`, `spawn_rotation0..3`, `ignored` |

- **Index.** `spawns_creatures` har bara index på `map`. `spawns_gameobjects` har index på `spawn_map` och `spawn_entry`. På kontinenterna väljer MariaDB ändå en full tabellskanning, eftersom en kontinent är omkring 40 % av raderna. En tile-fråga (båda tabellerna, med join mot template) tar 13–16 ms, och en hel kontinent tar 90–110 ms. Ingen ändring behövs, enligt beslutet i ARKITEKTUR.md.
- **Mallar.** `creature_template` har 8 592 rader; dess `display_id1..4` pekar på `CreatureDisplayInfo.ID`. `gameobject_template` har 8 093 rader; dess `displayId` pekar på `GameObjectDisplayInfo.ID`.
- **Ignorerade spawns** är innehåll som inte finns i 0.5.3. De är dolda som standard. En live-inställning visar dem, och då ritas de nedtonade.
- **Kartor som saknas.** 2 GO-spawns ligger på karta 289, som inte finns i 0.5.3. De loggas och hoppas över.

**Tabeller som pekar på en spawn** måste hanteras av spawn-ägarna innan en spawn tas bort eller får nytt id:

| Tabell | Kolumn | Rader | Pekar på |
| --- | --- | --- | --- |
| `creature_addon` | `guid` | 6 444 | `spawns_creatures.spawn_id` |
| `creature_movement` | `id` | 68 296 | `spawns_creatures.spawn_id` (waypoints) |
| `creature_groups` | `leader_guid`, `member_guid` | 5 674 | `spawns_creatures.spawn_id` |
| `npc_gossip` | `npc_guid` | 1 567 | `spawns_creatures.spawn_id` (CASCADE i alpha-cores modell) |
| `pool_creature` | `guid` | 95 | `spawns_creatures.spawn_id` |
| `pool_gameobject` | `guid` | 22 676 | `spawns_gameobjects.spawn_id` |

`creature_movement_template` pekar på `creature_template.entry`, inte på en spawn. `creature_movement_special.id` saknar beskrivning i alpha-cores modell. Det kontrolleras när spawn-ägarna byggs.
