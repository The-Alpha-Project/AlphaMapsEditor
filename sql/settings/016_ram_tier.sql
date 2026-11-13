-- AlphaMapsEdit settings database: the RAM tier (step 3.6).
--
-- Decoded worker results are kept in the tab's memory up to this budget
-- (web/workers/ram_tier.js), so data the GPU budget released comes back
-- without a fetch or a decode. Measured per-tab limits: Chromium about 16 GB,
-- Waterfox above 48 GB; 8 GB is half of Chromium's.

INSERT IGNORE INTO settings
    (setting_key, category, value_type, value, default_value, is_live, min_value, max_value, allowed_values, description)
VALUES
('streaming.ram_budget_mb', 'streaming', 'int', '8192', '8192', 1, 0, 65536, NULL,
    'Megabytes of decoded tiles, models and textures kept in the tab memory (Chromium allows about 16 GB per tab)');

UPDATE settings_version SET version = version + 1 WHERE id = 1;
