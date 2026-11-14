# sql/

SQL that AlphaMapsEdit itself owns.

- `settings/`: migrations of the settings database. The files are named `NNN_description.sql`
  and run in number order by `app/bootstrap/migrations.py`, at every start and through
  `make db-init` / `make db-migrate`. Versions that have run are kept in `schema_version`.
- **Never** change a file that has already run anywhere. Add a new file with the next number.
- If you change `settings` by hand, also run
  `UPDATE settings_version SET version = version + 1 WHERE id = 1;` so the browsers notice.

**Does not live here:** alpha-core's schemas. The editor never creates or changes alpha-core's databases.
