-- AlphaMapsEdit settings database: base schema.
-- Run by app/bootstrap/migrations.py inside the settings database.
-- The runner records each file in schema_version; never edit a file that has
-- been applied anywhere. Add a new NNN_*.sql instead.

CREATE TABLE IF NOT EXISTS schema_version (
    version     INT UNSIGNED NOT NULL,
    filename    VARCHAR(255) NOT NULL,
    applied_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per setting. `value` is stored as text and parsed by value_type.
-- is_live = 1: the client applies the change at once (SSE, no page reload).
-- is_live = 0: the change takes effect after `make restart`.
CREATE TABLE IF NOT EXISTS settings (
    setting_key     VARCHAR(64)  NOT NULL,
    category        VARCHAR(32)  NOT NULL,
    value_type      ENUM('int', 'float', 'bool', 'string') NOT NULL,
    value           VARCHAR(255) NOT NULL,
    default_value   VARCHAR(255) NOT NULL,
    is_live         TINYINT(1)   NOT NULL DEFAULT 1,
    min_value       DOUBLE       NULL,
    max_value       DOUBLE       NULL,
    allowed_values  VARCHAR(255) NULL COMMENT 'Comma-separated; NULL = any value',
    description     VARCHAR(255) NOT NULL,
    updated_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (setting_key),
    KEY idx_category (category)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A single counter, bumped by the settings owner in the same transaction as
-- every change. The app polls it and sends "settings changed, version N" over SSE.
-- If you edit `settings` by hand, also run:
--   UPDATE settings_version SET version = version + 1 WHERE id = 1;
CREATE TABLE IF NOT EXISTS settings_version (
    id       TINYINT UNSIGNED NOT NULL,
    version  BIGINT UNSIGNED  NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT chk_single_row CHECK (id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO settings_version (id, version) VALUES (1, 1);
