-- AlphaMapsEdit settings database: game objects while playing (step 3.7 part 4).
--
-- A game object plays the sequence the 0.5.3 client picks for its type and
-- state (web/mdx/mdx_tracks.js goSequence), and its global sequences. Game
-- objects of the types listed here (gameobject_template.type, e.g. 3 for
-- chests, herbs and ore) never move at all: a manual override, none by default.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('render.play_still_go_types', 'render', 'string', '', '', 1, NULL, NULL, NULL,
    'Game object types (gameobject_template.type, comma-separated) that keep their still pose while playing');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
