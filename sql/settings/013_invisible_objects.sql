-- AlphaMapsEdit settings database: invisible objects split from effect models.
--
-- render.show_effect_markers now covers only game objects whose model is
-- particle emitters or ribbons. Real objects the client draws nothing for
-- (display 0: traps, triggers) are marked by render.show_invisible_objects,
-- on by default, with a small faint marker: in an editor they must be findable.

UPDATE settings SET description =
    'Show markers for game objects whose model is only particle emitters or ribbons; for debugging'
    WHERE setting_key = 'render.show_effect_markers';

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('render.show_invisible_objects', 'render', 'bool', 'true', 'true', 1, NULL, NULL, NULL,
    'Show small faint markers for game objects the client draws nothing for (display 0: traps, triggers)');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
