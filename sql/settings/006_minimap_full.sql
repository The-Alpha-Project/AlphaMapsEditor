-- AlphaMapsEdit settings database: the full-screen map (step 3.2).
--
-- minimap.size_px, minimap.zoom and minimap.toggle_key (002_defaults) set the
-- small square map; this is the zoom the full-screen map opens at, centred on
-- the camera. Zoom 6 is one minimap tile per terrain tile (2.08 yards per
-- pixel); 7 and up enlarge those tiles.
--
-- INSERT IGNORE: re-running never overwrites a value someone has changed.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('minimap.full_zoom', 'minimap', 'int', '4', '4', 1, 0, 10, NULL,
    'Zoom the full-screen map opens at, centred on the camera (6 = one tile per terrain tile)');

UPDATE settings SET description = 'Zoom of the small minimap: 6 = one tile per terrain tile, 7-10 enlarge it'
    WHERE setting_key = 'minimap.zoom';

UPDATE settings_version SET version = version + 1 WHERE id = 1;
