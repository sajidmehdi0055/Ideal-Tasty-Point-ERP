# Mahir parity slice 1.4 — Waiter and covers; table optional on Dine-in

Status: **Design (Architect), for the owner's look before code** (parity rule: "a design the owner sees before code"). Built to the recommended answer of **PKQ-105** (asked now); section 11 says what changes with each other answer.
Authority: owner decision 2026-12-17 (Mahir A-to-Z parity, ERP-ROADMAP section 4a, Phase 1 slice 1.4 "Waiter and covers"); **PKQ-46** CONFIRMED ("Table + waiter chunna" — "Dono optional"); R-135 DEFAULT (Master: a dine-in order without a table gets the daily token); **PKQ-53** recommendation (waiter = name list, no login, kept by Owner / Manager), asked again as **PKQ-105**; PKQ-93 + [ADR-0026](../decisions/ADR-0026-branch-on-new-tables.md) (branch on new tables); PKQ-94 (apps last); owner "code duplectae na krna"; ADR-0021 (speed).
Module: POS (setup, orders, Counter, KDS display, slips, receipt). Builds on POS-1 setup masters (`pos_table`, generic setup routes, `menu_audit`, 202612120010), POS-2 orders (`pos_order`, 202612130010), slice 1.3 (`pos_order_type_fields`, `pos_order_token_by_type` as re-added in 202612240010).
Screen list: [docs/requirements/mahir-parity/1.4-waiter-covers.md](../requirements/mahir-parity/1.4-waiter-covers.md).
Money: **not money-related** (section 10). Reviewer: one independent combined QA + Security agent is allowed (AGENTS.md gate 4, combined gate); the Master may still choose two.

## 1. Scope (allowed files)

Backend (engineer A):
- `backend/migrations/202612250010_pos_waiter_covers.sql` (new; highest on main is 202612240010).
- `backend/scripts/runtime-grants.sql` (a new 1.4 block at the end).
- `backend/src/pos/domain/schemas.ts` (`SETUP_NAME_MAX` + `WAITER`), `order-schemas.ts`, `order-types.ts` (shapes only), `order-live.ts`, `pay-types.ts` (`Receipt` shape).
- `backend/src/pos/api/register-pos.ts` (one more entry in `setupRoutes`).
- `backend/src/pos/persistence/setup-store.ts` (three map entries), `menu-audit.ts` (`MenuAuditEntity` + `WAITER`), `order-write.ts`, `order-sql.ts`, `pg-pos-order-repository.ts` (start: waiters; error mapping), `receipt-sql.ts`.
- `docs/reference/ERROR-CODES.md` (regenerated with `npm run db:reference -- --no-db`; not by hand).
- Tests under `backend/tests/unit/` and `backend/tests/integration/`.

Frontend (engineer B; starts from the API shapes in section 5, needs no backend code to begin):
- `frontend/src/features/pos/order-types.ts` (leaf: `orderHandle` moved here, `dineInText`, `COVERS_MAX`).
- `frontend/src/features/pos/types.ts`, `api.ts` (`PlaceKind` + `'waiters'`, shapes).
- `frontend/src/features/pos/setup/PlacesPages.tsx` (a `waiters` config), `setup/shared.tsx` (nav link), `frontend/src/App.tsx` + `frontend/src/app/routes.ts` (route `/pos-setup/waiters`), `frontend/src/app/shell/breadcrumbs.ts`.
- `frontend/src/features/pos/order/CartPanel.tsx`, `cart.ts`, `PosPage.tsx`, `shared.tsx`, `use-board.ts`, `OrderBoard.tsx`, `OrderHistory.tsx`, `OrderDetail.tsx`, `KitchenSlip.tsx`.
- `frontend/src/features/pos/pay/receipt/Receipts.tsx`, `pay/PayDialog.tsx` (only the order handle line, F-9).
- `frontend/src/features/kitchen-screen/types.ts`, `messages.ts`, `TicketCard.tsx`.
- `frontend/src/features/pos/messages.ts` (Roman Urdu messages of 5.5; added at build, QA note).
- Tests in `frontend/src/features/pos/__tests__/` and `frontend/src/features/kitchen-screen/__tests__/`.

Excluded: waiter login, Waiter role, waiter app or QR (PKQ-53 / PKQ-94); waiter-wise sales, sales per cover and any change to the day report, day close or its CSV (Phase 8, D-9); Dine In List (Phase 2.6); floor plan, table move / merge / split, reservations (Phase 9); a separate "edit order header" route (D-6); any change to bill math, payments, credit, discounts, cancellations, refunds, shifts, riders; permission catalog changes; changing approval / credit-request / notification payloads (they already fall back from table to token); a new dependency.

## 2. Decisions applied (source → what is built)

| # | Rule | Status | Source |
|---|---|---|---|
| D-1 | On Dine-in the table is optional | CONFIRMED | PKQ-46 ("Dono optional") |
| D-2 | A dine-in order without a table gets the day's token like takeaway; with a table it gets none, as today. Screens show the table, otherwise the token | DEFAULT (Master) | R-135, PKQ-46 record |
| D-3 | On Dine-in the waiter is optional; only an active waiter of the order's branch; never on other order types | CONFIRMED (optional) · DEFAULT (dine-in only, active only) | PKQ-46; PKQ-53 |
| D-4 | Waiter list = names only, no login; kept by Owner / Manager (`pos.setup`); switched off, never deleted; name unique per branch (look-alike names clash, `pos_name_key`) | DEFAULT (Master), PKQ-53 recommendation, **PKQ-105 open** | PKQ-53 |
| D-5 | Covers: optional whole number **1–99**, dine-in only | DEFAULT (Master) (range) · **PKQ-105 open** (whether wanted) | Roadmap 4a 1.4 |
| D-6 | Waiter and covers are set at send, and may be set, changed or cleared **only together with "Add items"** on the open order (same gates as adding items: not paid, no credit approval waiting, not Done). No separate edit route now; an edit without new items comes with the Dine In List (Phase 2.6) or order Edit (2.4) | DEFAULT (Master), smallest change: reuses the one existing order-update path | Brief, POS-2 6.6 |
| D-7 | A paid order keeps its waiter and covers (database rule as well) | DEFAULT (Master) (later waiter-wise sales must not move after payment) | — |
| D-8 | Shown on: KDS ticket (screen), printed kitchen slip, token slip, bill / receipt, order board row, order history row, order detail | Brief | Screen list |
| D-9 | Day report: **no change in 1.4**; covers total and sales per cover go to Phase 8 with waiter-wise sales. Reasons: the owner did not pick "per head bikri" in PKQ-46; the day report is part of day close (money), so touching it would make this slice money-related; Phase 8 builds the report set together | DEFAULT (Master) | PKQ-46, ERP-ROADMAP 4a Phase 8 |
| D-10 | Waiter permission: manage with **`pos.setup`** (Owner, Manager), not `pos.rider.manage`. Same holders, but the rider right controls a money-bearing list (rider outstanding, money audit); waiters are a setup list like tables. Counter reads active waiters through `GET /api/pos/start` (`pos.order.view`) as it reads tables | DEFAULT (Master); no new permission | PKQ-53 ("Owner/Manager banayen") |

## 3. Reuse (owner: no duplicate code)

- **Waiter list = the generic POS setup master** (departments / counters / tables, POS-1 5.4), not a copy of the rider code. The rider list has a phone, money audit, outstanding and live rows that a waiter does not need. `pos_waiter` has exactly the `pos_table` columns, so `SetupStore` / `SetupService` / the `setupRoutes` loop / `PlacesPages.tsx` serve it by adding one kind `WAITER` / `'waiters'`. From the rider list it keeps the same rules: guard, no delete, name key unique, active flag, branch.
- **Audit**: `menu_audit` (the setup audit of counters and tables) with entity type `WAITER`, `menu_version` NULL.
- **Order handle** (table or token): one frontend helper `orderHandle` in the leaf `order-types.ts` (moved from `order/shared.tsx`, which re-exports it). Receipts, token slip, kitchen slip, PayDialog and the kitchen-screen title call it instead of their own `=== 'DINE_IN'` checks.
- **Waiter / covers text**: one leaf helper `dineInText(waiter_name, covers)` → `"Waiter: Ali · Covers: 4"`, `"Waiter: Ali"`, `"Covers: 4"` or `null`; used by every place of D-8.
- **Token rule** on the server: one expression in `order-write.ts` (`tokenOrder`), mirrored by the one database constraint `pos_order_token_by_type`.

## 4. Migration outline (`202612250010_pos_waiter_covers.sql`)

Additive or widening only. No existing row is rewritten. Down refuses when 1.4 data exists.

### 4.1 `pos_waiter` (ADR-0026)

```sql
CREATE TABLE pos_waiter (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_waiter_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX pos_waiter_branch_name_key_unique ON pos_waiter (branch_id, pos_name_key(name));
CREATE INDEX pos_waiter_list_idx ON pos_waiter (branch_id, sort_order, lower(name), id);
CREATE TRIGGER pos_waiter_guard_update BEFORE UPDATE ON pos_waiter FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update();
CREATE TRIGGER pos_waiter_no_delete BEFORE DELETE ON pos_waiter FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_waiter_no_truncate BEFORE TRUNCATE ON pos_waiter FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();
```
`pos_guard_master_update()` keeps `id`, `branch_id`, `created_at` fixed and stamps `updated_at` (ADR-0026 D-03). Who created / changed a waiter is in `menu_audit` (as for tables). A later waiter login links to this row (PKQ-53); not now.

### 4.2 `pos_order` columns and constraints

| Change | Definition |
|---|---|
| + `waiter_id uuid` | `CONSTRAINT pos_order_waiter FOREIGN KEY (waiter_id, branch_id) REFERENCES pos_waiter (id, branch_id) ON DELETE RESTRICT` (composite, ADR-0026 D-02) |
| + `covers smallint` | `CONSTRAINT pos_order_covers_range CHECK (covers IS NULL OR covers BETWEEN 1 AND 99)` |
| + `pos_order_dine_in_extras` | `CHECK (order_type = 'DINE_IN' OR (waiter_id IS NULL AND covers IS NULL))` |
| `pos_order_type_fields` (drop, re-add, same name) | as 202612240010 except the DINE_IN branch loses `pos_table_id IS NOT NULL`: `WHEN order_type = 'DINE_IN' THEN customer_name IS NULL AND customer_phone IS NULL AND delivery_address IS NULL` (the other branches copied unchanged) |
| `pos_order_token_by_type` (drop, re-add, same name) | `CHECK ((order_type <> 'DINE_IN' OR pos_table_id IS NULL) = (token_no IS NOT NULL))` (D-2) |

Every existing row passes (both re-added checks are supersets; new columns are NULL). No index on `waiter_id` now (deletes are refused; Phase 8 adds the report index it needs). The re-add validates `pos_order` under a short ACCESS EXCLUSIVE lock; migrations run with the service stopped (LOCAL-SERVER.md).

### 4.3 Guard `pos_guard_order_waiter()`

`BEFORE INSERT OR UPDATE OF waiter_id, covers ON pos_order FOR EACH ROW` (trigger `pos_order_waiter_guard`):
- INSERT with `waiter_id` set: the waiter of `(NEW.waiter_id, NEW.branch_id)` is active, else `RAISE 'WAITER_INACTIVE: a dine-in order names an active waiter'`.
- UPDATE where `waiter_id` or `covers` changes: `OLD.paid_at IS NULL`, else `RAISE 'A paid order keeps its waiter and covers'` (D-7); a new non-null `waiter_id` must be active (same message). A Done order is already refused by `pos_guard_order()` (not replaced).
- Plain read, no lock: a switch-off racing an order a moment earlier is harmless (the list only gates new choices), as the 1.3 Car Service switch.

### 4.4 `menu_audit` (setup audit) widened

- `menu_audit_entity_type_check` (PostgreSQL's name for the inline check of 202612120010; the implementer confirms with `\d menu_audit`): + `'WAITER'`.
- `menu_audit_version`: `CHECK ((entity_type IN ('COUNTER', 'TABLE', 'WAITER')) = (menu_version IS NULL))`.
Waiter writes do not raise the menu version (as counters / tables). `pos_day_stock_links` reads only DEPARTMENT / ITEM rows: unaffected.

### 4.5 Runtime grants (`backend/scripts/runtime-grants.sql`, new block after the 1.3 block)

```
-- Mahir parity slice 1.4 (migration 202612250010_pos_waiter_covers,
-- docs/engineering/mahir-1.4-waiter-covers-contract.md 4.5). Waiters are a POS
-- setup list like tables (pos.setup); switched off, never deleted. An order's
-- waiter and covers are set at insert and changed with "Add items" (guarded).
GRANT SELECT ON pos_waiter TO :"runtime_role";
GRANT INSERT (id, branch_id, name, sort_order), UPDATE (name, sort_order, active) ON pos_waiter TO :"runtime_role";
GRANT INSERT (waiter_id, covers), UPDATE (waiter_id, covers) ON pos_order TO :"runtime_role";
```
`branch_id` never in an UPDATE list; no DELETE / TRUNCATE. `menu_audit` INSERT is already granted.

### 4.6 Down migration

`LOCK TABLE pos_order, pos_waiter, menu_audit IN SHARE MODE`; refuses (RAISE, nothing changed) when any `pos_waiter` row exists, any `pos_order` has `waiter_id` or `covers` set, any `DINE_IN` order has no table (it has a token), or any `menu_audit` row has `entity_type = 'WAITER'` (audit is never deleted, so the narrower check could not come back). Otherwise: drop `pos_order_waiter_guard` and its function; drop `pos_order_dine_in_extras`, `pos_order_waiter`, `pos_order_covers_range` and the two columns; restore `pos_order_type_fields` and `pos_order_token_by_type` exactly as in 202612240010 Up; restore the two `menu_audit` checks exactly as in 202612120010; drop the (empty) `pos_waiter` table.

## 5. API (branch from `auth.branchId`; another branch's id = 404; error body `{ error: <CODE>, message, ...details }`)

### 5.1 Waiters (generic setup routes, `register-pos.ts` `setupRoutes` + `['waiters', 'WAITER']`)

- `GET /api/pos/waiters?active=&search=&limit=&cursor=` → page of `SetupRow` `{ id, name, sort_order, active, created_at, updated_at }` (`pos.setup`).
- `POST /api/pos/waiters` `{ name (1–40), sort_order? }` strict → 201 `SetupRow` (`pos.setup`); audit `menu_audit` WAITER / CREATE.
- `PATCH /api/pos/waiters/:id` `{ name?, sort_order?, active? }` strict, at least one → `SetupRow` (`pos.setup`); same values → no write, no audit; audit WAITER / UPDATE.
- No DELETE route. Errors: 400 `VALIDATION_ERROR`; 403 `FORBIDDEN`; 404 `POS_WAITER_NOT_FOUND`; 409 `DUPLICATE_WAITER_NAME` (`existing_id`).
- `GET /api/pos/start` + `waiters: { id, name }[]` — active waiters of the branch, order `sort_order, lower(name), id` (same statement shape as `tables`).

### 5.2 Order create (`POST /api/pos/orders`, `POST /api/pos/orders/pay-and-send`; `createOrderSchema`)

- `DINE_IN`: `pos_table_id` now optional (null / absent = no table → the day's token is drawn).
- + `waiter_id?: uuid | null`, `covers?: integer 1–99 | null` (absent or null = none). On any other type, a non-null value → 400 `VALIDATION_ERROR`, path `waiter_id` / `covers`, "Only a dine-in order has a waiter and covers". Covers outside 1–99 or not a whole number → 400.
- Waiter read in the existing refs statement (`mahir13-order-refs`, + the waiter as jsonb), before anything is written: unknown / other branch → 404 `POS_WAITER_NOT_FOUND`; switched off → 409 `WAITER_INACTIVE` with `waiter: { id, name }`. A switch-off between the read and the insert (guard 4.3, message prefix `WAITER_INACTIVE`) is mapped to the same 409, not a 500.
- Audit `ORDER` / `CREATE` `after_data` + `waiter: { id, name }` and `covers` when set.

### 5.3 Add items (`POST /api/pos/orders/:id/lines`; `addLinesSchema`)

- + `waiter_id?: uuid | null`, `covers?: integer 1–99 | null`. Absent = unchanged; null = cleared; a value = set.
- Order of checks: the existing ones unchanged (404, 409 `ORDER_PAID`, `CREDIT_APPROVAL_PENDING`, `ORDER_DONE`, `BATCH_LIMIT`), then: either key present on a non-`DINE_IN` order → 409 `NOT_A_DINE_IN_ORDER`; then the waiter as in 5.2 (404 / 409), only when `waiter_id` changes to a non-null value.
- Written in the existing `pos2-raise-batch` UPDATE (`waiter_id`, `covers` set there when given). The `ADD_LINES` audit row's `before` / `after` carry `waiter_id` / `covers` only when they changed.
- When either value changed, the order's other tickets that are not `CANCELLED` are re-published (KDS card shows the new values): `lockOrderTickets` after the order lock (lock order orders → tickets, as POS-4 2.4), `readCards`, the existing live writer. Unchanged values → no extra work.
- The retry key covers the whole body (existing `requestHash`), so a retry of the same key with other waiter / covers is the existing 409 `IDEMPOTENCY_CONFLICT`.

### 5.4 Read shapes gaining fields

- `PosOrderRow` (board, history, unpaid list, hand-over candidates, day-close blockers, POS_ORDER live row): + `waiter_id: string | null`, `waiter_name: string | null`, `covers: number | null` (`ORDER_ROW_SELECT` + `LEFT JOIN pos_waiter w ON w.id = o.waiter_id` in `ORDER_ROW_FROM`).
- `PosOrder` (detail and every create / add / pay answer): the same three (through the row).
- `KdsTicket` (board, ticket, KDS_TICKET live row): + `waiter_name`, `covers` (`CARD_SELECT`). No money, no customer: unchanged rule.
- `Receipt` (RECEIPT and UNPAID_BILL): + `waiter_name`, `covers`.
- Live size (pos-5-contract 21.2): `posOrderFields` puts `waiter_name: null` with the other names when `names_omitted`; `order-live.ts` schemas gain the fields (`waiter_name` string ≤ 40 or null, `covers` int 1–99 or null, `waiter_id` uuid or null).
- `PosStart` + `waiters`.
- Unchanged: POS-5 approval order JSON, credit request, notification payloads (they show token before table), customer history (`HistoryOrder`; dine-in has no customer).

### 5.5 Errors (new codes; ERROR-CODES.md regenerated)

| Code | Status | When | Counter message (Roman Urdu) |
|---|---|---|---|
| `POS_WAITER_NOT_FOUND` | 404 | unknown / other branch's waiter (setup, order) | "Waiter nahi mila; list dobara kholein." |
| `DUPLICATE_WAITER_NAME` | 409 | name clash in setup (`existing_id`) | "Is naam ka waiter pehle se hai." |
| `WAITER_INACTIVE` | 409 | switched-off waiter on an order (`waiter`) | "Yeh waiter band hai; doosra waiter chunein." |
| `NOT_A_DINE_IN_ORDER` | 409 | waiter / covers sent with Add items on a non-dine-in order | "Waiter aur mehman sirf dine-in order par." |
| `VALIDATION_ERROR` (path `covers`) | 400 | covers not 1–99 | "Mehman 1 se 99 tak likhein." |

Reused: `POS_TABLE_NOT_FOUND`, `TABLE_INACTIVE` (only when a table is sent).

## 6. Every place that assumes "Dine-in has a table" (and what it becomes)

| # | Where | Today | 1.4 |
|---|---|---|---|
| B-1 | `order-schemas.ts` `createOrderSchema` superRefine | "A dine-in order needs a table" | table optional; waiter / covers only on `DINE_IN` |
| B-2 | `order-write.ts:181` table checks | runs for every `DINE_IN` | only when `pos_table_id` is sent |
| B-3 | `order-write.ts:194` `tokenOrder` | `order_type !== 'DINE_IN'` | `order_type !== 'DINE_IN' \|\| pos_table_id == null` |
| B-4 | `order-write.ts:235, 240` `tableName`, audit `table` | `refs.table!` for `DINE_IN` | `refs.table` when sent, else null |
| B-5 | DB `pos_order_type_fields`, `pos_order_token_by_type` | table required, no token on `DINE_IN` | 4.2 |
| B-6 | `order-sql.ts` row / detail / card, `receipt-sql.ts` | `LEFT JOIN pos_table` | unchanged join (already nullable); + waiter join and covers |
| B-7 | `notifications/domain/templates.ts`, `credit-request-*`, `pos5-sql.ts` | token first, then table, then order # | unchanged (already correct for no-table dine-in) |
| F-1 | `order/shared.tsx:21` `orderHandle` | `DINE_IN` → `Table ${table_name ?? '?'}` | moved to the leaf: table when `table_name`, else `Token n`, else "No token" (D-2) |
| F-2 | `cart.ts:431` `validateCustomer` | `DINE_IN` → "Choose the table." | no table error; covers check 1–99 ("Mehman 1 se 99 tak likhein.") |
| F-3 | `CartPanel.tsx:464` Table select | required; "No table is set up…" blocks the row | optional ("Table nahi" first option); + Waiter select ("Waiter (optional)", active list from start; kept visible with only "Waiter (koi nahi)" when the list is empty — changed at build, DEFAULT (Master): the order still goes without a waiter, and the empty list shows the Owner / Manager that waiters are not set up yet) and a Mehman / covers number box (1–99), all on the Dine-in row |
| F-4 | `PosPage.tsx:537` body | `pos_table_id` always | only when chosen; + `waiter_id`, `covers` when set |
| F-5 | `PosPage.tsx:632` cart title | `Table ${name}` | table name, else "Dine-in" |
| F-6 | `PosPage.tsx:440` token slip after send | not for `DINE_IN` | whenever the order has a token (`token_no !== null`) (D-2) |
| F-7 | `PosPage.tsx:575` Add items body | lines only | + `waiter_id` / `covers` when the cashier changed them in the add-items cart (prefilled from the order, D-6) |
| F-8 | `OrderDetail.tsx:525` "Print token" | not for `DINE_IN` | when `token_no !== null`; detail shows `dineInText` |
| F-9 | `PayDialog.tsx:1078` paid panel handle | none for `DINE_IN` | `orderHandle` (token when there is one) |
| F-10 | `Receipts.tsx:94` bill handle, `:229` token slip | `TABLE x` for every `DINE_IN` | `TABLE x` when a table, else `TOKEN n` (through `orderHandle`'s rule); + `dineInText` line |
| F-11 | `KitchenSlip.tsx:41` | `· Table x` only with a table (already) | unchanged; + `dineInText` line |
| F-12 | `kitchen-screen/messages.ts:51` `ticketTitle` | `DINE_IN` without table → "Dine-in" | "Dine-in 23" (label + token, like Delivery); `TicketCard.tsx` shows `dineInText` under the title |
| F-13 | `use-board.ts:197` names restore | customer / table / counter names | + `waiter_name` |
| F-14 | `OrderBoard.tsx`, `OrderHistory.tsx` rows | handle only | + `dineInText` (small, after the handle) |
| F-15 | `PosPage.tsx:354` repeat order | does not switch to `DINE_IN` | unchanged (repeat never copies table, waiter or covers) |

The implementer greps again (`DINE_IN`, `table_name`, `tableId`) on the branch head and lists any later find in the build notes; QA checks the list.

## 7. Frontend behaviour

1. **Setup → Waiters** (`/pos-setup/waiters`, nav "Waiters" after "Tables", `pos.setup`): the existing places list (name, sort order, on / off, search, add, edit, switch off). Description "Waiters who serve dine-in tables (names only, no login)." Empty: "No waiters yet — add names to pick them on Dine-in."
2. **Counter, Dine-in row**: Table (optional), Waiter (optional), Mehman (optional, 1–99, numbers only). The owner sees this row (screenshot) before the frontend is merged, since the approved design shows only the Table select.
3. **Add items** on an open dine-in order: the same three boxes, prefilled; the table is read-only (it never changes, `pos_guard_order`).
4. Shown with `dineInText` on: KDS ticket card, kitchen slip, token slip, receipt / bill, order board, history, detail.

## 8. Must / Must not / Done when

Must: everything in sections 4–7; reuse the generic setup master, `menu_audit`, the add-items path, the existing live writer; one helper per rule (section 3).

Must not: a waiter login or role; a new permission; a separate order-edit route; a copy of the rider list code; any change to bill math, payment, credit, discount, cancel, refund, shift, rider, day report or day close code; editing waiter / covers on a paid or Done order; backfilling old orders; hard delete; a new dependency.

Done when:
- Migration proven on a disposable PostgreSQL database (never `erp_local`): fresh run; re-run is a no-op; upgrade from 202612240010 with existing dine-in (with table), takeaway, delivery, Market Delivery and Car Service orders (paid, unpaid, Done) — they stay valid and can still get items, be paid, bumped and day-closed; grants apply with `runtime-grants.sql`; down works without 1.4 data and refuses with each kind of it.
- Backend typecheck, lint and **all** tests pass; frontend typecheck, lint, all unit tests and build pass on Node 24.
- New tests (section 9) pass; existing tests changed only where they asserted "dine-in needs a table" (each such change listed in the build notes).
- Screenshots 1366×768 light and dark: Dine-in row with waiter and covers, dine-in without table (token on cart title and token slip), KDS card with waiter / covers, receipt, Waiters setup page (Master checks).
- Independent review PASS on the exact commit (section 10).

## 9. Test list

DB / migration: waiter name 41 chars / leading space refused; look-alike name in the same branch refused, in another branch accepted; delete / truncate of a waiter refused; `id` / `branch_id` change refused; order with another branch's waiter refused (FK); inactive waiter refused at insert and at change; waiter or covers on TAKEAWAY / DELIVERY / MARKET_DELIVERY / CAR_SERVICE refused; covers 0 and 100 refused; DINE_IN without table and without token refused; DINE_IN without table with token accepted; DINE_IN with table and token refused; waiter / covers change on a paid order refused, on a Done order refused, on an open unpaid order accepted; `menu_audit` WAITER row with a menu version refused; runtime role can update `waiter_id` / `covers`, cannot update `pos_waiter.branch_id`, cannot delete; down refuses with a waiter, with an order waiter / covers, with a no-table dine-in order, with a WAITER audit row.
API: waiter CRUD by Manager (201, audit), by Cashier (403), duplicate (409 `existing_id`), same values (no audit), switch off; start lists active waiters only; dine-in with waiter + covers → order, board row, detail, KDS card, receipt carry them; dine-in without table → token drawn, handle "Token n" on board / KDS / receipt; waiter on takeaway → 400; covers 0 / 100 / 2.5 → 400; inactive waiter → 409 `WAITER_INACTIVE`; other branch's waiter → 404; Pay & Send dine-in with waiter works; add items with new waiter / covers → changed, audit before / after, other open tickets re-published (live rows); add items with `waiter_id: null` clears; waiter keys on add items to a takeaway → 409 `NOT_A_DINE_IN_ORDER`; add items to a paid order still 409 `ORDER_PAID`; long waiter name with long names → POS_ORDER live row within 1 KB (`names_omitted` nulls `waiter_name`); speed tests of board / history unchanged in budget.
Frontend: Dine-in sends without a table; waiter select lists start waiters; covers box rejects 0 / 100 with "Mehman 1 se 99 tak likhein."; body has `waiter_id` / `covers` only for Dine-in; token slip prints for a no-table dine-in; `orderHandle` and `dineInText` unit tests (table, token, none; waiter only, covers only, both, neither); kitchen title "Dine-in 23"; Waiters setup page list / add / switch off; error messages of 5.5; add-items cart prefilled and sends only changed values.

## 10. Money and review gate

**Master decision (2026-12-17, after QA):** the slice edits money-area files for display only (`receipt-sql.ts`, `Receipts.tsx`, `PayDialog.tsx`, the add-items statement that also raises `items_total`). Under the AGENTS.md rule "if in doubt, treat it as money-related", it gets **two separate reviewers** (QA + Security / Review).

Not money-related: no amount, bill, payment, credit, discount, cancel, refund, shift, rider money, day report or day close rule or code changes, and no permission controlling them. Touched money-area files get display-only changes (receipt / bill handle and a waiter / covers line in `Receipts.tsx`; the paid-panel handle in `PayDialog.tsx`); the add-items path gains two header fields and leaves its total logic untouched. A combined QA + Security reviewer must confirm exactly that (diff of `Receipts.tsx`, `PayDialog.tsx`, `order-write.ts` add-items). If the owner later wants covers in the day report (D-9), that change is money-related and gets two reviewers.

## 11. Open questions (for the Master → owner)

- **Q-1 = PKQ-105** (update 2026-12-18: not tapped; the member typed "agy shoro kro", so the recommended option 1 is applied as DEFAULT (Master), see OWNER-QUESTIONS.md). Built to the recommended answer: waiter = name list, no login; covers optional. Note for the Master: on 2026-12-12 (PKQ-46) the owner did **not** pick "Mehmanon ki tadaad (guests) — report mein per head bikri", recorded as "not planned"; the 2026-12-17 parity roadmap lists "1.4 Waiter and covers". PKQ-105 settles that difference; until then covers stays a separable part.
  - "Covers nahi": drop covers everywhere (column, constraint, schemas, box, `dineInText` covers part, covers tests); waiter and optional table stay as written.
  - "Waiter ka login": the slice is re-planned (Waiter role, users, logout, permissions are owner approvals); the optional table and token (D-1, D-2) can still go ahead alone.
- Defaults recorded here, not questions: covers range 1–99 (D-5); change only with Add items (D-6); paid order keeps them (D-7); day report unchanged (D-9); `pos.setup` for the list (D-10); token slip prints for a no-table dine-in (F-6).

## 12. Risks

- Two `pos_order` checks are re-validated on the whole table during the migration (short lock; service stopped).
- `ORDER_ROW_FROM` gains a LEFT JOIN by primary key; the board / history speed tests must stay in budget (ADR-0021).
- A waiter or covers change re-publishes the order's open tickets: more live rows on a busy table; bounded by tickets per order (≤ 99 batches × departments).
- Existing tests that assert "dine-in needs a table" or "dine-in has no token" will fail by design; they are updated, not deleted, and listed.
- The approved Counter design has no waiter / covers boxes; the owner sees the Dine-in row before the frontend merge (section 7.2).
