-- AlphaMapsEdit settings database: doodads (step 3.4).
--
-- Trees, fences and rocks on the terrain and the doodads inside WMOs are
-- drawn instanced, one InstancedMesh per model part. spawns.load_doodads,
-- spawns.load_wmo_doodads and streaming.concurrency_doodads (002) switch
-- them and limit their fetches; these are their distances. Nothing is drawn
-- beyond the fog either way.
--
-- INSERT IGNORE: re-running never overwrites a value someone has changed.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('lod.doodad_render_radius', 'lod', 'float', '500', '500', 1, 10, 6000, NULL,
    'Doodads (trees, fences, rocks, WMO furniture) are drawn inside this distance (yards), never beyond the fog'),
('lod.doodad_preload_radius', 'lod', 'float', '800', '800', 1, 20, 8000, NULL,
    'Doodad models are loaded for placements inside this distance (yards); loaded ones stay until the memory budget');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
