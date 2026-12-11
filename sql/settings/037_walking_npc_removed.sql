-- AlphaMapsEdit settings database: editing requires play to be off (step 4), so no NPC is ever edited while
-- walking. Removes inspector.walking_npc, which an early version added as migration 36.

DELETE FROM settings WHERE setting_key = 'inspector.walking_npc';

UPDATE settings_version SET version = version + 1 WHERE id = 1;
