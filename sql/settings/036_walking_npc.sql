-- AlphaMapsEdit settings database: version 36 was used for a short while by inspector.walking_npc (whether to
-- edit a walking NPC where it stands or at its spawn point). Editing now requires play to be off instead, so
-- the question is gone. Kept as a placeholder so the numbering has no gap; 037 removes the setting where it was
-- applied.

UPDATE settings_version SET version = version + 1 WHERE id = 1;
