-- AlphaMapsEdit settings database: the start-up preload (step 3.6, item 3).
--
-- When the page opens, the area around the camera is loaded, built and drawn once behind a progress bar
-- (web/renderer/start_preload.js): the camera turns round in eight steps meanwhile, with larger streaming and
-- first-draw budgets, since the frame rate behind the bar does not matter.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('streaming.start_preload', 'streaming', 'bool', 'true', 'true', 1, NULL, NULL, NULL,
    'Load the area around the camera behind a progress bar when the page opens (off: show the view at once)'),
('streaming.preload_budget_ms', 'streaming', 'float', '30', '30', 1, 1, 200, NULL,
    'PPE: milliseconds per frame the streamers may spend while the start-up preload runs'),
('streaming.preload_first_draw_mb', 'streaming', 'float', '64', '64', 1, 1, 1024, NULL,
    'PPE: MB of new geometry per frame that may be drawn for the first time while the start-up preload runs'),
('streaming.preload_max_seconds', 'streaming', 'float', '90', '90', 1, 5, 600, NULL,
    'The start-up preload ends after this many seconds even if something is still loading');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
