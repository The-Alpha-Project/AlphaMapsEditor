-- AlphaMapsEdit settings database: the stats box hidden by default, shown with a key.
--
-- render.stats_box now defaults to off (planned for the end of step 3, asked for
-- after 3.5); its value changes too unless someone set it. The key shows and
-- hides the box on the page without changing the setting
-- (web/stats/stats_box.js).

UPDATE settings SET value = 'false' WHERE setting_key = 'render.stats_box' AND value = default_value;
UPDATE settings SET default_value = 'false',
    description = 'Show the stats box at page load and when this changes; render.stats_toggle_key shows and hides it'
    WHERE setting_key = 'render.stats_box';

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('render.stats_toggle_key', 'render', 'string', 'i', 'i', 1, NULL, NULL, NULL,
    'Key that shows and hides the stats box on the page');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
