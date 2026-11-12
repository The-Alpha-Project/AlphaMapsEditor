-- AlphaMapsEdit settings database: extractor settings.
--
-- Read by `make extract` when it starts; a change applies from the next run.
-- Command-line options (make extract EXTRACT_ARGS="--workers 8") override them.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('extract.workers',            'extract', 'int', '4', '4', 1, 1, 64, NULL,
    'Parallel processes in make extract (applies from the next run)'),
('extract.png_compress_level', 'extract', 'int', '6', '6', 1, 0, 9, NULL,
    'PNG zlib level for baked textures: 1 is about 3x faster than 6 and 9 % larger (applies from the next run; a change re-encodes every texture)');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
