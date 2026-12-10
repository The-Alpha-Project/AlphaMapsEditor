-- AlphaMapsEdit settings database: T = top view (step 4, UI part 3).
--
-- The keymap's top view bindings (web/camera/top_view.js): the view straight down, Shift+wheel moves the height
-- cut, Home puts the cut back just above the floor; and the wheel's zoom in 3D and in the top view
-- (web/camera/camera_zoom.js), camera.zoom_per_notch a notch.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('keys.view_top', 'keys', 'string', 't', 't', 1, NULL, NULL, NULL,
    'Top view: Top view: straight down, on the selection or the camera (again: back)'),
('keys.camera_zoom', 'keys', 'string', 'Wheel', 'Wheel', 1, NULL, NULL, NULL,
    'Camera: Zoom: the camera towards the pointer (after F: towards the selection); the top view: in and out'),
('camera.zoom_per_notch', 'camera', 'float', '1.15', '1.15', 1, 1.01, 3, NULL,
    'How much one wheel notch zooms: the 3D camera''s distance to the point, or the top view''s width, times this'),
('keys.view_top_cut', 'keys', 'string', 'Shift+Wheel', 'Shift+Wheel', 1, NULL, NULL, NULL,
    'Top view: Move the height cut (nothing above it is drawn)'),
('keys.view_top_cut_reset', 'keys', 'string', 'Home', 'Home', 1, NULL, NULL, NULL,
    'Top view: Height cut back to just above the floor');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
