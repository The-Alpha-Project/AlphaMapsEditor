-- AlphaMapsEdit settings database: several panels at once (step 4).
--
-- Game object panels (and later others) stack in the column on the right; opening one more than
-- ui.max_panels closes the oldest panel that is not in focus.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('ui.max_panels', 'ui', 'int', '6', '6', 1, 1, 20, NULL,
    'Panels open at once on the right; one more closes the oldest that is not in focus');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
