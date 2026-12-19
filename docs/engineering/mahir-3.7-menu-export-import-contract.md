# Mahir parity slice 3.7 — Menu export / import: contract

Module: POS menu setup (export) and data-import (import). Requirement: docs/requirements/mahir-parity/3-menu.md, rows "Export" and "Import" (PKQ-109 approved scope). Design: "Menu setup design (Phase 3)", artboard "Changes (3.5+3.7)" (Export card: four tick boxes and one Download; Import card: "the same file, changed, back in; first a check, then Save").

Status: **export and import built** (import: migration 202612310270, allocated by the Master 2026-12-19). Routine choices are marked **DEFAULT (Master)**.

## E. Export

E-1 **Route.** `GET /api/pos/menu/export.csv?part=categories|items|addons|deals` (no other query key; strict, 400 VALIDATION_ERROR). Answer 200 `text/csv; charset=utf-8`, `content-disposition: attachment; filename="menu-<part>.csv"`, header `X-Menu-Version` (the version read before the rows). Each part is one SQL statement (one snapshot).

E-2 **One file per part** — DEFAULT (Master). The data-import format is one file per kind with fixed columns (ADR-0017 D-01); a file with a type column would not fit it. The four parts are the design's four tick boxes; the screen's Download fetches one file per ticked part.

E-3 **File shape.** The existing CSV helpers (`platform/text/csv.ts`, shared with the order and wastage exports): UTF-8 **with BOM** (Excel shows the Urdu names), comma, CRLF, a header row, formula-safe text cells, plain number cells. No new library. The data-import parser already removes the BOM, so the file can be read back.

E-4 **Permission: `menu.view`** (403 FORBIDDEN otherwise), checked before the query is parsed. **Prices are in the file with `menu.view`**: today prices are guarded by `menu.view` (GET /api/pos/menu/prices and the selling menu show them); the O-4 rule (pos-1-contract O-4) guards only *who changed a price and when*, so the export has **no** "last changed" / "changed by" columns and never reads price history. No cost, no recipe, no stock data.

E-5 **Branch.** Every statement is `WHERE … branch_id = auth.branchId`; another branch's records are never in the file.

E-6 **Columns** (fixed; a unit test lists them). Records are referred to by code or name, never by database id — DEFAULT (Master), same as the import templates.

| Part | One row per | Columns |
|---|---|---|
| categories | category | `name, name_ur, sort_order, color, active` |
| items | size of an item or a deal (an item / deal without a size: one row, size columns empty) | `code, kind, name, name_ur, category, department, item_active, available, size, size_name_ur, variant, price, size_sort_order, size_active` |
| addons | add-on (a group without add-ons: one row, add-on columns empty) | `group, group_name_ur, min_select, max_select, group_active, addon, addon_name_ur, price, addon_active` |
| deals | option of a deal part | `deal_code, deal, part, part_name_ur, part_kind, quantity, part_active, option_item_code, option_item, option_size, extra_price, option_active` |

DEFAULT (Master): inactive records are included (with their `active` column false) so the file is the whole menu; deals are in the items part too (their one size carries the deal price) and their parts in the deals part; `active` / `available` are `true` / `false`; prices as stored (two decimals); timing (3.4) and item ↔ add-on group links are not exported in this slice (not in the requirement's list).

E-7 **Order.** categories: sort_order, name; items: category sort_order, category name, item sort_order, item name, size sort_order, size name; addons: group sort_order, group name, add-on sort_order, add-on name; deals: deal name, part sort_order, option sort_order. Ties by id.

E-8 **Size limit.** At most 20 000 data rows per file (the import's row limit, so a file can be read back); more answers 400 `MENU_EXPORT_TOO_LARGE` — DEFAULT (Master). A menu that large is not expected.

E-9 **Screen.** Menu setup gets an **Export** button that opens the design's card: four tick boxes (all ticked), **Download**. Shown to users with `menu.view`. A failed download shows the server's message; nothing is faked.

## I. Import

I-0 **Migration 202612310270_menu_import_kinds.** `import_batch_kind_check` gains `menu_sizes` and `menu_prices` (the guarded pattern of 202612310090 section 3: the Up checks the current text first). Its Down refuses while a batch of either kind exists (`Rollback of slice 3.7 refused`). Nothing else changes: price history (source IMPORT + `import_batch_id`) and `menu_audit.import_batch_id` already allowed imports; the runtime grants already cover every write (no change to runtime-grants.sql).

The requirement text that named kinds `menu_category`, `menu_item`, `menu_addon_group` was wrong (the only menu-related kind was `menu_recipes`); 3-menu.md is corrected.

I-1 **Kinds, rows and writes.**
- `menu_sizes`: the columns of the items export (required in the header: `code`, `size`). A row is one size, found by item `code` (any letter case) + `size` name (name key). It changes `size_name_ur`, `variant` (variant name; empty = no variant), `size_active` (`true` / `false`) and `price`.
- `menu_prices`: the columns of the items **and** addons exports (required: `price`). A row is a size (`code` + `size`) or an add-on (`group` + `addon`), never both. It changes `price` only.
- Every other column may be left as exported or empty; a different value is an ERROR ("this import does not change …; leave it as exported or change it on the menu screen") — DEFAULT (Master), so an edit is never silently ignored. Names are compared by name key, numbers by value, flags case-insensitively. The export's formula guard (`'` before `= + - @`) is removed when reading (`csvTextValue`, next to the shared CSV writer). Only that one added `'` is removed, never a `'` that is part of the value: the shared writer (rule 1) also adds one `'` before a text that already starts with `'` (any number, marks between) followed by `= + - @` (e.g. a name stored as `'=x` is written `''=x`), so every exported text reads back exactly (3.7 review; unit test). A `'` before any other character is kept as typed.
- Statuses: `UPDATE` (something changes), `UNCHANGED`, `ERROR`. The same size or add-on twice in a file is an ERROR on the later row — DEFAULT (Master). An export row of an item without sizes / a group without add-ons is `UNCHANGED` ("nothing to change"). An item without a code: ERROR "give the item a code". A row of the other form's columns: ERROR.
- Empty cells — DEFAULT (Master): empty `price` / `size_active` = not changed; empty `size_name_ur` / `variant` = none (as the export writes a missing value), only when that column is in the file.
- The writers' rules are checked in the preview too: a deal's size is not switched off or linked to a variant; a new variant link needs an active variant; an active item keeps at least one active size after the whole file.
- Same preview / commit flow, checksum (the parts `menuSizes` + `menuVariants`, or `menuSizes` + `menuAddons`, POS-owned SQL in `pos/persistence/menu-export-store.ts`), import lock and `import_batch` row (`rows_new` = UPDATE rows, `rows_skipped` = the rest). The batch id is chosen first so the price history and audit rows point to it (deferred foreign keys).
- Writes: POS's `applyMenuImport` (`PosRepository`, contract type `pos/domain/menu-import.ts`) = **one `menuWrite`** (version raised once): `writeSizeUpdate` per size (sizes switched on first), one `writePriceChanges` (expected_price = the preview's price; history source IMPORT + batch id; PRICES audit row with the batch id), SIZE audit rows with the batch id, one `IMPORT` audit row. A file that changes nothing writes no menu change. A writer refusal is `422 IMPORT_ROW_FAILED` with the row: for a size, the row of that size; for a price, the row of the change `writePriceChanges` names (the first of `details.targets` of its 404 / 409, or the index of its 400), the first price row only if it names none (3.7 review).
- Module boundary: POS offers data-import the **menu-import port** (`MenuImportPort` / `PosRepository.applyMenuImport`, and the POS-owned snapshot SQL `MENU_IMPORT_SNAPSHOT_SQL` that data-import runs inside its import transaction); recorded in [MODULE-BOUNDARIES.md](../architecture/MODULE-BOUNDARIES.md) (POS record). Only POS code writes `menu_*` tables.
- Permissions: `data.import` (Owner only), plus `menu.price` for a price change and `menu.manage` for a size change (the screens' rules). Preview: such rows are ERROR; commit: `403 FORBIDDEN` before anything is written.
- Screen: the two kinds are steps 10 and 11 of Administration → Data import (templates = the export's header rows), with the UPDATE / UNCHANGED counts.

## Open questions for the owner

None. The import adds no business rule: it uses the screens' own permissions and writers.
