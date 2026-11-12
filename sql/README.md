# sql/

SQL som AlphaMapsEdit själv äger.

- `settings/` – migreringar för inställningsdatabasen. Filerna heter `NNN_beskrivning.sql`
  och körs i nummerordning av `app/bootstrap/migrations.py`, vid varje start och via
  `make db-init` / `make db-migrate`. Körda versioner sparas i `schema_version`.
- Ändra **aldrig** en fil som redan körts någonstans. Lägg till en ny fil med nästa nummer.
- Ändrar du `settings` för hand: kör också
  `UPDATE settings_version SET version = version + 1 WHERE id = 1;` så att webbläsarna märker det.

**Bor inte här:** alpha-cores scheman. Editorn skapar eller ändrar aldrig alpha-cores databaser.
