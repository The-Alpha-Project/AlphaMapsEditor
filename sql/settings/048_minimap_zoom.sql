-- AlphaMapsEdit settings database: the small minimap zooms with the wheel (2026-12-11).
--
-- The wheel over the small map (keys.minimap_zoom) zooms it in and out about the camera, one level a notch,
-- within minimap.zoom_min..minimap.zoom_max (web/minimap/minimap_view.js); the level is kept per browser
-- (localStorage), minimap.zoom until the wheel is first used. The full-screen map zooms as before.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('keys.minimap_zoom', 'keys', 'string', 'Wheel', 'Wheel', 1, NULL, NULL, NULL,
    'Map: Zoom the small map in and out, about the camera (kept per browser)'),
('minimap.zoom_min', 'minimap', 'int', '3', '3', 1, 0, 10, NULL,
    'The farthest the small map zooms out with the wheel (0 = the whole map in one tile)'),
('minimap.zoom_max', 'minimap', 'int', '9', '9', 1, 0, 10, NULL,
    'The closest the small map zooms in with the wheel');

UPDATE settings
   SET description = 'The small map''s zoom level until the wheel over it is first used (then kept per browser)'
 WHERE setting_key = 'minimap.zoom';

UPDATE settings_version SET version = version + 1 WHERE id = 1;
