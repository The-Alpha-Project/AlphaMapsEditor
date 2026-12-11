-- AlphaMapsEdit settings database: panel tabs (2026-12-11, group movement and events, step 1).
--
-- An NPC panel has the tabs Overview, Quests, Path and Group; a game object's Overview and Quests
-- (web/panels/panel_manager.js). These keys switch the focused panel's tab (web/input/keymap.js). The tab last
-- chosen per kind is kept in the browser, not here.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('keys.panel_next_tab', 'keys', 'string', 'Alt+.', 'Alt+.', 1, NULL, NULL, NULL,
    'General: The focused panel''s next tab (Overview, Quests, Path, Group)'),
('keys.panel_prev_tab', 'keys', 'string', 'Alt+,', 'Alt+,', 1, NULL, NULL, NULL,
    'General: The focused panel''s previous tab');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
