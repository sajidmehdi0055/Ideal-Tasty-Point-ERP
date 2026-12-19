# Data import — API contract (ADR-0017 D-01)

Decision: [ADR-0017](../decisions/ADR-0017-data-import-demo-data-backup.md) D-01. File format, columns and reference rules: [backend/import-templates/README.md](../../backend/import-templates/README.md). Error shape as everywhere else: `{ "error": CODE, "message": text, ...details }`. Backend and frontend both follow this file; changes need the Master.

## Permission

`data.import` — group *Administration*, **Owner only** (never grantable, never stored in `role_permission`; it appears in `GET /api/permissions` with `owner_only: true`). Every other user gets `403 FORBIDDEN` on both endpoints, checked before the request body is read. Show the Import screen only when `CurrentUser.permissions` contains `data.import`.

## Flow

1. The Owner picks a kind and a file. The frontend reads the file as text (`await file.text()`; a non-UTF-8 file then contains U+FFFD and is refused by the server).
2. `POST /api/admin/imports/preview` → statuses per row. Show them; nothing is written.
3. The Owner fixes errors in the file (and previews again) or confirms the possible duplicates.
4. `POST /api/admin/imports/commit` with the **same** file text, kind and the preview's `checksum` → all new rows in one transaction, or nothing.

Files are imported one kind at a time in this order: `units`, `brands`, `suppliers`, `locations`, `items`, `pack_variants`, `opening_stock` (a file can only refer to records that are already in the database, or — for a freezer's `parent` — to an earlier row of the same file).

Both requests accept a JSON body up to 6 MB (these two routes only); the CSV text itself may be at most 5 MB (UTF-8 bytes) and 20 000 data rows.

## Types

```ts
type ImportKind = 'units' | 'brands' | 'suppliers' | 'locations' | 'items' | 'pack_variants' | 'opening_stock';
type RowStatus = 'NEW' | 'ALREADY_EXISTS' | 'DUPLICATE_IN_FILE' | 'POSSIBLE_DUPLICATE' | 'ERROR'
  | 'UPDATE' | 'UNCHANGED';               // Mahir 3.7 menu_sizes / menu_prices only (mahir-3.7 contract I-1)

interface ImportRow {
  row: number;                         // spreadsheet row number; the header is row 1
  status: RowStatus;
  values: Record<string, string>;      // the row's values by column name, trimmed
  issues: { field: string | null; message: string }[];
  // ERROR: one entry per problem (field = column, or null for the whole row)
  // ALREADY_EXISTS / DUPLICATE_IN_FILE / POSSIBLE_DUPLICATE: one entry saying what it matches
  // NEW: empty
}

interface ImportPreview {
  kind: ImportKind;
  file_name: string;
  file_sha256: string;                 // SHA-256 (hex) of the CSV text as UTF-8
  checksum: string;                    // hex; send back unchanged to /commit
  columns: string[];                   // the file's columns, normalised (trimmed, lower case)
  summary: { total: number; new: number; already_exists: number; duplicate_in_file: number; possible_duplicate: number; error: number;
    update: number; unchanged: number };  // 3.7: UPDATE / UNCHANGED rows (0 for the other kinds)
  rows: ImportRow[];                   // every data row, in file order (blank rows are left out)
}

interface ImportBatch {
  id: string;                          // import_batch id
  kind: ImportKind;
  file_name: string;
  file_sha256: string;
  rows_total: number;                  // all data rows
  rows_new: number;                    // created (NEW + confirmed POSSIBLE_DUPLICATE)
  rows_skipped: number;                // ALREADY_EXISTS + DUPLICATE_IN_FILE
  branch_id: string;
  actor_user_id: string;
  created_at: string;                  // ISO timestamp
}
```

## `POST /api/admin/imports/preview`

Request:

```json
{ "kind": "brands", "file_name": "brands.csv", "csv": "name\nShahi Spices\nGeneric / No Brand\nShahi Spices\nshahi-spices\nمہک مصالحہ\n" }
```

`file_name`: 1–255 characters, no control characters (stored in the import log; the frontend sends `file.name`). Unknown properties are refused.

Response `200`:

```json
{
  "kind": "brands",
  "file_name": "brands.csv",
  "file_sha256": "5f0c…",
  "checksum": "9b2e…",
  "columns": ["name"],
  "summary": { "total": 5, "new": 2, "already_exists": 1, "duplicate_in_file": 1, "possible_duplicate": 1, "error": 0 },
  "rows": [
    { "row": 2, "status": "NEW", "values": { "name": "Shahi Spices" }, "issues": [] },
    { "row": 3, "status": "ALREADY_EXISTS", "values": { "name": "Generic / No Brand" },
      "issues": [{ "field": "name", "message": "Already exists: \"Generic / No Brand\"" }] },
    { "row": 4, "status": "DUPLICATE_IN_FILE", "values": { "name": "Shahi Spices" },
      "issues": [{ "field": "name", "message": "Same as row 2" }] },
    { "row": 5, "status": "POSSIBLE_DUPLICATE", "values": { "name": "shahi-spices" },
      "issues": [{ "field": "name", "message": "Looks like row 2; confirm to import it as a new record" }] },
    { "row": 6, "status": "NEW", "values": { "name": "مہک مصالحہ" }, "issues": [] }
  ]
}
```

An `ERROR` row, e.g. for pack variants:

```json
{ "row": 7, "status": "ERROR", "values": { "item": "Ghee", "brand": "Old Brand", "pack_unit": "TIN", "conversion_factor": "16" },
  "issues": [{ "field": "brand", "message": "Brand \"Old Brand\" is inactive" }] }
```

### Statuses

Decided in this order for each row:

1. `ERROR` — the row has the wrong number of values, a required value is empty, or the record it describes cannot be identified (unknown or ambiguous item / brand / unit / location, invalid conversion factor).
2. `ALREADY_EXISTS` — the record is already in the database (same name ignoring letter case and surrounding spaces; pack variant: same item, brand, pack unit and factor; opening stock: same item and location already has opening stock). Skipped, never overwritten; other values of the row are not checked.
3. `DUPLICATE_IN_FILE` — an earlier row of the file is the same record. Skipped.
4. `ERROR` — any other problem: a value fails the screen's rule (same Zod schema as the screen), an inactive reference (ADR-0016), a freezer's parent that is missing, inactive or not a store/kitchen, opening stock for a pair that already has other stock entries.
5. `POSSIBLE_DUPLICATE` — units, brands, suppliers, locations, items: the name equals an existing record's or an earlier new row's name once letter case, spaces and punctuation are ignored (Unicode compatibility forms folded). Urdu / English synonyms are not detected.
6. `NEW`.

### Errors (whole file)

| Status | `error` | When | Extra fields |
|---|---|---|---|
| 400 | `VALIDATION_ERROR` | Body shape: unknown `kind`, empty `file_name`, missing `csv`, unknown property | `issues` |
| 400 | `IMPORT_NOT_UTF8` | The text contains U+FFFD or a lone surrogate (file was not UTF-8) | — |
| 413 | `IMPORT_FILE_TOO_LARGE` | CSV text over 5 MB (UTF-8 bytes) | `max_bytes` |
| 413 | `INVALID_REQUEST` | Whole JSON body over 6 MB | — |
| 400 | `IMPORT_CSV_MALFORMED` | Broken quoting: unclosed quote, text after a closing quote, `"` inside an unquoted value | `line` |
| 400 | `IMPORT_EMPTY_FILE` | No header row | — |
| 400 | `IMPORT_TOO_MANY_COLUMNS` | The header has more than 100 columns (checked before the other column checks) | `max_columns` |
| 400 | `IMPORT_DUPLICATE_COLUMNS` | A column name appears twice | `columns` |
| 400 | `IMPORT_UNKNOWN_COLUMNS` | A column that is not in the template | `columns` |
| 400 | `IMPORT_MISSING_COLUMNS` | A required column is missing | `columns` |
| 400 | `IMPORT_NO_ROWS` | Header but no data rows | — |
| 400 | `IMPORT_TOO_MANY_ROWS` | More than 20 000 data rows (blank rows not counted); the file is not read past row 20 001 | `max_rows` |
| 401 | `UNAUTHENTICATED` | No valid session | — |
| 403 | `FORBIDDEN` | Caller lacks `data.import` | — |
| 403 | `PASSWORD_CHANGE_REQUIRED` | As for every API (identity 1A) | — |

## `POST /api/admin/imports/commit`

Request — the preview request plus:

```json
{
  "kind": "brands", "file_name": "brands.csv", "csv": "…exactly the previewed text…",
  "checksum": "9b2e…",
  "confirmed_rows": [5]
}
```

`checksum`: the preview's value (64 hex characters). `confirmed_rows` (optional): row numbers of `POSSIBLE_DUPLICATE` rows the Owner confirms as new records.

Response `201` (`ImportBatch`):

```json
{
  "id": "4b0b6a8e-…", "kind": "brands", "file_name": "brands.csv", "file_sha256": "5f0c…",
  "rows_total": 5, "rows_new": 3, "rows_skipped": 2,
  "branch_id": "branch-main", "actor_user_id": "e0a8…", "created_at": "2026-12-09T10:00:00.000Z"
}
```

The server takes the import lock (one commit at a time; it does not wait for it — while another commit holds it the answer is `409 IMPORT_BUSY`), re-reads the file and the database, and refuses if anything is off. A file whose rows are all `ALREADY_EXISTS` / `DUPLICATE_IN_FILE` can still be committed: it creates nothing and records the batch (`rows_new: 0`). Every created row goes through the screen's service, so it writes the screen's normal audit row with the Owner as actor; the `import_batch` row is written in the same transaction.

### Errors

All preview errors above, plus — in this order, and in every case **nothing is written**:

| Status | `error` | When | Extra fields |
|---|---|---|---|
| 400 | `VALIDATION_ERROR` | `checksum` not 64 hex characters; `confirmed_rows` not whole numbers ≥ 2 | `issues` |
| 409 | `IMPORT_BUSY` | Another import commit is running right now (any kind, any branch). Message: "Another import is running; try again in a moment". Send the same commit again a moment later; the preview stays valid unless that other import changed the records this kind depends on (then `IMPORT_PREVIEW_STALE`). | — |
| 409 | `IMPORT_PREVIEW_STALE` | The file, the kind, or the database records this kind depends on changed since the preview (also: another import was committed first). Preview again. | — |
| 422 | `IMPORT_HAS_ERRORS` | At least one row is `ERROR` | `rows` (row numbers) |
| 422 | `IMPORT_CONFIRMATION_INVALID` | A confirmed row is not `POSSIBLE_DUPLICATE` | `rows` |
| 422 | `IMPORT_UNCONFIRMED_DUPLICATES` | A `POSSIBLE_DUPLICATE` row is not confirmed (to skip it, delete it from the file and preview again) | `rows` |
| 422 | `IMPORT_ROW_FAILED` | A service refused a row while inserting (e.g. someone created the same record on a screen a moment earlier); the whole file was rolled back | `row`, `reason` (the service's error code, e.g. `DUPLICATE_BRAND_NAME`) |
| 500 | `INTERNAL_ERROR` | Unexpected database failure; rolled back | — |

Two commits at the same time: the one that gets the lock imports; the other gets `409 IMPORT_BUSY` at once, or — if it arrives after the first has finished — `409 IMPORT_PREVIEW_STALE` when the first changed the records it depends on. Nothing is inserted twice. A commit never waits for the lock while holding a database connection, and every read made during the import runs inside the import's own transaction (one connection per commit), so imports cannot use up the connection pool and block the rest of the API.

## Frontend notes

- Keep the file text in memory between preview and commit and send exactly the same text; do not re-read the file.
- Show the summary counts, a filter by status, and the issues per row with their column. Disable *Import* while `summary.error > 0`; for `POSSIBLE_DUPLICATE` rows show a "Import as new" tick box that fills `confirmed_rows`.
- On `409 IMPORT_BUSY` show one plain sentence and a *Try again* button that sends the same commit again;
- On `409 IMPORT_PREVIEW_STALE` show the message and run the preview again; on any 422 show the rows named in `rows` / `row`.
- After success show `rows_new` created and `rows_skipped` skipped.
- Template files to offer for download: `backend/import-templates/<kind>.csv` (serve them as static files or copy them into the frontend build; header row only).
