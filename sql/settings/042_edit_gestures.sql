-- AlphaMapsEdit settings database: one selection and the same gestures for NPCs, game objects and path nodes
-- (step 4, edit UI step 1).
--
-- A left-click selects (web/edits/selection.js), a drag moves only what is already selected and only after
-- edit.drag_threshold_px (web/edits/gestures.js), a right-click opens the context menu (also on the full-screen map,
-- where it replaces the right-click teleport), R turns the selection to face the pointer, "," and "." turn it,
-- Alt+arrows and Alt+PageUp/PageDown nudge it (web/edits/turning.js). The keymap's older keys.inspect,
-- keys.path_select and keys.map_teleport are gone (pending migration 039 no longer adds them).

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('edit.drag_threshold_px', 'edit', 'int', '6', '6', 1, 1, 50, NULL,
    'Pixels the pointer must move with the button held before the selected spawn or path node is dragged (a smaller press is a click and never moves anything)'),
('keys.select', 'keys', 'string', 'LeftClick', 'LeftClick', 1, NULL, NULL, NULL,
    'Editing: Select the NPC, game object or path node under the pointer (its panel opens); on nothing: none'),
('keys.context_menu', 'keys', 'string', 'RightClick', 'RightClick', 1, NULL, NULL, NULL,
    'Editing: The menu of what is under the pointer (a spawn, a path node, the ground or the map)'),
('keys.drag_move', 'keys', 'string', 'LeftDrag', 'LeftDrag', 1, NULL, NULL, NULL,
    'Editing: Drag the selected spawn or path node over the ground and floors'),
('keys.turn_face', 'keys', 'string', 'r', 'r', 1, NULL, NULL, NULL,
    'Editing: Turn the selection to face the pointer (a click sets it, Shift snaps to 15 degrees)'),
('keys.turn_left', 'keys', 'string', ',', ',', 1, NULL, NULL, NULL,
    'Editing: Turn the selection left 15 degrees (Shift: 90, Ctrl: 1)'),
('keys.turn_right', 'keys', 'string', '.', '.', 1, NULL, NULL, NULL,
    'Editing: Turn the selection right 15 degrees (Shift: 90, Ctrl: 1)'),
('keys.nudge_left', 'keys', 'string', 'Alt+ArrowLeft', 'Alt+ArrowLeft', 1, NULL, NULL, NULL,
    'Editing: Nudge the selection 1 yard left on the screen (Shift: 10, Ctrl: 0.1)'),
('keys.nudge_right', 'keys', 'string', 'Alt+ArrowRight', 'Alt+ArrowRight', 1, NULL, NULL, NULL,
    'Editing: Nudge the selection 1 yard right on the screen'),
('keys.nudge_forward', 'keys', 'string', 'Alt+ArrowUp', 'Alt+ArrowUp', 1, NULL, NULL, NULL,
    'Editing: Nudge the selection 1 yard away from the camera (the top view: north)'),
('keys.nudge_back', 'keys', 'string', 'Alt+ArrowDown', 'Alt+ArrowDown', 1, NULL, NULL, NULL,
    'Editing: Nudge the selection 1 yard towards the camera'),
('keys.nudge_up', 'keys', 'string', 'Alt+PageUp', 'Alt+PageUp', 1, NULL, NULL, NULL,
    'Editing: Nudge the selection 1 yard up'),
('keys.nudge_down', 'keys', 'string', 'Alt+PageDown', 'Alt+PageDown', 1, NULL, NULL, NULL,
    'Editing: Nudge the selection 1 yard down');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
