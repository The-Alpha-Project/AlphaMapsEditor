-- AlphaMapsEdit settings database: the RAM tier budget follows the browser by default.
--
-- 0 = automatic: 32 GB in Firefox-based browsers (Waterfox held more than the
-- 48 GB tried), 8 GB in Chromium (about 16 GB per tab). Any other value is used
-- as it is. The value changes too unless someone set it.

UPDATE settings SET value = '0' WHERE setting_key = 'streaming.ram_budget_mb' AND value = default_value;
UPDATE settings SET default_value = '0',
    description = 'Megabytes of decoded tiles, models and textures kept in the tab; 0 = automatic (32 GB Firefox, 8 GB Chromium)'
    WHERE setting_key = 'streaming.ram_budget_mb';

UPDATE settings_version SET version = version + 1 WHERE id = 1;
