-- AlphaMapsEdit settings database: WMO groups without light (step 4).
--
-- A few WMO groups the client ships have no light at all: every light map black and every vertex colour zero
-- (the extractor lists them as the data issue wmo_group_without_light; Blackrock's blackrock2.wmo is one). The
-- client lights them as interior groups, so they draw black. render.light_unlit_wmo_groups lights only those
-- groups as exterior groups instead (the sun and ambient light from lights.lit, like the terrain around them),
-- whatever render.work_light and the other light settings say. Off by default: the client's look.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('render.light_unlit_wmo_groups', 'render', 'bool', 'false', 'false', 1, NULL, NULL, NULL,
    'Light WMO groups without light (black light maps, zero vertex colours) by the sun, as exterior groups');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
