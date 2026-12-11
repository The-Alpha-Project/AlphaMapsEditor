-- AlphaMapsEdit settings database: the path tools (2026-12-11).
--
-- edit.npc_moves_path: what moving an NPC with a path of its own does with that path (web/paths/path_follow.js):
-- ask (the path stays; the command output offers to move it along), always (it moves the same amount in the same
-- undo step), never. A path its NPC type shares never moves with one spawn.
-- keys.play_one: play only the selected NPC (its walk, stops and emotes; nothing else moves: web/animation/
-- play_clock.js playOnly).

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('edit.npc_moves_path', 'edit', 'string', 'ask', 'ask', 1, NULL, NULL, 'ask,always,never',
    'Moving an NPC with a path of its own: ask (offer to move the path along), always (the path moves with it, one undo step) or never'),
('keys.play_one', 'keys', 'string', 'P', 'P', 1, NULL, NULL, NULL,
    'View: Play only the selected NPC (its walk, stops and emotes; the rest of the world stands still), or stop');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
