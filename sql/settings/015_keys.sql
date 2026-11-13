-- AlphaMapsEdit settings database: camera up/down keys and the minimap's hide key.
--
-- Q moves the camera up and E down (Space and C as well). m switches the
-- minimap between small and full screen; M (Shift+m) hides and shows the
-- small one. Minimap keys are compared case-sensitively.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('camera.up_key', 'camera', 'string', 'q', 'q', 1, NULL, NULL, NULL,
    'Letter key that moves the camera up (Space also does)'),
('camera.down_key', 'camera', 'string', 'e', 'e', 1, NULL, NULL, NULL,
    'Letter key that moves the camera down (C also does)'),
('minimap.hide_key', 'minimap', 'string', 'M', 'M', 1, NULL, NULL, NULL,
    'Key that hides and shows the small minimap (case-sensitive: M is Shift+m)');

UPDATE settings SET description = 'Key that switches the minimap between small and full screen (case-sensitive)'
    WHERE setting_key = 'minimap.toggle_key';

UPDATE settings_version SET version = version + 1 WHERE id = 1;
