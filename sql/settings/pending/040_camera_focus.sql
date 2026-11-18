-- AlphaMapsEdit settings database: F = focus (step 4, UI part 2).
--
-- The keymap's camera.focus (web/camera/camera_focus.js): the camera turns to the selection (a selected path node,
-- else the focused panel's spawn) and orbits it at camera.focus_orbit_speed degrees a second, until the selection
-- changes or the camera is moved by anything else.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('keys.camera_focus', 'keys', 'string', 'f', 'f', 1, NULL, NULL, NULL,
    'Camera: Focus: turn to the selection and orbit it (until it changes or the camera moves)'),
('camera.focus_orbit_speed', 'camera', 'float', '12', '12', 1, 0, 180, NULL,
    'Degrees a second the camera orbits the selection while focused (F); 0: it only turns to it');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
