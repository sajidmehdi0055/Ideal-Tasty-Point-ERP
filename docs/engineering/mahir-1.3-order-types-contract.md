# Mahir parity slice 1.3 — Order types (Market Delivery, Car Service) and Reference / Token / Car no.

Status: **Design (Architect), for the owner's look before code** (parity rule: "a design the owner sees before code"). One open question (Q-1, section 11) has a safe default and does not block the build.
Authority: owner decision 2026-12-17 (Mahir A-to-Z parity, ERP-ROADMAP section 4a, Phase 1 slice 1.3); PKQ-98 CONFIRMED (no third-party companies now; "Market Delivery" for credit customers takes that place); **PKQ-104** DEFAULT (Master), owner "theik ha agy shoro kro" (Market Delivery works like Delivery and the bill goes to the customer's credit ledger through the existing credit path, its limits and approvals); PKQ-99 DEFAULT (Master) (Car Service is an order type with an on / off setting); PKQ-44 (delivery order linked to a customer), PKQ-45 (takeaway customer optional), PKQ-08 / PKQ-32 / PKQ-35 (credit within the limit, approval over it), PKQ-90 (our refund rules stay), PKQ-93 + ADR-0026 (branch); approved Counter design `docs/design/pos-counter-v2-design.dc.html` (order type select with Takeaway, Dine-in, Delivery, Market Delivery purple `#7c4dd8` with the note "sirf udhaar wale customer; bill unke khate mein jayega", Car Service teal `#0f8fa8` with "Car no. (zaroori)" in the Reference box; Reference / Token / Car no. free box); owner "code duplectae na krna"; ADR-0021 (speed).
Module: POS (orders, Counter, KDS display, receipts, riders, day report). Builds on POS-2 orders (`pos_order`, 202612130010), POS-3 bills, payments and credit (202612140010), POS-4 riders and delivery (202612150010), POS-5 (202612200010), slice 1.2 (`pos_order.customer_id`, 202612230010).
Screen list: [docs/requirements/mahir-parity/1.3-order-types.md](../requirements/mahir-parity/1.3-order-types.md).
Reviewer: **QA and Security separately** (Market Delivery puts bills on customer credit: money-related, AGENTS.md gate 4).

## 1. Scope (allowed files)

Backend:
- `backend/migrations/202612240010_pos_order_types_reference.sql` (new; highest today is 202612230010).
- `backend/scripts/runtime-grants.sql` (a new 1.3 block at the end).
- `backend/src/pos/domain/order-types.ts` (the one list of order types and the `isDeliveryLike` helper, 4), `order-schemas.ts`, `order-live.ts`, `report-types.ts`, `pay-schemas.ts` / `pay-types.ts` (only `order_reference` / `customer_id` on shapes and the Market Delivery plan check), `approval-types.ts` only if its order type literal is widened by the shared type.
- `backend/src/pos/application/order-service.ts`, `order-repository.ts` (settings), `payment-service.ts` / `payment-repository.ts` only where the Market Delivery plan check is called.
- `backend/src/pos/persistence/order-write.ts`, `order-sql.ts`, `pg-pos-order-repository.ts` (settings, start), `pay-and-send.ts`, `bill-write.ts` (or the file holding pay later), `pg-pos-payment-repository.ts`, `receipt-sql.ts`, `delivery-charge.ts`, `rider-handover.ts`, `pg-pos-rider-repository.ts`, `report-store.ts`, `customer-address-store.ts` (history lines carry `order_reference`), `pos5-sql.ts` / `pos5-common.ts` only if their order JSON gains `order_reference`.
- Their tests under `backend/test/`.

Frontend:
- New leaf module `frontend/src/features/pos/order-types.ts` (no React, no imports: the type list, labels, colours token names, `isDeliveryLike`); the kitchen-screen chunk may import it (it pulls nothing else).
- `frontend/src/features/pos/types.ts`, `api.ts`.
- `frontend/src/features/pos/order/CartPanel.tsx`, `PosPage.tsx`, `cart.ts`, `shared.tsx`, `OrderBoard.tsx`, `OrderDetail.tsx`, `OrderHistory.tsx`, `KitchenSlip.tsx`.
- `frontend/src/features/pos/pay/PayDialog.tsx` (credit-only mode, 7.3), `pay/receipt/Receipts.tsx`.
- `frontend/src/features/pos/riders/HandoverDialog.tsx`.
- `frontend/src/features/pos/reports/DayReportPage.tsx`, `DaySummary80.tsx` (labels only, through the shared map).
- `frontend/src/features/pos/setup/PlacesPages.tsx` (the Car Service switch, 7.5).
- `frontend/src/features/kitchen-screen/types.ts`, `messages.ts`, `TicketCard.tsx`.
- `frontend/src/styles/index.css` (two colour tokens).
- Their tests in `frontend/src/features/pos/__tests__/` and `frontend/src/features/kitchen-screen/__tests__/`.

Excluded: any change to credit rules, limits, approval policy, ledger, collections, refunds (PKQ-90), discounts, cancellations, shifts, day close rules, rider money rules, delivery-charge rules; third-party companies, commissions or third-party customers (PKQ-98: not now); packing lines by order type (Phase 5); type-wise order list screens and KDS type tabs (Phase 2); search of orders by reference (Phase 2 order lists); waiter / covers (1.4); remarks (1.5); permission catalog changes; a new dependency.

## 2. Decisions applied (source → what is built)

| # | Rule | Status | Source |
|---|---|---|---|
| D-1 | Two new order types: `MARKET_DELIVERY` ("Market Delivery") and `CAR_SERVICE` ("Car Service"). No third-party company list | CONFIRMED | PKQ-98 |
| D-2 | Market Delivery works like Delivery: customer required, delivery address, area, area charge, rider hand-over, rider late alert, delivery-charge change, "Customer collected (Done)" | DEFAULT (Master), applied option 1 | PKQ-104 |
| D-3 | Market Delivery customer must be credit-allowed (active, `credit_allowed`) | DEFAULT (Master) | PKQ-104 |
| D-4 | The Market Delivery bill goes to the customer's credit ledger: the bill is paid by **one CREDIT part of the whole bill, for the order's own customer**, through the existing Pay & Send / pay later code (lock customer, limit check, CHARGE row). No cash, card or online part | DEFAULT (Master) | PKQ-104 ("bill udhaar mein"), design note "bill unke khate mein jayega" |
| D-5 | Over the limit: the existing approval request (PKQ-32) unchanged; the kitchen gets the order at once (PKQ-35); a pending request blocks hand-over, items, shift and day close as today | Existing rule kept | PKQ-32, PKQ-35, PKQ-104 |
| D-6 | A Market Delivery order is sent only with its bill (Pay & Send, credit): it is never sent unpaid, so a rider never carries money for it. It goes with a rider only when paid (on credit) | DEFAULT (Master), consequence of D-4 | PKQ-104 |
| D-7 | Car Service: takeaway-like (no table, no address, no area, customer optional, gets the day's token); **Car no. required** in the Reference box | DEFAULT (Master) | PKQ-99, design |
| D-8 | Car Service on / off setting per branch, changed by holders of `pos.setup` (Owner, Manager); **default OFF** (the safe default: nothing changes at the Counter until the Owner or a Manager switches it on). Off → new Car Service orders refused; orders already made stay | DEFAULT (Master) | PKQ-99 |
| D-9 | Reference / Token / Car no.: optional free text on every order type, 1–30 characters, one line, set when the order is sent and never changed afterwards; shown on the KDS ticket (screen and printed slip), token slip, bill / receipt and order lists (board, history, detail) | DEFAULT (Master) (length and "fixed at send" are technical choices) | Design, brief |
| D-10 | Token: every type except Dine-in gets the day's token (as today for Takeaway and Delivery), so Market Delivery and Car Service get one | DEFAULT (Master), follows POS-17 | POS-2 |
| D-11 | Reports by order type show the new types as their own lines | Brief | ERP-ROADMAP 4a |

## 3. Migration outline (`202612240010_pos_order_types_reference.sql`)

All additive or widening. No existing row is rewritten. Down refuses when 1.3 data exists.

### 3.1 One SQL helper (no repeated lists)

```sql
CREATE FUNCTION pos_order_delivery_like(p_order_type text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT p_order_type IN ('DELIVERY', 'MARKET_DELIVERY') $$;
```
Used by every constraint, trigger and application query below that asks "is this a delivery?". A later change of this function must drop and re-add the constraints that use it in the same migration (they are not re-checked by themselves); the function comment says so.

### 3.2 `pos_order` constraints (drop and re-add, same names; every existing row passes because each new rule is a superset for DINE_IN / TAKEAWAY / DELIVERY)

| Constraint | New definition |
|---|---|
| `pos_order_order_type_check` (PostgreSQL's name for the inline check of 202612130010; the implementer confirms it with `\d pos_order` before dropping) | `order_type IN ('DINE_IN', 'TAKEAWAY', 'DELIVERY', 'MARKET_DELIVERY', 'CAR_SERVICE')` |
| `pos_order_type_fields` | `CASE WHEN order_type = 'DINE_IN' THEN pos_table_id IS NOT NULL AND customer_name IS NULL AND customer_phone IS NULL AND delivery_address IS NULL WHEN pos_order_delivery_like(order_type) THEN pos_table_id IS NULL AND customer_name IS NOT NULL AND customer_phone IS NOT NULL AND delivery_address IS NOT NULL ELSE pos_table_id IS NULL AND delivery_address IS NULL END` (ELSE = TAKEAWAY, CAR_SERVICE; today's ELSE branch was DELIVERY, so CAR_SERVICE would have needed an address) |
| `pos_order_token_by_type` | `(order_type <> 'DINE_IN') = (token_no IS NOT NULL)` (D-10; same as today for the old types; matches `tokenOrder` in `order-write.ts`) |
| `pos_order_delivery_fields` (202612150010) | `(delivery_area_id IS NULL OR pos_order_delivery_like(order_type)) AND (delivery_area_id IS NOT NULL OR area_delivery_charge = 0)` |
| `pos_order_customer_type` (202612230010) | unchanged (`order_type <> 'DINE_IN' OR customer_id IS NULL`) |

The re-add validates the table under an ACCESS EXCLUSIVE lock (a few thousand rows on the restaurant server: well under a second); migrations run while the service is stopped (LOCAL-SERVER.md).

### 3.3 New columns

- `pos_order.order_reference text CONSTRAINT pos_order_reference_text CHECK (order_reference IS NULL OR (char_length(order_reference) BETWEEN 1 AND 30 AND order_reference = btrim(order_reference) AND order_reference !~ '[[:cntrl:]]'))`.
- `ALTER TABLE pos_order ADD CONSTRAINT pos_order_car_service_reference CHECK (order_type <> 'CAR_SERVICE' OR order_reference IS NOT NULL)` (valid for every existing row: none is CAR_SERVICE).
- `pos_setting.car_service_enabled boolean NOT NULL DEFAULT false` (D-8). Reuses the existing per-branch settings row (`pos_setting`, POS-2; written by `PATCH /api/pos/settings`, `pos.setup`, audited as `SETTING` / `UPDATE` in `pos_order_audit`). No new settings table. A branch without a row reads OFF.

### 3.4 Triggers changed (CREATE OR REPLACE with the **current** body; only the lines named change)

| Function (current source) | Change |
|---|---|
| `pos_guard_order_delivery()` (202612150010) | `NEW.order_type = 'DELIVERY'` → `pos_order_delivery_like(NEW.order_type)` (a Market Delivery order names an active area and takes its charge of that moment) |
| `pos_guard_delivery_charge_change()` (202612150010) | `o.order_type IS DISTINCT FROM 'DELIVERY'` → `NOT pos_order_delivery_like(o.order_type)` (the other checks — unpaid, not with a rider, no pending approval — stay; in practice a Market Delivery charge is lowered in the cart before its bill) |
| `pos_guard_rider_handover()` (body of 202612200010, Up part) | `o.order_type IS DISTINCT FROM 'DELIVERY'` → `NOT pos_order_delivery_like(o.order_type)`; **added** right after: `IF o.order_type = 'MARKET_DELIVERY' AND o.paid_at IS NULL THEN RAISE EXCEPTION 'A Market Delivery order goes with a rider only after its bill is on the customer''s credit (PKQ-104)'` (D-6) |
| `pos_guard_order_customer()` (202612230010) | `NEW.order_type = 'DELIVERY' AND NEW.customer_id IS NULL` → `pos_order_delivery_like(NEW.order_type) AND …`; the customer read also takes `credit_allowed`; **added**: `IF NEW.order_type = 'MARKET_DELIVERY' AND NOT c.credit_allowed THEN RAISE EXCEPTION 'A Market Delivery order is for a customer allowed credit (PKQ-104)'` (D-3). The order path already holds this customer `FOR UPDATE` (1.2 fix f81005e), so the read is under the lock |

The down migration restores each body exactly as in the source named.

### 3.5 New triggers

1. `pos_guard_order_type_extra()` — `BEFORE INSERT OR UPDATE OF order_reference ON pos_order`:
   - INSERT and `order_type = 'CAR_SERVICE'`: `pos_setting.car_service_enabled` of the branch must be true (no row = off) → else `RAISE 'Car Service is switched off for this branch (PKQ-99)'`. Plain read, no lock (a switch-off racing an order a moment earlier is harmless; the setting only gates new orders).
   - UPDATE: `order_reference` never changes (D-9). (Runtime has no UPDATE grant on it either; the trigger guards owner-role writes.)
2. `pos_guard_market_delivery_credit()` — one function, two triggers (`TG_TABLE_NAME` branch, no copy):
   - `BEFORE INSERT ON pos_payment`: read the bill's order (`pos_bill.order_id` → `pos_order`); if `MARKET_DELIVERY`: `NEW.method_kind = 'CREDIT' AND NEW.customer_id = order.customer_id`, else `RAISE 'A Market Delivery bill goes to its customer''s credit only (PKQ-104)'`. With the existing rules (parts add up to the bill, at most one CREDIT part per bill) this means exactly one CREDIT part of the whole bill.
   - `BEFORE INSERT ON pos_credit_request`: if the order is `MARKET_DELIVERY`: `jsonb_array_length(NEW.parts) = 1 AND NEW.customer_id = order.customer_id`, else the same exception. (The existing guard already requires exactly one CREDIT part of `credit_amount`.)
3. `pos_check_market_delivery_sent()` — `CONSTRAINT TRIGGER … AFTER INSERT ON pos_order DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.order_type = 'MARKET_DELIVERY')`: at COMMIT the order (re-read) has `paid_at IS NOT NULL` or a `PENDING` `pos_credit_request` → else `RAISE 'A Market Delivery order is sent with its bill on credit (Pay & Send) (PKQ-104)'` (D-6). Same pattern as the existing deferred bill checks of POS-3.

Not changed: `pos_guard_order()` (not replaced again), refund, cancellation, discount, bill, shift, day-close and rider-receipt guards. Bill math already takes `pos_order_delivery_charge(order)` for any order with an area, so the Market Delivery bill includes its delivery charge.

### 3.6 Audit

No new entity type. Order create audit `after_data` carries `order_reference` when set. The settings audit (`pos_order_audit`, entity `SETTING`, action `UPDATE`) carries `car_service_enabled` in `before` / `after` when it changes.

### 3.7 Runtime grants (`backend/scripts/runtime-grants.sql`, new block after the 1.2 block)

```
-- Mahir parity slice 1.3 (migration 202612240010_pos_order_types_reference,
-- docs/engineering/mahir-1.3-order-types-contract.md 3.7). The reference is set once,
-- at insert. The Car Service switch is part of the per-branch POS setting row.
GRANT INSERT (order_reference) ON pos_order TO :"runtime_role";
GRANT INSERT (car_service_enabled), UPDATE (car_service_enabled) ON pos_setting TO :"runtime_role";
GRANT EXECUTE ON FUNCTION pos_order_delivery_like(text) TO :"runtime_role";
```
No UPDATE on `order_reference`; no DELETE / TRUNCATE anywhere.

### 3.8 Down migration

Refuses (RAISE) when any `pos_order` has `order_type IN ('MARKET_DELIVERY', 'CAR_SERVICE')` or `order_reference IS NOT NULL`, or any `pos_setting.car_service_enabled` is true. Otherwise drops the new triggers and functions, restores the four function bodies (3.4) and the four constraints (3.2) exactly as before, drops `pos_order_car_service_reference`, `pos_order_reference_text`, the two columns and `pos_order_delivery_like`. Audit rows are never touched (a settings audit row that mentions `car_service_enabled` stays as history; nothing depends on it).

## 4. One helper per side (owner: no duplicate code)

- Database: `pos_order_delivery_like(text)` (3.1).
- Backend: `backend/src/pos/domain/order-types.ts` holds `ORDER_TYPES = ['DINE_IN', 'TAKEAWAY', 'DELIVERY', 'MARKET_DELIVERY', 'CAR_SERVICE'] as const`, `type OrderType = typeof ORDER_TYPES[number]`, `DELIVERY_LIKE_TYPES`, `isDeliveryLike(type)`, and `assertMarketDeliveryPlan(order, parts)` (5.4). `order-schemas.ts` imports `ORDER_TYPES` (its own list is removed); `order-live.ts` uses `z.enum(ORDER_TYPES)` (its two literal lists are removed); `report-types.ts` and `report-store.ts` use `OrderType` (their literal unions are removed). Application SQL calls `pos_order_delivery_like(o.order_type)`.
- Frontend: the leaf `frontend/src/features/pos/order-types.ts` holds `ORDER_TYPES`, `OrderType`, `ORDER_TYPE_LABELS`, `isDeliveryLike`. `pos/types.ts` re-exports the type (its literal unions at the approval order and report rows use `OrderType`); `order/shared.tsx` re-exports the labels; `pay/receipt/Receipts.tsx` drops its own `TYPE_LABELS` copy; `kitchen-screen/types.ts` and `messages.ts` import the type and labels from the leaf (their copies are removed).

## 5. Every place that checks "delivery" today and what it becomes

| # | Where (today) | Today | 1.3 |
|---|---|---|---|
| B-1 | `order-schemas.ts` `createOrderSchema` superRefine (address required) | `order_type === 'DELIVERY'` | `isDeliveryLike` |
| B-2 | `order-schemas.ts` area / expected charge / charge change only for delivery | `=== 'DELIVERY'` | `isDeliveryLike` |
| B-3 | `order-schemas.ts` takeaway has no address | `=== 'TAKEAWAY'` | `TAKEAWAY` or `CAR_SERVICE` (not delivery-like, not dine-in) |
| B-4 | `order-schemas.ts` `requireDeliveryCustomer` (422 `CUSTOMER_REQUIRED`) | `=== 'DELIVERY'` | `isDeliveryLike` |
| B-5 | `order-write.ts:181` reads the area and charge | `=== 'DELIVERY'` | `isDeliveryLike` |
| B-6 | `delivery-charge.ts:79` (409 `NOT_A_DELIVERY_ORDER`) | `!== 'DELIVERY'` | `!isDeliveryLike` |
| B-7 | `rider-handover.ts:125` (409 `NOT_A_DELIVERY_ORDER`) | `!== 'DELIVERY'` | `!isDeliveryLike`; **plus** an unpaid Market Delivery → 409 `MARKET_DELIVERY_NOT_CHARGED` (`order_ids`) |
| B-8 | `pg-pos-rider-repository.ts:49` hand-over candidates | `o.order_type = 'DELIVERY'` | `pos_order_delivery_like(o.order_type) AND (o.order_type <> 'MARKET_DELIVERY' OR o.paid_at IS NOT NULL)` |
| B-9 | `receipt-sql.ts:99-100` phone and address on the receipt | `= 'DELIVERY'` | `pos_order_delivery_like(o.order_type)`; receipt also gains `order_reference` |
| B-10 | `report-store.ts:135`, `report-types.ts:25` (by order type) | literal 3-type union | `OrderType`; the R1 query already groups by `order_type` (GROUPING SETS), so the new types appear by themselves; CSV (`report-csv.ts`) unchanged code, new values |
| B-11 | `order-live.ts:15, 46` live schemas | 3-type enum | `ORDER_TYPES`; rows gain `order_reference` (and `customer_id` on the order row, 7.3) |
| B-12 | DB: `pos_order_type_fields`, `pos_order_token_by_type`, `pos_order_delivery_fields` | literals | 3.2 |
| B-13 | DB: `pos_guard_order_delivery`, `pos_guard_delivery_charge_change`, `pos_guard_rider_handover`, `pos_guard_order_customer` | `'DELIVERY'` | 3.4 |
| F-1 | `CartPanel.tsx:44` type list, `:67` colours | 3 types | 5 types (Car Service only when switched on), colours from design |
| F-2 | `CartPanel.tsx:152` pay first | `=== 'TAKEAWAY'` | `TAKEAWAY` or `CAR_SERVICE` (R-43: takeaway-like pays first); Market Delivery: 7.2 |
| F-3 | `CartPanel.tsx:158` delivery charge line | `=== 'DELIVERY'` | `isDeliveryLike` |
| F-4 | `CartPanel.tsx:422, 462, 477` details shown, address auto-add, area / charge row | `=== 'DELIVERY'` | `isDeliveryLike` |
| F-5 | `PosPage.tsx:489, 503, 505, 542` area check, address, area / charge in the body | `=== 'DELIVERY'` | `isDeliveryLike` |
| F-6 | `PosPage.tsx:574` cart title "Delivery · name" | two-way ternary | `ORDER_TYPE_LABELS[orderType]` |
| F-7 | `cart.ts:418-434` `validateCustomer` (customer required, address / area) | `=== 'DELIVERY'`, 3-type param | `OrderType` param, `isDeliveryLike`; Car Service: reference required ("Car no. likhein") |
| F-8 | `OrderDetail.tsx:107, 129, 155, 349` delivery block, rider block, "Customer collected (Done)", charge change | `=== 'DELIVERY'` | `isDeliveryLike` |
| F-9 | `OrderBoard.tsx:121` "hand to rider" button | `=== 'DELIVERY'` | `isDeliveryLike` and (not Market Delivery or PAID) |
| F-10 | `riders/HandoverDialog.tsx:63` offered orders | `=== 'DELIVERY'` | same as F-9 |
| F-11 | `kitchen-screen/messages.ts:57` ticket title | `=== 'DELIVERY'` → "Delivery 23" | label per type ("Market Delivery 23", "Car Service 23"); `ORDER_TYPE_LABELS` from the leaf |
| F-12 | `OrderHistory.tsx:16-21` tabs | All / Delivery / Takeaway | + "Market Delivery", + "Car Service" (shown when switched on or when today has such orders); filter stays exact type |
| F-13 | `pay/PayDialog.tsx:953`, `Receipts.tsx:95, 218`, `KitchenSlip.tsx:40`, `shared.tsx:24` | `=== 'DINE_IN'` | unchanged (dine-in vs. token; the new types have tokens) |

The implementer greps again (`'DELIVERY'`, `order_type`, `orderType`) on the branch head and lists any place found later in the build notes; QA checks the list is complete.

## 6. API changes (branch from `auth.branchId`; existing error style `{ code, message, details }`)

### 6.1 Order create (`POST /api/pos/orders`, `POST /api/pos/orders/pay-and-send`, every path that parses `createOrderSchema`)

- `order_type`: + `MARKET_DELIVERY`, `CAR_SERVICE`.
- `order_reference?: string | null` — `freeText(30, 'Reference')`, empty → null; any type.
- `MARKET_DELIVERY`: as `DELIVERY` (address, `delivery_area_id`, `expected_delivery_charge` required; `delivery_charge_change` allowed with `pos.delivery.charge.edit`; `customer_id` required → 422 `CUSTOMER_REQUIRED`).
- `CAR_SERVICE`: as `TAKEAWAY` (no table, address, area; customer optional) **and** `order_reference` required → 400 `VALIDATION_ERROR` (path `order_reference`, "Car Service needs the car number").
- Car Service switched off → 409 `ORDER_TYPE_OFF` (`details: { order_type: 'CAR_SERVICE' }`).
- Market Delivery customer not active / not credit-allowed → 409 `CREDIT_NOT_ALLOWED` (`customer`), the existing code, checked when the customer is read for the snapshot (before the insert).
- `POST /api/pos/orders` (send without payment) with `MARKET_DELIVERY` → 422 `MARKET_DELIVERY_CREDIT_ONLY` ("A Market Delivery order is sent with its bill on the customer's credit") (D-6).
- Pay & Send with `MARKET_DELIVERY`: the payment plan must be exactly one CREDIT part of the bill total for `customer_id` of the order → else 422 `MARKET_DELIVERY_CREDIT_ONLY`. Permissions unchanged: `pos.order.create` + `pos.payment.take` + `pos.payment.credit`. Within the limit → 201 paid; over the limit → existing 409 `CREDIT_LIMIT_EXCEEDED` (`can_request_approval`), then `credit_over_limit: 'REQUEST_APPROVAL'` → 201 with `credit_request` (APPROVAL_PENDING; kitchen has the order). All of this is the existing code path; 1.3 only adds the plan check.
- Answers: `PosOrder` and `PosOrderRow` gain `order_reference: string | null` and `customer_id: string | null` (needed by the pay-later dialog, 7.3).

### 6.2 Pay later (`POST /api/pos/orders/:id/payments`)

For a `MARKET_DELIVERY` order the plan must be one CREDIT part of the bill total for the order's customer → else 422 `MARKET_DELIVERY_CREDIT_ONLY`. Everything else as POS-3 6.5 (this is the path after a rejected request, Q-1).

### 6.3 Settings

- `PATCH /api/pos/settings` (`pos.setup`, unchanged): body `{ late_after_minutes?, car_service_enabled?: boolean }`, strict, at least one key → `{ late_after_minutes, car_service_enabled }`. Same values write nothing (no audit row), as today.
- `GET /api/pos/start`: + `car_service_enabled: boolean`.

### 6.4 Read shapes gaining `order_reference: string | null`

`PosOrder`, `PosOrderRow` (board, history, unpaid list, hand-over candidates), KDS ticket card (`order-sql.ts` `CARD_SELECT`) and its live row, `Receipt` (bill and token slip), `HistoryOrder` (1.2 customer history), the POS-5 approval order JSON only if it is built from the same row reader (no separate change).

### 6.5 Errors (new codes; `docs/reference/ERROR-CODES.md` regenerated)

422 `MARKET_DELIVERY_CREDIT_ONLY`; 409 `ORDER_TYPE_OFF`; 409 `MARKET_DELIVERY_NOT_CHARGED` (hand-over). Reused: 422 `CUSTOMER_REQUIRED`, 409 `CREDIT_NOT_ALLOWED`, `CREDIT_LIMIT_EXCEEDED`, `NOT_A_DELIVERY_ORDER`.

### 6.6 As implemented (backend, branch feat/mahir-1.3-order-types)

Error answers are the project's usual body `{ error: <CODE>, message, ...details }` (details are top-level keys).

- **Order type list** (backend `ORDER_TYPES`, `backend/src/pos/domain/order-types.ts`): `'DINE_IN' | 'TAKEAWAY' | 'DELIVERY' | 'MARKET_DELIVERY' | 'CAR_SERVICE'`. Delivery-like: `DELIVERY`, `MARKET_DELIVERY`.
- **Create body** (`POST /api/pos/orders`, `POST /api/pos/orders/pay-and-send`): + `order_reference?: string | null` — trimmed, empty / blank → `null`, at most 30 characters, no control characters (newline, tab → 400). `CAR_SERVICE` without it → 400 `VALIDATION_ERROR`, issue path `order_reference`, message "Car Service needs the car number". `CAR_SERVICE` with `delivery_address`, `pos_table_id`, `delivery_area_id`, `expected_delivery_charge` or `delivery_charge_change` → 400 (as `TAKEAWAY`). `MARKET_DELIVERY` takes exactly the `DELIVERY` fields (address, area, shown charge, optional `delivery_charge_change` with `pos.delivery.charge.edit`, `customer_id` required → 422 `CUSTOMER_REQUIRED`).
- **Order of checks for Market Delivery**: `POST /api/pos/orders` → 422 `MARKET_DELIVERY_CREDIT_ONLY` before anything is read. Pay & Send: body (400) → `CUSTOMER_REQUIRED` (422) → shift → payment plan shape / permission (400 / 403 / 409 as POS-3) → **plan check** 422 `MARKET_DELIVERY_CREDIT_ONLY` (every part CREDIT for the order's `customer_id`, at most one part) → order create: customer inactive → 409 `CUSTOMER_INACTIVE` (existing code, every type; contract said `CREDIT_NOT_ALLOWED`, the existing check runs first), customer not credit-allowed → 409 `CREDIT_NOT_ALLOWED` with `customer` (the Customers `CustomerRow`, stripped for a caller without `customer.view` as today) → bill / limit / approval exactly as POS-3 (409 `CREDIT_LIMIT_EXCEEDED` with `can_request_approval`; `credit_over_limit: 'REQUEST_APPROVAL'` → 201 with `credit_request`, `order.payment_state: 'APPROVAL_PENDING'`, `bill: null`, `receipt: null`).
- **Pay later** (`POST /api/pos/orders/:id/payments`) on a Market Delivery order: same plan check → 422 `MARKET_DELIVERY_CREDIT_ONLY` (also after a rejected request, Q-1 default); a CREDIT part of the bill total for the order's customer → 201 / 202 as POS-3.
- **Car Service off**: 409 `ORDER_TYPE_OFF`, body `{ error: 'ORDER_TYPE_OFF', message: 'Car Service is switched off for this branch', order_type: 'CAR_SERVICE' }` (also when the switch goes off between the check and the insert).
- **Hand-over** (`POST /api/pos/riders/:id/handovers`): an unpaid Market Delivery order → 409 `MARKET_DELIVERY_NOT_CHARGED` with `order_ids: string[]`; checked after `CREDIT_APPROVAL_PENDING` (a pending one still answers `CREDIT_APPROVAL_PENDING`). Paid → 201, its hand-over has `paid_before: true`, `amount_due: '0.00'`. `GET /api/pos/orders/handover-candidates` lists a Market Delivery order only when paid. Delivery charge change (`PUT /api/pos/orders/:id/delivery-charge`) works for Market Delivery as for Delivery (unpaid, no rider, nothing pending).
- **Settings**: `PATCH /api/pos/settings` (`pos.setup`) body `{ late_after_minutes?: 1…240, car_service_enabled?: boolean }`, strict, at least one key (`{}` → 400) → 200 `{ late_after_minutes: number, car_service_enabled: boolean }`. Audit `pos_order_audit` SETTING / UPDATE with only the changed keys in `before_data` / `after_data`; same values → no write, no audit. `GET /api/pos/start` + `car_service_enabled: boolean` (no setting row → `false`).
- **Shapes gaining fields** (all `string | null`): `PosOrderRow` (board, history, unpaid list, hand-over candidates, day-close blockers, the POS_ORDER live row) + `order_reference`, + `customer_id`; `PosOrder` (detail and every create / pay answer) the same two; `KdsTicket` (board, ticket, KDS_TICKET live row) + `order_reference`; `Receipt` (RECEIPT and UNPAID_BILL) + `order_reference`; `HistoryOrder` (customer history) + `order_reference`. `Receipt.customer_phone` / `delivery_address` are now also filled for Market Delivery. The POS-5 approval request `order` JSON is unchanged (its own reader).
- **Day report**: `sales.by_order_type[].order_type` is the five-type union; rows appear for each type that has orders; CSV `sales` rows `ORDER_TYPE,MARKET_DELIVERY,MARKET_DELIVERY,…` / `ORDER_TYPE,CAR_SERVICE,CAR_SERVICE,…` (labels are the frontend's).
- **Build notes** (grep of `'DELIVERY'`, `order_type` on the branch head, backend): every place of section 5 B-1 … B-13 changed through `isDeliveryLike` / `pos_order_delivery_like`; no other backend place compares order types. The plan check is `assertMarketDeliveryPlan` (one helper, called by Pay & Send before the order insert and by pay later); the database backstops are `pos_guard_market_delivery_credit` and `pos_check_market_delivery_sent`. No new lock: the Market Delivery customer check reads the row the order already holds `FOR UPDATE` (after the day row); the new triggers only read.

## 7. Credit flow of a Market Delivery order (existing functions only)

### 7.1 Server

`pay-and-send.ts` steps (POS-3 2.4) unchanged except one call: after the body is parsed and before the order insert, `assertMarketDeliveryPlan(order_type, customer_id, payment.parts)` (domain helper, pure: one part, kind CREDIT, amount = the bill total computed in step 5, `customer_id` = the order's). Then the existing step (6) locks the customer (`lockCustomer` / the 1.2 order lock, same order), checks `credit_allowed`, balance + part ≤ limit, or writes the approval request (6b); step (7) writes bill, the CREDIT payment, the ledger CHARGE and `paid_at`. Pay later calls the same helper with the order's stored type and customer. No new credit function, no new limit, no new approval.

### 7.2 Counter

- Choosing Market Delivery shows the purple note "Market Delivery: sirf udhaar (credit) wale customer; bill unke khate mein jayega".
- After a customer is picked, the Counter reads the existing `GET /api/pos/customers/:id` (`customer.view`) and shows "Udhaar: available Rs X" or, when not credit-allowed, "Yeh customer udhaar wala nahi" and the send button stays disabled (the 1.2 `CounterCustomer` shape stays without credit fields).
- One send button: **"Send (udhaar)"**. It opens the Pay dialog in credit-only mode (7.3); "Send to kitchen" (unpaid) is not offered.

### 7.3 Pay dialog credit-only mode (`PayDialog.tsx`, a prop, not a new dialog)

`creditOnly: { customer: CustomerRow }` fixes the plan to one CREDIT part of the total for that customer; no part can be added or changed; the over-limit panel offers **Ask for approval** and **Cancel** (not "Pay by cash / card instead"); the waiting panel offers **Withdraw request** (not cash / card). Used by Pay & Send from the Counter and by "Pay" on an unpaid Market Delivery order (order detail), with the customer read by `customer_id`.

### 7.4 After the bill

The order shows PAID (as any credit-paid order). The rider hand-over records `paid_before = true`, so the rider owes nothing for it at the receipt; the delivery charge is in the bill on the customer's ledger. Refunds and cancellations follow the existing POS-5 rules (PKQ-90) — a CREDIT part is refunded the existing way.

## 8. Car Service, Reference and setting (frontend)

1. Order type select: Takeaway (green), Dine-in (orange), Delivery (red), Market Delivery (purple `#7c4dd8`), Car Service (teal `#0f8fa8`, only when `car_service_enabled`); new tokens `--itp-pos-type-market`, `--itp-pos-type-car` in `index.css` (light and dark readable, white text).
2. Reference box (half width, under the customer details, as the design): placeholder "Reference / Token / Car no."; for Car Service "Car no. (zaroori), maslan LEA-1234" with the accent border; empty Car no. blocks send with "Car no. likhein".
3. Shown: KDS ticket card (a line under the title, bold for Car Service), printed kitchen slip, token slip, receipt (a "Ref:" line; "Car no.:" for Car Service), order board row, history row and order detail.
4. Switched off while a Car Service cart is open: the next send gets 409 `ORDER_TYPE_OFF`; the Counter says "Car Service band hai" and switches the cart to Takeaway, keeping the lines.
5. Setting: `setup/PlacesPages.tsx` (POS setup, `pos.setup`) gets a small "Order types" card with the switch "Car Service" (off by default) — saved with `PATCH /api/pos/settings`.

## 9. Must / Must not / Done when

Must: everything in sections 3–8; reuse `pos_setting` + `PATCH /api/pos/settings`, the existing Pay & Send / pay later / credit request / ledger code, the existing PayDialog and Customers read; one helper per side (4); every place of section 5 changed through the helper.

Must not: a new credit rule, limit, approval or permission; any cash, card or online part on a Market Delivery bill; sending a Market Delivery order unpaid; a third-party company table or commission; copying the delivery logic into a second path for Market Delivery; editing the reference after send; backfilling or rewriting old orders; replacing `pos_guard_order()`; hard delete; a new dependency.

Done when:
- Migration proven on a disposable PostgreSQL database (never `erp_local`): fresh run; re-run is a no-op; upgrade from 202612230010 with existing Dine-in, Takeaway and Delivery orders (paid, unpaid, with a rider, with a pending credit request) — they stay valid and can still be paid, handed over, received, bumped and day-closed; grants apply with `runtime-grants.sql`; down works without 1.3 data and refuses with it.
- Backend typecheck, lint and **all** tests pass; frontend typecheck, lint, all unit tests and build pass on Node 24.
- New tests (section 10) pass; existing tests changed only where a literal type list is now the shared one.
- Screenshots 1366×768 light and dark: Market Delivery cart with the note and "Send (udhaar)", credit-only Pay dialog (within limit, over limit), Car Service cart with Car no., KDS ticket with reference, receipt with reference, day report by order type with the new lines (Master checks).
- QA PASS and Security PASS on the exact commit, by **two separate reviewers** (money).

## 10. Test list

DB / migration: each new constraint (unknown type refused; Car Service with address / table / area refused, without reference refused; Market Delivery without address / area / customer refused; reference 31 chars, leading space, newline refused); old rows valid after upgrade; Car Service insert with setting off / no row refused, on accepted; reference update refused; Market Delivery customer not credit-allowed refused; Market Delivery payment CASH / CARD / ONLINE part refused; CREDIT part for another customer refused; credit request with two parts or another customer refused; Market Delivery order committed without bill or pending request refused (deferred); with a pending request accepted; hand-over of an unpaid Market Delivery refused, of a paid one accepted with `paid_before`; Market Delivery delivery-charge change while unpaid (after a rejection) accepted, while pending refused; Takeaway / Delivery behaviour unchanged (existing DB tests green); runtime role cannot update `order_reference`, can update `car_service_enabled`; down refuses with a Market Delivery order, a reference or the switch on.
API: Market Delivery via Pay & Send within the limit (bill, CREDIT payment, ledger CHARGE, receipt with phone and address); over the limit → 409, then REQUEST_APPROVAL → pending, kitchen tickets exist, hand-over refused (pending), approve → paid → hand-over accepted with rider owing 0 for it; reject → unpaid, pay later with cash → 422 `MARKET_DELIVERY_CREDIT_ONLY`, pay later credit → paid; plain send → 422; customer without credit → 409 `CREDIT_NOT_ALLOWED`; no customer → 422 `CUSTOMER_REQUIRED`; Car Service off → 409 `ORDER_TYPE_OFF`, on → 201 with token and reference; Car Service without reference → 400; reference on Takeaway / Dine-in / Delivery accepted and returned on order, board row, KDS card, receipt, history; settings PATCH by Manager (accepted, audit row), by Cashier (403), same value (no audit row); start carries the switch; day report by order type lists Market Delivery and Car Service with their totals and CSV rows; hand-over candidates exclude unpaid Market Delivery.
Frontend: type select shows Car Service only when on; colours; Market Delivery note; non-credit customer disables "Send (udhaar)"; credit-only Pay dialog has no cash / card and no "pay otherwise" on over-limit and waiting panels; Car no. required message; reference shown on board, history, detail, KDS card, kitchen slip, token slip, receipt; hand-over button hidden for unpaid Market Delivery; delivery area / charge / address behave for Market Delivery as for Delivery; history tabs; settings switch saves; `isDeliveryLike` unit test; kitchen labels.

## 11. Open questions (for the Master → owner)

- **Q-1 (not blocking; default built).** If an over-limit credit request for a Market Delivery order is **rejected**, PKQ-35 today lets the cashier take cash or card instead. For Market Delivery that would bring cash into an order the owner said goes "unke khate mein". **Default (Master, safer for money):** no cash / card on a Market Delivery bill, ever; after a rejection the order stays unpaid and is settled by asking again (e.g. after an Owner / Manager raises the customer's limit on the Customers screen, the existing way) or cancelled with the existing cancel flow (POS-5). Option to ask: "Manzoori na mile to cash / card le sakte hain?" — (a) Nahi, sirf udhaar ya order cancel (default); (b) Haan, PKQ-35 jaisa. Choosing (b) later removes the CASH / CARD refusal for rejected orders only (one trigger condition and the dialog mode).

Defaults recorded here, not questions: Car Service default OFF (D-8); reference 30 characters, fixed at send (D-9); Market Delivery and Car Service get the day's token (D-10); Car Service pays first like Takeaway (F-2).

## 12. Risks

- `pos_guard_rider_handover()` is a long function replaced in full for a one-line change; the implementer copies the **current** body (202612200010 Up part) and the review diffs it against that source line by line.
- The four constraints are re-validated on the whole `pos_order` table during the migration (short ACCESS EXCLUSIVE lock; service stopped).
- A Market Delivery customer whose credit is switched off after the order keeps that order (the rule is checked at insert and at payment, as POS-3 does).
- A 100 % discounted Market Delivery bill (total 0): it follows whatever the existing zero-total bill path does (no payment part = no cash); QA checks it.
- Mahir's packing lines by order type and type-wise lists / KDS tabs come in Phases 5 and 2; until then the new types appear only in the places of section 5 and 8.
