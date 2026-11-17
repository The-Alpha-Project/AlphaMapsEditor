-- AlphaMapsEdit settings database: live editing (step 4).
--
-- Every value being edited in a panel shows in 3D at once (the draft's preview); an expensive one (entry,
-- display, model, equipment, mount) after edit.preview_delay_ms of quiet. Number fields step with the mouse wheel
-- and Up/Down by these sizes (x10 with Shift, /10 with Ctrl); the move and rotate tool (step 4.5b) uses the same.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('edit.preview_delay_ms', 'edit', 'int', '200', '200', 1, 0, 2000, NULL,
    'Quiet time before an expensive value (entry, display, model, equipment, mount) is previewed while typing'),
('edit.step_yards', 'edit', 'float', '0.5', '0.5', 1, 0.001, 100, NULL,
    'Step of a position field (wheel, Up/Down; Shift x10, Ctrl /10), and of the move tool'),
('edit.step_degrees', 'edit', 'float', '5', '5', 1, 0.01, 180, NULL,
    'Step of an orientation field (wheel, Up/Down; Shift x10, Ctrl /10), and of the rotate tool'),
('edit.step_scale', 'edit', 'float', '0.05', '0.05', 1, 0.0001, 10, NULL,
    'Step of a size or scale field (wheel, Up/Down; Shift x10, Ctrl /10)');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
