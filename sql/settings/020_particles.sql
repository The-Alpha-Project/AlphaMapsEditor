-- AlphaMapsEdit settings database: particle effects (step 3.7 part 2).
--
-- Fire in fireplaces and braziers, chimney smoke, torches and the rest of the
-- models' particle emitters (MDX PRE2), simulated for a few seconds when a model
-- loads and then kept still until the play key. Live.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('render.particles', 'render', 'bool', 'true', 'true', 1, NULL, NULL, NULL,
    'Draw the models'' particle effects (fire, smoke, sparks), still until the play key');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
