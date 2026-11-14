# libs/

Shared libraries for the game's file formats (0.5.3), used by both the extractor and the app.

Rule: a library takes `bytes` (or, for large files such as a WDT, something with
`size` and `read(offset, length)`) and returns plain data (dataclasses, lists,
numpy arrays). It knows nothing of Flask, the database or the project's paths.

| Directory | Format |
| --- | --- |
| `mpq/` | MPQ v0 archives and `GameData`, the owner that finds a file whatever archive it is in |
| `dbc/` | WDBC, and typed rows for the tables the editor reads (`tables.py`) |
| `blp/` | BLP2 textures; `levels.py` gives a BLP's own mip levels in a GPU format |
| `ktx2/` | KTX2 files (writer and reader) for the GPU-ready textures |
| `wdt/` | The alpha WDT with embedded ADT/MCNK; `geometry.py` knows where the terrain's points lie in the world |
| `minimap/` | `md5translate.txt`: which hashed BLP is which minimap tile |
| `terrain/` | The project's own terrain formats in `cache/`: mesh, height map, alpha and shadow atlases, layout, liquid surfaces |
| `lit/` | `lights.lit`: light, fog and sky over the day, with the client's interpolation |
| `wdl/` | WDL: the coarse height map (`MARE`) and the mesh with skirts for far terrain |
| `wmo/` | WMO v14: root (`MOMO`) and groups (`MOGP`, each batch with its vertex base from the header tables); light maps (`lightmaps.py`: MOLV, MOLD); liquids; portals; undecoded chunks are kept in `raw` |
| `mdx/` | MDX models (VERS 1300): geometry, materials and textures, nodes and bones, animation tracks and sequences (`tracks.py`), geoset animations, texture animations, particle emitters, attachment points (`attachments.py`: ATCH, PIVT, in the bind pose) |
| `gltf/` | The GLB writer (`builder.py`), the container (`glb.py`) and the game → glTF axis change (`axes.py`); validated with `make validate-gltf` |

Built in step 2 and tested against real 0.5.3 files (`tests/libs/`).

`GameData` takes the data directory as an argument; the library does not know where it is mounted.

**Does not live here:** file paths, database queries, HTTP.
