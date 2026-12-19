# Mahir parity slice 3.7 — Menu export / import: contract

Module: POS menu setup (export) and data-import (import). Requirement: docs/requirements/mahir-parity/3-menu.md, rows "Export" and "Import" (PKQ-109 approved scope). Design: "Menu setup design (Phase 3)", artboard "Changes (3.5+3.7)" (Export card: four tick boxes and one Download; Import card: "the same file, changed, back in; first a check, then Save").

Status: **export built; import STOPPED (needs a migration, see I-0).** Routine choices are marked **DEFAULT (Master)**.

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

## I. Import (STOPPED)

I-0 **Blocker: a migration is needed.** Every data-import commit writes an `import_batch` row, and price history rows of source IMPORT must point to it (`menu_price_history_import` check + foreign key). `import_batch.kind` is limited by `import_batch_kind_check` to `units, brands, suppliers, locations, items, pack_variants, opening_stock, menu_recipes, batch_recipes` (migration 202612310090). New kinds (proposed `menu_sizes`, `menu_prices`) can only be stored after a migration widens that check (same guarded pattern as 202612310090 section 3, with a Down that refuses when such batches exist). Migration numbers are allocated centrally, so the import part waits for the Master.

Note: 3-menu.md says the data-import kinds `menu_category`, `menu_item`, `menu_addon_group` exist. They do not exist in `backend/src/data-import/domain/kinds.ts` on main 3aef860 (the only menu-related kind is `menu_recipes`). The requirement text should be corrected, or the Master decides whether 3.7 also adds category / item kinds (more scope).

I-1 **Proposed design once the migration exists** (for the Master; not built):
- Kinds `menu_sizes` (columns of the items part, update by item `code` + `size` name: name_ur, variant, active, price) and `menu_prices` (`code, size, price` only; addon prices by `group, addon, price`) — the export files read back as is.
- Same preview / commit flow, checksum, lock and `import_batch` row (import-service.ts); rows are NEW / UPDATE / UNCHANGED / ERROR. An item without a code cannot be updated (ERROR "give the item a code").
- Writes through the existing menu writers (`menuWrite`, `writeItemUpdate`, `writeSizeUpdate`, `writePriceChanges` with source IMPORT and the batch id, `appendMenuAudit` with `importBatchId`), **one `menuWrite` per import** = the menu version raised once.
- Price changes need `menu.price` in addition to `data.import` (403 otherwise; a preview without `menu.price` marks price changes as ERROR).

## Open questions for the owner

None for the export. For the import, none of business: the only open point (I-0) is technical (migration number) and goes to the Master.
