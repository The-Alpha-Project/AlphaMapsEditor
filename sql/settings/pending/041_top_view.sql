-- AlphaMapsEdit settings database: T = top view (step 4, UI part 3).
--
-- The keymap's top view bindings (web/camera/top_view.js): the view straight down, the wheel zooms towards the
-- pointer, Shift+wheel moves the height cut, R puts the cut back just above the floor.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('keys.view_top', 'keys', 'string', 't', 't', 1, NULL, NULL, NULL,
    'Top view: Top view: straight down, on the selection or the camera (again: back)'),
('keys.view_top_zoom', 'keys', 'string', 'Wheel', 'Wheel', 1, NULL, NULL, NULL,
    'Top view: Zoom towards the pointer'),
('keys.view_top_cut', 'keys', 'string', 'Shift+Wheel', 'Shift+Wheel', 1, NULL, NULL, NULL,
    'Top view: Move the height cut (nothing above it is drawn)'),
('keys.view_top_cut_reset', 'keys', 'string', 'r', 'r', 1, NULL, NULL, NULL,
    'Top view: Height cut back to just above the floor');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
