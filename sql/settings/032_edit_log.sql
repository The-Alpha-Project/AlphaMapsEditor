-- AlphaMapsEdit settings database: the change log of saved edits (step 4.3).
--
-- app/edits/service.py writes one edit_batch row per save and one edit_change row per changed column, in the same
-- transaction as alpha-core's rows (both databases are on one MariaDB server). Both tables must be InnoDB: the
-- service refuses to save otherwise. affected: JSON {keys: {owner: [key]}, tiles: {owner: [[map, row, col]]}},
-- what other pages reload. row_key: JSON of the primary key; old_value and new_value: JSON of the column's values.

CREATE TABLE IF NOT EXISTS edit_batch (
    id        BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    saved_at  TIMESTAMP(3)    NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    client    VARCHAR(64)     NOT NULL,
    affected  TEXT            NOT NULL,
    PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS edit_change (
    id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    batch_id     BIGINT UNSIGNED NOT NULL,
    owner        VARCHAR(32)     NOT NULL,
    db_name      VARCHAR(64)     NOT NULL,
    table_name   VARCHAR(64)     NOT NULL,
    row_key      VARCHAR(255)    NOT NULL,
    column_name  VARCHAR(64)     NOT NULL,
    old_value    TEXT            NULL,
    new_value    TEXT            NULL,
    PRIMARY KEY (id),
    KEY idx_batch (batch_id),
    KEY idx_row (table_name, row_key(64)),
    CONSTRAINT fk_edit_change_batch FOREIGN KEY (batch_id) REFERENCES edit_batch (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
