-- AlphaMapsEdit settings database: version 33 was used by an early version of the minimap layers (step 4), which
-- added minimap.show_creatures, minimap.show_gameobjects and minimap.show_locations; the choices then moved to
-- the browser (localStorage). Kept as a placeholder so the numbering has no gap; 035 removes those settings where
-- they were applied.

UPDATE settings_version SET version = version + 1 WHERE id = 1;
