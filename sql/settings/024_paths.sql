-- AlphaMapsEdit settings database: NPC paths (step 3.8a).
--
-- render.paths_key shows and hides the NPCs' movement (web/paths/path_view.js):
-- waypoint paths with numbered points, wander circles and formation links, for
-- the NPCs within render.paths_radius yards; point numbers within
-- render.paths_label_radius. Paths only server scripts walk (a spawn's own path
-- when it does not walk waypoints by itself) are drawn dimmed, or hidden with
-- render.paths_show_script off. The view is off when the page opens.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('render.paths_key', 'render', 'string', 'o', 'o', 1, NULL, NULL, NULL,
    'Key that shows and hides NPC paths, wander circles and formation links'),
('render.paths_radius', 'render', 'float', '150', '150', 1, 10, 2000, NULL,
    'NPC paths are drawn for spawns within this many yards of the camera'),
('render.paths_label_radius', 'render', 'float', '60', '60', 1, 0, 500, NULL,
    'Waypoint numbers (and waits) are shown for points within this many yards'),
('render.paths_show_script', 'render', 'bool', 'true', 'true', 1, NULL, NULL, NULL,
    'Also draw, dimmed, the paths only server scripts walk (spawns that do not walk waypoints by themselves)');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
