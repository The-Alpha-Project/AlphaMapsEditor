# extractor/

A CLI pipeline that bakes the game data into `cache/` before work begins (`make extract`).

- `main.py`: read top-down: read the settings, check the inputs, run the steps in order, write `manifest.json` last.
- `options.py`: `extract.workers` and `extract.png_compress_level` from the settings database; `--workers` and `--png-level` take precedence (`make extract EXTRACT_ARGS="--workers 8"`).
- `steps/`: one step per file: `textures.py` (BLP2 → PNG), `gpu_textures.py` (BLP2 → KTX2: DXT blocks as they are, palette images as RGBA8), `terrain.py` (WDT tiles → mesh, alpha and shadow atlases, height map), `minimap.py` (minimap tiles → a PNG tile pyramid per map), `liquid.py` (MCLQ → liquid surfaces per kind), `models.py` (WMO and MDX → GLB), `placements.py` (MDDF/MODF → a manifest per tile), `lookups.py` (display ids → models and textures, emotes → animations), `wmo_minimaps.py` (WMO minimap tiles → one image per group), `wdl.py` (WDL → a coarse GLB per tile), `lights.py` (lights.lit → light and fog as JSON) and `issues.py` (data problems in the game files: WMOs never placed, terrain holes with no building over them).
- `models/`: model → GLB conversion: `paths.py` (paths and texture URIs), `wmo.py` and `mdx.py`.
- `humanoid.py`: which geosets and which hair texture a humanoid display shows (a port of the client's logic).
- `items.py`: the helmet, shoulder and weapon models a display or an NPC wears.
- `maps.py`: the maps in Map.dbc that have a WDT; terrain and minimap name their directories after them.
- `pool.py`: runs a step's tasks in parallel processes, with one `GameData` per process.
- `state.py`: incremental runs: a step redoes only files whose source archive, step version or parameters changed.
- `output.py`: atomic writing and pre-compression (.gz and .br) of everything but PNG; brotli quality 11 up to 256 KB, 9 above.
- `manifest.py`: `cache/manifest.json`.

The game data is mounted read-only at `/data/wow` from `WOW_DATA_PATH` in `.env`.

A source file that cannot be decoded is logged, skipped and listed under `skipped` in the manifest.
It is kept in the step's `.state.json` with the sha256 of its bytes and not tried again until they change.
Things that do not stop a step but are worth a look (for example textures a tile names that the client
lacks) are listed under `warnings`. Every other error stops the run, and then no manifest is written.

**Does not live here:** format reading (in `libs/`) and Flask.
