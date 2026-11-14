-- AlphaMapsEdit settings database: game objects while playing (step 3.7 part 4).
--
-- A game object loops only its Stand sequence and its global sequences while
-- playing (windmills, fountains, flags); the client starts its other sequences
-- (Closed, Open, Opened, Close, ...) only on state changes, so they never play
-- here, and a model without Stand stays in its still pose. Game objects of the
-- types listed here (gameobject_template.type) never move at all: 0 door,
-- 1 button, 3 chest (also herbs and ore), 6 trap, 9 text (books, plaques).

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('render.play_still_go_types', 'render', 'string', '0,1,3,6,9', '0,1,3,6,9', 1, NULL, NULL, NULL,
    'Game object types (gameobject_template.type, comma-separated) that keep their still pose while playing');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
