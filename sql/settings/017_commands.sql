-- AlphaMapsEdit settings database: the command box and .tel (step 3.6b).

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('ui.command_output_seconds', 'ui', 'float', '10', '10', 1, 1, 600, NULL,
    'Seconds a command result line stays above the command box'),
('camera.teleport_height', 'camera', 'float', '2', '2', 1, 0, 500, NULL,
    'Yards above a place''s ground position the camera goes to with .tel');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
