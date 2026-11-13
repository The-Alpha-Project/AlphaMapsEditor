-- AlphaMapsEdit settings database: a smaller texture upload budget in Firefox-based browsers (step 3.6).
--
-- Firefox runs WebGL in another process and every paint waits for it to
-- finish the frame (docs/ARKITEKTUR.md, Waterfox profiled), so uploads are
-- spread thinner there. Chromium keeps streaming.texture_upload_mb.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('streaming.texture_upload_mb_firefox', 'streaming', 'float', '1', '1', 1, 0.125, 256, NULL,
    'Megabytes of texture data written to the GPU per frame in Firefox-based browsers');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
