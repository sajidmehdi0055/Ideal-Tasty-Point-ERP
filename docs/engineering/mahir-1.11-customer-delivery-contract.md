# Mahir parity slice 1.11 — Blacklist customer, customer addresses, rider and area

Status: **Design (Architect), for the owner's look before code** (parity rule: "a design the owner sees before code"). Four owner questions are **PENDING** (asked 2026-12-19): **PKQ-62, PKQ-150, PKQ-151, PKQ-152**. This contract is built to the **Recommended** option of each (PKQ-62 (b), PKQ-150 (b), PKQ-151 (b), PKQ-152 (a)); every row that depends on one is marked **PENDING PKQ-xxx**, and section 11 says what changes if the owner answers otherwise. Under PKQ-103 the build may start; **a part that depends on a PENDING answer is not merged until the answer is in** (AGENTS.md merge gate 1). Section 3.3 splits the build so the parts that need no answer can merge first.
Authority: owner decision 2026-12-17 (Mahir A-to-Z parity, ERP-ROADMAP section 4a, Phase 1 slice 1.11, last slice of Phase 1); the owner-approved Counter design artifact (Main.dc.html: in the Register toolbar, after **Register Detail**, three buttons **Blacklist**, **Customer addresses**, **Rider aur area**; dialogs `dBl`, `dAddr`, `dRider`). Owner answers in force: PKQ-44 (address book, blacklist red mark), PKQ-102 (Cashier adds customer and address from the Counter, `COUNTER_CUSTOMER_ADD`), PKQ-39 (Owner / Manager keep riders; the cashier picks the rider at hand-over), PKQ-09b (charge by area; the order keeps the area's charge of its moment), PKQ-40 (return time per area), PKQ-41 (cashier changes / removes one order's charge with a reason, recorded), PKQ-31 (hand over not-Ready with a confirmation), PKQ-98 / PKQ-104 / PKQ-113 (Market Delivery: credit-allowed customer, may be sent unpaid), PKQ-93 + ADR-0026 (new tables carry a branch), R-142 / PKQ-107 (no customer data on department screens), ADR-0021 (live, no full reloads). Owner: "code duplectae na krna".
Module: POS (customers, Counter, riders and delivery). One text-only change in Identity (the catalog label of `pos.delivery.charge.edit`, D-14).
Screen list: [docs/requirements/mahir-parity/1.11-customer-delivery.md](../requirements/mahir-parity/1.11-customer-delivery.md).
Builds on: slice 1.2 ([mahir-1.2-customer-address-contract.md](mahir-1.2-customer-address-contract.md): `pos_customer.blacklisted` / `note`, address book, A1–A9), slice 1.3 (Market Delivery guards), slice 1.10 ([mahir-1.10-top-bar-contract.md](mahir-1.10-top-bar-contract.md): `RegisterBar`), POS-4 ([pos-4-contract.md](pos-4-contract.md): areas, riders, hand-over 6.6 / 7, delivery charge change 3.1a / 5.6 / 14.2a), slice 2.8 (Dispatcher).
Money: **yes** (credit refused, pay-first delivery, delivery charge after an area correction). Review: **two separate reviewers** (section 10).

## 1. Scope (allowed files)

Backend:
- New migration `backend/migrations/202612310280_pos_customer_delivery.sql` (section 4; coordinator allotment; renumbered above main's highest at merge if needed, so it stays the newest).
- `backend/scripts/runtime-grants.sql`: a 1.11 block (4.4).
- `backend/src/pos/domain/pay-schemas.ts` (`customersQuerySchema` + `blacklisted`; `blacklistSchema`; A2 / A7 / A8 schemas take `blacklist_reason`), `pay-types.ts` (`CustomerRow`, `CounterCustomer` + the three blacklist fields), `order-schemas.ts` (`planned_rider_id` on `createOrderSchema`), `order-live.ts` (`planned_rider_id`), a rider / delivery schema file next to the PKQ-41 body schema (`plannedRiderSchema`, `deliveryCorrectionSchema`).
- `backend/src/pos/application/customer-service.ts` (one `setBlacklist`, used by B2, A2, A7, A8), `rider-service.ts`, `rider-repository.ts`, `order-service.ts` only to pass `planned_rider_id` and the pay-now flag, `credit-view.ts` only if the new 409 needs narrowing (it carries no credit fields, so expected: no change).
- `backend/src/pos/persistence/customer-store.ts` (WHERE builder + `blacklisted` filter; blacklist columns in the row; `setBlacklist`), `order-write.ts` (`readCustomerForOrder`: blacklist rules, `planned_rider_id` insert), `pay-and-send.ts` (passes "pays now"), the existing places that answer `CREDIT_NOT_ALLOWED` (`order-write.ts`, `pay-and-send.ts`, `credit-request-store.ts`, the pay-later settle in `bill-write.ts`) through **one** new helper `assertCustomerMayTakeCredit` (no copy per place), `delivery-charge.ts` (the correction lives beside the PKQ-41 change and reuses its order lock, checks, stale-approval step and audit helper), `rider-store.ts` / `rider-sql.ts` (plan write; candidates read extended), `rider-dispatcher-sql.ts` (waiting list carries the plan), `order-sql.ts` (`ORDER_ROW_SELECT` + `planned_rider_id`; order detail + `delivery_corrections`), `pg-pos-rider-repository.ts`, `pg-pos-payment-repository.ts` (wiring), `money-audit.ts` (types only), `pos-errors.ts` (codes).
- `backend/src/pos/api/register-pos-payments.ts` (B2), `register-pos-riders.ts` (B3, B4 beside `PUT /api/pos/orders/:id/delivery-charge`).
- `backend/src/identity/domain/permissions.ts`: the label text of `pos.delivery.charge.edit` only (D-14, PENDING PKQ-152).
- Tests (section 9). Regenerate `docs/reference/ERROR-CODES.md`, `DATABASE.md`, `PERMISSIONS.md`; amend `docs/engineering/live-data-events-contract.md` (POS_ORDER `planned_rider_id`).

Frontend:
- `frontend/src/features/pos/pay/RegisterBar.tsx`: three buttons after Register Detail (F-1).
- New `order/BlacklistDialog.tsx` (F-2), `order/CustomerAddressesDialog.tsx` (F-3), `riders/RiderAreaDialog.tsx` (F-4), `riders/DeliveryCorrectionDialog.tsx` (F-5).
- `riders/HandoverDialog.tsx` (prop `initialRiderId`, F-6), `lists/Dispatcher.tsx` (plan label, opens hand-over with the plan, F-6).
- `order/CartPanel.tsx` (`CustomerFlag` text; blacklist send rules; optional "Rider tay" picker, F-7), `order/send-utils.ts` (one helper `blacklistRule`), `order/CustomerQuickAdd.tsx` (reason when ticked, F-8), `pay/PayDialog.tsx` / `pay/pay-plan.ts` (credit hidden for a blacklisted customer, F-7), `pay/CustomersPage.tsx` (badge, reason / by / when, set / remove, F-8).
- `order/OrderDetail.tsx`: the corrections history lines only (F-5). **Shared** with the Counter thread: one engineer at a time.
- `order/PosPage.tsx`: only if the new dialogs need a mount next to `RegisterBar` (shared; one engineer at a time).
- `api.ts`, `types.ts`, `messages.ts` (**shared**: append a 1.11 block at the end).
- Tests in `frontend/src/features/pos/__tests__/`.

Excluded: a second customer table or a second blacklist flag; a blacklist history table (the money audit is the history, D-4); blocking a blacklisted customer's takeaway / dine-in or cash / card / online payments; changing credit limits, ledger, collections, refunds to credit, opening balance; rider login, rider app, check-in / out, KMs, performance, points, area-wise reports (Phase 9); any change to the hand-over unit of work, rider receipt, write-off, Delivered, late alert or day close; editing `REPORT_SQL` or `pos-5-contract.md`; showing the blacklist, address or planned rider on department screens (R-142); a new permission code; a new dependency; WhatsApp; caller ID.

## 2. Decisions applied

| # | Rule | Status | Source |
|---|---|---|---|
| D-1 | **A blacklisted customer may still order** (takeaway, delivery); the red badge shows the blacklist reason | PENDING PKQ-62 (b) | PKQ-44, PKQ-62 Recommended |
| D-2 | **No credit for a blacklisted customer**: no CREDIT payment part and no new credit request for him, on any order. Server: 409 `CUSTOMER_BLACKLISTED` (`rule: 'NO_CREDIT'`) at every place that answers `CREDIT_NOT_ALLOWED` today. DB: trigger on `pos_payment` (CREDIT) and `pos_credit_request` insert. A credit request already PENDING when he is blacklisted cannot be approved (the payment insert refuses; the approver sees 409 and rejects / the cashier withdraws). Collections (he pays his debt back), refunds to his account and the opening balance are untouched | PENDING PKQ-62 (b) · DEFAULT (Architect) for the pending-request case | PKQ-62 Recommended |
| D-3 | **No Market Delivery** for a blacklisted customer (Market Delivery is credit only, PKQ-104). Server: 409 `CUSTOMER_BLACKLISTED` (`rule: 'NO_MARKET_DELIVERY'`) in `readCustomerForOrder`. DB: `pos_guard_order_customer()` refuses the insert | PENDING PKQ-62 (b) | PKQ-62 Recommended, PKQ-104 |
| D-4 | **A DELIVERY order of a blacklisted customer is sent only paid** (Pay & Send, any non-credit method). Send unpaid, Quick Order unpaid, held-draft send unpaid → 409 `CUSTOMER_BLACKLISTED` (`rule: 'PAY_FIRST'`). DB: deferred constraint trigger (the 1.3 `pos_check_market_delivery_sent` pattern): at COMMIT a DELIVERY order of a blacklisted customer has `paid_at`. An unpaid delivery order sent **before** the blacklist stays as it is (no rewrite); its later payment cannot be credit (D-2) | PENDING PKQ-62 (b) · DEFAULT (Architect) for orders sent before | PKQ-62 Recommended, PKQ-113 pattern |
| D-5 | **Blacklist reason, by, when** are new columns `blacklist_reason`, `blacklisted_by`, `blacklisted_at` on `pos_customer` (justification: see 3.1). Setting needs a reason (3–200); `by` / `at` are stamped; removing clears the three; the before / after of every change is in `pos_money_audit` CUSTOMER / UPDATE (existing action, so who / when of a removal is kept there). Customers blacklisted before 1.11 (no reason) keep `blacklisted = true` with NULL reason; screens show their `note` as the reason and "—" for by / when; **no backfill** (guardrail 7) | PENDING PKQ-150 (b) (reason required) · DEFAULT (Architect) for the columns and legacy rows | PKQ-150 Recommended |
| D-6 | **Who sets**: holders of `COUNTER_CUSTOMER_ADD` (`pos.order.create` + `customer.view`: Cashier, Manager, Owner) or `customer.credit.manage`. **Who removes**: `customer.credit.manage` only (Owner, Manager). No new permission | PENDING PKQ-150 (b) | PKQ-150 Recommended, PKQ-102 |
| D-7 | While blacklisted, the reason is not edited in place (remove, then set again: both audited). Setting an already blacklisted customer → 409 `ALREADY_BLACKLISTED` (with the current reason, by, when); removing a not-blacklisted one → 200, nothing written | DEFAULT (Architect) | audit trail |
| D-8 | **Blacklist list** = `GET /api/pos/customers?blacklisted=true` (the existing list and WHERE builder, one more filter), `customer.view`, the caller's branch only | DEFAULT (Master), screen list 3 | 1.2 A1 builder |
| D-9 | **Customer addresses window** = A1 search → A3 list → A4 add (Cashier, PKQ-102) → A5 edit / deactivate shown only with `customer.credit.manage`. No new route | DEFAULT (Master), CONFIRMED PKQ-102 | 1.2 section 5 |
| D-10 | **Planned rider** ("Rider tay") on a delivery-like order: no money, no Done, no hand-over, no change from the drawer, no rider outstanding, no late alert. Set at order time (cart) or later (Rider aur area window, Dispatcher), changed or cleared any time **until the hand-over**; at hand-over the planned rider is preselected and the cashier may pick another (the hand-over is the record of who took it; the plan is not rewritten). Stored append-only (`pos_order_rider_plan`, newest row = the plan; history kept). Permission: `pos.delivery.handover` (the cashier assigns, PKQ-39). Paid orders may be planned (Pay & Send, then plan). Active riders only | PENDING PKQ-151 (b) · DEFAULT (Architect) for storage and permission | PKQ-151 Recommended, PKQ-39 |
| D-11 | **Area / address correction after send** of a delivery-like order, allowed while **unpaid**, **not handed to a rider**, not waiting for a credit approval and not cancelled whole (the PKQ-41 conditions); reason 3–200 required; recorded (old and new area, area charge, charge now, address, who, when, reason) and audited | PENDING PKQ-152 (a) · PKQ-41 conditions CONFIRMED / DEFAULT as in POS-4 3.1a | PKQ-152 Recommended |
| D-12 | **Charge after a correction**: when the **area changes**, the order takes the **new area's charge of this moment** (`area_delivery_charge` := new area's charge) and any earlier PKQ-41 lowering no longer applies (the charge now = the new area's charge; the cashier may lower it again through PKQ-41). When only the **address** changes, area and charge stay exactly as they were. The correction may raise the charge (the new area costs more): this is the owner's "naye area ka charge lage", not a PKQ-41 change | PENDING PKQ-152 (a) | PKQ-152 Recommended |
| D-13 | **One charge path**: `pos_order_delivery_charge(order_id)` (newest `pos_delivery_charge_change` row, else `area_delivery_charge`) stays the only "charge now". When an area correction leaves a newer change row that differs from the new area's charge, the same transaction inserts one `pos_delivery_charge_change` row linked to the correction (`correction_id`) with `new_charge` = the new area's charge. Bills, hand-over snapshot, receipts, POS-5 reports keep reading the charge exactly as today | DEFAULT (Architect) | brief: reuse PKQ-41, no duplicate |
| D-14 | Correction permission = **`pos.delivery.charge.edit`** (PKQ-41's code: Owner, Manager, Cashier); its catalog label becomes "Change or remove the delivery charge of one order, or correct its area / address (with a reason)". No new code | PENDING PKQ-152 (a) · DEFAULT (Architect) | PKQ-41 pattern |
| D-15 | Labels are ours: "Blacklist", "Customer addresses", "Rider aur area", "Blacklist customers", "Naya blacklist", "Wajah (zaroori)", "Hatayen (Manager)", "Blacklist karein", "Address save karein", "Rider tay", "Rider tay nahi", "Area / address theek karein", "Save karein" (design artifact); no Mahir text | parity rule | ADR 2026-12-17 |

## 3. Design choice and reuse

### 3.1 Why separate blacklist columns (not `note`)

`note` is the customer's general note (shown amber when not blacklisted: directions, preferences); PKQ-150 (b) makes a reason **required** when blacklisting and the design's list shows **who / when**. Reusing `note` would (a) overwrite a customer's real note when he is blacklisted and leave a stale "reason" after removal, (b) make `note` required only sometimes, and (c) force who / when to be dug out of `pos_money_audit` JSON for every row of the list (no index). Three nullable columns on the same row are the smallest correct change; the history stays in the existing money audit (no history table).

### 3.2 Reuse map

| Need | Reused piece | 1.11 adds |
|---|---|---|
| Blacklist list | `GET /api/pos/customers` + `customerSearch` WHERE builder (customer-store.ts) | `blacklisted` filter; three row fields |
| Set / remove blacklist | `updateCustomer` transaction, `pos_customer_guard`, CUSTOMER / UPDATE audit | `setBlacklist` (one function; A2, A7, A8 and B2 call it); B2 route |
| Badge | `CustomerFlag` (CartPanel.tsx) | text = `blacklist_reason ?? note` |
| Credit refusal | every `CREDIT_NOT_ALLOWED` place | one helper; one DB trigger |
| Pay first | Pay & Send (`pay-and-send.ts`); the 1.3 deferred-check pattern | one deferred trigger |
| Customer addresses | A1, A3, A4, A5; `AddressPopup` and the Customers-screen address list | a window only |
| Rider aur area list | `GET /api/pos/orders/handover-candidates` (PosOrderRow), Dispatcher waiting list | area fields and plan on the candidate rows |
| Hand-over | `HandoverDialog`, `POST /api/pos/riders/:id/handovers` **unchanged** | `initialRiderId` prop |
| Correction | `delivery-charge.ts` (lock order, the PKQ-41 refusals, stale approvals, ORDER audit, `appendPosChanges`), `pos_delivery_charge_change`, `pos_order_delivery_charge` | table `pos_order_delivery_correction`; B4; one guard helper used by `pos_guard_order` and `pos_guard_order_delivery` |
| Live | POS_ORDER rows (`appendPosChanges`), version bump | `planned_rider_id` |

Rejected: (a) a `pos_customer_blacklist` history table — the money audit already holds before / after with actor; (b) a mutable `planned_rider_id` column on `pos_order` — `pos_guard_order` refuses any change of a Done order (a delivery may be Done before hand-over), it would need another relaxation, and it would lose the history; (c) rewriting earlier `pos_delivery_charge_change` rows or changing `pos_order_delivery_charge` — every bill / hand-over / report reader would have to change; (d) a second "charge now" function; (e) reading the order's area from the newest correction instead of updating `pos_order` — every reader (bill, slip, receipts, live, late alert `due_at`, reports) would change; updating the current-state columns while the old values stay in an append-only correction row keeps all readers unchanged and loses nothing.

### 3.3 Build parts (for merge timing)

- **Part A (no owner answer needed):** F-1 buttons; B1 list + F-2 read-only list (no set / remove); F-3 Customer addresses window; F-4 as a list of waiting delivery orders with a **Hand over** button opening the existing dialog. No migration needed for Part A.
- **Part B (PENDING):** migration 4.1 parts 1–3 + B2, F-2 set / remove, F-7, F-8 (PKQ-62, PKQ-150); part 4 + B3, F-4 "Rider tay", F-6, F-7 picker (PKQ-151); part 5 + B4, F-5 (PKQ-152). Each sub-part can be dropped alone if its answer differs (section 11).

## 4. Database

One migration, `202612310280_pos_customer_delivery.sql`. Additive: three nullable columns on `pos_customer`, two new tables, one nullable column on `pos_delivery_charge_change`, new triggers, three replaced function bodies (each the current text plus the lines named here), widened audit lists. No existing row is written or rewritten.

### 4.1 Up (outline; the engineer writes the full text)

```sql
-- Up Migration
-- Mahir parity slice 1.11: blacklist reason / by / when and its order and credit rules (PKQ-62 (b), PKQ-150 (b)),
-- planned rider (PKQ-151 (b)), area / address correction after send (PKQ-152 (a))
-- (docs/engineering/mahir-1.11-customer-delivery-contract.md 4). Additive; no row is written or rewritten.

-- 1. Blacklist reason, by, when (D-5). Legacy blacklisted rows keep NULLs (no CHECK on existing rows; the trigger
--    acts on change only).
ALTER TABLE pos_customer
  ADD COLUMN blacklist_reason text CHECK (blacklist_reason IS NULL OR (char_length(blacklist_reason) BETWEEN 3 AND 200
    AND blacklist_reason = btrim(blacklist_reason) AND blacklist_reason !~ '[[:cntrl:]]')),
  ADD COLUMN blacklisted_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  ADD COLUMN blacklisted_at timestamptz;
CREATE INDEX pos_customer_blacklisted_idx ON pos_customer (branch_id, lower(name), id) WHERE blacklisted;

CREATE FUNCTION pos_guard_customer_blacklist() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.blacklisted AND (TG_OP = 'INSERT' OR NOT OLD.blacklisted) THEN          -- set
    IF NEW.blacklist_reason IS NULL OR NEW.blacklisted_by IS NULL THEN
      RAISE EXCEPTION 'A customer is blacklisted with a reason and by whom (PKQ-150)';
    END IF;
    PERFORM pos_check_money_actor(NEW.blacklisted_by);
    NEW.blacklisted_at := clock_timestamp();
  ELSIF NEW.blacklisted THEN                                                     -- stays blacklisted
    IF NEW.blacklist_reason IS DISTINCT FROM OLD.blacklist_reason OR NEW.blacklisted_by IS DISTINCT FROM OLD.blacklisted_by
       OR NEW.blacklisted_at IS DISTINCT FROM OLD.blacklisted_at THEN
      RAISE EXCEPTION 'A blacklist reason is not edited; remove the blacklist and set it again';
    END IF;
  ELSE                                                                           -- not blacklisted / removed
    NEW.blacklist_reason := NULL; NEW.blacklisted_by := NULL; NEW.blacklisted_at := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_customer_blacklist_guard BEFORE INSERT OR UPDATE OF blacklisted, blacklist_reason, blacklisted_by, blacklisted_at
ON pos_customer FOR EACH ROW EXECUTE FUNCTION pos_guard_customer_blacklist();

-- 2. Credit and Market Delivery refused for a blacklisted customer (D-2, D-3).
--    2a. pos_guard_order_customer(): the 202612240010 body unchanged, plus `blacklisted` in its SELECT and, after the
--        credit_allowed line:  IF NEW.order_type = 'MARKET_DELIVERY' AND c.blacklisted THEN RAISE EXCEPTION
--        'A blacklisted customer has no Market Delivery (PKQ-62)'; END IF;
CREATE OR REPLACE FUNCTION pos_guard_order_customer() RETURNS trigger LANGUAGE plpgsql AS $$ /* as above */ $$;
--    2b. No credit part and no credit request for a blacklisted customer (the order path and settle hold the customer
--        FOR UPDATE, so the read is under its lock).
CREATE FUNCTION pos_guard_blacklist_credit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_customer c WHERE c.id = NEW.customer_id AND c.blacklisted) THEN
    RAISE EXCEPTION 'A blacklisted customer gets no credit (PKQ-62)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_payment_blacklist_guard BEFORE INSERT ON pos_payment
FOR EACH ROW WHEN (NEW.method_kind = 'CREDIT') EXECUTE FUNCTION pos_guard_blacklist_credit();
CREATE TRIGGER pos_credit_request_blacklist_guard BEFORE INSERT ON pos_credit_request
FOR EACH ROW EXECUTE FUNCTION pos_guard_blacklist_credit();

-- 3. Pay first (D-4): at COMMIT a DELIVERY order of a blacklisted customer is paid.
CREATE FUNCTION pos_check_blacklist_pay_first() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_customer c WHERE c.id = NEW.customer_id AND c.blacklisted)
     AND NOT EXISTS (SELECT 1 FROM pos_order o WHERE o.id = NEW.id AND o.paid_at IS NOT NULL) THEN
    RAISE EXCEPTION 'A delivery for a blacklisted customer is sent paid (Pay & Send) (PKQ-62)';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_order_blacklist_pay_first AFTER INSERT ON pos_order
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.order_type = 'DELIVERY' AND NEW.customer_id IS NOT NULL)
EXECUTE FUNCTION pos_check_blacklist_pay_first();

-- 4. Planned rider (D-10): append-only; the newest row of an order is its plan; rider_id NULL = plan cleared.
CREATE TABLE pos_order_rider_plan (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  order_id uuid NOT NULL,
  plan_no integer NOT NULL DEFAULT 1 CHECK (plan_no > 0),
  rider_id uuid,
  planned_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  planned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_order_rider_plan_no_unique UNIQUE (order_id, plan_no),
  CONSTRAINT pos_order_rider_plan_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_rider_plan_rider FOREIGN KEY (rider_id, branch_id) REFERENCES pos_rider (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX pos_order_rider_plan_current_idx ON pos_order_rider_plan (order_id, plan_no DESC);
CREATE FUNCTION pos_order_planned_rider(p_order_id uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT p.rider_id FROM pos_order_rider_plan p WHERE p.order_id = p_order_id ORDER BY p.plan_no DESC LIMIT 1
$$;
-- Guard BEFORE INSERT: lock the order FOR UPDATE; delivery-like (pos_order_delivery_like); no pos_rider_handover of
-- the order; not cancelled whole (pos_cancellation scope ORDER); rider (when set) active; the value differs from
-- pos_order_planned_rider(order) (a first row may not be NULL); planned_by passes pos_check_money_actor;
-- plan_no := max + 1; created_tx, planned_at stamped.
CREATE FUNCTION pos_guard_order_rider_plan() RETURNS trigger LANGUAGE plpgsql AS $$ /* as above */ $$;
CREATE TRIGGER pos_order_rider_plan_guard BEFORE INSERT ON pos_order_rider_plan FOR EACH ROW EXECUTE FUNCTION pos_guard_order_rider_plan();
CREATE TRIGGER pos_order_rider_plan_immutable BEFORE UPDATE OR DELETE ON pos_order_rider_plan FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_order_rider_plan_no_truncate BEFORE TRUNCATE ON pos_order_rider_plan FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 5. Area / address correction (D-11 … D-13).
CREATE TABLE pos_order_delivery_correction (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  order_id uuid NOT NULL,
  correction_no integer NOT NULL DEFAULT 1 CHECK (correction_no > 0),
  old_area_id uuid NOT NULL,
  new_area_id uuid NOT NULL,
  old_area_charge numeric(14,2) NOT NULL CHECK (old_area_charge >= 0),
  new_area_charge numeric(14,2) NOT NULL CHECK (new_area_charge >= 0),
  old_delivery_charge numeric(14,2) NOT NULL CHECK (old_delivery_charge >= 0),   -- the charge now before (PKQ-41 included)
  old_address text NOT NULL,
  new_address text NOT NULL CHECK (char_length(new_address) BETWEEN 1 AND 300 AND new_address = btrim(new_address)),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 200 AND reason = btrim(reason)),
  corrected_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  corrected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_order_delivery_correction_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_order_delivery_correction_no_unique UNIQUE (order_id, correction_no),
  CONSTRAINT pos_order_delivery_correction_one_per_tx UNIQUE (order_id, created_tx),
  CONSTRAINT pos_order_delivery_correction_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_delivery_correction_old_area FOREIGN KEY (old_area_id, branch_id) REFERENCES pos_delivery_area (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_delivery_correction_new_area FOREIGN KEY (new_area_id, branch_id) REFERENCES pos_delivery_area (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_delivery_correction_changes CHECK (new_area_id <> old_area_id OR new_address <> old_address),
  CONSTRAINT pos_order_delivery_correction_charge CHECK (new_area_id <> old_area_id OR new_area_charge = old_area_charge)
);
CREATE INDEX pos_order_delivery_correction_branch_idx ON pos_order_delivery_correction (branch_id, corrected_at DESC, id DESC);
-- Guard BEFORE INSERT (mirrors pos_guard_delivery_charge_change): lock the order FOR UPDATE; delivery-like with an area;
-- paid_at NULL; no pos_rider_handover; no PENDING pos_credit_request; not cancelled whole; old_* = the order's current
-- delivery_area_id / area_delivery_charge / delivery_address and old_delivery_charge = pos_order_delivery_charge(order);
-- new area active, of the branch; new_area_charge = that area's delivery_charge now when the area changes;
-- corrected_by passes pos_check_money_actor; correction_no := max + 1; created_tx, corrected_at stamped.
CREATE FUNCTION pos_guard_order_delivery_correction() RETURNS trigger LANGUAGE plpgsql AS $$ /* as above */ $$;
CREATE TRIGGER pos_order_delivery_correction_guard BEFORE INSERT ON pos_order_delivery_correction FOR EACH ROW EXECUTE FUNCTION pos_guard_order_delivery_correction();
CREATE TRIGGER pos_order_delivery_correction_immutable BEFORE UPDATE OR DELETE ON pos_order_delivery_correction FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_order_delivery_correction_no_truncate BEFORE TRUNCATE ON pos_order_delivery_correction FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();
-- Deferred: at COMMIT the order carries the correction's new area, area charge and address (no correction row
-- without the order update).
CREATE FUNCTION pos_check_delivery_correction() RETURNS trigger LANGUAGE plpgsql AS $$ /* order row = NEW.new_* */ $$;
CREATE CONSTRAINT TRIGGER pos_order_delivery_correction_applied AFTER INSERT ON pos_order_delivery_correction
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_delivery_correction();

-- 5a. The one relaxation: the order row may change exactly these three columns (and updated_at) when a matching
--     correction row of this transaction exists. Used by both order guards; nothing else is relaxed.
CREATE FUNCTION pos_order_delivery_corrected(o pos_order, n pos_order) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT (to_jsonb(n) - ARRAY['delivery_area_id', 'area_delivery_charge', 'delivery_address', 'updated_at'])
         = (to_jsonb(o) - ARRAY['delivery_area_id', 'area_delivery_charge', 'delivery_address', 'updated_at'])
     AND EXISTS (SELECT 1 FROM pos_order_delivery_correction c
                 WHERE c.order_id = n.id AND c.created_tx = pg_current_xact_id()
                   AND c.old_area_id = o.delivery_area_id AND c.new_area_id = n.delivery_area_id
                   AND c.old_area_charge = o.area_delivery_charge AND c.new_area_charge = n.area_delivery_charge
                   AND c.old_address = o.delivery_address AND c.new_address = n.delivery_address)
$$;
--     pos_guard_order(): the 202612140010 Up body unchanged, plus, right after the live_version branch:
--       IF (NEW.delivery_address IS DISTINCT FROM OLD.delivery_address OR NEW.delivery_area_id IS DISTINCT FROM OLD.delivery_area_id
--           OR NEW.area_delivery_charge IS DISTINCT FROM OLD.area_delivery_charge) AND pos_order_delivery_corrected(OLD, NEW) THEN
--         NEW.updated_at := clock_timestamp();
--         RETURN NEW;
--       END IF;
CREATE OR REPLACE FUNCTION pos_guard_order() RETURNS trigger LANGUAGE plpgsql AS $$ /* as above */ $$;
--     pos_guard_order_delivery(): the 202612240010 body unchanged, plus at the top of the UPDATE part:
--       IF pos_order_delivery_corrected(OLD, NEW) THEN RETURN NEW; END IF;
CREATE OR REPLACE FUNCTION pos_guard_order_delivery() RETURNS trigger LANGUAGE plpgsql AS $$ /* as above */ $$;

-- 5b. The charge reset row of an area correction (D-13).
ALTER TABLE pos_delivery_charge_change
  ADD COLUMN correction_id uuid,
  ADD CONSTRAINT pos_delivery_charge_change_correction FOREIGN KEY (correction_id, branch_id)
    REFERENCES pos_order_delivery_correction (id, branch_id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX pos_delivery_charge_change_one_per_correction ON pos_delivery_charge_change (correction_id) WHERE correction_id IS NOT NULL;
-- Runs after pos_delivery_charge_change_guard (alphabetical): the correction is of this order and this transaction,
-- changed the area, and new_charge = its new_area_charge (= the order's area_delivery_charge now). The PKQ-41 guard
-- (old = charge now, new <= area_delivery_charge, unpaid, not handed over) applies unchanged.
CREATE FUNCTION pos_guard_delivery_charge_reset() RETURNS trigger LANGUAGE plpgsql AS $$ /* as above */ $$;
CREATE TRIGGER pos_delivery_charge_change_reset_guard BEFORE INSERT ON pos_delivery_charge_change
FOR EACH ROW WHEN (NEW.correction_id IS NOT NULL) EXECUTE FUNCTION pos_guard_delivery_charge_reset();

-- 6. Audit values: ORDER gains DELIVERY_CORRECTION and RIDER_PLAN. pos_money_audit_action_check is a plain list
--    (pg_temp.mahir111_set_values: copy of pg_temp.mahir16_set_values of 202612270010, renamed); the CASE constraint
--    pos_money_audit_action is dropped and re-added with the text of the newest migration that wrote it (today
--    202612300010) and the ORDER line:  WHEN 'ORDER' THEN action IN ('DELIVERY_CHARGE', 'PRINT_UNPAID', 'DELIVERED',
--    'DELIVERY_CORRECTION', 'RIDER_PLAN').
SELECT pg_temp.mahir111_set_values('pos_money_audit', 'pos_money_audit_action_check', 'action',
  ARRAY['DELIVERY_CORRECTION', 'RIDER_PLAN'], ARRAY[]::text[]);
ALTER TABLE pos_money_audit DROP CONSTRAINT pos_money_audit_action, ADD CONSTRAINT pos_money_audit_action CHECK (/* as above */);
```

### 4.2 Down

```sql
-- Down Migration
-- Refuses (and changes nothing) once any 1.11 record exists: a planned rider, a delivery correction, a charge row
-- linked to a correction, a 1.11 audit action, or a customer with a blacklist reason / by / when (records, never
-- deleted). Otherwise it restores the three function bodies and the audit checks exactly as before and drops the
-- empty objects. Legacy blacklisted customers (flag only) do not block it: the flag is 1.2's column.
LOCK TABLE pos_customer, pos_order_rider_plan, pos_order_delivery_correction, pos_delivery_charge_change, pos_money_audit IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_order_rider_plan) OR EXISTS (SELECT 1 FROM pos_order_delivery_correction)
     OR EXISTS (SELECT 1 FROM pos_delivery_charge_change WHERE correction_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_money_audit WHERE action IN ('DELIVERY_CORRECTION', 'RIDER_PLAN'))
     OR EXISTS (SELECT 1 FROM pos_customer WHERE blacklist_reason IS NOT NULL OR blacklisted_by IS NOT NULL OR blacklisted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of slice 1.11 refused: blacklist reasons, planned riders or delivery corrections exist';
  END IF;
END $$;
-- then, in reverse order: the audit constraints (202612300010 text), triggers and functions of parts 5b, 5, 4, 3, 2b,
-- 1; pos_guard_order() = the 202612140010 Up text; pos_guard_order_delivery() and pos_guard_order_customer() = the
-- 202612240010 text; the column, indexes and tables proved empty above.
```

Note on the Down guard: once the pay-first trigger has worked, removing it changes no data; the guard refuses whenever a 1.11 record exists, so no record is lost.

### 4.3 Notes for the engineer

- **Current bodies**: before writing, confirm on a fresh database (`pg_get_functiondef`) that `pos_guard_order()` is still the 202612140010 text, `pos_guard_order_delivery()` and `pos_guard_order_customer()` the 202612240010 text, and `pos_money_audit_action` the 202612300010 text; grep main again at merge (other threads widen the audit lists). Copy the bodies; change only the lines named in 4.1.
- **Trigger order** on `pos_order` UPDATE: `pos_order_delivery_guard` fires before `pos_order_guard` (alphabetical); both call `pos_order_delivery_corrected`. The deferred `pos_order_state` / `pos_order_paid_state` checks are untouched.
- **Write order of a correction** (one transaction, B4): lock order (as PKQ-41) → insert `pos_order_delivery_correction` → `UPDATE pos_order SET delivery_area_id, area_delivery_charge, delivery_address` → when the area changed and `pos_order_delivery_charge(order)` ≠ `new_area_charge`, insert the linked `pos_delivery_charge_change` (`old_charge` = charge now, `new_charge` = new area charge, reason = the correction's) → mark pending approval requests stale exactly as a PKQ-41 change does (POS-5 O-10) → money audit ORDER / DELIVERY_CORRECTION → `appendPosChanges` (version bump, last).
- **Locks**: the plan and correction guards take the order `FOR UPDATE` (as the PKQ-41 guard); the hand-over takes the same order lock, so a plan / correction and a hand-over of one order serialise; the loser sees `ALREADY_HANDED_OVER` (or the hand-over sees the corrected area, whose return minutes set `due_at`).
- **Blacklist race**: the order path, Pay & Send and settle hold the customer `FOR UPDATE` (order-write.ts `readCustomerForOrder`, bill-write.ts `lockCustomer`); `setBlacklist` updates the same row, so a blacklist and an order of the same customer serialise. The deferred pay-first check reads the flag under that lock.
- **No CHECK on old rows**: the blacklist rule is a trigger on change, so legacy blacklisted rows (no reason) still accept credit-limit, profile and `active` updates.
- Permissions stay in the API (POS rule); triggers check branch, state and actor only.

### 4.4 Runtime grants

```sql
-- Mahir parity slice 1.11 (migration 202612310280_pos_customer_delivery, docs/engineering/mahir-1.11-customer-delivery-contract.md 4).
-- Stamped by triggers (no grant): blacklisted_at, plan_no, created_tx, planned_at, correction_no, corrected_at. No DELETE or TRUNCATE.
GRANT INSERT (blacklist_reason, blacklisted_by), UPDATE (blacklist_reason, blacklisted_by) ON pos_customer TO :"runtime_role";
GRANT SELECT, INSERT (id, branch_id, order_id, rider_id, planned_by) ON pos_order_rider_plan TO :"runtime_role";
GRANT SELECT, INSERT (id, branch_id, order_id, old_area_id, new_area_id, old_area_charge, new_area_charge, old_delivery_charge,
  old_address, new_address, reason, corrected_by) ON pos_order_delivery_correction TO :"runtime_role";
GRANT UPDATE (delivery_area_id, area_delivery_charge, delivery_address) ON pos_order TO :"runtime_role";
GRANT INSERT (correction_id) ON pos_delivery_charge_change TO :"runtime_role";
```

The `pos_order` UPDATE grant widens the runtime role to three columns that only the 1.11 guard path accepts (any other update of them is refused by both order guards). The Security reviewer checks this line.

### 4.5 Proof (backend engineer, on a disposable database only, never `erp_local`)

Fresh run of all migrations; re-run is a no-op; upgrade from main's highest migration with data present (customers incl. a legacy blacklisted one without reason, delivery orders unpaid / paid / handed over / with PKQ-41 changes, Market Delivery, credit bills, pending credit request): every row stays valid, every bill and figure unchanged; refused: blacklist set without reason / by, reason edited while blacklisted, CREDIT payment or credit request for a blacklisted customer, Market Delivery for him, a DELIVERY for him committed unpaid; accepted: Pay & Send DELIVERY for him (cash), his takeaway unpaid, a legacy blacklisted row's credit-limit update, removal (columns cleared); plan on a dine-in / takeaway / handed-over / cancelled order refused, inactive rider refused, same plan twice refused, plan UPDATE / DELETE refused; correction refused when paid / handed over / credit pending / cancelled / no area / stale old values / inactive or other-branch area / no change / second in one tx; a direct `UPDATE pos_order SET delivery_address` without a correction refused (both as owner and runtime role); correction of a Done-not-handed order accepted; area correction with an earlier PKQ-41 lowering leaves `pos_order_delivery_charge` = new area charge via one linked row; address-only correction keeps the charge; a reset row with a wrong amount / another order's correction refused; Down with no 1.11 records restores the exact previous bodies and checks (compare `pg_get_functiondef` / `pg_get_constraintdef` with a database at the previous head); Down with one record refuses and changes nothing; `runtime-grants.sql` applies.

## 5. API

Common: POS-1 5.1 / POS-2 6.1 / POS-3 6.1 / POS-4 6.1 (JSON, `.strict()`, errors `{ error, message, …details }`, branch from the session, another branch's id = 404, decimal-string money, STATION refused).

| # | Method and path | Permission | Request | Answer |
|---|---|---|---|---|
| B1 | `GET /api/pos/customers?blacklisted=true` (existing list) | `customer.view` (unchanged) | + `blacklisted` boolParam (with `search`, `active`, `credit_allowed`, paging as today) | `Page<CustomerRow>`; `CustomerRow` + `blacklist_reason`, `blacklisted_by`, `blacklisted_by_name`, `blacklisted_at` |
| B2 | `PUT /api/pos/customers/:id/blacklist` (new) | set: `COUNTER_CUSTOMER_ADD` or `customer.credit.manage`; remove: `customer.credit.manage` (PENDING PKQ-150) | `{ blacklisted: true, reason: string(3–200) }` or `{ blacklisted: false }` | `200 CounterCustomer` (no credit fields; the Counter and the list update the row) |
| A2 / A7 / A8 | existing customer add / patch | unchanged | `blacklisted: true` needs `blacklist_reason` (400 otherwise); `blacklisted: false` on A2 / A8 = default; on A7 `blacklisted: false` = remove (A7 is `customer.credit.manage` already). All go through `setBlacklist` | unchanged shapes + the blacklist fields |
| A9 | order create (`createOrderSchema`, every path that parses it) | unchanged; `planned_rider_id` also needs `pos.delivery.handover` (403 otherwise) | + `planned_rider_id?: uuid` (delivery-like only, else 400) | unchanged; the order row carries `planned_rider_id` |
| B3 | `PUT /api/pos/orders/:id/planned-rider` (new) | `pos.delivery.handover` (PENDING PKQ-151) | `{ rider_id: uuid \| null, expected_rider_id: uuid \| null }` | `200 PosOrderRow`; same value → 200, nothing written |
| B4 | `PUT /api/pos/orders/:id/delivery` (new; beside PKQ-41's `/delivery-charge`) | `pos.delivery.charge.edit` (PENDING PKQ-152) | `{ delivery_area_id: uuid, delivery_address: string(1–300), reason: string(3–200), expected: { delivery_area_id, delivery_address, delivery_charge }, expected_new_area_charge?: Money }` (`expected_new_area_charge` required when the area changes) | `200 { order: PosOrderRow, correction: DeliveryCorrection, delivery_charge: Money }` |
| B5 | `GET /api/pos/orders/handover-candidates` (existing) | unchanged | — | items = `PosOrderRow` + `delivery_area_id`, `delivery_area_name`, `delivery_address`, `delivery_charge` (charge now), `planned_rider_id` (superset; existing callers unaffected) |
| B6 | `GET /api/pos/orders/:id` (existing detail) and `GET /api/pos/dispatcher` (waiting list) | unchanged | — | detail + `planned_rider_id`, `delivery_corrections: DeliveryCorrection[]`; waiting list rows + `planned_rider_id` |

Shapes:
- `DeliveryCorrection = { id, correction_no, old_area_id, old_area_name, new_area_id, new_area_name, old_area_charge, new_area_charge, old_delivery_charge, old_address, new_address, reason, corrected_by, corrected_by_name, corrected_at }`.
- `CounterCustomer` and `CustomerRow` + `blacklist_reason: string | null`, `blacklisted_by_name: string | null`, `blacklisted_at: string | null` (ISO); `CustomerRow` also `blacklisted_by`.
- `PosOrderRow` (live) + `planned_rider_id: uuid | null` (no name, no money; the screen names it from its POS_RIDER rows).

Rules per route:
- **B2** refuses `{ blacklisted: true }` on an already blacklisted customer: `409 ALREADY_BLACKLISTED` (`customer`: CounterCustomer with the current reason, by, when). Remove when not blacklisted: 200, no write, no audit. Audit CUSTOMER / UPDATE with changed keys `blacklisted`, `blacklist_reason`, `blacklisted_by` (before / after). A Cashier calling remove: `403 FORBIDDEN`.
- **Order create (A9) with a blacklisted `customer_id`** (`readCustomerForOrder`, after the customer lock): `MARKET_DELIVERY` → `409 CUSTOMER_BLACKLISTED { rule: 'NO_MARKET_DELIVERY' }`; `DELIVERY` not paid in this request → `409 CUSTOMER_BLACKLISTED { rule: 'PAY_FIRST' }`; Pay & Send with a CREDIT part → `409 CUSTOMER_BLACKLISTED { rule: 'NO_CREDIT' }`. Details carry `customer_id` and `blacklist_reason` only (no credit row). Nothing is written (no order number, no ticket).
- **Credit anywhere** (pay later settle, credit request, Pay & Send): `409 CUSTOMER_BLACKLISTED { rule: 'NO_CREDIT' }` through the one helper, before `CREDIT_NOT_ALLOWED` / limit checks. Approving a request whose customer was blacklisted meanwhile: the same 409 to the approver.
- **B3**: `404 POS_ORDER_NOT_FOUND`, `404 POS_RIDER_NOT_FOUND`; `409 NOT_A_DELIVERY_ORDER`, `ALREADY_HANDED_OVER` (with the hand-over brief), `ORDER_CANCELLED`, `RIDER_INACTIVE`, `PLANNED_RIDER_CHANGED` (`planned_rider_id` now, when `expected_rider_id` differs). Audit ORDER / RIDER_PLAN (order number, old, new rider). Publishes the order row.
- **B4**: the PKQ-41 refusals in the same order and codes (`POS_ORDER_NOT_FOUND`, `NOT_A_DELIVERY_ORDER`, `ORDER_HAS_NO_DELIVERY_AREA`, `ORDER_ALREADY_PAID`, `ALREADY_HANDED_OVER`, `CREDIT_APPROVAL_PENDING`, `ORDER_CANCELLED`), then `404 DELIVERY_AREA_NOT_FOUND`, `409 DELIVERY_AREA_INACTIVE`, `409 DELIVERY_CHANGED` (`expected` differs from the order now; details = current area, address, charge), `409 DELIVERY_CHARGE_CHANGED` (the new area's charge ≠ `expected_new_area_charge`; details = the area's charge now), `400 NOTHING_TO_CORRECT` (same area and address). Audit ORDER / DELIVERY_CORRECTION (order number, old / new area, area charge, charge now before / after, old / new address, reason) plus the correction row (and the linked charge row when written). Publishes the order row.
- No `Idempotency-Key` on B2–B4: each is a PUT of a final state with an expected value (a retry after success answers 200 with no write, or 409 with the new state).

New error codes: `CUSTOMER_BLACKLISTED`, `ALREADY_BLACKLISTED`, `PLANNED_RIDER_CHANGED`, `DELIVERY_CHANGED`, `NOTHING_TO_CORRECT`.

## 6. Frontend

| # | Where | 1.11 |
|---|---|---|
| F-1 | `pay/RegisterBar.tsx` | after **Register Detail**: **Blacklist** (shown with `customer.view`), **Customer addresses** (`customer.view`), **Rider aur area** (`pos.delivery.handover`). They do not need an open shift. The bar shows for a session holding any button's permission (1.10 rule widened by these three). Each opens its dialog; one dialog at a time (the 1.10 `topDlg` pattern) |
| F-2 | `order/BlacklistDialog.tsx` (`dBl`) | title "Blacklist customers"; search "Naam ya phone se dhoondein" (B1 with `search`, debounce 250 ms, last answer wins); table Customer, Phone, Wajah (red; `blacklist_reason ?? note`), Kis ne / kab (`blacklisted_by_name · date`, "—" for legacy rows); row button **"Hatayen (Manager)"** only with `customer.credit.manage` (confirm, B2 false). Box **"Naya blacklist"**: customer field using A1 lookup (pick from list), "Wajah (zaroori)" (3–200), **"Blacklist karein"** → B2 true (shown with `COUNTER_CUSTOMER_ADD` or `customer.credit.manage`). The design's note line. `ALREADY_BLACKLISTED` shows the current reason and who. Saves update the list row in place (no reload) |
| F-3 | `order/CustomerAddressesDialog.tsx` (`dAddr`) | customer field (A1 lookup); his active addresses (A3): "label · area", text, "Nishani: landmark", the area's charge; add form label / area select (active areas from start data, "Gulshan (150 Rs)") / address / landmark, **"Address save karein"** → A4 (reuses `AddressPopup` fields / validation, no copy); edit / deactivate per row only with `customer.credit.manage` (A5, reusing the Customers-screen address row). 409 `ADDRESS_LIMIT` / `DUPLICATE_ADDRESS` shown in the dialog |
| F-4 | `riders/RiderAreaDialog.tsx` (`dRider`) | rows from B5 (delivery orders not yet handed over), live-updated from POS_ORDER rows: Order (number / token), "Customer · area", Khana (In kitchen / Ready / Done), **Rider tay** select (active riders from the POS_RIDER rows + "Rider tay nahi"), row button **"Area / address theek karein"** (F-5; shown with `pos.delivery.charge.edit`, hidden on paid orders and with a credit request pending) and **"Hand over"** (opens F-6 with the planned rider). **"Save karein"** sends one B3 per changed row (sequential; per-row error shown on the row; `PLANNED_RIDER_CHANGED` shows the new plan). The design's note line |
| F-5 | `riders/DeliveryCorrectionDialog.tsx` | the order, its area and charge now; area select (active areas with charge), address from the customer's addresses (A3, composed exactly as the Counter composes the snapshot — the existing helper) or typed (1–300); "Naya charge: Rs X" when the area changes ("pehle ki kami khatam", when a PKQ-41 change existed); reason (3–200, required); **Save** → B4 with `expected` and `expected_new_area_charge`. `DELIVERY_CHANGED` / `DELIVERY_CHARGE_CHANGED` re-show the current values; `ORDER_ALREADY_PAID` / `ALREADY_HANDED_OVER` close with the message. `order/OrderDetail.tsx`: lines "Area Gulshan → DHA · Rs 150 → 250 · Ali · wajah · 14:05" / "Address theek kiya · …" from `delivery_corrections` (shared file) |
| F-6 | `riders/HandoverDialog.tsx`, `lists/Dispatcher.tsx` | `HandoverDialog` prop `initialRiderId?: string` = the opening order's planned rider when he is active (preselected, the cashier may pick another); other candidate rows show "Rider tay: Asif". Dispatcher waiting list: "Rider tay: Asif" label; its "Rider out" opens the dialog with the plan. Every other hand-over behaviour unchanged |
| F-7 | `order/CartPanel.tsx`, `order/send-utils.ts`, `pay/PayDialog.tsx`, `pay/pay-plan.ts` | `CustomerFlag`: "Blacklist: {blacklist_reason ?? note}". One helper `blacklistRule(customer, orderType)` gives: Market Delivery type disabled for him ("Blacklist: Market Delivery band"); for DELIVERY, **Send** and Quick Order unpaid disabled with "Blacklist: pehle payment (Pay & Send)", **Pay & Send** enabled; Credit method hidden in the Pay dialog for him (also pay later). The server 409 `CUSTOMER_BLACKLISTED` (e.g. blacklisted on another POS meanwhile) re-reads the customer and shows the same text. Delivery-like cart: optional **"Rider tay"** select (with `pos.delivery.handover`), sent as `planned_rider_id` |
| F-8 | `order/CustomerQuickAdd.tsx`, `pay/CustomersPage.tsx` | quick-add / large form: ticking Blacklist shows "Wajah (zaroori)" and sends `blacklist_reason`; the tick label becomes "Blacklist (laal nishan; udhaar / Market Delivery band; delivery sirf pehle payment)". Customers screen: badge with reason, by, when; set (with reason) and remove (with `customer.credit.manage`) through B2 / A7 |
| F-9 | `api.ts`, `types.ts`, `messages.ts` | the shapes and codes of section 5; texts above (append-only 1.11 block) |

Owner sees (screenshots 1366×768, light and dark) before the frontend merge: the Register bar with the three buttons; Blacklist list as Cashier (no remove) and as Manager; Naya blacklist with the reason; Counter with a blacklisted customer on Delivery (Send disabled, Pay & Send on, no Credit); Customer addresses; Rider aur area with a plan and the correction dialog (area change with new charge); hand-over with the planned rider preselected.

## 7. Speed and live (ADR-0021)

- B1 uses `pos_customer_blacklisted_idx` (partial); under 200 ms (95 %).
- Plan and correction publish the order's POS_ORDER row (version bump, as PKQ-41); every open Counter / Dispatcher / Rider aur area window updates the row in under 1 s; no screen reloads. `planned_rider_id` adds about 55 bytes to the row: re-check the 1 KB worst case (pos-5-contract 21.2) and keep `names_omitted` working (test).
- Blacklist set / remove: no live event (customers are read on demand, as 1.2 7); a Counter that already picked the customer learns it on the next search or from the 409 on send.

## 8. Must / Must not / Done when

Must: sections 2, 4, 5, 6; one search WHERE builder; one `setBlacklist`; one credit helper; one charge-now function; the hand-over route and unit of work unchanged; the PKQ-41 checks reused for the correction; history append-only; every change audited with who / when / reason.
Must not: block a blacklisted customer's takeaway or non-credit payment; backfill reasons or link old orders; edit or delete a plan, correction or charge-change row; change any order column other than area, area charge and address, and those only through a correction; let a plan move money, mark Done or create a hand-over; change `pos_order_delivery_charge`, `REPORT_SQL`, `pos-5-contract.md`; show blacklist / address / plan on department screens; add a permission or dependency.
Done when: migration proof 4.5 on a disposable database; backend typecheck, lint and **all** tests pass; frontend typecheck, lint, all unit tests and build pass on Node 24; the new tests of section 9 pass; existing tests changed only where the new rules require (expected: tests that send an unpaid delivery or credit for a blacklisted customer; the CustomerFlag text; the bar's button count); screenshots (Master); two independent reviewers PASS on the exact commit; the PENDING answers recorded before Part B merges.

## 9. Test list

DB / migration: section 4.5, plus: runtime role cannot UPDATE `pos_order.delivery_address` without a correction, cannot write `blacklisted_at`, cannot UPDATE / DELETE plan or correction rows.
API:
- B1: only blacklisted, own branch, search by phone / name, paging; legacy row with NULL reason listed.
- B2: Cashier sets with reason → 200, audit before / after, by = Cashier; without reason → 400; again → 409 `ALREADY_BLACKLISTED`; Cashier removes → 403; Manager removes → 200, columns NULL, audit; remove when not blacklisted → 200 no audit; other branch → 404. A2 with `blacklisted: true` without reason → 400; A7 set / remove go through the same path (same audit shape).
- Order rules: blacklisted + DELIVERY Send → 409 `PAY_FIRST`, nothing written; Pay & Send cash → 201 paid; Pay & Send credit → 409 `NO_CREDIT`; Market Delivery → 409 `NO_MARKET_DELIVERY`; takeaway unpaid → 201; Quick Order and held-draft send paths → same as Send; pay later credit on an order sent before the blacklist → 409; credit request → 409; approval of a pending request after blacklist → 409; collection from him → 201 (unchanged); not blacklisted → every existing test unchanged.
- B3: plan, change, clear; history rows; Done-not-handed order → 200; dine-in → 409; handed over → 409; inactive rider → 409; stale expected → 409 `PLANNED_RIDER_CHANGED`; without `pos.delivery.handover` → 403; order create with `planned_rider_id` (and 403 without the permission, 400 on takeaway); live row carries it; hand-over with another rider → 201 and the plan stays as history; hand-over money, slip, Done unchanged (regression).
- B4: area change → order area / area charge / address updated, correction row, charge now = new area charge; with a prior PKQ-41 lowering → one linked charge row, bill on pay later uses the new charge; address only → charge unchanged, no charge row; raise allowed by area; paid / handed over / credit pending / cancelled / no area → the PKQ-41 codes; stale `expected` → 409 `DELIVERY_CHANGED`; area charge changed in setup → 409 `DELIVERY_CHARGE_CHANGED`; same → 400; without `pos.delivery.charge.edit` → 403; hand-over after a correction uses the new area's return minutes for `due_at` and the new charge in `amount_due`; customer copy and rider slip print the new address; pending discount approval becomes stale as with PKQ-41; audit row.
- B5 / B6: candidate rows carry area, address, charge now, plan; order detail carries corrections; Dispatcher waiting list carries the plan.
Frontend: bar buttons by permission; Blacklist list, remove only for Manager, set with required reason, 409 text; Customer addresses search → list → add, edit only for Manager; Rider aur area rows live, plan save per row, errors per row, correction button rules; correction dialog: new charge shown on area change, reason required, conflicts re-show values; hand-over preselects the plan and allows another; Dispatcher label; Cart: blacklisted Delivery disables Send / Quick Order, Market Delivery disabled, Credit hidden in Pay; quick-add reason required when ticked; CustomerFlag reason text; order detail correction lines.

## 10. Money and review gate

**Money-related** (customer credit refused, pay-first delivery, delivery charge changed by an area correction, permissions that control them): **two separate reviewers**, one QA and one Security / Review (combined-gate exception, 2026-12-14). The Security reviewer checks in particular: the only relaxation of `pos_guard_order` / `pos_guard_order_delivery` is `pos_order_delivery_corrected` (three columns, matching correction row of this transaction); the runtime `UPDATE` grant on those three columns cannot be used without a correction; a blacklisted customer can get no credit through any path (pay later, Pay & Send, credit request, approval) and no unpaid delivery commits; the charge after a correction comes only through `pos_order_delivery_charge` and the linked row; no history row can be edited or deleted; a Cashier cannot remove a blacklist; 409 details carry no credit fields; Down refuses with 1.11 records and restores the exact previous bodies.

## 11. PENDING owner answers and what changes otherwise

- **PKQ-62 (built: b).** *(a) warn only*: drop 4.1 parts 2 and 3 (the `pos_guard_order_customer` replacement, `pos_guard_blacklist_credit`, the pay-first trigger), the `CUSTOMER_BLACKLISTED` checks and the F-7 send / credit rules; the badge stays; about half a day removed. *(c) Manager / Owner password to take his order*: no pay-first trigger; the order create takes an `approver` (1.8 popup, purpose `BLACKLIST_ORDER`, permission to be decided by the owner) recorded on the order; a new identity purpose (1.10 H-1 pattern); about a day.
- **PKQ-150 (built: b).** *(a) only Owner / Manager set and remove*: B2 set needs `customer.credit.manage`; A2 / A8 refuse `blacklisted: true` from a caller without it (403); the quick-add tick is hidden for Cashiers; no schema change; about an hour. *(c) as today, reason optional*: the trigger no longer requires a reason (by / at still stamped); A2 / A7 accept no reason; B2 set needs `customer.credit.manage` (cashier only at add time); about an hour.
- **PKQ-151 (built: b).** *(a) no planned rider*: drop 4.1 part 4, B3, `planned_rider_id` (order create, live row, candidates, dispatcher), F-6 preselect and the cart picker; F-4 keeps the list with **Hand over** and the correction button; about half a day removed.
- **PKQ-152 (built: a).** *(b) address / landmark only*: B4 body without `delivery_area_id` change (`new_area_id` must equal old; CHECK `new_area_id = old_area_id`), no charge row, part 5b dropped, D-14 label "…, or correct its address"; about two hours. *(c) nothing changes after send*: drop 4.1 part 5 entirely (table, helper, the two guard replacements, the `pos_order` UPDATE grant), B4, F-5; the order guards stay untouched; about a day removed.

DEFAULTs (Architect / Master) the owner sees in the design, not separate questions: D-2 pending-request case; D-4 orders sent before the blacklist stay as they are; D-5 legacy rows keep NULL reason; D-7 no in-place reason edit; D-10 paid orders may be planned; D-13 charge reset row.

## 12. Risks

- **Pending answers**: Part B (section 3.3) may be built but not merged until the four answers are in; a different answer removes a sub-part (section 11).
- **Function bodies copied**: `pos_guard_order()` (last written 202612140010), `pos_guard_order_delivery()` and `pos_guard_order_customer()` (202612240010) and `pos_money_audit_action` (202612300010) are replaced with their current text plus named lines; a parallel thread that replaces any of them first forces a re-copy at merge (grep main before merging).
- **Runtime grant on three `pos_order` columns**: guarded by two triggers; tests prove a bare update fails.
- **Blacklisted after send**: an unpaid delivery sent before the blacklist can still go with a rider and be paid cash; only credit is refused (D-4).
- **Pending credit request** of a customer blacklisted meanwhile cannot be approved (409); the Manager must reject it.
- **POS-5 reports** list the linked charge row of an area correction as a delivery charge change (with the correction's reason); it may be a raise. `correction_id` lets a later report label it; `REPORT_SQL` is not changed here.
- **Live row size**: `planned_rider_id` adds ~55 bytes to POS_ORDER; the 1 KB budget test must still pass.
- **Shared files**: `RegisterBar.tsx` (1.10), `CartPanel.tsx`, `OrderDetail.tsx`, `PosPage.tsx` (Counter thread; one engineer at a time), `HandoverDialog.tsx`, `Dispatcher.tsx`, `messages.ts`, `types.ts` (append only).
- **Migration number** 202612310280 (coordinator allotment); renumber above main's highest at merge.
- **Mahir fields not verified in the repository** (screen list evidence gap): the fields follow the owner-approved design artifact.
