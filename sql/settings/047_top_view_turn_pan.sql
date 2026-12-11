-- AlphaMapsEdit settings database: the top view turned and panned with the mouse (2026-12-11).
--
-- Shift+Q and Shift+E turn the top view about its centre, camera.top_rotate_step_deg a press (key repeat turns on
-- while held); the middle button drags the ground along (web/camera/top_view.js, web/camera/fly_camera.js). The
-- wheel already zooms towards the pointer (keys.camera_zoom).

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('keys.view_top_rotate_left', 'keys', 'string', 'Shift+Q', 'Shift+Q', 1, NULL, NULL, NULL,
    'Top view: Turn the top view left about its centre (camera.top_rotate_step_deg a press)'),
('keys.view_top_rotate_right', 'keys', 'string', 'Shift+E', 'Shift+E', 1, NULL, NULL, NULL,
    'Top view: Turn the top view right about its centre'),
('keys.view_top_pan', 'keys', 'string', 'MiddleDrag', 'MiddleDrag', 1, NULL, NULL, NULL,
    'Top view: Pan: drag the ground along'),
('camera.top_rotate_step_deg', 'camera', 'float', '15', '15', 1, 1, 90, NULL,
    'Degrees one press of Shift+Q or Shift+E turns the top view');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
