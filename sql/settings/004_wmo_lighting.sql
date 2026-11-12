-- AlphaMapsEdit settings database: WMO interior lighting (decided in step 2.6e, used in step 3).
--
-- Interior groups (no exterior flag 0x08) carry baked light in MOCV; the
-- client draws them as texture x (MOCV x 2 + ambient), where ambient is the
-- WMO's own ambient colour (MOHD) times render.wmo_interior_ambient.
-- Exterior groups never use MOCV (it is all zero there).
-- render.work_light switches interiors to plain texture, for editing in dark rooms.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('render.wmo_interior_ambient', 'render', 'float', '1.0', '1.0', 1, 0, 8, NULL,
    'WMO interiors: factor on the WMO''s ambient colour, added to the baked light (texture x (MOCV x 2 + ambient x factor))'),
('render.work_light',           'render', 'bool',  'false', 'false', 1, NULL, NULL, NULL,
    'Work light: draw WMO interiors with plain texture, without baked light');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
