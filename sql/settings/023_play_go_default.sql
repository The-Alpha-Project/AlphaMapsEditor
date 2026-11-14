-- AlphaMapsEdit settings database: render.play_still_go_types becomes a manual
-- override with no types by default (game objects now play the client's own
-- sequence choice). A value someone changed is kept.

UPDATE settings
SET default_value = '', value = IF(value = '0,1,3,6,9', '', value)
WHERE setting_key = 'render.play_still_go_types';

UPDATE settings_version SET version = version + 1 WHERE id = 1;
