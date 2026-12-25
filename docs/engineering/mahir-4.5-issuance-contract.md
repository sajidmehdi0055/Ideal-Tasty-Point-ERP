# Mahir slice 4.5 — Issuance: contract

Requirements: [4.5-issuance.md](../requirements/mahir-parity/4.5-issuance.md) (owner OK 2026-12-23; PKQ-120, PKQ-180, PKQ-181; day = calendar day Asia/Karachi, PKQ-164). Design: `docs/design/mahir-4.5/` (Main, Pending, Dept, Station, Setup). Migration `202612310430_inventory_station_stock_categories` (4.4 Part C owns 0420; merge Part C first, or renumber, so the order stays ascending). "DEFAULT" = Architect's safe choice; the owner may change it.

## 1. Scope
Built: three Stock Transfers views (per transfer, per item, per department pair) with CSV; "Abhi bhejna hai" (pending demand lines); "Department ka stock"; read-only "Mera stock" tab on the station screen; the station-categories setup on POS setup → department. Not touched: transfer and demand statuses and writes (PKQ-180: no new step, no new status), send / receive / cancel / negative-stock rules, stock_movement, costing, permissions (no new code, no role change), live-data types, 4.6 adjustments, 4.7 counts. The only write is the setup table.

## 2. One source of truth: ledger movement type → column
`department-stock` and `station-stock` use **one** SQL builder (new `inventory/persistence/department-stock-sql.ts`) over `stock_movement` of one location; quantities in the item's base unit; signed sums of `quantity_delta`. Period = [date_from 00:00, date_to + 1 00:00) Asia/Karachi on `created_at`.

| Column (screen) | Field | Movement types (Σ quantity_delta, sign) |
|---|---|---|
| Shuru mein | `opening` | every movement before the period + `OPENING` inside it |
| Mila | `received` | `TRANSFER_IN` + `RECEIPT` + `PRODUCTION_OUTPUT` + `PRODUCTION_REVERSAL` (DEFAULT: made here counts as received) |
| Bika (recipe se) | `sold` | −(`SALE` + `SALE_REVERSAL`) |
| Production mein | `production_used` | −(`PRODUCTION_INPUT` + `PRODUCTION_INPUT_REVERSAL`) |
| Wastage | `wastage` | −`WASTAGE` |
| Aage bheja | `sent_on` | −(`TRANSFER_OUT` + `TRANSFER_EXCESS_OUT` + `TRANSFER_RETURN` + `PURCHASE_RETURN`) |
| Durusti (new column, DEFAULT) | `adjusted` | `ADJUSTMENT` (signed) |
| Ab bacha | `closing` | every movement before the period end = opening + received − sold − production_used − wastage − sent_on + adjusted |

Every type in `stock_movement_movement_type_check` is in exactly one column; a DB test reads the live CHECK and fails on an unmapped type. When date_to = today, `closing` = `GET /api/inventory/stock/balances` quantity for that item and location. Rows: items with any non-zero figure (DEFAULT), sorted by item name.

## 3. Data (Architect, done)
`station_stock_category_version` (id, branch_id, pos_department_id → pos_department(id, branch_id), version_no = previous + 1 under a per-department lock, category_count 0…200, created_by, created_role + created_at stamped, session_id) and `station_stock_category_line` (version_id, branch_id, item_category_id → item_category(id, branch_id)). View `station_stock_category_current` = newest version per department; no row or category_count 0 = none set = all items of the location. Insert-only: versions are the audit trail (who, role, login, when, full set); UPDATE / DELETE / TRUNCATE refused; lines only in the version's own transaction; line count checked at COMMIT. Guard codes: `STATION_CATEGORIES_CHANGED`, `STATION_CATEGORY_VERSION_CLOSED`, `STATION_CATEGORY_COUNT_MISMATCH`, `ACTOR_INVALID`. Grants: SELECT on the three; column INSERT only. Down refuses once a version exists.

## 4. API (all GET read-only except 4.5 PUT; errors as today: 401, 403 FORBIDDEN, 404 outside branch or Kitchen scope, 400 validation)
Dates `YYYY-MM-DD`; `date_from` ≤ `date_to` ≤ today, range ≤ 366 days, else 400 `DATE_RANGE_INVALID`; default both = today for 4.1b/4.1c/4.3. CSV: `export.csv` beside each list, `platform/text/csv.ts` (`csvFile`, cap `CSV_EXPORT_MAX_ROWS`, 400 `ISSUANCE_EXPORT_TOO_LARGE` above (as `SUPPLIER_EXPORT_TOO_LARGE`)), same filters and permission, no Rs column unless the screen shows Rs.

**4.1 Transfers** — `transfer.view`; Kitchen scope as today (`allowedLocationIds`: a transfer is visible when from or to is in the set).
- a. `GET /api/inventory/transfers` (existing) gains filters `from_location_id`, `to_location_id`, `date_from`, `date_to` (on `created_at`) and row fields `created_by_name`, `status_reason`, `settled_at` (newest settlement time; null while SENT). `X-Transfer-Summary` gains `received_today` (RECEIVED transfers whose settlement is today, Karachi). Screen words: SENT = "Raste mein", RECEIVED = "Mil gaya", CANCELLED = "Radd".
- b. `GET /api/inventory/transfers/by-item` (same filters + `search` on item code / name): rows `item_id, item_code, item_name, base_uom, from_location_id, from_location_name, to_location_id, to_location_name, sent_quantity` (lines of non-CANCELLED transfers), `received_quantity` (Σ RECEIVE `received_quantity`), `in_transit_quantity` (lines of SENT transfers), `cancelled_quantity`. Sorted item name, from, to.
- c. `GET /api/inventory/transfers/by-pair`: rows `from_location_id/name, to_location_id/name, transfer_count` (non-CANCELLED), `in_transit_count, received_count, cancelled_count, in_transit_line_count`. Sorted from, to.
- CSV: `GET /api/inventory/transfers/export.csv?view=transfer|item|pair&…`.

**4.2 Pending ("Abhi bhejna hai")** — `GET /api/inventory/requisitions/pending-lines?kitchen_location_id=&source_location_id=` (+ `/export.csv`); `requisition.view`; Kitchen scope as the demand list. Rows = `stock_requisition_line_progress` with `can_send_quantity > 0` of demands OPEN / PARTLY_SENT (no second formula): `requisition_id, requisition_number, requisition_created_at, kitchen_location_id/name, line_id, line_no, item_id, item_code, item_name, base_uom, requested_quantity, allowed_quantity` ("Maanga"), `sent_quantity, closed_quantity, pending_quantity` (= can_send_quantity), `source_on_hand` (Σ ledger at `source_location_id`; **null unless the caller has `stock.view`** and gave a source, as SendFromDemandDialog does today). Oldest demand first, then line_no. "Bhejein" (only with `requisition.fulfil`) opens the existing SendFromDemandDialog; nothing new is written. Source picker DEFAULT: the first active STORE location by name.

**4.3 Department ka stock** — `GET /api/inventory/reports/department-stock?location_id=&date_from=&date_to=` (+ `/export.csv`); `stock.view` (Kitchen scope applies to custom roles based on KITCHEN). Any location of the branch; picker = locations, labelled with the linked department's name when there is one. Answer `{ location_id, location_name, department_name|null, date_from, date_to, rows: [{ item_id, item_code, item_name, base_uom, category_name, opening, received, sold, production_used, wastage, sent_on, adjusted, closing }] }`. Only with `item.cost.view` (PKQ-181): each row adds `unit_cost` (current average, `readItemUnitCosts`, DEFAULT) and `closing_value` = closing × unit_cost, and the answer adds `closing_value_total`; without it these keys are absent (not null).

**4.4 Mera stock** — `GET /api/inventory/station-stock`, added to `STATION_ALLOWED_ROUTES`. Caller must be role STATION with `posDepartmentId` and `kds.ticket.view` (the station's existing sign-in and code); any other role 403 `STATION_ONLY` (DEFAULT). Location = that department's `stock_location_id` (branch-checked); no query parameter can name another department or location. Answer `{ department_name, location_name|null, day, categories_set, rows: [{ item_id, item_name, item_name_ur, base_uom, category_name, received_today, used_today, now }] }` from 2 with date_from = date_to = today: `received_today` = received, `used_today` = sold + production_used + wastage, `now` = closing. Categories set → only items of those categories (items without a category hidden, DEFAULT). No location linked → `location_name: null, rows: []`. Never a price, cost, value, id of a location or another department (a test checks the key allowlist). Loaded when the tab opens and by "Taza karein"; no live events; Orders stays the first tab.

**4.5 Setup** — `pos.setup` (Owner, Manager by default). `GET /api/inventory/station-stock-categories/:department_id` → `{ department_id, version_no` (0 = never set)`, category_ids, categories: [{ id, name, active }]` (active categories of the branch + inactive selected ones)`, changed_by_name, changed_at }`. `PUT` same path, body `{ version_no, category_ids }` (0…200 unique ids; version_no = the one shown) → writes version_no + 1 with its lines in one transaction, answers as GET. Same set as now → nothing written, 200. Errors 404 `POS_DEPARTMENT_NOT_FOUND`, 400 `ITEM_CATEGORY_NOT_FOUND` (unknown / other branch), 409 `STATION_CATEGORIES_CHANGED`.

## 5. Permissions (existing codes only; defaults as in role_permission today)
| Screen | Code | Owner | Manager | Store Keeper | Kitchen | Station |
|---|---|---|---|---|---|---|
| Transfer views + CSV | transfer.view | yes | yes | yes | own kitchen set | no |
| Pending lines | requisition.view; store qty stock.view; Bhejein requisition.fulfil | yes | yes | yes, no store qty | own kitchen, no Bhejein | no |
| Department ka stock | stock.view; Rs item.cost.view | yes + Rs | yes + Rs | no | no | no |
| Station categories setup | pos.setup | yes | yes | no | no | no |
| Mera stock | role STATION + kds.ticket.view | no | no | no | no | own department |
Custom roles (7.1) follow the codes they hold.

## 6. Acceptance
1. Each column of 2 equals its movement types on seeded data of every type; `closing` (date_to today) = stock balances for the location; the unmapped-type test passes. 2. Pending = progress-view `can_send_quantity`; WAITING / REJECTED / closed / cancelled-demand lines absent; a cancelled transfer brings its quantity back. 3. by-item / by-pair totals match the per-transfer list for the same filters. 4. No Rs keys without `item.cost.view`; no `source_on_hand` without `stock.view`. 5. Station: only its location; categories filter; none set = all; another branch / department never reachable; non-STATION 403; answer key allowlist; refused routes still refused. 6. Setup: versions grow by one; stale 409; other-branch category 400; non-pos.setup 403; history immutable (DB probes as the runtime role). 7. Branch isolation on every endpoint; Karachi day edges (23:59 / 00:00). 8. Screens match the design except the DEFAULT "Durusti" column and no "Kam" badge (OPEN-1).

## 7. Old tests that legitimately change
Exact-object checks of `X-Transfer-Summary` and of the transfer list row (new keys `received_today`; `created_by_name`, `status_reason`, `settled_at`); `station-guard.test.ts` allowed list gains `GET /api/inventory/station-stock`; `docs/reference/DATABASE.md` (regenerated here) and `ERROR-CODES.md` (backend regenerates). `pos6-no-stock.test.tsx` must still pass unchanged (the Orders tab asks for no stock).

## 8. File ownership
Architect (done): the migration, runtime-grants 4.5 block, `docs/reference/DATABASE.md`, this contract. Backend: `backend/src/inventory/**` (transfer domain / service / repository / routes, requisition pending-lines, `department-stock-sql.ts`, department-stock and station-stock services, station-category repository / routes), the one line in `identity/api/station-guard.ts`, route wiring, `ERROR-CODES.md`, backend tests. Frontend: `frontend/src/features/stock/transfers/**`, a new `features/stock/pending/`, a new `features/stock/department-stock/`, `features/kitchen-screen/**` (tab), the POS setup department page (categories section), nav and routes. No one edits the migration after the backend starts except through the Architect.

## 9. OPEN (safe default in force)
OPEN-1 "Kam" on the station: no per-department level exists (alert_qty is for the store) → no badge. OPEN-2 Production made at a department counted as "Mila"; adjustments shown as "Durusti". OPEN-3 "Aaj istemal" excludes stock sent onward. OPEN-4 Rs at current average cost, also for a past period.

## 10. Build and review record

On main 0b8d85c8, then 086fb071 (8.1) merged in (7f19474e): contract and migration bc0ebf08, backend 17d3e410 + d2303a15 (sender name through a column grant), frontend 0b875304. One combined QA + Security reviewer (read-only except the station categories setup): FAIL on 7f19474e (B-1: four old migration lists without 0430; minor screen points), fixed in 4d1d1d03 and 8457ae52; re-check PASS WITH NOTES on 8457ae52. Full suites on 8457ae52: backend typecheck, lint, build, 197 files / 2952 tests; frontend typecheck, lint, build, 186 files / 2222 tests. Accepted notes: the runtime role reads stock_transfer_id, action, actor_id of stock_transfer_audit (no before/after data); the amber / red transfer status colours also show on demand detail and the transfer dialog; "Mil gaya" shows the time only (the list has no receiver name); no "Kam" badge on the station (no per-department level). Merge order: after 4.4 Part C (0420); then the four migration lists also need 0420 and the full suites run again.
