-- AlphaMapsEdit settings database: the sky (step 3.9).
--
-- The 0.5.3 client's stars, sun, two moons, clouds and the sun's and moon's glare (web/lights/sky.js), as in the
-- game by default; each can be turned off. Their places follow the time of day (.time, render.time_of_day); the
-- clouds drift and the glare eases only while playing. render.sky_day is the game day for the second moon's
-- 1.7-day cycle (the client takes it from the server's game time; fixed here so every load looks the same).

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('render.sky_sun', 'render', 'bool', 'true', 'true', 1, NULL, NULL, NULL, 'Draw the sun (and its glare, with render.sky_glare)'),
('render.sky_moons', 'render', 'bool', 'true', 'true', 1, NULL, NULL, NULL, 'Draw the moon and the second moon (and the moon''s glare)'),
('render.sky_stars', 'render', 'bool', 'true', 'true', 1, NULL, NULL, NULL, 'Draw the stars at night'),
('render.sky_clouds', 'render', 'bool', 'true', 'true', 1, NULL, NULL, NULL, 'Draw the clouds (they drift only while playing)'),
('render.sky_glare', 'render', 'bool', 'true', 'true', 1, NULL, NULL, NULL, 'Draw the sun''s and the moon''s glare'),
('render.sky_day', 'render', 'int', '0', '0', 1, 0, 100000, NULL, 'Game day for the second moon''s 1.7-day cycle');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
