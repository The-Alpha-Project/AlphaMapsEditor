-- AlphaMapsEdit settings database: the play key (step 3.7 part 4).
--
-- Everything stands still until the play key: liquids, texture animations,
-- particles and the models' animations. In loop mode the key starts and stops
-- all motion; in timed mode it plays for render.play_seconds and then
-- everything stands still where it is. Instances of one model are spread over
-- render.play_clocks phase-shifted clocks, so a crowd does not move in step
-- while each model still costs one draw call per part. Models are animated
-- within render.play_radius yards; farther ones keep their still pose.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('render.play_key', 'render', 'string', 'p', 'p', 1, NULL, NULL, NULL,
    'Key that starts (and in loop mode stops) all motion: liquids, texture animations, particles, model animations'),
('render.play_mode', 'render', 'string', 'loop', 'loop', 1, NULL, NULL, 'loop,timed',
    'loop: the play key starts and stops motion; timed: it plays for render.play_seconds, then stands still'),
('render.play_seconds', 'render', 'float', '10', '10', 1, 1, 600, NULL,
    'How long the play key plays in timed mode (seconds)'),
('render.play_clocks', 'render', 'int', '4', '4', 1, 1, 16, NULL,
    'Phase-shifted animation clocks per model, so instances of one model do not move in step'),
('render.play_radius', 'render', 'float', '150', '150', 1, 10, 2000, NULL,
    'Models within this many yards are animated while playing; farther ones keep their still pose');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
