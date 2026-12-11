-- AlphaMapsEdit settings database: path points edited like the rest (step 4, edit UI step 4).
--
-- While drawing a path every click drops a point and drawing goes on; Enter (keys.path_end) or Esc ends it
-- (web/paths/path_editor.js). Delete and Ctrl+D act on the selection, a path point included: a point is deleted
-- at once (Ctrl+Z undoes) and duplicated half way to the next point.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('keys.path_end', 'keys', 'string', 'Enter', 'Enter', 1, NULL, NULL, NULL,
    'Paths: End drawing (every click drops a point until then)');

UPDATE settings SET description = 'Editing: Delete the selection (an NPC or game object asks first; a path point: Ctrl+Z undoes)'
WHERE setting_key = 'keys.spawn_delete';
UPDATE settings SET description = 'Editing: Duplicate the selection (an NPC or game object: placement; a path point: a copy after it)'
WHERE setting_key = 'keys.spawn_copy';
UPDATE settings SET description = 'Paths: Drop the new point (drawing goes on until Enter or Esc)'
WHERE setting_key = 'keys.path_drop';
UPDATE settings SET description = 'Paths: Drop the new point (the same as a click: drawing goes on)'
WHERE setting_key = 'keys.path_drop_more';

UPDATE settings_version SET version = version + 1 WHERE id = 1;
