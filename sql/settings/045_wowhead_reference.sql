-- AlphaMapsEdit settings database: the Wowhead Classic reference (2026-12-11), our own tables (alpha-core's data is
-- never touched). app/wowhead/owner.py is their one owner.
--
-- wowhead_reference: what the user pasted from a Wowhead Classic NPC or object page (nothing is fetched), read by
-- app/wowhead/parse.py: data is JSON {zones: [{zone, points: [[x %, y %]], paths: [[[x %, y %]]]}]} on the zone's
-- 1.12 map; pasting the same NPC again replaces it (the manual refresh). Kept here so it works offline.
-- wowhead_calibration: per zone, a least-squares fit from Wowhead points to our spawns of the same entry, with the
-- median error before (the zone's bounds) and after (the fit) in yards; use_fit when the fit is the better one.
-- edit.wowhead_overlay is not a setting: the overlay's on/off is the map layers' choice, kept per browser.

CREATE TABLE IF NOT EXISTS wowhead_reference (
    kind         VARCHAR(8)    NOT NULL,
    entry        INT UNSIGNED  NOT NULL,
    name         VARCHAR(255)  NULL,
    format       VARCHAR(16)   NOT NULL,
    data         MEDIUMTEXT    NOT NULL,
    source_sha1  CHAR(40)      NOT NULL,
    pasted_at    TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (kind, entry),
    KEY idx_name (name(64))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS wowhead_calibration (
    zone           INT UNSIGNED  NOT NULL,
    a              DOUBLE        NOT NULL,
    b              DOUBLE        NOT NULL,
    c              DOUBLE        NOT NULL,
    d              DOUBLE        NOT NULL,
    pairs          INT UNSIGNED  NOT NULL,
    median_before  DOUBLE        NOT NULL,
    median_after   DOUBLE        NOT NULL,
    max_after      DOUBLE        NOT NULL,
    use_fit        TINYINT(1)    NOT NULL DEFAULT 0,
    updated_at     TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (zone)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

UPDATE settings_version SET version = version + 1 WHERE id = 1;
