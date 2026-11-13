-- AlphaMapsEdit settings database: NPCs and game objects from the database (step 3.5).
--
-- Ignored spawns (ignored = 1: content 0.5.3 does not have) are hidden unless
-- spawns.show_ignored is on; then they are drawn dimmed, so they stand out.
-- Markers stand where a spawn has no model drawn (web/spawns/spawn_markers.js).
-- The model and marker radii (lod.model_*, lod.marker_radius) and the display
-- modes (spawns.creature_display, spawns.gameobject_display) came in 002.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('spawns.show_ignored', 'spawns', 'bool', 'false', 'false', 1, NULL, NULL, NULL,
    'Also show ignored spawns (content 0.5.3 does not have), drawn dimmed'),
('spawns.ignored_brightness', 'spawns', 'float', '0.4', '0.4', 1, 0.05, 1, NULL,
    'Brightness of ignored spawns (models and markers) when they are shown'),
('spawns.marker_size', 'spawns', 'float', '1', '1', 1, 0.2, 10, NULL,
    'Size of spawn markers; at 1 a marker is 1.6 yards tall');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
