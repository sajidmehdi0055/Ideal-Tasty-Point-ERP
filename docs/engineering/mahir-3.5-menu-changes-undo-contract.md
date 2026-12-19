# Mahir slice 3.5 — Menu changes and Undo: contract

Status: **Approved for build** — owner OK of the Phase 3 design 2026-12-18 (PKQ-1 (answered: PKQ-123 CONFIRMED "Owner aur Manager", 2026-12-19, as built)09). Design: "Menu setup design (Phase 3)" artboard "Changes (3.5 + 3.7)": list "Waqt · Kis ne · Kya · Pehle → Ab · Undo", filters "Aaj" / "Sab log"; "Undo purani value wapas likhta hai aur yeh bhi aik nayi tabdeeli ki tarah list mein aata hai; history kabhi delete nahi hoti. Agar us cheez ko baad mein phir badla gaya ho to Undo band" ("Baad mein badla").
Screen list: [docs/requirements/mahir-parity/3-menu.md](../requirements/mahir-parity/3-menu.md) row "Menu changes with undo".
Branch: `feat/mahir-3-menu`. Module: POS menu setup (read of `menu_audit` + `menu_price_history`; undo through the existing menu write paths). A price undo changes a selling price: **money-related, two separate reviewers** (QA, Security / Review).

## 1. What is built

D-1 **List** `GET /api/pos/menu/changes`: one list of the branch's menu changes, newest first, made of
- every `menu_audit` row that raised the menu version (`menu_version IS NOT NULL`: categories, items / deals, sizes, add-on groups, add-ons, variants, departments, the bulk rows SIZE_LINK / CATEGORY_ORDER, imports) **except** the `PRICES` rows (a price change is shown once, by its price row below); counters, tables, waiters and ready notes are not menu changes and are not listed;
- every `menu_price_history` row that changed a price (`old_price IS NOT NULL`: size price, add-on price, deal choice extra; SCREEN or IMPORT). A first price (record created) is part of the creation row and is not listed separately.

D-2 **Who may read** — DEFAULT (Master), see Q-1: `menu.manage` **or** `menu.price` (403 FORBIDDEN otherwise; `menu.view` alone is not enough — the list says who changed what, and today no API shows `menu_audit` at all). **Price rows only with `menu.price`** (existing rule pos-1-contract O-4: who changed which price is for `menu.price` holders only); without it they are left out, and `type=PRICE` answers 403.

D-3 **Filters** (all optional, ANDed; strict query): `from` / `to` (ISO instants with offset; both or neither; `from` before `to`; at most 31 days apart — the same rule and message as the order lists, else 400 VALIDATION_ERROR); `actor_id` (who); `type` = `CATEGORY | ITEM | SIZE | ADDON_GROUP | ADDON | VARIANT | DEPARTMENT | PRICE | BULK` (BULK = SIZE_LINK, CATEGORY_ORDER, IMPORT); `search` (part of the record's current name: item, size's item or size, category, add-on group or add-on, variant, department; a price row by its item / group / deal name or its own name); `limit` (default 100, max 500), `cursor` (X-Next-Cursor). Order: `changed_at` DESC, `id` DESC. Branch from the session only (ADR-0026); another branch's rows never appear.

D-4 **Row** (`MenuChangeRow`):
```ts
interface MenuChangeRow {
  source: 'AUDIT' | 'PRICE';                // which history the row is (the undo route takes it)
  id: string;                               // menu_audit.id or menu_price_history.id
  changed_at: string; changed_by: string; changed_by_name: string | null; changed_by_role: string;
  entity_type: 'CATEGORY' | 'ITEM' | 'SIZE' | 'ADDON_GROUP' | 'ADDON' | 'VARIANT' | 'DEPARTMENT'
             | 'SIZE_LINK' | 'CATEGORY_ORDER' | 'IMPORT' | 'PRICE';
  action: 'CREATE' | 'UPDATE' | 'IMPORT';   // a PRICE row is UPDATE
  entity_id: string | null;                 // the record (PRICE: the size / add-on / deal option)
  price_target: 'SIZE' | 'ADDON' | 'DEAL_OPTION' | null;
  parent_name: string | null;               // item of a size, group of an add-on, item / group / deal of a price
  name: string | null;                      // the record's current name (null for bulk / import rows)
  changes: { field: string; old: unknown; new: unknown; old_label: string | null; new_label: string | null }[];
  count: number | null;                     // bulk rows: how many records
  undo_of: string | null;                   // this row undid that change (same source)
  undone_by: string | null;                 // the change that undid this row
  undo_state: 'AVAILABLE' | 'NOT_UNDOABLE' | 'UNDONE' | 'CHANGED_SINCE' | 'FORBIDDEN';
}
```
`changes` lists the fields the change wrote (old → new): for an UPDATE row the editable fields of section D-6 whose value differs between the audit row's before and after; for a PRICE row one entry `price` (money strings). `old_label` / `new_label` give the current name of a referenced record (`category_id`, `department_id`, `variant_id`, `stock_location_id` is not resolved; `addon_group_ids` → names joined with ", "). A CREATE / IMPORT / bulk row has `changes: []`. `undo_state` is computed at read time with the rules of D-7 and D-8 (FORBIDDEN = the caller lacks the undo permission of D-9); the undo route checks again.

D-5 **Undo** `POST /api/pos/menu/changes/:source/:id/undo` (`source` = `audit` | `price`, no body or `{}`): writes the old value(s) of that change back as a **new** change through the existing write path of that record (same checks, same locks, same `menu_audit` / `menu_price_history` rows, menu version raised first, MENU live change); nothing is deleted or edited in the history. The new row carries `undo_of` = the undone row's id (same table).

D-6 **Which changes can be undone** (UPDATE rows and price rows; every field the row changed is written back):

| Row | Fields written back | Write path reused |
|---|---|---|
| PRICE (size price, add-on price, deal choice extra; SCREEN or IMPORT) | `price` ← `old_price` | `PriceStore.change` (expected_price = the row's new price) |
| ITEM header (item / deal edit) | `code`, `name`, `name_ur`, `category_id`, `department_id`, `sort_order`, `active`, `timing` | item edit (`PATCH /menu/items/:id`) |
| ITEM add-on group links (item form or add-on studio, one row per item) | `addon_group_ids` | `writeItemAddonGroups` |
| SIZE | `name`, `name_ur`, `sort_order`, `active`, `variant_id` (the variant link) | size edit |
| CATEGORY | `name`, `name_ur`, `sort_order`, `active`, `color`, `timing` | category edit |
| ADDON_GROUP (edit or studio rule) | `name`, `name_ur`, `sort_order`, `active`, `min_select`, `max_select` | add-on group edit |
| ADDON | `name`, `name_ur`, `sort_order`, `active` | add-on edit |
| VARIANT | `name`, `name_ur`, `letter`, `sort_order`, `active` | setup edit |
| DEPARTMENT | `name`, `sort_order`, `active`, `stock_location_id` | setup edit (its RCP-1 / POS-2 rules apply) |

**Not undoable** (`409 MENU_CHANGE_NOT_UNDOABLE` with `reason` in the error body): every CREATE (`CREATE`; switch the record off instead), imports (`IMPORT`), the bulk rows SIZE_LINK and CATEGORY_ORDER (`BULK`), a deal's parts (`DEAL_PARTS`), the Counter's "not available today" switch (`AVAILABILITY`; the Counter switches it back directly), and a row whose old value no longer passes today's input rules (`OLD_VALUE_INVALID`).

D-7 **"Not changed again since"** (else `409 MENU_CHANGED_SINCE` with `fields` in the error body): (a) no later change of the same record touched any of the same fields — audit rows: a later row (higher `menu_version`) of the same entity whose changed fields overlap; price rows: the row is the newest price row of its size / add-on / deal option; and (b) the record's current value of every one of those fields still equals the row's new value (this also catches bulk writes, which have no per-record row, and any import write. Since Mahir 3.7 a menu import writes a per-record SIZE audit row (with `import_batch_id`) for each size it changes — undoable one by one under these rules — and its price changes as price history rows (source IMPORT; undoable as PRICE rows, D-6), plus one `IMPORT` audit row for the whole file, which is not undoable (D-6)). A price change and a name change of the same size are separate: undoing one does not need the other unchanged.

D-8 **Already undone / idempotent retry**: a change that already has its undo (`undone_by` set) is not written again: `200` with the existing undo row and `already_undone: true`, menu version not raised (the same rule as every menu write: a repeat changes nothing). `undo_of` is unique per table (backstop). An undo row is itself a change and can be undone (writes the value back again) under the same rules.

D-9 **Permissions** (reuse; one rule in `backend/src/pos/application/pos-permissions.ts` `undoPermissions`, the department / variant part shared with the setup edit route through `setupEditPermissions`). An undo needs exactly what the record's edit route needs for the fields it writes back, on top of the source's right:

| Row | Needs | As the edit route |
|---|---|---|
| PRICE (size, add-on, deal choice extra) | `menu.price` | `PUT /menu/prices` |
| ITEM (header, add-on group links), SIZE, CATEGORY, ADDON_GROUP, ADDON, VARIANT | `menu.manage` | `PATCH` of items, sizes, `PUT …/addon-groups` links, categories, add-on groups, add-ons, variants |
| DEPARTMENT | `menu.manage` + `pos.setup`; + `location.view` when the undo writes `stock_location_id` | `PATCH /departments/:id` (`pos.setup`, + `location.view` for `stock_location_id`, RCP-1 8.6) |

Order: read rights of D-2 (401 / 403), then the params (400), then the source's right (`price` → `menu.price`, `audit` → `menu.manage`; 403) **before** the row is looked up, so an unknown id and a real one answer the same 403; then the row (404 unknown / another branch), then the row type's further rights (403). The list shows `undo_state: FORBIDDEN` when the caller lacks any of them. A price undo also passes today's price input rules (`priceChangesSchema`: price format and limit, a deal choice extra at most 999999), else `409 MENU_CHANGE_NOT_UNDOABLE` `OLD_VALUE_INVALID` (D-6).

D-10 **Concurrency**: the undo runs in one menu write: the branch's menu version is raised first (the lock that orders every menu writer of the branch), then the change row is read and D-6 / D-7 / D-8 checked, then the record's own write path locks the row FOR UPDATE and writes. Two undos of the same change: the second waits for the version lock and then answers D-8.

D-11 **Answer** `200 { menu_version, already_undone, undo: MenuChangeRow, undone: MenuChangeRow }` with `X-Menu-Version`. Errors: 400 VALIDATION_ERROR (bad source / id / body), 401, 403 FORBIDDEN, `404 MENU_CHANGE_NOT_FOUND` (unknown id, another branch, a row not in the list of D-1), `409 MENU_CHANGE_NOT_UNDOABLE { reason }`, `409 MENU_CHANGED_SINCE { fields }`, and the write path's own errors unchanged (e.g. `DUPLICATE_MENU_ITEM_NAME`, `LAST_ACTIVE_SIZE`, `ADDON_GROUP_INACTIVE`, `ADDON_GROUP_MIN_TOO_HIGH`, `MENU_VARIANT_NOT_FOUND`, `DEPARTMENT_HAS_STATION_USERS`).

## 2. Not touched

Orders, bills, receipts, KDS, reports and stock: an order keeps the price it was sold at (history is never changed). The Prices page and its price history route are unchanged. No change to the write rules of any record.

## 3. Migration

`202612310160_menu_change_undo.sql` (additive): `menu_audit.undo_of uuid` → `menu_audit(id)` and `menu_price_history.undo_of uuid` → `menu_price_history(id)`, each unique where set; an undo audit row is an UPDATE; an undo price row is SCREEN and has an old price; index `menu_price_history (branch_id, changed_at DESC, id DESC)` for the list. Runtime grants (scripts/runtime-grants.sql): INSERT (`undo_of`) on both tables, and SELECT on `menu_audit` (until now the runtime role only inserted it; the list reads it — DEFAULT (Master), the same as the other audit tables `item_category_audit`, `recipe_group_audit`). Both tables stay INSERT-only, immutable by trigger. Down refuses (changes nothing) once any undo row exists; otherwise drops the columns, checks and index.

## 4. Tests

Unit (Fastify inject, fake repository): query rules (range ≤ 31 days, both or neither, type, strict, cursor), source / id of the undo route, permissions (read needs menu.manage or menu.price; type=PRICE needs menu.price), the field diff and undo rules as pure functions. Integration (real PostgreSQL, real login, shipped grants, CLI migration): the list (rows and shape, price rows hidden without menu.price, filters, paging, branch isolation); undo of a size price, an add-on price, a deal choice extra, an item name, an item on / off, an item's category, an item's add-on group links, a size's variant link, a category name, an add-on group and add-on, a variant; refused when changed since (later change, ABA, bulk write), not undoable types, permission (price vs manage), cross-branch 404, `undo_of` on the new audit / price row, menu version raised, price history row added, retry answers already_undone without a new row, undo of an undo; grants; Down refuses with an undo row and up → down → up restores the schema. Old: full suites, typecheck, lint, build; migration-order tests updated.

## 5. DEFAULTS (Master)

Read right = `menu.manage` or `menu.price` (D-2); prices only with `menu.price` (existing O-4); first prices not listed (part of their creation row); an undo writes back **every** field its row changed (no partial undo); the undoable / not-undoable list of D-6; "changed since" per field (D-7), price and non-price fields of a size are separate; already-undone retry = 200 without a write (menu writes have no Idempotency-Key header; the undone change id is the natural key, unique backstop); one row per item for an add-on studio save (the studio writes one audit row per item; each is undone on its own); an undo of a price on items already sold is allowed (orders keep their own price).

## 6. Questions for the owner (do not block the build)

Q-1 (D-2): who may see the "Menu changes" list? Built: anyone who may change the menu (`menu.manage`) or its prices (`menu.price`) — by default Owner and Manager; price changes only for `menu.price`. A Cashier (`menu.view`) does not see it. Is that right, or should it be Owner only?
