# ADR-0017: Phase 3 — data import tool, demo data, backup and restore

Date: 2026-12-09
Status: **APPROVED** — owner instructions in the Claude chat, 2026-12-09: "abhi k liay dummy data dalty han" (for now we use dummy data; real Candela data comes later, Q-021) and "tum baqi kam kr lo" (do the remaining work). Technical design by the Master. Backup frequency and retention are defaults (Q-022 still open).
Scope: Phase 3A (import), 3C (backup / restore) of docs/engineering/ERP-ROADMAP.md, plus a demo data set. Phase 3B (real opening stock) and 3D (installation, Q-020) are not part of this ADR.

## D-01 Import through the application (Owner only)

- New permission `data.import` (**Owner only**, ADR-0015 catalog, group "Administration").
- Import files are **CSV, UTF-8, comma-separated, first row = column names**, one file per kind, in this order: `units`, `brands`, `suppliers`, `locations`, `items`, `pack_variants`, `opening_stock`. Excel files are saved as "CSV UTF-8" first (reading .xlsx would need a new dependency; not now).
- The column names and formats are fixed by templates in `backend/import-templates/` (one CSV per kind with the header row and a README). References between files use names / codes (e.g. a pack variant names its item by item name or ITM code, its brand by name, its pack unit by code), never database ids.
- Flow: **upload → preview → import**.
  - `POST /api/admin/imports/preview` (multipart or JSON body with the CSV text and the kind) parses and validates every row with the same Zod rules as the screens, resolves references against the database **and** earlier files of the same batch, and answers row by row: `NEW`, `DUPLICATE_IN_FILE`, `ALREADY_EXISTS` (same normalised name / code already in the database — skipped, never overwritten), or `ERROR` with the reason. Possible duplicates (names that differ only by case, spaces or punctuation) are flagged `POSSIBLE_DUPLICATE` for the Owner to decide; Urdu / English duplicates (INV-09) cannot be detected automatically and are not guessed.
  - `POST /api/admin/imports/commit` takes the same file and the preview's checksum; if the database changed since the preview the checksum check fails and a new preview is needed. It inserts all `NEW` rows of the file **in one transaction** through the same services as the screens (so every normal audit row is written), or nothing if any row fails. `ALREADY_EXISTS` and `DUPLICATE_IN_FILE` rows are skipped and reported.
  - Every commit writes an `import_batch` row (kind, file name, file SHA-256, row counts, actor, time) — append-only.
- Opening stock rows go through the existing opening-stock rule (once per item + location, ADR-0008); an item + location that already has opening stock is `ALREADY_EXISTS`.
- Limits: 5 MB per file, 20 000 rows.
- Importing into `erp_local` or any database with real data still needs owner approval (AGENTS.md); the tool itself does not change that rule.

## D-02 Demo data

- `backend/demo-data/` holds a complete, realistic **dummy** set in the template format (units, brands, suppliers, locations incl. the 2 stores, Upper / Lower kitchen and some freezers, about 60 items of a Pakistani restaurant, pack variants, opening stock). All names of suppliers are invented; nothing is real business data.
- It is loaded through the import tool (the same path real data will take), so it also tests the tool.
- A script `npm run demo:load` loads it into the database in `DATABASE_URL` and **refuses unless the database name ends in `_demo` or `_test`**, so it can never touch `erp_local` by mistake.

## D-03 Backup and restore

- Scripts for the owner's Windows machine (PowerShell) and Linux (bash), in `backend/scripts/backup/`:
  - `backup` — `pg_dump -Fc` of the ERP database (through `docker exec` when the database runs in the Compose container, or a local `pg_dump`), file named `itp-erp-<database>-<yyyyMMdd-HHmmss>.dump` in a backup folder, SHA-256 written next to it, backups older than the retention removed **only inside that folder and only files matching that name pattern**.
  - `restore-test` — restores a backup into a **new, separate** database (`<database>_restore_check`), compares table row counts with the source, prints the result and drops the check database. It never restores over an existing database.
  - Restoring over the real database is a documented manual procedure only (docs/engineering/BACKUP-RESTORE.md), because it is destructive and needs owner approval each time.
- Defaults (Q-022 open): daily at 23:30, keep 14 days, plus a copy the owner takes off-site weekly (USB / cloud folder). Scheduling instructions for Windows Task Scheduler.
- Backups contain password hashes and business data: the backup folder must not be inside the Git repository, and the scripts refuse a folder inside it.

## Not in this ADR

Mapping of real Candela / Mahir exports (D-10, Q-021), real opening stock day, installation (Q-020), automatic off-site upload.
