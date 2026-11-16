-- AlphaMapsEdit settings database: the game object inspector (step 4).
--
-- A right-click on the 3D view that moves no further than inspector.click_tolerance_px before the button is let
-- go inspects what is under the pointer; a longer drag turns the camera as before. Panels (the inspector's and
-- later ones) dock on the right, below the minimap, ui.panel_width_px wide. The selected object is outlined in
-- inspector.highlight_color.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('inspector.click_tolerance_px', 'inspector', 'int', '4', '4', 1, 0, 40, NULL,
    'A right-click that moves at most this many pixels inspects; a longer drag turns the camera'),
('inspector.highlight_color', 'inspector', 'string', '#9be7ff', '#9be7ff', 1, NULL, NULL, NULL,
    'Colour of the outline around the selected object'),
('ui.panel_width_px', 'ui', 'int', '360', '360', 1, 260, 720, NULL,
    'Width of the panels docked on the right (the inspector)');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
