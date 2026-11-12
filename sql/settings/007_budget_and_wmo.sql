-- AlphaMapsEdit settings database: speed before memory, and WMO light (step 3.3).
--
-- Guideline for step 3 (docs/ARKITEKTUR.md): loaded tiles, models and
-- textures stay cached; nothing is released until GPU memory passes
-- streaming.memory_budget_mb, and then what is farthest away and least
-- recently used goes first. Preloading starts earlier than before.
--
-- WMO interiors are lit as the 0.5.3 client does by default: texture x light
-- map (MOLD). render.wmo_interior_light = vertex is the client's vertex-light
-- option: texture x MOCV x 2. Either way render.wmo_interior_ambient adds the
-- WMO's own ambient colour (MOHD) times the factor; the client adds nothing,
-- so the default is now 0. render.work_light still draws interiors as plain
-- texture.
--
-- Defaults are changed only where nobody has changed the value.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('streaming.memory_budget_mb', 'streaming', 'int', '3072', '3072', 1, 256, 16384, NULL,
    'GPU memory kept for loaded tiles, models and textures; past it the farthest, least recently used go first'),
('render.wmo_interior_light', 'render', 'string', 'lightmap', 'lightmap', 1, NULL, NULL, 'lightmap,vertex',
    'WMO interiors: lightmap = texture x light map (the client default), vertex = texture x MOCV x 2');

UPDATE settings SET value = '0', default_value = '0',
    description = 'WMO interiors: factor on the WMO''s ambient colour (MOHD) added to the light map or MOCV; the client adds none (0)'
    WHERE setting_key = 'render.wmo_interior_ambient' AND value = default_value;
UPDATE settings SET default_value = '0',
    description = 'WMO interiors: factor on the WMO''s ambient colour (MOHD) added to the light map or MOCV; the client adds none (0)'
    WHERE setting_key = 'render.wmo_interior_ambient';

UPDATE settings SET value = '300', default_value = '300',
    description = 'Fine terrain is loaded within the view distance plus this margin (yards); released only past the memory budget'
    WHERE setting_key = 'streaming.preload_margin' AND value = default_value;
UPDATE settings SET value = '600', default_value = '600',
    description = 'Loads that have not started are dropped beyond the view distance plus this margin (yards)'
    WHERE setting_key = 'streaming.evict_margin' AND value = default_value;
UPDATE settings SET value = '1500', default_value = '1500',
    description = 'WMO buildings are loaded inside this distance to their bounding box (yards)'
    WHERE setting_key = 'lod.wmo_preload_radius' AND value = default_value;
UPDATE settings SET value = '1800', default_value = '1800',
    description = 'Queued WMO loads are dropped beyond this distance (yards); loaded ones stay until the memory budget'
    WHERE setting_key = 'lod.wmo_unload_radius' AND value = default_value;
UPDATE settings SET description = 'WMO buildings are drawn inside this distance to their bounding box (yards), and never beyond the fog'
    WHERE setting_key = 'lod.wmo_render_radius';

UPDATE settings_version SET version = version + 1 WHERE id = 1;
