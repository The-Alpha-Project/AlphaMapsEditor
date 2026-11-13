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
| WDT | MVER 18, monolitisk med inbäddade tiles | `libs/wdt` | Klart och testat |
| WDL | MVER 18, `MAOF` och `MARE` | `libs/wdl` | Klart och testat |
| WMO | v14, rot och grupper i en enda fil | `libs/wmo` | Klart och testat |
| MDX | `MDLX`, VERS 1300 i alla 5 545 filer | `libs/mdx` | Klart och testat (statisk geometri) |
| LIT | `lights.lit` per karta (dimma och ljus) | `libs/lit` | Klart och testat |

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

**En fil är tom.** `textures\BakedNpcTextures\311d11f14f5c9fecc06482cee0226e24.blp` har ett DXT1-huvud på 256×256 men inga mip-nivåer, så avkodaren ger fel på den. Mappen `BakedNpcTextures` finns alltså redan i 0.5.3, och den tomma filen används inte av någon NPC.

**Bakade NPC-texturer.** `CreatureDisplayInfoExtra` (fält 18, `BakeName`) pekar på en fil i `textures\BakedNpcTextures\`:

- 2 181 av 2 182 rader har ett namn, och alla de filerna finns. Flera rader delar samma fil: 2 152 olika filer används, och 23 av de 2 175 i mappen används inte.
- Alla är 256×256, går att avkoda och innehåller den färdiga karaktärstexturen med hud, ansikte och kläder.

Det betyder att humanoida NPC kan få riktiga texturer utan att karaktärstexturer byggs ihop: ta basmodellen för ras och kön och lägg den bakade texturen på den. **Beslut:** så ritas de i steg 3.

Täckningen för humanoida NPC (`ExtendedDisplayInfoID` ≠ 0) är 100 %, räknat mot den riktiga servern 2026-11-12 (`alpha_dbc` och `alpha_world`, kontrollerat att filen finns i klienten):

- **Displayer:** 2 153 av 2 157 humanoida displayer har en bakad textur. De 4 som saknas (1644, 1759, 1760 och 2962) pekar på en `CreatureDisplayInfoExtra`-rad som inte finns, och ingen mall använder dem. De rapporteras som varning.
- **Mallar:** alla 2 415 `creature_template` som har en humanoid display i någon av `display_id1`–`display_id4`.
- **Spawns:** alla 6 283 humanoida spawns som inte är ignorerade, av 38 542 (räknat på `spawn_entry1`).

Den tidigare räkningen mot den tillfälliga undersökningsdatabasen gav 2 390 mallar och 5 777 spawns, men räknade bara `display_id1`.

**Färgexpansion.** DXT-färgerna är RGB565. `libs/blp` expanderar dem med bitreplikering (31 → 255), som en GPU gör. Pillow skiftar bara (31 → 248), så vitt blir något grått. Testerna jämför mot Pillow med `ColorExpansion.SHIFT`, som ger exakt samma pixlar.

**Prestanda.** Alla 29 598 texturer gicks igenom i en körning: 29 597 avkodades och den tomma gav fel. Avkodningen tog 26 s för 868 Mpixel, och 4 s gick till att läsa och packa upp MPQ. Att koda allt till PNG med Pillow beräknas till ungefär 110 s och 0,9 GB.

**Cacheformat.** PNG. En möjlig senare optimering är att lämna DXT-texturerna komprimerade och ladda dem direkt till GPU:n.

### WDT

- **Storlek.** `Azeroth.wdt` är 752 MB okomprimerat (300 MB i arkivet), med 685 använda tiles av 64×64.
- **Toppnivå i filen:** `MVER` (18), `MPHD`, `MAIN`, `MDNM` och `MONM`, och för kartor med en global WMO sedan en `MODF`.
  - `MPHD` innehåller antal och offset för `MDNM` och `MONM`: (antal, offset till MDNM-huvudet, antal, offset till MONM-huvudet). Antalet är exakt dubbelt så stort som antalet namn i listan, i alla 20 filer (Azeroth: 3 090 och 1 545 doodadnamn).
  - `MAIN` har 4 096 poster om 16 byte: tilens offset i filen, storlek, flaggor (alltid 0) och utfyllnad. Post `rad * 64 + kolumn`, där `rad = int(32 - x / 533,33)` och `kolumn = int(32 - y / 533,33)`.
  - `MDNM` och `MONM` är globala listor över doodad- och WMO-namn, NUL-avslutade.
- **Kartor med terräng:** 9 av 20, totalt 1 872 tiles.

  | Karta | Tiles |
  | --- | --- |
  | Kalimdor | 951 |
  | Azeroth | 685 |
  | PVPZone02 | 64 |
  | Kalidar | 56 |
  | DeadminesInstance | 36 |
  | Shadowfang, PVPZone01 | 25 var |
  | RazorfenDowns | 24 |
  | RazorfenKraulInstance | 6 |

  De övriga tio har bara en global `MODF` (en WMO som är hela kartan). RazorfenDowns har både tiles och global WMO. UnderMine är helt tom.
- **En tile** börjar på offseten i `MAIN` med fem chunkar i fast ordning: `MHDR` (64 byte), `MCIN`, `MTEX`, `MDDF` och `MODF`.
  - Storleken i `MAIN` slutar exakt efter `MODF` i alla 1 872 tiles.
  - `MHDR` innehåller offseten till de fyra andra, räknade från början av MHDR:s data (fält 0, 1, 3 och 5).
  - `MCIN`: 256 poster med absolut offset, storlek, flaggor och async-id för varje MCNK. Första MCNK ligger direkt efter `MODF`.
  - `MTEX`: tilens texturer, NUL-avslutade. Högst 19 per tile, i snitt 4,6; 47 tiles har fler än 12.
  - `MDDF` (36 byte per doodad) och `MODF` (64 byte per WMO) tolkas i steg 2.6. Goldshire-tilen (rad 49, kolumn 31) har 1 252 doodads och 9 WMO.
- **MCNK** har ett huvud på 128 byte och sedan delarna. Offseten i huvudet räknas från slutet av huvudet. Bara `MCLY` och `MCRF` har tagg.

  | Del | Offset | Innehåll |
  | --- | --- | --- |
  | Höjder | 0 | 145 float32, absoluta: först 9×9 yttre, sedan 8×8 inre punkter |
  | Normaler | 580 | 145 × 3 int8 och 13 byte utfyllnad. Ordningen är (−y, z, −x) i världsaxlar |
  | `MCLY` | i huvudet | 16 byte per lager: textur (index i `MTEX`), flaggor (0x100 = har alfakarta), alfaoffset, effekt |
  | `MCRF` | i huvudet | doodad- och WMO-referenser |
  | Skugga | i huvudet | 64×64 bitar, minst signifikanta biten först; storlek 0 när den saknas |
  | Alfa | i huvudet | 64×64 × 4 bitar per lager efter det första, låg nibble först |
  | Vätska | i huvudet | `MCLQ` utan tagg, 804 byte per satt flagga 0x04 (flod), 0x08 (hav), 0x10 (magma) eller 0x20 (slem), i den ordningen. Pekar på chunkens slut annars |

  Huvudet (128 byte): flaggor, index_x, index_y, radie, antal lager, antal doodadreferenser, offset till höjder, normaler, `MCLY`, `MCRF` och alfa, alfastorlek, offset till skugga, skuggstorlek, area, antal WMO-referenser, hål (u16), utfyllnad (u16), 16 byte lågupplöst texturkarta, 8 byte doodad-flaggor, offset och antal ljudkällor, offset till vätska och 24 byte utfyllnad. Det finns inget positionsfält: chunkens plats följer av tile och index.
- **Verifierat mot data** (sonderna ligger inte i repot; testerna i `tests/libs/wdt/` täcker samma sak):
  - Chunk k i `MCIN` har index_x = k % 16 och index_y = k // 16 i alla 1 872 tiles.
  - Höjden vid Goldshire-teleporten (−9464,1, 72,72) är 56,46 i tilen, mot teleportens z 56,47. Därmed är axlarna bekräftade: index_y och punktrad i går söderut (−x), index_x och kolumn j österut (−y).
  - Normalerna stämmer med lutningen räknad ur höjderna (mse 0,0005) först efter omordningen (−n2, −n0, n1).
  - Hålbitarna går `(i // 2) * 4 + j // 2`. Hål vid chunkkanten fortsätter i grannchunken 13 av 24 gånger med den ordningen, och 0 gånger med kolumnvis ordning.
  - Skugg- och alfakartornas rader går längs i (kontinuitet över chunkkanter). I alfakartorna kommer den låga nibblen först: då är skillnaden mellan pixlar inom och mellan byte lika stor.
  - 109 579 chunkar har inga lager (oftast havsbotten). 191 663 har hav och 10 131 flod. 718 har hål.
  - 10 texturer som `MTEX` nämner finns inte i klienten (till exempel `WinterspringSnowSolid.blp` i 44 tiles). Terrängsteget listar dem som varningar.
- **Vätska (`MCLQ`, 804 byte), verifierat i steg 2.5b:**
  - min- och maxhöjd (float32), 9×9 punkter om 8 byte (4 byte djup och flöde, sedan höjden som float32), 8×8 cellbyte, ett u32 antal flöden och två flödesposter om 40 byte.
  - Punkter utan vätska har höjden FLT_MAX. Celler med låg nibble 0x0F ritas inte, och en cell som ritas har aldrig en hörnpunkt med FLT_MAX. Den låga nibblen är annars 1 i hav och 4 (ibland 0 eller 8) i flod; 0x40 och 0x80 är andra flaggor.
  - Hav ligger på höjd 0 (min 0, max FLT_MIN). Flod har riktiga punkthöjder.
  - Chunkar med både flod och hav (39 st) har två block, floden först.
  - 9×9-rutnätet går som terrängens yttre punkter: flodhöjderna är lika längs delade chunkkanter i alla 74 472 fall i Azeroth, mot 93 % transponerat. Ytorna täcker också sjöarna och floderna på minimappen.
  - **Magma och slem finns inte i 0.5.3.** Alla chunkar har flod, hav, båda eller ingen vätska.
  - 1 249 tiles i fyra kartor har vätska: Azeroth 496, Kalimdor 705, DeadminesInstance 27 och Shadowfang 21.
- **Läsning.** Parsern läser aldrig hela filen. Den hoppar via `MAIN` till en tile och läser bara den tilens chunkar. Att öppna `Azeroth.wdt` tar 13 ms och att läsa Goldshire-tilen 16 ms. Alla 1 872 tiles läses på 22,6 s i en process.

### lights.lit

Verifierat i steg 2.8, mot klientens egen kod (`Common/LightsAndFog.cpp`, `Common/DayNight.cpp`).

- **Filer:** 11 kartor har `lights.lit` (Azeroth 56 ljus, Kalimdor 85, test 19, övriga 1–3). `UnderMine` har version 0x80000003, som klienten avvisar; där används inget ljus. `Azeroth/areatest.lit` (version 2) läses inte av klienten.
- **Layout:** version (0x80000004) och antal ljus. Därefter 64 byte per ljus: chunk (2 int), chunkradie, position (3 float), radie, avtoningsavstånd och namn (32 byte). Därefter fyra block om 5 456 byte per ljus: normalt, storm, under vatten och storm under vatten. Varje block har 18 färgspår med upp till 32 nyckelpunkter (tid, BGRA), 32 dimslut, 32 dimstartsfaktorer, `highlightSky`, 4 × 32 himmelsvärden och molnmask. Alla filers storlek stämmer exakt.
- **Spår:** 0 direktljus, 1 omgivningsljus, 2–7 himmel (sex färger, från zenit till horisont), 8 skuggans opacitet, 9–13 moln (9 är solens och månens färg), 14–17 vatten. Dimmans tider följer spår 7, himmelsvärdenas spår 9. Ett dygn är 2 880 enheter (halvminuter), och spåren går runt vid midnatt med heltalsinterpolering.
- **Enhet:** position, radie, avtoningsavstånd och dimslut lagras i 1/36 yard. Världsposition: x = offset − z/36, y = offset − x/36, z = y/36, med samma offset som WMO-placeringar (17 066,67, eller 0 på dungeonkartor). Ljus 0 är det globala ljuset (chunk −1, −1).
- **Verkan:** ett områdesljus gäller fullt inom sin radie och tonar ut linjärt till avtoningsavståndet. Flera ljus läggs på i avståndsordning ovanpå det globala.
- **Kontroll:** Azeroths områdesljus ligger över sina områden (till exempel Duskwood, Westfall, Blasted Lands och Dun Morogh, ritade över minimapen). Himlen är blå vid middag, vilket bekräftar färgordningen BGRA.
- **Instansernas filer är mallkopior:** Monastery och StormwindPrison innehåller "WestFall" och "WestFallDeadmines". Med dungeon-offset 0 hamnar de långt från instansen, så där verkar bara det globala ljuset, precis som i klienten. På DeadminesInstance, som har terräng, ligger "WestFallDeadmines" exakt över instansens spawns.

### WDL

Verifierat i steg 2.7.

- **Layout:** `MVER` (18), `MAOF` med 64 × 64 absoluta offset (0 = ingen tile) och en `MARE` om 1 090 byte per tile. Den innehåller 545 int16: först 17 × 17 yttre punkter, sedan 16 × 16 inre. Inga `MAHO`. Azeroth har 685 tiles, lika många som WDT:n.
- **Yttre punkt (i, j)** är hörnet på terrängchunk (i, j), med i söderut och j österut som i WDT:n. Mot terrängens höjd i samma punkt avviker de med 0,50 yards i median och högst 1,1 yards, alltså bara heltalsavrundning, på alla 541 008 punkter i alla kartor. Transponerat blir avvikelsen 8,8 yards.
- **Inre punkt (i, j)** ligger nära chunkens medelhöjd (avvikelse 0,57 yards i median, 4,1 vid 95:e percentilen), inte mitthöjden (0,76 respektive 9,4).
- **Hela WDL-ytan mot den fina terrängen**, mätt i alla yttre och inre punkter: 0,58 yards i median, 5,5 vid 95:e percentilen och 290 som max (vid stup). För Elwynn-området utvärderat på den fina terrängens rutnät: 0,85 i median, 10,7 vid 95:e percentilen och 147 som max.
- **Sprickor:** längs tilekanterna interpoleras WDL var 33:e yard och den fina terrängen var 4:e. Den grova kanten ligger över den fina med 0,16 yards i median, 16 vid 99:e percentilen och upp till 496 vid stup. Därför väljs kjolarnas djup per tile.

### WMO v14

Filen innehåller `MVER` (14) och `MOMO`, en behållare med rotdatan: `MOHD`, `MOTX`, `MOMT`, `MOGN`, `MOGI`, `MOPV`, `MOPT`, `MOPR`, `MOLT`, `MODS`, `MODN`, `MODD` och `MFOG` (och i en fil `MCVP`). Efter den kommer alla `MOGP`-grupper i samma fil; Goldshire Inn har 12 grupper och är 1,6 MB. 491 WMO ligger under `World/wmo/`, och en (`TheramoreDocks`) ligger under `World/Kalimdor/`.

Verifierat i steg 2.6b på alla 492 filer (491 går att läsa på 5 s):

- **Rotens poster:** `MOHD` 64 byte (sju antal, ambientfärg, WMO-id). `MOMT` 44 byte per material: version (alltid 5), flaggor, blandningsläge, offset till textur 1 i `MOTX`, färg, ramfärg, offset till textur 2, diffusfärg, marktyp och 8 byte utfyllnad. `MOGI` 40 byte: offset och storlek för gruppens `MOGP` i filen (stämmer i alla filer), flaggor, gränsbox och namnoffset. `MODS` 32 byte. `MODD` 40 byte: namnoffset (24 bitar) och flaggor (8 bitar), position, kvaternion (x, y, z, w), skala och färg (BGRA).
- **MOHD:s antal doodads** stämmer inte med `MODD` i 84 filer. Storleken på `MODD` avgör.
- **Doodad-namn** i `MODN` slutar ofta på `.MDL` (16 877 av 59 468), men filerna i klienten heter `.mdx`. Två `.MDL`-namn och ett `.MDX`-namn saknas helt i klienten.
- **Grupphuvudet** är 128 byte: namn- och beskrivningsoffset, flaggor, gränsbox, **an unused u32, then portal start and portal count (u16 each)** (`SMOGroup` in the client; read until models v10 as two u32, which gave nonsense ranges), fyra dim-id, vätsketyp, två tabeller med fyra batchintervall, grupp-id och 8 byte utfyllnad.
- **Geometrin har inga delade punkter:** `MOVT` har exakt tre punkter per `MOPY`-triangel i alla 3 852 grupper. `MONR`, `MOTV`, `MOCV` och `MOLV` har en post per punkt.
- **`MOPY`** är 4 byte per triangel: flaggor, utfyllnad, material och utfyllnad. 103 004 trianglar har material 0xFF och flaggan 0x08. De finns bara för kollision och ingår inte i `MOIN`.
- **`MOIN`** är u16-index till de trianglar som ritas. **`MOBA`** är 24 byte per batch: ljuskarta, material, gränsbox (6 × int16), första index, antal index, lägsta och högsta punkt, flaggor och utfyllnad. Batchens material skiljer sig från `MOPY` i 3 964 batchar; klienten ritar med batchens.
- **`MOCV`** (BGRA per punkt) är helt nollställd, även alfa, i ytterdelar och ligger runt 55/255 i övriga delar (inbakat ljus).
- **Material:** blandningsläge 0 (ogenomskinligt) 5 899, 1 (alfatest) 269, 2 (alfablandning) 4. **Inga additiva material.** Flaggor: 0x04 (dubbelsidigt) 178, 0x01 (oskuggat) 73, 0x40/0x80 (klämd textur) 200, 0x10 (nattglöd) 105, 0x20 (fönster) 51.
- **`OilPlatform.wmo` är trasig:** efter `MOMO` (10 572 byte) kommer skräp i stället för `MOGP`.
- En textur som `MOMT` nämner saknas: `DUNGEONS\TEXTURES\LAVA\BURNINGSTEPPSLAVA02.BLP`.
- Ljuskartorna (`MOLV`, `MOLM`, `MOLD`), BSP (`MOBN`, `MOBR`) och portaler sparas oavkodade i `libs/wmo`.
- **Portals** (decoded from models v10, `libs/wmo/portals.py`): `MOPV` 3 floats per portal vertex; `MOPT` 20 bytes per portal: first vertex (u16), vertex count (u16), plane (normal, d); `MOPR` 8 bytes per reference: portal (u16), group on the other side (u16), side (i16), filler. A group's references are `MOPR[portal start : start + count]`; read that way they tile `MOPR` exactly (Goldshire inn: 10 portals, its only way outside is portal 0 from group 0 into group 11; Orgrimmar: 209 portals, 418 references). Outdoor groups: 0.5.3 marks most outdoor city parts with 0x40 only (Stormwind: 4 groups with 0x08, 93 with only 0x40; Orgrimmar's canyon 0x845).
- **Interiör och exteriör:** 0.5.3 använder inte interiörflaggan 0x2000; en grupp är exteriör med flaggan 0x08 (791 grupper) och annars interiör (3 061). Interiörernas `MOCV` är verkligt inbakat ljus: 2 575 grupper har varierande ljus (standardavvikelse över 8) och 1 699 ljusa fläckar kring ljuskällor; 204 är helt nollställda. Alfa är i snitt 234.
- **WMO-vätska (`MLIQ`), verifierat i steg 2.6e:** 135 grupper i 27 WMO har flaggan 0x1000 och en `MLIQ`, alltid en vätskeyta per grupp.
  - **Layout:** 30 byte huvud (antal punkter x, y; antal celler x, y; hörn, 3 float; material, u16), sedan (celler x + 1) · (celler y + 1) punkter om 8 byte (4 byte flöde, sedan höjden som float) och en byte per cell (låg nibble 15 = ingen vätska, annars typen). Oanvända punkter har höjden 0.
  - **Rutnätet är vridet mot WMO:ns axlar:** cell (rad r, kolumn q) börjar vid x = hörn x − r · 4,1667 och y = hörn y + q · 4,1667. Med den layouten har 63 % av vätskecellerna ett golv i sin grupp under sig, mot 4 % om x går uppåt. Stormwinds kanaler fyller exakt kanalerna mellan gångbanorna.
  - **Typ:** klientens regel (`CMapObj::RenderLiquid`, reverserad i alpha-cores extractor) läser första cellen med vätska i första raden. Nibble 0, 4 och 8 är vatten (interiört utan gruppflaggorna 0x08 och 0x40), 3 slem och 2, 6 och 7 magma. Fördelning: vatten exteriört 32, vatten interiört 48, slem 34 (Undercity) och magma 21. De vanligaste är Undercity (34 grupper), Stormwind (23), Blackfathom (17) och Ironforge (17).

### Placeringar (MDDF och MODF)

- `MDDF` är 36 byte: index i `MDNM`, unikt id, position (X, Y, Z), rotation i grader (a, b, c), skala (u16, 1024 = 1) och flaggor. `MODF` är 64 byte: index i `MONM`, unikt id, position, rotation, världsbox (min och max X, Y, Z), flaggor, doodad-set, namnset och utfyllnad.
- **Världsposition:** x = offset − Z, y = offset − X, z = Y. För placeringar i en tile är offset 17 066,67 (kartans mitt). För en WMO-kartas globala `MODF` är offset **0**, enligt klientens egen kod (`CMap::CreateMapObjDef` lägger till anroparens position: `CMapChunk` skickar (17 066,666, 17 066,666, 0), den globala MODF:en (0, 0, 0)). Med offset 0 ligger alla creature-spawns i Blackfathom, Wailing Caverns och Uldaman inuti sin instans-WMO; med 17 066 ingen. Rättat i steg 2.8 (placeringar v2). **Rotation:** modellen vrids c grader kring x, sedan a kring y, sedan b + 180 kring z. Samma konvention som alpha-cores kartextractor.
- **Verifierat mot den lagrade världsboxen i `MODF`:** gruppernas boxar, roterade och flyttade, ger samma box med 0,001 yards i median. 814 av 817 kontrollerade placeringar stämmer inom 0,1 yards. De tre som avviker har rotationer över 360° eller verkar ha en föråldrad box.
- **Mot terrängen i Goldshire:** doodads står på marken (höjdavvikelse 0,00 i median, 90 % inom ±0,5 yards). Smedjans och värdshusets origo ligger exakt på terrängen. Ingen byggnad svävar; de lägsta delarna ligger 1–7 yards under marken (grunder, värdshusets källare). Byggnadernas fotavtryck hamnar där minimapen visar dem.
- **En placering nära en tilekant finns i flera tiles** med samma unika id: i Azeroth gäller 1 902 WMO-referenser 1 584 placeringar och 155 913 doodad-referenser 148 824 placeringar. Klienten måste ta bort dubbletter via det unika id:t.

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

Verifierat i steg 2.6c. Alla 5 545 filer läses på 3,2 s.

**196 filer saknar geometri.** De är effekter och hjälpmodeller som bara består av andra chunkar: partikelemittrar (`PRE2`, 137 filer, ofta med hjälpben `HELP`), band (`RIBB`, 29), två kameror (`CAMS`), två hjälmar med bara en fästpunkt (`ATCH`) och 19 helt tomma filer (bland annat gnomernas diadem, `Helm_Circlet_*_GnM`). De vanligaste mapparna är `Item\ObjectComponents` (20), `World\Generic` (11), `Particles` och `Spells`. De får en GLB med en tom rotnod, så att placeringar som pekar på dem hittar en fil.

- **`TEXS`:** 268 byte per textur: utbytbart id (u32), sökväg (260 byte) och flaggor (1 = upprepa i u, 2 = upprepa i v, annars klämd). Flaggorna är 0 (6 290), 3 (3 932), 1 (158) och 2 (11). 1 103 texturer är utbytbara och väljs per display: 11, 12 och 13 är varelsehud (171, 40 och 2), 2 hår (823), 1 karaktärshud (37), och 3, 6, 8, 9, 10 och 14 är sällsynta. Ingen texturfil saknas.
- **`MTLS`:** antal, ett okänt u32 (0 i 5 215 av 5 378 filer), sedan material: storlek, prioritetsplan och antal lager. Inget flaggfält per material, till skillnad från Warcraft 3. Ett lager är 28 byte: storlek, filterläge, skuggflaggor, textur, texturanimation, koordinatset och alfa. 453 lager har därtill animerad alfa (`KMTA`). 8 897 material har ett lager, 388 två och 8 tre.
- **Filterlägen:** 0 ogenomskinligt 5 317, 1 genomskinligt (alfatest) 2 823, 2 blandning 372, **3 additivt 954, 4 additivt med alfa 204**, 5 modulerande 18, 6 modulerande ×2 9. De additiva lagren finns i 661 modeller, främst besvärjelser (237), föremål (235) och världsobjekt (140).
- **Skuggflaggor:** 0x01 oskuggad, 0x02 sfärisk miljökarta, 0x10 dubbelsidig, 0x20 utan dimma, 0x40 utan djuptest, 0x80 utan djupskrivning.
- **`GEOS`:** antal, sedan geoset med storlek och taggade arrayer, var och en med antal: `VRTX` (3 float), `NRMS` (3 float), `UVAS` (antal koordinatset; UV-värdena följer direkt, ett per punkt och set, utan `UVBS`), `PTYP` (**1 byte**; alltid 4 = trianglar), `PCNT` (u32), `PVTX` (u16), `GNDX` (u8), `MTGC` (u32), `MATS` (u32), `BIDX` (u32) och `BWGT` (u32). Sist kommer materialets id, urvalsgrupp, flaggor, radie, min- och maxhörn, antal utsträckningar och 28 byte per utsträckning. Allt detta gäller alla 10 530 geoset. 8 geoset har mer än ett UV-set och ett (i `SeaGiant`) har inget.
- **`GEOA`:** 28 byte plus spår (`KGAO` alfa, 1 float; `KGAC` färg, 3 float; `libs/mdx/geoset_tracks.py`): storlek, **geosetets id**, statisk alfa, färg (3 float) och flaggor. Ordningen skiljer sig från Warcraft 3, där id:t ligger sist. Läst så pekar alla 981 poster i 340 filer på ett befintligt och unikt geoset. **Inget geoset är statiskt dolt:** 616 poster har animerad synlighet (`KGAO`/`KGAC`), och de övriga 365 har en statisk alfa som inte är noll. I 2.6c läste jag fälten i Warcraft 3-ordning och rapporterade felaktigt 107 dolda geoset.
- **Bones and animations** (`SEQS` and the other chunks) are kept raw in `MdxModel.chunks`. Decoded so far (after step 3.5):
  - `BONE`: count (u32), then per bone a node (its own size first: name[80], object id, parent id, flags, tracks up to the node's size), geoset id (i32) and geoset animation id (u32). `libs/mdx/bones.py`.
  - `ATCH`: count (u32), an unknown u32, then per attachment: record size (u32), a node like the bones', the attachment id (u32), then tracks (`KATV`). An attachment's bind-pose position is its node's pivot. `libs/mdx/attachments.py`.
  - `PIVT`: 3 floats per object id.
  - Billboards: a bone with flag 0x08 turns to face the camera. A vertex hangs on its matrix group's bones (`GNDX` → `MTGC` → `MATS`), so one geoset can hold several billboards around different pivots (the three flames of `GeneralCandelabra01`); the pivot is per vertex.
  - `PRE2` (particle emitters, step 3.7): count (u32), then per emitter: record size (u32), a node like the bones' (its flags are the emitter's options), an unknown u32, the emitter type (1 plane 1 731, 2 sphere 785, 3 spline 30), ten floats (speed, variation, latitude, longitude, gravity, z source, life span, emission rate, length, width), rows, columns and style (u32: head, tail or both), tail length and middle time, three colours (3 floats each), three alphas (1 byte each), three scales, twelve u32 texture cells (start, end, repeat per key, head then tail), blend mode (0 alpha, 1 add, 2 modulate, 3 modulate 2x, 4 alpha key), texture, priority plane, replaceable id, two paths of 260 bytes (a model as particle, an emitter model as child), twinkle (fps, on/off, scale min, max), instant velocity scale, tumble (6 floats), drag, spin, wind (x, y, z, time), follow (4 floats), the spline's point count and 3 floats per point, squirts (u32), and then tracks to the record's end (`KP2E` emission rate 683, `KVIS` visibility 928, `KP2S` speed 129 and others; count, interpolation, global sequence, keys of time and value, tangents from hermite on). It is the client's `MdxReadEmitters2`, not Warcraft 3's layout (which has no unknown u32 and no count first). Read to their exact size for all 2 546 emitters in 713 files. `libs/mdx/particles.py`.
  - `SEQS`: count (u32), 140 bytes per sequence: name[80], start, end (i32), then speed, flags, bounds, frequency, replay and blend time.
  - Tracks (`libs/mdx/tracks.py`): key count (u32), interpolation (u32: 0 none, 1 linear, 2 hermite, 3 bezier), global sequence (i32, -1 none), then per key the time (i32), the value and, from hermite on, an in and an out tangent. Rotations are packed quaternions of 8 bytes (`C4QuaternionCompressed`): x is the top 22 bits signed × 2^-21, y and z the next two 21-bit fields signed × 2^-20, w = √(1 − x² − y² − z²), never negative. `GLBS`: one u32 length per global sequence; a length of 0 keeps that clock at 0.
  - Nodes (`libs/mdx/nodes.py`): every node is the client's generic object (`ReadBinGenObject`): its size, name[80], object id, parent id (-1 none), flags, then `KGTR` translation, `KGRT` rotation (packed quaternions), `KGSC` scale tracks. `BONE`: count, per bone the node plus geoset id and geoset animation id; `HELP`: count, nodes; `ATCH` and `PRE2` hold a node after each record's size. 18 515 bones, 3 413 helpers, 3 203 attachments and 2 546 emitters in the client; bones hang under bones (9 547) or helpers (2 248) or nothing (6 669); 51 bones in gnome helmets name a parent of another kind. A vertex's matrix group (GNDX into MTGC/MATS) has 1-7 bones, averaged by the client.
  - `TXAN` (texture animations): count (u32), then per animation its size (u32, the whole record) and tracks to its end: `KTAT` translation (3 floats), `KTAR` rotation (packed quaternions), `KTAS` scale (3 floats). A material layer names one by its texture animation id. In 57 files, 160 layers: translations mostly bezier on global sequences (88) or per sequence (49 bezier, 18 linear), 6 rotations, 2 scales. `libs/mdx/texture_animations.py`.
  - **Not handled yet:** lock-axis billboards (flags 0x10, 0x20 and 0x40: turned around one axis only; `Box67` in Elwynn's `LampPost` has 0x40) and billboards under billboarded parents (a vertex is turned only when its own bones carry 0x08). Such vertices are drawn as they lie in the bind pose.
- **Placering:** samma transform som för WMO (se Placeringar). I Goldshire ligger trädens nedersta punkter 1,3 yards under marken i median (rötter), buskar 0,4 och staket 0,6; ingen doodad svävar. Staketen ritade över minimapen följer vägkanter och åkrar, så rotationen stämmer.

### Visningsuppslag

- **`CreatureDisplayInfo`** (3 620 rader, 10 fält): id, modell (`CreatureModelData`), ljud, extra-id, skala, alfa, tre texturvarianter och blod-id. En texturvariant är ett filnamn i modellens katalog. 1 791 varianter nämns; 91 saknas, varav 86 hör till displayer vars modell finns.
- **Humanoida displayer** (2 153) använder basmodellen för ras och kön (17 modeller, till exempel `HumanMale.mdx`) med den bakade texturen. En enda använder en färdig varelsemodell, `HumanMaleWarriorHeavy`.
- **Humanoida basmodeller innehåller alla varianter** som egna geoset, med urvalsgruppen som geoset-id. HumanMale har 46 geoset: 0 kroppen, 1–13 frisyrer (1 är den kala skalpen), och sedan 100 per sektion: 1xx skägg, 2xx polisonger, 3xx mustasch, 4xx handskar, 5xx stövlar, 7xx öron, 8xx ärmar, 9xx byxor, 10xx dublett, 11xx byxdublett, 12xx tabard, 13xx rock (eller ben) och 14xx ländskynke. Sektion s med värde n visar geoset 100 · s + n. Hår och dvärgarnas skägg använder hårtexturen (utbytbart id 6), resten huden (id 1).
- **Urvalet** följer klientens egen kod, som finns i `Alpha/WoW` (`CharacterCustomizationCore.cpp`, `Unit_C.cpp`, `ComponentCore.cpp`), och är porterat till `extractor/humanoid.py` med klientens tabeller:
  - **Frisyr:** `CharHairGeosets` (ras, kön, frisyr → geoset; om skalpflaggan är satt visas också geoset 1).
  - **Ansiktshår:** `CharacterFacialHairStyles` (ras, kön, variant → skägg, mustasch, polisonger; geoset 100 + skägg + 1, 200 + polisonger + 1, 300 + mustasch + 1).
  - **Standardvärden:** öron 2, handskar och stövlar 1, resten 1 eller dolt.
  - **Utrustning:** de tio `NPCItemDisplay`-platserna (huvud, axlar, skjorta, bröst, midja, ben, fötter, handleder, händer, tabard) läses som `ItemDisplayInfo`. Deras fyra geoset-grupper ändrar klädsektionerna efter klientens prioriteter, och vissa plagg döljer andra (en rock döljer byxor och stövlar).
  - **Hjälm:** en hjälm kan dölja hår, ansiktshår och öron enligt `HelmetGeosetVisData` per ras.
- **Hårtexturen** kommer från `CharTextureVariationsV2` (sektion 6, frisyr, hårfärg). 1 845 av 2 153 humanoider har en. Övriga är tauren (147, utan hårtexturer), skalliga (130, frisyr 0) och 31 med en hårfärg som saknas i tabellen; klienten byter inte textur för dem heller.
- **Visuellt kontrollerat** på fyra NPC:er vid Goldshire Inn: Innkeeper Farley, Smith Argus, Priestess Josetta och en Stormwind Guard. Med urvalet syns frisyr, skägg, rock respektive tabard, och vaktens hjälm döljer håret. Utan urvalet syns rock, ärmar och handskar ovanpå varandra.
- **Inte geoset:** hjälmar, axelskydd och vapen är egna föremålsmodeller (`ItemDisplayInfo.models`) som fästs vid modellens fästpunkter. Det hör till steg 3.
- **`GameObjectDisplayInfo`** (477 rader, 12 fält): id, modellsökväg och tio ljud. 28 sökvägar säger `.mdl` och 7 är WMO. Tre "sökvägar" är skräp, bland annat ett SQL-fragment.
- **Saknas i klienten:** 7 varelsemodeller (displayerna 4, 46, 64, 151, 1062, 1063 och 1064) och 12 GO-modeller. Ingen spawn som inte är ignorerad använder någon av dem (kontrollerat mot den riktiga databasen).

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
- Tilesen är 256×256 och DXT-kodade, utan alfa.
- **Verifierat i steg 2.5:**
  - `mapCC_RR`: första talet är kolumnen, det andra raden. Alla 951 Kalimdor-namn stämmer med WDT:ns tiles så, mot 408 åt andra hållet.
  - Bildens x går österut och y söderut (norr uppåt). Kanten mot grannen i nästa kolumn skiljer i snitt 14 per kanal, transponerat 85.
  - Katalognamnen stämmer inte alltid med kartans: `RazorfenDownsInstance` är kartan RazorfenDowns och `RazorfenKraul` är RazorfenKraulInstance. Båda har exakt WDT:ns tiles.
  - `WailingCavernsInstance` har en enda tile (0, 0) men kartan har ingen terräng; den används inte. Fyra `Kalimdor\Tanaris\PassiveDoodads\Ruins\...`-tiles är doodad-minimaps.
  - Azeroth har 701 minimap-tiles mot 685 i WDT:n: 678 gemensamma, 23 utan terräng (enstaka testtiles och hörn) och 7 terrängtiles utan minimap. Kalidar har minimap för 16 av 56 tiles, PVPZone01 ingen alls.
- Det finns också `World\Minimaps\wmo\...` med läsbara namn för en del WMO-minimaps.

### WMO-minimaps

Verifierat i steg 2.6d.

- **Namn:** `<katalog>\\<wmo>_<grupp>_<x>_<y>.blp` i `md5translate.txt`; samma bilder finns med läsbara namn under `World\\Minimaps\\wmo\\`. 2 404 tiles hör till **181 WMO**; fyra tiles hör till `TanarisRuins03`, som inte är någon WMO.
- **Instanser:** bara en av elva instans-WMO, `RazorfenDowns_instance`, har minimap-tiles (24 st, i 11 av gruppernas). De andra 180 är byggnader i världen (kapell, slott, smedjor, värdshus, lador ...). Wailing Caverns och Orgrimmar har tiles för grupper som WMO:n inte har (16, 17 respektive 196, 197).
- **Skala:** 2 px per yard; en hel tile är 256 px för 128 × 128 yards. Antalet tiles per grupp är ⌈gränsbox / 128⌉ i 99 % av grupperna. Kanttiles är beskurna till närmaste tvåpotens (32, 64, 128 px).
- **Orientering:** tile (x, y) täcker gruppens gränsbox från (min x + 128x, min y + 128y). Bilden har x åt höger och **y uppåt**, och den är förankrad i cellens nedre vänstra hörn. Ihopsatt blir mappningen x = min x + kolumn/2, y = min y + (bildhöjd − rad)/2, i WMO-lokala spelaxlar. Kontrollerat mot gruppernas golvtrianglar:
  - korskorrelation över 614 grupper och åtta orienteringar
  - golvet ligger till 99–100 % inuti bilden i varje RazorfenDowns-grupp
  - WMO-väggarna överlagrade på de ihopsatta bilderna följer bildernas väggar, för RazorfenDowns, Goldshire Inn och Duskwood Chapel
- **Alfa:** tilesen har 1-bitars alfa; utanför golven är de genomskinliga.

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
