-- AlphaMapsEdit settings database: F = focus (step 4, UI part 2).
--
-- The keymap's camera.focus (web/camera/camera_focus.js): the camera in front of the selection (a selected path
-- node, else the focused panel's spawn), looking straight at it.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('keys.camera_focus', 'keys', 'string', 'f', 'f', 1, NULL, NULL, NULL,
    'Camera: Focus: the camera in front of the selection, looking at it');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
