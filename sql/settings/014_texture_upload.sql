-- AlphaMapsEdit settings database: texture uploads spread over frames (step 3.6).
--
-- Model textures arriving from the workers are queued and written into the
-- texture pool within this many megabytes per frame (web/renderer/texture_pool.js):
-- writing 14 MB at once overflowed Chrome's command-buffer transfer memory and
-- stalled one write by 10-47 ms.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('streaming.texture_upload_mb', 'streaming', 'float', '4', '4', 1, 0.25, 256, NULL,
    'Megabytes of texture data written to the GPU per frame; more waits for the next frame');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
