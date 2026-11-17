-- AlphaMapsEdit settings database: the minimap's layer choices live in the browser (localStorage), not here.
-- Removes the three settings an early version added as migration 33 (see 033_minimap_choices_moved.sql).

DELETE FROM settings WHERE setting_key IN ('minimap.show_creatures', 'minimap.show_gameobjects',
    'minimap.show_locations');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
