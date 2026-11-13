-- AlphaMapsEdit settings database: spreading first draws over frames (step 3.4).
--
-- three.js uploads a mesh's geometry at its first draw. Objects never drawn
-- before become visible only while this much geometry per frame has not been
-- spent; the rest show a frame or two later (web/renderer/first_draw_budget.js).

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('streaming.first_draw_mb', 'streaming', 'float', '4', '4', 1, 0.25, 256, NULL,
    'Megabytes of new geometry allowed to reach the GPU per frame; objects beyond it show a frame later');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
