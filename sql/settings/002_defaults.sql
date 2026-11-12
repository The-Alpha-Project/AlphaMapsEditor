-- AlphaMapsEdit settings database: default values.
--
-- Values marked "PPE" are read from the Dashboard world viewer in PyPandariaEmu
-- (dashboard/templates/world_viewer.html). Distances are in yards (world units).
-- Values marked "new" have no PPE counterpart and are first guesses, to be
-- tuned in step 3.
--
-- INSERT IGNORE: re-running never overwrites a value someone has changed.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
-- --- Camera (PPE: #fly-speed, #movement-speed-level, MOVEMENT_SPEED_MULTIPLIERS, Shift = x3) ---
('camera.base_speed',        'camera', 'float', '220', '220', 1, 10, 4000, NULL,
    'PPE: base fly speed, yards/s before the speed-level multiplier'),
('camera.speed_level',       'camera', 'int',   '5',   '5',   1, 1, 9, NULL,
    'PPE: start speed level 1-9 (keys 1-9 change it)'),
('camera.speed_multipliers', 'camera', 'string', '0.03,0.08,0.12,0.16,0.20,0.50,1.25,4.00,12.00',
                                                 '0.03,0.08,0.12,0.16,0.20,0.50,1.25,4.00,12.00', 1, NULL, NULL, NULL,
    'PPE: multiplier per speed level 1-9, comma-separated'),
('camera.sprint_multiplier', 'camera', 'float', '3',   '3',   1, 1, 20, NULL,
    'PPE: extra multiplier while Shift is held'),

-- --- Rendering and fog (PPE: #view-distance, fogNear = 0.70 * fogFar, fog colour 0xb9c8d5) ---
('render.view_distance',  'render', 'float',  '500',     '500',     1, 100, 1000, NULL,
    'PPE: draw distance in yards; the fog ends here'),
('render.fog_enabled',    'render', 'bool',   'true',    'true',    1, NULL, NULL, NULL,
    'PPE: distance fog and visibility culling'),
('render.fog_near_ratio', 'render', 'float',  '0.70',    '0.70',    1, 0, 1, NULL,
    'PPE: fog starts at this fraction of the view distance'),
('render.fog_color',      'render', 'string', '#b9c8d5', '#b9c8d5', 1, NULL, NULL, NULL,
    'PPE: fog colour'),
('render.fps_cap',        'render', 'int',    '60',      '60',      1, 0, 240, NULL,
    'PPE: frame rate cap, 0 = unlimited'),

-- --- LOD: models and markers (PPE: #inner-radius, #outer-radius, #proxy-radius) ---
('lod.model_render_radius',  'lod', 'float', '120', '120', 1, 10, 4000, NULL,
    'PPE inner radius: NPC/GO/doodad models are drawn inside this radius'),
('lod.model_preload_radius', 'lod', 'float', '300', '300', 1, 20, 6000, NULL,
    'PPE outer radius: models are loaded (not drawn) inside this radius'),
('lod.marker_radius',        'lod', 'float', '400', '400', 1, 10, 6000, NULL,
    'PPE proxy radius: simple spawn markers are drawn inside this radius'),

-- --- LOD: buildings (PPE: #wmo-radius 650, preload x900/650, unload x1050/650) ---
('lod.wmo_render_radius',  'lod', 'float', '650',  '650',  1, 100, 6000, NULL,
    'PPE: WMO buildings are drawn inside this radius'),
('lod.wmo_preload_radius', 'lod', 'float', '900',  '900',  1, 100, 8000, NULL,
    'PPE: WMO buildings are loaded inside this radius'),
('lod.wmo_unload_radius',  'lod', 'float', '1050', '1050', 1, 100, 10000, NULL,
    'PPE: WMO buildings are released outside this radius (hysteresis)'),

-- --- Streaming rings for terrain tiles (PPE: TILE_STREAMING_POLICY, VISIBILITY_DISTANCE) ---
('streaming.preload_margin',  'streaming', 'float', '50',  '50',  1, 0, 2000, NULL,
    'PPE: preload ring = view distance + this margin (yards)'),
('streaming.evict_margin',    'streaming', 'float', '100', '100', 1, 0, 4000, NULL,
    'PPE retainMargin: evict radius = view distance + this margin; must exceed preload_margin'),
('streaming.cache_hysteresis', 'streaming', 'float', '25', '25',  1, 0, 500, NULL,
    'PPE: extra yards before a visible object is hidden again'),
('streaming.requeue_distance', 'streaming', 'float', '16', '16',  1, 1, 500, NULL,
    'new: recompute the load queue after the camera moves this far (yards)'),
('streaming.requeue_angle',    'streaming', 'float', '15', '15',  1, 1, 180, NULL,
    'new: recompute the load queue after the camera turns this many degrees'),
('streaming.front_weight',     'streaming', 'float', '0.5', '0.5', 1, 0, 1, NULL,
    'new: 0 = distance only, 1 = strongly prefer what is in front of the camera'),

-- --- Concurrent fetches (PPE: STREAMING_CONCURRENCY) ---
('streaming.concurrency_terrain',     'streaming', 'int', '4', '4', 1, 1, 32, NULL,
    'PPE: simultaneous terrain tile fetches'),
('streaming.concurrency_wmo',         'streaming', 'int', '6', '6', 1, 1, 32, NULL,
    'PPE: simultaneous WMO fetches'),
('streaming.concurrency_models',      'streaming', 'int', '8', '8', 1, 1, 64, NULL,
    'PPE: simultaneous NPC/GO model fetches'),
('streaming.concurrency_doodads',     'streaming', 'int', '4', '4', 1, 1, 32, NULL,
    'PPE: simultaneous terrain doodad fetches'),
('streaming.concurrency_wmo_doodads', 'streaming', 'int', '3', '3', 1, 1, 32, NULL,
    'PPE: simultaneous WMO doodad fetches'),
('streaming.attach_budget_ms',        'streaming', 'float', '4', '4', 1, 1, 33, NULL,
    'PPE: milliseconds per frame spent adding loaded objects to the scene'),

-- --- What is loaded and how spawns are shown (PPE: #creature-mode, #gameobject-mode, #show-*) ---
('spawns.load_creatures',    'spawns', 'bool', 'true', 'true', 1, NULL, NULL, NULL,
    'PPE: load NPC (creature) spawns'),
('spawns.load_gameobjects',  'spawns', 'bool', 'true', 'true', 1, NULL, NULL, NULL,
    'PPE: load gameobject spawns'),
('spawns.load_doodads',      'spawns', 'bool', 'true', 'true', 1, NULL, NULL, NULL,
    'PPE: load terrain doodads (trees, fences)'),
('spawns.load_wmo_doodads',  'spawns', 'bool', 'true', 'true', 1, NULL, NULL, NULL,
    'PPE: load doodads inside buildings'),
('spawns.creature_display',  'spawns', 'string', 'model', 'model', 1, NULL, NULL, 'marker,model',
    'PPE (Textured): show NPCs as a marker or as a textured model'),
('spawns.gameobject_display', 'spawns', 'string', 'model', 'model', 1, NULL, NULL, 'marker,model',
    'PPE (Textured): show GOs as a marker or as a textured model'),

-- --- Start position: Goldshire (alpha_world.worldports entry 593) ---
('world.start_map', 'world', 'int',   '0',       '0',       1, 0, 65535, NULL,
    'Map id at page load (0 = Eastern Kingdoms)'),
('world.start_x',   'world', 'float', '-9464.1', '-9464.1', 1, -20000, 20000, NULL,
    'Camera start x at page load (Goldshire)'),
('world.start_y',   'world', 'float', '72.72',   '72.72',   1, -20000, 20000, NULL,
    'Camera start y at page load (Goldshire)'),
('world.start_z',   'world', 'float', '76.47',   '76.47',   1, -2000, 5000, NULL,
    'Camera start z at page load (Goldshire ground 56.47 + 20)'),

-- --- Minimap (architecture doc: size, zoom and key are settings) ---
('minimap.size_px',    'minimap', 'int',    '200', '200', 1, 100, 600, NULL,
    'new: side of the small square minimap in pixels'),
('minimap.zoom',       'minimap', 'int',    '6',   '6',   1, 0, 10, NULL,
    'new: zoom level of the small minimap (pyramid level)'),
('minimap.toggle_key', 'minimap', 'string', 'm',   'm',   1, NULL, NULL, NULL,
    'Key that toggles small minimap / full-screen map'),

-- --- alpha-core databases (names verified in alpha-core etc/config/config.yml.dist) ---
('alpha_core.world_database', 'alpha_core', 'string', 'alpha_world', 'alpha_world', 1, NULL, NULL, NULL,
    'alpha-core world database (spawns, templates)'),
('alpha_core.dbc_database',   'alpha_core', 'string', 'alpha_dbc',   'alpha_dbc',   1, NULL, NULL, NULL,
    'alpha-core DBC database (read only)'),

-- --- Status monitor ---
('status.check_interval_seconds', 'status', 'int', '5', '5', 1, 1, 300, NULL,
    'How often databases and cache are re-checked');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
