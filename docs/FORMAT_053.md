# The 0.5.3 formats and alpha-core's databases

Findings from the survey in step 2 (2026-11-12). The basis is the 0.5.3 client's `Data/` and alpha-core `dd598019` (2026-07-05): `world.sql` and `dbc.sql` with `updates.sql` loaded. Every statement here was checked against the real files, and what `libs/` builds on has tests in `tests/libs/`.

## The client's files

`Data/` holds three kinds of files:

| Where | What | Count |
| --- | --- | --- |
| `Data/*.MPQ` (base archives) | `dbc`, `fonts`, `interface`, `misc`, `model`, `sound`, `speech`, `texture` | 8 archives, 42 227 files |
| `Data/World/**/<name>.MPQ` (single archives) | One file per archive: 20 `.wdt`, 20 `.wdl`, 492 `.wmo` | 532 archives |
| Loose files | `textures/Minimap/md5translate.txt`, `Wow.ini`, `tos.html`, `interface.MPQ.bk`, an `errorlog.txt` in a WMO directory | 5 |

The contents of the base archives:

| Archive | Files | Contents |
| --- | --- | --- |
| `dbc.MPQ` | 109 | `DBFilesClient\*.dbc` |
| `model.MPQ` | 5 545 | `.mdx`: World 3 969, Item 913, Spells 382, Creature 210, other 71 |
| `texture.MPQ` | 29 601 | 29 598 `.blp`, 3 `.blx` (unknown, gnomish machine parts) |
| `misc.MPQ` | 288 | 251 `.wlw` and 10 `.wlm` (water), 12 `lights.lit`, shaders (`.bls`), `World\dnc.db`, `world.def` |
| `interface.MPQ` | 179 | `.xml`, `.lua`, `.toc` |
| `sound.MPQ`, `speech.MPQ` | 6 426, 75 | `.wav`, `.mp3`, `.mid` |
| `fonts.MPQ` | 4 | `.ttf` |

The directory names on disk do not always match the names in the data. For example the map `Test` (id 29) lies in `World/Maps/test/`. The client was built for Windows, so `GameData` matches case-insensitively.

## Formats

| Format | 0.5.3 | Library | Status |
| --- | --- | --- | --- |
| MPQ | v0, 32-byte header, 4096-byte sectors, zlib only | `libs/mpq` | Done and tested |
| DBC | WDBC in all 109 files | `libs/dbc` | Done and tested |
| BLP | **BLP2**, not BLP1 (palette and DXT) | `libs/blp` | Done and tested |
| WDT | MVER 18, monolithic with embedded tiles | `libs/wdt` | Done and tested |
| WDL | MVER 18, `MAOF` and `MARE` | `libs/wdl` | Done and tested |
| WMO | v14, root and groups in a single file | `libs/wmo` | Done and tested |
| MDX | `MDLX`, VERS 1300 in all 5 545 files | `libs/mdx` | Done and tested (geometry, nodes, tracks, emitters) |
| LIT | `lights.lit` per map (fog and light) | `libs/lit` | Done and tested |

### MPQ

- **Format.** Every archive is version 0. The hash and block tables are encrypted with the usual keys. The hash table's size is a power of two, between 16 and 65 536.
- **Compression.** Only zlib (0x02) occurs in what has been read: all DBCs, textures and models, Azeroth's WDT and the WMO samples. No file uses PKWARE implode. `libs/mpq` rejects unknown methods with a clear error.
- **The base archives** have a `(listfile)` and an `(attributes)`. Both are encrypted with key adjustment (flags `0x00030200`).
- **A single archive** has three blocks:
  - the file itself, stored under its name without a path (`Azeroth.wdt`, not `World\Maps\Azeroth\Azeroth.wdt`)
  - an uncompressed block of 16 bytes, probably an MD5
  - `(attributes)`

  There is no listfile. The file's name therefore comes from the archive's name minus `.MPQ`.
- **Encryption.** An encrypted word is 4 bytes. If a sector is not evenly divisible by 4, its last 1-3 bytes are left unencrypted.

### DBC

- **Common format.** All 109 files are WDBC and all strings are UTF-8.
- **Field width.** Fields are 4 bytes, except in three tables with fields of 1 or 2 bytes:
  - `CharBaseInfo`: 3 fields in 6 bytes
  - `CharStartOutfit`: 41 fields in 152 bytes
  - `SpellVisual`: 21 fields in 69 bytes

  The reader therefore checks that every field fits in the record, instead of trusting `field_count * 4 == record_size`.
- **Verified layouts** in `libs/dbc/tables.py`:

| Table | Fields (index) |
| --- | --- |
| `Map` (13 fields, 52 bytes) | 0 id, 1 directory, 2 pvp, 3 is_in_map, 4 name (enUS), 5-11 other languages, 12 language mask |
| `CreatureModelData` (14 fields, 56 bytes) | 0 id, 1 flags, 2 model path (`Creature\Kobold\Kobold.mdx`), 3 size class, 4 scale (float), 5 blood id. Fields 6-13 are unchecked |
| `Emotes` (5 fields, 20 bytes) | 0 id, 1 EmoteAnims id, 2 flags (0x2: never played as an emote state), 3 and 4 spec proc (unused here) |
| `EmoteAnims` (3 fields, 12 bytes) | 0 id, 1 processed animation index (filled in by the client at load), 2 animation name |

### BLP2

All 29 598 textures start with `BLP2` and type 1. The combinations of encoding and alpha:

| Count | Encoding | Alpha bits | Alpha encoding | Example |
| --- | --- | --- | --- | --- |
| 8 054 | DXT | 0 | 0 (DXT1) | face textures |
| 4 887 | palette | 8 | 8 | hair |
| 4 709 | DXT | 1 | 0 (DXT1 with 1-bit alpha) | minimap tiles |
| 4 066 | palette | 0 | 8 | faces |
| 3 346 | DXT | 0 | 0, without mipmaps | minimap tiles |
| 2 256 | DXT | 8 | 1 (DXT3) | skin |
| 1 105 | DXT | 1 | 0 | creatures |
| 389 + 359 + 13 | DXT | 8 / 0 / 1 | 1 / 0 / 0 | mipmap flag 2 |
| 394 + 2 | palette | 1 | 8 | hair, detail textures |
| 8 + 8 + 1 | palette | 8 / 0 / 0 | 2 / 2 / 8 | particles |
| 1 | palette | 1 | 4 | `TaxiMap00.blp` |

The most common size is 256×256 (10 591 textures), then 128×64 and 128×32.

**Mip 0 is right in every file.** The size of mip 0 is exactly what the format requires in every file:

- palette: width×height indices plus width×height×alpha depth bits
- DXT: 8 or 16 bytes per 4×4 block

For palette images the alpha plane is therefore decided by the alpha depth alone. The alpha encoding (2, 4 or 8) is metadata without meaning. The palette is BGRA, but its fourth byte is not alpha. Every image's dimensions are evenly divisible by 4.

**One file is empty.** `textures\BakedNpcTextures\311d11f14f5c9fecc06482cee0226e24.blp` has a DXT1 header of 256×256 but no mip levels, so the decoder fails on it. The `BakedNpcTextures` directory thus already exists in 0.5.3, and the empty file is used by no NPC.

**Baked NPC textures.** `CreatureDisplayInfoExtra` (field 18, `BakeName`) points to a file in `textures\BakedNpcTextures\`:

- 2 181 of 2 182 rows have a name, and all those files exist. Several rows share a file: 2 152 different files are used, and 23 of the 2 175 in the directory are not.
- All are 256×256, decode, and hold the finished character texture with skin, face and clothes.

This means humanoid NPCs can get real textures without composing character textures: take the base model for race and sex and put the baked texture on it. **Decision:** that is how they are drawn in step 3.

The coverage for humanoid NPCs (`ExtendedDisplayInfoID` ≠ 0) is 100 %, counted against the real server on 2026-11-12 (`alpha_dbc` and `alpha_world`, checked that the file exists in the client):

- **Displays:** 2 153 of 2 157 humanoid displays have a baked texture. The 4 that lack one (1644, 1759, 1760 and 2962) point to a `CreatureDisplayInfoExtra` row that does not exist, and no template uses them. They are reported as warnings.
- **Templates:** all 2 415 `creature_template` rows that have a humanoid display in any of `display_id1`-`display_id4`.
- **Spawns:** all 6 283 humanoid spawns that are not ignored, of 38 542 (counted on `spawn_entry1`).

The earlier count against the temporary survey database gave 2 390 templates and 5 777 spawns, but counted only `display_id1`.

**Colour expansion.** The DXT colours are RGB565. `libs/blp` expands them by bit replication (31 → 255), as a GPU does. Pillow only shifts (31 → 248), so white becomes slightly grey. The tests compare against Pillow with `ColorExpansion.SHIFT`, which gives exactly the same pixels.

**Performance.** All 29 598 textures were run through in one go: 29 597 decoded and the empty one failed. Decoding took 26 s for 868 Mpixels, and 4 s went to reading and unpacking the MPQs. Encoding everything to PNG with Pillow was estimated at about 110 s and 0.9 GB.

**Cache format.** PNG, and since step 3.6 also KTX2 with the DXT blocks as they are (`gpu_textures`), loaded straight onto the GPU.

### WDT

- **Size.** `Azeroth.wdt` is 752 MB uncompressed (300 MB in the archive), with 685 tiles used of 64×64.
- **Top level of the file:** `MVER` (18), `MPHD`, `MAIN`, `MDNM` and `MONM`, and for maps with a global WMO then a `MODF`.
  - `MPHD` holds the count and offset of `MDNM` and `MONM`: (count, offset to the MDNM header, count, offset to the MONM header). The count is exactly twice the number of names in the list, in all 20 files (Azeroth: 3 090 and 1 545 doodad names).
  - `MAIN` has 4 096 entries of 16 bytes: the tile's offset in the file, size, flags (always 0) and padding. Entry `row * 64 + column`, where `row = int(32 - x / 533.33)` and `column = int(32 - y / 533.33)`.
  - `MDNM` and `MONM` are global lists of doodad and WMO names, NUL-terminated.
- **Maps with terrain:** 9 of 20, 1 872 tiles in all.

  | Map | Tiles |
  | --- | --- |
  | Kalimdor | 951 |
  | Azeroth | 685 |
  | PVPZone02 | 64 |
  | Kalidar | 56 |
  | DeadminesInstance | 36 |
  | Shadowfang, PVPZone01 | 25 each |
  | RazorfenDowns | 24 |
  | RazorfenKraulInstance | 6 |

  The other ten have only a global `MODF` (one WMO that is the whole map). RazorfenDowns has both tiles and a global WMO. UnderMine is entirely empty.
- **A tile** starts at the offset in `MAIN` with five chunks in a fixed order: `MHDR` (64 bytes), `MCIN`, `MTEX`, `MDDF` and `MODF`.
  - The size in `MAIN` ends exactly after `MODF` in all 1 872 tiles.
  - `MHDR` holds the offsets of the other four, counted from the start of MHDR's data (fields 0, 1, 3 and 5).
  - `MCIN`: 256 entries with absolute offset, size, flags and async id for each MCNK. The first MCNK lies directly after `MODF`.
  - `MTEX`: the tile's textures, NUL-terminated. At most 19 per tile, 4.6 on average; 47 tiles have more than 12.
  - `MDDF` (36 bytes per doodad) and `MODF` (64 bytes per WMO) are read in step 2.6. The Goldshire tile (row 49, column 31) has 1 252 doodads and 9 WMOs.
- **MCNK** has a header of 128 bytes and then its parts. The offsets in the header count from the end of the header. Only `MCLY` and `MCRF` have a tag.

  | Part | Offset | Contents |
  | --- | --- | --- |
  | Heights | 0 | 145 float32, absolute: first 9×9 outer, then 8×8 inner points |
  | Normals | 580 | 145 × 3 int8 and 13 bytes of padding. The order is (−y, z, −x) in world axes |
  | `MCLY` | in the header | 16 bytes per layer: texture (index into `MTEX`), flags (0x100 = has an alpha map), alpha offset, effect |
  | `MCRF` | in the header | doodad and WMO references |
  | Shadow | in the header | 64×64 bits, least significant bit first; size 0 when absent |
  | Alpha | in the header | 64×64 × 4 bits per layer after the first, low nibble first |
  | Liquid | in the header | `MCLQ` without a tag, 804 bytes per set flag 0x04 (river), 0x08 (ocean), 0x10 (magma) or 0x20 (slime), in that order. Points at the chunk's end otherwise |

  The header (128 bytes): flags, index_x, index_y, radius, layer count, doodad reference count, offsets to heights, normals, `MCLY`, `MCRF` and alpha, alpha size, offset to shadow, shadow size, area, WMO reference count, holes (u16), padding (u16), 16 bytes of low-resolution texture map, 8 bytes of doodad flags, offset and count of sound emitters, offset to liquid and 24 bytes of padding. There is no position field: the chunk's place follows from its tile and index.
- **Verified against the data** (the probes are not in the repository; the tests in `tests/libs/wdt/` cover the same):
  - Chunk k in `MCIN` has index_x = k % 16 and index_y = k // 16 in all 1 872 tiles.
  - The height at the Goldshire teleport (−9464.1, 72.72) is 56.46 in the tile, against the teleport's z of 56.47. This confirms the axes: index_y and point row i run south (−x), index_x and column j east (−y).
  - The normals match the slope computed from the heights (mse 0.0005) only after the reordering (−n2, −n0, n1).
  - The hole bits run `(i // 2) * 4 + j // 2`. Holes at a chunk's edge continue into the neighbouring chunk 13 of 24 times with that order, and 0 times with column order.
  - The rows of the shadow and alpha maps run along i (continuity across chunk edges). In the alpha maps the low nibble comes first: then the difference between pixels within and between bytes is the same.
  - 109 579 chunks have no layers (mostly ocean floor). 191 663 have ocean and 10 131 river. 718 have holes.
  - 10 textures that `MTEX` names do not exist in the client (for example `WinterspringSnowSolid.blp` in 44 tiles). The terrain step lists them as warnings.
- **Liquid (`MCLQ`, 804 bytes), verified in step 2.5b:**
  - min and max height (float32), 9×9 points of 8 bytes (4 bytes of depth and flow, then the height as float32), 8×8 cell bytes, a u32 flow count and two flow entries of 40 bytes.
  - Points without liquid have the height FLT_MAX. Cells with the low nibble 0x0F are not drawn, and a cell that is drawn never has a corner point at FLT_MAX. The low nibble is otherwise 1 in ocean and 4 (sometimes 0 or 8) in rivers; 0x40 and 0x80 are other flags.
  - Ocean lies at height 0 (min 0, max FLT_MIN). Rivers have real point heights.
  - Chunks with both river and ocean (39) have two blocks, the river first.
  - The 9×9 grid runs like the terrain's outer points: river heights agree along shared chunk edges in all 74 472 cases in Azeroth, against 93 % transposed. The surfaces also cover the lakes and rivers on the minimap.
  - **Magma and slime do not exist in 0.5.3 terrain.** Every chunk has river, ocean, both or no liquid.
  - 1 249 tiles in four maps have liquid: Azeroth 496, Kalimdor 705, DeadminesInstance 27 and Shadowfang 21.
- **Reading.** The parser never reads the whole file. It jumps through `MAIN` to a tile and reads only that tile's chunks. Opening `Azeroth.wdt` takes 13 ms and reading the Goldshire tile 16 ms. All 1 872 tiles are read in 22.6 s in one process.
- **Holes with nothing behind them** (the `issues` step, after 3.8d): 29 chunks (25 in Azeroth, 4 in Kalimdor) have hole blocks no placed WMO's box covers, among them the Blackrock Mountain doorway in tile 45_34: the entrance is cut for `Blackrock.wmo`, which no 0.5.3 map places.

### lights.lit

Verified in step 2.8, against the client's own code (`Common/LightsAndFog.cpp`, `Common/DayNight.cpp`).

- **Files:** 11 maps have `lights.lit` (Azeroth 56 lights, Kalimdor 85, test 19, the others 1-3). `UnderMine` has version 0x80000003, which the client rejects; no light is used there. `Azeroth/areatest.lit` (version 2) is not read by the client.
- **Layout:** version (0x80000004) and light count. Then 64 bytes per light: chunk (2 int), chunk radius, position (3 floats), radius, falloff distance and name (32 bytes). Then four blocks of 5 456 bytes per light: normal, storm, under water and storm under water. Each block has 18 colour tracks with up to 32 key points (time, BGRA), 32 fog ends, 32 fog start factors, `highlightSky`, 4 × 32 sky values and a cloud mask. Every file's size matches exactly.
- **Tracks:** 0 direct light, 1 ambient light, 2-7 sky (six colours, from zenith to horizon), 8 shadow opacity, 9-13 clouds (9 is the sun's and moon's colour), 14-17 water. The fog's times follow track 7, the sky values' track 9. A day is 2 880 units (half minutes), and the tracks wrap at midnight with integer interpolation.
- **Unit:** position, radius, falloff distance and fog end are stored in 1/36 yard. World position: x = offset − z/36, y = offset − x/36, z = y/36, with the same offset as WMO placements (17 066.67, or 0 on dungeon maps). Light 0 is the global light (chunk −1, −1).
- **Effect:** an area light applies fully within its radius and fades out linearly to its falloff distance. Several lights are applied in order of distance on top of the global one.
- **Check:** Azeroth's area lights lie over their areas (for example Duskwood, Westfall, the Blasted Lands and Dun Morogh, drawn over the minimap). The sky is blue at noon, which confirms the colour order BGRA.
- **The instances' files are template copies:** Monastery and StormwindPrison contain "WestFall" and "WestFallDeadmines". With the dungeon offset 0 they land far from the instance, so only the global light applies there, exactly as in the client. On DeadminesInstance, which has terrain, "WestFallDeadmines" lies exactly over the instance's spawns.

### WDL

Verified in step 2.7.

- **Layout:** `MVER` (18), `MAOF` with 64 × 64 absolute offsets (0 = no tile) and one `MARE` of 1 090 bytes per tile. It holds 545 int16: first 17 × 17 outer points, then 16 × 16 inner. No `MAHO`. Azeroth has 685 tiles, as many as the WDT.
- **Outer point (i, j)** is the corner of terrain chunk (i, j), with i south and j east as in the WDT. Against the terrain's height at the same point they differ by 0.50 yards in the median and at most 1.1 yards, that is integer rounding only, at all 541 008 points in all maps. Transposed the difference is 8.8 yards.
- **Inner point (i, j)** lies near the chunk's mean height (difference 0.57 yards in the median, 4.1 at the 95th percentile), not its centre height (0.76 and 9.4).
- **The whole WDL surface against the fine terrain**, measured at all outer and inner points: 0.58 yards in the median, 5.5 at the 95th percentile and 290 at most (at cliffs). For the Elwynn area evaluated on the fine terrain's grid: 0.85 in the median, 10.7 at the 95th percentile and 147 at most.
- **Cracks:** along tile edges the WDL interpolates every 33rd yard and the fine terrain every 4th. The coarse edge lies above the fine one by 0.16 yards in the median, 16 at the 99th percentile and up to 496 at cliffs. That is why the skirts' depth is chosen per tile.

### WMO v14

The file holds `MVER` (14) and `MOMO`, a container with the root data: `MOHD`, `MOTX`, `MOMT`, `MOGN`, `MOGI`, `MOPV`, `MOPT`, `MOPR`, `MOLT`, `MODS`, `MODN`, `MODD` and `MFOG` (and in one file `MCVP`). After it come all the `MOGP` groups in the same file; the Goldshire inn has 12 groups and is 1.6 MB. 491 WMOs lie under `World/wmo/`, and one (`TheramoreDocks`) under `World/Kalimdor/`.

Verified in step 2.6b on all 492 files (491 read, in 5 s):

- **The root's records:** `MOHD` 64 bytes (seven counts, ambient colour, WMO id). `MOMT` 44 bytes per material: version (always 5), flags, blend mode, offset of texture 1 in `MOTX`, colour, frame colour, offset of texture 2, diffuse colour, ground type and 8 bytes of padding. `MOGI` 40 bytes: offset and size of the group's `MOGP` in the file (right in every file), flags, bounding box and name offset. `MODS` 32 bytes. `MODD` 40 bytes: name offset (24 bits) and flags (8 bits), position, quaternion (x, y, z, w), scale and colour (BGRA).
- **MOHD's doodad count** does not match `MODD` in 84 files. The size of `MODD` decides.
- **Doodad names** in `MODN` often end in `.MDL` (16 877 of 59 468), but the files in the client are named `.mdx`. Two `.MDL` names and one `.MDX` name are missing from the client entirely.
- **The group header** is 128 bytes: name and description offsets, flags, bounding box, **an unused u32, then portal start and portal count (u16 each)** (`SMOGroup` in the client; read until models v10 as two u32, which gave nonsense ranges), four fog ids, liquid type, two tables of four batch ranges, group id and 8 bytes of padding.
- **The geometry has no shared points:** `MOVT` has exactly three points per `MOPY` triangle in all 3 852 groups. `MONR`, `MOTV`, `MOCV` and `MOLV` have one entry per point.
- **`MOPY`** is 4 bytes per triangle: flags, padding, material and padding. 103 004 triangles have material 0xFF and the flag 0x08. They exist only for collision and are not in `MOIN`.
- **`MOIN`** is u16 indices to the triangles that are drawn. **`MOBA`** is 24 bytes per batch: light map, material, bounding box (6 × int16), first index, index count, lowest and highest point, flags and padding. The batch's material differs from `MOPY`'s in 3 964 batches; the client draws with the batch's.
- **`MOCV`** (BGRA per point) is all zero, alpha too, in exterior groups, and around 55/255 in the others (baked light).
- **Materials:** blend mode 0 (opaque) 5 899, 1 (alpha test) 269, 2 (alpha blend) 4. **No additive materials.** Flags: 0x04 (double-sided) 178, 0x01 (unshaded) 73, 0x40/0x80 (clamped texture) 200, 0x10 (night glow) 105, 0x20 (window) 51.
- **`OilPlatform.wmo` is broken:** after `MOMO` (10 572 bytes) comes garbage instead of `MOGP`.
- One texture that `MOMT` names is missing: `DUNGEONS\TEXTURES\LAVA\BURNINGSTEPPSLAVA02.BLP`.
- The light maps (`MOLV`, `MOLM`, `MOLD`) are read by `libs/wmo/lightmaps.py`; the BSP (`MOBN`, `MOBR`) is kept undecoded in `libs/wmo`.
- **Portals** (decoded from models v10, `libs/wmo/portals.py`): `MOPV` 3 floats per portal vertex; `MOPT` 20 bytes per portal: first vertex (u16), vertex count (u16), plane (normal, d); `MOPR` 8 bytes per reference: portal (u16), group on the other side (u16), side (i16), filler. A group's references are `MOPR[portal start : start + count]`; read that way they tile `MOPR` exactly (Goldshire inn: 10 portals, its only way outside is portal 0 from group 0 into group 11; Orgrimmar: 209 portals, 418 references). Outdoor groups: 0.5.3 marks most outdoor city parts with 0x40 only (Stormwind: 4 groups with 0x08, 93 with only 0x40; Orgrimmar's canyon 0x845).
- **Interior and exterior:** 0.5.3 does not use the interior flag 0x2000; a group is exterior with the flag 0x08 (791 groups) and otherwise interior (3 061). The interiors' `MOCV` is real baked light: 2 575 groups have varying light (standard deviation over 8) and 1 699 bright patches around light sources; 204 are all zero. Alpha is 234 on average.
- **WMO liquid (`MLIQ`), verified in step 2.6e:** 135 groups in 27 WMOs have the flag 0x1000 and an `MLIQ`, always one liquid surface per group.
  - **Layout:** a 30-byte header (point counts x, y; cell counts x, y; corner, 3 floats; material, u16), then (cells x + 1) · (cells y + 1) points of 8 bytes (4 bytes of flow, then the height as a float) and one byte per cell (low nibble 15 = no liquid, otherwise the kind). Unused points have the height 0.
  - **The grid is turned against the WMO's axes:** cell (row r, column q) starts at x = corner x − r · 4.1667 and y = corner y + q · 4.1667. With that layout 63 % of the liquid cells have a floor of their group below them, against 4 % if x runs upwards. Stormwind's canals fill exactly the canals between the walkways.
  - **Kind:** the client's rule (`CMapObj::RenderLiquid`, reversed in alpha-core's extractor) reads the first cell with liquid in the first row. Nibbles 0, 4 and 8 are water (interior without the group flags 0x08 and 0x40), 3 slime and 2, 6 and 7 magma. Distribution: exterior water 32, interior water 48, slime 34 (Undercity) and magma 21. The most common are Undercity (34 groups), Stormwind (23), Blackfathom (17) and Ironforge (17).
- **Never placed** (the `issues` step, after 3.8d): 78 of the 492 WMOs are placed by no map (no tile's `MODF`, no WDT's global `MODF`), among them `Blackrock.wmo` (76 groups, the inside of Blackrock Mountain with the Molten Span) and `OilPlatform.wmo` (unreadable).

### Placements (MDDF and MODF)

- `MDDF` is 36 bytes: index into `MDNM`, unique id, position (X, Y, Z), rotation in degrees (a, b, c), scale (u16, 1024 = 1) and flags. `MODF` is 64 bytes: index into `MONM`, unique id, position, rotation, world box (min and max X, Y, Z), flags, doodad set, name set and padding.
- **World position:** x = offset − Z, y = offset − X, z = Y. For placements in a tile the offset is 17 066.67 (the map's centre). For a WMO map's global `MODF` the offset is **0**, by the client's own code (`CMap::CreateMapObjDef` adds the caller's position: `CMapChunk` passes (17 066.666, 17 066.666, 0), the global MODF (0, 0, 0)). With offset 0 every creature spawn in Blackfathom, Wailing Caverns and Uldaman lies inside its instance WMO; with 17 066 none does. Corrected in step 2.8 (placements v2). **Rotation:** the model is turned c degrees about x, then a about y, then b + 180 about z. The same convention as alpha-core's map extractor.
- **Verified against the world box stored in `MODF`:** the groups' boxes, rotated and moved, give the same box to 0.001 yards in the median. 814 of 817 placements checked agree within 0.1 yards. The three that differ have rotations over 360° or seem to have a stale box.
- **Against the terrain in Goldshire:** doodads stand on the ground (height difference 0.00 in the median, 90 % within ±0.5 yards). The smithy's and the inn's origins lie exactly on the terrain. No building floats; their lowest parts lie 1-7 yards below ground (foundations, the inn's cellar). The buildings' footprints land where the minimap shows them.
- **A placement near a tile edge is in several tiles** with the same unique id: in Azeroth 1 902 WMO references are 1 584 placements and 155 913 doodad references 148 824 placements. The client must drop duplicates by the unique id.

### MDX

All 5 545 files are `MDLX` with `VERS` 1300. Chunks with the number of files:

| Chunk | Files |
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

Unlike WDT and WMO, the tags are stored in reading order, not reversed.

Verified in step 2.6c. All 5 545 files are read in 3.2 s.

**196 files have no geometry.** They are effects and helper models made only of other chunks: particle emitters (`PRE2`, 137 files, often with helper bones `HELP`), ribbons (`RIBB`, 29), two cameras (`CAMS`), two helmets with only an attachment point (`ATCH`) and 19 entirely empty files (among them the gnomes' circlets, `Helm_Circlet_*_GnM`). The most common directories are `Item\ObjectComponents` (20), `World\Generic` (11), `Particles` and `Spells`. They get a GLB with an empty root node, so placements that point to them find a file.

- **`TEXS`:** 268 bytes per texture: replaceable id (u32), path (260 bytes) and flags (1 = repeat in u, 2 = repeat in v, otherwise clamped). The flags are 0 (6 290), 3 (3 932), 1 (158) and 2 (11). 1 103 textures are replaceable and chosen per display: 11, 12 and 13 are creature skins (171, 40 and 2), 2 hair (823), 1 character skin (37), and 3, 6, 8, 9, 10 and 14 are rare. No texture file is missing.
- **`MTLS`:** count, an unknown u32 (0 in 5 215 of 5 378 files), then the materials: size, priority plane and layer count. No flags field per material, unlike Warcraft 3. A layer is 28 bytes: size, filter mode, shading flags, texture, texture animation, coordinate set and alpha. 453 layers also have animated alpha (`KMTA`). 8 897 materials have one layer, 388 two and 8 three.
- **Filter modes:** 0 opaque 5 317, 1 transparent (alpha test) 2 823, 2 blend 372, **3 additive 954, 4 additive with alpha 204**, 5 modulate 18, 6 modulate ×2 9. The additive layers are in 661 models, mainly spells (237), items (235) and world objects (140).
- **Shading flags:** 0x01 unshaded, 0x02 spherical environment map, 0x10 double-sided, 0x20 no fog, 0x40 no depth test, 0x80 no depth write.
- **`GEOS`:** count, then geosets with a size and tagged arrays, each with a count: `VRTX` (3 floats), `NRMS` (3 floats), `UVAS` (the number of coordinate sets; the UV values follow directly, one per point and set, without `UVBS`), `PTYP` (**1 byte**; always 4 = triangles), `PCNT` (u32), `PVTX` (u16), `GNDX` (u8), `MTGC` (u32), `MATS` (u32), `BIDX` (u32) and `BWGT` (u32). Last come the material's id, selection group, flags, radius, min and max corners, the number of extents and 28 bytes per extent. All of this holds for all 10 530 geosets. 8 geosets have more than one UV set and one (in `SeaGiant`) has none.
- **`GEOA`:** 28 bytes plus tracks (`KGAO` alpha, 1 float; `KGAC` colour, 3 floats; `libs/mdx/geoset_tracks.py`): size, **the geoset's id**, static alpha, colour (3 floats) and flags. The order differs from Warcraft 3, where the id comes last. Read that way all 981 entries in 340 files point to an existing and unique geoset. **No geoset is statically hidden:** 616 entries have animated visibility (`KGAO`/`KGAC`), and the other 365 a static alpha that is not zero. In 2.6c I read the fields in Warcraft 3 order and wrongly reported 107 hidden geosets.
- **Bones and animations** (`SEQS` and the other chunks) are kept raw in `MdxModel.chunks` and decoded by their own modules:
  - `BONE`: count (u32), then per bone a node (its own size first: name[80], object id, parent id, flags, tracks up to the node's size), geoset id (i32) and geoset animation id (u32). `libs/mdx/bones.py`.
  - `ATCH`: count (u32), an unknown u32, then per attachment: record size (u32), a node like the bones', the attachment id (u32), then tracks (`KATV`). An attachment's bind-pose position is its node's pivot. `libs/mdx/attachments.py`.
  - `PIVT`: 3 floats per object id.
  - Billboards: a bone with flag 0x08 turns to face the camera. A vertex hangs on its matrix group's bones (`GNDX` → `MTGC` → `MATS`), so one geoset can hold several billboards around different pivots (the three flames of `GeneralCandelabra01`); the pivot is per vertex.
  - `PRE2` (particle emitters, step 3.7): count (u32), then per emitter: record size (u32), a node like the bones' (its flags are the emitter's options), an unknown u32, the emitter type (1 plane 1 731, 2 sphere 785, 3 spline 30), ten floats (speed, variation, latitude, longitude, gravity, z source, life span, emission rate, length, width), rows, columns and style (u32: head, tail or both), tail length and middle time, three colours (3 floats each), three alphas (1 byte each), three scales, twelve u32 texture cells (start, end, repeat per key, head then tail), blend mode (0 alpha, 1 add, 2 modulate, 3 modulate 2x, 4 alpha key), texture, priority plane, replaceable id, two paths of 260 bytes (a model as particle, an emitter model as child), twinkle (fps, on/off, scale min, max), instant velocity scale, tumble (6 floats), drag, spin, wind (x, y, z, time), follow (4 floats), the spline's point count and 3 floats per point, squirts (u32), and then tracks to the record's end (`KP2E` emission rate 683, `KVIS` visibility 928, `KP2S` speed 129 and others; count, interpolation, global sequence, keys of time and value, tangents from hermite on). It is the client's `MdxReadEmitters2`, not Warcraft 3's layout (which has no unknown u32 and no count first). Read to their exact size for all 2 546 emitters in 713 files. `libs/mdx/particles.py`.
  - `SEQS`: count (u32), 140 bytes per sequence: name[80], start, end (i32), move speed (float), flags (u32; 1 = non-looping), bounds radius, min and max (7 floats), frequency (float), replay low and high (u32), blend time (u32). Frequency and replay are the client's Stand variations (models v18; 177 of 210 creature models have them).
  - Tracks (`libs/mdx/tracks.py`): key count (u32), interpolation (u32: 0 none, 1 linear, 2 hermite, 3 bezier), global sequence (i32, -1 none), then per key the time (i32), the value and, from hermite on, an in and an out tangent. Rotations are packed quaternions of 8 bytes (`C4QuaternionCompressed`): x is the top 22 bits signed × 2^-21, y and z the next two 21-bit fields signed × 2^-20, w = √(1 − x² − y² − z²), never negative. All 23 712 tracks in 0.5.3 have their keys in time order; the largest time is 592 000 ms. `GLBS`: one u32 length per global sequence; a length of 0 keeps that clock at 0.
  - Nodes (`libs/mdx/nodes.py`): every node is the client's generic object (`ReadBinGenObject`): its size, name[80], object id, parent id (-1 none), flags, then `KGTR` translation, `KGRT` rotation (packed quaternions), `KGSC` scale tracks. `BONE`: count, per bone the node plus geoset id and geoset animation id; `HELP`: count, nodes; `ATCH` and `PRE2` hold a node after each record's size. 18 515 bones, 3 413 helpers, 3 203 attachments and 2 546 emitters in the client; bones hang under bones (9 547) or helpers (2 248) or nothing (6 669); 51 bones in gnome helmets name a parent of another kind. A vertex's matrix group (GNDX into MTGC/MATS) has 1-7 bones, averaged by the client.
  - `TXAN` (texture animations): count (u32), then per animation its size (u32, the whole record) and tracks to its end: `KTAT` translation (3 floats), `KTAR` rotation (packed quaternions), `KTAS` scale (3 floats). A material layer names one by its texture animation id. In 57 files, 160 layers: translations mostly bezier on global sequences (88) or per sequence (49 bezier, 18 linear), 6 rotations, 2 scales. `libs/mdx/texture_animations.py`.
  - **Not handled yet:** lock-axis billboards (flags 0x10, 0x20 and 0x40: turned around one axis only; `Box67` in Elwynn's `LampPost` has 0x40) and billboards under billboarded parents (a vertex is turned only when its own bones carry 0x08). Such vertices are drawn as they lie in the bind pose.
- **Placement:** the same transform as for WMOs (see Placements). In Goldshire the trees' lowest points lie 1.3 yards below the ground in the median (roots), bushes 0.4 and fences 0.6; no doodad floats. The fences drawn over the minimap follow roadsides and fields, so the rotation is right.

### Display lookups

- **`CreatureDisplayInfo`** (3 620 rows, 10 fields): id, model (`CreatureModelData`), sound, extra id, scale, alpha, three texture variations and blood id. A texture variation is a file name in the model's directory. 1 791 variations are named; 91 are missing, of which 86 belong to displays whose model exists.
- **Humanoid displays** (2 153) use the base model for race and sex (17 models, for example `HumanMale.mdx`) with the baked texture. A single one uses a finished creature model, `HumanMaleWarriorHeavy`.
- **Humanoid base models hold every variant** as geosets of their own, with the selection group as geoset id. HumanMale has 46 geosets: 0 the body, 1-13 hairstyles (1 is the bald scalp), and then 100 per section: 1xx beard, 2xx sideburns, 3xx moustache, 4xx gloves, 5xx boots, 7xx ears, 8xx sleeves, 9xx trousers, 10xx doublet, 11xx trouser doublet, 12xx tabard, 13xx robe (or legs) and 14xx loincloth. Section s with value n shows geoset 100 · s + n. Hair and the dwarves' beards use the hair texture (replaceable id 6), the rest the skin (id 1).
- **The selection** follows the client's own code, in `Alpha/WoW` (`CharacterCustomizationCore.cpp`, `Unit_C.cpp`, `ComponentCore.cpp`), ported to `extractor/humanoid.py` with the client's tables:
  - **Hairstyle:** `CharHairGeosets` (race, sex, hairstyle → geoset; if the scalp flag is set geoset 1 is shown too).
  - **Facial hair:** `CharacterFacialHairStyles` (race, sex, variation → beard, moustache, sideburns; geosets 100 + beard + 1, 200 + sideburns + 1, 300 + moustache + 1).
  - **Defaults:** ears 2, gloves and boots 1, the rest 1 or hidden.
  - **Equipment:** the ten `NPCItemDisplay` slots (head, shoulders, shirt, chest, waist, legs, feet, wrists, hands, tabard) are read as `ItemDisplayInfo`. Their four geoset groups change the clothing sections by the client's priorities, and some garments hide others (a robe hides trousers and boots).
  - **Helmet:** a helmet can hide hair, facial hair and ears by `HelmetGeosetVisData` per race.
- **The hair texture** comes from `CharTextureVariationsV2` (section 6, hairstyle, hair colour). 1 845 of 2 153 humanoids have one. The others are tauren (147, without hair textures), bald (130, hairstyle 0) and 31 with a hair colour missing from the table; the client does not swap the texture for them either.
- **Checked visually** on four NPCs at the Goldshire inn: Innkeeper Farley, Smith Argus, Priestess Josetta and a Stormwind Guard. With the selection the hairstyle, beard, robe and tabard show, and the guard's helmet hides the hair. Without it robe, sleeves and gloves show on top of each other.
- **Not geosets:** helmets, shoulder pads and weapons are item models of their own (`ItemDisplayInfo.models`) attached at the model's attachment points (step 3.5).
- **`GameObjectDisplayInfo`** (477 rows, 12 fields): id, model path and ten sounds. 28 paths say `.mdl` and 7 are WMOs. Three "paths" are garbage, among them an SQL fragment.
- **Missing from the client:** 7 creature models (displays 4, 46, 64, 151, 1062, 1063 and 1064) and 12 GO models. No spawn that is not ignored uses any of them (checked against the real database).
- **Emotes** (lookups v5, after 3.8d): an NPC's emote state is an `Emotes` id; its `EmoteAnims` row names the animation (a model sequence's first word). alpha-core's most common emote states (233, 173, 234, 193; 433 spawns) are not in 0.5.3's Emotes.dbc, and the client ignores them.

## Minimap

Minimap tiles have no readable path in the archives. The translation is in the loose file `textures/Minimap/md5translate.txt`, grouped by directory:

```text
dir: Azeroth
Azeroth\map00_00.blp	c21521f5111a9b4446b52deb1fa9fe9d.blp
```

- `mapXX_YY` is the tile's coordinates. The target is `textures\Minimap\<md5>.blp` in `texture.MPQ`.
- All 4 394 entries exist in the archive:
  - 701 for Azeroth (the WDT has 685 tiles)
  - 955 for Kalimdor
  - 2 404 for WMO minimaps (`dir: wmo\...`)
  - the rest for instances
- The tiles are 256×256 and DXT-encoded, without alpha.
- **Verified in step 2.5:**
  - `mapCC_RR`: the first number is the column, the second the row. All 951 Kalimdor names match the WDT's tiles that way, against 408 the other way round.
  - The image's x runs east and y south (north up). The edge against the neighbour in the next column differs by 14 per channel on average, 85 transposed.
  - The directory names do not always match the map's: `RazorfenDownsInstance` is the map RazorfenDowns and `RazorfenKraul` is RazorfenKraulInstance. Both have exactly the WDT's tiles.
  - `WailingCavernsInstance` has a single tile (0, 0) but the map has no terrain; it is not used. Four `Kalimdor\Tanaris\PassiveDoodads\Ruins\...` tiles are doodad minimaps.
  - Azeroth has 701 minimap tiles against 685 in the WDT: 678 in common, 23 without terrain (single test tiles and corners) and 7 terrain tiles without a minimap. Kalidar has a minimap for 16 of 56 tiles, PVPZone01 none at all.
- There is also `World\Minimaps\wmo\...` with readable names for some WMO minimaps.

### WMO minimaps

Verified in step 2.6d.

- **Names:** `<directory>\\<wmo>_<group>_<x>_<y>.blp` in `md5translate.txt`; the same images exist with readable names under `World\\Minimaps\\wmo\\`. 2 404 tiles belong to **181 WMOs**; four tiles belong to `TanarisRuins03`, which is not a WMO.
- **Instances:** only one of eleven instance WMOs, `RazorfenDowns_instance`, has minimap tiles (24, in 11 of its groups). The other 180 are buildings in the world (chapels, castles, smithies, inns, barns ...). Wailing Caverns and Orgrimmar have tiles for groups the WMO does not have (16, 17 and 196, 197).
- **Scale:** 2 px per yard; a whole tile is 256 px for 128 × 128 yards. The number of tiles per group is ⌈bounding box / 128⌉ in 99 % of the groups. Edge tiles are cropped to the nearest power of two (32, 64, 128 px).
- **Orientation:** tile (x, y) covers the group's bounding box from (min x + 128x, min y + 128y). The image has x to the right and **y up**, and is anchored at the cell's lower left corner. Put together, the mapping is x = min x + column/2, y = min y + (image height − row)/2, in WMO-local game axes. Checked against the groups' floor triangles:
  - cross-correlation over 614 groups and eight orientations
  - the floor lies 99-100 % inside the image in every RazorfenDowns group
  - the WMO walls laid over the assembled images follow the images' walls, for RazorfenDowns, the Goldshire inn and Duskwood Chapel
- **Alpha:** the tiles have 1-bit alpha; outside the floors they are transparent.

## alpha_dbc

62 of the client's 109 DBC files exist as tables, and the row count matches exactly for all 62. Besides them there are alpha-core's own `applied_updates` and `mdx_models_data`. The latter has 213 rows with a short model name, scale, radius and height, but no path.

**Present, and used by the editor:**

| Table | Used for |
| --- | --- |
| `CreatureDisplayInfo` | ModelID and texture variations 1-3 |
| `CreatureDisplayInfoExtra` | Humanoid NPCs |
| `GameObjectDisplayInfo` | The full path to the `.mdx` |
| `Map`, `AreaTable`, `WMOAreaTable`, `WorldMapArea`, `WorldMapContinent` | Maps and areas |
| `TerrainType` | Terrain types |

**Missing, and needed:**

| Table | Why |
| --- | --- |
| `CreatureModelData` | ModelID → `.mdx`. Without it NPC models cannot be drawn |
| `GroundEffectTexture`, `GroundEffectDoodad` | Ground vegetation |
| `AreaPOI` | Map icons |
| `CharTextureVariationsV2`, `CharHairGeosets`, `CharHairTextures`, `CharVariations`, `HelmetGeosetVisData` | Humanoid NPCs |

**Missing, and not needed:** sound, UI, animation lookups, name filters and hardware tables. That covers the other 34 of the 47.

There is no `Light.dbc` in 0.5.3. Light and fog are in `World\Maps\<map>\lights.lit` in `misc.MPQ`.

The extractor bakes the tables that are missing into JSON. A single owner in the app answers the lookups, and the rest of the code does not know whether the answer came from `alpha_dbc` or from JSON.

## Maps

There are 22 maps in `Map`. All but `ScottTest` (25) have both a WDT and a WDL. `Test` (29) and `test` (13) point to the same `World/Maps/test/test.wdt`.

| id | Directory | Creatures | GOs |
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

The counts are of spawns that are not ignored. Maps 2, 13, 17, 30, 35, 37, 42 and 90 have no spawns, or only a few.

## Spawn tables in alpha_world

| Table | Rows | `ignored = 1` | Columns the editor uses |
| --- | --- | --- | --- |
| `spawns_creatures` | 57 077 | 18 534 | `spawn_id`, `spawn_entry1..4`, `map`, `position_x/y/z`, `orientation`, `wander_distance`, `movement_type`, `ignored` |
| `spawns_gameobjects` | 35 182 | 14 653 | `spawn_id`, `spawn_entry`, `spawn_map`, `spawn_positionX/Y/Z`, `spawn_orientation`, `spawn_rotation0..3`, `ignored` |

- **Indexes.** `spawns_creatures` has an index only on `map`. `spawns_gameobjects` has indexes on `spawn_map` and `spawn_entry`. On the continents MariaDB still chooses a full table scan, since a continent is about 40 % of the rows. A tile query (both tables, with a join on the template) takes 13-16 ms, and a whole continent 90-110 ms. No change is needed, by the decision in ARKITEKTUR.md.
- **Templates.** `creature_template` has 8 592 rows; its `display_id1..4` point to `CreatureDisplayInfo.ID`. `gameobject_template` has 8 093 rows; its `displayId` points to `GameObjectDisplayInfo.ID`.
- **Ignored spawns** are content that does not exist in 0.5.3. They are hidden by default. A live setting shows them, drawn dimmed.
- **Missing maps.** 2 GO spawns lie on map 289, which does not exist in 0.5.3. They are logged and skipped.
- **Stand and emote states** (3.8d) exist only per spawn, in `creature_addon` (`stand_state`, `emote_state`); no template field holds them. Non-ignored spawns: stand state 0 ×2 745, 1 (sitting) ×22, 3 (sleeping) ×100, 7 (dead) ×10, 8 (kneeling) ×44; 465 emote states, 433 of them not in 0.5.3's Emotes.dbc.

**Tables that point to a spawn** must be handled by the spawn owners before a spawn is removed or gets a new id:

| Table | Column | Rows | Points to |
| --- | --- | --- | --- |
| `creature_addon` | `guid` | 6 444 | `spawns_creatures.spawn_id` |
| `creature_movement` | `id` | 68 296 | `spawns_creatures.spawn_id` (waypoints) |
| `creature_groups` | `leader_guid`, `member_guid` | 5 674 | `spawns_creatures.spawn_id` |
| `npc_gossip` | `npc_guid` | 1 567 | `spawns_creatures.spawn_id` (CASCADE in alpha-core's model) |
| `pool_creature` | `guid` | 95 | `spawns_creatures.spawn_id` |
| `pool_gameobject` | `guid` | 22 676 | `spawns_gameobjects.spawn_id` |

`creature_movement_template` points to `creature_template.entry`, not to a spawn. `creature_movement_special.id` has no description in alpha-core's model. That is checked when the spawn owners are built.
