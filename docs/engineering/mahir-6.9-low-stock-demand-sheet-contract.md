# Mahir slice 6.9 — Low stock and Purchase demand sheet: contract

Status: CONTRACT for the build. Date 2026-12-25. Branch `feat/mahir-6.9-low-stock-demand-sheet` (from main 5cf95f11). Module: Inventory only.
Authority: PKQ-215 to PKQ-218; design https://claude.ai/artifact/QTbQ5n4c3NGWf6YDW26Kyk (Main, Sheet, Print, Levels), owner "ok" 2026-12-25; screen list [6-inventory-reports.md](../requirements/mahir-parity/6-inventory-reports.md) 6.9. Builds on [4.1](mahir-4.1-prices-levels-contract.md) (levels), [4.3](mahir-4.3-purchase-demand-return-contract.md) (demand), ADR-0019 (kitchens), ADR-0010 (PO).
"DEFAULT" = Architect's proposal, not the owner's words. Open questions: section 9; none stops the build.

## 1. Scope

**Built:** levels per kitchen (table, item PATCH, item tab); report Low stock; Purchase demand sheet with print and "Demand banao".

**Not touched:** the store levels on `item_master`, the Reorder list and its API answer, item list badges, `stock.below_alert` and `item_stock_alert`, PO and demand rules, kitchen demands (`stock_requisition`), any stock quantity, value or cost. No new permission, dependency or live type.

**Files.** New: migration (section 3); backend `inventory/domain/low-stock.ts`, `application/low-stock-service.ts`, `persistence/pg-low-stock-repository.ts`, `persistence/kitchen-levels.ts` (read, write, SQL), `api/low-stock-routes.ts`; frontend `stock/reports/LowStockPage.tsx`, `DemandSheetPage.tsx`, `stock/reorder/demand-prefill.ts`, `items/components/KitchenLevels.tsx`; tests.
Additive edits: `runtime-grants.sql` (own block at the end), `app.ts`, `item-cost.ts`, `item.ts`, `item-service.ts`, `pg-item-repository.ts`, `item-audit.ts`, `pg-purchase-order-repository.ts` (extraction only, D-4), `stock/reports/{shared,api,types,index,StockReportsPage}`, `ReorderPage.tsx`, `PricesLevelsTab.tsx`, `ItemFormPage.tsx`, items `types` / `validation` / `api`, `App.tsx`, `routes.ts`, `breadcrumbs.ts`; `docs/reference/DATABASE.md` (generated).

## 2. Rules

| # | Rule | Basis |
|---|---|---|
| D-1 | **Places.** "Stores" = one place, the 4.1 store total (`storeLocationsSql`). Each active KITCHEN is one place: its stock = the kitchen plus the freezers under it. Goods in transit are in no place | PKQ-216, 4.1 D-6, ADR-0019 OQ-1 |
| D-2 | **One status rule** for every place: `levelStatusSql` (OUT ≤ 0 > LOW < alert > REORDER ≤ reorder > OK; NO_LEVELS) | 4.1 D-6 |
| D-3 | **Aur chahiye** for every place: `suggestedQtySql` = (max, else reorder) − stock, only for OUT / LOW / REORDER and only above 0; with an alert level alone there is no figure (dash). On-order goods are never taken off. The screen note says "max (max na ho to reorder) − stock" | 4.1 D-7, PKQ-215 |
| D-4 | **Order mein** (base unit) = Σ over POs of the branch with status ISSUED or PARTIALLY_RECEIVED, lines of the PO's current revision: greatest(ordered packs − Σ received packs of that line, 0) × the pack's factor. RECEIVED, CLOSED and CANCELLED count nothing. Over-receipt of one line never lowers another. A purchase return does not reopen it (4.3 D-14). Purchase demands and drafts of repeating orders are not orders. Same received figure as `pending_quantity` on the PO: extract that one SQL expression and use it in all places, no copy | PKQ-215, ADR-0010 D-04 |
| D-5 | A PO names no destination, so Order mein belongs to Stores; a kitchen row answers null and shows a dash | design |
| D-6 | Only active items. An inactive kitchen is not a place; its levels stay stored and come back when it is active again | 4.1; DEFAULT |
| D-7 | **Without a level:** Stores = active items with no store level (as NO_LEVELS today). A kitchen = items with no level there that have at least one ledger entry at that kitchen or its freezers; otherwise every item would count again for every kitchen. The card counts rows (item + place) | DEFAULT, Q-C |
| D-8 | **Sheet:** Stores only; the items of the Reorder list, same figures. Grouped by last supplier (`last_purchase`), "No previous supplier" last, inactive supplier marked | 4.1 D-7, design |
| D-9 | **Mangwana hai:** with an active last pack: packs = Aur chahiye ÷ factor rounded up, quantity = packs × factor. No purchase yet or pack inactive: no packs, the exact Aur chahiye in the base unit. No figure (D-3): empty, to be written by hand | design, 4.1 D-7, 4.3 |
| D-10 | Rows start ticked, on-order rows too, with "… aana hai" beside them. Print and "Demand banao" take the ticked rows shown; CSV takes all filtered rows | design; DEFAULT |
| D-11 | No rate and no Rs on the sheet: neither key nor value in the JSON or CSV, for any caller | PKQ-217 |
| D-12 | Both screens are read when opened and when a filter changes, and show the time of the figures; no live update, as the other stock reports (ticks and paper must not move under the hand). The Reorder list stays live | DEFAULT |

## 3. Storage: `202612310670_inventory_kitchen_levels.sql`

Number is final only at the merge. Additive; no existing row changes.

```sql
CREATE TABLE item_kitchen_level (
  item_id uuid NOT NULL,
  location_id uuid NOT NULL,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  alert_qty numeric(18,6) CHECK (alert_qty IS NULL OR alert_qty >= 0),
  reorder_qty numeric(18,6) CHECK (reorder_qty IS NULL OR reorder_qty >= 0),
  max_qty numeric(18,6) CHECK (max_qty IS NULL OR max_qty >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (item_id, location_id),
  CONSTRAINT item_kitchen_level_item_same_branch FOREIGN KEY (item_id, branch_id) REFERENCES item_master (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT item_kitchen_level_location_same_branch FOREIGN KEY (location_id, branch_id) REFERENCES stock_location (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT item_kitchen_level_order CHECK (max_qty IS NULL
    OR ((reorder_qty IS NULL OR max_qty >= reorder_qty) AND (alert_qty IS NULL OR max_qty >= alert_qty)))
);
CREATE INDEX item_kitchen_level_location_idx ON item_kitchen_level (location_id, item_id);
```

- **Guard trigger:** on INSERT the location must be of type KITCHEN (`KITCHEN_LEVEL_LOCATION_INVALID`; a store or any freezer is refused; type is immutable). On UPDATE item, location, branch and `created_at` cannot change. DELETE and TRUNCATE are refused with `inventory_reject_history_mutation`.
- **Clearing** a level sets NULL; the row stays. Three NULLs = no level.
- **Audit:** the existing `inventory_audit` row of the item UPDATE. When the PATCH has `kitchen_levels`, `before_data` and `after_data` also carry `kitchen_levels: [{ location_id, location_name, alert_qty, reorder_qty, max_qty }]` of every kitchen of the item with a level. Other item audits keep today's shape. No new audit table.
- **Concurrency:** written inside the existing item update transaction, under its `FOR UPDATE` lock on the item row; then the named kitchens `FOR SHARE` in id order, so a kitchen cannot be switched off in between; then the upserts. Two edits of one item run one after the other; a PATCH changes only the kitchens it names, so edits of different kitchens both stay.
- **Grants:** `SELECT` on the table; `INSERT (item_id, location_id, branch_id, alert_qty, reorder_qty, max_qty)`; `UPDATE (alert_qty, reorder_qty, max_qty, updated_at)`. No DELETE or TRUNCATE.
- **Down (guardrail 7):** `LOCK TABLE … IN SHARE MODE`, then refuse and change nothing while any row has a level that is not NULL; otherwise drop the table and its function. Recovery once levels exist: go forward with a new migration, or restore a backup.

**Tried by the Architect** on a throwaway PostgreSQL 16.15 cluster (deleted; `erp_local` not touched; the project uses 17): all migrations from empty, then 0670 on top of 0420, re-run "No migrations to run", down on the empty table, up again, `runtime-grants.sql` plus the new grants. As the runtime role: store, kitchen freezer, other branch and max < alert were refused; UPDATE of the location, DELETE and TRUNCATE were denied. Down was refused with levels and passed after they were cleared. The builder repeats this as tests on the final file.

## 4. One levels calculation

`itemLevelsCtes` stays the only one. Extend it; do not write a second.
- Its `stock` CTE reads from a new first step `stock_at` (sum per item and location). Tried on the data of section 8: every column of `levels` equal to today's.
- New `kitchenLevelsCtes` beside it (kitchen places, stock from the same `stock_at`, levels, `levelStatusSql`, `suggestedQtySql`). One ledger scan serves stores and kitchens.
- The sheet uses `reorderList` of the item repository with an option that adds Order mein. The service copies named fields to the sheet row, so a rate cannot pass through. `GET /reorder-list` answers exactly as today.
- Packs on the server: `div(s, f) + (mod(s, f) > 0)::int`, the same result as the client's `packsNeeded` (test on both).
- `demandPrefill` and `groupBySupplier` move out of `ReorderPage.tsx` to `demand-prefill.ts`; both pages use them.
- Reuse: `sendCsv`, `csvFile`, `useCsvDownload`, `ReportActions`, `PrintTable`, `A4Print`, `ReportTabs`, `StockStatusBadge`, `allowedLocationIds`, `NewPurchaseDemandDialog`.

## 5. API

Branch from the login; strict queries; quantities as decimal strings in the base unit.

**Item (existing routes)**
- `GET /api/inventory/items/:id?levels=true&kitchen_levels=true` (`stock.view`): adds `kitchen_levels: [{ location_id, location_name, stock | null, alert_qty, reorder_qty, max_qty, status, suggested_qty }]`, every active kitchen the caller may see, by name; `stock` null = never had an entry there. Without the new flag the answer is as today.
- `PATCH /api/inventory/items/:id` + `kitchen_levels?: [{ location_id, alert_qty, reorder_qty, max_qty }]`: 1 to 50 different kitchens, all three keys required (null = none); kitchens not named stay. Needs `item.edit` and `stock.view`. The answer carries `kitchen_levels` as above when sent. Not on create: the kitchen rows appear after the item is saved.
- Errors: 400 `INVALID_ITEM_LEVELS` + `{ location_id, location_name }`; 400 `INVALID_LEVEL_LOCATION` (not a kitchen); 404 `LOCATION_NOT_FOUND` (unknown, other branch, or outside a Kitchen login's kitchen); 409 `LOCATION_INACTIVE`; 400 `VALIDATION_ERROR` (a kitchen twice). Nothing is saved on an error, the store levels in the same PATCH included.

**`GET /api/inventory/reports/low-stock`** (`stock.view`): `?place=STORES|<kitchen id>&show=NEEDED|OUT|LOW|NO_LEVELS&category_id&search`
→ `{ as_at, places: [{ id, name }], counts: { out, low, reorder, no_levels }, rows: [{ item_id, item_code, item_name, base_uom, category_name, place: { id: 'STORES' | uuid, name }, stock, alert_qty, reorder_qty, max_qty, on_order, suggested_qty, status }] }`
- Default: all places, `NEEDED` (OUT, LOW, REORDER). `counts` follow place, category and search, not `show`.
- `on_order` only for `po.view` (key absent otherwise); kitchen rows null.
- Order: OUT, LOW, REORDER, NO_LEVELS; Stores before kitchens (by name); item name; code.

**`GET /api/inventory/reports/purchase-demand-sheet`** (`stock.view` + `po.view`, not for the KITCHEN role): `?supplier_id=<uuid>|NONE&category_id&search`
→ `{ as_at, rows: [{ item_id, item_code, item_name, base_uom, category_name, store_stock, reorder_qty, max_qty, on_order, status, suggested_qty, buy_quantity, packs, supplier: { id, name, active } | null, pack: { id, brand_name, uom_name, conversion_factor, active } | null }] }`, ordered by status, then item name.

Both: `/export.csv` with the same filters; above 5 000 rows 400 `STOCK_REPORT_TOO_LARGE`, never cut; no paging.

## 6. Screens (as the design; differences are findings)

- **Low stock** `/stock/reports/low-stock`: four cards, filters Jagah / Dikhao / Category / Item, table, CSV, Print / PDF.
- **Purchase demand sheet** `/stock/reports/demand-sheet`: filters Supplier / Category / Miqdar / Item, tick per row and per supplier, CSV, Print / PDF, "Demand banao" (needs `purchase.demand.create`; opens the 4.3 dialog filled; above 100 ticked rows it is off with the reason, the 4.3 limit). Miqdar (Unit aur pack dono / Sirf unit / Sirf pack) changes the screen and the paper only; a row without a pack shows its unit in every choice.
- **Paper (A4):** title, date and time, "Banaya: <login's name>", columns # / Item / Supplier / Store mein / Order mein / Mangwana hai / Packs / Aaya (haath se, empty), one list without groups in the API order, then "Tayyar kiya (Store Keeper)" and "Manzoori (Owner)". The two lines stay together on one page.
- **Levels** in the item tab "Qeemat aur levels": one table, first row "Stores (dono ka kul)", then the kitchens with their stock. Saved by the item form, only changed kitchens are sent. The store fields keep their present labels; a kitchen field is named "Alert quantity, Pizza". Kitchen rows show with `stock.view`, read-only without `item.edit`.
- **Way in:** the report tabs and Stock reports page, plus links on the Reorder list. The sidebar and the Stock reports page keep today's `item.cost.view` rule (existing tests fix it).

## 7. Who may do what

Existing codes cover it; nobody's rights grow. Owner and Manager hold all of them. Seeing kitchen levels: `stock.view`; setting: `item.edit` (+ `stock.view`, so nobody overwrites levels he cannot see).
- **Kitchen login:** `allowedLocationIds`; only its own kitchen in rows, places, counts, item answer and PATCH; `place=STORES` is 404. By default it has no `stock.view`, so it sees neither screen (Q-E).
- **Store Keeper:** by default no `stock.view` and no `po.view`, so **he cannot open the sheet that carries his signature line** (Q-D).

## 8. Tests, speed, review

**Old tests that must pass unchanged:** backend `mahir-4.1-db`, `mahir-4.1-prices-levels`, `mahir-4.3-db`, `mahir-4.3-purchase-demand-return`, `purchase-order`, `item-postgres`, `mahir-6.1`, `6.2`, `6.4`, `6.7`, `db-reference`, unit `item-api`, `permissions`; frontend `PricesLevels`, `ItemLevelsLive`, `ItemFormPage`, `ReorderPage`, `PurchaseDemands`, `StockReports`, `Sidebar`. `db-reference` needs the regenerated DATABASE.md.

**New tests:**
1. Migration: section 3, each refusal, down with and without levels, grants as the runtime role.
2. Status and Aur chahiye at each border for a store and a kitchen with equal figures → equal results; kitchen freezer counted; store freezer and transit not; minus stock.
3. Order mein: part received, over-received line, closed, cancelled, old revision, purchase return, two packs of one item, other branch.
4. PATCH: one kitchen changed, others kept; clear; bad order rolls back everything; audit before / after; two edits at once; edit against switching the kitchen off.
5. Kitchen login, other branch, each missing permission; `on_order` absent without `po.view`.
6. Low stock counts against rows; D-7; order; limit; CSV = JSON.
7. Sheet: Maida 220 → 5 × 50 = 250; no pack; inactive pack; alert only; **no key or CSV column with rate, cost, price, amount or value**, also for an Owner.
8. A kitchen going low writes no notification and no state row; the store alert still fires as in 4.1.
9. Screen: ticks, 100 limit, Miqdar, prefill equal to the Reorder list, print content with two signature lines. Screenshots of the four boards against the design.

**Speed.** SQL times of the prototype (1 000 items, 7 locations, 3 kitchens, 2 001 kitchen levels, 50 000 PO lines, 2 cores, not over HTTP):

| Ledger rows | Low stock median / p95 | Sheet median / p95 | Sheet with today's levels CTEs |
|---|---|---|---|
| 500 000 | 227 / 312 ms | 296 / 463 ms | 296 / 448 ms |
| 3 740 000 (the year of 6.4's speed note) | 1.5 / 2.2 s | 1.4 / 1.7 s | 1.4 / 1.9 s |

ADR-0021's 200 ms is **not** met with a full year of ledger. The cost is the all-time sum that 4.1's Reorder list already pays, not something 6.9 adds. Budget for this slice, over HTTP: p95 ≤ 500 ms at 500 000 rows, ≤ 2.5 s at 3.7 million, and the Reorder list not slower than before the change. The cure is the 6.3 day-end snapshot used for balances ("PERF-3b" in the 6.3 contract), after 6.3 is in main; not in this slice.

**Review.** Not a display-only slice (Lean rule 1: it has a table, a migration and a write), so rule 1's allowance does not apply. It changes no money, no stock quantity, no stock value and no permission, so gate 4 (combined gate, 2026-12-14; PKQ-154) does not demand two reviewers. View: **one independent combined QA + Security reviewer**, full suites once on the merge commit. The Master may choose two, as 6.3 did.

**Other branches.** 6.3 and 6.5 edit the same report files (`shared.tsx`, `StockReportsPage.tsx`, `api.ts`, `types.ts`, `index.ts`, `App.tsx`, `routes.ts`, `breadcrumbs.ts`) and the end of `runtime-grants.sql`; 6.5 also edits the `rates` CTE of `item-cost.ts` (this slice edits only `stock`). 4.5, 4.6 and 4.7 were not in this clone, so their overlap is **not checked**; the Master checks it at the merge. Keep edits as added lines or blocks; at a conflict keep both sides.

## 9. Open questions (the Master numbers them; none must be answered before building)

| # | Question | DEFAULT |
|---|---|---|
| Q-A | When a kitchen's item goes below its alert, send the "stock low" notification, and to whom? Best answered early: a yes adds a state column and work at every sale | No notification; shown on Low stock only. The store alert stays as it is |
| Q-B | Should a kitchen's low item lead to a kitchen demand on the store? | No; only shown |
| Q-C | Which items count as "level nahi lage" at a kitchen? | Only items that kitchen has had in stock (D-7) |
| Q-D | Should the Store Keeper open the sheet himself? He needs "Balances and movements" and "List and open purchase orders"; the first also shows him system stock, which the blind count (ADR-0019 OQ-6) hides from him | No change; Owner or Manager prints it. The Owner can tick both rights |
| Q-E | Should a Kitchen login see its own kitchen's low items? | No change; the Owner can tick `stock.view`, and the server then limits it to that kitchen. It has no menu entry in this slice |

## 10. Risks

- Levels are in the base unit; changing an item's base unit does not convert them (as 4.1).
- Kitchen stock is only as right as recipes and counts; a kitchen in minus shows "Khatam" and asks for more than max.
