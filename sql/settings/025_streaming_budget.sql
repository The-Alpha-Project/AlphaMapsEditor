-- AlphaMapsEdit settings database: one streaming budget per frame (step 3.6).
--
-- streaming.attach_budget_ms used to be each streamer's own budget (terrain, WMOs, doodads, NPCs and game
-- objects); entering Stormwind they added up. It is now shared by all of them each frame
-- (web/streaming/streaming_budget.js); each still gets at least 0.5 ms.

UPDATE settings SET description =
    'PPE: milliseconds per frame all streamers together spend adding loaded objects to the scene (each at least 0.5)'
    WHERE setting_key = 'streaming.attach_budget_ms';

UPDATE settings_version SET version = version + 1 WHERE id = 1;
