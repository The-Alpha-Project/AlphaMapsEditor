# AlphaMapsEdit – Architecture

Nov 12, 2026 · @Magnus Pettersson

## Purpose and scope

AlphaMapsEdit is a web-based editor for NPCs (creatures) and game objects (GOs) in the world database of the emulator alpha-core, which runs World of Warcraft 0.5.3. The editor reads alpha-core's databases and the client's own data files, and writes changes back through a single owner per table.

Two views with different roles:

- **Minimap (2D):** mainly for orientation: where am I, where is something, jump there.
- **3D world:** mainly for editing: place, move and review spawns in their surroundings.

At this stage there is no interface beyond drawing the world. The 3D view fills the page, with a small minimap in the upper right that switches to full screen with M; the editing tools are decided once the interface is in place. The editor's focus is placing NPCs and game objects, their paths, their animations and states, and linking quests to NPCs and game objects (decided 2026-11-15); doodads, map files and model viewing are left to another tool. The architecture is kept free of UI assumptions: the minimap and the 3D view build on the same data and the same coordinate system, so they can be combined in any way later.

## Guidelines

> "The simplest solution always wins, but it always has to be as complex as the task demands. No more, no less."

1. **Quick to work in.** Start-up may be slow; the work may not. Everything expensive is done in advance by the extractor; Flask handles only what changes.
2. **Clarity before compactness.** Rather more lines that can be read than a clever one-liner. The code must be changeable in a month, by someone else.
3. **Top-down.** Every entry point reads from the top down: `main()` → `bootstrap()` → `register_routes()`. No hidden registration.
4. **One way in.** Every table or resource has exactly one owner class. Other parts that want to spawn or change something go through the owner, never straight to the database.
5. **DRY through shared libraries.** Format reading (MPQ, DBC, BLP, WDT, WMO, MDX) exists once, in `libs/`, and is used by both the extractor and the app.
6. **No design patterns by habit.** A pattern is used only as a deliberate, documented choice.

### NASA's 10 rules as guidelines

| Rule (adapted) | How it is applied |
| --- | --- |
| Simple control flow | No recursion, no hidden jumps, early `return` on errors |
| Bounded loops | Every loop has a known upper bound, especially in file and binary parsing |
| Short functions | About 60 lines at most as a guide, one task per function |
| Assertions | Check inputs and format assumptions (magic bytes, sizes) |
| Smallest scope | Variables are declared where they are used, no global state beyond configuration |
| Check return values | No silent `except`; errors are logged or raised with context |
| No metaprogramming | No metaclasses, no dynamic imports, no magic decorators of our own |
| Warnings as errors | The linter and type checker run in the Makefile and must be clean |

The rule against dynamic memory allocation does not apply in Python and is left out.

### Code conventions

- Every `.py` file starts with:

```python
#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
```

- Type hints everywhere, `dataclass` for data that moves between layers.
- A file has one responsibility; its name says what it owns.
- Every top-level directory has a short `README.md`: what lives there and what does not.

## Technology choices

### Supported browsers

Chromium (157 tested) and Firefox-based browsers (Waterfox 6.6.6, on Firefox 140, tested), on Linux with an AMD RX 580 (Mesa). Every visual check and `bench.sh` run is done in both, headless on the same GPU (`shoot.py` drives Chromium over DevTools, `shoot_fx.py` Waterfox over WebDriver BiDi), and both are reported. Requirements: WebGL 2, module workers, `OffscreenCanvas` with a 2D context in workers. GPU time needs `EXT_disjoint_timer_query_webgl2`, which Firefox does not expose; the stats box then says so.

**Image decoding in the workers.** Colour textures (model and terrain textures, minimaps) are decoded with `createImageBitmap` (default alpha handling), and every mip level is drawn from the one before into an `OffscreenCanvas` and read back with `getImageData`, which gives straight (not premultiplied) RGBA in every browser. The earlier path, resizing with `createImageBitmap(bitmap, {premultiplyAlpha: 'none', resizeWidth, ...})`, lost the alpha in Firefox's module worker: the Duskwood spider web (82 % of its texels fully transparent) came back with no transparent texel and drew as a solid sheet, and the lantern glows as rectangles. Terrain alpha and shadow maps are data, not colour, and keep `premultiplyAlpha: 'none'`.

**Failed loads** are recorded with the file (`web/streaming/load_failures.js`): the stats box lists the latest three and the console all. The first one found this way: GLBs of models without geometry have no BIN chunk, which the worker refused (FreeStandingTorch02); they now load as empty models.

| Area | Choice | Reason |
| --- | --- | --- |
| Language | Python 3.15 | Stable since 9 Oct 2026; a faster JIT and `lazy` imports for a shorter start-up |
| Web server (API) | Flask + gunicorn | Only small JSON answers for spawns and settings |
| Static files | nginx | Serves the pre-extracted data pre-compressed, with long cache headers |
| Database | MariaDB, external server | alpha-core's databases + the editor's own settings database |
| Database access | Hand-written, parameterised SQL through our own `database/` module with a pool | No ORM: we do not own alpha-core's schema, the SQL is visible in the owner class, no hidden lazy loading |
| DB driver | PyMySQL | Pure Python, works on 3.15 as is. MariaDB Connector/Python existed only as 2.0.0rc2 when step 1 was built |
| App server | gunicorn, 1 worker with `gthread` and 32 threads | One process, so the SSE hub and the status monitor are shared by every request; threads are enough for small JSON answers and long-lived SSE streams |
| 3D rendering | three.js (WebGL2) | Frustum culling, `InstancedMesh`, LOD, raycasting and a glTF loader ready-made |
| Minimap | Leaflet with `CRS.Simple` | Ready-made tile display with zoom levels |
| Live updates | Server-Sent Events | Simple push from Flask when settings change |
| Environment | Docker + docker compose, Makefile | The same set-up as `pandaria_548_docker` |
| nginx image | Built on `alpine` with the package `nginx-mod-http-brotli` | The official nginx image lacks the brotli module, and `brotli_static` is needed for the pre-compressed files |
| Source in the containers | Mounted read-only (`app/`, `libs/`, `sql/`, `web/`), not copied in | The image holds only dependencies; a code change needs `make restart`, not `make build` |
| Tools container | The `extractor` service (profile `tools`) also runs `db-init`, `db-migrate`, `test`, `lint` and `shell` | Has both run-time and development dependencies; started only on demand, like the tools container in `pandaria_548_docker` |

SQLAlchemy Core (without the ORM) is a possible middle way if the pool handling becomes awkward, but is not the starting point.

## Directory structure

The directories are grouped by responsibility, not by technical type. Whoever wants to change how NPC spawns are saved looks in `app/spawns/creatures/`; whoever wants to change how BLP is read looks in `libs/blp/`. Each directory's README lists its files.

```text
AlphaMapsEdit/
├── Makefile
├── docker-compose.yml
├── .env.example
├── requirements.txt         # run-time dependencies (app + extractor)
├── requirements-dev.txt     # pytest, ruff, mypy
├── pyproject.toml           # ruff, mypy and pytest settings
├── docs/                    # the brief, this architecture, FORMAT_053.md
├── docker/                  # one directory per service: app/, extractor/, nginx/ (Dockerfile, nginx.conf)
├── sql/
│   └── settings/            # 001_schema.sql, 002_defaults.sql ...
├── libs/                    # shared libraries, know nothing of Flask or the database
│   ├── mpq/ dbc/ blp/ ktx2/
│   ├── wdt/                 # the alpha WDT with embedded ADTs, geometry and coordinates
│   ├── wdl/                 # WDL: the coarse height map and the far-terrain mesh
│   ├── lit/                 # lights.lit: global and area light, fog and sky over the day
│   ├── minimap/             # md5translate.txt: which hashed BLP is which minimap tile
│   ├── terrain/             # the project's terrain formats in cache/: mesh, height map, atlases, layout, liquid
│   ├── wmo/                 # v14: root (MOMO) and groups (MOGP), light maps, liquid, portals
│   ├── mdx/                 # the alpha's model format (VERS 1300): geometry, nodes, tracks, emitters
│   └── gltf/                # the glTF/GLB writer
├── extractor/               # the CLI pipeline
│   ├── main.py
│   ├── pool.py              # process pool, one GameData per process
│   ├── maps.py              # the maps in Map.dbc that have a WDT
│   ├── models/              # model → GLB: paths.py, wmo.py and mdx.py
│   └── steps/               # one file per step (textures, gpu_textures, terrain, ..., lights, issues)
├── app/                     # Flask
│   ├── main.py
│   ├── config.py            # reads the .env variables
│   ├── bootstrap/           # start-up, migrations, the CLI for db-init/db-migrate
│   ├── database/            # pool and query helpers
│   ├── settings/            # the settings owner, API, version watcher
│   ├── events/              # the SSE hub and /api/events (shared by settings and status)
│   ├── status/              # checks, status board, background monitor, /api/status
│   ├── cache/               # optional page-cache warming
│   ├── lookups/             # display and emote lookups from the extractor's files
│   ├── locations/           # alpha-core's worldports for .tel
│   ├── world/               # tile manifests, height queries
│   └── spawns/              # creature and GO spawn owners, movement
├── web/                     # the client's JS (see web/README.md)
│   ├── index.html, styles.css, main.js
│   ├── renderer/ camera/ lights/ terrain/ liquid/ minimap/
│   ├── streaming/ workers/ models/ wmo/ mdx/ particles/
│   ├── animation/ movement/ paths/ spawns/ issues/ commands/
│   └── events/ settings/ status/ stats/
├── tests/                   # mirrors libs/, extractor/, app/
└── cache/                   # made by the extractor (not in git)
```

The game's data files (MPQ) are mounted as a read-only volume and never lie in the repository or in an image.

`app/status/` and `app/events/` lie outside `bootstrap/` and `settings/` because they live for the whole run: the status is checked again at intervals (so "waiting for alpha-core" clears by itself), and the same SSE stream carries both settings and status events. `web/events/`, `web/settings/` and `web/status/` are their client parts.

## Data flow

The extractor bakes the game data into `cache/` before work begins. During work the browser fetches everything static from nginx and talks to Flask only about what changes: spawns, movement, locations and settings.

## Shared libraries and the 0.5.3 formats

The rule for `libs/`: a library takes bytes and returns plain data (dataclasses, lists, numpy arrays). It knows nothing of Flask, the database or the project's paths. Then the extractor, the app and the tests can use the same code, and every library can be tested on its own.

0.5.3 differs a lot from MoP (5.4.8). From PyPandariaEmu mainly ideas and structure are reused, not code as it is.

| Library | 0.5.3 | MoP 5.4.8 (PyPandariaEmu) | Reuse |
| --- | --- | --- | --- |
| `mpq` | MPQ v0 with zlib; eight base archives with an encrypted listfile, plus one file per archive (e.g. `*.wdt.MPQ`) without a listfile | Newer MPQ versions with extended tables | Partly: basic reading, hashing and decompression |
| `dbc` | WDBC | WDBC/WDB2 with other fields | High: the reader, new field definitions |
| `blp` | BLP2 (palette and DXT1/3/5) | BLP2 | Medium: the same format, but the alpha variants had to be verified |
| `wdt` | Monolithic WDT (MVER 18) with embedded ADT/MCNK; normals stored as (−y, z, −x) | Separate ADT files | Low: the idea of a splat atlas (16×16 blocks of 66×66) from the Dashboard example |
| `wmo` | v14 | v17 | Low |
| `mdx` | MDX (`MDLX`, VERS 1300, Warcraft 3 kin) | M2 | None |

The details of the files, `alpha_dbc` and the spawn tables are in [FORMAT_053.md](FORMAT_053.md).

**The game data owner.** `libs/mpq/game_data.py` (`GameData`) is the only way to the game's files. It answers "give me file X" whether the file lies in a base archive (found through the listfile), in a single `<name>.MPQ` on disk (where the file is just called `Azeroth.wdt`), or as a loose file (`md5translate.txt`). The directory tree is matched case-insensitively, as on Windows. Files are read with random access: only the sectors a read touches are unpacked.

**The WDT is read per tile.** A continent's WDT is about 750 MB uncompressed and is never read whole. The parser jumps to a tile through the `MAIN` offset and reads only that tile's chunks, with bounded loops and checks of chunk tags and sizes. `WdtFile` takes anything with `size` and `read(offset, length)`, so it reads straight from the MPQ file.

**Coordinates.** The world axes are the database's: x north, y west, z up (right-handed). `libs/wdt/geometry.py` is the only place that knows where tile, chunk and point lie in the world. The three.js axes (x east, y up, z south) are a pure rotation of them: (x, y, z)₃ = (−y, z, −x). The client therefore rotates a group and never has to mirror it or flip the triangles' order.

## Pre-extraction

Everything that does not change while one works is baked by the extractor before the browser opens. The result lands in `cache/` and is served statically by nginx.

| Data | Baked into | Gain |
| --- | --- | --- |
| Textures (BLP2) | PNG, and KTX2 with the DXT blocks as they are (`gpu_textures`, step 3.6) | The browser can read them; the KTX2 files go to the GPU without decoding |
| Models (MDX) and buildings (WMO v14) | glTF/GLB | three.js loads them directly; they can be opened in Blender for debugging |
| Terrain | One binary file per tile with position, normal, layer and index buffers; the chunks lie one after another in it | Loaded straight onto the GPU, no computation in the client |
| The terrain's texture layers | Alpha maps per chunk in an atlas per tile (PNG), the shadow map in an atlas of its own, the texture list per tile (JSON). Far away: minimap tiles (step 2.5) | Cheap LOD |
| Doodad and WMO placements | A manifest per tile (JSON) | The client knows at once what to fetch |
| Height data | A compact height map per tile | Quick ground height when placing spawns, in Flask too |
| DBC lookups missing from `alpha_dbc` | JSON (e.g. `CreatureModelData`: model id → `.mdx`) | See Lookups below |
| Minimap | A PNG tile pyramid | See Minimap |

Everything but PNG is compressed in advance (gzip and brotli), so nginx sends the files without compressing on the fly. PNG is already compressed, and gzip or brotli gain only about 1 % on it. Brotli runs at quality 11 up to 256 KB and quality 9 above that: for a terrain mesh of 1.1 MB quality 11 takes 2.5 s (341 KB) and quality 9 0.05 s (421 KB).

**The models in the cache.** `cache/models/v<n>/<path in lower case>.glb`, one GLB per model (not per display). Textures are referenced by relative URI into `cache/textures/v<n>/`. Therefore the texture step's version is part of the model step's parameters: when the textures change version every GLB is rebuilt. A WMO becomes one node per group and one primitive per batch; collision triangles are left out. Doodad sets and doodads (model, transform in glTF axes, colour) and the WMO's ambient colour lie in the scene's `extras`. A group with liquid gets a child node `liquid` with flat cells and a simple material per kind (water, magma, slime), with the kind in `extras.liquid`. `MOCV` (baked light) is not `COLOR_0`, since the exterior groups' colours are zero and three.js would then make everything black; it lies instead in the attribute of our own `_MOCV`.

**Doodads (step 3.4).** Terrain doodads (MDDF, from the tile placements, kept once by `unique_id`) and the doodads of placed WMOs (doodad set 0 and the placement's set, transformed by the WMO) are drawn as one `InstancedMesh` per model part. Light, as the client's static entities (`MapDoodadDef.cpp`, approximated): outside, the sun as on the terrain; inside a WMO, the doodad's MODD colour from the client's fixed interior direction plus half of it as ambient; the work light shows plain texture. All MDX blend modes (alpha test at 0.75, blend, add, add alpha, modulate, modulate 2x). The six materials with a replaceable texture (set per display) are drawn untextured until displays come in 3.5. Distances: `lod.doodad_render_radius` (500) and `lod.doodad_preload_radius` (800).

**NPCs and GOs (step 3.5).** The app reads `spawns_creatures` and `spawns_gameobjects` per map tile (`GET /api/spawns/<map>/<row>_<col>`: by map, x/y filtered without an index, about 25 ms per tile over the network) and resolves each display through one lookup owner (`app/lookups/owner.py`, which reads the extractor's lookup files). As alpha-core: a spawn shows its first non-zero `spawn_entry` and the template's first non-zero display (alpha-core picks at random; the editor stays stable and lists them all), `creature_addon` (guid = spawn_id) may override the display and sets the weapon mode, the scale is the template's or the display's when that is 0, and a game object turns by its quaternion (from the orientation when `spawn_rotation2` and `3` are 0) and scales by its template size. The page draws each NPC display as an instanced model variant (its skins on replaceable slots 11-13; a humanoid's baked texture on 1, hair on 6, and only its geosets), game objects as their model, and a marker (a small diamond, yellow for NPCs and blue for GOs) wherever no model is drawn: marker mode, beyond `lod.model_render_radius`, a display without a model, or while the model loads. Helmets and shoulder pads (the display's NPC items) and the server's weapons (`creature_equip_template` via the template's and the addon's `equipment_id`) are item models at the base model's attachment points (`ATCH`/`PIVT`, read in the lookups step), placed in the bind pose as the client's link table and sheath rules say (`app/spawns/creatures/equipment.py`). Approximations: no animations (weapons point the way the bind pose holds them; animations came in 3.7-3.8). Mounts, display transparency and game objects whose display is a WMO came with the rest of step 3 (item 2). The client fills replaceable textures only on units, so game objects and doodads with an empty replaceable slot stay untextured, as in the client. Ignored spawns are hidden; `spawns.show_ignored` shows them dimmed (`spawns.ignored_brightness`).

**Doodad light and billboards (after 3.5).** As the client (`MapLoad.cpp`: `CreateMapObjDefGroupDoodads`): a WMO doodad exists only through a group's doodad references (`MODR`; every doodad of every 0.5.3 WMO is referenced) and is interior-lit (its `MODD` colour) when an interior group references it, sun-lit otherwise. Before, every WMO doodad was interior-lit, which turned the statues on Stormwind's gate bridge dark. Vertices hung on billboarded bones (`BONE` flag 0x08: a lantern's glow quad, the three flames of a candelabra) turn to face the camera around their own bone's pivot in the vertex shader; the pivot is per vertex (GLB attribute `_PIVOT`, from GNDX/MTGC/MATS and PIVT), because one geoset can hold several flames on several bones. The layers keep their own blend (the glows are alpha or additive blends without depth writes). Drawn fixed, a glow quad showed as a faint rectangle at slanted angles, where small mip levels average its alpha out. Lock-axis billboards are not handled. Game objects the client draws nothing for come in two kinds: real objects with display 0 (traps, triggers) get a small, pale, half-transparent marker, so they can be found and selected (`render.show_invisible_objects`, on); models of particle emitters or ribbons only get none unless `render.show_effect_markers` (off) is on. Terrain placements are also created through each chunk's `MCRF` in the client; all 155 913 doodads in Azeroth are referenced there, and a few WMO listings are not (checked, not yet acted on).

**WMO light (decided in step 3.3, replacing the 2.6e decision).** As the 0.5.3 client (`WorldClient/MapObjRender.cpp`):

- **Interior or exterior** is decided by `flags & 0x48`: a group with 0x08 or 0x40 is exterior, any other group is interior. *The 2.6e rule (interior = no 0x08) was wrong:* it made 197 exterior groups interior, among them 93 of Stormwind's 313. Fixed in models v4.
- **Per batch, not per group.** The MOGP header holds two tables of four batch ranges (interior, exterior). An interior group draws its interior batches unlit and its exterior batches (125 groups have some: windows and the like) lit by the sun; an exterior group draws all its batches lit by the sun.
- **Interior light is the light map** (MOLM/MOLD/MOLV, DXT1 256 x 256 per map, present in all 2 864 interior groups): texture x light map. This is the client's default; MOCV is used only by its vertex-light option, offered as the live setting `render.wmo_interior_light = vertex` (texture x MOCV x 2). `render.wmo_interior_ambient` adds the WMO's own ambient colour (MOHD) times the factor; the client adds none, so the default is now 0.
- **Work light:** `render.work_light` (off by default) still draws interiors as plain texture.
- **A batch's indices count from its range's vertex start** (`gxBatch.vertStart` in the header tables), as the client draws them. *Read from vertex 0 until models v5*, 4 225 of 56 604 batches took the vertices (and uv) of other batches: windows showed the roof's texture and Stormwind's streets and bridges were missing. Read correctly, every batch's triangles have the batch's own material in MOPY (0 mismatches over all WMOs; the earlier note that 3 964 batches differ from MOPY was this error).


**MDX in the cache.** Every MDX becomes a GLB with one node per geoset and one primitive per material layer. Replaceable textures (creature skin, hair, character skin) get no texture in the GLB but `extras.replaceable` with their id; the client fills them in from the lookup data. Geosets with animated visibility are marked `alpha_animated` in the node's `extras`; no geoset in 0.5.3 is statically hidden. Nodes, sequences (with frequency and replay, models v18), global sequences, texture animations and particle emitters lie in the scene's `extras`; since models v19 every animation track's keys lie in one float32 accessor of the binary chunk (the scene extras' `tracks`), and a track's extras say where.

**Additive materials.** glTF has no additive blending. MDX has 1 158 additive layers in 661 models (WMOs have none). They are written as `alphaMode: BLEND` with `extras.blend` = `add` or `add_alpha` (and `modulate`/`modulate2x` for the 27 modulating ones). The client reads `extras.blend` and sets three.js `AdditiveBlending` (or `MultiplyBlending`) and `depthWrite: false`. An ordinary glTF reader shows them as plain alpha blending, which looks somewhat darker but never misplaced.

**The lookup data in the cache.** `cache/lookups/v<n>/creature_displays.json` gives for every creature display the model's GLB, scales, the three skin textures (for replaceable ids 11, 12 and 13) and for humanoids race data, the baked texture (replaceable id 1), the hair texture (id 6) and the list of geosets to show. The base model holds every hairstyle, beard and clothing variant as geosets of their own; the selection is a port of the client's own logic (`extractor/humanoid.py`), and the client hides the geosets not in the list. `gameobject_displays.json` gives the GO displays' GLBs, `item_displays.json` the worn items, `emotes.json` what an emote state plays, and `creature_model_data.json` is the table missing from `alpha_dbc`. The paths are relative to `models_dir` and `textures_dir`, given in the files. Therefore the model and texture steps' versions are part of the lookup step's parameters. The lookup owner in the app reads these files, so the rest of the code need not know where an answer comes from.

**The placements in the cache.** `cache/placements/v<n>/<map>/<row>_<col>.json` lists the tile's WMO and doodad placements with GLB path, world position and a ready transform in glTF axes; `global.json` has a WMO map's single WMO, placed with offset 0 instead of the map's centre (the client's rule, verified against the instances' spawns). The same placement can stand in several tiles: 3 240 WMO references are 2 570 placements and 287 201 doodad references 270 840. All 17 031 repetitions have an identical model and transform, so the client drops duplicates by `unique_id` for both WMOs and doodads.

**WMO minimaps in the cache.** `cache/wmo_minimaps/v1/<wmo path>/<group>.png` is one image per WMO group, put together from the client's tiles, and `index.json` gives per WMO (key: the model's GLB path) the groups' images and bounding boxes. Pixel (column, row) corresponds to WMO-local x = min x + column/2, y = min y + (height − row)/2; the client places the image with the WMO's placement, as the GLB. Shown when the camera is inside a building, or as the map for RazorfenDowns.

**Far terrain in the cache.** `cache/wdl/v1/<map>/<row>_<col>.glb` is a coarse mesh per tile in glTF axes. The node is moved to the tile's origin, exactly like the terrain. The surface and the skirts are one double-sided primitive, textured with the tile's minimap image (`cache/minimap/v<n>/<map>/6/<col>_<row>.png`, relative URI). `tiles.json` gives the skirts' depth and whether the minimap image exists; 72 tiles lack it and are grey. The minimap and terrain steps' versions are part of the step's parameters.

**Data problems in the cache.** The `issues` step reads every WDT in the client and writes `cache/issues/v1/issues.json`: WMOs no map places (`wmo_never_placed`) and terrain chunks with holes no placed WMO covers (`terrain_hole_without_building`). The page's data log (`web/issues/data_issues.js`) adds them under the same names.

**Light and fog in the cache.** `cache/lights/v1/<map>.json` holds the global light and the area lights, with world position, radius and falloff distance in yards, and for each of them the four variants (normal, storm, under water, storm under water): 18 colour tracks, fog end, fog start and sky values over the day. The client evaluates the tracks for the chosen time of day by the client's rules (`libs/lit/lit.py` shows them) and lays the area lights on top of the global one by distance. A map without lights gets white light and no fog.

Done in step 3: a live setting for the time of day (default noon) and one that turns the fog off in work mode, like the work light for WMO interiors.

**The liquid in the cache.** `cache/liquid/v<n>/<map>/<row>_<col>.liquid` has one surface mesh per liquid kind: two triangles per drawn cell, over the cell's four corner heights, in the same tile-local coordinates as the terrain. Tiles without liquid get no file, and `<map>/tiles.json` lists those that have one.

**The terrain in the cache.** `cache/terrain/v<n>/` holds `layout.bin` (texture and atlas coordinates, the same for every tile), `maps.json` and per map `tiles.json`, plus five files per tile: `.mesh`, `.json`, `.alpha.png`, `.shadow.png` and `.height`. The formats are described in `libs/terrain/`. The app reads `.height` for the ground height, with the same triangulation as the drawn terrain. The tile JSON gives the textures as paths under the texture step's directory, so the terrain step does not depend on the texture step's version.

Every step writes under `cache/<step>/v<step version>/`, for example `cache/textures/v1/creature/kobold/koboldskinnormal.png` with the path in lower case and `/`. There is no hash per file. When a step's output changes its version is raised, and then the path changes, so the browser can cache the files forever. `manifest.json` (no-cache) gives every step's version and path and lists source files that were skipped.

**Lookups.** The app has a single owner for all lookups (display id → model, model → path and so on). It reads the extractor's JSON (the lookup files), since the files already join the tables with the model and texture paths. No other code knows where an answer comes from.

Spawns are **not** pre-extracted, since they change. They are fetched per tile area through Flask: the query uses alpha-core's index on the map and filters x/y without an index (see Decisions).

The extractor is incremental. Every step redoes only files whose source archive, step version or parameters changed, for example the PNG level. The number of processes and the PNG level are settings (`extract.workers`, `extract.png_compress_level`) that apply from the next run.

## Streaming in the 3D world

The client starts in Goldshire with the Dashboard example's default settings and loads what is in front of the camera first. Terrain, buildings, doodads and spawns follow the same priorities.

Three zones around the camera:

| Zone | Contents | State |
| --- | --- | --- |
| 1. Draw buffer | What the camera sees within the draw distance | Loaded and drawn |
| 2. Preload ring | A circle around the camera out to the preload radius | Loaded, not drawn |
| 3. Eviction radius | Everything outside a radius larger than the preload radius | Released from memory |

The eviction radius is larger than the preload radius (hysteresis), so tiles are not loaded and released again and again while the camera stands on a border.

**Far terrain (WDL).** Beyond the preload radius a coarse tile from `cache/wdl/` is drawn instead of the fine terrain. It has 17 × 17 + 16 × 16 points (about 28 KB) against 37 120 points (about 1.1 MB), and its texture is the tile's minimap image.

| Zone | Fine terrain | WDL tile |
| --- | --- | --- |
| The draw buffer | Drawn | Not drawn |
| The preload ring | Loaded, not drawn | May remain from before and is removed |
| Beyond the preload radius | Not drawn | Drawn within the WDL draw distance (its own, larger value) |

- **Transition:** once a fine tile is loaded it replaces the WDL tile in the same place. The skirts along the WDL tile's edges (depth per tile, at least 10 yards) hide the crack against the fine neighbour.
- **Memory and loading:** WDL tiles are so small that every tile within the WDL distance can be kept loaded. All of Azeroth is about 685 · 28 KB ≈ 19 MB uncompressed.
- **Settings:** the WDL draw distance is a live setting.

The load queue is sorted by distance weighted by the angle to the camera's direction: near and in front first, near and behind next, far away last. The queue is recomputed when the camera has moved or turned more than a threshold, not every frame. The number of simultaneous fetches is limited.

Radii, thresholds and the number of simultaneous fetches are settings in the database and can be changed live. The streamers share one time budget per frame for adding loaded objects (`streaming.attach_budget_ms`, step 3.6), and when the page opens the area around the camera is loaded behind a progress bar (`streaming.start_preload`).

### Default settings from the Dashboard example

The following values come from the Dashboard example in PyPandariaEmu and became the starting values in the settings database. All can be changed live.

- The camera's speed
- LOD levels and distances
- The fog's distance
- Spawn distances: how far away things are loaded
- How spawns are shown: a marker or a textured model
- What is loaded: GOs, NPCs and doodads, each on its own or together

## Minimap

The minimap is for orientation and is built as a tile pyramid, like Google Maps.

The levels are numbered as Leaflet's zoom:

- **Zoom 6:** the original tiles, one per ADT tile (256 px for 533.33 yards), stored as PNG.
- **Zoom 5 to 0:** four tiles are merged and halved into one (a 2×2 mean), until zoom 0 holds the whole map of 64×64 tiles in a single tile. Where a part is missing the tile is transparent.
- **Path:** `cache/minimap/v1/<map>/<z>/<x>_<y>.png`, where x is the column (east) and y the row (south). `maps.json` gives the coordinate translation and every map's tiles.
- **Display:** Leaflet 1.9.4 with `CRS.Simple`, so no map system of our own had to be written. The tiles are fetched and decoded by the same Web Workers as the terrain and drawn on a canvas (a `GridLayer` of our own); only tiles the minimap step wrote are requested, so there are no 404s.
- **Coordinates:** the same world coordinates as the 3D view, so a click on the map can move the 3D camera (or the other way round) once the UI is decided.

The same tiles are reused as the ground texture of far terrain in the 3D view, which gives a cheap LOD.

The minimap tiles in the 0.5.3 client must be extracted and put together into one map before the pyramid is built. That is done in the extractor's minimap step (`extractor/steps/minimap.py`), where `libs/minimap/translate.py` reads `md5translate.txt`. The pyramid is built for the 8 maps that have minimap tiles and terrain. The instances' WMO minimaps (`dir: wmo\...`) are not included yet.

### Placement in the interface

- **Normal mode:** a small square minimap in the upper right corner, minimalist, like the game's but square. It follows the camera and shows the camera's position and direction.
- **Full screen:** `m` switches between the small minimap and the full-screen map; `m` again (or `Esc`) goes back. `M` (Shift+m) hides and shows the small minimap; the full-screen map still opens while it is hidden. The keys are compared case-sensitively.
- Both modes use the same tile pyramid; the small map shows a closer zoom level, full screen allows free zoom and panning.
- Size, zoom level and keys are settings in the database (`minimap.size_px`, `minimap.zoom`, `minimap.toggle_key`, `minimap.hide_key`), as is the full screen's starting zoom (`minimap.full_zoom`). All are live.
- Maps without minimap tiles (the instances) show no minimap.

## Databases, settings and start-up

### Databases

| Database | Owner | The editor's access |
| --- | --- | --- |
| alpha-core's world database | alpha-core | Read; write only through the spawn owners |
| alpha-core's DBC database (if present) | alpha-core | Read only |
| AlphaMapsEdit settings | AlphaMapsEdit | Read and write through `settings/` |

### Settings

- `.env` holds only what must exist before the database is reached: DB host, port, user, password, database name and the path to the game data.
- Everything else lies in the settings database. Every setting has a column that says whether it can change live or needs a restart.
- When a live setting changes, Flask sends an event over Server-Sent Events ("settings changed, version N"). The client fetches again and applies the change without reloading the page.

### Start-up

1. Read `.env`.
2. Check the connection to MariaDB.
3. If the settings database is missing: create it and run the SQL files in `sql/settings/` in number order.
4. If it exists: run only the files newer than the version in `schema_version`.
5. Check alpha-core's databases. If they are missing the editor starts anyway, in the mode "waiting for alpha-core" with a clear status, and connects once they exist. The editor does not create alpha-core's databases.
6. Check that `cache/` is fully extracted; otherwise the status says so and suggests `make extract`.
7. With `cache.warm_on_start` on, read `cache/` once in the background so it is in the OS page cache (step 3.6).

### Change log

Every change a spawn owner makes is also logged in the editor's own database. The log can be exported as an SQL patch. That protects the work if alpha-core's own database updates overwrite the tables, and makes changes shareable. alpha-core reads spawns at start-up, so changes show in the game only after a restart or a reload of the emulator.

## Phases

Every substep must give something that can be run and seen.

1. **Step 1: the environment**
   1. Directory structure, Makefile, docker-compose (nginx, app, extractor) after the pattern of `pandaria_548_docker`.
   2. The `database/` module, start-up checks and migrations of the settings database.
   3. The settings owner with SSE and an empty page that shows the status of the databases and the cache.
2. **Step 2: formats and the extractor**
   1. Survey the 0.5.3 client's files and alpha-core's databases (does `alpha_dbc` exist?).
   2. `libs/mpq` and `libs/dbc`, with tests against real files.
   3. `libs/blp` and the extractor step for textures to PNG.
   4. `libs/wdt` and the terrain step to binary buffers and height maps (done).
   5. The minimap pyramid (done).
   5b. Liquid (`MCLQ` in every MCNK): first flat surfaces per kind (ocean, river, magma), no effects (done).
   6. Models, in four parts with a stop after each:
      - 6a. `libs/gltf`: the GLB writer, validated with glTF-Validator (`make validate-gltf`) (done).
      - 6b. `libs/wmo` (v14): geometry, materials, groups and doodad sets (`MODD`/`MODS`) (done).
      - 6c. `libs/mdx`: static geometry in the rest pose (`GEOS`, `MTLS`, `TEXS`). Every chunk is read generically so that `BONE`, `SEQS` and `PIVT` could be read later without a rewrite (done).
      - 6d. WMO minimaps from the client's tiles for all 181 WMOs that have some: RazorfenDowns and the buildings in the world (done). The ten instances without tiles: see Future steps.
      - 6e. WMO liquid (`MLIQ`, 135 groups, e.g. Stormwind's canals) with the same simple flat surfaces and kinds as 2.5b (done).

      One GLB per model, not per display. Texture swaps per display (`CreatureDisplayInfo` and baked NPC textures) are done in the client in step 3 with the lookup data (display id → model and textures).
   7. `libs/wdl` and far terrain from the WDL (`MAOF`/`MARE`) (done).
   8. `lights.lit` per map to fog and light (0.5.3 has no `Light.dbc`) (done).

   All of step 2 is done before step 3 starts.
3. **Step 3: the 3D world** (complete, 2026-11-14)

   **Summary at completion.** Terrain, far terrain, liquids, light and fog, the minimap, WMOs with portal culling, doodads, NPCs and game objects with their displays, worn items, the frozen Stand pose and, on the play key, skeletal animation, particles, texture animations, NPC movement along alpha-core's routes and formations, stand and emote states and Stand variations; a command box with `.tel` and `.time`; a data issues log. Final numbers (fps cap off, 1600 × 900, AMD RX 580):

   | Measurement | Waterfox | Chromium |
   | --- | --- | --- |
   | Flight 2.1 km, animations off: median / p99 / worst | 3.4-3.6 / 15.0-15.7 / 26.9-30.8 ms (three runs after the preload; 29-37 ms worst over all later runs: one Firefox GC slice) | 0.4 / 5.0-5.5 / 21.1-21.9 ms (three runs) |
   | Frames over 16 ms in the flight | 20-24 | 1-2 |
   | Goldshire start, fog: frame / CPU | 3.6 / 2.8 ms | 1.1 / 1.0 ms (GPU 0.95 ms) |
   | Stormwind trade district standing / playing (median) | 5.1 / 9.0 ms (p99 playing 12.2 ms) | not measured |
   | Start-up preload | 4-7 s | about the same |

   The same seven views (Goldshire, the Goldshire inn, Stormwind's trade district, Undercity, Duskwood's spider web, Ironforge with emote states) look the same in both browsers: at most 0.02 % of pixels differ by more than 32/255. The goal (flight p99 under 16.6 ms, worst frame under 33 ms) is met in both browsers; in Waterfox the worst frame is at the limit because of one garbage collection (see Future steps).
   1. Terrain (fine and WDL), liquid, camera and streaming with the buffer rings in Goldshire; the terrain shader with layers, alpha maps and shadow; light and fog from `lights.lit` (done).
   2. A small square minimap in the upper right; `M` switches to full screen, `Esc` back (done).
   3. WMO buildings with liquid, light maps for interiors (as the client) and the work light (done).
   4. MDX doodads (trees, fences, rocks, WMO furniture), instanced per model, duplicates removed via `unique_id` (done).
   5. NPCs and GOs from the database as a model or a marker (done). Humanoid NPCs are drawn as their race and sex base model with their baked texture, hair and geosets; helmets, shoulder pads and the weapons the server gives them are item models at the model's attachment points, in the bind pose. Animations come later.
   6b. Command box and `.tel` (done, inserted before the rest of 3.6, since it makes testing anywhere easier):
      - **Command box** (`web/commands/command_box.js`): Enter opens a small input in the lower left corner, Enter sends (and closes, as a game chat), Esc closes; up and down walk the history. While it is open the input has the focus, and every other key handler (camera, minimap, stats box) ignores keys typed into an input. Output lines (echo, results, errors, match lists) show above it for `ui.command_output_seconds` (10).
      - **One owner for commands** (`web/commands/commands.js`): parses `.<name> <arguments>` and dispatches to registered commands; `.help` lists them. More commands (`.go x y z`, NPC commands) register the same way. Commands and output are in English.
      - **`.tel`**, the behaviour of PyPandariaEmu's `.tel` (its command, not its code), over alpha-core's `worldports` (the table alpha-core's own `.tel` reads; 1 522 places on 17 maps), through one owner for location search (`app/locations/owner.py`, `GET /api/locations/find` and `/search`):
        - `.tel <name>`: the whole text, trimmed, case-insensitive; exact name, else the alphabetically first name starting with it, else the closest name by difflib (cutoff 0.7); else "No teleport location named '<name>'." Only the start of a name counts as a prefix, not a word inside it. One place is chosen, never a list. Extra: the answer names the map and, for a prefix or fuzzy match, says so. Unlike PyPandariaEmu, `%` and `_` in the text are matched literally, and two places with the same name (Feralas1) give the lower entry.
        - `.tel search <text>`: every name containing the text, alphabetical, with its map ("Found N: ..."; 40 shown).
        - `.tel coords <map> <x> <y> <z> [orientation]` and `.tel jump <f|s|z> <delta> ...` (forward and sideways relative to the camera's facing, up absolute), with PyPandariaEmu's messages.
        - `.tel add` and `.tel del` are refused: the editor never changes alpha-core's tables.
        - alpha-core's own `.tel` differs: it takes only the first word, matches it anywhere in a name and picks the closest of those.
      - **`.time`** (added during 3.7), the behaviour of PyPandariaEmu's `.set time HH:MM | noon | midnight | sunrise | sunset` (its command, not its code) as a command of its own: `.time 20:30`, `.time 6` (a whole hour) and PPE's four presets (12:00, 00:00, 06:00, 18:00); hours 0-23, minutes 00-59, otherwise the usage line. `.time` alone says the current time and whether it is the default. `.time reset` (or `.time default`) goes back to `render.time_of_day`; PPE has no such command (its override lasts until the server restarts). It changes this page's view only (`WorldView.timeOverride`), never the stored setting, and light, fog, sky and water colours follow in the next frame. Unlike PPE's server clock the time then stands still: all motion waits for the play key. `web/commands/time_commands.js`.
      - **Teleport** (`WorldView.teleport`): the camera goes `camera.teleport_height` (2) yards above the place. Another map: the old map's tiles, buildings, doodads, spawns, markers and minimap are released (each streamer's `dispose()`), the new map is built and loaded, the minimap switched; the renderer, texture pool, loaders and RAM tier, model and terrain textures and warmed programs stay. Instances work, including those that are only a global WMO (Wailing Caverns, the Stormwind Jail). The page address is updated after every teleport (`web/camera/address.js`).
   6. Performance pass (done). Goal: flight p99 under 16.6 ms and worst frame under 33 ms, measured in Chromium and Waterfox.
      - A RAM tier between the GPU and the network (done): decoded worker results (terrain and far tiles, model buffers, texture mip chains) stay in the tab's memory after first use, least recently used first out, within `streaming.ram_budget_mb` (0 = automatic: 32 GB in Firefox-based browsers, 8 GB in Chromium); identical requests in flight share one answer (`web/workers/ram_tier.js`, in the loader pool). Measured per-tab limits, one tab allocating 256 MB buffers until it failed: Chromium 157 about 16 GB (the renderer's limit), Waterfox 6.6 more than the 48 GB tried; the default is half of Chromium's. Flying the benchmark route to Stormwind and back with a 700 MB GPU budget (so that much was released): every request on the way back came from RAM (921 MB held), p99 6.7 → 3.9 ms in Chromium and 21.3 → 14.3 ms in Waterfox, worst frame 28.7 → 17.7 ms in Chromium.
      - GPU-ready DXT textures (done): a new extractor step, `gpu_textures`, writes a KTX2 file beside every texture PNG (`cache/gpu_textures/v1/<path>.ktx2`, `libs/ktx2`, `libs/blp/levels.py`). DXT textures keep the BLP's own blocks and mip levels (8 412 BC1, 1 118 BC1A with 1-bit alpha, 2 645 BC2; 0.5.3 has no DXT5); palette textures (9 367) become RGBA8 from the BLP's own levels. The worker hands the levels over as they are (no image decode, no mip generation), and the texture pool writes them with `compressedTexSubImage3D` into pages per format, width x height (half of the textures are not square), level count and wrap; a class's first page holds a quarter of a page's layers and the second half. Model textures use it whenever the browser has `WEBGL_compressed_texture_s3tc`, otherwise (or when a KTX2 file is missing) the PNG path. The models step's GLBs are unchanged: the PNG URL maps to the KTX2 URL. PNG stays for the minimap, debugging and terrain textures (the terrain texture array is still RGBA; a later step). Firefox-based browsers write at most `streaming.texture_upload_mb_firefox` (1) MB of texture data per frame, Chromium `streaming.texture_upload_mb` (4). Goldshire and Stormwind: the pool allocates 729 MB, of which 379 MB in use (was 986 MB allocated with the PNG path); GPU memory in use at the start 566 MB (was 728). Waterfox, 3 flights: median 3.4-3.5 ms, p99 19.2-20.6 ms, worst 30-33.5 ms (before: 3.8, 21-22, 31-39 ms); the frames over 16 ms are now nearly all deep in Stormwind, where the draw calls are the limit.
      - Order of the rest (decided 2026-11-14): 1 binary animation tracks, 2 merging per material, 3 preload with a progress bar, 4 optional page-cache warming; goal in Waterfox with animations off, and Stormwind measured with play on; a report after each.
      - 1. Binary animation tracks (done): every MDX track's keys go into one float32 accessor per model (models v19, extractor `_Tracks`: per key time, value and tangents, in time order; all 23 712 tracks in 0.5.3 are, and every time is below 2^24); track extras say where (offset, count, stride, width). The loader worker binds them to views of one array (`mdx_tracks.js` bindTracks; the animation job hands the page one buffer; texture animations get their own small copies), and `evaluateTrack` finds a sequence's keys by bisection. The JSON keys were filtered again whenever a model's rows switched sequence (Stand, Walk, a state, a variation): posing the human male went from 0.53 to 0.04 ms. A bones row is written in one loop (`mdx_pose.js` writeSkin). Old and new agree within 9e-4 over 444 834 evaluations of six models (6-decimal JSON against float32); models 1 151 -> 973 MB, animated characters about half. Measured (Waterfox): flight p99 19.86 -> 17.44 ms, worst 28.9 -> 30.9 ms (no frame over 33 ms; run-to-run spread of a few ms); Stormwind trade district playing, median frame 12.18 -> 10.76 ms, p99 15.76 -> 15.34 ms, worst 22.7 -> 18.4 ms. Posing still fills its 2 ms budget, but with 23 rows a frame at 0.11 ms instead of 10 at 0.23 ms, so skeletons are posed more often.
      - 2. Merging per material (done, WMOs): a material used by several groups of a WMO is also drawn as merged batches (`wmo/wmo_model.js` planBatches, PlacedBatches): the groups using it ordered by 64-yard cell and cut at 2 MB of vertex data, so a batch's first upload fits `streaming.first_draw_mb`. The batch's vertices are its groups' meshes one after another; each placed copy has its own index buffer holding the triangles of its groups shown now (portal culling, frustum, reach and first-draw budget per group, as before), rewritten only when that set changes. A batch takes over from its groups' own meshes once the budget lets its vertices up; the groups' meshes stay for raycasts (floors). No materials are transparent in these batches' WMOs, so drawing order is unchanged; a batch is not frustum-culled per mesh inside a shown group (about 4 % more triangles). Waterfox has no `WEBGL_multi_draw`, hence the index rewrite. Stormwind from its gate: 1 259 meshes in view, 428 materials, 368 of them single (interior groups with their own light map, left as they are); draw calls 1 508 -> 779 at the flight's slow spot, 1 312 -> 781 trade district, 1 179 -> 682 inside the gate, 1 066 -> 643 cathedral square; Goldshire and Undercity (light-mapped interiors) unchanged. Screenshots with and without batches are identical in eight views (at most one pixel over 8/255). Waterfox flight (three runs): p99 16.1 / 17.1 / 17.0 ms, worst 32.2 / 30.3 / 28.6 ms, no frame over 33 ms, 25-40 frames over 16 ms; Stormwind trade district standing 6.9 -> 5.7 ms, playing 10.8 -> 9.4 ms (p99 15.3 -> 12.6). The slow frames left (entering Stormwind and at about 250 yards) are about 22 ms apart with 10-15 ms of the page's own work: rendering 5.5-7 ms, the doodad streamer 2-5 ms and the spawn streamer's culling about 1.5 ms (each streamer has its own `streaming.attach_budget_ms`, 4 ms), the rest waiting for Firefox's GPU process.
      - One streaming budget per frame (done, after item 2): terrain attaching, WMO placing, and the doodad and spawn model streamers (planning, writing, building) used to have `streaming.attach_budget_ms` each, and entering Stormwind they added up. They now share it (`web/streaming/streaming_budget.js`: each takes what is left this frame and records what it spent; each gets at least 0.5 ms, so none stands still), at most about 5.5 ms a frame instead of 16. Waterfox flight (three runs): p99 16.5 / 16.5 / 15.9 ms, worst 26.2 / 28.6 / 26.8 ms, 25-30 frames over 16 ms: the goal is met in every run. Stormwind trade district standing 5.1 ms, playing 9.0 ms (p99 12.2).
      - 3. Preloading at start-up behind a progress bar (done): `web/renderer/start_preload.js`. When the page opens the view is covered by a bar while the area around the camera loads; meanwhile the frame's streaming budget is `streaming.preload_budget_ms` (30) and the first-draw budget `streaming.preload_first_draw_mb` (64), and the camera turns round in eight steps, each once nothing is outstanding for five frames (fetches queued or running, models and buildings being built, textures waiting for the GPU, objects waiting for their first draw), so what lies on every side is uploaded too; then it faces where it started. The work area is what the streamers' own radii already load; no separate radius setting was needed. `streaming.start_preload` (on) and `streaming.preload_max_seconds` (90); keys do not move the camera meanwhile; not run again after a teleport. It takes 4-7 s (Goldshire start 4.3-6.1 s, Stormwind trade district 7.1 s). A full turn right after opening, Waterfox, fps cap off: Goldshire p99 6.8 ms, worst 8.4 ms, no frame over 16 ms (without the preload p99 14.3, worst 42.4 ms, 7 over 16 and 2 over 33 ms); Stormwind p99 13, worst 15 ms (without: 17 and 39 ms). Flight (three runs, after the preload): p99 15.7 / 15.0 / 15.4 ms, worst 26.9 / 30.4 / 30.8 ms, 20-24 frames over 16 ms. One spike at about 255 yards remains in every run.
      - 4. Optional OS page-cache warming (done): `app/cache/warmer.py`. With `cache.warm_on_start` on (off by default) the app reads the current version of every step in the manifest once in a background thread when it starts (terrain, GPU textures and models first), up to `cache.warm_max_gb` (8); the app's `cache/` mount is the same files nginx serves, so they are in the host's page cache before anyone asks. The thread waits until the settings database answers. Measured after evicting `cache/` from the page cache (`posix_fadvise` DONTNEED on those files only): warming reads 129 375 files, 8.0 GB in 21-25 s; Waterfox flight cold p99 16.8 / 16.5 ms, 32-33 frames over 16 ms, worst 31.6 / 33.8 ms; warmed p99 15.1 / 15.7 / 16.3 ms, 16-26 frames over 16 ms, worst 37.0 / 29.4 / 35.2 ms; the start-up preload took 4.6-4.8 s either way. On this NVMe disk the gain is small; it matters more on slower disks. The start-up preload's settling became 300 ms with nothing outstanding (and five frames): with a cold disk short gaps with nothing in flight ended it after 2.5 s.
      - The one spike left in every flight (about 30 ms at about 250 yards, 29-37 ms over the runs) is outside the page's frame code (its own work there is 3-4 ms): a Gecko profile shows 22 of 32 samples on the page's main thread in an incremental major garbage collection (sweeping) between frames. Not a shader compile (no new program then). Producing less garbage while streaming is the way to remove it; not done in 3.6.
      - The slow frame at about 100 yards (done): not garbage collection. A Chrome trace of the flight shows 3 major GCs on the main thread in the whole flight (7 ms at most) and minor ones of about 3 ms; the workers' GCs (up to 26 ms) do not block frames. The frame was texture writes: worker results arriving together (about 14 MB within a few milliseconds) were written into the texture pool straight from the message handlers, outside `frame()`, and past Chrome's command-buffer transfer memory one `texSubImage3D` waited for the GPU process (`WaitForToken`) for 10-47 ms. Model textures are now queued and written inside the frame within `streaming.texture_upload_mb` (4) per frame. Chromium, 3 flights: worst 27-34 ms, nothing at 100 yards (before: 36-94 ms there). A few single writes still wait 9-30 ms when a burst arrives; DXT textures (a quarter of the bytes) are the next step against that.
      - Dense Stormwind views during the flight (about 25 ms): split CPU from GPU and propose fixes (merging per material, portal culling).
      - Portal culling (done, moved forward after TXAN because of Undercity's lamp chains rising through the ground above the city): as the client (`WorldScene.cpp`: CullMapObjDefGroup; `MapObjRender.cpp`: IntRender, ExtRender, RRenderThruPortals; `MapLoad.cpp`: CreateMapObjDefGroupDoodads; `MapEntity.cpp`: LinkEntity), every nearby building is walked each frame: from outside its outdoor groups in view and the walk through their portals, from inside the walk from the camera's groups and then, only through the outdoor portals' rectangles, its outdoor groups and every other building (none in view: not drawn). A group not reached is not drawn; a WMO doodad (its groups are its MODR references, models v12) is drawn only while one of its groups is reached and its bounding sphere overlaps a rectangle that group was reached through; a unit (NPC or GO) is linked, as the client links it, to the interior WMO group whose floor is below it (a ray from 1.5 yards above it, `CMap::LinkEntity`), and culled the same way. The camera's group also comes from portals the ray down crosses before a floor (VectorIntersectPortals: a stairwell or balcony puts the camera in both groups). Culled instances keep their slot in their instanced mesh with a zero matrix, so nothing is rewritten. Draw calls: Stormwind trade district 1 963 -> 1 161, Undercity inside 1 433 -> 634, the Goldshire inn inside 736 -> 474, Goldshire start in work mode 724 -> 478, the Cleft 788 -> 398. Waterfox flight: median 3.34 ms, p99 18.5 ms, worst 28.8 ms (no frame over 33 ms for the first time). The walk costs about 0.5-1 ms of CPU in Goldshire. By the client's rules some doodads hang in one group's space but belong (MODR) to another the walk does not reach: the Goldshire inn's two hall chandeliers are not drawn from the ground floor below them (decided: an editor rule also draws a doodad through the groups whose box holds it; see Deviations from the client). The terrain's own doodads (MDDF) are linked by the same ray as units (`World.cpp`: CMap::LinkEntity) and culled the same way: few stand inside buildings (in the Goldshire views one of 3 400, a small table upstairs in the inn, drawn from outside only through the inn's portals). Linking runs 0.5 ms a frame per streamer and again when the placed buildings change.
      - Waterfox profiled (Gecko profiler, findings before any fix): Firefox draws WebGL remotely. The page records its WebGL calls and sends them to the parent process (`PWebGL::Msg_DispatchCommands`), where the CanvasRenderer thread runs them on its own GL context (OpenGL on Mesa, no ANGLE); each paint then waits synchronously for the frame (`PWebGL::Msg_GetFrontBuffer`). In a profiled flight the page's main thread spent about 53 % of its time in that wait and about 16 % in our frame code; the CanvasRenderer thread was executing our commands about 58 % of the time. So a Waterfox frame costs about its draw calls and uploads run one after another in another process, not our JavaScript, which is why it is 3-8 times slower than Chromium (which runs them on a GPU process thread in parallel with the next frame). The longest frames (47-104 ms under the profiler) were the CanvasRenderer executing commands for the whole frame; which GL calls could not be named (no native symbols). Without the profiler, three flights: median 3.8 ms, p99 21-22 ms, worst 31-39 ms; the 96.8 ms frame did not come back, and one run with 81 frames over 40 ms was taken while the GPU was shared with the tester's own browsers. Proposed, not done: fewer draw calls (merging per material and portal culling, the Stormwind item, help Waterfox most), DXT textures (fewer bytes through the IPC), and a smaller number of texture writes per frame in Firefox (`streaming.texture_upload_mb`).

   7. Visual fidelity (after 3.6), in this order (the largest visible errors first); for each part the report says what the client does, what we do, with screenshots in both browsers:
      1. Real liquid textures (done), as the client's source says (`WorldScene.cpp`: RenderWater, RenderOcean, RenderMagma; `MapWater.cpp`; `MapObjRender.cpp`: RenderLiquid_0), shown as a still frame (frame 1 of 30; a loop is 1.25 seconds):
         - Terrain river: opaque; the light's water colours 2 -> 3 by the vertex's depth byte above water (/ 9 x 0.2142857, capped at 1) and by the distance from the camera under it (squared / 225: fully the deep colour from 15 yards) (corrected with the underwater rules: part 1 used the distance always), lit by the sun from above, plus the lake texture at world x, y * 0.14 (texture blend Add).
         - Terrain ocean: opaque; water colours 0 -> 1 by the vertex's depth byte (* 21/36 * 0.0375, capped at 1; the deepest row at 75 % brightness), lit, plus the ocean texture at world x, y * 0.11. (Rivers and oceans had their colours swapped before.)
         - Terrain magma: the lava texture at the vertex's s, t * 3/256, unlit, opaque (scrolling 0.025 per second comes with the play key). Terrain slime: not drawn, as the client's `CChunkLiquid::Render` has no case for it.
         - WMO water: one texture per liquid cell plus a colour (Add): outside the light's water colour 3, lit; inside the liquid material's diffuse colour, unlit. Texture `lake_a`, or `fast_a` (fast water) for liquid type 8, which only one group in the client has (outside, in Stormwind). WMO magma (Ironforge, Blackrock) and slime (Undercity): their texture at the vertex's s, t / 256, unlit.
         - The liquid textures are model textures (the texture pool and its KTX2/DXT path). `lake_a` and `ocean_h` are nearly black (their alpha is the client's specular mask), so water is mostly its depth colour; `fast_a` and slime are bright.
         - Not done: the client's optional specular water shader (`Ocean0.bls`) and the river's colour by depth when the camera is under water.
         - Data: the liquid step (v2) keeps every vertex's depth byte or magma s, t; the models step (v8) gives WMO liquids their texture coordinates and texture set.
      2. Particles (done): every MDX particle emitter (`PRE2`; fire in fireplaces and braziers, chimney smoke, torches, candles, spell glows on NPCs), simulated when a model loads and then kept still, so it looks like a still from the game. As the client's source says (`Services/ParticleSystem2.cpp`, `ParticleEmitters.cpp`, `ParticleMisc.cpp`; `Model/MdlParticleEmitter2.cpp`, `ModelAnim.cpp`):
         - Reading (`libs/mdx/particles.py`): the 0.5.3 record (see FORMAT_053), with the values of its tracks (emission rate, speed, visibility and so on) at the still pose: the start of the first Stand sequence. The models step (v9) writes the emitters in each GLB's scene extras with their texture's URI; emitters off at the still pose are left out, spline emitters (30), emitters of models or emitters (32) and replaceable textures with a warning.
         - Simulation (`web/particles/particle_simulation.js`), per model, once: the emitter at its pivot, turned a quarter turn about z; plane and sphere emitters with the client's rules for where a particle is born and how it moves (speed and variation, latitude, longitude, z source, wind, gravity, drag); at most life x rate x 1.15 alive; two key segments for colour, alpha, scale and texture cell; twinkle. It runs for the emitter's life span plus a second (at most 31 s) in steps of 1/30 s, with a seed per model and emitter, so every load and every instance looks the same.
         - Drawing (`web/particles/particle_material.js`): one part per emitter in the model's instanced mesh, so a fire costs one draw call per emitter for all its instances. A particle is a quad facing the camera (or along the model's xy plane, flag 0x8000000), 2 x scale wide, turned by its spin; a tail runs back along its velocity on screen. Blend modes as the client's: alpha, add, modulate, modulate 2x, alpha key; lit unless flag 0x8000, fogged unless 0x40000, no depth writes but for alpha key. Textures through the texture pool and its DXT path. Drawn after the models' own layers, not sorted per particle.
         - Not done: spline emitters, particles that are models, child emitters, ribbons (`RIBB`, 95 models), sorting by depth (flag 0x10000, mostly smoke), and the kill flag of sphere emitters. Tilted models tilt their smoke (the client's world-space particles keep rising straight up).
         - Setting `render.particles` (on, live).
         - Cost in Waterfox: Goldshire start and the overview +24 draw calls, frame time within the noise between runs (start with fog 2.84 ms with particles, 3.13 ms without). Inside the Goldshire inn (34 candelabras) +26 calls and +1.0 ms CPU; a hall with 8 braziers +12 calls and +0.5 ms CPU. Flight: median 3.50 ms, p99 20.3 ms, worst 38 ms with particles; 3.42, 24.7 and 51.6 ms without in the same session.
      3. Texture animations (done): `TXAN` read as the client does (`libs/mdx/texture_animations.py`; tracks, sequences and global sequences in `libs/mdx/tracks.py`, the one reader bones will use in 3.7b), written by the models step (v11) in each GLB with its sequences, and evaluated in the browser by `web/mdx/mdx_tracks.js` (the client's key choice per sequence, wrapping, step / linear / hermite / bezier, slerp and squad for rotations; a global sequence of length 0 stays at time 0, as in the client, so some waterfalls never scroll in 0.5.3). A layer's uv goes through the client's texture matrix: moved by the translation, scaled about (0.5, 0.5), turned about it. Still pose: the start of the Stand sequence, global sequences at 0. 57 files and 160 layers use it (waterfalls, lava rocks, Undercity's slime, force fields); of the 127 in world models only 6 differ from the identity at the still pose (`UndercitySlimeFalls01` layer 14 moves 0.605 in v, four Blackfathom waterfalls 0.7, `DalaranDome` almost a whole turn), so the still view hardly changes; the motion comes with the play key. Cost: two dot products per vertex in every MDX material, no new programs. Waterfox flights (2 runs): median 3.36-3.56 ms, p99 19.9-20.1 ms, worst 42-47 ms (the worst frame varies from run to run, 31-52 ms in earlier runs).
      4. The play key (done): `render.play_key` (P) starts all motion (`web/animation/play_clock.js`, one clock); `render.play_mode` loop (P again stops) or timed (`render.play_seconds`, then everything stands where it is); motion stops where it is, it does not jump back to the still pose. What moves: liquids (the client's 30-frame loop of 1.25 s, frames acquired on the first play; terrain magma scrolls u by frac(t x 0.025); fast water has only 16 frames in 0.5.3, see Deviations), texture animations, particles (the simulations step on and are written in place into geometry sized for the emitter's most particles), and skeletons within `render.play_radius` (150 yards). Skeletons: the loader worker keeps each animated model's vertex groups (numbered across the model) and the inverse of every group's still matrix; on its first play the model's tracks come from the worker (an `animation` job, so standing models never parse them); each frame the model is posed by the client's rules for each phase clock its drawn instances use, and every group's matrix times its still inverse goes into a float texture (three texels per group, one row per clock) that the MDX shader reads (`SKINNED`: position, normal and billboard pivot). Instances are spread over `render.play_clocks` (4) phase-shifted clocks by their key, so a crowd does not move in step, and each part is still one draw call. A skeleton is posed at most 30 times a second within a shared budget of 2 ms a frame, the longest waiting first. Cost while playing (Waterfox, uncapped): Stormwind trade district 6.8 -> 8.8 ms CPU, Goldshire 3.5 -> 5.4 ms (50-56 skeletons). Standing still, the flight is unchanged (median 3.66 ms, p99 21.2 ms, worst 36.6 ms). Worn items follow their creature's attachment points on its phase clock (moved whenever its skeleton is posed again). Particles follow their emitter's node: each emitter has a row of its own in the bones texture (its node's matrix times its still inverse) that the particle shader applies to the particles and their velocities; all live particles move with the node, where the client emits into world space and older particles stay behind (a kobold's candle flame stays on the candle). Game objects play the sequence the client picks (`Object_C.cpp`: every object starts on "Stand"; `GameObject_C.cpp` CGGameObject_C_TypeAnimated: SetSequence, UpdateState, HandleAnimFinished), found by the first word of the sequence name: the state-driven types (door, button, quest giver, chest, trap, spell focus, text, goober, transport, area damage, fishing node, ritual) in the ready state 1 play Closed, restarted whenever it ends, else Open played backwards once and held at its start, else Stand restarted; in the active state 0 Opened, else Open held at its end, else Stand; every other type plays Stand (once and held at its end when it is NonLooping, models v16 keep the sequence flags). The still pose is that sequence's start (its end when held there), posed in the loader worker; game object variants are per model and choice. Global sequences always run. `render.play_still_go_types` (default empty) is a manual override: instances of the listed types read an extra last row of the bones texture that always holds the still pose. Of the game object spawns that are not ignored, about 8 700 move while playing (mostly ore veins, a few herbs, spell-focus fires); no chest, crate, door or book does (the one moving door model is Razorfen's force field in its own Closed sequence). Not yet while playing: geoset alpha and colour animation, walking NPCs (step 3.8).
      - Order decided 2026-11-13 after the Orgrimmar fix: part 3 (TXAN), then 3.7b, then part 4 (the play key), then the rest of 3.6 measured with animations on.
      - Underwater rules (done, from testing 2026-11-13), as the client (`WorldScene.cpp`: PrepareRenderLiquid; `DayNight.cpp`: SetColors, SetFogColors, DayNightRenderSky; `MapWater.cpp`: RenderRiver0V): the camera's liquid is found each frame at the camera lowered to its near plane's lowest corner (`web/liquid/camera_liquid.js`: the nearest liquid surface straight above that point, from a 32 x 32 grid of each liquid mesh's triangles; 0.01-0.07 ms). In river or ocean water the light, fog and colours come from the lights' water variant (Azeroth's global light: fog to 166.7 yards from -0.5 of it, fog colour 255C5C at noon); in the ocean the fog colour and ambient light darken with depth to half at 30 yards and the direct light to three quarters; in magma and slime the client's fixed lights (magma fog C83400 to 27 yards, slime fog 00FF00 to 50 yards). The sky is not drawn in liquid: the screen clears to the fog colour. Fog is by the distance from the camera, so it is the same in every direction. Found on the way: the client colours a river by the vertex's depth byte when the camera is above the water (/ 9 x 0.2142857, capped at 1) and by the distance from the camera only when it is in river water; 3.7 part 1 had used the distance always (fixed: shallow shores light, deep water dark). Not detected: terrain slime (the client draws no surface for it).
      - Added from testing 2026-11-13: right after TXAN, the client's portal culling of a WMO's interior doodads and NPCs (Undercity's lamp chains rise through the ground above the city when seen from outside; the client draws interior doodads and units only through portals), then the client's underwater rules (the light's underwater fog and colours, river colour by depth under water, fog by distance from the camera in all directions). NPCs have closed eyes in the bind pose (the blink is bone-animated): a test case for 3.7b's Stand pose.
      - **3.7b Skeletal animations** for NPCs, GOs and doodads. First a study and report, as for the liquids, before building: how the 0.5.3 client evaluates MDX animation (the BONE hierarchy, translation / rotation / scale tracks and their interpolation, SEQS, global sequences, animated geoset visibility, attachments: particles and glows on bones); how it maps to glTF skins and animations and three.js; a performance plan for Waterfox (animate only what is near and visible, keep draw calls down). Defaults: animations off, but models posed in frame 0 of their Stand sequence instead of the bind pose, so a frozen view looks like the game; motion starts with the play key. NPC movement along waypoints is a later, separate step.
         - Approved plan (2026-11-13): no glTF skins or animations in the GLBs. three.js skins at most 4 bones per vertex while the client averages up to 7 per matrix group (48 geosets have 5-7), glTF has no bezier keys and its cubic spline is not the client's squad for rotations, and three.js cannot instance skinned meshes. The raw tracks travel in the GLB extras (models v13: every bone, helper, attachment and emitter node with its parent, flags, pivot and tracks; each geoset's matrix groups; each vertex's group as `_GROUP`), evaluated by the client-exact `web/mdx/mdx_tracks.js`, posed by `web/mdx/mdx_pose.js` (M = M_parent x T(pivot) x T(t) x R x S x T(-pivot); a vertex takes the average of its group's bone matrices), and later skinned in our own shader from a texture of group matrices.
         - Frozen pose (done): the loader worker poses each model once at the start of its Stand sequence, so every instance shares the posed geometry, instancing and draw calls stay as they were, and the tracks never reach the page. 103 of the 5 349 models with bones have no Stand sequence and take frame 0 of their first sequence (an orca's `SwimSlowOld`, helmets' `Attack1HPierce`, ...); one has no sequence at all and keeps the bind pose. NPCs now have their eyes open (the bind pose closes them), stand with their arms down, and worn items (helmets, shoulders, weapons from the display and equipment data, at the client's attachment points since 3.5) move to the posed attachment points as soon as the creature's model is loaded (William Pestle's eye patch sits on his eye). Particle emitters start from their node's posed pivot (a kobold's head candle). The GLBs grew from 814 to 1 149 MB (the tracks, as JSON). Cost: the first version posed on the main thread and parsed the tracks there (flight worst frame 136.5 ms); posed in the worker, Waterfox flights (2 runs) give median 3.9-4.0 ms, p99 21.5 ms, worst 35.6-42.9 ms, against 3.7, 19.1 and 36.5 ms before: to be profiled in the rest of 3.6 (storing the tracks as binary is the obvious remedy). Completed (part 4, step 1): each geoset's alpha and colour at the pose (GEOA tracks, else the static values, clamped; alpha 0 hides the geoset; colour and alpha multiply the layer colour), the bones of a hidden geoset not placed with their subtree (they keep the bind pose, where the client keeps their last matrices), and billboarded vertices keeping their bind-pose offset around the posed pivot (the client replaces a billboarded bone's rotation). Of the 5 524 models with nodes or geoset tracks, 391 look different from the first frozen pose: 81 hide geosets at Stand frame 0 that were drawn (banshee, dreadlord, earth elemental, ent, goblin shredder), 209 tint geosets (ghosts, totems, the Eye of Kilrogg), 1 has a partly transparent geoset, 27 have visible geosets on bones held back with a hidden geoset, 222 have billboards in a posed hierarchy (the night elf and undead player models' eye glows).
         - Play key additions (part 4, decided 2026-11-13): a small number of phase-offset clocks per variant (a setting, e.g. 4) so crowds do not move in step while draw calls stay low.
      - Bugs found with camera lines from testing:
         - Orgrimmar, `#map=1&x=1786.3&y=-4335.4&z=-9.4` and `#x=1826.8&y=-4331.8&z=-12.5`: an orange terrain surface with stair-stepped walls lay over the floor of the Cleft of Shadow. Neither WDL nor wrongly read holes: Orgrimmar's five tiles have no holes at all, and the terrain runs through the city 1-4 yards above the Cleft's WMO floor. The client hides it with its viewer rule (`WorldScene.cpp`: LocateViewer3; `Map.cpp`: LocateViewerMapObjs; `MapObjRender.cpp`: IntRender, RRenderThruPortals): a ray from the camera straight down; when it meets an interior WMO group before the terrain, the building is drawn through its portals from that group and the terrain only inside the screen rectangles of portals into outdoor groups (none in view: no terrain). Done (`web/wmo/wmo_portals.js`, models v10 with portals in the WMO GLBs, the MOGP portal fields fixed): the terrain (fine, WDL, terrain liquid) has its own layer; inside an interior group the frame is the sky, then the terrain cut to the portal rectangles (scissor), then everything else. Two editor additions for the flying camera, which the client's camera never needed: a group is outdoor with 0x08 or 0x40 (`flags & 0x48`, the client's lighting test; with 0x08 alone the terrain around Stormwind vanished when flying over it), and with the terrain first the camera still counts as inside when it is within the box of the interior group whose floor lies below it and either that building's interior roof is right above or the floor lies at most 6 yards under the terrain. A scan of Orgrimmar (2 601 points 1.5 yards above the ground, 4 yards apart) leaves no point where terrain covers an interior floor while the camera counts as outside; Ironforge, Undercity, Stormwind and the Goldshire inn look as before, and through the inn's door the terrain still shows. Not limited to the rectangles yet (the client limits them too): the outside's WMOs, doodads and spawns. Cost in Waterfox: locating the camera 0.03 ms in Stormwind, 0.26 ms in the Cleft (the terrain is tested only in the chunk under the camera); inside, the extra passes cost about 0.8 ms of CPU and halve the triangles. Flight: median 3.58 ms, p99 19.9 ms, worst 31.1 ms.
         - Same place, other questions: the pink and purple fire is the data (`MediumBrazierPurple01`, `SmallBrazierPurple01`: emitter colours 255, 0, 234 to 253, 235, 255, `FlameLickSmallMagicBlue`, additive as blend mode 1, plus an additive `purple_glow` layer). The dark grey overhang with purple torn shapes is WMO geometry, an awning whose cloth edges are cut by its texture's alpha, in an interior group lit as the client lights interiors (texture x (MOCV x 2 + ambient)).
         - Duskwood spider web, `#x=-10275.6&y=519.3&z=42.5&facing=4.46&pitch=0.06`: fixed before 3.6. The web (geoset 2 of `duskwoodtreecanopy02`, alpha blend, double-sided) drew as a solid sheet in Firefox-based browsers because the worker's decode lost the texture's alpha there (see Supported browsers); the lantern-glow rectangles had the same cause. Lock-axis billboards were not involved.

   **Defaults for look and motion (decided after 3.5).** The look is always as in the game by default: the client's real liquid textures, fire and smoke as particles, everything drawn. Motion is off by default: "animation" means all motion (NPC and GO animations, NPC movement, liquid texture animation and scrolling, texture animations, particle motion), and a still frame is shown until the play key starts it. Playing a single object comes with the selection and editing step.
   Tasks when step 3 is done:
   - The stats box (`render.stats_box`) defaults to off (done early, after 3.5, migration 011); `render.stats_toggle_key` (I) shows and hides it on the page, and it shows the camera position as a link fragment (`#x=...&pitch=...`).

   8. NPC movement (step 3.8, decided 2026-11-14 after the movement report; before the rest of 3.6):
      - What alpha-core moves (read only, `app/spawns/creatures/movement.py`): `spawns_creatures.movement_type` 0 idle, 1 wander within `wander_distance` yards of the spawn, 2 waypoints; a type-2 spawn's path is `creature_movement` by spawn id, else `creature_movement_template` by entry, else `creature_movement_special` by entry (`CreatureMovementHolder.get_waypoints_for_creature`), walked in point order from the point nearest the spawn, round and round, waiting `waittime` ms at a point and turning to its orientation when one is set (not 0 or 100) and it waits; walking speed is the server's 2.5 yards a second for every creature (7.0 with the always-run flag; the template's speeds are never read); wanderers walk to random points in their circle, 0-8 moves in a row, then rest 4-10 s; `creature_groups` members follow their leader at a distance and angle. The 0.5.3 client moves a unit along the server's straight path and lets collision keep it on the terrain or a WMO floor (`Movement.cpp`), playing Walk while it moves.
      - 3.8a Paths shown (done): `render.paths_key` (O) shows and hides, for the NPCs within `render.paths_radius` (150 yards), every waypoint path as a line through its points (closed for type 2, which walks it round and round), a dot per point, the point numbers and waits within `render.paths_label_radius` (60 yards; points on one spot share a label, "5 / 15"), a dashed line from the spawn to the point it starts at, one colour per NPC; a spawn's own path when it does not walk by itself (502 such paths; only server scripts walk them) dimmed, hidden with `render.paths_show_script` off; a wander circle on the ground (sampled from the terrain under it, at the spawn's height where that is far from the ground, inside a building); a thin line from each formation member to its leader. Data per tile from `GET /api/movement/<map>/<row>_<col>` (about 45 ms), fetched only while the view is on. `web/paths/path_view.js` merges each tile's lines and dots into at most six draw calls and rebuilds them only when the shown NPCs change (checked 5 times a second); an NPC's drawing is hidden while portal culling hides its creature, and with it when it is ignored. Labels are sprites (one draw call each, only near the camera). Cost at a Goldshire farm (Waterfox): +30 draw calls, the update at most 0.16 ms.
      - 3.8b NPCs walk while playing (done): a walker's place is a pure function of the play clock's seconds and its route (`web/movement/npc_routes.js`): a waypoint route is one leg from the spawn to its nearest point, then a closed cycle of legs (walk, then the point's wait, facing the point's orientation when it has one and waits, else the way it came), searched by time; a wanderer's legs are drawn from a generator seeded per spawn by alpha-core's rules (rest 4-10 s, 0-8 moves to uniform random points in the circle, rest 4-10 s) and kept once drawn, so the same second always gives the same place. Nothing steps from frame to frame: an NPC coming into view stands where its route has taken it, and stopping play leaves everyone where they are. `web/movement/npc_walkers.js` places every walker whose model instance exists; within `render.play_radius` it also stands on the floor (`PortalView.floorAt`: from 1.5 yards above the route's height down to 6 below, so the terrain over Undercity or a span over the walker is never seen; a WMO floor, indoor or outdoor, before the terrain when it is higher or within 1.5 yards of the route's height, as the client's collision keeps a unit on what it walks on; a floor under a liquid gives the liquid's surface; cached per yard, cleared when buildings change, a lookup at most every other frame within 0.5 ms because one costs about 0.8 ms in Stormwind; the route's own height until then) and plays Walk (Run for the always-run flag) while moving and Stand while waiting. The bones texture now has a block of rows per motion (stand, walk, run) per phase clock, plus the still row; an instance's row is its motion's block at its phase clock (`model_streamer.js` rowOf, set in place by setMotion), and only posed rows are uploaded. Walk and Run play at speed / (the sequence's move speed x the model's scale), the client's `DetermineWalkRunTimeScale` (models v17 keep each sequence's move speed). A walker is linked to its WMO group again after every yard, so portal culling follows it through doors (checked on a Goldshire route into a building: hidden from outside while in, shown again once out; this found and fixed a bug where an instance whose link was cleared stayed hidden). Worn items follow the host's current matrix and row. Instanced-mesh bounds are refreshed for moved instances. Cost (Waterfox, CPU per frame, median): Goldshire 2.1 standing, 6.0 playing without walkers, 5.7-6.2 with them; Stormwind trade district 5.8 standing, 8.4 playing without walkers, 10.0 with them; the walkers' own update 0.28 ms (Goldshire, 256 placed, about 22 walking) and 0.45 ms (Stormwind). Most of the playing cost is posing skeletons (the evaluation of JSON tracks), for the rest of 3.6 (binary tracks). NPCs drawn as markers stay at their spawns.
      - 3.8b floor check (done): every walker near the camera was sampled along its route. Undercity (22 walkers, 2 977 samples): nobody rises to the terrain above the city; 1 382 of 1 399 samples with something above stay within a yard of the route. The Cleft of Shadow (4 walkers): the terrain lies 1-1.4 yards above the floor at two spots of c1903's route, where "the higher surface" put it on the terrain; a WMO floor near the route's height now wins. Stormwind: 1 909 spots with a floor under a deck or span (a 5-yard grid over the city): from the lower floor 1 908 stay on it (the miss: a span 2.5 yards up), from the deck 1 905 stay on the deck (4 have a liquid surface just above it); guards walk the floor of the gate tunnel under the wall. Undercity's Hepzibah Sedgewick crosses the slime canal at its surface while the floor found was the canal bed 4 yards down: a floor under a liquid now gives the liquid's surface (`CameraLiquid.surfaceOver`). Where no floor lies in the window the route's height is kept (Stormwind's c79792 walks through a house whose 0.5.3 floor is 19 yards above its route; Orgrimmar's c7941 on the ramps of the zeppelin tower). A lookup costs about 0.33 ms in Undercity.
      - 3.8c formation members follow their leader (done). alpha-core (`CreatureGroupsHolder`, `CreatureGroupManager`, `GroupMovement.py`): a spawn's group is the `creature_groups` row with it as member, else the first row with it as leader; a group whose rows' flags together have 0x1 (OPTION_FORMATION_MOVE) moves in formation, and then every member's movement is the group's, overriding wander and waypoints: the leader walks its path (by spawn id, entry or special, whatever its movement type; none: it stands) and each member keeps `dist` yards from it at `angle` from its facing (degrees when above 2 pi), stepping towards that slot every update. 230 groups move in formation (1 347 rows); their leaders: 155 type 2 with a path, 37 of type 0 or 1 that walk a path only because they lead (shown dimmed in 3.8a, now drawn as walked), 38 without a path that stand; 480 members follow (311 of type 0, 94 that no longer wander, 75 of type 2 whose own paths are now drawn dimmed). The API marks each formation link (`moves`, the leader's facing, whether it walks, its always-run flag) and leaves members and leaders out of the wanderers (`app/spawns/creatures/movement.py`: `groups_of`). A member's place is again a pure function of the clock (`FormationRoute` in `web/movement/npc_routes.js`): its slot from the leader's route (`turnAt` gives the leader's facing, the one before and when it changed), first a walk from its spawn into the slot, and when the leader turns a straight walk from the old slot to the new one at the leader's speed, so nothing jumps (a Node check: at most twice the walking step per 20 ms, while crossing as the leader walks on). Members use the leader's motion and speed; one waits until its leader's tile is loaded. Checked in Waterfox: Princess and her two piglets at the Brackwell pumpkin patch (one each side), Christina and her children along a Stormwind canal (13 members in that view); the walkers' update in Stormwind 0.66 ms (was 0.45: more walkers and floor lookups).
      - 3.8d stand and emote states, Stand variations (done). alpha-core keeps a spawn's stand state and emote state only in `creature_addon` (no template field) and sends them when the creature is created (`UNIT_FIELD_BYTES_1`'s stand-state byte, `UNIT_EMOTE_STATE`); the app now sends `stand_state` and the emote state resolved as the client plays it (`app/spawns/routes.py` emote_document: Emotes.dbc joined with EmoteAnims, lookups v5 `emotes.json`; not in Emotes.dbc, EmoteFlags 0x2 or no animation: nothing played, `problem` says which). The client's rules (`Unit_C.cpp` s_standStateAnims, ChooseAnimation, PlayEmoteAnimation, GetEmoteAnimation): sitting plays SitGround, sleeping Sleep, the chair states SitChairLow/Med/High, dead Death held at its end, kneeling KneelLoop (2, sitting on a chair, shows standing); an emote state plays its animation and again whenever it ends, over the stand state except on a sleeping unit; animations are found by the first word of a sequence's name, case aside. A standing NPC with a state gets its own rows in its model's bones texture (`mdx/mdx_model.js` stateRow: per state one row per phase clock after the still row; the texture grows), posed at the state's frozen pose as soon as they are made, playing or not (`ModelStreamer.poseStates`, 0.03 ms a frame in Stormwind), so the injured guards and Thuros Lightfingers sit even when frozen; while walking a unit plays Walk or Run and its state again when it stops. Stand variations while playing, by the client's pick (`mdx_tracks.js` StandSchedule; Engine `Anim/Interface.cpp` SetSeqFrequencies, `Anim/Transform.cpp` PickRandomSequence, RandomInRange, SetSequence; `Unit_C.cpp` OnPickNextStandHandler): the primary (the shortest name) always gets an equal share of what the given frequencies leave of 32767, a variation its own frequency x 32767 or that share; a sequence plays 1 + its replay count (low + (rand() >> 2) % (high - low)) times, then the next pick. Models v18 keep each sequence's frequency and replay range. Checked in Node (Boar: 84.2 / 5.3 / 10.5 %, Human Var 3 with replay 3-10 plays 4-10 times) and in Waterfox (Goldshire: wolves, deer, horses, children, men and women all switch variations). Counts (non-ignored spawns): 192 get a state (Sleep 94, KneelLoop 41, SitGround 21, ReadyUnarmed 13, Death 9, UseStandingLoop 8, EmoteDance 2, Stun, EmoteShout, EmoteSalute and EmoteWave 1 each); 14 keep standing because their model lacks the animation (noted `animation_missing`: three kobolds' EmoteWork, children, centaurs and a dryad asleep, ...); 433 emote states are not in 0.5.3's Emotes.dbc and one has flag 0x2, ignored as the client does and noted `emote_not_played`. Goldshire itself has none (no one sits at the inn's tables in alpha-core's data); the nearest are two Thuros Lightfingers sitting (one walks a path and sits at its stops), then the Stormwind Stockade's injured guards. Transitions (SitGroundDown, KneelStart, ...) and blending between sequences are not done.
   9. The sky (step 3.9, after step 3 was complete; done). As the 0.5.3 client (`WoW/Common/DayNight.cpp`; drawn in `WorldClient/MapRender.cpp`, loaded in `MapLoad.cpp`), owned by `web/lights/sky.js` with its tables in `web/lights/day_night.js`:
      - Before the world: the dome (`sky_dome.js`; new: the dawn and dusk darkening, the dark table x the light's `highlightSky`, bands moving towards band 1 on the sun's side and towards the zenith colour on the far side by the fade table over the azimuth), the stars (`sky_stars.js`: `Environments\Stars\Stars.mdx`, alpha the star table x 254 + 1, drawn above 1: full 00:00-03:00, gone by 04:30, back from 22:30; static, 0.5.3 stars do not twinkle), the sun, the moon and the second moon (`sky_bodies.js`: `sunCenter.blp`, `moon.blp`, `moon02.blp`, squares facing the camera 12 yards away, tinted with light band 9, cut at the horizon and faded just above it) and the clouds (`sky_clouds.js`: the client's value noise, 128 x 128, four octaves, density from the light's second sky value, the fixed sharpness curve, lit like a bump map from the sun or the moon with bands 10-12, on a cap that fades into the fog colour from 4.2 to 8.3 yards out). After the world: the sun's and the moon's glare (`sunGlare.blp`, `moonGlare.blp`, additive), growing and brightening as the camera looks towards the body, dimmed by the clouds in front of it and hidden when terrain, a building or a doodad lies between (`web/renderer/line_of_sight.js`, as the client's `CWorld::Intersect` with terrain, map-object collision and doodad flags).
      - Positions follow the time of day (`.time`, `render.time_of_day`): sunrise 05:30, sunset 21:30, moonrise 22:00, moonset 04:00; the sun and the moon stand at a fixed bearing of 45 degrees (north-west) and only rise and sink (the sun 85 degrees at noon, 25 at 18:00, visible from about 06:20 to 20:25; the moon 55 degrees at midnight), the second moon at 135-165 degrees on a 1.7-day cycle (`render.sky_day`). The light's direction is unchanged: it was already the client's `SetDirection` (from the north-west, 37 degrees at 00 and 12, 20 at 06 and 18; checked to follow `.time`). The light state now also carries the cloud colours (bands 9-13), the cloud density and the darkness, blended across area lights as `ScaleOutputs` does.
      - What moves by itself moves only on the play key: the clouds step their noise every 0.4 s of the play clock (frozen: step 0), the glare eases at one per second only while playing. Settings, live, on by default: `render.sky_sun`, `render.sky_moons`, `render.sky_stars`, `render.sky_clouds`, `render.sky_glare`, `render.sky_day` (0). Under water the client draws no sky; the glare stays.
      - Not done, as in 0.5.3: weather (no rain or snow in 0.5.3) and the storm variant of `lights.lit`: the client reads it but never uses it (area lights pass a storm share of 0, and the global light's `stormPercentage` is never written).
      - Cost (Waterfox): the sky's per-frame work 0.04 ms (median); a cloud relight 0.3 ms when the light changes; the line of sight 0.4-2 ms every 16 frames (the terrain is stepped only where the ray is below its tile's highest point). Flight (three runs): p99 15.8-16.3 ms, worst 26-29 ms. Shots at 06, 12, 18 and 00: `build/bench/skyshots.sh`.
      - The sun had a visible rim (after 3.9): the bodies' size factor billbRescale used our camera's near clip (1 yard) instead of the client's 0.111, so the sun, the moons and the glare were 26 % too large, and their textures had generated mipmaps where the client samples level 0 with bilinear filtering (`GxTex_Linear`). Both now as the client. The thin yellow edge that remains is in `sunCenter.blp` itself (yellow where its alpha fades, white inside).
   10. The rest of step 3 (decided 2026-11-15), in this order; after these step 3 is finished:
      1. NPCs and game objects lit by the interior light inside buildings (done): as the client lights a unit or game object linked into the map (`MapEntity.cpp` LinkEntityToMapObj, CMapEntity::QueryLightmap; `MapObjGroup.cpp` QueryLightmap; `MapDoodadDef.cpp` AdjustLightmap and CMapStaticEntity::SelectLights). The link it already had for portal culling (the floor below it, before the terrain; a group with 0x08 or 0x40 lights as outside) now also gives the floor triangle's light-map coordinates (TEXCOORD_1, MOLV) and its light map; `web/lights/entity_light.js` reads the texel there as the client does (snapped to 1/256, blended in RGB 5:6:5 with the next texel right and down by the client's own weights, which run from the next texel to the snapped one; each channel at least 24) and adjusts it (direct colour brightened until its largest channel is 168, ambient darkened until it is 96). Lit as ambient + direct x N.L from the fixed interior direction, no sun; the work light shows the plain texture as for doodads. `instanceLight.a` = 2 carries both colours (direct + 256 x ambient per channel), shared by models and particles (`INSTANCE_LIGHT_GLSL`). Worn items take their creature's light, as the client lights the attached models with their host. Light maps are fetched per WMO group when a unit first stands on them (48 kept). Goldshire inn: 54 of 138 drawn spawn instances lit inside; the NPCs went from the pale noon sun to the room's warm light (`build/bench/innshots.sh`). Not done, moved to Future steps (decided 2026-11-15): the group's point lights, the darker sun for units in terrain shadow outside, and the interior fog. Cost: none measurable; the light is worked out only when a unit is linked. Waterfox flight with it p99 16.98 and 16.94 ms (worst 25.2, 27.4), the commit before it on the same day p99 17.12 ms (worst 35.4): the machine ran about 1 ms slower than at 3.9.
      2. Game object displays that are WMOs, mounts, and display transparency (done):
         - Display transparency (`f63d942`): CreatureDisplayInfo's model alpha (27 displays below 255; 111 spawns, the cursed sailors and marines at the Wetlands wrecks at 125-128) multiplies every geoset's alpha, and opaque or alpha-keyed layers blend while it is below 255, as the client's `ModelSetVertexAlpha` (`Engine/Source/Model/ModelMisc.cpp` GeosetSetVertexAlpha, `Unit_C.cpp` UpdateUnitAlpha). Worn items take it too (the client sets the linked models' alpha).
         - Mounts (`d83020b`): a spawn's mount is the template's `mount_display_id`, or the addon's when that is above 0 (alpha-core `CreatureManager.py`); alpha-core mounts only on a display 0.5.3 has, so a missing one is noted (`mount_not_shown`) and the NPC stands alone. 23 spawns are mounted, 18 on displays 0.5.3 has. As the client (`Unit_C.cpp` CreateUnitMount, GetMountModel): the mount's model becomes the unit's model at its place and facing, at scale 1 (GetMountScale), and it stands, walks (a mounted walker's mount plays Walk) and holds the unit's stand state; the creature is linked at the mount's attachment 0 (ATTACH_MOUNTMAIN) at its own scale and plays Mount, its worn items on it, and everything is lit as the mount. Checked on General Marcus Jonathan (Stormwind), Mountaineer Pebblebitty and Flint (a walker, while playing) and Executor Zygand. Waterfox flight after all three: p99 16.04 ms, worst 26 ms.
         - Game objects whose display is a WMO (`414a9d2`): placed as the client places them (`CWorld::ObjectCreate`, `CMap::CreateMapObjDef`): a map object at the spawn turned by its facing (`GAMEOBJECT_FACING`, the spawn's orientation, now in the game object document) around the up axis, at scale 1 (the template's size is not used) with doodad set 0, drawn, culled, linked and lit by the WMO streamer like the map's own buildings; its box is fitted from its groups once placed. No alpha-core spawn uses any of the seven displays (a moonwell, a ship, Stormwind, two towers, a mine room, a test house; eight unused templates), so it was checked by placing a moonwell and a guard tower in the page.
      3. NPCs drawn as markers walk too, and walkers in liquid swim (the swim sequence at the client's swim depth).
      4. Geoset alpha and colour animation while playing (frozen at the still pose today).

### Speed before memory (guideline for step 3)

Fast and without stalls always comes before low memory use:

- Loaded tiles, models and textures are cached and not loaded again when the camera turns back.
- Preload earlier and more, release late: nothing leaves the GPU until GPU memory passes `streaming.memory_budget_mb` (live, default 3 072 MB), and then what is farthest away and least recently used goes first (`web/streaming/residency.js`). Only loads that have not finished are dropped by distance.
- New objects reach the GPU a slice per frame before they are shown (`web/renderer/gpu_uploader.js`), and decoding, merging and mip chains are made in the Web Workers.
- Measure frame time and the longest frame while moving, not only standing still (the flight in `bench.sh`).

### Performance in step 3

The same measurement after every substep, so it shows what buildings, doodads and NPCs cost. Headless Chromium on the host (AMD RX 580 through ANGLE/Vulkan), 1600 × 900, `render.fps_cap = 0`, without vsync and frame cap, after 15 seconds when the load queue is empty. Frame time is the time between frames, CPU the time in the frame loop, GPU `EXT_disjoint_timer_query_webgl2` around the rendering. The views: *start* is `world.start_*` in Goldshire, *mark* is `/#x=-9520&y=60&z=90&facing=0.6&pitch=-0.18`; each with fog and in work mode (without fog, WDL out to 3 000 yards).

| Substep | View | Frame time | CPU | GPU | Draw calls | Triangles | GPU memory |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 3.1 | start, fog | 0.72 ms (1 391 fps) | 0.62 ms | 0.51 ms | 12 | 278 766 | 109 MB |
| 3.1 | start, work mode | 0.87 ms (1 147 fps) | 0.80 ms | 0.64 ms | 43 | 314 478 | 109 MB |
| 3.1 | mark, fog | 0.87 ms (1 150 fps) | 0.73 ms | 0.64 ms | 14 | 408 024 | 108 MB |
| 3.1 | mark, work mode | 1.05 ms (956 fps) | 0.95 ms | 0.80 ms | 48 | 447 152 | 108 MB |
| 3.2 | start, fog | 0.71 ms (1 404 fps) | 0.56 ms | 0.50 ms | 12 | 278 766 | 109 MB |
| 3.2 | start, work mode | 0.83 ms (1 202 fps) | 0.75 ms | 0.61 ms | 43 | 314 478 | 109 MB |
| 3.2 | mark, fog | 0.87 ms (1 153 fps) | 0.71 ms | 0.64 ms | 14 | 408 024 | 108 MB |
| 3.2 | mark, work mode | 1.06 ms (944 fps) | 0.95 ms | 0.81 ms | 48 | 447 152 | 108 MB |
| 3.3 | start, fog | 0.76 ms (1 312 fps) | 0.69 ms | 0.54 ms | 96 | 298 439 | 518 MB |
| 3.3 | start, work mode | 1.21 ms (823 fps) | 1.12 ms | 0.84 ms | 458 | 387 158 | 518 MB |
| 3.3 | ground, fog | 0.94 ms (1 071 fps) | 0.85 ms | 0.70 ms | 147 | 428 185 | 523 MB |
| 3.3 | ground, work mode | 1.11 ms (903 fps) | 1.03 ms | 0.85 ms | 214 | 471 426 | 523 MB |
| 3.3 | Stormwind gate, fog | 3.45 ms (291 fps) | 3.34 ms | 0.90 ms | 1 381 | 462 706 | 503 MB |
| 3.4 | start, fog | 1.07 ms (933 fps) | 1.00 ms | 0.92 ms | 319 | 490 043 | 704 MB |
| 3.4 | start, work mode | 1.38 ms (724 fps) | 1.31 ms | 1.19 ms | 681 | 578 762 | 704 MB |
| 3.4 | ground, fog | 1.26 ms (793 fps) | 1.19 ms | 1.13 ms | 373 | 629 758 | 711 MB |
| 3.4 | ground, work mode | 1.44 ms (695 fps) | 1.36 ms | 1.26 ms | 440 | 672 999 | 711 MB |
| 3.4 | Stormwind gate, fog | 3.34 ms | 3.24 ms | 1.16 ms | 1 681 | 677 451 | 696 MB |
| 3.4 | Stormwind trade district, fog | 3.82 ms | 3.73 ms | 1.07 ms | 1 805 | 914 161 | 682 MB |
| 3.5 | start, fog | 1.08 ms (930 fps) | 0.99 ms | 0.91 ms | 337 | 499 471 | 728 MB |
| 3.5 | start, work mode | 1.36 ms (732 fps) | 1.29 ms | 1.22 ms | 699 | 588 190 | 728 MB |
| 3.5 | ground, fog | 1.32 ms (759 fps) | 1.24 ms | 1.17 ms | 483 | 651 639 | 735 MB |
| 3.5 | ground, work mode | 1.45 ms (690 fps) | 1.36 ms | 1.30 ms | 550 | 694 880 | 735 MB |
| 3.5 | Stormwind gate, fog | 3.34 ms | 3.24 ms | 1.18 ms | 1 700 | 685 035 | 706 MB |
| 3.5 | Stormwind trade district, fog | 4.35 ms | 4.25 ms | 1.14 ms | 1 952 | 945 389 | 728 MB |
| 3.5, alpha fix, Chromium | start, fog | 1.18 ms | 1.10 ms | 0.93 ms | 338 | 499 471 | 728 MB |
| 3.5, alpha fix, Chromium | ground, work mode | 1.23 ms | 1.14 ms | 0.90 ms | 551 | 694 880 | 735 MB |
| 3.5, alpha fix, Waterfox | start, fog | 3.13 ms | 1.27 ms | – | 338 | 499 471 | 728 MB |
| 3.5, alpha fix, Waterfox | start, work mode | 3.50 ms | 2.66 ms | – | 700 | 588 190 | 728 MB |
| 3.5, alpha fix, Waterfox | ground, fog | 3.11 ms | 1.49 ms | – | 484 | 651 639 | 735 MB |
| 3.5, alpha fix, Waterfox | ground, work mode | 3.59 ms | 2.45 ms | – | 551 | 694 880 | 735 MB |

From 3.3 on, a flight is measured too (`bench.sh`): the camera flies 2.1 km in a straight line at 150 yards/s, 160 yards up, from Duskwood's edge over Goldshire into Stormwind, starting outside Stormwind's preload radius, so the city loads during the flight. Reported: median, 99th percentile and worst frame.

| Step | Flight | Median | p99 | Worst | Frames > 33 ms |
| --- | --- | --- | --- | --- | --- |
| 3.3, first version | 2.1 km, fog | 0.7 ms | 7.4 ms | 59 ms | 1-3 |
| 3.3, done | 2.1 km, fog | 0.6 ms | 6.3-7.3 ms | 17-71 ms | 0-1 (one first-draw stall in about half of the runs) |
| before 3.4, stall fixed | 2.1 km, fog | 0.6-0.7 ms | 5.6-6.3 ms | 12-18 ms | 0 (in 4 of 4 runs) |
| 3.4, with doodads | 2.1 km, fog | 0.3-0.4 ms | 6.4-6.7 ms | 36-42 ms | 1 (one frame at about 100 yards, outside the frame's own work; see below) |
| 3.5, with NPCs and GOs | 2.1 km, fog | 0.4 ms | 6.7 ms | 32.3 ms | 0 (the slowest frames are deep in Stormwind, at 2 060-2 120 yards) |
| 3.5, alpha fix, Chromium (3 runs) | 2.1 km, fog | 0.4-0.5 ms | 7.1-9.0 ms | 36-94 ms | 1-2 (the frame at about 110 yards in every run) |
| 3.5, alpha fix, Waterfox | 2.1 km, fog | 3.5 ms | 21.6 ms | 34.5 ms | 1 (72 frames over 16 ms, mostly in Stormwind) |
| 3.6, texture upload queue, Chromium (3 runs) | 2.1 km, fog | 0.4 ms | 6.7-7.3 ms | 27-34 ms | 0-1 (none at 100 yards) |
| 3.6, texture upload queue, Waterfox (2 runs) | 2.1 km, fog | 3.5-3.7 ms | 19.7-19.8 ms | 30-36 ms | 0-1 |
| 3.6, DXT textures, Waterfox (3 runs) | 2.1 km, fog | 3.4-3.5 ms | 19.2-20.6 ms | 30-33.5 ms | 0-1 (over 16 ms: nearly all in Stormwind) |
| 3.7.1, liquid textures, Waterfox (2 runs) | 2.1 km, fog | 3.6 ms | 21.1-22.1 ms | 34-39 ms | 1 |
| 3.7.2, particles on, Waterfox | 2.1 km, fog | 3.5 ms | 20.3 ms | 38 ms | 1 (57 frames over 16 ms) |
| 3.7.2, particles off, Waterfox (same session) | 2.1 km, fog | 3.4 ms | 24.7 ms | 51.6 ms | 1 (95 frames over 16 ms) |
| 3.6.1, binary animation tracks, Waterfox | 2.1 km, fog | 3.5 ms | 17.4 ms | 30.9 ms | 0 (45 frames over 16 ms, nearly all entering Stormwind; before: 19.9 ms p99, 28.9 ms worst) |
| 3.6.2, WMO batches per material, Waterfox (3 runs) | 2.1 km, fog | 3.3-3.5 ms | 16.1-17.1 ms | 28.6-32.2 ms | 0 (25-40 frames over 16 ms) |
| 3.6, one streaming budget per frame, Waterfox (3 runs) | 2.1 km, fog | 3.5-3.7 ms | 15.9-16.5 ms | 26.2-28.6 ms | 0 (25-30 frames over 16 ms) |
| 3.6.3, start-up preload, Waterfox (3 runs) | 2.1 km, fog | 3.4-3.6 ms | 15.0-15.7 ms | 26.9-30.8 ms | 0 (20-24 frames over 16 ms) |
| 3.6 end, Chromium (3 runs) | 2.1 km, fog | 0.4 ms | 5.0-5.5 ms | 21.1-21.9 ms | 0 (1-2 frames over 16 ms; one spike at about 150 yards) |

**Step 3.4 (doodads), what was found on the way.**

- three.js 0.186's `updateMatrixWorld` recurses into every child whatever `matrixWorldAutoUpdate` says; with Stormwind and its doodads that walk cost 10-34 ms per frame. The scene's walk is off (`scene.matrixWorldAutoUpdate = false`); placed objects compute their world matrix once, the sky its own each frame. Stormwind's CPU per frame fell from 5-6 to 3-4 ms.
- A liquid first coming into view compiled its program mid-flight (88 ms); every program the view uses (WMO, MDX, liquid, the texture pool's flush) is now drawn once at start-up.
- New geometry is spread over frames by `streaming.first_draw_mb` (live, 4 MB per frame): an object never drawn becomes visible when the frame's budget allows.
- Texture pool pages written ahead of use are sampled once per frame (`TexturePool.flush`), so ANGLE applies the queued uploads a frame's worth at a time.
- The doodad plan (which instances are drawn) walks a 64-yard grid near the camera, a slice per frame, and rewrites instance buffers a few models per frame.
- Left: one frame of 36-42 ms at about 100 yards into the flight in most runs; none of the frame's own steps take that long, so it is outside the frame's work (garbage collection or the browser's compositor). Inside Stormwind, the densest views reach about 25 ms frames during the flight (rendering about 10 ms plus a doodad slice); standing still there costs 3.2-3.7 ms of CPU, below the 8 ms at which merging per material would be proposed.

**The first-draw stall (fixed before 3.4).** What was measured and ruled out, in order:

- Geometry upload and VAO creation: 0.1-0.2 ms per first draw. Not the cause.
- Creating textures: 3-5 ms per new 256 x 256 texture, now and then 10-60 ms (ANGLE/Vulkan), while writing into an existing texture costs under 0.1 ms. Fixed with the TexturePool (`web/renderer/texture_pool.js`): model textures, light maps, terrain atlases and WDL minimaps are layers of texture arrays allocated a page at a time, with mip chains made in the worker. A page is allocated with its levels but without a `generateMipmap` pass.
- The scene's own `matrixAutoUpdate` forced three.js's matrix walk into every placed object each frame (10-14 ms with Stormwind in the scene). Fixed: the scene's matrix is fixed.
- Pre-drawing every new mesh into a 1 x 1 target (the uploader) then stalled 40-120 ms at about 200 yards in every flight, unchanged with a byte cap, a scissored draw in the main framebuffer or flushing written pages each frame. Without the pre-draw (meshes upload on their first visible draw, shader programs still warmed at start-up) the worst frame was 11-18 ms in every run. Pre-drawing is removed.

The GPU memory column now includes model textures (300 MB with Stormwind) and the terrain texture array allocated once for every terrain texture (128 MB).

The minimap (3.2) is drawn by the browser outside WebGL and so does not show in the GPU time; the frame time shows it costs nothing measurable.

## Deviations from the client

Every rule the editor uses that the 0.5.3 client does not have, and why. Plain gaps (something the client does that is not done yet) are listed with each step; this list is for rules of our own. Keep it updated whenever such a rule is added or removed.

| Rule | Where | Why |
| --- | --- | --- |
| A WMO group is outdoor with flag 0x08 **or 0x40** (`flags & 0x48`) when finding the camera's group, for the portals that lead outside and for the groups a building is walked from when seen from outside; the client tests 0x08 alone | `web/wmo/wmo_portals.js` | 0.5.3 marks most outdoor city parts with 0x40 only (Stormwind: 4 groups with 0x08, 93 with only 0x40; Orgrimmar's canyon). The client's camera stays near a player on the ground; ours flies, and with 0x08 alone all of Elwynn vanished when flying over Stormwind. 0x48 is the client's own test for exterior lighting |
| With the terrain below the camera before any WMO floor, the camera still counts as inside an interior group when it is within that group's box and either the same building's interior roof is right above it or the floor lies at most 6 yards under the terrain | `web/wmo/wmo_portals.js` | Orgrimmar's terrain runs 1-4 yards above the Cleft of Shadow's floor, under its roof and where it is open to the canyon. A player there walks on the WMO floor with the camera below that terrain, so the client never meets the case; our camera can be above it |
| A WMO doodad also counts as part of every group whose box holds its position, so it is drawn while such a group is reached (and it lies in that group's portal rectangle); the client links a doodad only to its MODR groups | `web/wmo/wmo_model.js`, `web/wmo/wmo_portals.js` | A data quirk: some doodads are listed under a room they do not hang in (the Goldshire inn's two hall chandeliers hang over the ground floor, where the walk from below never reaches the hall). We cannot confirm the client's visual result, and a visibly vanishing object reads as a bug. Decided 2026-11-13 |
| A walker swims by the client's own depth rule (liquid over its floor deeper than 0.75 x its collision box height), decided by the page from the route; a unit whose model has no collision box stays on the surface; a WMO floor within 1.5 yards of the route's height beats terrain above it | `web/movement/npc_walkers.js`, `web/wmo/wmo_portals.js` | In the client a remote NPC swims when the server's movement says so (only the local player applies the depth rule itself); alpha-core's routes carry no swim state, so the depth rule stands in for it. The route's height chooses between a WMO floor and terrain that runs just above it (the Cleft of Shadow) |
| Stand variations come from one schedule per display and phase clock, seeded by the display and the clock; NPCs of one display on one clock vary together | `web/mdx/mdx_model.js` standSchedule, `web/mdx/mdx_tracks.js` StandSchedule | The client draws from one shared rand() per unit as it goes; a seeded schedule makes the pose a pure function of the play clock, and posing a skeleton per NPC costs too much (instances share their model's bones rows, as for walking) |
| No blending between sequences (the client blends over each sequence's blend time, 150 ms by default) and no sit-down or stand-up transitions | `web/mdx/mdx_model.js` | Every row shows one sequence at one time; a state is shown as already reached |
| The second moon's place uses the game day `render.sky_day` (default 0) | `web/lights/day_night.js`, `web/lights/sky.js` | The client takes the day from the server's game time, so the second moon moves from day to day; fixed here so every load looks the same |
| The glare's opacity is set at once when frozen; the client's easing (one per second) only while playing | `web/lights/sky_bodies.js` | Our motion rule: nothing moves by itself until the play key |
| The cloud noise's value table comes from MSVC's `rand()` from its default seed 1; a frozen view shows noise step 0, and while playing the whole map is made at once each 0.4 s step | `web/lights/sky_clouds.js` | The client fills the table with `rand()` at start-up (whether its very first numbers go there is not known) and refreshes 32 rows every 0.1 s from game start; the clouds' shapes may differ while looking alike |
| The glare's line of sight is checked every 16 frames, the terrain by steps (2 yards, growing 4 % with distance) | `web/renderer/line_of_sight.js`, `web/lights/sky.js` | The client intersects the world every frame; a full ray against the terrain costs milliseconds here |
| A map without `lights.lit` has no clouds and no dome darkening | `web/lights/day_light.js` | The client fills that light with 0xFF bytes, which as floats are not numbers |
| A formation member stands exactly in its slot; it walks from its spawn into it when play starts, and straight across to its new slot when the leader turns | `web/movement/npc_routes.js` | alpha-core steps a member towards its slot every update with smoothing, a look-ahead, faster catching up when lagging and a teleport when far behind; that depends on update timing, while the walkers' place must be a pure function of the play clock (3.8b) |
| Fast water (`fast_a`, one Stormwind group) cycles its 16 frames on the 30-frame liquid clock | `web/liquid/liquid_material.js` | 0.5.3 ships 16 of the 30 frames the client asks for; what the client shows for the missing 17-30 is not known from its source, so the 16 repeat |
| WMO magma and slime: in a cell whose texture coordinate spans more than 2 repeats, the corners on the far side of the jump move by whole repeats to continue the gradient beside them | `libs/wmo/liquid.py` (models v15) | A data quirk: Ironforge's lava ring round the Great Forge stores u modulo 10 (0.26 beside 9.73), and another Ironforge flow and two Blackrock cells have painted outliers. The client interpolates straight across, so one column of cells squeezes about 10 repeats into a band of stripes (reported 2026-11-13). Every corner keeps its texel; 28 of the 0.5.3 client's cells change (6 in R_connect02, 14 in Ironforge group 127, 2+2 in Blackrock) |
| A game object's sequence is the one the client picks for its type and its spawn state, from the first frame on: the client would have played a fallback Open backwards (or a NonLooping Stand) once at load and then held it; here it is held from the start. `render.play_still_go_types` can freeze whole types | `web/mdx/mdx_tracks.js` (goSequence), `web/streaming/spawn_streamer.js` | The editor shows no state changes and has no load moment worth playing; holding the end result is what the client shows a moment after it loads. Decided by the user 2026-11-14 (follow the client exactly; override by type, default none) |
| A wanderer's moves come from a generator seeded per spawn, and every random point is taken | `web/movement/npc_routes.js` | alpha-core draws from the server's generator and drops points the map or navigation rejects. A fixed seed makes every load and every look at the same second show the same walk (decided by the user 2026-11-14); the editor has no navigation mesh to reject points with |
| Walking starts at the spawn when play first starts; every walker's place is a pure function of the play clock | `web/movement/npc_walkers.js` | alpha-core's NPCs walk from server start and only near players. An editor needs a repeatable picture and no drift (decided by the user 2026-11-14) |
| One walk and run rate per model (from its first walker's scale) | `web/mdx/mdx_model.js` moveRates | The client scales each unit's Walk by its own scale. Instances share a model's bones rows; models whose walkers differ in scale would need rows per scale. Instances of one display almost always share a scale |
| Motion is off by default: liquids show frame 1 of 30, particles are simulated a few seconds and then kept still, models stand still; the play key (3.7 part 4) starts it | liquids, particles, models | An editor shows a still that looks like the game; motion costs frames and distracts while placing things. Decided after 3.5 |
| Particles are simulated once per model in model space with a fixed seed per model and emitter, so every instance and every load looks the same | `web/particles/particle_simulation.js` | The client simulates every instance in world space with its own random seed. A shared, stable simulation costs one draw call per emitter for all instances and makes screenshots repeatable; the price: tilted models tilt their smoke |
| A spawn shows the template's first non-zero display, always | `app/spawns` | alpha-core picks one of up to four at random per spawn; an editor must look the same on every load (the others are listed) |
| Markers: a diamond for spawns without a drawn model (marker mode, far away, no model, loading), faint markers for invisible game objects (`render.show_invisible_objects`), optional markers for effect-only objects | `web/spawns`, `web/streaming/spawn_streamer.js` | The client draws nothing for these; in an editor every object must be findable |
| Ignored spawns are hidden, or shown dimmed (`spawns.show_ignored`) | `web/streaming/spawn_streamer.js` | alpha-core skips them; the editor can show them to edit them |
| The work light (`render.work_light`) and work mode without fog (`render.fog_enabled`) | renderer settings | Seeing everything plainly while editing; off by default except as chosen in the settings |
| A unit's light-map colour is read where the linking ray (from 1.5 yards above it) meets its floor, however far below; the client reads it on a separate segment from 2/3 yard above to 4/3 below the unit, and a unit higher over its floor keeps the light it had. The blend's next texel is limited to the 256 x 256 map, not to the triangle's own light-map rectangle | `web/wmo/wmo_portals.js` locateAt, `web/lights/entity_light.js` | Many spawns stand a little above or below their floor in the data, and an editor has no earlier light to keep; the light-map rectangles (MOLM) are not sent to the page |
| A unit's colours change at once when it walks in or out of a building; the client eases the ambient colour over half a second | `web/lights/entity_light.js` | Small, and the walker's place is a pure function of the play clock (3.8b); an eased colour would depend on the frames in between |
| An ignored game object whose display is a WMO is not placed; with `spawns.show_ignored` a marker stands for it | `web/streaming/spawn_streamer.js` | A building cannot be drawn dimmed like a model, and a full building that alpha-core never spawns would read as part of the world |
| `.time` overrides the time of day for the page only, and the time then stands still | `web/commands/time_commands.js` | PyPandariaEmu's command moves a running server clock; here all motion waits for the play key |

Approximations of the client's rules (not rules of our own) are noted where they are made: doodad light (`web/mdx/mdx_material.js`), the light of units inside buildings (`web/lights/entity_light.js`), weapons in the bind pose until 3.7b.

## Known risks

- **Several users at once (known item for multi-user use).** AlphaMapsEdit may be used by more than one person at a time. Clients need not be kept in step with each other, except when something is saved (step 4 and later: a save must reach, or at least warn, the others). Today the live settings are global: a change made in one browser reaches every open client through SSE (`app/settings`, `web/settings`), so one person's change of, say, fog or the time of day changes everyone's view; `.time` is per view (it overrides the time of day for that page only). Before several people use it, decide which settings are per user or per page and which stay shared.

- **Large WMOs (measured in 3.3).** Stormwind's GLB is 48 MB with 336 nodes. Loading it no longer stalls: the worker merges its batches per material and sends one buffer (receiving it took 26-28 ms as one object per primitive, now under 3 ms), the template and each instance are built in slices within `streaming.attach_budget_ms`, and every shader variant is compiled and used once at start-up (a first use mid-flight cost 39 ms). Splitting it per group was not needed.
- **Drawing Stormwind costs CPU.** Measured in 3.3 inside the gate: 1 381 draw calls and 3.3 ms of CPU in three.js per frame (GPU 0.9 ms). Since done: portal culling (3.7) and merging groups per material (3.6 item 2: 1 179 -> 682 calls inside the gate).
- **One remaining spike.** In every Waterfox flight one frame at about 250 yards takes about 30 ms (29-37 ms): an incremental major garbage collection in Firefox between frames (see 3.6). Producing less garbage while streaming would remove it.

## Future steps

Not planned now; nothing is done that closes the door on them. AlphaMapsEdit's focus (decided 2026-11-15) is placing NPCs and game objects, their paths, their animations and states, and linking quests to NPCs and game objects. Doodads, map files and model viewing are covered by another tool and are not goals here (the viewer for unplaced models is dropped).

For the editing steps:

- **Data issues report (step 4):** a list, and later a view, of data problems the renderer finds: route points far from any floor (Stormwind's c79792 walks through a house whose floor is 19 yards above its route), spawns below the ground, missing models, broken displays. Collected since 3.8c in `web/issues/data_issues.js` (in memory per page, each case once; `window.alphaMapsIssues()`): `route_without_floor`, `model_failed`, `emote_not_played`, `animation_missing` and `mount_not_shown` (5 spawns whose mount display 0.5.3 lacks) from the renderer, and from the extractor's `issues` step (`cache/issues/v1/issues.json`, read once per page) `wmo_never_placed` (78 of the client's 492 WMOs, among them Blackrock.wmo with the Molten Span, 76 groups; OilPlatform.wmo is unreadable) and `terrain_hole_without_building` (29 chunks: hole blocks no placed WMO's box covers within 2 yards, such as the Blackrock Mountain doorway in tile 45_34).
- **Playing a single object** (its animation, particles or movement) with the selection and editing step; until then the play key (3.7) starts all motion at once.
- **Waypoint routes on the map** (the 3D view has them since 3.8a; NPC movement is step 3.8).

Rendering, moved out of step 3 (2026-11-15):

- **Ground clutter:** the client's detail doodads within 100 yards (`WorldClient/DetailDoodad.cpp`; 3 747 `GroundEffectTexture` rows, 407 `GroundEffectDoodad` models such as Elwynn's flowers and grass).
- **Animated terrain layers** (lava and the like: the layer flag 0x40 with direction and speed, and 0x80 unlit) as the client's `MapChunkRender.cpp`.
- **Other particle kinds:** spline emitters (30), particles that are models or emitters (32), ribbons (`RIBB`, 95 models) and sorting by depth (flag 0x10000).
- **Axis-locked billboards** (bone flags 0x10, 0x20, 0x40; `Box67` in Elwynn's `LampPost` has 0x40) and billboards under billboarded parents.
- **Shiny water:** the client's optional specular water shader (`Shaders\Pixel\Ocean0.bls`, `CMap::EnableSpecularWater`), as a setting whose default is the client's.
- **River colour under water:** the client colours a river by its depth when the camera is in the liquid, and by the distance from the camera otherwise (`CChunkLiquid::RenderRiver0V`); only the second is done.
- **The water's depth colour:** the colour from shallow to deep (bands 14-17) by the water's depth, as the client's water texture.
- **Minimaps rendered by us for instances without one in the client.** Ten of eleven instance WMOs (among them Blackfathom, Gnomeregan, Scarlet Monastery, Uldaman, Wailing Caverns and Sunken Temple) have no minimap tiles. They can be rendered from above from the WMO geometry and textures, per group, in the same format as the client's WMO minimaps (128 yards per 256 px).
- **Sequence transitions and blending:** sitting down and standing up (SitGroundDown, KneelStart, ...) and the client's blend between sequences (150 ms by default).
- **Less garbage while streaming:** fewer objects made per frame when tiles, models and spawns arrive, so Firefox's major collections stay short (the last flight spike, see 3.6).
- **DXT terrain textures:** the terrain texture array is still RGBA.
- **Units: the rest of the client's light** (from step 3, item 1): a WMO group's point lights on the units in it (the client's cacheLightList, up to 7 per unit), the darker sun on units in terrain shadow outside (QueryShadow: direct light x 0.5), and the interior fog the client sets while the camera is in the same building.

## Decisions and open questions

### Decisions

| Question | Decision |
| --- | --- |
| UI for the minimap and 3D | The 3D view fills the page; a small square minimap in the upper right, `m` switches to full screen, `M` hides the small one (see Minimap). The camera: W/A/S/D, Q (or Space) up, E (or C) down (`camera.up_key`, `camera.down_key`) |
| Editing tools | Saved until the interface is in place |
| alpha-core's DBC database | 62 of the client's 109 DBC files exist, with exactly the same row counts. What is missing and needed (mainly `CreatureModelData`) is baked by the extractor into JSON. One owner in the app hides where lookups come from |
| Minimap tiles in 0.5.3 | Must be extracted and put together before they are rendered |
| Reuse from the Dashboard example | Camera speed, LOD, fog distance, spawn distances, marker or texture, and what is loaded (GOs, NPCs, doodads) became default settings (see Streaming) |
| Patterns from `pandaria_548_docker` | The directory structure and above all the Makefile are taken over |
| Reloading spawns | alpha-core has no support; the editor itself reloads as much as possible without a restart. Changes in the game still need a restart of alpha-core |
| Wheels for Python 3.15 | Exist for Flask, gunicorn, PyMySQL, numpy, Pillow, brotli, pytest, ruff and mypy (checked in step 1) |
| The terrain's size on disk | `.mesh` keeps the positions, and the originals stay beside `.gz` and `.br` (4.2 GB for the terrain). Disk space is no problem, and three.js raycasting against the terrain must work directly |
| Liquid | A substep of its own, 2.5b, right after the minimap pyramid: flat surfaces per kind first. 0.5.3 terrain has only river and ocean. From 3.7: the client's textures and rules; water and ocean are opaque, as the 0.5.3 client draws them (see-through water came in later clients; decided 2026-11-13) |
| Indexes for spawns | alpha-core's spawn tables have an index only on the map. The editor queries per map and filters x/y without an index; alpha-core's schema is not changed and no mirror table is created. If it becomes too slow, an in-memory grid per map in the spawn owner is proposed, only once measurements show the need. Measured against the real server (MariaDB 13.0, over the network): 24 ms per tile, 26 ms for 3×3 tiles, 100-120 ms for a whole continent, 64 tiles in 0.3 s with 8 parallel queries. No grid is needed |
| Texture format | 0.5.3 uses BLP2, not BLP1. Cache formats: PNG, and since 3.6 KTX2 with the DXT blocks as they are, straight to the GPU |
| Ignored spawns (`ignored = 1`) | Content that does not exist in 0.5.3. Hidden by default; a live setting shows them, drawn dimmed so they stand out as special |
| Spawns on maps missing from 0.5.3 | For example map 289. Logged and skipped |
| Humanoid NPCs | Drawn in step 3 with their baked texture from `textures\BakedNpcTextures\` on the base model for race and sex, not as markers: every humanoid display in use has such a texture. The four displays 1644, 1759, 1760 and 2962 lack their `CreatureDisplayInfoExtra` row and are reported as warnings |
| The 3D view's colour space | The client's: light, blending and fog are computed in the gamma space the `lights.lit` colours are made for. three.js colour management is off |
| The terrain's light (step 3.1) | As the client's `MapChunkRender.cpp`: texture × min(ambient + direct · N·L, 1), then the shadow map towards the shadow colour (ambient/3) with the light's shadow opacity, then linear fog. The textures repeat 8 times per chunk. The alpha and shadow maps are read from texel 0 to 62.5 per chunk, as the client's texture matrix; row and column 63 are never used |
| Fog and draw distance | The fog ends at the light's fog end or `render.view_distance`, whichever is nearer, and starts at the start scale times that; its colour is sky band 5. With fog everything is clipped at the fog's end, as the client's far clip. `render.fog_enabled = false` is the work mode: WDL is then drawn out to `render.wdl_distance`. Maps without `lights.lit` get white light and fog from `render.fog_color` |
| Time of day | `render.time_of_day` in hours, default 12. The light's direction follows the client's table (`SetDirection`) |
| The terrain's textures on the GPU | One shared texture array (256², starting with 64 layers, doubled when needed). The alpha maps (RGB) and the shadow map (A) are merged into one RGBA atlas per tile in the worker |
| Settings that need a restart | None at present; all are live. The `is_live` column and the "waiting for restart" mark exist for when it is needed |

### Still to answer

- [x] Are there wheels for Python 3.15 for every dependency? Yes, see Decisions.
