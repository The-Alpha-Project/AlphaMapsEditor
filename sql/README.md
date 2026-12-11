# sql/

SQL that AlphaMapsEdit itself owns.

- `settings/`: migrations of the settings database. The files are named `NNN_description.sql`
  and run in number order by `app/bootstrap/migrations.py`, at every start and through
  `make db-init` / `make db-migrate`. Versions that have run are kept in `schema_version`.
- `settings/pending/`: migrations of a step not approved yet. Only the test settings database
  (`make test-db`) runs them; the app never reads the folder.
- **Approving migrations: by number only.** `make promote-migration N="043 044"` moves exactly those
  files up into `settings/`. It refuses a missing or malformed number, one already approved, and a
  number while a lower one stays pending (the real database would then never run the lower one).
  **Never move `pending/` as a whole** (no `git mv pending/*`): a file in `settings/` reaches the real
  settings database on the app's next status check, within minutes, and cannot be taken back.
- `make migrations-status`: every migration as pending or approved, and whether the test and the real
  settings database have applied it (SKIPPED: below the database's highest version, never applied).
- **Never** change a file that has already run anywhere. Add a new file with the next number.
- If you change `settings` by hand, also run
  `UPDATE settings_version SET version = version + 1 WHERE id = 1;` so the browsers notice.

**Does not live here:** alpha-core's schemas. The editor never creates or changes alpha-core's databases.
