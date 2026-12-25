# Mahir slice 6.9 — Low stock and Purchase demand sheet: contract

Status: CONTRACT for the build. Date 2026-12-25. Branch `feat/mahir-6.9-low-stock-demand-sheet` (from main 5cf95f11). Module: Inventory only.
Authority: PKQ-215 to PKQ-219; design https://claude.ai/artifact/QTbQ5n4c3NGWf6YDW26Kyk (Main, Sheet, Print, Levels), owner "ok" 2026-12-25; screen list [6-inventory-reports.md](../requirements/mahir-parity/6-inventory-reports.md) 6.9. Builds on [4.1](mahir-4.1-prices-levels-contract.md) (levels), [4.3](mahir-4.3-purchase-demand-return-contract.md) (demand), ADR-0019 (kitchens), ADR-0010 (PO).
"DEFAULT" = Architect's proposal, not the owner's words. Owner answers and remaining defaults: section 9; no question is open. **Changed 2026-12-25 after PKQ-219:** a kitchen item going low now sends a notification (section 4a), so a sale, transfer, batch, wastage, count or return does extra work.

## 1. Scope

**Built:** levels per kitchen (table, item PATCH, item tab); the "stock low" notification for a kitchen; report Low stock; Purchase demand sheet with print and "Demand banao".

**Not touched:** the store levels on `item_master`, the Reorder list and its API answer, item list badges, the store alert (`store-levels.ts`, `item_stock_alert`, its text, link, key and moment), PO and demand rules, kitchen demands (`stock_requisition`), any stock quantity, value or cost. No new permission, dependency or live type.

**Files.** New: migration (section 3); backend `inventory/domain/low-stock.ts`, `application/low-stock-service.ts`, `persistence/pg-low-stock-repository.ts`, `persistence/kitchen-levels.ts` (read, write, SQL, alert state and check), `api/low-stock-routes.ts`; frontend `stock/reports/LowStockPage.tsx`, `DemandSheetPage.tsx`, `stock/reorder/demand-prefill.ts`, `items/components/KitchenLevels.tsx`; tests.
Additive edits: `runtime-grants.sql` (own block at the end), `app.ts`, `item-cost.ts`, `item.ts`, `item-service.ts`, `pg-item-repository.ts`, `item-audit.ts`, `pg-purchase-order-repository.ts` (extraction only, D-4), for the notification (4a) `platform/outbox/record-locks.ts`, `transaction.ts`, `outbox-events.ts`, `domain/events.ts`, `pg-stock-transfer-repository.ts` (one line), `notifications/domain/templates.ts`, `notifications/push/lock-screen.ts`; frontend `stock/reports/{shared,api,types,index,StockReportsPage}`, `ReorderPage.tsx`, `PricesLevelsTab.tsx`, `ItemFormPage.tsx`, items `types` / `validation` / `api`, `App.tsx`, `routes.ts`, `breadcrumbs.ts`; `docs/reference/DATABASE.md` (generated).

## 2. Rules

| # | Rule | Basis |
|---|---|---|
| D-1 | **Places.** "Stores" = one place, the 4.1 store total (`storeLocationsSql`). Each active KITCHEN is one place: its stock = the kitchen, plus the freezers under it, plus goods on their way between two of these (status SENT, sent quantity). A freezer-to-kitchen move is a transfer in two steps; without the last part the kitchen would look low until it is received. All other goods in transit are in no place, and the store total stays as in 4.1. Report, item tab and notification use this one figure | PKQ-216, 4.1 D-6, ADR-0019 OQ-1; the internal transit part DEFAULT |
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
| D-13 | **Kitchen notification:** when a kitchen's stock (D-1) of an item goes from at or above its alert level there to below it, the holders of `stock.level.alert` get "stock low", naming the kitchen, without any quantity. Once per crossing. Details: 4a | PKQ-219 (a), 4.1 D-11 |

## 3. Storage: `202612310680_inventory_kitchen_levels.sql`

Number is final only at the merge. Additive; no existing row changes.

```sql
CREATE TABLE item_kitchen_level (
  item_id uuid NOT NULL,
  location_id uuid NOT NULL,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  alert_qty numeric(18,6) CHECK (alert_qty IS NULL OR alert_qty >= 0),
  reorder_qty numeric(18,6) CHECK (reorder_qty IS NULL OR reorder_qty >= 0),
  max_qty numeric(18,6) CHECK (max_qty IS NULL OR max_qty >= 0),
  below_alert boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (item_id, location_id),
  CONSTRAINT item_kitchen_level_item_same_branch FOREIGN KEY (item_id, branch_id) REFERENCES item_master (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT item_kitchen_level_location_same_branch FOREIGN KEY (location_id, branch_id) REFERENCES stock_location (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT item_kitchen_level_order CHECK (max_qty IS NULL
    OR ((reorder_qty IS NULL OR max_qty >= reorder_qty) AND (alert_qty IS NULL OR max_qty >= alert_qty))),
  CONSTRAINT item_kitchen_level_state CHECK (alert_qty IS NOT NULL OR NOT below_alert)
);
CREATE INDEX item_kitchen_level_location_idx ON item_kitchen_level (location_id, item_id);
```

- **Guard trigger:** on INSERT the location must be of type KITCHEN (`KITCHEN_LEVEL_LOCATION_INVALID`; a store or any freezer is refused; type is immutable). On UPDATE item, location, branch and `created_at` cannot change. DELETE and TRUNCATE are refused with `inventory_reject_history_mutation`.
- **Alert state:** `below_alert` in the same row, one per item and kitchen. No second table: a state exists only where a level exists, and the check finds level and state in one read. It is state, not history: not audited, not in any API answer, and changing it leaves `updated_at` alone.
- **Clearing** a level sets NULL; the row stays. Three NULLs = no level. Clearing the alert sets `below_alert` false in the same UPDATE (the CHECK refuses anything else).
- **Audit:** the existing `inventory_audit` row of the item UPDATE. When the PATCH has `kitchen_levels`, `before_data` and `after_data` also carry `kitchen_levels: [{ location_id, location_name, alert_qty, reorder_qty, max_qty }]` of every kitchen of the item with a level. Other item audits keep today's shape. No new audit table.
- **Concurrency:** written inside the existing item update transaction, under its `FOR UPDATE` lock on the item row; then the named kitchens `FOR SHARE` in id order, so a kitchen cannot be switched off in between; then the upserts, then the silent state update (4a). Two edits of one item run one after the other; a PATCH changes only the kitchens it names, so edits of different kitchens both stay.
- **Grants:** `SELECT` on the table; `INSERT (item_id, location_id, branch_id, alert_qty, reorder_qty, max_qty)`; `UPDATE (alert_qty, reorder_qty, max_qty, below_alert, updated_at)`. `below_alert` is not in the INSERT list: a new row starts false and the silent update sets it. No DELETE or TRUNCATE.
- **Down (guardrail 7):** `LOCK TABLE item_kitchen_level, outbox_event IN SHARE MODE`, then refuse and change nothing (a) while any row has a level that is not NULL, or (b) when a kitchen notification was ever sent (`outbox_event` of type `stock.below_alert` whose facts have `kitchen_name`; the older code cannot read those facts), the same kind of refusal as 4.1; otherwise drop the table and its function. Recovery once levels exist: go forward with a new migration, or restore a backup.

**Tried by the Architect** on 2026-12-25 with this version, in a throwaway database on the test server (PostgreSQL 16, port 5433; dropped after; `erp_local` not touched; the project uses 17): all migrations from empty, re-run "No migrations to run", down, up again, `runtime-grants.sql` plus the new grants. As the runtime role: store, kitchen freezer, other branch, max < alert, and clearing the alert while `below_alert` stays true were refused; `below_alert` in an INSERT, UPDATE of the location, DELETE and TRUNCATE were denied. As the owner, changing the location and DELETE were refused by the triggers. Down was refused with levels, refused after they were cleared but a kitchen notification existed, and passed with neither. The builder repeats this as tests on the final file.

## 4. One levels calculation

`itemLevelsCtes` stays the only one. Extend it; do not write a second.
- Its `stock` CTE reads from a new first step `stock_at` (sum per item and location). Tried on the data of section 8: every column of `levels` equal to today's.
- New `kitchenLevelsCtes` beside it (kitchen places, stock from the same `stock_at` plus the internal transit of D-1, levels, `levelStatusSql`, `suggestedQtySql`). One ledger scan serves stores and kitchens.
- The kitchen stock expression lives once in `kitchen-levels.ts`; report, item answer, silent update and alert check use it.
- The sheet uses `reorderList` of the item repository with an option that adds Order mein. The service copies named fields to the sheet row, so a rate cannot pass through. `GET /reorder-list` answers exactly as today.
- Packs on the server: `div(s, f) + (mod(s, f) > 0)::int`, the same result as the client's `packsNeeded` (test on both).
- `demandPrefill` and `groupBySupplier` move out of `ReorderPage.tsx` to `demand-prefill.ts`; both pages use them.
- Reuse: `sendCsv`, `csvFile`, `useCsvDownload`, `ReportActions`, `PrintTable`, `A4Print`, `ReportTabs`, `StockStatusBadge`, `allowedLocationIds`, `NewPurchaseDemandDialog`.

## 4a. Kitchen "stock low" notification (D-13)

**When**

| Case | Result |
|---|---|
| Stock goes from ≥ alert to < alert | State true, one message |
| Falls further while below | Nothing |
| Back to ≥ alert | State false, no message; the next fall sends a new one |
| Down and up again inside one transaction | Nothing: only the end result of the transaction counts |
| Level set, changed or removed | State set silently, for the kitchens in the PATCH. A new level the stock is already under sends nothing; removed = false; set again = silent again |
| Import (bulk mode) | State only, no message |
| Freezer to its own kitchen, or back | Nothing on send and on receive (D-1). If less is received than sent, the loss counts and may cross |
| Transfer into the kitchen from elsewhere | Counts on receive |
| Transfer out of the kitchen | Counts on send; a cancel brings it back |
| Kitchen or item switched off | State kept right, no message (DEFAULT, as D-6) |
| Item without an alert level at that kitchen | Nothing |

**Event.** The existing type `stock.below_alert`, no new type or permission. Location = the kitchen, also when a freezer moved; actor null, as the store alert. Facts gain two optional keys, `kitchen_id` and `kitchen_name`, always together; a store event carries neither and its facts, text and link stay byte for byte as today.
- Dedupe key `low:<item_id>:<kitchen_id>:<highest ledger_seq of the item in that kitchen and its freezers>`. The store key has three parts, so they never meet.
- Title `Stock low: <item> at <kitchen>`, body `<item code> · below its alert level`, payload plus `kitchen_name`, link `/stock/reports/low-stock?place=<kitchen_id>` (the page reads `place` from the address).
- Lock screen: title "Stock low", body "An item at <kitchen> is below its alert level" (no item name, NQ-4). No quantity or level anywhere.

**Who sees it.** Users of the branch who hold `stock.level.alert`: Owner and Manager by default. The existing rule for a login tied to a kitchen applies unchanged at sending, in the list and on push (`inventory_kitchen_of`): it gets the message only for its own kitchen, only if the Owner gave it the code, and never one of another kitchen or of the stores. Other roles are not tied to a place and see all kitchens. Other branches get nothing.

**Where it runs.** `applyKitchenLevelAlerts(client)` in `withTransaction`, **after** `flushPendingLiveChanges` and right before COMMIT. Every ledger writer, POS included, goes through this function.
- `record-locks.ts` keeps a second list of touched pairs. `markPairMoved` fills it; `takeMovedPairs` does not empty it (a transfer takes its pairs earlier); this step empties it, and BEGIN / end of transaction clear it.
- One extra mark, "check only", for every line in `receive` of a transfer: a line received as 0 writes no movement but ends the internal transit.
- No touched pair → no query. Otherwise **one** named statement per branch: pairs → their kitchen → rows of `item_kitchen_level` with an alert (primary key) → stock now → UPDATE of the rows whose state changes → the new crossings. An item without a kitchen level ends at that primary key lookup. One outbox insert per crossing.
- **Stock now without adding up the ledger again:** for a pair this transaction moved, the live writer has just stored the pair's exact balance and `ledger_seq` in `data_change` (STOCK_POSITION); read that row by its key. For the kitchen's other places, and for all of them in an import, sum the ledger with `location_id = <one place>` per place. Never read `data_change` for a pair this transaction did not write: an import leaves those rows old. Never `location_id = ANY(...)`: PostgreSQL then read all ledger rows of the item (121 against 38 ms for 3 items). A test proves both ways give the same total.

**Lock order:** (POS or document rows) → locations FOR SHARE → items FOR SHARE → pair locks → movements → `item_stock_alert` rows (store alert, as today) → `data_change_cursor` of the branch → `item_kitchen_level` rows → outbox insert → COMMIT. In POS the cursor is already taken by `publish()`, before the store alert; that is as today.

**Why it adds no deadlock**
1. Everyone who changes `below_alert` through a movement holds the branch's `data_change_cursor` first and keeps it to COMMIT. Two such transactions are never in this step together, so they never wait for each other's level rows.
2. The other writer, the item PATCH, holds the item row FOR UPDATE. A movement of that item holds the same row FOR SHARE, or KEY SHARE through the foreign key of `stock_movement`. The two exclude each other before either reaches a level row.
3. So the row lock in this step never waits, and a lock that never waits cannot be part of a deadlock.
4. The step reads after the cursor is held, so it sees every earlier commit: two sales at once give one message.

The step must stay after the cursor. Copying the store alert's place (before the cursor) is wrong here: a POS sale at the kitchen holds the cursor and would wait for the state row, while a transfer into its freezer holds the state row and waits for the cursor.

**Silent update on PATCH:** after the upserts, one UPDATE for the named kitchens: `below_alert = (alert_qty IS NOT NULL AND stock < alert_qty)`, summing the ledger, under the item lock.

**Failure:** an error in the step rolls the whole transaction back and is reported, as with the store alert; nothing is swallowed.

**Time budget.** Order Ready, 10 lines, over HTTP: p95 < 200 ms in total (POS-6 and ADR-0021, unchanged); the step itself adds at most 10 ms at p95 with levels on every item, 3 ms with none. Measured with a prototype of this section on `pos6-speed` (600 000 ledger rows, 15 000 per item and place, 60 runs, 2 cores, one after the other):

| Ready of 10 lines | median | p95 |
|---|---|---|
| Without the step | 92 ms | 122 ms |
| With it, no kitchen level | 90 ms | 115 ms |
| With it, a level on every item and kitchen | 95 ms | 119 ms |
| First try, adding up the ledger again (rejected) | 155 ms | 176 ms |

The first three are equal within the noise of the machine (the same "without" run gave 76 / 96 ms a few minutes earlier). Take-back and Done moved the same way: worst p95 with levels 132 ms, without 134 ms. Not measured: several terminals at once, and a full year of ledger. With a year the live writer's own sum, already there today, grows; this step does not, except for a freezer with many entries.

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
- **Kitchen login:** `allowedLocationIds`; only its own kitchen in rows, places, counts, item answer and PATCH; `place=STORES` is 404. By default it has no `stock.view`, so it sees neither screen (Q-E, DEFAULT).
- **Store Keeper:** by default no `stock.view` and no `po.view`, so he does not open the sheet; Owner or Manager prints it and he signs the paper (PKQ-219 (c)). No right changes.
- **Kitchen notification:** holders of the existing `stock.level.alert` (4a).

## 8. Tests, speed, review

**Old tests that must pass unchanged:** backend `mahir-4.1-db`, `mahir-4.1-prices-levels` (its stock-low tests are the proof that the store alert did not change), `mahir-4.3-db`, `mahir-4.3-purchase-demand-return`, `purchase-order`, `item-postgres`, `mahir-6.1`, `6.2`, `6.4`, `6.7`, `pos6-postgres`, `pos6-speed`, `pos-concurrency`, `live-data-l1`, `live-data-l2`, `stock-transfer`, `stock-count`, `production`, `production-db`, `wastage`, `wastage-db`, `data-import`, `notifications-p1a`, `push-p1b`, `db-reference`, unit `item-api`, `permissions`, `notifications`, `mahir-4.1-prices-levels`; frontend `PricesLevels`, `ItemLevelsLive`, `ItemFormPage`, `ReorderPage`, `PurchaseDemands`, `StockReports`, `Sidebar`. `db-reference` needs the regenerated DATABASE.md.

**New tests:**
1. Migration: section 3, each refusal, down with and without levels, grants as the runtime role.
2. Status and Aur chahiye at each border for a store and a kitchen with equal figures → equal results; kitchen freezer and freezer-to-kitchen goods on the way counted; store freezer and other transit not; minus stock.
3. Order mein: part received, over-received line, closed, cancelled, old revision, purchase return, two packs of one item, other branch.
4. PATCH: one kitchen changed, others kept; clear; bad order rolls back everything; audit before / after; two edits at once; edit against switching the kitchen off.
5. Kitchen login, other branch, each missing permission; `on_order` absent without `po.view`.
6. Low stock counts against rows; D-7; order; limit; CSV = JSON.
7. Sheet: Maida 220 → 5 × 50 = 250; no pack; inactive pack; alert only; **no key or CSV column with rate, cost, price, amount or value**, also for an Owner.
8. Kitchen notification (4a), on real PostgreSQL:
   - exactly at the alert: none; below: one, with the right key, location, facts, text and link, no quantity; further down: none; back up and down again: a second one;
   - two sales at once that together cross: one message. The same with one at the kitchen and one at its freezer;
   - rollback after the movement: no event, state unchanged;
   - transfer into the kitchen (on receive) brings it back, out of it (on send) crosses, cancel brings it back;
   - freezer to kitchen and back: none on send or receive; received 0 with a reason: crosses;
   - through each writer: Ready, take-back, batch, wastage, count, adjustment, receipt, purchase return;
   - level set, changed, removed, set again: silent, state right; import: state only; kitchen or item switched off: state only; no level: no row changes;
   - PATCH of a level against a sale of the same item at the same moment: state right at the end;
   - recipients: Owner, Manager; a Kitchen login with the code only for its own kitchen, in the list and on push; without the code nobody; no message and no state change in another branch;
   - many movements at once on a kitchen, its freezer and transfers between them, together with POS Ready: no deadlock counted by PostgreSQL (`pg_stat_database.deadlocks` unchanged);
   - the stock read from `data_change` equals the ledger sum;
   - a store item crossing gives the 4.1 message exactly as before, also when a kitchen item crosses in the same transaction (then two messages).
9. Timing before and after, `pos6-speed` on the same machine one after the other: main, this branch without levels, this branch with a level on every item and kitchen. Budget of 4a; the figures go into the report.
10. Screen: ticks, 100 limit, Miqdar, prefill equal to the Reorder list, print content with two signature lines, `?place=` from the notification opens that kitchen. Screenshots of the four boards against the design.

**Speed.** SQL times of the prototype (1 000 items, 7 locations, 3 kitchens, 2 001 kitchen levels, 50 000 PO lines, 2 cores, not over HTTP; measured before the internal transit of D-1 was added, so the builder measures again):

| Ledger rows | Low stock median / p95 | Sheet median / p95 | Sheet with today's levels CTEs |
|---|---|---|---|
| 500 000 | 227 / 312 ms | 296 / 463 ms | 296 / 448 ms |
| 3 740 000 (the year of 6.4's speed note) | 1.5 / 2.2 s | 1.4 / 1.7 s | 1.4 / 1.9 s |

ADR-0021's 200 ms is **not** met with a full year of ledger. The cost is the all-time sum that 4.1's Reorder list already pays, not something 6.9 adds. **The Master accepts this as a stated limitation of this slice** (2026-12-25). Budget, over HTTP: p95 ≤ 500 ms at 500 000 rows, ≤ 2.5 s at 3.7 million, and the Reorder list not slower than before the change. Named follow-up, the cure: the 6.3 day-end snapshot used for balances ("PERF-3b" in the 6.3 contract), after 6.3 is in main; not in this slice.

**Review.** **Two separate reviewers, one QA and one Security**, neither of them a builder. The slice changes no quantity and no value itself, but the notification step runs inside every transaction that moves stock, order Ready included; AGENTS.md gate 4 says: when in doubt, treat it as a stock change. Builders run the tests of what they changed; QA runs the full backend and frontend suites once on the merge commit (Lean rule 5) and compares the screens with the design. Security looks at least at: the lock order and "after the cursor" of 4a, branch and kitchen limits of rows, PATCH and notification, no quantity in the message, no rate on the sheet, the grants. Fixes after review may be re-checked by one combined agent.

**Other branches.** 6.3 and 6.5 edit the same report files (`shared.tsx`, `StockReportsPage.tsx`, `api.ts`, `types.ts`, `index.ts`, `App.tsx`, `routes.ts`, `breadcrumbs.ts`) and the end of `runtime-grants.sql`; 6.5 also edits the `rates` CTE of `item-cost.ts` (this slice edits only `stock`). 4.5, 4.6 and 4.7 (4.7 may touch the same stock writers and `transaction.ts`) were not in this clone, so their overlap is **not checked**; the Master checks it at the merge. Keep edits as added lines or blocks; at a conflict keep both sides.

## 9. Questions: all settled

| # | Question | Result |
|---|---|---|
| Q-A | Notification when a kitchen's item goes below its alert, and to whom? | **Owner: yes**, to the holders of the existing `stock.level.alert` (PKQ-219 (a)); built as 4a |
| Q-B | Should a kitchen's low item lead to a kitchen demand on the store? | **Owner: not now**, only shown (PKQ-219 (b)) |
| Q-C | Which items count as "level nahi lage" at a kitchen? | DEFAULT, not asked: only items that kitchen has had in stock (D-7) |
| Q-D | Should the Store Keeper open the sheet himself? | **Owner: no right changes**; Owner or Manager prints it (PKQ-219 (c)) |
| Q-E | Should a Kitchen login see its own kitchen's low items? | DEFAULT, not asked: no change; the Owner can tick `stock.view`, and the server then limits it to that kitchen. No menu entry in this slice |

## 10. Risks

- Levels are in the base unit; changing an item's base unit does not convert them (as 4.1).
- Kitchen stock is only as right as recipes and counts; a kitchen in minus shows "Khatam" and asks for more than max.
- An item a kitchen uses close to its alert level can cross several times a day, one message each time. That is the rule asked for; no waiting time was approved.
- The step holds the branch's `data_change_cursor` a little longer at each stock movement; test 9 shows it for one terminal only.
- **Looked at, no problem:** 4.1's store alert locks its rows before the cursor in transfers but after it in a POS sale. This could only deadlock if a department took its stock from a store location, and that is refused by the API (`DEPARTMENT_LOCATION_NOT_KITCHEN`) and by the trigger in `202612160030` (checked by the Security review, 2026-12-25).

## 11. Builder notes (2026-12-25)

What was built differently from the words above, or placed where the contract left it open. No rule was added.

1. **Two reads on the item form.** The form asks `?levels=true` (as before) and, with `stock.view`, a second time `?kitchen_levels=true`: an old test of the form, which had to pass unchanged, fixes the first request. If the second fails, the form shows the error, never an empty kitchen table. The API also takes both flags in one request.
2. **Section 4 "option" of `reorderList`** is a second repository method, `reorderSheet`, over the same private query; `reorderList` runs the same SQL as before. `onOrderSql` stands beside the extracted "pending" expression in `pg-purchase-order-repository.ts`; `refreshPurchaseOrderAfterReceipt` uses the extracted expression too.
3. **Small additive edits of shared parts:** `ReportActions` takes an own paper (`page`) and `printDisabled`; `PrintTable` takes `grid` (cell lines, to write on) and a column `width`; `StockStatusBadge` takes `shown` (the design's Khatam / Kam / Order karein with its colours; other screens unchanged). New files not in the list: `stock/reports/paths.ts`, `use-report.ts`.
4. **Paper** is A4 landscape (design board Print). An item without an active pack prints "60 × kg" under Packs, as the design. "Banaya" is the login's name.
5. **After "Demand banao" is saved** its rows lose their tick, as on the Reorder list. A row unticked by hand stays unticked over a change of filter.
6. **Level fields** are cells of one table; the store fields keep their names for screen readers ("Alert quantity"); the three help texts under them became one note.
7. **A message can be lost in one very rare case.** The key of section 4a uses the highest `ledger_seq`. A crossing without a new ledger entry (goods between a kitchen and its freezer received as 0) after another crossing with the same highest entry (possible only when the level was changed in between) has the same key, and the outbox drops it. The state stays right.
8. **Item switched off:** no API switches an item off today, so that case is tested as the schema owner.
9. **The suspected 4.1 store-alert deadlock** (section 10) was not touched and none of the tests produced a deadlock; the load test has no item with a store alert, so it says nothing about that suspicion.
10. **Without the new grants every stock movement fails** (order Ready included): the README upgrade note says so.

**Timings**, over HTTP, PostgreSQL 16, Node 24, 2 cores, one run after the other.

Order Ready / take-back / Done of 10 lines (`pos6-speed`, 600 000 ledger rows, 60 runs each; two rounds), median / p95 in ms:

| Round | Build | Ready | Take-back | Done |
|---|---|---|---|---|
| 1 | main | 95 / 124 | 92 / 119 | 102 / 130 |
| 1 | this branch, no kitchen level | 97 / 127 | 93 / 113 | 99 / 123 |
| 1 | this branch, a level on every item and kitchen | 104 / 124 | 104 / 123 | 110 / 135 |
| 2 | main | 99 / 120 | 95 / 117 | 107 / 134 |
| 2 | this branch, no kitchen level | 99 / 132 | 93 / 118 | 110 / 133 |
| 2 | this branch, a level on every item and kitchen | 100 / 123 | 98 / 122 | 108 / 137 |

All p95 are under 200 ms. With levels everywhere the p95 is at most 5 ms above main (budget 10). Without levels the median is within about 3 ms of main; the p95 went from -7 to +11 ms, which is the noise of the machine (main itself gave 77 / 99 for Ready an hour earlier), so the 3 ms budget of that row is neither shown nor broken by these runs. Not measured: several terminals at once.

Reports (1 000 items, 7 locations, 3 kitchens, 2 001 kitchen levels, 50 000 PO lines, 40 / 20 runs), median / p95:

| Ledger rows | Reorder list, main | Reorder list, this branch | Low stock, all places | Demand sheet | Item with kitchen levels |
|---|---|---|---|---|---|
| 500 000 | 242 / 397 and 233 / 391 ms | 232 / 371 ms | 227 / 359 ms | 231 / 375 ms | 7 / 10 ms |
| 3 740 000 | 1.33 / 1.98 s | 1.19 / 2.04 s | 1.26 / 1.86 s | 1.33 / 2.22 s | 9 / 10 ms |

Inside the budget of section 8 (500 ms; 2.5 s).

After the reviews of 02a6a4ab (QA and Security, both PASS WITH NOTES): the levels box no longer widens the item form on a phone; the paper's heading row is grey as in the design; the card "Khatam" says that an item is counted once per place (D-7); a test proves the paper follows "Miqdar". Left as they are: two people saving the same kitchen's levels at the same time (the last save wins, both in the history, as the store levels of 4.1); the very rare lost message (state stays right); a wrong kitchen level shows its error only beside the field; signatures directly under the table.

Main 9d7c30fd (thirteen slices) merged in on 2026-12-25; the migration is now `202612310680` (0670 belongs to 7.4 part 2).
