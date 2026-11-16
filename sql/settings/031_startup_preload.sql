-- AlphaMapsEdit settings database: start-up preload control (step 4).
--
-- streaming.start_preload becomes streaming.startup_preload, off by default: the page starts streaming at once,
-- without the progress bar. When on, the bar has a Skip button (and Esc) that ends the preload at once.
-- streaming.preload_radius caps every streaming radius (terrain view distance, WMO, doodad and model radii,
-- markers) while the preload runs, so it loads a smaller area and ends sooner; 0 keeps the normal radii. After the
-- preload the normal radii apply and the rest streams in as usual.

UPDATE settings SET setting_key = 'streaming.startup_preload', value = 'false', default_value = 'false',
    description = 'Load the area around the camera behind a progress bar (with Skip) when the page opens; off: stream at once'
    WHERE setting_key = 'streaming.start_preload';

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('streaming.preload_radius', 'streaming', 'float', '0', '0', 1, 0, 2000, NULL,
    'Yards: while the start-up preload runs every streaming radius is at most this (0: the normal radii)');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
