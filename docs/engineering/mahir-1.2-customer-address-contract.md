# Mahir parity slice 1.2 — Customer record and address book

Status: **Design (Architect), for the owner's look before code** (parity rule: "a design the owner sees before code"). Open questions Q-1 and Q-2 (section 10) go to the owner through OWNER-QUESTIONS.md; the parts they touch are marked.
Authority: owner decision 2026-12-17 (Mahir A-to-Z parity, ERP-ROADMAP section 4a, Phase 1 slice 1.2); PKQ-44 (search, address book, last orders + "Dobara order", note / blacklist red mark, not-found opens the add popup; DEFAULTS: every delivery order linked to a customer, last 3 orders, repeat at today's prices as a new order, blacklist warns and never blocks); PKQ-45 (takeaway: optional customer, quick add); PKQ-47 (loyalty, allergy note, full history: later, Phase 9 / CRM-1, **not** here); PKQ-93 + [ADR-0026](../decisions/ADR-0026-branch-on-new-tables.md) (branch on new tables); approved Counter design `docs/design/pos-counter-v2-design.dc.html` (customer "+" big form, address select + "+ address" popup, history popup, red note / blacklist badge, FIRST ORDER / LAST ORDER / NO OF ORDERS row); owner "code duplectae na krna"; ADR-0021 (speed).
Module: POS (customers, Counter). Builds on POS-3 customers (`pos_customer`, 202612140010), POS-2 orders (`pos_order`, 202612130010), POS-4 delivery areas (`pos_delivery_area`, 202612150010) and slice 1.1 (Counter layout).
Screen list: [docs/requirements/mahir-parity/1.2-customer-address-book.md](../requirements/mahir-parity/1.2-customer-address-book.md).
Reviewer: **QA and Security separately** (customer credit lives on the same table and screen; treated as money-related, AGENTS.md gate 4).

## 1. Scope (allowed files)

Backend:
- `backend/migrations/202612230010_pos_customer_address_book.sql` (new; highest today is 202612220010).
- `backend/scripts/runtime-grants.sql` (POS-3 customer block and a new 1.2 block).
- `backend/src/pos/domain/pay-schemas.ts`, `pay-types.ts` (customer schemas and types extended), `order-schemas.ts` (`customer_id`).
- `backend/src/pos/application/customer-service.ts`, `payment-repository.ts`, `order-service.ts` / `order-repository.ts` only where `customer_id` passes through.
- `backend/src/pos/persistence/customer-store.ts` (extend; one shared search WHERE builder for the list and the lookup), a new `customer-address-store.ts` if `customer-store.ts` grows past readability, `order-write.ts` / `pay-and-send.ts` only for the `customer_id` insert, `pg-pos-payment-repository.ts`, `money-audit.ts` (entity type only).
- `backend/src/pos/api/register-pos-payments.ts` (customer routes live here).
- Their tests under `backend/test/` (or the existing POS test folder).

Frontend:
- `frontend/src/features/pos/api.ts`, `types.ts`.
- `frontend/src/features/pos/order/CartPanel.tsx`, `PosPage.tsx`, `cart.ts`, `send-utils.ts`, `shared.tsx`, and new `order/CustomerQuickAdd.tsx`, `order/AddressPopup.tsx`, `order/CustomerHistory.tsx`, `order/repeat-order.ts`.
- `frontend/src/features/pos/pay/CustomersPage.tsx` (show and edit the new profile fields and addresses; credit fields unchanged), `pay/CustomerPicker.tsx` only if its search is reused.
- `frontend/src/features/pos/menu-cache.ts` read-only use (no change expected).
- Their tests in `frontend/src/features/pos/__tests__/`.

Excluded: credit rules, ledger, collections, credit approvals, payment / bill / discount / cancel / refund / shift / rider logic, delivery charge logic, permissions catalog (`identity/domain/permissions.ts`) — unless Q-1 is answered "new permission", caller ID (CID-1, own approval), loyalty / allergy / full CRM (PKQ-47, Phase 9), blacklist list screen and "assign rider & area" (slice 1.11), WhatsApp.

## 2. Migration outline (`202612230010_pos_customer_address_book.sql`)

All additive. No existing row is rewritten. Down refuses when 1.2 data exists.

### 2.1 `pos_customer` new columns (all optional or defaulted, so existing rows stay valid)

| Column | Type / check |
|---|---|
| `customer_type` | `text NOT NULL DEFAULT 'INDIVIDUAL' CHECK (customer_type IN ('INDIVIDUAL','BUSINESS'))` |
| `alt_phone` | `text CHECK (alt_phone IS NULL OR alt_phone ~ '^[+]?[0-9][0-9 -]{5,18}[0-9]$')` (same pattern as `phone`) |
| `alt_phone_key` | `text GENERATED ALWAYS AS (pos_phone_key(alt_phone)) STORED` (not unique: a family may share a number) |
| `landline` | same pattern as `phone` |
| `email` | `text CHECK (email IS NULL OR (char_length(email) BETWEEN 3 AND 120 AND email = btrim(email) AND email ~ '^[^@\s]+@[^@\s]+$'))` |
| `date_of_birth` | `date CHECK (date_of_birth IS NULL OR date_of_birth >= DATE '1900-01-01')` (not-in-future checked by the API; a CHECK with `current_date` is not used) |
| `city` | `text CHECK (city IS NULL OR (char_length(city) BETWEEN 1 AND 60 AND city = btrim(city)))` |
| `ntn` | `text CHECK (ntn IS NULL OR ntn ~ '^[0-9A-Za-z-]{1,20}$')` |
| `blacklisted` | `boolean NOT NULL DEFAULT false` |

`note` already exists (1–200 chars) and is the customer note shown in red with the blacklist (PKQ-44). Credit columns are untouched. Existing triggers stay: `pos_customer_guard` (`pos_guard_money_master`: id, branch, creator, creation fixed; `updated_at` stamped), no delete, no truncate. New index: `pos_customer_alt_phone_idx ON pos_customer (branch_id, alt_phone_key) WHERE alt_phone_key IS NOT NULL`.

### 2.2 `pos_customer_address` (first table under ADR-0026)

```
id uuid PRIMARY KEY,
branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
customer_id uuid NOT NULL,
label text NOT NULL CHECK (label IN ('GHAR','DAFTAR','DOOSRA')),
address_text text NOT NULL CHECK (char_length(address_text) BETWEEN 1 AND 200 AND address_text = btrim(address_text)),
landmark text CHECK (landmark IS NULL OR (char_length(landmark) BETWEEN 1 AND 80 AND landmark = btrim(landmark))),
delivery_area_id uuid,
active boolean NOT NULL DEFAULT true,
created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
updated_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
CONSTRAINT pos_customer_address_id_branch_unique UNIQUE (id, branch_id),
CONSTRAINT pos_customer_address_customer FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT,
CONSTRAINT pos_customer_address_area FOREIGN KEY (delivery_area_id, branch_id) REFERENCES pos_delivery_area (id, branch_id) ON DELETE RESTRICT
```
- Lengths: text 200 + " (" + landmark 80 + ")" stays within the 300 of `pos_order.delivery_address`, so the snapshot always fits.
- Indexes: `pos_customer_address_list_idx (customer_id, created_at, id) WHERE active`; `pos_customer_address_same_unique UNIQUE (customer_id, lower(address_text)) WHERE active` (a double tap cannot create the same address twice; 409 `DUPLICATE_ADDRESS`).
- Triggers: a guard function `pos_guard_customer_address()` BEFORE UPDATE (id, branch, customer, creator, creation fixed; `updated_at` stamped; same shape as `pos_guard_money_master`, which may be extended with a `TG_TABLE_NAME = 'pos_customer_address'` branch instead of a copy — implementer's choice, no duplicate logic); BEFORE INSERT OR UPDATE OF `delivery_area_id`: the area must be active when set or changed; no delete, no truncate (`pos_reject_mutation`). Removing an address = `active = false`.
- "First address" = oldest active address (`ORDER BY created_at, id`).
- Area is optional, as on today's delivery order (`pos_order.delivery_area_id` may be NULL).

### 2.3 `pos_order.customer_id`

- `ADD COLUMN customer_id uuid`, `ADD CONSTRAINT pos_order_customer FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT`, `ADD CONSTRAINT pos_order_customer_type CHECK (order_type <> 'DINE_IN' OR customer_id IS NULL)` (valid for every existing row: all NULL).
- Index `pos_order_customer_idx ON pos_order (customer_id, created_at DESC, id DESC) WHERE customer_id IS NOT NULL` (history and stats).
- New trigger `pos_order_customer_guard` BEFORE INSERT OR UPDATE OF `customer_id` (a separate function; the many-times-replaced `pos_guard_order()` is **not** replaced again):
  - INSERT: `DELIVERY` needs `customer_id` (PKQ-44 default). The customer must be active; `customer_name` / `customer_phone` must equal the customer's `name` / `phone` (the snapshot is the record of that moment). A blacklisted customer is allowed (warns, never blocks).
  - UPDATE: `customer_id` never changes.
  - Old delivery orders without a customer stay valid: the rule is a trigger on INSERT, not a CHECK (a CHECK, even NOT VALID, would refuse later `paid_at` / `live_version` updates of those old rows).
- Snapshot columns (`customer_name`, `customer_phone`, `delivery_address`, `delivery_area_id`) stay exactly as today.

### 2.4 Audit

`pos_money_audit`: add entity type `CUSTOMER_ADDRESS` (actions `CREATE`, `UPDATE`) to `pos_money_audit_entity_type_check` and `pos_money_audit_action` (drop / re-add, as 202612150010 did). Customer create / update keep entity `CUSTOMER`; `after_data` now also carries the new profile fields.

### 2.5 Runtime grants (`backend/scripts/runtime-grants.sql`)

- Extend the POS-3 line: `INSERT (id, branch_id, name, phone, credit_allowed, credit_limit, note, active, created_by, customer_type, alt_phone, landline, email, date_of_birth, city, ntn, blacklisted)`, `UPDATE (name, phone, credit_allowed, credit_limit, note, active, updated_by, customer_type, alt_phone, landline, email, date_of_birth, city, ntn, blacklisted) ON pos_customer`. `alt_phone_key` is generated (no grant).
- New: `GRANT SELECT, INSERT (id, branch_id, customer_id, label, address_text, landmark, delivery_area_id, created_by), UPDATE (label, address_text, landmark, delivery_area_id, active, updated_by) ON pos_customer_address`. No DELETE / TRUNCATE.
- `pos_order` INSERT list gains `customer_id`; no UPDATE grant on it.

### 2.6 Down migration

Refuses (RAISE) when any `pos_customer_address` row exists, any `pos_order.customer_id IS NOT NULL`, any `pos_customer` has a non-default new column (`customer_type <> 'INDIVIDUAL'`, `blacklisted`, or any new optional column set), or any `pos_money_audit` row has entity `CUSTOMER_ADDRESS`. Otherwise drops the trigger, function, index, constraints, table and columns, and restores the audit checks. History is never deleted by the down.

## 3. API (all under the existing customer routes in `register-pos-payments.ts`; branch from `auth.branchId`; another branch's id = 404)

| # | Method and path | Permission | Request | Answer |
|---|---|---|---|---|
| A1 | `GET /api/pos/customers/lookup?q=&limit=` | `customer.view` | `q` 2–60 chars; `limit` 1–10, default 8 | `{ items: CounterCustomer[] }` |
| A2 | `POST /api/pos/customers/counter` | `pos.order.create` + `customer.view` (**Q-1**) | profile (4) + optional `address` (5) | 201 `CounterCustomer` |
| A3 | `GET /api/pos/customers/:id/addresses` | `customer.view` | — | `{ items: Address[] }` active, first address first |
| A4 | `POST /api/pos/customers/:id/addresses` | `pos.order.create` + `customer.view` (**Q-1**) | address (5) | 201 `Address` |
| A5 | `PATCH /api/pos/customers/:id/addresses/:addressId` | `customer.credit.manage` (Customers screen; existing "add and edit customers") | any of label, address_text, landmark, delivery_area_id, active | `Address` |
| A6 | `GET /api/pos/customers/:id/history` | `customer.view` + `pos.order.view` | — | `{ stats, last_orders: HistoryOrder[] }` (max 3) |
| A7 | `PATCH /api/pos/customers/:id` (existing) | `customer.credit.manage` (unchanged) | existing fields + the new profile fields | `CustomerRow` (extended) |
| A8 | `POST /api/pos/customers` (existing) | `customer.credit.manage` (unchanged) | existing fields + the new profile fields | unchanged shape, extended |
| A9 | Order create (`createOrderSchema`: `POST /api/pos/orders` and every path that parses it, incl. Pay & Send) | unchanged | + `customer_id` (optional; required for `DELIVERY`; forbidden for `DINE_IN`). With `customer_id`, `customer_name` / `customer_phone` are omitted and the server copies them from the customer | unchanged |

Shapes:
- `CounterCustomer` = `id, name, phone, customer_type, alt_phone, landline, email, date_of_birth, city, ntn, note, blacklisted, active, addresses: Address[]` (active only), `stats: { first_order_at, last_order_at, order_count }`. **No credit fields** (the Counter never sees or sets credit through these routes; the Pay dialog keeps using the existing credit lookup).
- `Address` = `id, label, address_text, landmark, delivery_area_id, delivery_area_name, delivery_area_active, active, created_at`.
- `HistoryOrder` = `order_id, order_number, created_at, order_type, items_total, cancelled_whole (bool), lines: [{ line_kind, menu_item_id, menu_item_size_id, deal_part_id, parent_line_id, item_name, size_name, quantity, unit_price, addons: [{ addon_id, name, unit_price }], instruction }]`.
- `stats`: from `pos_order` where `customer_id` = the customer: first and last `created_at`, count. Orders cancelled whole (a `pos_cancellation` with scope `ORDER`) are **not** counted and are marked `cancelled_whole` in the list [DEFAULT, Master; listed in Q-3 for confirmation, not blocking].
- A1 matching (shared WHERE builder with the existing `listCustomers`, no copy): digits → `phone_key` or `alt_phone_key` prefix / suffix as today; otherwise name `ILIKE`; active customers only; order by exact phone match first, then name.

Errors (existing style `{ code, message, details }`): 400 `VALIDATION_ERROR`; 403 `FORBIDDEN`; 404 `CUSTOMER_NOT_FOUND`, `ADDRESS_NOT_FOUND`; 409 `DUPLICATE_CUSTOMER_PHONE` (details carry the existing customer, so the Counter picks it instead), `DUPLICATE_ADDRESS`, `CUSTOMER_INACTIVE` (order or address for an inactive customer), `DELIVERY_AREA_INACTIVE`; 422 on order create `CUSTOMER_REQUIRED` (delivery without `customer_id`).

"Dobara order" has **no** endpoint: the frontend builds a new cart from A6 lines with today's menu (menu cache, existing pricing helpers in `cart.ts`), marks lines whose today's price ≠ old `unit_price` (or add-on price), and leaves out items, sizes, add-ons or deal parts no longer on sale with a visible notice. The cart is then sent through the normal order flow (new order, new prices). No price logic is copied.

### 3.1 As implemented (backend, branch feat/mahir-1.2-customer-address)

Shapes are as in the table above, with these exact details and differences:
- `HistoryOrder.lines[]` also carries **`line_id`** (the line's id), so `parent_line_id` of a deal part can be matched to its deal line. Lines are every line of every batch in `batch_no, line_no` order, including lines cancelled later (no status field); add-ons in their sort order. `unit_price` and add-on `unit_price` are the prices of that order (decimal strings).
- `Address.delivery_area_name` / `delivery_area_active` are `null` when the address has no area. `created_at` is an ISO UTC string. `date_of_birth` is `YYYY-MM-DD`.
- `stats`: orders cancelled whole are left out of **all three** figures (first, last, count); `order_count` is a number; `first_order_at` / `last_order_at` are `null` with no orders.
- A1 `GET /api/pos/customers/lookup?q=&limit=`: the query is strict (an unknown key is 400); `limit` is digits only. The same search WHERE builder now also serves `GET /api/pos/customers` (Customers screen), so that list also matches the alternate phone.
- A2 `POST /api/pos/customers/counter`: body `{ name, phone, customer_type?, alt_phone?, landline?, email?, date_of_birth?, city?, ntn?, note?, blacklisted?, address?: { label, address_text, landmark?, delivery_area_id? } }`; an empty optional text is stored as `null`. The customer is saved with `credit_allowed = false`, `credit_limit = 0`. 409 `DUPLICATE_CUSTOMER_PHONE` carries `customer` as a **CounterCustomer** (no credit fields). A failing first address (unknown area 404 `DELIVERY_AREA_NOT_FOUND`, inactive area 409 `DELIVERY_AREA_INACTIVE`) rolls the whole add back.
- A4 / A5: unknown or another branch's area 404 `DELIVERY_AREA_NOT_FOUND`; 409 `ADDRESS_LIMIT` details `{ max: 20 }`. A5 body `{ label?, address_text?, landmark? (null clears), delivery_area_id? (null clears), active? }`, at least one field; same values write nothing (no audit row); reactivating checks the duplicate text and the cap. A malformed address id is 404 `ADDRESS_NOT_FOUND`.
- A7 / A8: the profile fields are optional on both; on PATCH `null` clears an optional field. The CUSTOMER audit `after_data` (CREATE) and the changed-key before / after (UPDATE) include the profile fields.
- A9: with `customer_id`, sending `customer_name` or `customer_phone` is 400 `VALIDATION_ERROR` (the server copies them). A delivery order still needs `delivery_address` (400). The 422 `CUSTOMER_REQUIRED` comes after the body validation. Unknown or another branch's customer 404 `CUSTOMER_NOT_FOUND`; inactive 409 `CUSTOMER_INACTIVE`; blacklisted allowed. The order answer is unchanged (it does not carry `customer_id`); the order audit `after_data` carries `customer_id` when set.
- Permissions exactly as section 5; the Q-1 pair is the one constant `COUNTER_CUSTOMER_ADD` in `backend/src/pos/application/customer-service.ts`.
- Migration: the address guard reuses `pos_guard_master_update('customer_id', 'created_by')` (no copy); only `pos_money_audit_entity_type_check` is widened, because the existing `ELSE action IN ('CREATE', 'UPDATE')` branch of `pos_money_audit_action` already covers `CUSTOMER_ADDRESS`.

## 4. Validation limits (API; DB checks in 2 are the last guard)

Name 1–60 (existing `customerName`, required); mobile required (existing `phoneText`); `customer_type` enum, default INDIVIDUAL; `alt_phone`, `landline` = `phoneText`, optional; `email` 3–120 with one `@`; `date_of_birth` ISO date, 1900-01-01 … today; `city` 1–60; `ntn` 1–20 of `[0-9A-Za-z-]`; `note` existing `optionalNote(3, 200)`; `blacklisted` boolean, default false. A2 / A4 schemas are `.strict()` and have **no** `credit_allowed` / `credit_limit` / `active` (unknown key → 400). Address: `label` enum, `address_text` 1–200 (required), `landmark` 1–80 optional, `delivery_area_id` optional uuid of an active area. Max 20 active addresses per customer (technical cap, 409 `ADDRESS_LIMIT`; not a business rule).

## 5. Permissions (reuse; no new code)

- Search, addresses list, history: `customer.view` (Cashier has it, POS-3); history also `pos.order.view`.
- Create from the Counter and add an address from the Counter: `pos.order.create` + `customer.view` — **Q-1** (today "add customers" sits in `customer.credit.manage`, which a Cashier does not have).
- Edit profile, blacklist on / off later, edit or deactivate an address, and everything credit: `customer.credit.manage` on the Customers screen (unchanged meaning).
- If the owner prefers a separate right for Counter add (Q-1 b), a new code `customer.counter.add` is added to the catalog and the Cashier start set; not before the answer.

## 6. Frontend behaviour (design artifact)

1. Customer box in the Cart top row: typing phone or name calls A1 (debounce 250 ms, last answer wins). Picking fills name, phone, the first address text (+ landmark) and its area; area charge as today.
2. Nothing found → the add popup opens at once (PKQ-44) with the typed phone or name pre-filled; big form: Individual / Business, name + mobile required, optional fields of 4, note, blacklist; optional first address. "+" also opens it. 409 duplicate phone → the existing customer is picked.
3. Address select lists the customer's active addresses (label + text); "+ address" opens the address popup (A4); the new address is selected.
4. Red badge when `blacklisted` or a `note` exists (note text on hover / tap). It never blocks sending.
5. FIRST ORDER / LAST ORDER / NO OF ORDERS row from `stats`; history button opens the popup (A6): stats, last 3 orders, "Dobara order" per order (section 3).
6. Delivery cannot be sent without a picked customer (the Counter says "Customer chunein ya add karein"). Takeaway: customer optional. Dine-in: no customer (as today).
7. Customers screen: the new profile fields and the addresses list (edit / deactivate) for `customer.credit.manage`; credit block unchanged.

## 7. Speed and live (ADR-0021)

- A1 answer under 200 ms (95 %) on the restaurant server; from key press to list on screen under 1 s. Indexes: `pos_customer_phone_unique`, `pos_customer_alt_phone_idx`, `pos_customer_name_idx`, `pos_customer_address_list_idx`, `pos_order_customer_idx`; stats are one aggregate per shown customer (≤ 10).
- Saves update only the affected row (no screen reload). No new live event: search always asks the server, so another counter's new customer is found on the next search.

## 8. Must / Must not / Done when

Must: everything in sections 2–7; reuse `pos_customer`, `createCustomer` / `updateCustomer` paths, `pos_phone_key`, the existing search code and money audit (extend, never copy); orders keep the snapshot; every new delivery order carries `customer_id`.

Must not: a second customer table; credit set or shown through the Counter routes; any change to credit, ledger, payment, bill, discount, cancel, refund, shift, rider or delivery-charge rules; blocking a blacklisted customer; backfilling `customer_id` on old orders (a history rewrite, guardrail 7 — see Q-2); hard delete of customers, addresses or orders; a new dependency; a new permission code before Q-1 is answered.

Done when:
- Migration proven on a disposable PostgreSQL database (never `erp_local`): fresh run; re-run is a no-op; upgrade from 202612220010 with existing customers and delivery orders (they stay valid and can still be paid / bumped); grants apply with `runtime-grants.sql`; down works on an empty 1.2 and refuses with 1.2 data.
- Backend typecheck, lint and **all** tests pass; frontend typecheck, lint, all unit tests and build pass on Node 24.
- New tests (section 9) pass; existing POS tests changed only where the delivery order now needs a customer.
- Screenshots 1366×768 light and dark of: search list, add popup, address popup, history popup, red badge (Master checks).
- QA PASS and Security PASS on the exact commit, by two separate reviewers.

## 9. Test list

DB / migration: new columns' checks (bad phone, email, NTN, DOB < 1900); address FK to another branch's customer or area refused; inactive area refused; address delete / truncate refused; customer delete still refused; guard refuses change of address `customer_id` / `branch_id`; duplicate active address refused, same text allowed after deactivation; `pos_order.customer_id` refused for DINE_IN; DELIVERY insert without customer refused; snapshot name / phone mismatch refused; inactive customer refused; blacklisted allowed; `customer_id` update refused; old delivery order without customer still accepts `paid_at` and `live_version` updates; runtime role cannot DELETE / update `branch_id` / write `alt_phone_key`; down refuses with data.
API: A1 by phone (with +92 / 0092 / spaces), by alternate phone, by name, inactive hidden, other branch hidden, limit ≤ 10, no credit fields in the answer; A2 with and without address, credit keys refused (400), duplicate phone → 409 with existing customer, Cashier allowed / user without `pos.order.create` 403, audit row written; A4 add, limit, inactive customer 409; A5 needs `customer.credit.manage`, deactivate, audit row; A6 stats and last 3 order, whole-cancelled excluded from count, other branch 404; A7 / A8 new fields, credit behaviour unchanged (existing tests green); A9 delivery without `customer_id` 422, dine-in with it 400, name / phone copied from the record.
Frontend: search → pick fills address and area; not found → popup opens with typed value; create → selected; duplicate → existing picked; "+ address" adds and selects; address switch changes area and charge; red badge for blacklist and note, Send still enabled; stats row; history popup; "Dobara order" builds a new cart at today's prices, marks changed lines, skips missing items with notice; delivery send blocked without customer; Counter form has no credit fields; Customers screen shows the new fields.

## 10. Open questions (for the Master → owner)

- **Q-1 — ANSWERED 2026-12-17 (PKQ-102): option (a), "Haan, cashier bhi add kare".** (permission, blocks A2 / A4 permission only) Who may add a customer and an address from the Counter? Today "Add customers" is part of `customer.credit.manage` (Owner, Manager; not Cashier). PKQ-44 asks for the add popup at the Counter, where the Cashier works. Options: (a) whoever may take orders (`pos.order.create`) and see customers (`customer.view`) — no credit, no editing of existing customers (Recommended, no new right); (b) a new separate right given to the Cashier by default.
- **Q-2 (history of old orders, not blocking).** Orders taken before 1.2 have no customer link, so FIRST / LAST / NO OF ORDERS and "Dobara order" start from 1.2. Linking old orders by phone would rewrite order history and needs the owner's explicit approval with a recovery plan (guardrail 7). Default: no backfill.
- **Q-3 (confirmation, not blocking).** NO OF ORDERS leaves out orders cancelled whole [DEFAULT, Master].

## 11. Risks

- Existing Counter tests that send a delivery order with typed name / phone will fail until they pick or create a customer (expected; update only those).
- Two customers may share an `alt_phone`; A1 then lists both (intended).
- Roadmap 1.11 also names "blacklist customer, delivery addresses": 1.2 delivers the flag, badge and address book; 1.11 keeps the top-bar list screens and rider / area assignment.
