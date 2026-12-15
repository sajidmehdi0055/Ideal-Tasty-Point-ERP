# POS-6 contract: stock deducted from sales by recipe

Revision 1 (Architect, 2026-12-15) on `feat/pos-6` from main 3cf70c6. Status: **for the Master's review**; not yet reviewed by Security / Review.
Module: Inventory (owner of the write contract, its tables and reports) with POS as the only caller (C.0.1). Requirement references: plan `pos-kds-purchaser-plan.md` "POS-6 — Stock from sales (outline)" (acceptance 1–9), R-39, R-80, R-83 … R-89, R-107 … R-111; `rcp-1-prd-0-contract.md` 5.6, 6, 9 (interface and rules 1–10); `pos-5-contract.md` 1.2, 5.3 (spares, "POS-6 hook", `READY_TAKEBACK_SPARE_EXISTS`); MODULE-BOUNDARIES.md; ADR-0018, ADR-0019, ADR-0021, ADR-0023; new **ADR-0025** (Proposed).
Marks: **[DEFAULT (Master)]** = a choice this contract makes where no source decides it; the Master confirms or changes it before build (all listed in 14). **[technical]** = an engineering choice without business effect.

---

## 0. What is already decided (not reopened here)

| Source | Decision used |
|---|---|
| R-80, R-85, PKQ-20 | Stock goes down when the department presses **Ready**, once per Ready line. |
| R-39, PKQ-31 | A hand-over confirmed before Ready makes those lines Ready, stamped with the cashier; stock goes down then. |
| R-83, PKQ-18 | The sale reduces the stock of the **department's own location**; each POS department is linked to one location (RCP-1 6.2). |
| R-84, R-87, R-110 | Recipe per menu size (and optional add-on recipe); a deal deducts only through its parts; a recipe names the prepared WIP item. |
| R-88 as changed by PKQ-69 | Take-back reverses; **no cancellation ever reverses**; a Ready from a spare deducts nothing. |
| R-89 | A sale is never refused for missing stock; below zero shows on the minus list (ADR-0025); a size without a recipe still sells, deducts nothing and is listed. |
| R-107 … R-109, PKQ-22 … 24, PKQ-73 | Store → department transfers; daily blind count at day close, finalised by Manager / Owner; first day: count Lower Kitchen, transfer to departments; one Kitchen login per department location. |
| rcp-1 9 | The interface `StockFromSales` and rules 1–10, built as written; two technical additions in 5.1. |

---

## 1. Scope

### 1.1 In scope

1. Inventory: `StockFromSales` (`consumeOnReady`, `reverseOnTakeBack`, their batch forms), tables `sale_consumption`, `sale_consumption_part`, `sale_movement`, ledger types `SALE` / `SALE_REVERSAL`, the sale-actor check.
2. POS: every path that makes a line Ready or takes a Ready back calls the contract **inside its own transaction** (6).
3. "Sold without recipe" list (R-89) — API and a tab on the Recipes page.
4. Department-location report (rule 10) and the day report's "department links and moves" section.
5. Day close: a non-blocking reminder of department locations not counted today (R-108).
6. ADR-0025; migration `202612210010_inventory_stock_from_sales.sql`; runtime grants.

### 1.2 Out of scope (and the hook left)

Costing / valuation of consumption; Production module batch recipes (R-111); a wastage stock-out (the count shows wastage, R-86); counts on menu buttons and blocking at 0 (POS-8, R-141); a "first-day" wizard (R-109 runs on existing screens, 8.3); a `reverseCancelled` call (rcp-1 9: reserved shape, not built); refusal or warning at Ready for low stock (ADR-0025 D-02).

---

## 2. Database

### 2.1 Tables (summary)

| Table | Owner | Purpose | Writes |
|---|---|---|---|
| `sale_consumption` | Inventory | One row per (order line, `ready_seq`): kind `DEDUCTED` / `FROM_SPARE` / `NO_RECIPE` / `NO_LOCATION`, cause `READY` / `SPARE` / `HANDOVER`, the location used (stored, rule 10), size, quantity, `movement_count`, spare link (`spare_id`, `source_consumption_id`), actor + stamped role + session, take-back stamp (`reversed_by`, `reversed_role`, `reversed_session_id`, `reversed_at`) | INSERT; one UPDATE (the take-back) |
| `sale_consumption_part` | Inventory | Part 1 = the size, parts 2… = the line's add-ons, each with the recipe version in force at the call (`NULL` = none → `NO_RECIPE`) | INSERT only |
| `sale_movement` | Inventory | Link of each `SALE` / `SALE_REVERSAL` movement to its consumption: item, location, base quantity; a reversal names the `SALE` it takes back | INSERT only |
| `stock_movement` | Inventory | + types `SALE` (−, no reason), `SALE_REVERSAL` (+, no reason) | existing grant |
| `stock_movement_audit` | Inventory | `actor_role` may be `STATION`; for sale movements actor and role are stamped from the consumption | existing grant |

No POS table changes. No new permission, notification event, entity type or live type.

### 2.2 Migration `backend/migrations/202612210010_inventory_stock_from_sales.sql` (the committed file is the contract text)

The file is committed with this revision and is copied **as is** by the Backend agent (no edits; a needed change goes back to the Architect). What it does, in order:

| § | Change | Relative / guarded |
|---|---|---|
| 0 | `pg_temp.pos6_set_values` = POS-5 rev 3's `pos5_set_values` plus refusals of a NULL value, a value to add already present, a value to remove absent, an empty result | reads `pg_get_constraintdef`; refuses any non-list shape |
| 1 | `stock_movement_movement_type_check` += `SALE`, `SALE_REVERSAL`; `stock_movement_check` re-written with `SALE_REVERSAL` in the positive group and `SALE` in the negative group | type list relative; shape CHECK re-written only if it is exactly RCP-1's text, else the migration fails ("merge the shapes by hand") |
| 2 | `inventory_validate_stock_movement`: the phrase `NEW.movement_type NOT IN ('TRANSFER_OUT', 'TRANSFER_EXCESS_OUT')` becomes `… 'TRANSFER_EXCESS_OUT', 'SALE')` (ADR-0025: a SALE skips the "not below zero" sum) | re-created from `pg_get_functiondef` with that one phrase replaced; refused unless the phrase occurs exactly once |
| 3 | `inventory_sale_actor_role(user, branch, cause)` (rule 8) | — |
| 4 | `sale_consumption` + insert trigger, update guard, no delete / truncate; `sale_consumption_one_open` partial unique index (rule 5); role lists built from `app_user_role_check` | — |
| 5 | `sale_consumption_part` + insert trigger | — |
| 6 | `sale_movement` + insert trigger; deferred `stock_movement_sale_linked` (every sale movement linked at COMMIT); deferred `sale_consumption_complete` | — |
| 7 | `stock_movement_audit_actor_role_check` += `STATION` (then asserted ⊇ every `app_user` role); `stock_movement_audit_sale_stamp` BEFORE INSERT | list relative |
| Down | Refused once any consumption, sale movement or STATION movement audit exists; otherwise drops every POS-6 object, narrows only POS-6's values, restores the shape CHECK and the function phrase (refused unless the POS-6 phrase is there exactly once) | — |

What the triggers enforce (database backstop of rules 1–8; the service checks first and maps to the codes of 7.6):

- **Insert of a consumption:** written un-reversed; `actor_role` := `inventory_sale_actor_role(actor_id, branch_id, cause)`; `session_id` must be the actor's (`user_session`); the order line (FK `(id, branch_id)`) is not a `DEAL` line, is of the same size, and is `READY` with exactly this `ready_seq` (`SALE_LINE_NOT_READY`); a location is a `KITCHEN` location of the branch, read `FOR SHARE`; `FROM_SPARE` ⇔ a `pos_spare_use` row exists for (spare, line, `ready_seq`), and its source is the un-reversed consumption of the spare's cancelled line, same branch and size, another line (`SPARE_SOURCE_NOT_FOUND`); any other kind for a Ready that has a `pos_spare_use` is refused (`SALE_SPARE_INVALID`). Shape CHECK per kind (`DEDUCTED` / `NO_RECIPE`: location set; `NO_LOCATION`: location null; `FROM_SPARE`: cause `SPARE`, spare and source set; movement_count 0 unless `DEDUCTED`).
- **Take-back (UPDATE):** only `reversed_by` / `reversed_session_id` from un-reversed, nothing else changes (`SALE_CONSUMPTION_IMMUTABLE`); `reversed_role` stamped with cause `TAKE_BACK`; the line must be back to `NEW` with the same `ready_seq` (`SALE_LINE_NOT_TAKEN_BACK`); `reversed_at` / `reversed_tx` stamped.
- **Parts:** only in the consumption's own transaction and for `DEDUCTED` / `NO_RECIPE`; part 1 is the line's size (quantity 1); an add-on part must be on the line (`pos_order_line_addon`); `recipe_version_id` must equal the target's ACTIVE version at that moment, or be NULL exactly when none is ACTIVE.
- **Sale movement link:** the movement's type, item, location and signed quantity match; the location is the consumption's stored location; a `SALE` only for a new un-reversed `DEDUCTED` consumption; a `SALE_REVERSAL` only in the take-back's transaction and equal (item, location, quantity) to the `SALE` it names (unique); one `SALE` per item per consumption (rule 2).
- **At COMMIT:** every `SALE` / `SALE_REVERSAL` movement is linked; a consumption has exactly `movement_count` SALE links, its parts (`DEDUCTED`: ≥ 1, part 1 (the size) not missing, add-on parts may be missing; `NO_RECIPE`: part 1 missing; others: none) [Master decision P6-13], and once reversed one reversal per SALE.
- **Movement audit:** for a sale movement the link must exist first; `actor_id` / `actor_role` are overwritten from the consumption (`reversed_*` for a reversal), whatever the service sent.

### 2.3 Runtime grants — appended to `backend/scripts/runtime-grants.sql` (committed)

```sql
GRANT SELECT ON sale_consumption, sale_consumption_part, sale_movement TO :"runtime_role";
GRANT INSERT (id, branch_id, order_line_id, ready_seq, kind, cause, location_id, menu_item_size_id, quantity, movement_count, spare_id,
  source_consumption_id, actor_id, session_id),
  UPDATE (reversed_by, reversed_session_id) ON sale_consumption TO :"runtime_role";
GRANT INSERT (consumption_id, part_no, target_kind, target_id, quantity, recipe_version_id) ON sale_consumption_part TO :"runtime_role";
GRANT INSERT (movement_id, branch_id, consumption_id, direction, item_id, location_id, quantity_base, reverses_movement_id)
  ON sale_movement TO :"runtime_role";
```

No grant on `actor_role`, `created_at`, `created_tx`, `reversed_role`, `reversed_at`, `reversed_tx` (stamped). The triggers' reads (`pos_order_line`, `pos_order_line_addon`, `pos_spare`, `pos_spare_use`, `pos_cancellation_line`, `menu_recipe*`, `role_permission`, `user_permission_override`, `app_user`, `user_session`, `stock_location`) use existing SELECT grants; `FOR SHARE` on `app_user` / `stock_location` / `item_master` works through their existing column UPDATE grants. `UPDATE (reversed_by, …)` also lets the service lock a consumption `FOR UPDATE`.

### 2.4 Lock order and write order (one order everywhere)

POS first, exactly as today: (business day where the path takes it) → order `FOR UPDATE` → tickets `FOR UPDATE` (id order) → the lines (by their `UPDATE`) → spare `FOR UPDATE` (Use spare) → `pos_spare_use` insert. **Then one Inventory call** (batch form, 5.1), **then** POS's audit rows and `publish()` (live data). Inventory inside the call:

| Step | consumeOnReadyBatch | reverseOnTakeBackBatch |
|---|---|---|
| 1 | actor's `app_user` row `FOR SHARE` (also inside the triggers) | same |
| 2 | — | the consumptions of (line, `ready_seq`) `FOR UPDATE` (id order) and their stored `SALE` links |
| 3 | the locations `FOR SHARE` (id order) | the stored locations `FOR SHARE` (no active check, rule 6) |
| 4 | recipes in force: one query over all targets (`menu_recipe` → ACTIVE `menu_recipe_version` → lines) | — |
| 5 | stock items `FOR SHARE` in id order (no active check: an item in a recipe in force cannot be switched off, RCP-1) | the stored items `FOR SHARE`, id order |
| 6 | pair locks `lockStockPair(item, location)` in (item id, location id) order, all pairs of the call | same, stored pairs |
| 7 | multi-row INSERT `sale_consumption` → `sale_consumption_part` → `stock_movement` (`SALE`) → `sale_movement` → `stock_movement_audit` (`appendStockMovementAudit`-equivalent, marks the pair moved) | UPDATE consumptions (take-back stamp) → `stock_movement` (`SALE_REVERSAL`) → `sale_movement` → audit |

The live `STOCK_POSITION` rows are written by the existing end-of-transaction flush (`live-flush.ts`), after POS's `publish()`. Order **pair locks → `data_change_cursor`** is the same as transfers, counts and batches, so the call must come **before** `publish()` [technical]. A rider hand-over of several orders collects every forced line and makes **one** call [technical: one sorted set of pair locks per transaction; two calls could take pairs out of order — still retried on 40P01 by `withRetriedTransaction`, but avoided]. Two departments' Readies on different items never wait on each other; the same pair serialises for the length of the insert (measured, 2.6).

### 2.5 Indexes and expected sizes

Expected [technical estimate]: ≤ 600 orders a day × ≤ 4 Ready lines → ≤ 2 400 consumptions a day (≈ 0.9 M a year); ≤ 4 items per recipe → ≤ 10 000 `SALE` movements a day (≈ 3.5 M a year). Indexes: `sale_consumption_once (order_line_id, ready_seq)`, `sale_consumption_one_open (order_line_id) WHERE reversed_at IS NULL`, `sale_consumption_branch_time_idx (branch_id, created_at)` (reports), `sale_consumption_location_time_idx (location_id, created_at)` (department-location report), `sale_consumption_missing_idx (branch_id, created_at) WHERE kind IN ('NO_RECIPE','NO_LOCATION')` (sold-without-recipe list), `sale_consumption_source_idx`, `sale_consumption_part_missing_idx (target_id) WHERE recipe_version_id IS NULL`, `sale_movement` PK + `sale_movement_item_once (consumption_id, direction, item_id)` (also the take-back read) + unique `reverses_movement_id`. A SALE skips the ledger trigger's balance sum (ADR-0025), so its insert cost does not grow with the ledger.

**Risk for the Master (not built here):** the minus list (`listNegativeBalances`) and balance reads aggregate the pair's whole ledger; sales multiply ledger rows by ~10×. The speed test (12.4) measures the minus list at ≥ 200 000 movements; if it exceeds ADR-0021's list target a balance snapshot is a separate perf slice.

### 2.6 What was run on PostgreSQL 16 (2026-12-15)

Disposable server `127.0.0.1:5432` (test only). Databases `pos6_scratch`, `pos6_base` and per-run schemas in `erp_test`; dropped or disposable afterwards. Node 24, `node-pg-migrate` as `npm run migrate` (normal order check; `--check-order false` never used).

1. **Upgrade from main:** `pos6_scratch` migrated with main's 35 migrations, then `up` applied only `202612210010` → "Migrations complete!".
2. **Down / Up:** `down 1` → complete; `pg_dump -s` equals a fresh 35-migration database (`pos6_base`) byte for byte except the dump's random `\restrict` token; `up` again → identical to the first Up (same diff rule).
3. **Fresh from empty with the order check:** every harness run below migrates an empty schema with all 36 migrations (`runAuthoritativeMigrate`) — passed.
4. **Grants as the restricted runtime role:** `psql -v ON_ERROR_STOP=1 -v runtime_role=pos6_rt -f scripts/runtime-grants.sql` on `pos6_scratch` → no error; in the harness (`applyRuntimeGrants`, runtime pool `SET ROLE`) every statement below ran as the runtime role.
5. **Behaviour (scratch harness test, not committed):** a 10-line ticket at a department location with no stock → Ready + deduction committed, balance −0.300000 (ADR-0025); `stock_movement_audit` rows stamped `STATION` / the screen user although the service sent `OWNER` / `x`; 30 `STOCK_POSITION` rows written at COMMIT. Refused as intended: a STATION with `kds.ticket.ready` DENY (`SALE_ACTOR_INVALID`); a Cashier with cause READY (`SALE_ACTOR_INVALID`); a line not Ready (`SALE_LINE_NOT_READY`); the same (line, `ready_seq`) twice (`sale_consumption_once`); a `SALE` movement without link (deferred check); OPENING at a pair that already has a SALE (existing rule, ADR-0025 D-01). Allowed: a Cashier with cause HANDOVER; a take-back (line back to NEW, consumption stamped, `SALE_REVERSAL` per stored `SALE`).
6. **Existing tests with the migration in place** (`TEST_DATABASE_URL`): stock, stock-transfer, negative-stock, production, stock-count, pos-orders, rcp1-db → **117 passed**. Expected failures to be fixed by the Backend agent: `pos5-migration-postgres.test.ts` "is the newest migration" (now POS-6's) and `db-reference-postgres.test.ts` (regenerate `docs/reference/DATABASE.md`).
7. **Speed (in-transaction decision, rule 9):** localhost, runtime role, one session, 60 runs each after warm-up, ledger 1 860 SALE rows. 10-line ticket, 10 different sizes × 3 stock items, quantity 2: line Ready UPDATE + commit **p50 5.4 / p95 11.0 ms**; the same + the deduction (location, recipes, items `FOR SHARE`, 30 pair locks, 10 consumptions, 10 parts, 30 SALE + links + audits, deferred checks, 30 STOCK_POSITION) **p50 22.5 / p95 32.2 ms** → the deduction adds ≈ 17 / 21 ms. Today's HTTP Ready of that 10-line ticket (STATION, no deduction) **p50 16.4 / p95 23.0 ms**. Expected Ready with deduction ≈ **45–55 ms p95**, four times under the 200 ms target. **Decision: in POS's transaction** (no outbox): stock never out of step with Ready, no second failure path, no retry queue.

---

## 3. Rules and where each is enforced

| # | Rule | Service | Database |
|---|---|---|---|
| R1 | Recipe in force at the call; version id stored per part | Inventory 5.2 | part trigger (ACTIVE now) |
| R2 | One SALE per item: Σ (size base qty × qty) + Σ (add-on base qty × add-on qty × qty), stored base unit | Inventory | `sale_movement_item_once`, link trigger |
| R3 | Spares: FROM_SPARE, no movement, linked source; take-back refused by POS (`READY_TAKEBACK_SPARE_EXISTS`, POS-5) | POS-5 guard (unchanged); Inventory | consumption trigger (spare use ⇔ FROM_SPARE; source) |
| R4 | Never refused for missing stock | — | ledger trigger (ADR-0025) |
| R5 | Once per (line, `ready_seq`); one open per line; one reversal per SALE | Inventory (ALREADY_DONE) | unique indexes |
| R6 | Reversal uses stored location, items, quantities; never refused for inactive item / location | Inventory | link trigger |
| R7 | Lock order 2.4 | POS + Inventory | ledger trigger pair lock (same key) |
| R8 | Sale actor by effective permissions; role stamped | POS route permission (first) | `inventory_sale_actor_role`; audit stamp |
| R9 | In POS's transaction | POS call sites (6) | line state checked by trigger |
| R10 | Location stored per consumption; reports group by it | Inventory reports | column `location_id` |
| R11 | A deal parent line is never passed; deal PART lines are | POS | consumption trigger |
| R12 | Cancel never reverses; Ready of a spare deducts nothing | POS (no call) | — |

---

## 4. Roles and permissions

**No new permission code.** Reused:

| Need | Code (existing) | Starting holders | Why it fits |
|---|---|---|---|
| Mark Ready / take back / Use spare (causes READY, TAKE_BACK, SPARE) | `kds.ticket.ready` (+ `kds.ticket.view`) | Owner, Manager, STATION | the route's own code (rule 8) |
| Hand-over before Ready (HANDOVER: Done, rider hand-over) | `pos.order.done` (+ `pos.order.view`) | Owner, Manager, Cashier | `pos.delivery.handover` requires `pos.order.done` |
| "Sold without recipe" list | `recipe.view` [DEFAULT (Master)] | Owner, Manager | it is the recipe work list (RCP-1 5.6) for R-89 "listed for Owner / Manager" |
| Department-location report | `stock.view` [DEFAULT (Master)], rows limited by the existing kitchen scope (`allowedLocationIds`) | Owner, Manager | it shows stock quantities |
| Day report "department links and moves" | `pos.report.view` (existing day report) | Owner, Manager | part of the day-close report (rule 10) |
| Day-close count reminder | `pos.day.manage` (the closer) [DEFAULT (Master)] | Owner, Manager, Cashier | names and count state only, no figure |

A STATION never receives a stock figure: its routes are unchanged (`STATION_ALLOWED_ROUTES` untouched), the Ready / take-back / Use spare answers carry no stock field, `STOCK_POSITION` goes only to `stock.view` holders.

---

## 5. The write contract (Inventory)

### 5.1 Files and interface

`backend/src/inventory/application/stock-from-sales.ts` (types + factory, exported to POS) and `backend/src/inventory/persistence/pg-stock-from-sales.ts` (implementation). The rcp-1 9 interface is built **as written**, with two additions [technical, needed by rule 8 and 2.4]:

```ts
export type SaleCause = 'READY' | 'SPARE' | 'HANDOVER';    // + 'TAKE_BACK' for reversals (implicit)
export interface SaleConsumeInput { /* rcp-1 9 fields unchanged */ cause: SaleCause }   // NEW: which action (rule 8); SPARE iff fromSpare
export interface StockFromSales {
  consumeOnReady(tx: PoolClient, input: SaleConsumeInput): Promise<SaleConsumeResult>;
  reverseOnTakeBack(tx: PoolClient, input: SaleTakeBackInput): Promise<SaleTakeBackResult>;
  /** NEW: the same, for all Ready lines of one transaction; results in input order; one sorted set of locks (2.4). */
  consumeOnReadyBatch(tx: PoolClient, inputs: SaleConsumeInput[]): Promise<SaleConsumeResult[]>;
  reverseOnTakeBackBatch(tx: PoolClient, inputs: SaleTakeBackInput[]): Promise<SaleTakeBackResult[]>;
}
export function createStockFromSales(): StockFromSales;     // stateless; no pool (always the caller's tx)
```

Every input of one batch has the same `branchId` and `actor`; `consumeOnReady(x)` = `consumeOnReadyBatch([x])[0]`. Inputs are validated (UUIDs, `readySeq ≥ 1`, `quantity` 1…999, add-on quantity 1…99, ≤ 100 inputs) and an invalid input throws (programming error, 500).

### 5.2 consumeOnReady — per input

1. **Already there:** a consumption for (`orderLineId`, `readySeq`) exists → `ALREADY_DONE` (its id); nothing written.
2. **Kind** (first that applies) [DEFAULT (Master): the order]: `fromSpare` set → `FROM_SPARE` (resolve the source: the un-reversed consumption of `sourceOrderLineId`; none → `SPARE_SOURCE_NOT_FOUND`); `locationId` null → `NO_LOCATION`; the **size** has no ACTIVE version → `NO_RECIPE` (nothing is deducted for that line; `missing` lists the size and each add-on without a recipe); else `DEDUCTED` — the size and every add-on **with** an ACTIVE version are deducted, and an add-on without one is stored as a part with `recipe_version_id NULL` (deducts nothing, appears on the 7.1 list) [Master decision P6-13, replaces rcp-1 §9 rule 1's "or any add-on": add-on recipes are optional (RCP-1 5.6, R-87), so a missing add-on recipe must not stop the size's deduction]. The DEDUCTED result carries `missing` too (add-ons only, may be empty).
3. **DEDUCTED:** per stock item Σ as R2 (numeric, 6 decimals, never floating point: sum in SQL or with a decimal helper); a "uses no stock" version adds nothing; items with total 0 get no movement; `movement_count` = items with a movement (may be 0).
4. Write (2.4 step 7): consumption (`location_id` = `locationId` for every kind but NO_LOCATION; for FROM_SPARE the department's current link, may be null), parts (DEDUCTED / NO_RECIPE), movements `SALE` with `quantity_delta = −total`, links, audits.
5. Result per rcp-1 9: `DEDUCTED { consumptionId, recipeVersionIds (size first, then add-ons), movementCount }`, `FROM_SPARE { consumptionId, sourceConsumptionId }`, `NO_RECIPE { consumptionId, missing }`, `NO_LOCATION { consumptionId }`, `ALREADY_DONE { consumptionId }`. **POS never puts any of it in an HTTP answer or a live row** (C.0.4); POS may log the kind at debug level only.

### 5.3 reverseOnTakeBack — per input

Lock the consumption of (`orderLineId`, `readySeq`) `FOR UPDATE`: none → `NOTHING_TO_REVERSE` (`consumptionId: null`; e.g. a line made Ready before POS-6 was installed); already reversed → `ALREADY_REVERSED`; else stamp the take-back, and for a `DEDUCTED` consumption write one `SALE_REVERSAL` per stored `SALE` (same item, stored location, same base quantity, linked) → `REVERSED { movementCount }`; other kinds → `REVERSED { movementCount: 0 }`. Never refused for an inactive item or location, never for the balance (positive movement).

### 5.4 Errors of the contract (thrown; POS lets them roll the transaction back)

| Thrown (database message prefix or service check) | HTTP mapping (backend `errors.ts` / POS mapper) |
|---|---|
| `SALE_ACTOR_INVALID` (user switched off or permission removed after the route check) | `403 SALE_ACTOR_INVALID` "You may no longer do this; sign in again" |
| `SPARE_SOURCE_NOT_FOUND`, `SALE_LINE_INVALID`, `SALE_LINE_NOT_READY`, `SALE_LINE_NOT_TAKEN_BACK`, `SALE_SPARE_INVALID`, `SALE_LOCATION_INVALID`, `SALE_PART_INVALID`, `SALE_MOVEMENT_INVALID`, `SALE_CONSUMPTION_IMMUTABLE`, `SALE_CONSUMPTION_INCOMPLETE`, `sale_consumption_one_open` | programming errors → `500` (logged with the line id; no stock figure) |

---

## 6. The call sites in POS (every Ready and every take-back)

All in `backend/src/pos/`; each call is inside the existing `withRetriedTransaction`, after the POS line updates and before `publish()` / `publishSpares()`. POS reads, for the lines it changed: `menu_item_size_id`, the new `ready_seq`, `quantity − pos_line_cancelled_quantity(id)`, `line_kind` (`DEAL` lines are never passed: they have `status NULL` and are never updated to READY), the add-ons (`pos_order_line_addon`, quantity 1 each), and the **line's department's** `pos_department.stock_location_id` at that moment [DEFAULT (Master), rule 10: the department of the line's ticket — the one that marks it Ready; a line sent after an item moved department carries the new department, so "later Readies deduct at the new department's location"; a line already in a ticket when the item moved is deducted where it was made].

| # | Path (file → function) | Lines | Call | cause / actor |
|---|---|---|---|---|
| C1 | `POST /api/kds/tickets/:id/ready` (`pg-pos-order-repository.ts` → `markLines('READY')`, query `pos2-lines-ready`) — per line or whole ticket | the `changing` lines (add `RETURNING id, ready_seq` or re-read) | `consumeOnReadyBatch` | READY / the caller (STATION, Owner, Manager) |
| C2 | `POST /api/kds/tickets/:id/recall` (`markLines('RECALL')`, after the POS-5 `pos5-takeback-tied` guard) | the `changing` lines with their current `ready_seq` | `reverseOnTakeBackBatch` | TAKE_BACK / the caller |
| C3 | `POST /api/pos/orders/:id/done` with `confirm_not_ready` (`done()` → `markDoneInTransaction`, query `pos2-handover-lines`) — R-39 | the lines forced Ready | `consumeOnReadyBatch` | HANDOVER / the cashier |
| C4 | Rider hand-over (`rider-handover.ts` → `markDoneInTransaction` per order, `via: 'RIDER_HANDOVER'`) | all forced lines of all orders of the hand-over | **one** `consumeOnReadyBatch` after the loop | HANDOVER / the cashier |
| C5 | `POST /api/kds/spares/:id/use` (`spare-write.ts` → `useSpare`, after the `pos_spare_use` INSERT) | the one line | `consumeOnReady` with `fromSpare { spareId, sourceOrderLineId = pos_cancellation_line.line_id of the spare }` | SPARE / the caller |
| — | Cancellation (`cancel-write.ts`; `markDoneInTransaction(..., tickets: [], via: 'CANCEL')` forces no line) | none | **no call** (R-88 / PKQ-69) | — |
| — | Spare wasted (Manager or day close), refund, discount, payment | none | **no call** | — |

`markDoneInTransaction` gains a return value (the forced lines with what 6 needs) so C3 and C4 make the call; its signature change is internal to POS. A later Ready of an already-Done order is refused today (`ORDER_DONE`), so R-39's "a department's later Ready changes nothing" holds; were it reached, `ALREADY_DONE` answers. Lines made Ready **before** the POS-6 install have no consumption: their take-back answers `NOTHING_TO_REVERSE` [technical].

---

## 7. API

### 7.1 `GET /api/inventory/sales-without-recipe` — "Sold without recipe" (R-89)

Permission `recipe.view`. Query: `from`, `to` (ISO instants, `to − from` ≤ 31 days; default the last 7 days) [DEFAULT (Master)], `kind?` = `NO_RECIPE` | `NO_LOCATION`, `include_fixed?` = `false` (default hides targets that have a recipe in force now). Answer (no cursor: grouped, ≤ 800 targets):

```ts
interface SoldWithoutRecipeRow {
  kind: 'NO_RECIPE' | 'NO_LOCATION';
  target_kind: 'SIZE' | 'ADDON';              // NO_LOCATION rows are by size
  target_id: string; item_name: string; size_name: string; department_name: string | null;   // names from pos_menu_recipe_target (current)
  lines: number; quantity: number;            // Ready lines and units in the range (reversed consumptions excluded)
  first_at: string; last_at: string;
  has_recipe_now: boolean;                     // an ACTIVE version exists now
}
interface SoldWithoutRecipe { from: string; to: string; rows: SoldWithoutRecipeRow[]; total_lines: number }
```

`NO_RECIPE` rows come from `sale_consumption_part` with `recipe_version_id IS NULL` (so an add-on missing on a pizza line shows the add-on); `NO_LOCATION` rows from consumptions of that kind (department not linked). `FROM_SPARE` rows never appear (their source does). Sorted by `lines` desc, then name. Errors: `400 VALIDATION_ERROR`.

### 7.2 `GET /api/inventory/sales-usage` — department-location report (rule 10)

Permission `stock.view`; locations limited by `allowedLocationIds` (a Kitchen login with `stock.view` sees only his kitchen). Query: `from`, `to` (≤ 31 days), `location_id?`. Grouped by the **location stored on the consumption** (`sale_movement.location_id` for quantities, `sale_consumption.location_id` for counts), never by a current link or department:

```ts
interface SalesUsageLocation {
  location_id: string; location_name: string;
  counts: { deducted: number; from_spare: number; no_recipe: number; reversed: number };   // consumptions in range by kind; reversed counted separately
  items: { item_id: string; item_code: string; item_name: string; base_uom: string;
           sold: string; reversed: string; net: string }[];   // Σ SALE, Σ SALE_REVERSAL (base unit, 6 decimals as text)
}
interface SalesUsage { from: string; to: string; locations: SalesUsageLocation[] }
```

Errors: `400 VALIDATION_ERROR`, `404 LOCATION_NOT_FOUND` (other branch / outside scope).

### 7.3 `GET /api/pos/days/:id/department-counts` — the day-close reminder (R-108)

Permission `pos.day.manage`. POS reads its active departments with a link (`pos_department`), then calls Inventory's new read contract `inventory/application/department-count-read-contract.ts` → `readCountStateForLocations(db, branchId, locationIds, since)` (one query on `stock_count` + `stock_location`, newest count per location created at or after `since`, `CANCELLED` ignored). `since` = the day's `opened_at` [DEFAULT (Master): "counted today" = a count started during this business day].

```ts
interface DepartmentCountState {
  department_names: string[];                 // one location per department (RCP-1 6.2); array kept for safety
  location_id: string; location_name: string;
  count: { count_number: string; status: 'COUNTING' | 'SUBMITTED' | 'FINALISED' } | null;   // null = not counted today
}
interface DepartmentCounts { day_id: string; locations: DepartmentCountState[] }   // sorted by location name
```

Never a quantity; never blocks the close (`closeDay` unchanged). Errors: `404 POS_BUSINESS_DAY_NOT_FOUND`.

### 7.4 Day report (`GET /api/pos/reports/day`, POS-5 9) — new section `stock_links`

```ts
stock_links: {
  first_links: { department_id: string; department_name: string; location_id: string; location_name: string; at: string; by_name: string }[];
  link_changes: { department_id: string; department_name: string; from_location_name: string | null; to_location_name: string | null; at: string; by_name: string }[];
  item_moves: { menu_item_id: string; item_name: string; from_department_name: string; to_department_name: string; at: string; by_name: string }[];
}
```

From `menu_audit` in [`opened_at`, `as_at`]: entity DEPARTMENT where `stock_location_id` changed (before null → `first_links`; else `link_changes`), entity ITEM where `department_id` changed. Location names through the existing `readLocationForDepartmentLink` contract or a new `readLocationNames(db, ids)` in `location-read-contract.ts`. CSV: one block "Department links and moves" (POS-5 6.11 CSV rules). Shown on the day report page and the 80 mm summary prints nothing new [DEFAULT (Master)].

### 7.5 Existing APIs

`STOCK_MOVEMENT_TYPES` (`inventory/domain/stock.ts`) += `SALE`, `SALE_REVERSAL` (movement list filter, ledger, count "movements since count"). Ready (`/api/kds/tickets/:id/ready`), recall, Use spare, Done and rider hand-over answers are **unchanged** (no stock field).

### 7.6 Errors (new codes; `docs/reference/ERROR-CODES.md` regenerated)

`403 SALE_ACTOR_INVALID` only (5.4). The 500-class contract errors are not API codes.

---

## 8. Department locations

### 8.1 Minus list (verified)

`listNegativeBalances` takes every location of the branch (`stock_location WHERE branch_id`) and the kitchen scope; department locations are `KITCHEN` locations (RCP-1 6.1), so they appear with no change; a `SALE` shows as the last movement. Frontend: the movement-type tag "Sale" / "Sale taken back" (11).

### 8.2 Daily blind count at day close (R-108) — existing count flow

Who: the Store Keeper (`count.enter`, blind) or the department's Kitchen login if given `count.enter`; Owner / Manager finalise (ADR-0019 D-04; RCP-1 6.4). POS-6 adds only the reminder (7.3, 11). Count after the last Ready of the day: a count's adjustment cannot take a balance below zero (stock-count-contract `COUNT_ADJUSTMENT_NEGATIVE`), and `balance_after = counted − sales since the count`, so a count taken while sales continue may need a recount; the reminder text says "count after the kitchen closes" [technical note].

### 8.3 First day (R-109)

Existing screens, in RCP-1 6.5's order. **Linking a department is the switch-on:** sales of a department deduct from the moment its link exists (before that `NO_LOCATION`, listed in 7.1) [DEFAULT (Master)]. Nothing retroactive. Opening stock at a department location must be entered (or the first transfer received) **before** its first sale of that item (ADR-0025 D-01); the recommended path is the R-109 transfer from the Lower Kitchen.

---

## 9. Live data and speed

- `STOCK_POSITION` per moved pair, through the existing end-of-transaction flush, only to `stock.view` holders (and the kitchen-scope locations), unchanged writer. No new live type; `KDS_TICKET` / `POS_ORDER` / `KDS_SPARE` rows unchanged.
- The Ready answer and the station's stream carry no stock figure (test 12.2 B-10).
- No `stock.went_negative` event from a SALE (ADR-0025 D-02).
- Speed targets (ADR-0021): Ready of a 10-line ticket with deduction **p95 < 200 ms** over HTTP; the two new reports and the reminder p95 < 200 ms at the volume of 12.4.

---

## 10. Audit

- `sale_consumption` is the record of each sale's stock effect: who (actor, stamped role, session), cause, location, recipe versions (parts), and the take-back (who, role, session, when). Insert-only apart from the one stamped take-back; no delete.
- Every `SALE` / `SALE_REVERSAL` movement has its `stock_movement_audit` row (`CREATE`, `after_data` = the movement) with actor and role stamped from the consumption (a STATION is recorded as `STATION`).
- POS audits unchanged: `kds_ticket_audit` READY / RECALL / HANDOVER_READY / SPARE_USED, order DONE.

---

## 11. Frontend

| Area | Files | What |
|---|---|---|
| Stock types | `features/stock/types.ts`, `api.ts`, `components/Tags.tsx` | movement types `SALE` "Sale", `SALE_REVERSAL` "Sale taken back" (ledger, minus list, count movements) |
| Sold without recipe | `features/recipes/SoldWithoutRecipe.tsx` (new), `RecipesListPage.tsx`, `api.ts`, `types.ts`, `messages.ts` | third tab "Sold without recipe" on `/stock/recipes` (`?tab=sold`), range picker (Today / 7 days / custom ≤ 31 days), kind filter, "show fixed"; a row opens the recipe editor of the target (`recipe.manage`) or shows read-only; header badge with `total_lines` when > 0 |
| Sales usage | `features/stock/sales-usage/SalesUsagePage.tsx` (new), `features/stock/api.ts`, `types.ts`, `app/routes.ts`, `App.tsx`, `app/shell/nav-items.ts`, `app/shell/breadcrumbs.ts` | `/stock/sales-usage`, nav "Sales usage" under Stock (`stock.view`); range default "Today" (00:00 Asia/Karachi → now); location filter; per location the counts and an item table (sold, taken back, net, base unit) |
| Day close | `features/pos/order/DayDialogs.tsx`, `features/pos/api.ts`, `types.ts` | on open, `GET /api/pos/days/:id/department-counts` beside `listDays`; a calm info block "Not counted today: Pizza, Juice — count after the kitchen closes" with each location's state; never disables Close; a failed read shows nothing |
| Day report | `features/pos/reports/DayReportPage.tsx`, `features/pos/types.ts` | section "Department links and moves" (7.4) when any list is non-empty |
| Kitchen screen | none | no stock anywhere (unchanged) |

Urdu texts: none new on the station; English labels as the rest of the present look (PKQ-57).

---

## 12. Acceptance tests

### 12.1 Database (`tests/integration/pos6-db-postgres.test.ts`, as the runtime role)

D-1 Up / Down / Up identical schema; Down refused with a consumption; values narrowed are only POS-6's. D-2 grants: naming `actor_role`, `reversed_role`, `created_at` refused (permission denied). D-3 every trigger refusal of 2.2 (one case each, plus the allowed twin). D-4 `pos5-migration-postgres.test.ts`: "newest migration" becomes "POS-5's values survive POS-6 Up / Down" (adapt the assertion only). D-5 `db-reference-postgres.test.ts` passes after `npm run db:reference`.

### 12.2 Backend (vitest, real PostgreSQL via `TEST_DATABASE_URL`, per-run schema; `tests/integration/pos6-postgres.test.ts`)

Fixture: rcp1-fixtures + Pizza department linked to the Pizza location; "Pizza Large" recipe 1 dough ball (WIP) + 0.15 kg cheese; add-on "Extra cheese" 0.05 kg cheese; a deal with a Pizza part; a juice department not linked; a size without recipe.

| # | Plan acceptance | Test |
|---|---|---|
| B-1 | 1 | STATION Ready of a quantity-2 Large line → Pizza location −2 dough balls, −0.3 kg cheese; one consumption DEDUCTED with the version id |
| B-2 | 2 | retried Ready (same request twice, and two concurrent Readies) → one consumption; take-back → SALE_REVERSAL equal and linked; Ready again → new consumption (`ready_seq` 2) |
| B-3 | 2 | Done with `confirm_not_ready` (R-39) → the NEW lines deducted once, actor the cashier, cause HANDOVER; rider hand-over of 2 orders → one call, both deducted; a later department Ready → `ORDER_DONE`, nothing more |
| B-4 | 3 | cancellation after Ready (spare) → no reversal; Use spare → FROM_SPARE linked to the source, no movement; take-back of either → `409 READY_TAKEBACK_SPARE_EXISTS` (POS-5), stock unchanged; cancel before Ready → no consumption |
| B-5 | 4 | a deal → only the part's size recipe deducted; no consumption for the DEAL line |
| B-6 | 5 | no stock at the location → Ready `200`, balance below zero, on `GET /api/stock/negative-balances` (Owner) with last movement SALE; no `stock.went_negative` outbox row |
| B-7 | 6 | size without recipe → Ready `200`, NO_RECIPE, nothing deducted, listed in 7.1; an add-on without recipe on a size with recipe → DEDUCTED for the size (dough ball + cheese), the add-on deducts nothing and is listed (P6-13); juice (no link) → NO_LOCATION, listed |
| B-8 | 7 | after sales: a transfer Store → Pizza is a move (TRANSFER_OUT/IN); a finalised count at Pizza writes only counted − book |
| B-9 | 8 | recipe "1 dough ball" → the dough ball deducted at Pizza, not maida or oil |
| B-10 | C.0.4 | the Ready / recall / Use spare answers and the STATION's live stream contain no stock field or figure; STOCK_POSITION reaches a `stock.view` user only |
| B-11 | rule 8 | STATION with `kds.ticket.ready` DENY after login → `403` at the route; a user switched off between route check and write → `403 SALE_ACTOR_INVALID`, nothing written; audit role `STATION` stamped |
| B-12 | rule 6, 10 | item moved to another department and a link changed between two days → each consumption keeps its stored location; take-back after the location was switched off (department off first) reverses at the stored location; report 7.2 groups by stored location |
| B-13 | 7.1 – 7.4 | the two reports, the reminder (not counted / COUNTING / FINALISED / CANCELLED ignored; never blocks close), the day report `stock_links` (first link, change, item move); permissions 403 for a Cashier on 7.1 / 7.2, Kitchen scope on 7.2 |
| B-14 | rule 1 | a recipe changed after Ready → the stored consumption keeps the old version; take-back reverses the old quantities |
| B-15 | 2.4 | two STATIONs Ready on tickets sharing items concurrently (20 pairs, opposite line orders) → no deadlock error surfaces, both deducted |

### 12.3 Frontend (vitest + Testing Library, `fetch` stubbed)

F-1 Recipes "Sold without recipe" tab: rows, filters, empty state, hidden without `recipe.view`. F-2 Sales usage page: groups, range, location filter, nav hidden without `stock.view`. F-3 Day close dialog shows the reminder and Close stays enabled; read failure shows nothing. F-4 Day report section rendered only when non-empty. F-5 movement tags "Sale" / "Sale taken back". F-6 kitchen screen snapshot unchanged (no stock text).

### 12.4 Speed (`tests/integration/pos6-speed-postgres.test.ts`; ADR-0021 D-03; QA states the volume)

Volume: POS-1 menu (400 items), 10 Pizza sizes with 3-item recipes + an add-on recipe; ledger pre-filled with **200 000** movements (180 000 SALE at 8 department locations over 60 days, rest transfers and counts) and 20 000 consumptions. Shape: listening server, `fetch`, a STATION; 10-line ticket (10 sizes, quantity 2, one add-on each) → `POST /api/kds/tickets/:id/ready`, n ≥ 60, each call ≥ 1.1 s apart (`KDS_RATE_LIMITED` is 1 / s); report p50 / p95 and assert **p95 < 200 ms**; same for recall of 10 lines and Done-with-hand-over of 10 lines. Also p95 of 7.1, 7.2 (one day, all locations), 7.3 and the minus list (report the figure; < 200 ms target for the new endpoints; the minus list figure goes to the Master, 2.5 risk).

---

## 13. Parallel build split

All agents build from this file; a shape change needs the Master. No file is owned by both.

**Backend (`feat/pos-6-be`)**
1. Migration and grants: already committed (2.2, 2.3) — do not edit.
2. Inventory: `application/stock-from-sales.ts`, `persistence/pg-stock-from-sales.ts`, `domain/stock.ts` (types 7.5), `application/department-count-read-contract.ts`, `application/location-read-contract.ts` (`readLocationNames` if used), `api/sale-report-routes.ts` + `application/sale-report-service.ts` (7.1, 7.2; registered in `app.ts`), `errors.ts` mapping (5.4).
3. POS: `persistence/pg-pos-order-repository.ts` (C1, C2, C3; route 7.3 data), `persistence/order-write.ts` (`markDoneInTransaction` returns forced lines), `persistence/rider-handover.ts` (C4), `persistence/spare-write.ts` (C5), `persistence/report-sql.ts` + `domain/report-types.ts` + `domain/report-csv.ts` (7.4), `api/register-pos-orders.ts` + `application/order-service.ts` (7.3).
4. Tests 12.1, 12.2, 12.4; adapt `pos5-migration-postgres.test.ts` (D-4); `npm run db:reference` (DATABASE.md, ERROR-CODES.md); `typecheck`, `lint`, `test`.

**Frontend (`feat/pos-6-fe`)** — the files of 11 and their tests (12.3), `src/test/permissions.ts` if a fixture needs it; `typecheck`, `lint`, `test`, `build`. Stubs until the backend merges: typed fixtures for 7.1 – 7.4.

**Merge order:** backend → frontend. Reviews per AGENTS.md: POS-6 touches **day close** (reminder, report) → treat as money-related: separate QA and Security / Review. A Security / Review design check of this contract before build is recommended (rule 8 check, the stamp triggers, ADR-0025). Running the migration on `erp_local` or the restaurant server needs the owner's approval.

---

## 14. DEFAULTs introduced by this contract (each to be confirmed by the Master)

| # | DEFAULT (Master) | Where |
|---|---|---|
| P6-1 | In POS's transaction, not the outbox (measured: +≈ 21 ms p95 for a 10-line ticket) | 2.6 |
| P6-2 | Interface additions `cause` and batch forms [technical] | 5.1 |
| P6-3 | Location = the link of the **line's** department at Ready time (in-flight lines deduct where they were made) | 6 |
| P6-4 | A SALE needs no earlier entry at the pair; an opening is then refused there | ADR-0025 D-01, 8.3 |
| P6-5 | No `stock.went_negative` from a SALE | ADR-0025 D-02 |
| P6-6 | Kind order FROM_SPARE > NO_LOCATION > NO_RECIPE > DEDUCTED; FROM_SPARE stores the current link | 5.2 |
| P6-7 | Sold-without-recipe list under `recipe.view`, a tab of Recipes, range ≤ 31 days, default 7 days | 7.1 |
| P6-8 | Department-location report under `stock.view` with kitchen scope; "Sales usage" page | 7.2 |
| P6-9 | Day-close reminder for `pos.day.manage`, names and state only; "today" = since the day's `opened_at`; never blocks | 7.3 |
| P6-10 | Day report `stock_links` on screen and CSV, not on the 80 mm print | 7.4 |
| P6-11 | Linking a department switches its deduction on; nothing retroactive; no first-day wizard | 8.3 |
| P6-12 | A take-back of a Ready made before POS-6 answers NOTHING_TO_REVERSE | 5.3 |
| P6-13 | A missing add-on recipe does not stop the size's deduction; the add-on is listed (narrows rcp-1 §9 rule 1) | 5.2 |

**Master decision P6-13 (2026-12-15):** a size with a recipe is deducted even when an add-on on the line has no recipe; the add-on is listed (5.2 step 2). Rule 1 of rcp-1 §9 is narrowed accordingly.

## 15. Owner questions

None. Every open point has a DEFAULT above that follows a CONFIRMED rule or is technical. (Next free number stays PKQ-86.)

## 16. Documents the Master updates on merge

- **ADR-0025**: status Proposed → Accepted (Master) with the merge commit; ADR-0018 gets a "see ADR-0025" line under "Not in this ADR".
- **Plan** `pos-kds-purchaser-plan.md`: POS-6 section "built" with a link here; R-88 / R-89 point to ADR-0025; B.8 design point closed (in-transaction; one Kitchen login per location unchanged); Part D row 6a.
- **MODULE-BOUNDARIES.md**: Inventory — `StockFromSales` built (in POS's transaction), `sale_consumption*`, `sale_movement`, the department-count read contract offered to POS; POS — calls only `StockFromSales` and the two read contracts; still never reads a balance.
- **ADR-0023** note: a STATION's Ready and take-back write stock movements stamped `STATION`; it still sees no stock.
- **live-data-events-contract.md**: STOCK_POSITION also from Ready / take-back.
- **stock-count-contract.md**: movement types SALE / SALE_REVERSAL in "movements since count".
- **ERP-ROADMAP.md / CURRENT-HANDOFF.md**: POS-6 merged (handoff on main only).
- **docs/reference/**: regenerated by the backend.

## 17. Design review of 60f545b (combined QA + Security, PASS WITH NOTES) — how each finding is applied (Master, 2026-12-15)

These override the sections above where they differ. The Backend agent applies the migration changes in the build.

1. **MAJOR-1 batch cap.** The 100-input cap in 5.1 is raised to **2 000** (above POS's real maximum: 200 lines per request, more added later, rider hand-over of up to 10 orders). Multi-row INSERTs are chunked (≤ 500 rows per statement) inside one sorted lock set. Test B-16: a Ready of a ticket with > 100 lines deducts every line.
2. **MAJOR-2 spares from before POS-6.** Up **refuses** (clear `RAISE EXCEPTION`) while any `pos_business_day` is OPEN or any `pos_spare` is OPEN. This matches the existing upgrade rule "close the business day first" (`pre-update-check.sql`; day close wastes open spares), so no spare can name a Ready made before POS-6. `SPARE_SOURCE_NOT_FOUND` stays a programming error. Test D-x: Up refused with an open day; `pre-update-check.sql` text mentions POS-6.
3. **MINOR-3 recipe lock.** At 2.4 step 4 POS-6 takes `pg_advisory_xact_lock_shared(hashtextextended('menu_recipe:'||id, 0))` for each recipe in id order (same key as `pg-recipe-repository.ts`), before reading versions.
4. **MINOR-4 database backstop.** The consumption insert trigger also checks: (a) `location_id` = the line's ticket department's `stock_location_id` now, and NO_LOCATION ⇔ that link is null (FROM_SPARE: stored as the current link, may be null); (b) `quantity` = line quantity − `pos_line_cancelled_quantity(line)`; (c) at COMMIT, the parts of a DEDUCTED / NO_RECIPE consumption include every `pos_order_line_addon` of the line (quantity matching); (d) `pos_order_line.ready_by = actor_id`; (e) a STATION actor's `pos_department_id` = the line's department. One D-3 case each.
5. **MINOR-5 Down.** Down checks the current `stock_movement_check` text equals POS-6's before rewriting it (same expected-text check as Up); otherwise raises.
6. **MINOR-6 boundaries.** Section 16 adds: MODULE-BOUNDARIES.md records "accepted reads of POS data by Inventory (database backstop only): `pos_order_line`, `pos_order_line_addon`, `pos_spare`, `pos_spare_use`, `pos_cancellation_line`, `pos_department`, `menu_item_size`" (PUR-2 precedent).
7. **MINOR-7 → Master decision P6-3.** Consumptions follow the department of the line's **ticket** (where it is made), fixed at send; a line sent after an item moved department carries the new one. This narrows rcp-1 §9 rule 10's "the item's department at Ready time" for lines already in a ticket (food is made where its ticket went). Recorded as a Master decision.
8. **MINOR-8 tests.** B-15 asserts `pg_stat_database.deadlocks` does not rise (and counts retries); 12.4 minus-list volume is **600 000** movements (≈ 10 000 a day × 60 days); B-2's repeated request waits > 1.1 s (`KDS_RATE_LIMITED`).
9. **NIT-9.** The session checks also require the session not revoked / not expired (same test as the route's session check).
10. **NIT-10.** The deferred `stock_movement_sale_linked` check also requires the movement's audit row.
11. **NIT-11.** `include_fixed=false` default is DEFAULT (Master), part of P6-7.

## 18. Where the build differs (Backend, 2026-12-15; for the Master to accept)

1. **SECURITY DEFINER.** `inventory_check_sale_movement_linked` (17.10 audit-row check) runs as the schema owner (fixed `search_path`, no PUBLIC execute): the runtime role cannot read `stock_movement_audit` (precedent 202612090050).
2. **Day report 7.4.** The runtime role cannot read `menu_audit`, so the migration adds `pos_day_stock_links(day_id, branch_id)` (SECURITY DEFINER, read-only, EXECUTE for the runtime role in `runtime-grants.sql`); POS's report reads it through `report-store.ts`. The three lists go into the CSV **actions** section (codes `DEPARTMENT_FIRST_LINK`, `DEPARTMENT_LINK_CHANGE`, `ITEM_DEPARTMENT_MOVE`), not a new section, so the POS-5 section list and columns stay unchanged.
3. **Files outside 13's list:** `pos/application/order-repository.ts` (the 7.3 method on the interface), `pos/persistence/report-store.ts` (7.4). The sale reports keep their SQL in `inventory/application/sale-report-service.ts` and use the notifications pool in `app.ts` (no server / harness change).
4. **7.1:** `include_fixed=false` hides only NO_RECIPE rows whose target now has a recipe (a NO_LOCATION row has no "fix" by recipe). **7.2:** quantities are those of consumptions created in the range (not movement time), so a take-back shows under the day of its sale; default range the last 24 hours.
5. **Rate limit:** the KDS limit is 10 writes / s per session (`KDS_WRITES_PER_SECOND`), not 1 / s; the tests still space calls > 1.1 s as 12.4 / 17.8 ask.
6. **B-16** is run as a Done of 150 lines (3 orders × 50): a ticket cannot exceed the 50-line cart limit.
7. **17.4 (e)** (other department's screen) is refused first by POS-2's trigger "A department screen marks Ready only in its own department"; the Inventory check stays as a backstop (the DB test accepts either message).
8. **B-12:** the location of an inactive department cannot be switched off through the API while it holds stock (`LOCATION_HAS_STOCK`); the test switches it off as the schema owner to prove take-back at the stored location.
9. **Result shape:** a DEDUCTED result also lists `missing` add-ons (add-ons without a recipe on a deducted line), so the caller never has to read parts.
10. **12.4 volume** is bulk-loaded as the schema owner with triggers off (history only; order-line ids synthetic; SALE rows beyond the consumptions' links are filler). Measured: Ready 10 lines p95 111 ms, recall 96 ms, Done 104 ms; 7.1 ≤ 13 ms, 7.2 ≤ 30 ms, 7.3 3 ms; **minus list p95 2 733 ms at 600 000 movements** (2.5 risk: above the 200 ms list target; a balance snapshot is a separate perf slice).

## 19. Build review of 007fd6b — QA PASS WITH NOTES, Security PASS WITH NOTES (two separate reviewers) — how each note is applied (Master, 2026-12-15)

- QA MINOR (add-on deduction untested): test B-1b added (Large ×3 + Extra cheese → cheese −0.6 kg, dough −3, versions size + add-on).
- Security MINOR-1: `readLocationNames` takes `branchId` and filters by it.
- Accepted as notes (no change): NULL `session_id` skips the liveness check (real sessions always carry one); take-back guard relies on POS-2's recall trigger for the STATION department; `pos_day_stock_links` STABLE vs `clock_timestamp()` (harmless).
- Minus list p95 ~2.3–2.7 s at 600 000 movements (pre-existing aggregate, grows ~10× faster with sales): follow-up speed slice (balance snapshot) to be scheduled before about a month of live use. Section 18 differences accepted by the Master.
