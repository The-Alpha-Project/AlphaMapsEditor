# web/

The client's HTML, CSS and JavaScript (ES modules, no build step). Served by nginx.
three.js and Leaflet are pinned in `tools/web-vendor/package-lock.json` and copied to `web/vendor/`
by `make vendor` (run by `make up`); `index.html` finds them through an import map. No CDN.

Read top-down from `main.js`. Every responsibility has one owner:

| Directory/file | Responsibility |
| --- | --- |
| `main.js` | Entry point: builds the parts, wires events, starts the 3D view once the settings are there. The address can give the camera's start: `/#map=0&x=…&y=…&z=…&facing=…&pitch=…` |
| `events/` | One `EventSource` for the whole page; passes events on by topic (settings, status). |
| `settings/` | `LiveSettings` (the client's copy of the settings) and the settings table, with its filter box (the search owner's language, matched by the server). |
| `status/` | The status panel. |
| `renderer/world_view.js` | The 3D view: renderer, scene and frame loop (camera → minimap → light → uniforms → streaming → sky → rendering → stats). |
| `renderer/coordinates.js` | World axes ↔ three.js axes, tiles and distances (the same numbers as `libs/wdt/geometry.py`). |
| `renderer/map_catalog.js` | What the cache has: the manifest's paths, the maps' tiles and lights. |
| `renderer/scene_uniforms.js` | Light and fog values every material shares, and the fog's GLSL. |
| `renderer/start_preload.js` | The start-up preload (`streaming.startup_preload`, off by default): the area around the camera, within `streaming.preload_radius` when set, is loaded and drawn once behind a progress bar with Skip (or Esc). |
| `renderer/texture_pool.js` | Textures as layers of texture-array pages (creating a texture costs 3-60 ms under ANGLE/Vulkan). |
| `renderer/first_draw_budget.js` | How much new geometry may reach the GPU per frame. |
| `renderer/gpu_uploader.js` | Draws every shader program variant once at start-up (new meshes are not pre-drawn: that stalled, see the file). |
| `camera/` | The fly camera and its keys; `address.js`: the camera position in the page address (read at start, written after a teleport); `ground_teleport.js`: to an x, y on the floor there (the full-screen minimap's right-click). |
| `lights/` | `lights.lit` evaluated at the camera and the time of day (the client's rules), and the sky dome. |
| `terrain/` | Fine tile, WDL tile, the terrain shader and the shared texture array. |
| `liquid/` | Liquid materials, and the camera's liquid (the under-water look; surfaces for walkers). |
| `streaming/` | Load queues and the streamers: `terrain_streamer.js`; `wmo_streamer.js` (WMO placements, models, instances, group culling); `placement_store.js` and `doodad_streamer.js` (tile placements, once by `unique_id`; doodads fed to a `ModelStreamer`); `model_streamer.js` (instanced model variants for doodads and spawns: one InstancedMesh per part, planned on a grid a slice per frame); `spawn_store.js` and `spawn_streamer.js` (NPC and GO spawns per tile from the app; models with worn items at attachment points, markers where no model is drawn); `streaming_budget.js` (one streaming budget per frame shared by all streamers); `residency.js` (the GPU memory budget: nothing is released before it is reached, then farthest and least recently used first); `load_failures.js` (failed loads with their file, shown in the stats box). |
| `workers/` | Web Workers that fetch and decode; the main thread only uploads to the GPU. Model GLBs are merged per material in the worker and sent as one buffer; MDX models are posed there; texture mip chains are made there too. `ram_tier.js`: decoded tiles, models and textures kept in the tab's memory (`streaming.ram_budget_mb`), least recently used out first. |
| `models/` | Model textures shared by all models (`model_textures.js`, layers of the texture pool), the merged-mesh table layout and packed geometry (`mesh_table.js`, `packed_geometry.js`), the texture size classes (`texture_sizes.js`). |
| `wmo/` | WMO models (template and instances, built in slices; groups merged per material into batches) and their material (exterior lit by the sun, interior texture x light map, work light); `wmo_portals.js`: portal culling and floors. |
| `mdx/` | MDX models (doodads, NPCs, GOs, worn items) and their instanced material; posing (`mdx_pose.js`) and animation tracks, sequences, Stand variations and stand or emote states (`mdx_tracks.js`); a model variant carries a display's replaceable textures and geosets. |
| `particles/` | Particle emitters: simulation and material. |
| `animation/play_clock.js` | The one clock for all motion (the play key). |
| `movement/` | NPC movement while playing: the movement data per tile, routes (waypoints, wandering, formations) and the walkers. |
| `paths/path_view.js` | NPC paths, wander circles and formation links (O); the edited NPC's path alone without O. |
| `paths/path_checks.js`, `paths/path_follow.js`, `paths/wander_handle.js` | The path tools: the edited NPC's path checked (floors, water, slopes, walls; red marks, Problems, data issues), its own path moving with it (edit.npc_moves_path), the wander radius handle. Grounding and reversing are the path editor's. |
| `wowhead/wowhead_reference.js` | The Wowhead Classic reference: the overlay (3D and the map layer), the NPC panel's Reference (Wowhead) section with its checkbox, Use this position / path, the paste dialog (the fallback), the gap list, and what the bookmarklet brings ("From Wowhead: …", Show it). |
| `wowhead/bookmarklet.js` | The Wowhead bookmarklet: the script that runs on the Wowhead page in the user's browser (new tab with the data in the fragment, same tab when pop-ups are blocked) and the "Wowhead bookmarklet" section in Status and settings. |
| `wowhead/receive.html`, `receive.js` | The bookmarklet's receiving page: posts what it brought, says what was read, hands it to the open editor tabs, closes by itself; "Save for tests". |
| `quests/quest_store.js`, `quests/quest_sections.js` | Quests as cards in the NPC and GO panels (Starts / Ends, Add a quest…, ×), and a quest's own settings in a violet frame (visibility and rewards), read from `GET /api/quests/<entry>`. |
| `paths/path_editor.js`, `paths/path_tab.js`, `paths/point_scripts.js` | Drawing and editing path points (N, clicks, Enter), an NPC panel's Path tab (the path, its points, the selected point's stop, facing and emote, the path tools), what points' scripts do. |
| `spawns/spawn_markers.js` | Markers for spawns drawn without a model. |
| `panels/` | `dialog.js`: modal dialogs (the delete confirmation; Enter answers with the focused button). `context_menu.js`: the right-click menu, one for 3D and the map. `units.js`: human units shown and typed (time, respawn ranges, facing with compass words, money). The one owner of floating panels (`panel_manager.js`): a column docked on the right below the minimap (`ui.panel_width_px`), several panels stacked (newest on top, the focused one tallest, at most `ui.max_panels`), each with a title bar, collapse and close; Esc closes the focused one. A panel type supplies only its title and sections as plain data, drawn by `panel_sections.js` (rows, copy and action buttons), or a head and tabs (an NPC: Overview, Quests, Path, Group; a game object: Overview, Quests; counts, an amber dot for unsaved changes, a red one for problems; the last tab chosen per kind kept; Alt+. and Alt+, switch). Detaching comes later. |
| `inspector/` | The spawn inspector (step 4; one layout for both kinds since the edit UI pass: summary and actions above the tabs; Overview: Place, Behaviour, Looks, then folded More and the shared type; Quests; an NPC's Path and Group, `group_sections.js`): a left-click (the selection, `edits/selection.js`) picks a game object or an NPC (`go_picker.js` SpawnPicker: drawn models by their triangles, WMO game objects, markers; nothing behind terrain, buildings or doodads) and opens its panel (`spawn_inspector.js`; content `go_sections.js` from `GET /api/gameobjects/<spawn id>`, `npc_sections.js` from `GET /api/creatures/<spawn id>`), one per spawn, each with its outline (`selection_outline.js`, `inspector.highlight_color`); Go moves the camera to it; a focused NPC stands on its spawn point. |
| `edits/` | The one owner of edits, `change_set.js` (draft, undo, redo, save, conflicts; one way in for every panel); `edit_controls.js` (Undo, Redo, Save, the unsaved count, the keys, the leave-page warning, the patch links); `edit_api.js` (the edit routes); `edit_sync.js` (save, reload after anyone's save via the `edits` SSE topic, the restored draft checked); `draft_view.js` (the draft in 3D at once); `draft_storage.js` (the draft in localStorage); `conflict_panel.js`.; `placement.js` (placing a new or copied game object or NPC: a preview on the floor under the mouse); `add_panel.js` (Add: NPC or game object, a search of its type; with a point, placed there at once); `npc_draft.js` (the NPCs' draft in 3D: edited, new and deleted NPCs); `selection.js` (the one selection: a path node, else the focused panel's spawn); `gestures.js` (the canvas's clicks and drags: select, drag only the selected one past a threshold, the context menu); `turning.js` (R faces the pointer, `,` `.` turn, Alt+arrows nudge); `context_actions.js` (the context menu's items for a spawn, a node, the ground). |
| `toolbar/toolbar.js` | The toolbar in the top-left bar: buttons and small status texts that other parts add. |
| `issues/data_issues.js` | The log of data problems the renderer meets, and those the extractor found (`window.alphaMapsIssues()`). |
| `commands/` | The command box (Enter, lower left, also over the full-screen map), the command owner (`.help`), `.tel` (teleport by name, search, coords, jump; across maps) and `.time`; a line without a dot is a search. |
| `search/` | The one active search, shared by the map and the 3D view (`search_state.js`), its commands (`search_commands.js`: a dot-less line, `.find`) and its 3D outlines and beams (`search_3d.js`). |
| `stats/` | The stats box (hidden by default, I toggles it; shows the camera position), the GPU time (`EXT_disjoint_timer_query_webgl2`) and the GPU memory count. |
| `icons/` | The site icon: `source.png` (60 × 60, the original) and the sizes made from it (`favicon.ico` with 16 and 32, `favicon-16.png`, `favicon-32.png`), linked in `index.html` with `?v=` to bust caches. |
| `minimap/` | The minimap: a small square in the upper right that follows the camera (north up or turned with it), `m` full screen, `Esc` back, `M` hides the small one. Tiles through the loader worker. `minimap_layers.js`: the one owner of what is drawn over it (the camera, and the layers in `layers/`: spawns, work, movement, orientation), the "Show" menu (choices in localStorage), the "Map" menu (`map_menu.js`: every map and instance, the camera goes there), hover, and clicks that go there (`camera/ground_teleport.js`). |

Colour: the client lights and blends in its own (gamma) colour space and
`lights.lit` is made for that, so three.js colour management is off and
nothing is converted on the way out.

**Does not live here:** extracted data (in `cache/`, served under `/cache/`).
