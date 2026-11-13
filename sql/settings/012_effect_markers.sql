-- AlphaMapsEdit settings database: markers for game objects the client draws nothing for.
--
-- Display 0 (traps such as the inn fireplace's "Campfire Damage") and models
-- that are only particle emitters or ribbons have no geometry; their markers
-- are hidden unless this is on (web/streaming/spawn_streamer.js).

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('render.show_effect_markers', 'render', 'bool', 'false', 'false', 1, NULL, NULL, NULL,
    'Show markers for game objects without geometry (display 0, particle or ribbon effects only); for debugging');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
