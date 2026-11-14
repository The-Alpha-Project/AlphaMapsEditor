-- AlphaMapsEdit settings database: warming the OS page cache with cache/ (step 3.6, item 4).
--
-- With cache.warm_on_start on, the app reads the current cache files once in the background when it starts
-- (app/cache/warmer.py), so nginx serves them from memory after a reboot. Off by default.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('cache.warm_on_start', 'cache', 'bool', 'false', 'false', 1, NULL, NULL, NULL,
    'Read cache/ once in the background when the app starts, so it is served from memory after a reboot'),
('cache.warm_max_gb', 'cache', 'float', '8', '8', 1, 0.1, 256, NULL,
    'Warming stops after this many GB (terrain, textures and models first)');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
