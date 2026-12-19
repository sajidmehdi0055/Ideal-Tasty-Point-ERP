# Mahir slice 3.6a — Bulk edit and Menu check: contract

Status: **Approved for build** — owner OK of the Phase 3 design 2026-12-18 (PKQ-109, "Theek hai, aage barho"). Design: "Menu setup design (Phase 3)" artboard "Bulk" (grid "Code · Item · Urdu · Department · Size · Rs · On", changed cells yellow, footer "3 tabdeeliyan: 2 qeematein, 1 Urdu naam" with "Chhoro" / "Save sab"; "Sab qeematein +/− % ya Rs"; panel "Menu check"). Price groups on the same artboard are slice 3.6b, not this one.
Screen list: [docs/requirements/mahir-parity/3-menu.md](../requirements/mahir-parity/3-menu.md) rows "Bulk edit" (line 27) and "Menu tools / health check" (line 29).
Branch: `feat/mahir-3-menu`. Module: POS menu setup. Every write goes through the existing menu writers (`menuWrite`, `writeItemUpdate`, `writeSizeUpdate`, `writePriceChanges`, `appendMenuAudit`). A bulk save can change selling prices: **money-related, two separate reviewers** (QA, Security / Review).

## 1. Bulk edit

B-1 **Grid read** `GET /api/pos/menu/bulk` (`menu.manage`; 403 otherwise). Query (strict, optional): `category_id`, `department_id`, `kind` (`ITEM` | `DEAL`). Answer `{ rows: BulkItem[], truncated: boolean }` with `X-Menu-Version`, every item / deal of the session's branch (ADR-0026) ordered by name, at most 1000 items (`truncated` when more; DEFAULT (Master)):
```ts
interface BulkItem {
  id: string; kind: 'ITEM' | 'DEAL'; code: string | null; name: string; name_ur: string | null;
  category_id: string; category_name: string; department_id: string | null; department_name: string | null; active: boolean;
  sizes: { id: string; name: string; name_ur: string | null; price: string; active: boolean }[];   // every size, in size order
}
```
The screen shows one line per item × size: code, item, Urdu, category, department, size, price, on / off (item on / off on the item's first line, size on / off per size).

B-2 **Save** `POST /api/pos/menu/bulk` (`menu.manage`, and `menu.price` when any cell is a price; 403 first, then 400). Body (strict):
```ts
{ tool?: 'GRID' | 'PRICE_CHANGE' | 'TIDY_SPACES' | 'FILL_CODES';     // default GRID; recorded in the audit row only
  cells: { target: 'ITEM' | 'SIZE'; id: string; field: string; expected: string | boolean | null; value: unknown }[] }  // 1 … 1000
```
Fields: ITEM `code`, `name`, `name_ur`, `category_id`, `department_id`, `active`; SIZE `price`, `active`, `name`, `name_ur`. Each `value` passes the same rule as the record's own edit route (`itemPatchSchema`, `sizePatchSchema`, price format of `priceChangesSchema`; at most 500 price cells, as `PUT /prices`). One cell per target, id and field (400). `expected` is the value the screen showed.

B-3 **One transaction, one version raise** (`menuWrite`): version raised first; the items and sizes FOR UPDATE in id order; an unknown or other-branch id → `404 MENU_BULK_TARGET_NOT_FOUND { targets }`; **optimistic check**: every cell whose current value is not its `expected` → `409 MENU_BULK_CHANGED { rows: [{ target, id, field, expected, current, item_id, item_name, size_name }] }` and nothing is saved. Cells already equal to their value are left out; nothing left → no write, version not raised (`changed: 0`). Then, through the writers: sizes switched on and other size edits (`writeSizeUpdate`), item edits (`writeItemUpdate`), sizes switched off (`writeSizeUpdate`), then prices (`writePriceChanges`: price history rows, the hidden PRICES audit row). The writers' own rules and errors apply unchanged (`DUPLICATE_MENU_ITEM_NAME`, `DUPLICATE_MENU_ITEM_CODE`, `LAST_ACTIVE_SIZE`, `DEAL_SIZE_FIXED`, `DEPARTMENT_REQUIRED`, category / department checks…); any error rolls the whole save back.

B-4 **Audit**: one `menu_audit` row `BULK_EDIT` / `UPDATE` (no entity id, the version raised) with `before = { cells: [{ target, id, field, value }] }` (old values) and `after = { tool, summary, cells }` (new values; prices included). The per-record ITEM / SIZE rows are not written for a bulk save (writers called with their audit off). The "Menu changes" list (3.5) shows it under type BULK as one row, `count` = cells changed, **not undoable** (`BULK`, as SIZE_LINK / CATEGORY_ORDER); each price shows as its own price-history row, undoable one at a time. 3.5 "changed since" (D-7 a) also counts a later BULK_EDIT row that changed the same record and field.

B-5 **Answer** `200 { menu_version, changed, summary: { prices, names, urdu_names, codes, categories, departments, on_off } }` with `X-Menu-Version`; MENU live change as every menu write. `names` / `urdu_names` count item and size names.

B-6 **Bulk price change** (screen only, no route): for the filtered rows' sizes, `+/- %` or `+/- Rs`, rounding none / 5 / 10. A preview lists old → new; "Put in grid" turns them into changed price cells; Save (B-2, tool `PRICE_CHANGE` when only those cells) applies them. Money in integer paisa. DEFAULT (Master): rounding is to the nearest 5 / 10 (half up); "none" rounds to the paisa; a result below 0 or above 9 999 999.99 is not put in the grid (shown as refused in the preview); % between -99 and 1000.

## 2. Menu check

C-1 `GET /api/pos/menu/check` (`menu.manage`), branch from the session, **active items and deals and their active sizes** only (DEFAULT (Master): switched-off records are not on the Counter). Answer `{ missing_code, missing_urdu, same_urdu_name, extra_spaces }` with `X-Menu-Version`:
- `missing_code`: items / deals without a code; `missing_urdu`: items / deals without an Urdu name (`{ id, kind, name }`, at most 500 each, `*_total` counts).
- `same_urdu_name`: groups of two or more items / deals with the same Urdu name (compared by `pos_name_key`). English names cannot repeat: the database already refuses a second item with the same name key (DEFAULT (Master): "same name twice" = the Urdu name).
- `extra_spaces`: item and size names / Urdu names with a space at either end, a run of spaces or a non-plain space: `{ target, id, item_id, item_name, field, value, tidy }` (at most 500) where `tidy` = spaces made plain, runs collapsed, trimmed (`tidySpaces`, one pure function).

C-2 **Item without recipe**: read by the screen from the existing RCP-1 list `GET /api/inventory/recipes?kind=SIZE&state=MISSING` (`recipe.view`; without it the line says the permission is needed). No recipe SQL is added to the menu.

C-3 **Fix "Tidy spaces"**: preview (old → new) of every `extra_spaces` row, then Apply = `POST /api/pos/menu/bulk` with `tool: 'TIDY_SPACES'`, the current value as `expected` and `tidy` as `value` (same writers, same one BULK_EDIT audit row, same 409 when changed since).

C-4 **Fill missing codes ("Code bharo")** — owner PKQ-134 (CONFIRMED 2026-12-19, "Category + number": "Pizza = PZ-01, PZ-02; Drinks = DR-01"). Built 2026-12-19.
- **Preview** `GET /api/pos/menu/check/codes` (`menu.manage`; 403 otherwise), branch from the session, with `X-Menu-Version`. Answer `{ rows: { id, kind, name, category_id, category_name, code }[], total, truncated }`: the **active** items / deals without a code (the same set as `missing_code`), ordered by category order, category name, item name; at most 1000 rows (one save, `BULK_MAX_CELLS`; `truncated` when more — run it again after the save). The codes are computed on the server by one pure function (`fillCodes`, `categoryPrefix` in `backend/src/pos/domain/bulk-edit.ts`); the screen only shows them and sends the save.
- **Apply** = `POST /api/pos/menu/bulk` with `tool: 'FILL_CODES'` and one cell per row `{ target: 'ITEM', id, field: 'code', expected: null, value: code }` — same writers, same one BULK_EDIT audit row, one version raise; a code typed meanwhile → 409 `MENU_BULK_CHANGED` and nothing is saved; a code taken meanwhile → the writer's `DUPLICATE_MENU_ITEM_CODE`. A `FILL_CODES` body may carry only item `code` cells with `expected: null` and a code (400 otherwise). Existing codes are never changed. No migration: the tool is stored only in the audit row's JSON.
- **Code** = `<prefix>-<number>`, within the menu code rule (1–20 of `A-Z a-z 0-9 . _ / -`, unique per branch, case not counted).
- **Prefix** (DEFAULT (Master), from the owner's examples Pizza → PZ, Drinks → DR): from the category's English name, accents dropped (é → E) and every non-Latin-letter character skipped; the first letter, then the next consonant after it (A E I O U are vowels; Y is a consonant), upper case. Fallbacks: no consonant after the first letter → the second letter (Pie → PI); one letter only → that letter + `X` (Q → QX); no Latin letter (e.g. an Urdu-only name) → `MN`.
- **Number** (DEFAULT (Master)): per prefix, continue after the highest existing `<prefix>-<digits>` code of the branch (any category, any case, switched-off items included; 1–6 digits are read, longer numbers are not continued); 2 digits (01 … 99), then 3 (100 …) and more as needed. **Two categories with the same prefix** (Pizza, Pizzeria) share one number series, so every code stays unique. A code already in the branch is never given again (skipped).

C-5 **Merge same-name items: not built** (orders keep their item; history rule).

## 3. Permissions (no new permission)

Grid and check read: `menu.manage`. Save: `menu.manage` + `menu.price` for price cells (as `PUT /prices`). Recipe line: `recipe.view`. The tab "Bulk edit" and the "Menu check" panel are shown with `menu.manage`.

## 4. Migration

`202612310250_menu_bulk_edit.sql`: `menu_audit` takes entity type `BULK_EDIT` (no entity id, action UPDATE, with menu version). No new table, column or grant (the runtime role already inserts and reads `menu_audit`). Down refuses (changes nothing) once a BULK_EDIT row exists, otherwise restores the three checks of 202612280010.

## 5. Tests

Unit (Fastify inject, fake repository): schemas (fields, value rules, one cell per field, limits, strict, FILL_CODES cells), the code prefix and numbering (C-4), permission order (menu.manage, menu.price for prices), `tidySpaces`, the summary, the bulk price maths. Integration (real PostgreSQL, shipped grants, CLI migration): grid read with filters and branch isolation; one save of names, Urdu, code, category, department, on / off and prices raises the version once, writes one BULK_EDIT row and the price history rows; the list shows BULK (not undoable) and price rows (undoable); 409 with the changed rows when one expected value is stale (nothing saved); writers' errors roll back; menu check findings; tidy spaces through the save; fill codes (preview numbering, other branch, apply: one BULK_EDIT row with tool FILL_CODES, version +1, existing codes kept, 409 on the same preview again); Down refuses with a BULK_EDIT row, up → down → up.

## 6. DEFAULTS (Master)

Grid limit 1000 items; read right `menu.manage`; save limit 1000 cells / 500 prices; the order of writes in B-3; one BULK_EDIT row and no per-record rows for a bulk save; rounding nearest; check covers active records; "same name" = Urdu name; recipe line through RCP-1's list.

## 7. Questions for the owner (do not block the build)

Q-1 (C-4): **Answered** — PKQ-134 (2026-12-19) "Category + number"; built as C-4.
