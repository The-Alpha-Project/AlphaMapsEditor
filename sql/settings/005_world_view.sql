-- AlphaMapsEdit settings database: the 3D view (step 3.1).
--
-- Light and fog come from the map's lights.lit (cache/lights) at
-- render.time_of_day, with the client's rules: fog ends at the light's fog
-- end or render.view_distance, whichever is nearer, and starts at the
-- light's start scaler times that. render.fog_enabled = false is the
-- work mode without fog. Maps without lights.lit get white light, and fog
-- from render.fog_color and render.fog_near_ratio.
--
-- INSERT IGNORE: re-running never overwrites a value someone has changed.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('render.time_of_day', 'render', 'float', '12', '12', 1, 0, 24, NULL,
    'Time of day in hours (12 = noon); picks light, fog and sky from lights.lit'),
('render.wdl_distance', 'render', 'float', '3000', '3000', 1, 0, 20000, NULL,
    'Far terrain (WDL) is drawn out to this distance in yards, beyond the fine terrain'),
('render.stats_box', 'render', 'bool', 'true', 'true', 1, NULL, NULL, NULL,
    'Show the stats box: FPS, frame time, draw calls, triangles, GPU memory, load queue'),
('world.start_facing', 'world', 'float', '0', '0', 1, -7, 7, NULL,
    'Camera start facing in radians, as alpha_world orientations: 0 = north, pi/2 = west (Goldshire: 0)'),
('camera.fov', 'camera', 'float', '60', '60', 1, 20, 120, NULL,
    'Vertical field of view in degrees'),
('camera.mouse_sensitivity', 'camera', 'float', '0.2', '0.2', 1, 0.01, 2, NULL,
    'Degrees the camera turns per pixel of mouse movement (right button held)'),
('streaming.concurrency_wdl', 'streaming', 'int', '4', '4', 1, 1, 32, NULL,
    'Simultaneous far-terrain (WDL) tile fetches'),
('streaming.decode_workers', 'streaming', 'int', '2', '2', 1, 1, 8, NULL,
    'Web Workers that fetch and decode tiles; the main thread only uploads to the GPU');

UPDATE settings SET description =
    'Fog from lights.lit (or render.fog_color without one); off = work mode without fog, the view distance still culls'
    WHERE setting_key = 'render.fog_enabled';
UPDATE settings SET description =
    'PPE: fog colour, used only on maps without lights.lit'
    WHERE setting_key = 'render.fog_color';
UPDATE settings SET description =
    'PPE: fog starts at this fraction of the view distance, used only on maps without lights.lit'
    WHERE setting_key = 'render.fog_near_ratio';

UPDATE settings_version SET version = version + 1 WHERE id = 1;
