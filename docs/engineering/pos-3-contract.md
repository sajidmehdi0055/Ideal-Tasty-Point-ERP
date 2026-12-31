# POS-3 contract: bill, payments, Pay & Send, receipt and token, cashier shifts, customer credit

Status: **DESIGN + CONTRACT for the parallel build** (Backend, Frontend-POS). Nothing here is built yet.
Date: 2026-12-11. Author: Architect / DB agent for the Master. Branch `feat/pos-3` (from `feat/pos-2` 381c74c: POS-1 + POS-2 built and reviewed; main with POS-2 merged in at 08a1113).
**Revision 2 (2026-12-11, evening):** the owner's answers PKQ-35 … PKQ-38 (question form, about 14:30; O-3, O-4, O-6, O-8 resolved; **PKQ-38 changes the contract: a collection above the outstanding becomes an advance**), the independent Security design review of c63c959 (**PASS WITH NOTES**: M-1, M-2, MINOR-1 … MINOR-7 and the notes, all applied; 17) and the POS-2 re-check follow-ups for this build (15, items C-a … C-f). Every changed SQL block re-tested (2.6).
Binding sources: [pos-kds-purchaser-plan.md](pos-kds-purchaser-plan.md) (A.3, A.7, B.5 R-40 … R-51, R-75, C.0, the POS-3 section; names and columns may change, rules may not); [pos-2-contract.md](pos-2-contract.md) (all; 2.4 lock order, 6.1 idempotency, 9 live data, 12.4 `createOrderInTransaction`, 16 – 20 build and review notes) and the POS-2 code in `backend/src/pos`, `frontend/src/features/pos`; ADR-0005 (own logins, separation of duties); ADR-0014 / ADR-0015 (sessions, matrix); ADR-0021 (speed); ADR-0022 (LAN, plain HTTP); [live-data-events-contract.md](live-data-events-contract.md); [notifications-p1a-contract.md](notifications-p1a-contract.md) and [notifications-p1b-contract.md](notifications-p1b-contract.md) (the approval notification of 9); [pos-waiter-kitchen-module.md](../requirements/pos-waiter-kitchen-module.md) (POS-28 … POS-30, POS-38 … POS-47).

Marks: **[technical]** = a routine technical choice made here; **[DEFAULT]** = a business-facing default chosen by the Architect or the Master as the safest reading, which the Master (and the owner) may change; every DEFAULT is listed in section 16. Rule ids (R-nn, PKQ-nn) are the plan's.

Contents: 0 Owner answers · 1 Scope · 2 Database (exact SQL) · 3 Rules and where each is enforced · 4 Roles and permissions · 5 Money rules (bill, tax, payment, cash account, credit) · 6 API · 7 Pay & Send · 8 Shifts and day close · 9 Customer credit, approval over the limit, collection · 10 Receipt, token slip, printing · 11 Live data · 12 Audit · 13 Frontend · 14 Acceptance tests and speed · 15 Parallel build split · 16 Open points · 17 Security design review of c63c959 and how each finding is applied · 18 Build notes (backend): the Security re-review of revision 2 and the build's deviations · 19 Build notes (frontend-POS) · 20 Integration notes.

---

## 0. Owner answers this contract is built on

| Point | Owner's answer (2026-12-11) | Effect here |
|---|---|---|
| **PKQ-05** when payment is taken | "1 aor 2 both . Single button pr payment bhe ho jay aor order bhe" | **One "Pay & Send" button**: one request, one transaction creates the order, takes the payment and sends the tickets; idempotent (7). **And** send first, pay later for every order type (dine-in, delivery; takeaway too, then it is on the unpaid list). R-43 |
| **PKQ-27** item after a paid bill | "Naya chhota order banayein" — "Paid bill kabhi nahi badalta; naya token, naya bill." | A paid bill never changes; nothing is added to a paid order (`409 ORDER_PAID`, database guard); a forgotten item is a new small order. R-49 |
| **PKQ-06** shift | Picked "Cashier khud shift band kare" — "Hisaab dekh kar; Manager baad mein dekhe." | The cashier **sees the system figures** (expected cash) and **closes his own shift**; a Manager / Owner **reviews later** (8). Replaces the plan's blind count and "a cashier cannot close his own shift" (plan R-51, A.7 point 1–2, POS-3 acceptance 7: superseded). DEFAULT (Master): float typed by the cashier; cash in / out with a reason; counted vs expected, difference stored; one open shift per cashier **and** per counter; payments need an open shift |
| **PKQ-07** tax | "Tax abhi ni ha magr bad ma lagna ga" | No tax now: a tax setting, **off by default**, switched on later (inclusive / exclusive, rate, label) without a rebuild; a bill shows a tax line when it is on (5.1). R-45 |
| **PKQ-08** credit (udhaar) | "Jis customer ko allow ho ga Sirf usi ko udhar dia ja saky ga us ki limit k mutabiq" | Credit only to customers marked credit-allowed, within their limit (9). DEFAULT (Master): customer records (name, phone unique per branch, credit allowed, limit), outstanding = the sum of an append-only ledger; no per-bill approval within the limit |
| **PKQ-32** over-limit credit bill | Picked "Owner/Manager ijazat se ban sake" — "Phone par Approve wali notification jayegi." | Over the limit the bill is **not simply refused**: the cashier asks for approval; an approval notification goes to Owner / Manager (P1 notifications, in-app and phone; **no lock-screen Approve** for money, Security M-2: on the phone Approve opens the request in the app with its figures) (9.2). DEFAULT (Master): the order waits "approval pending", not paid; the cashier may switch to cash / card, which cancels the request; Approve completes the credit payment (idempotent, re-checked under lock, refused as stale when the customer's balance rose or his limit fell since the request, Security M-1; this bill only, the limit does not change); Reject leaves it unpaid; all audited; the pending state shows live on the POS |
| **PKQ-33** who sets credit | Owner and Manager set credit-allowed and the limit (`customer.credit.manage`), every change recorded, the Owner can take it away from a Manager | CONFIRMED. 4.2, 12 |
| **PKQ-34** collection | Until the Recovery app exists, credit is collected **at the POS** into the receiving cashier's shift; each customer's old balance is entered **once** before the trial as an opening balance by Owner / Manager, with a record | Ledger kinds OPENING, CHARGE, COLLECTION, append-only, balance = sum (9.3, 9.4). DEFAULT (Security MINOR-1): the opening balance only while the customer has no ledger entry |
| **PKQ-35** (O-3) kitchen while approval waits | Picked "Haan, kitchen shuru kare (Recommended)" — "Customer intezar na kare; manzoori na mile to cashier cash/card le." | CONFIRMED: Pay & Send with "Ask for approval" sends the tickets at once; the payment waits; on Reject the cashier takes cash / card (7.2, 9.2) |
| **PKQ-36** (O-4) note on a cash difference | Picked "Haan, lazmi (Recommended)" — "Manager baad mein dekhe." | CONFIRMED: closing a shift with a difference ≠ 0 needs the cashier's reason (`400 CLOSE_NOTE_REQUIRED`); the Manager sees it at review (8.4) |
| **PKQ-37** (O-6) rounding | Picked "Nahi, jaisa bane (Recommended)" — "Abhi tax nahi, qeematein poore rupay mein hain." | CONFIRMED: the bill total is not rounded to whole rupees (5.1) |
| **PKQ-38** (O-8) paying more than the outstanding | Picked "Advance ban jaye" (**not** the recommendation) — "Agle udhaar se kat jaye." | CONFIRMED: a collection above the outstanding is accepted; the customer's **balance goes below zero (advance)**; the next credit charges use the advance first. DEFAULT (Master): the outstanding shows 0 with "advance Rs X"; the limit check uses the balance, so an advance adds headroom; the advance appears in the reports (POS-5); an advance only for an active, credit-allowed customer (a collection that would leave an advance needs a credit customer: `409 ADVANCE_NOT_ALLOWED`); `COLLECTION_EXCEEDS_OUTSTANDING` removed (9.3, 9.5) |
| Cash work (R-31, R-61) | Every POS does full cash work; a payment goes into the receiving cashier's account (his shift) | Bills, payments and collections are written in the **receiving** cashier's open shift; the sale still belongs to the order's counter (R-64). POS-4's rider payment at any POS is an ordinary payment in the receiving shift (no change needed) |
| Payment methods | Cash, card (manual, no terminal), credit; split across methods (DEFAULT allowed); change due for cash | 5.2. R-40 also confirms online methods: the Owner / Manager may add named ONLINE methods |
| Discounts, cancellations | POS-5 | Hooks only: `pos_bill.discount_total` (always 0 here), bill `status` PAID only (POS-5 adds VOID), 1.2 |
| Receipt / token print | 80 mm thermal through the browser print, Urdu names, token big | 10 (DEFAULT design) |

The other owner decisions of POS-2 stand (Cashier closes the day, PKQ-28; screens stay signed in, PKQ-29; ticket header, PKQ-30; hand-over without Ready, PKQ-31).

---

## 1. Scope

### 1.1 In scope

Bill settings (tax off by default, receipt header / footer; totals not rounded, PKQ-37); payment methods (Cash, Card, Credit seeded; named Card / Online methods added by Owner / Manager; reference required per method); **Pay & Send** (one transaction: order + payment + tickets); **pay later** for any unpaid order (dine-in, delivery, takeaway), with the **unpaid orders list**; split payment (cash with tendered amount and change, card / online with optional or required reference, credit); bill numbers; the bill printed before payment for dine-in ("UNPAID BILL"); the receipt with the token big; the token slip for "Send without payment"; reprint "DUPLICATE" (counted, audited); cashier **shifts** (open with float, cash in / out with a reason, figures visible to the cashier, close by the cashier with counted vs expected and the difference, close of a shift left open by a Manager / Owner, review by a Manager / Owner); **customers** with credit allowed and limit (PKQ-33), the **customer ledger** (opening balance, credit charge, collection), **credit within the limit** without approval, **credit over the limit with Owner / Manager approval** by notification (PKQ-32), **collection at the POS** (PKQ-34) with **advance** when a customer pays more than he owes (PKQ-38); day close refused while a shift is open or an order is unpaid (extends POS-2's close); adding items refused on a paid order (R-49) and while a credit approval is pending.

### 1.2 Out of scope (and the hook left for each)

| Out | Slice | Hook |
|---|---|---|
| Discounts, cancellations, refunds, void of a paid bill | POS-5 | `pos_bill.discount_total` (CHECK = 0 now) is already in the tax base and the total; bill `status` CHECK has only PAID (POS-5 widens with VOID and relaxes `pos_bill_one_per_order` to "one PAID bill"); refunds are negative payments / cash entries of a new kind; `pos_order.paid_at` "stays paid" rule is replaced by POS-5's void |
| Riders, hand-over to a rider, rider outstanding | POS-4 | A rider's payment at any POS is `POST /api/pos/orders/:id/payments` in the receiving cashier's shift (R-61): no change to the tables. POS-4 adds its own handover table and a rule "no items added after handover" |
| Day report, sales reports | POS-5 | Bills carry `business_day_id` (the day of the money), `pos_counter_id` (where it was paid) and the order (its counter = where it was sold, R-64); shifts carry expected / counted / difference |
| Tax authority connection, tax on payment method | Later (PQ-15 / PKQ-07) | The tax setting and bill snapshot (5.1) |
| Card terminal connection, cash drawer kick | — | Manual card; the drawer opens through the printer driver (plan D.3) |
| Customer display, split bill between guests, service charge | — | R-48 |
| Recovery app (collection outside the POS), credit ADJUSTMENT, paying an advance back in cash (O-25) | Recovery / later | Ledger `kind` CHECK widened by a later migration; the ledger rules of 9.1 stay |
| One-tap credit approval on the phone's lock screen (Security M-2) | later, if the owner asks (O-26) | the P1b token CHECK keeps `REQUISITION` only; a later migration widens it with a decision showing only "CR-12 · Rs 1,700 credit · POS 2" |
| Stock | POS-6 | none |

**Module:** POS (`backend/src/pos/`, `frontend/src/features/pos/`). Platform changes: the notification event types and their entity type (9.2) in `backend/src/notifications/` and the outbox writer; the live POS_ORDER row gains one field (11). Nothing from Inventory is read or written. **Customers and their ledger live in the POS module** until the Recovery app exists (open point O-13: the requirements' POS-47 said Accounts / Recovery owns the balance).

---

## 2. Database

### 2.1 Tables (summary)

| Table | Purpose | Key rules |
|---|---|---|
| `pos_setting` (changed) | + `tax_mode` (NULL = no tax, default), `tax_rate`, `tax_label`, `receipt_header`, `receipt_footer` | mode, rate and label all set or all NULL; rate 0 < r < 100 |
| `pos_payment_method` | Cash, Card, Credit (seeded per branch), named Card / Online methods | one CASH and one CREDIT per branch; CASH never switched off; kind never changes; reference only for CARD / ONLINE; unique name (`pos_name_key`); never deleted |
| `pos_customer` | name, phone (key = digits, +92 / 0092 / 92 → 0), credit allowed, limit, note, active | phone unique per branch; never deleted; outstanding never stored |
| `pos_shift` | the cashier's shift at a counter in the open day | one OPEN per cashier and per counter; opens only in the OPEN day (day row read FOR SHARE) on an active counter; FLOAT entry required (deferred); OPEN → CLOSED with expected = Σ cash account, counted, difference; no close while a credit request of it is pending; CLOSED never changes except one review by someone who is neither its cashier nor its closer; never reopened |
| `pos_doc_counter` | per branch and kind (BILL, CREDIT_REQUEST, COLLECTION) | from 1, +1, each drawn number used (deferred) |
| `pos_bill` | the paid bill of an order (one per order) | written once, in an open shift by its cashier, in the shift's day and counter; subtotal = order total; tax and total by `pos_bill_tax` with the setting of that moment; Σ parts = total, the order paid, cash parts in the account, credit parts in the ledger, no pending credit request (deferred); only `reprint_count + 1` afterwards |
| `pos_payment` | one row per part | only with its bill in its transaction; active method under its current name; reference when required; CASH tendered ≥ amount and change = tendered − amount; CREDIT with a customer; ≤ 1 CASH and ≤ 1 CREDIT per bill; insert-only |
| `pos_credit_request` | over-limit credit approval (PKQ-32) | only over the limit; by the cashier of an open shift, for an order of the OPEN day; records the customer's balance and limit of that moment (checked under the customer's lock) and a plan with exactly one CREDIT part of its amount and customer; one PENDING per order; PENDING → APPROVED (names the bill written in the approving transaction) / REJECTED / CANCELLED; nobody decides his own; never changes afterwards |
| `pos_credit_collection` | a credit customer pays back at a POS (PKQ-34); more than he owes becomes an advance (PKQ-38) | in an open shift by its cashier; CASH / CARD / ONLINE; ledger row and (cash) account entry required (deferred); Idempotency-Key; insert-only |
| `pos_cash_entry` | the cashier's account (R-50): FLOAT, SALE, COLLECTION, CASH_IN, CASH_OUT | only into an OPEN shift, only by its cashier; SALE = a cash part, COLLECTION = a cash collection; CASH_IN / OUT with reason and retry key; the drawer never below zero; insert-only |
| `pos_customer_ledger` | OPENING, CHARGE, COLLECTION | entry number and running balance computed under the customer's row lock; balance < 0 = advance (PKQ-38); OPENING only as the customer's first entry, with a note; CHARGE only to an active, credit-allowed customer, with balance after ≤ limit, or with this bill's APPROVED request whose recorded balance and limit are not stale; COLLECTION below zero (advance) only for an active, credit-allowed customer; insert-only |
| `pos_payment_request` | `Idempotency-Key` of "pay later" | names the bill (paid) or the credit request (202, waiting); insert-only |
| `pos_money_audit` | shift, bill, customer, payment-method, credit-request, collection actions | append-only; actor, role, session |
| `pos_order` (changed) | + `paid_at` | starts unpaid; set once, only with a bill (deferred both ways); a paid order stays paid and gets no items; a Done order may still be paid; no items while a credit request is pending |
| `pos_business_day` (changed guard) | | close refused while a shift of the day is OPEN or an order of the day is unpaid (POS-2 rule "all Done" kept) |
| `outbox_event`, `notification`, `notification_action` (changed CHECKs) | entity type `POS_CREDIT_REQUEST` | `notification_action_token` **unchanged** (`REQUISITION` only): no lock-screen token for a credit approval (Security M-2) |
| `pos_bill` / `pos_credit_request` guards | | only for an order of the OPEN business day (Security MINOR-6: orders left unpaid in days closed before POS-3 are not paid in POS-3, `409 ORDER_DAY_CLOSED`; POS-4 changes the rule for riders) |

Money `numeric(14,2)`; ids `uuid` made by the service; child rows reach parents through composite foreign keys with `branch_id`; nothing of POS-3 is ever deleted (triggers refuse DELETE / TRUNCATE for every role, the schema owner included).

### 2.2 Migration `backend/migrations/202612140010_pos_bills_payments_shifts.sql` (copy exactly)

**Checked 2026-12-11 (revision 2, re-run in full)** on PostgreSQL 16.15 with throwaway `pos3arch2_*` databases built from **all 28 repo migrations** of this branch at 08a1113 (main with POS-2 merged; incl. `202612130005`, `202612130010`, `202612130020`) plus this file, `scripts/runtime-grants.sql` + 2.3 granted to a non-owner runtime role (all dropped afterwards). Up applies; Down on a database without POS-3 data restores a schema **identical** to the one before Up (`pg_dump -s -x`, ignoring pg_dump's random `\restrict` lines) and the same 68 `role_permission` rows; Up applies again; Down refuses with data (shifts / bills, customers) and after a user changed a seeded payment method. **As the runtime role**, two happy paths (2.6, now with the advance, the non-stale approval and the 202 retry row) and **164 refusal cases** each refused for the intended reason (2.6), **13 concurrency races** with two real sessions and a five-writer contiguity run (2.6), and the upgrade case of review MINOR-6 (2.6). The tax function is unchanged since the first check (25 005 BigInt + 100 005 numeric cases, 0 differences); not re-run. Each migration runs in its own transaction (node-pg-migrate default; Down's `LOCK TABLE` needs it). **Upgrade:** run this migration with **no OPEN business day** (close the day under POS-2 first): orders of earlier days stay unpaid without a bill (POS-2 closed days with unpaid orders) and are not paid in POS-3 (`409 ORDER_DAY_CLOSED`, bill guard); an order of an OPEN day at migration time would be unpaid and stop that day's close until it is paid.

```sql
-- Up Migration
-- POS-3 (docs/engineering/pos-3-contract.md; plan docs/engineering/pos-kds-purchaser-plan.md
-- C.0, POS-3; owner answers 2026-12-11: PKQ-05 Pay & Send and pay later,
-- PKQ-06 the cashier closes his own shift seeing the figures, PKQ-07 no tax
-- now but a setting, PKQ-08 credit only to credit-allowed customers within
-- their limit; PKQ-32 a credit bill over the limit needs an Owner / Manager
-- approval by notification; PKQ-33 who sets credit; PKQ-34 collection at the
-- POS and opening balances; PKQ-38 paying more than the outstanding leaves an
-- advance (a balance below zero); Security design review of the first
-- contract: stale approvals refused, no lock-screen token for credit, the
-- opening balance only as the first entry, the shift reviewer is neither its
-- cashier nor its closer, the credit request records the balance and limit
-- of its moment, pay later's approval path has a retry record, only orders of
-- the OPEN day are paid): bill settings (tax off), payment methods,
-- customers and their append-only credit ledger (opening, charge,
-- collection), credit approval requests, credit collections, cashier shifts
-- and their append-only cash account, bills, payments, document numbers,
-- retry identities, the money audit; the notification entity type
-- POS_CREDIT_REQUEST; orders get
-- paid_at; the order and business-day guards are re-created with every POS-2
-- rule unchanged plus the payment rules. No stock effect, nothing from
-- Inventory.
-- Additive: new tables, columns, functions and triggers; pos_guard_order and
-- pos_guard_business_day are re-created (POS-2 text + POS-3 rules); no
-- existing row changes except the seeded payment methods and permissions.

-- 1. Bill settings (one row per branch, POS-2 pos_setting): tax OFF by
-- default (PKQ-07: "Tax abhi ni ha magr bad ma lagna ga"): tax_mode NULL =
-- no tax line. Switched on later with a mode, a rate and a label, without a
-- rebuild. Receipt header / footer text.
ALTER TABLE pos_setting
  ADD COLUMN tax_mode text CHECK (tax_mode IN ('EXCLUSIVE', 'INCLUSIVE')),
  ADD COLUMN tax_rate numeric(5,2) CHECK (tax_rate > 0 AND tax_rate < 100),
  ADD COLUMN tax_label text CHECK (tax_label IS NULL OR (char_length(tax_label) BETWEEN 1 AND 20 AND tax_label = btrim(tax_label))),
  ADD COLUMN receipt_header text CHECK (receipt_header IS NULL OR (char_length(receipt_header) BETWEEN 1 AND 300 AND receipt_header = btrim(receipt_header))),
  ADD COLUMN receipt_footer text CHECK (receipt_footer IS NULL OR (char_length(receipt_footer) BETWEEN 1 AND 200 AND receipt_footer = btrim(receipt_footer))),
  ADD CONSTRAINT pos_setting_tax CHECK ((tax_mode IS NULL) = (tax_rate IS NULL) AND (tax_mode IS NULL) = (tax_label IS NULL));

-- The tax of a bill, exactly (integer paisa, half up), the same algorithm as
-- the service and the browser (contract 8.2): EXCLUSIVE tax = base x rate;
-- INCLUSIVE tax = base - base / (1 + rate); no tax -> 0.
CREATE FUNCTION pos_bill_tax(p_base numeric, p_mode text, p_rate numeric) RETURNS numeric
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT (CASE p_mode
    WHEN 'EXCLUSIVE' THEN div(2 * (p_base * 100) * (p_rate * 100) + 10000, 20000)
    WHEN 'INCLUSIVE' THEN p_base * 100
      - div(2 * (p_base * 100) * 10000 + (10000 + p_rate * 100), 2 * (10000 + p_rate * 100))
    ELSE 0 END / 100)::numeric(14,2)
$$;

-- 2. Payment methods (R-40, R-41): CASH and CREDIT once per branch, CARD and
-- ONLINE named by the Owner / Manager. Kind fixed; never deleted; CASH never
-- switched off (R-31: every POS does cash work). A reference can be required
-- only for CARD / ONLINE.
CREATE TABLE pos_payment_method (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  kind text NOT NULL CHECK (kind IN ('CASH', 'CARD', 'ONLINE', 'CREDIT')),
  reference_required boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,   -- NULL: made by the system (seed / day start)
  updated_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_payment_method_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_payment_method_id_kind_unique UNIQUE (id, branch_id, kind),
  CONSTRAINT pos_payment_method_reference CHECK (kind IN ('CARD', 'ONLINE') OR NOT reference_required),
  CONSTRAINT pos_payment_method_cash_active CHECK (kind <> 'CASH' OR active)
);
CREATE UNIQUE INDEX pos_payment_method_name_key_unique ON pos_payment_method (branch_id, pos_name_key(name));
CREATE UNIQUE INDEX pos_payment_method_one_cash ON pos_payment_method (branch_id) WHERE kind = 'CASH';
CREATE UNIQUE INDEX pos_payment_method_one_credit ON pos_payment_method (branch_id) WHERE kind = 'CREDIT';
CREATE INDEX pos_payment_method_list_idx ON pos_payment_method (branch_id, sort_order, lower(name), id);

-- Masters of POS-3 (methods, customers): identity, branch, creator and
-- creation fixed; kind fixed; updated_at stamped.
CREATE FUNCTION pos_guard_money_master() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'A % keeps its id, branch, creator and creation time', TG_TABLE_NAME;
  END IF;
  IF TG_TABLE_NAME = 'pos_payment_method' THEN
    IF NEW.kind IS DISTINCT FROM OLD.kind THEN
      RAISE EXCEPTION 'A payment method keeps its kind';
    END IF;
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_payment_method_guard BEFORE UPDATE ON pos_payment_method FOR EACH ROW EXECUTE FUNCTION pos_guard_money_master();
CREATE TRIGGER pos_payment_method_no_delete BEFORE DELETE ON pos_payment_method FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_payment_method_no_truncate BEFORE TRUNCATE ON pos_payment_method FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- Starting methods for every branch that has users; a branch without them
-- gets them at its first day start (service, ON CONFLICT DO NOTHING).
INSERT INTO pos_payment_method (id, branch_id, name, kind, sort_order)
SELECT gen_random_uuid(), b.branch_id, m.name, m.kind, m.sort_order
FROM (SELECT DISTINCT branch_id FROM app_user) b
CROSS JOIN (VALUES ('Cash', 'CASH', 1), ('Card', 'CARD', 2), ('Credit (udhaar)', 'CREDIT', 9)) AS m(name, kind, sort_order);

-- 3. Customers (PKQ-08): name, phone unique per branch (by its digits,
-- +92 / 0092 / 92 written as 0), credit allowed, credit limit. Never deleted.
-- The outstanding is never stored: it is the balance of the ledger (4).
CREATE FUNCTION pos_phone_key(p_phone text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT CASE
    WHEN d ~ '^0092[0-9]{10}$' THEN '0' || substr(d, 5)
    WHEN d ~ '^92[0-9]{10}$' THEN '0' || substr(d, 3)
    ELSE d END
  FROM (SELECT regexp_replace(p_phone, '[^0-9]', '', 'g') AS d) s
$$;

CREATE TABLE pos_customer (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60 AND name = btrim(name)),
  phone text NOT NULL CHECK (phone ~ '^[+]?[0-9][0-9 -]{5,18}[0-9]$'),
  phone_key text GENERATED ALWAYS AS (pos_phone_key(phone)) STORED,
  credit_allowed boolean NOT NULL DEFAULT false,
  credit_limit numeric(14,2) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 200 AND note = btrim(note))),
  active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_customer_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX pos_customer_phone_unique ON pos_customer (branch_id, phone_key);
CREATE INDEX pos_customer_name_idx ON pos_customer (branch_id, lower(name), id);
CREATE TRIGGER pos_customer_guard BEFORE UPDATE ON pos_customer FOR EACH ROW EXECUTE FUNCTION pos_guard_money_master();
CREATE TRIGGER pos_customer_no_delete BEFORE DELETE ON pos_customer FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_customer_no_truncate BEFORE TRUNCATE ON pos_customer FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 4. Business day <- shifts (R-50, PKQ-06): one OPEN shift per cashier and one
-- per counter; a shift opens only in the OPEN day (the day row is read FOR
-- SHARE, so a concurrent day close waits or wins); OPEN -> CLOSED (by the
-- cashier himself or a pos.shift.manage holder; expected = the sum of its cash
-- account, counted and difference stored); a CLOSED shift never changes except
-- one review (reviewed_by / at / note) by someone who is neither its cashier
-- nor the person who closed it (ADR-0005; review MINOR-2).
CREATE TABLE pos_shift (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  business_day_id uuid NOT NULL,
  pos_counter_id uuid NOT NULL,
  cashier_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  opening_float numeric(14,2) NOT NULL CHECK (opening_float >= 0),
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expected_cash numeric(14,2),
  counted_cash numeric(14,2) CHECK (counted_cash >= 0),
  cash_difference numeric(14,2),
  close_note text CHECK (close_note IS NULL OR (char_length(close_note) BETWEEN 1 AND 300 AND close_note = btrim(close_note))),
  closed_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  closed_at timestamptz,
  reviewed_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  reviewed_at timestamptz,
  review_note text CHECK (review_note IS NULL OR (char_length(review_note) BETWEEN 1 AND 300 AND review_note = btrim(review_note))),
  CONSTRAINT pos_shift_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_shift_day FOREIGN KEY (business_day_id, branch_id) REFERENCES pos_business_day (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_shift_counter FOREIGN KEY (pos_counter_id, branch_id) REFERENCES pos_counter (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_shift_closed CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL)
    AND (closed_at IS NULL) = (closed_by IS NULL) AND (closed_at IS NULL) = (expected_cash IS NULL)
    AND (closed_at IS NULL) = (counted_cash IS NULL) AND (closed_at IS NULL) = (cash_difference IS NULL)
    AND (close_note IS NULL OR closed_at IS NOT NULL)),
  CONSTRAINT pos_shift_difference CHECK (cash_difference = counted_cash - expected_cash),
  CONSTRAINT pos_shift_reviewed CHECK ((reviewed_at IS NULL) = (reviewed_by IS NULL)
    AND (reviewed_at IS NULL OR status = 'CLOSED') AND (review_note IS NULL OR reviewed_at IS NOT NULL)
    AND (reviewed_by IS NULL OR (reviewed_by IS DISTINCT FROM cashier_id AND reviewed_by IS DISTINCT FROM closed_by)))
);
CREATE UNIQUE INDEX pos_shift_one_open_per_cashier ON pos_shift (cashier_id) WHERE status = 'OPEN';
CREATE UNIQUE INDEX pos_shift_one_open_per_counter ON pos_shift (pos_counter_id) WHERE status = 'OPEN';
CREATE INDEX pos_shift_day_idx ON pos_shift (business_day_id, opened_at DESC, id DESC);
CREATE INDEX pos_shift_list_idx ON pos_shift (branch_id, opened_at DESC, id DESC);
CREATE INDEX pos_shift_unreviewed_idx ON pos_shift (branch_id, closed_at DESC, id DESC) WHERE status = 'CLOSED' AND reviewed_at IS NULL;

CREATE FUNCTION pos_guard_shift() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  day_status text;
  account numeric(14,2);
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' OR NEW.closed_at IS NOT NULL OR NEW.reviewed_by IS NOT NULL OR NEW.counted_cash IS NOT NULL THEN
      RAISE EXCEPTION 'A shift starts OPEN';
    END IF;
    SELECT status INTO day_status FROM pos_business_day WHERE id = NEW.business_day_id FOR SHARE;
    IF day_status IS DISTINCT FROM 'OPEN' THEN
      RAISE EXCEPTION 'A shift opens only in the OPEN business day';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pos_counter WHERE id = NEW.pos_counter_id AND active) THEN
      RAISE EXCEPTION 'A shift opens on an active POS counter';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app_user WHERE id = NEW.cashier_id AND active AND branch_id = NEW.branch_id AND role <> 'STATION') THEN
      RAISE EXCEPTION 'A shift belongs to an active user of its branch (never a department screen)';
    END IF;
    NEW.opened_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.business_day_id IS DISTINCT FROM OLD.business_day_id OR NEW.pos_counter_id IS DISTINCT FROM OLD.pos_counter_id
     OR NEW.cashier_id IS DISTINCT FROM OLD.cashier_id OR NEW.opening_float IS DISTINCT FROM OLD.opening_float
     OR NEW.opened_at IS DISTINCT FROM OLD.opened_at THEN
    RAISE EXCEPTION 'A shift keeps its day, counter, cashier, float and opening';
  END IF;
  IF OLD.status = 'OPEN' AND NEW.status = 'OPEN' THEN
    IF (to_jsonb(NEW)) IS DISTINCT FROM (to_jsonb(OLD)) THEN
      RAISE EXCEPTION 'An open shift changes only by closing';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'OPEN' AND NEW.status = 'CLOSED' THEN
    IF NEW.reviewed_by IS NOT NULL THEN
      RAISE EXCEPTION 'A shift is reviewed after it is closed';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_credit_request WHERE shift_id = NEW.id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'A shift with a pending credit request cannot be closed';
    END IF;
    SELECT COALESCE(sum(amount), 0) INTO account FROM pos_cash_entry WHERE shift_id = NEW.id;
    IF NEW.expected_cash IS DISTINCT FROM account THEN
      RAISE EXCEPTION 'The expected cash of a closed shift is the sum of its cash account (%)', account;
    END IF;
    NEW.closed_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF OLD.status = 'CLOSED' AND NEW.status = 'CLOSED' THEN
    IF (to_jsonb(NEW) - ARRAY['reviewed_by', 'reviewed_at', 'review_note'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['reviewed_by', 'reviewed_at', 'review_note']) THEN
      RAISE EXCEPTION 'A closed shift never changes; only its review is added';
    END IF;
    IF OLD.reviewed_by IS NOT NULL THEN
      IF (to_jsonb(NEW)) IS DISTINCT FROM (to_jsonb(OLD)) THEN
        RAISE EXCEPTION 'A shift is reviewed once';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.reviewed_by IS NOT NULL THEN
      NEW.reviewed_at := clock_timestamp();
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A closed shift cannot be reopened';
END $$;
CREATE TRIGGER pos_shift_guard BEFORE INSERT OR UPDATE ON pos_shift FOR EACH ROW EXECUTE FUNCTION pos_guard_shift();
CREATE TRIGGER pos_shift_no_delete BEFORE DELETE ON pos_shift FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_shift_no_truncate BEFORE TRUNCATE ON pos_shift FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 5. Bills: one per order (POS-5 void adds more), numbered per branch (never
-- restarts, no gap), written once when the order is paid, in the paying
-- cashier's open shift; subtotal = the order's total; tax and total by
-- pos_bill_tax with the setting of that moment (snapshot). Afterwards only
-- reprint_count grows by one per "Duplicate" (R-46). discount_total is the
-- POS-5 hook (always 0 here).
-- Document numbers per branch and kind (bills, credit requests, collections):
-- start at 1, grow by one, never restart, no gap (each drawn number is used,
-- checked at COMMIT).
CREATE TABLE pos_doc_counter (
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  doc_kind text NOT NULL CHECK (doc_kind IN ('BILL', 'CREDIT_REQUEST', 'COLLECTION')),
  last_number bigint NOT NULL CHECK (last_number > 0),
  PRIMARY KEY (branch_id, doc_kind)
);
CREATE FUNCTION pos_guard_doc_counter() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.last_number <> 1 THEN
    RAISE EXCEPTION 'Document numbers start at 1';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.doc_kind IS DISTINCT FROM OLD.doc_kind
                           OR NEW.last_number <> OLD.last_number + 1) THEN
    RAISE EXCEPTION 'A document number grows by one per document';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_doc_counter_guard BEFORE INSERT OR UPDATE ON pos_doc_counter FOR EACH ROW EXECUTE FUNCTION pos_guard_doc_counter();
CREATE TRIGGER pos_doc_counter_no_delete BEFORE DELETE ON pos_doc_counter FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_doc_counter_no_truncate BEFORE TRUNCATE ON pos_doc_counter FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

CREATE TABLE pos_bill (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  bill_number bigint NOT NULL CHECK (bill_number > 0),
  order_id uuid NOT NULL,
  business_day_id uuid NOT NULL,
  shift_id uuid NOT NULL,
  pos_counter_id uuid NOT NULL,
  paid_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'PAID' CHECK (status IN ('PAID')),
  subtotal numeric(14,2) NOT NULL CHECK (subtotal >= 0),
  discount_total numeric(14,2) NOT NULL DEFAULT 0 CHECK (discount_total = 0),
  tax_mode text CHECK (tax_mode IN ('EXCLUSIVE', 'INCLUSIVE')),
  tax_rate numeric(5,2) CHECK (tax_rate > 0 AND tax_rate < 100),
  tax_label text CHECK (tax_label IS NULL OR char_length(tax_label) BETWEEN 1 AND 20),
  tax_amount numeric(14,2) NOT NULL CHECK (tax_amount >= 0),
  total numeric(14,2) NOT NULL CHECK (total >= 0),
  reprint_count integer NOT NULL DEFAULT 0 CHECK (reprint_count >= 0),
  paid_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  paid_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_bill_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_bill_number_unique UNIQUE (branch_id, bill_number),
  CONSTRAINT pos_bill_one_per_order UNIQUE (order_id),
  CONSTRAINT pos_bill_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_bill_day FOREIGN KEY (business_day_id, branch_id) REFERENCES pos_business_day (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_bill_shift FOREIGN KEY (shift_id, branch_id) REFERENCES pos_shift (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_bill_pos_counter FOREIGN KEY (pos_counter_id, branch_id) REFERENCES pos_counter (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_bill_tax_fields CHECK ((tax_mode IS NULL) = (tax_rate IS NULL) AND (tax_mode IS NULL) = (tax_label IS NULL)),
  CONSTRAINT pos_bill_tax CHECK (tax_amount = pos_bill_tax(subtotal - discount_total, tax_mode, tax_rate)),
  CONSTRAINT pos_bill_total CHECK (total = subtotal - discount_total + CASE WHEN tax_mode = 'EXCLUSIVE' THEN tax_amount ELSE 0 END)
);
CREATE INDEX pos_bill_day_idx ON pos_bill (business_day_id, paid_at, id);
CREATE INDEX pos_bill_shift_idx ON pos_bill (shift_id, paid_at, id);

-- 6. Payments: one row per part (split allowed, R-42), written only with
-- their bill in its transaction; append-only. CASH: tendered >= amount and
-- change = tendered - amount; CREDIT: a customer; CARD / ONLINE: a reference
-- when the method requires one. At most one CASH and one CREDIT part per bill.
CREATE TABLE pos_payment (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  bill_id uuid NOT NULL,
  part_no smallint NOT NULL CHECK (part_no BETWEEN 1 AND 10),
  shift_id uuid NOT NULL,
  method_id uuid NOT NULL,
  method_kind text NOT NULL CHECK (method_kind IN ('CASH', 'CARD', 'ONLINE', 'CREDIT')),
  method_name text NOT NULL CHECK (char_length(method_name) BETWEEN 1 AND 40),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  reference text CHECK (reference IS NULL OR (char_length(reference) BETWEEN 1 AND 40 AND reference = btrim(reference))),
  tendered numeric(14,2),
  change_due numeric(14,2),
  customer_id uuid,
  received_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_payment_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_payment_part_unique UNIQUE (bill_id, part_no),
  CONSTRAINT pos_payment_bill FOREIGN KEY (bill_id, branch_id) REFERENCES pos_bill (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_payment_shift FOREIGN KEY (shift_id, branch_id) REFERENCES pos_shift (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_payment_method FOREIGN KEY (method_id, branch_id, method_kind)
    REFERENCES pos_payment_method (id, branch_id, kind) ON DELETE RESTRICT,
  CONSTRAINT pos_payment_customer FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_payment_by_kind CHECK (CASE method_kind
    WHEN 'CASH' THEN tendered IS NOT NULL AND tendered >= amount AND change_due = tendered - amount
                     AND customer_id IS NULL AND reference IS NULL
    WHEN 'CREDIT' THEN tendered IS NULL AND change_due IS NULL AND customer_id IS NOT NULL AND reference IS NULL
    ELSE tendered IS NULL AND change_due IS NULL AND customer_id IS NULL END)
);
CREATE UNIQUE INDEX pos_payment_one_cash_per_bill ON pos_payment (bill_id) WHERE method_kind = 'CASH';
CREATE UNIQUE INDEX pos_payment_one_credit_per_bill ON pos_payment (bill_id) WHERE method_kind = 'CREDIT';
CREATE INDEX pos_payment_shift_idx ON pos_payment (shift_id, method_id);
CREATE INDEX pos_payment_customer_idx ON pos_payment (customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX pos_payment_method_idx ON pos_payment (method_id);

-- 6a. Credit approval requests (PKQ-32: a credit bill over the limit only
-- with an Owner / Manager approval, by notification). Made by the cashier for
-- an unpaid order of the OPEN day, in his open shift, only when balance +
-- credit part > limit; it carries the whole payment plan (parts) as the
-- cashier entered it, with exactly one CREDIT part of its amount and customer.
-- outstanding_before is the customer's signed ledger balance at that moment
-- (negative = advance, PKQ-38) and credit_limit his limit then; the guard
-- checks both under the customer's row lock (review MINOR-3), and the
-- approval is refused as stale when the balance has risen or the limit has
-- fallen since (review M-1; ledger guard).
-- PENDING -> APPROVED (the approver's transaction writes the bill and
-- payments exactly as planned, in the cashier's shift; bill_id set) |
-- REJECTED (the order stays unpaid) | CANCELLED (paid otherwise, or
-- withdrawn). One PENDING per order; final states never change. Nobody
-- decides his own request. It allows this bill only; the limit is unchanged.
CREATE TABLE pos_credit_request (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  request_number bigint NOT NULL CHECK (request_number > 0),
  order_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  shift_id uuid NOT NULL,
  requested_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  bill_total numeric(14,2) NOT NULL CHECK (bill_total > 0),
  credit_amount numeric(14,2) NOT NULL CHECK (credit_amount > 0 AND credit_amount <= bill_total),
  outstanding_before numeric(14,2) NOT NULL,
  credit_limit numeric(14,2) NOT NULL CHECK (credit_limit >= 0),
  parts jsonb NOT NULL CHECK (jsonb_typeof(parts) = 'array' AND jsonb_array_length(parts) BETWEEN 1 AND 5
                              AND octet_length(parts::text) <= 2048),
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 200 AND note = btrim(note))),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  decided_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR (char_length(decision_note) BETWEEN 1 AND 200 AND decision_note = btrim(decision_note))),
  cancel_reason text CHECK (cancel_reason IN ('PAID_OTHERWISE', 'WITHDRAWN')),
  bill_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_credit_request_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_credit_request_number_unique UNIQUE (branch_id, request_number),
  CONSTRAINT pos_credit_request_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_credit_request_customer FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_credit_request_shift FOREIGN KEY (shift_id, branch_id) REFERENCES pos_shift (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_credit_request_bill FOREIGN KEY (bill_id, branch_id) REFERENCES pos_bill (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_credit_request_over_limit CHECK (outstanding_before + credit_amount > credit_limit),
  CONSTRAINT pos_credit_request_state CHECK ((status = 'PENDING') = (decided_at IS NULL)
    AND (decided_at IS NULL) = (decided_by IS NULL)
    AND (status = 'APPROVED') = (bill_id IS NOT NULL)
    AND (status = 'CANCELLED') = (cancel_reason IS NOT NULL)
    AND (decision_note IS NULL OR status IN ('APPROVED', 'REJECTED'))
    AND (status NOT IN ('APPROVED', 'REJECTED') OR decided_by <> requested_by))
);
CREATE UNIQUE INDEX pos_credit_request_one_pending ON pos_credit_request (order_id) WHERE status = 'PENDING';
CREATE INDEX pos_credit_request_pending_idx ON pos_credit_request (branch_id, created_at, id) WHERE status = 'PENDING';
CREATE INDEX pos_credit_request_list_idx ON pos_credit_request (branch_id, created_at DESC, id DESC);
CREATE INDEX pos_credit_request_order_idx ON pos_credit_request (order_id);
CREATE INDEX pos_credit_request_shift_idx ON pos_credit_request (shift_id) WHERE status = 'PENDING';

CREATE FUNCTION pos_guard_credit_request() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  o record;
  c record;
  balance numeric(14,2);
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' OR NEW.decided_by IS NOT NULL OR NEW.bill_id IS NOT NULL THEN
      RAISE EXCEPTION 'A credit request starts PENDING';
    END IF;
    SELECT status, cashier_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
    IF s.status IS DISTINCT FROM 'OPEN' OR s.cashier_id <> NEW.requested_by THEN
      RAISE EXCEPTION 'A credit request is made by the cashier of an open shift';
    END IF;
    SELECT o2.paid_at, d.status AS day_status INTO o
      FROM pos_order o2 JOIN pos_business_day d ON d.id = o2.business_day_id WHERE o2.id = NEW.order_id;
    IF o.paid_at IS NOT NULL THEN
      RAISE EXCEPTION 'This order is already paid';
    END IF;
    IF o.day_status IS DISTINCT FROM 'OPEN' THEN
      RAISE EXCEPTION 'Only an order of the OPEN business day is paid in POS-3 (review MINOR-6)';
    END IF;
    -- Lock order (contract 2.4): ... credit request -> customer; the service
    -- already holds this lock, so here it is a no-op backstop.
    SELECT active, credit_allowed, credit_limit INTO c FROM pos_customer WHERE id = NEW.customer_id FOR UPDATE;
    IF NOT c.active OR NOT c.credit_allowed THEN
      RAISE EXCEPTION 'Credit is given only to an active customer marked credit allowed (PKQ-08)';
    END IF;
    balance := COALESCE((SELECT l.balance_after FROM pos_customer_ledger l WHERE l.customer_id = NEW.customer_id
                         ORDER BY l.entry_no DESC LIMIT 1), 0);
    IF NEW.outstanding_before <> balance OR NEW.credit_limit <> c.credit_limit THEN
      RAISE EXCEPTION 'A credit request records the customer''s balance (%) and limit (%) of this moment', balance, c.credit_limit;
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.parts) e
               WHERE jsonb_typeof(e) <> 'object' OR NOT COALESCE(e ->> 'amount' ~ '^[0-9]{1,12}([.][0-9]{1,2})?$', false)) THEN
      RAISE EXCEPTION 'Every part of a credit request''s plan has an amount';
    END IF;
    IF (SELECT sum((e ->> 'amount')::numeric) FROM jsonb_array_elements(NEW.parts) e) <> NEW.bill_total
       OR (SELECT count(*) FROM jsonb_array_elements(NEW.parts) e WHERE e ->> 'method_kind' = 'CREDIT') <> 1
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.parts) e
                      WHERE e ->> 'method_kind' = 'CREDIT' AND (e ->> 'amount')::numeric = NEW.credit_amount
                        AND e ->> 'customer_id' = NEW.customer_id::text) THEN
      RAISE EXCEPTION 'A credit request''s plan adds up to its bill total and has exactly one CREDIT part, of its amount and customer';
    END IF;
    NEW.created_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'decided_by', 'decided_at', 'decision_note', 'cancel_reason', 'bill_id'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'decided_by', 'decided_at', 'decision_note', 'cancel_reason', 'bill_id']) THEN
    RAISE EXCEPTION 'A credit request keeps what was asked';
  END IF;
  IF OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION 'A decided or cancelled credit request never changes';
  END IF;
  IF NEW.status = 'APPROVED' AND NOT EXISTS (
       SELECT 1 FROM pos_bill b WHERE b.id = NEW.bill_id AND b.order_id = NEW.order_id AND b.shift_id = NEW.shift_id
         AND b.total = NEW.bill_total AND b.paid_tx = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'An approved credit request names the bill written in its approval, for its order, shift and total';
  END IF;
  IF NEW.status <> 'PENDING' THEN
    NEW.decided_at := clock_timestamp();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_credit_request_guard BEFORE INSERT OR UPDATE ON pos_credit_request FOR EACH ROW EXECUTE FUNCTION pos_guard_credit_request();
CREATE TRIGGER pos_credit_request_no_delete BEFORE DELETE ON pos_credit_request FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_credit_request_no_truncate BEFORE TRUNCATE ON pos_credit_request FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 6b. Credit collections (PKQ-34): a credit customer pays back at any POS
-- with an open shift; the money is in the receiving cashier's shift (a CASH
-- collection is a COLLECTION cash entry; card / online are recorded here) and
-- the customer's ledger gets a COLLECTION row (negative). More than the
-- outstanding is kept as an advance (PKQ-38; the balance goes below zero),
-- only for an active, credit-allowed customer (ledger guard). Insert-only;
-- numbered; Idempotency-Key.
CREATE TABLE pos_credit_collection (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  collection_number bigint NOT NULL CHECK (collection_number > 0),
  customer_id uuid NOT NULL,
  shift_id uuid NOT NULL,
  received_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  method_id uuid NOT NULL,
  method_kind text NOT NULL CHECK (method_kind IN ('CASH', 'CARD', 'ONLINE')),
  method_name text NOT NULL CHECK (char_length(method_name) BETWEEN 1 AND 40),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  reference text CHECK (reference IS NULL OR (char_length(reference) BETWEEN 1 AND 40 AND reference = btrim(reference))),
  tendered numeric(14,2),
  change_due numeric(14,2),
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 200 AND note = btrim(note))),
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  collected_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_credit_collection_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_credit_collection_number_unique UNIQUE (branch_id, collection_number),
  CONSTRAINT pos_credit_collection_request_unique UNIQUE (branch_id, received_by, request_key),
  CONSTRAINT pos_credit_collection_customer FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_credit_collection_shift FOREIGN KEY (shift_id, branch_id) REFERENCES pos_shift (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_credit_collection_method FOREIGN KEY (method_id, branch_id, method_kind)
    REFERENCES pos_payment_method (id, branch_id, kind) ON DELETE RESTRICT,
  CONSTRAINT pos_credit_collection_by_kind CHECK (CASE method_kind
    WHEN 'CASH' THEN tendered IS NOT NULL AND tendered >= amount AND change_due = tendered - amount AND reference IS NULL
    ELSE tendered IS NULL AND change_due IS NULL END)
);
CREATE INDEX pos_credit_collection_customer_idx ON pos_credit_collection (customer_id, created_at DESC);
CREATE INDEX pos_credit_collection_shift_idx ON pos_credit_collection (shift_id, method_id);

CREATE FUNCTION pos_guard_credit_collection() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  m record;
BEGIN
  SELECT status, cashier_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
  IF s.status IS DISTINCT FROM 'OPEN' OR s.cashier_id <> NEW.received_by THEN
    RAISE EXCEPTION 'A collection is received by the cashier of an open shift';
  END IF;
  SELECT name, active, reference_required INTO m FROM pos_payment_method WHERE id = NEW.method_id;
  IF NOT m.active OR NEW.method_name <> m.name THEN
    RAISE EXCEPTION 'A collection uses an active payment method, under its current name';
  END IF;
  IF m.reference_required AND NEW.reference IS NULL THEN
    RAISE EXCEPTION 'This payment method needs a reference';
  END IF;
  NEW.collected_tx := pg_current_xact_id();
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_credit_collection_guard BEFORE INSERT ON pos_credit_collection FOR EACH ROW EXECUTE FUNCTION pos_guard_credit_collection();

-- 7. The cashier's account (R-50, R-61): the shift's cash entries,
-- append-only; expected cash = their sum. FLOAT (once, = opening float), SALE
-- (the CASH part of a payment, = its amount), COLLECTION (a credit customer's
-- cash paid back at this POS, PKQ-34), CASH_IN / CASH_OUT (reason;
-- Idempotency-Key). Only the shift's own cashier writes into it, only while it
-- is OPEN; the drawer never goes below zero.
CREATE TABLE pos_cash_entry (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  shift_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('FLOAT', 'SALE', 'COLLECTION', 'CASH_IN', 'CASH_OUT')),
  amount numeric(14,2) NOT NULL,
  payment_id uuid,
  collection_id uuid,
  reason text CHECK (reason IS NULL OR (char_length(reason) BETWEEN 3 AND 200 AND reason = btrim(reason))),
  request_key text CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_cash_entry_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_cash_entry_shift FOREIGN KEY (shift_id, branch_id) REFERENCES pos_shift (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_cash_entry_payment FOREIGN KEY (payment_id, branch_id) REFERENCES pos_payment (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_cash_entry_collection FOREIGN KEY (collection_id, branch_id) REFERENCES pos_credit_collection (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_cash_entry_by_kind CHECK ((kind = 'SALE') = (payment_id IS NOT NULL) AND (kind = 'COLLECTION') = (collection_id IS NOT NULL)
    AND CASE kind
    WHEN 'FLOAT' THEN amount >= 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'SALE' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'COLLECTION' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'CASH_IN' THEN amount > 0 AND reason IS NOT NULL AND request_key IS NOT NULL
    ELSE amount < 0 AND reason IS NOT NULL AND request_key IS NOT NULL END),
  CONSTRAINT pos_cash_entry_request CHECK ((request_key IS NULL) = (request_hash IS NULL))
);
CREATE UNIQUE INDEX pos_cash_entry_one_float ON pos_cash_entry (shift_id) WHERE kind = 'FLOAT';
CREATE UNIQUE INDEX pos_cash_entry_one_sale ON pos_cash_entry (payment_id) WHERE payment_id IS NOT NULL;
CREATE UNIQUE INDEX pos_cash_entry_one_collection ON pos_cash_entry (collection_id) WHERE collection_id IS NOT NULL;
CREATE UNIQUE INDEX pos_cash_entry_request_unique ON pos_cash_entry (branch_id, created_by, request_key) WHERE request_key IS NOT NULL;
CREATE INDEX pos_cash_entry_shift_idx ON pos_cash_entry (shift_id, created_at DESC, id DESC);

-- 8. Customer credit ledger (PKQ-08, PKQ-34, PKQ-38): append-only; balance =
-- the sum = the last balance_after; a balance below zero is an advance
-- (outstanding = max(balance, 0), advance = max(-balance, 0)). OPENING (the old
-- balance entered before the trial by an Owner / Manager, with a note; only
-- as the customer's first entry, review MINOR-1), CHARGE (the CREDIT part of
-- a payment; balance after <= limit, so an advance is used first and adds
-- headroom; over the limit only with this bill's APPROVED credit request,
-- PKQ-32, and only while that request is not stale: the balance before this
-- charge <= the balance it recorded and the limit >= the limit it recorded,
-- review M-1), COLLECTION (paid back at a POS; below zero = an advance, only
-- for an active, credit-allowed customer). entry_no and balance_after are
-- computed here under the customer's row lock, so two cashiers charging one
-- customer at once are serialised and the limit holds. Later slices add
-- ADJUSTMENT by widening the kind CHECK.
CREATE TABLE pos_customer_ledger (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  customer_id uuid NOT NULL,
  entry_no integer NOT NULL CHECK (entry_no > 0),
  kind text NOT NULL CHECK (kind IN ('OPENING', 'CHARGE', 'COLLECTION')),
  amount numeric(14,2) NOT NULL CHECK (amount <> 0),
  balance_after numeric(14,2) NOT NULL,
  payment_id uuid,
  credit_request_id uuid,
  collection_id uuid,
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 3 AND 200 AND note = btrim(note))),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_customer_ledger_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_customer_ledger_entry_unique UNIQUE (customer_id, entry_no),
  CONSTRAINT pos_customer_ledger_payment_unique UNIQUE (payment_id),
  CONSTRAINT pos_customer_ledger_collection_unique UNIQUE (collection_id),
  CONSTRAINT pos_customer_ledger_customer FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_customer_ledger_payment FOREIGN KEY (payment_id, branch_id) REFERENCES pos_payment (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_customer_ledger_request FOREIGN KEY (credit_request_id, branch_id) REFERENCES pos_credit_request (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_customer_ledger_collection FOREIGN KEY (collection_id, branch_id) REFERENCES pos_credit_collection (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_customer_ledger_by_kind CHECK ((kind = 'CHARGE') = (payment_id IS NOT NULL)
    AND (kind = 'COLLECTION') = (collection_id IS NOT NULL) AND (kind = 'OPENING') = (note IS NOT NULL)
    AND (credit_request_id IS NULL OR kind = 'CHARGE')
    AND CASE kind WHEN 'COLLECTION' THEN amount < 0 ELSE amount > 0 END)
);
CREATE UNIQUE INDEX pos_customer_ledger_one_opening ON pos_customer_ledger (customer_id) WHERE kind = 'OPENING';
CREATE INDEX pos_customer_ledger_list_idx ON pos_customer_ledger (customer_id, entry_no DESC);

CREATE FUNCTION pos_guard_customer_ledger() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c record;
  last_entry record;
  p record;
  r record;
  k record;
BEGIN
  SELECT active, credit_allowed, credit_limit INTO c FROM pos_customer WHERE id = NEW.customer_id FOR UPDATE;
  SELECT entry_no, balance_after INTO last_entry FROM pos_customer_ledger WHERE customer_id = NEW.customer_id
    ORDER BY entry_no DESC LIMIT 1;
  NEW.entry_no := COALESCE(last_entry.entry_no, 0) + 1;
  NEW.balance_after := COALESCE(last_entry.balance_after, 0) + NEW.amount;
  NEW.created_at := clock_timestamp();
  IF NEW.kind = 'OPENING' THEN
    IF last_entry.entry_no IS NOT NULL THEN
      RAISE EXCEPTION 'An opening balance is entered only before any other entry of the customer';
    END IF;
  ELSIF NEW.kind = 'CHARGE' THEN
    IF NOT c.active OR NOT c.credit_allowed THEN
      RAISE EXCEPTION 'Credit is given only to an active customer marked credit allowed (PKQ-08)';
    END IF;
    SELECT pm.method_kind, pm.customer_id, pm.amount, pm.received_by, pm.bill_id, b.paid_tx INTO p
      FROM pos_payment pm JOIN pos_bill b ON b.id = pm.bill_id WHERE pm.id = NEW.payment_id;
    IF p.method_kind IS DISTINCT FROM 'CREDIT' OR p.customer_id IS DISTINCT FROM NEW.customer_id OR p.amount <> NEW.amount
       OR p.received_by <> NEW.created_by OR p.paid_tx <> pg_current_xact_id() THEN
      RAISE EXCEPTION 'A credit charge is the CREDIT part of a payment of this transaction, for its customer and amount';
    END IF;
    IF NEW.credit_request_id IS NOT NULL THEN
      SELECT status, customer_id, credit_amount, bill_id, outstanding_before, credit_limit INTO r
        FROM pos_credit_request WHERE id = NEW.credit_request_id;
      IF r.status IS DISTINCT FROM 'APPROVED' OR r.customer_id <> NEW.customer_id OR r.credit_amount <> NEW.amount
         OR r.bill_id IS DISTINCT FROM p.bill_id THEN
        RAISE EXCEPTION 'A credit charge names only this bill''s approved credit request, for its customer and amount (PKQ-32)';
      END IF;
      IF NEW.balance_after - NEW.amount > r.outstanding_before OR c.credit_limit < r.credit_limit THEN
        RAISE EXCEPTION 'The credit approval is stale (review M-1): balance now %, limit now %; the request was made at balance %, limit %',
          NEW.balance_after - NEW.amount, c.credit_limit, r.outstanding_before, r.credit_limit;
      END IF;
    ELSIF NEW.balance_after > c.credit_limit THEN
      RAISE EXCEPTION 'Credit beyond the customer''s limit (PKQ-08): balance would be %, limit %; only with this bill''s approved credit request (PKQ-32)',
        NEW.balance_after, c.credit_limit;
    END IF;
  ELSIF NEW.kind = 'COLLECTION' THEN
    SELECT customer_id, amount, received_by, collected_tx INTO k FROM pos_credit_collection WHERE id = NEW.collection_id;
    IF k.customer_id IS DISTINCT FROM NEW.customer_id OR k.amount <> -NEW.amount OR k.received_by <> NEW.created_by
       OR k.collected_tx <> pg_current_xact_id() THEN
      RAISE EXCEPTION 'A collection entry is a collection of this transaction, for its customer and amount';
    END IF;
    IF NEW.balance_after < 0 AND NOT (c.active AND c.credit_allowed) THEN
      RAISE EXCEPTION 'An advance (more than the outstanding %) is kept only for an active customer allowed credit (PKQ-38)',
        GREATEST(COALESCE(last_entry.balance_after, 0), 0);
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_customer_ledger_guard BEFORE INSERT ON pos_customer_ledger FOR EACH ROW EXECUTE FUNCTION pos_guard_customer_ledger();

-- 9. Guards of bills, payments and cash entries.
CREATE FUNCTION pos_guard_bill() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ord record;
  s record;
  setting record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.reprint_count <> OLD.reprint_count + 1
       OR (to_jsonb(NEW) - 'reprint_count') IS DISTINCT FROM (to_jsonb(OLD) - 'reprint_count') THEN
      RAISE EXCEPTION 'A paid bill never changes (R-46, R-49); only a reprint is counted, one at a time';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status <> 'PAID' OR NEW.reprint_count <> 0 THEN
    RAISE EXCEPTION 'A bill is written once, PAID, not yet reprinted';
  END IF;
  SELECT o.items_total, o.paid_at, d.status AS day_status INTO ord
    FROM pos_order o JOIN pos_business_day d ON d.id = o.business_day_id WHERE o.id = NEW.order_id;
  IF ord.paid_at IS NOT NULL THEN
    RAISE EXCEPTION 'This order is already paid';
  END IF;
  IF ord.day_status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'Only an order of the OPEN business day is paid in POS-3 (review MINOR-6; POS-4 changes this for riders)';
  END IF;
  IF NEW.subtotal <> ord.items_total THEN
    RAISE EXCEPTION 'A bill''s subtotal is its order''s total';
  END IF;
  SELECT status, cashier_id, business_day_id, pos_counter_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
  IF s.status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'A bill is paid only in an open shift';
  END IF;
  IF NEW.paid_by <> s.cashier_id OR NEW.business_day_id <> s.business_day_id OR NEW.pos_counter_id <> s.pos_counter_id THEN
    RAISE EXCEPTION 'A bill is paid by its shift''s cashier, in the shift''s day and at its counter';
  END IF;
  SELECT tax_mode, tax_rate, tax_label INTO setting FROM pos_setting WHERE branch_id = NEW.branch_id;
  IF NEW.tax_mode IS DISTINCT FROM setting.tax_mode OR NEW.tax_rate IS DISTINCT FROM setting.tax_rate
     OR NEW.tax_label IS DISTINCT FROM setting.tax_label THEN
    RAISE EXCEPTION 'A bill takes the tax setting of the moment it is paid';
  END IF;
  NEW.paid_tx := pg_current_xact_id();
  NEW.paid_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_bill_guard BEFORE INSERT OR UPDATE ON pos_bill FOR EACH ROW EXECUTE FUNCTION pos_guard_bill();
CREATE TRIGGER pos_bill_no_delete BEFORE DELETE ON pos_bill FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_bill_no_truncate BEFORE TRUNCATE ON pos_bill FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

CREATE FUNCTION pos_guard_payment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  b record;
  m record;
BEGIN
  SELECT paid_tx, shift_id, paid_by INTO b FROM pos_bill WHERE id = NEW.bill_id;
  IF b.paid_tx IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'Payments are written only with their bill, in its transaction';
  END IF;
  IF NEW.shift_id <> b.shift_id OR NEW.received_by <> b.paid_by THEN
    RAISE EXCEPTION 'A payment is in its bill''s shift, received by its cashier';
  END IF;
  SELECT name, active, reference_required INTO m FROM pos_payment_method WHERE id = NEW.method_id;
  IF NOT m.active THEN
    RAISE EXCEPTION 'A payment uses an active payment method';
  END IF;
  IF NEW.method_name <> m.name THEN
    RAISE EXCEPTION 'A payment keeps its method''s current name';
  END IF;
  IF m.reference_required AND NEW.reference IS NULL THEN
    RAISE EXCEPTION 'This payment method needs a reference';
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_payment_guard BEFORE INSERT ON pos_payment FOR EACH ROW EXECUTE FUNCTION pos_guard_payment();

CREATE FUNCTION pos_guard_cash_entry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  p record;
  drawer numeric(14,2);
BEGIN
  SELECT status, cashier_id, opening_float INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
  IF s.status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'Cash entries go only into an open shift';
  END IF;
  IF NEW.created_by <> s.cashier_id THEN
    RAISE EXCEPTION 'Only the shift''s own cashier writes into his cash account';
  END IF;
  IF NEW.kind = 'FLOAT' AND NEW.amount <> s.opening_float THEN
    RAISE EXCEPTION 'The FLOAT entry is the shift''s opening float';
  END IF;
  IF NEW.kind = 'SALE' THEN
    SELECT method_kind, shift_id, amount INTO p FROM pos_payment WHERE id = NEW.payment_id;
    IF p.method_kind IS DISTINCT FROM 'CASH' OR p.shift_id <> NEW.shift_id OR p.amount <> NEW.amount THEN
      RAISE EXCEPTION 'A SALE entry is the CASH part of a payment of this shift, at its amount';
    END IF;
  END IF;
  IF NEW.kind = 'COLLECTION' AND NOT EXISTS (
       SELECT 1 FROM pos_credit_collection k WHERE k.id = NEW.collection_id AND k.method_kind = 'CASH'
         AND k.shift_id = NEW.shift_id AND k.amount = NEW.amount) THEN
    RAISE EXCEPTION 'A COLLECTION entry is a cash collection of this shift, at its amount';
  END IF;
  IF NEW.kind = 'CASH_OUT' THEN
    SELECT COALESCE(sum(amount), 0) INTO drawer FROM pos_cash_entry WHERE shift_id = NEW.shift_id;
    IF drawer + NEW.amount < 0 THEN
      RAISE EXCEPTION 'Cash out cannot be more than the cash in the drawer (%)', drawer;
    END IF;
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_cash_entry_guard BEFORE INSERT ON pos_cash_entry FOR EACH ROW EXECUTE FUNCTION pos_guard_cash_entry();

-- Insert-only tables: no UPDATE, DELETE or TRUNCATE (schema owner included).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pos_payment', 'pos_cash_entry', 'pos_customer_ledger', 'pos_credit_collection'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation()', t || '_immutable', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation()', t || '_no_truncate', t);
  END LOOP;
END $$;

-- 10. Orders: paid_at (set once, when its bill is written; POS-5 void will
-- add the way back). The POS-2 order guard is re-created with every rule
-- unchanged, plus: an order starts unpaid; a paid order stays paid and gets
-- no more items (R-49, PKQ-27); a Done order may still be paid (only paid_at
-- changes).
ALTER TABLE pos_order ADD COLUMN paid_at timestamptz;
CREATE INDEX pos_order_unpaid_idx ON pos_order (branch_id, created_at, id) WHERE paid_at IS NULL;

CREATE OR REPLACE FUNCTION pos_guard_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.kitchen_status <> 'IN_KITCHEN' OR NEW.last_batch_no <> 1 OR NEW.live_version <> 0 THEN
      RAISE EXCEPTION 'An order starts IN_KITCHEN with its first batch';
    END IF;
    IF NEW.paid_at IS NOT NULL THEN
      RAISE EXCEPTION 'An order starts unpaid; its bill pays it';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pos_business_day WHERE id = NEW.business_day_id AND status = 'OPEN') THEN
      RAISE EXCEPTION 'An order needs an OPEN business day';
    END IF;
    NEW.last_batch_tx := pg_current_xact_id();
    NEW.created_at := clock_timestamp();
    NEW.updated_at := NEW.created_at;
    RETURN NEW;
  END IF;
  IF NEW.live_version IS DISTINCT FROM OLD.live_version THEN
    IF NEW.live_version <= OLD.live_version THEN
      RAISE EXCEPTION 'live_version only grows';
    END IF;
    IF (to_jsonb(NEW) - 'live_version') IS DISTINCT FROM (to_jsonb(OLD) - 'live_version') THEN
      RAISE EXCEPTION 'A live_version bump changes nothing else';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.order_number IS DISTINCT FROM OLD.order_number OR NEW.business_day_id IS DISTINCT FROM OLD.business_day_id
     OR NEW.token_no IS DISTINCT FROM OLD.token_no OR NEW.order_type IS DISTINCT FROM OLD.order_type
     OR NEW.pos_table_id IS DISTINCT FROM OLD.pos_table_id OR NEW.customer_name IS DISTINCT FROM OLD.customer_name
     OR NEW.customer_phone IS DISTINCT FROM OLD.customer_phone OR NEW.delivery_address IS DISTINCT FROM OLD.delivery_address
     OR NEW.pos_counter_id IS DISTINCT FROM OLD.pos_counter_id OR NEW.taken_by IS DISTINCT FROM OLD.taken_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'An order keeps its number, day, token, type, table, customer, counter and taker';
  END IF;
  -- POS-3: payment (R-49, PKQ-27).
  IF OLD.paid_at IS NOT NULL THEN
    IF NEW.paid_at IS DISTINCT FROM OLD.paid_at THEN
      RAISE EXCEPTION 'A paid order stays paid';
    END IF;
    IF NEW.last_batch_no <> OLD.last_batch_no OR NEW.items_total <> OLD.items_total THEN
      RAISE EXCEPTION 'Nothing is added to a paid order; take a new order (R-49)';
    END IF;
  ELSIF NEW.paid_at IS NOT NULL THEN
    NEW.paid_at := clock_timestamp();
    IF OLD.kitchen_status = 'DONE' THEN
      IF (to_jsonb(NEW) - ARRAY['paid_at', 'updated_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['paid_at', 'updated_at']) THEN
        RAISE EXCEPTION 'Paying a Done order changes nothing else';
      END IF;
      NEW.updated_at := clock_timestamp();
      RETURN NEW;
    END IF;
  END IF;
  IF OLD.kitchen_status = 'DONE' THEN
    RAISE EXCEPTION 'A Done order cannot change';
  END IF;
  IF NEW.last_batch_no = OLD.last_batch_no + 1 THEN
    IF NEW.items_total < OLD.items_total THEN
      RAISE EXCEPTION 'Adding a batch never lowers the order total';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'No items are added while a credit approval of the order is pending';
    END IF;
    NEW.last_batch_tx := pg_current_xact_id();
  ELSIF NEW.last_batch_no <> OLD.last_batch_no OR NEW.items_total <> OLD.items_total
        OR NEW.last_batch_tx IS DISTINCT FROM OLD.last_batch_tx THEN
    RAISE EXCEPTION 'The order total changes only with a new batch, and batches are numbered one by one';
  END IF;
  IF NEW.kitchen_status <> OLD.kitchen_status AND NOT (
       (OLD.kitchen_status = 'IN_KITCHEN' AND NEW.kitchen_status IN ('READY', 'DONE'))
    OR (OLD.kitchen_status = 'READY' AND NEW.kitchen_status IN ('IN_KITCHEN', 'DONE'))) THEN
    RAISE EXCEPTION 'Order kitchen status % cannot become %', OLD.kitchen_status, NEW.kitchen_status;
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;

-- 11. Checked at COMMIT (deferred), so a whole payment can be written in any
-- order inside one transaction:
--   bill: Σ parts = total (no part only for a total of 0); its order is paid
--         and still has the bill's subtotal; each CASH part has its SALE
--         entry, each CREDIT part its ledger CHARGE;
--   order: paid_at set <=> it has a bill;
--   shift: it has its FLOAT entry.
CREATE FUNCTION pos_check_bill_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parts_total numeric(14,2);
  parts integer;
BEGIN
  SELECT COALESCE(sum(amount), 0), count(*) INTO parts_total, parts FROM pos_payment WHERE bill_id = NEW.id;
  IF parts_total <> NEW.total OR (parts = 0 AND NEW.total <> 0) THEN
    RAISE EXCEPTION 'Bill %: the payment parts (%) must equal the total (%)', NEW.bill_number, parts_total, NEW.total;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pos_order o WHERE o.id = NEW.order_id AND o.paid_at IS NOT NULL AND o.items_total = NEW.subtotal) THEN
    RAISE EXCEPTION 'Bill %: its order must be paid and keep the bill''s subtotal', NEW.bill_number;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_payment p WHERE p.bill_id = NEW.id AND p.method_kind = 'CASH'
             AND NOT EXISTS (SELECT 1 FROM pos_cash_entry e WHERE e.payment_id = p.id)) THEN
    RAISE EXCEPTION 'Bill %: a cash part has no SALE entry in the cashier''s account', NEW.bill_number;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_payment p WHERE p.bill_id = NEW.id AND p.method_kind = 'CREDIT'
             AND NOT EXISTS (SELECT 1 FROM pos_customer_ledger l WHERE l.payment_id = p.id)) THEN
    RAISE EXCEPTION 'Bill %: a credit part has no charge in the customer''s ledger', NEW.bill_number;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_credit_request r WHERE r.order_id = NEW.order_id AND r.status = 'PENDING') THEN
    RAISE EXCEPTION 'Bill %: its order still has a pending credit request (approve it or cancel it in the same transaction)', NEW.bill_number;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_bill_state AFTER INSERT ON pos_bill
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_bill_state();

CREATE FUNCTION pos_check_order_paid() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.paid_at IS NOT NULL) <> EXISTS (SELECT 1 FROM pos_bill b WHERE b.order_id = NEW.id) THEN
    RAISE EXCEPTION 'Order % is paid exactly when it has a bill', NEW.order_number;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_order_paid_state AFTER UPDATE OF paid_at ON pos_order
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_order_paid();

CREATE FUNCTION pos_check_shift_float() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pos_cash_entry e WHERE e.shift_id = NEW.id AND e.kind = 'FLOAT') THEN
    RAISE EXCEPTION 'A shift opens with its FLOAT entry in the cash account';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_shift_float AFTER INSERT ON pos_shift
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_shift_float();

CREATE FUNCTION pos_check_doc_counter_used() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  used boolean;
BEGIN
  IF NEW.doc_kind = 'BILL' THEN
    used := EXISTS (SELECT 1 FROM pos_bill WHERE branch_id = NEW.branch_id AND bill_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'CREDIT_REQUEST' THEN
    used := EXISTS (SELECT 1 FROM pos_credit_request WHERE branch_id = NEW.branch_id AND request_number = NEW.last_number);
  ELSE
    used := EXISTS (SELECT 1 FROM pos_credit_collection WHERE branch_id = NEW.branch_id AND collection_number = NEW.last_number);
  END IF;
  IF NOT used THEN
    RAISE EXCEPTION '% number % was drawn but no document has it', NEW.doc_kind, NEW.last_number;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_doc_counter_used AFTER INSERT OR UPDATE ON pos_doc_counter
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_doc_counter_used();

CREATE FUNCTION pos_check_collection_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pos_customer_ledger l WHERE l.collection_id = NEW.id) THEN
    RAISE EXCEPTION 'Collection %: no COLLECTION row in the customer''s ledger', NEW.collection_number;
  END IF;
  IF NEW.method_kind = 'CASH' AND NOT EXISTS (SELECT 1 FROM pos_cash_entry e WHERE e.collection_id = NEW.id) THEN
    RAISE EXCEPTION 'Collection %: cash not in the cashier''s account', NEW.collection_number;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_credit_collection_state AFTER INSERT ON pos_credit_collection
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_collection_state();

-- 12. Business day: the POS-2 guard re-created with every rule unchanged,
-- plus (R-75, contract 10): a day is not closed while a shift of it is OPEN or
-- an order of it is unpaid.
CREATE OR REPLACE FUNCTION pos_guard_business_day() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' OR NEW.last_token <> 0 THEN
      RAISE EXCEPTION 'A business day starts OPEN with no token used';
    END IF;
    NEW.opened_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.business_date IS DISTINCT FROM OLD.business_date OR NEW.opened_by IS DISTINCT FROM OLD.opened_by
     OR NEW.opened_at IS DISTINCT FROM OLD.opened_at THEN
    RAISE EXCEPTION 'A business day keeps its branch, date and opening';
  END IF;
  IF OLD.status = 'CLOSED' THEN
    RAISE EXCEPTION 'A closed business day cannot change';
  END IF;
  IF NEW.status = 'CLOSED' THEN
    IF NEW.last_token <> OLD.last_token THEN
      RAISE EXCEPTION 'Closing a day does not use a token';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_order WHERE business_day_id = NEW.id AND kitchen_status <> 'DONE') THEN
      RAISE EXCEPTION 'A business day with orders that are not Done cannot be closed';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_shift WHERE business_day_id = NEW.id AND status = 'OPEN') THEN
      RAISE EXCEPTION 'A business day with an open shift cannot be closed';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_order WHERE business_day_id = NEW.id AND paid_at IS NULL) THEN
      RAISE EXCEPTION 'A business day with unpaid orders cannot be closed';
    END IF;
    NEW.closed_at := clock_timestamp();
  ELSIF NEW.last_token NOT IN (OLD.last_token, OLD.last_token + 1) THEN
    RAISE EXCEPTION 'The token counter grows by one per order';
  END IF;
  RETURN NEW;
END $$;

-- 13. Retry identities of "pay later" (C.0.5): one per (branch, user, key).
-- Pay & Send uses POS-2's pos_order_request (its hash covers the payment).
-- A paid answer names its bill; a 202 "waiting for approval" answer names
-- its credit request (review MINOR-5): exactly one of the two.
CREATE TABLE pos_payment_request (
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  order_id uuid NOT NULL,
  bill_id uuid,
  credit_request_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (branch_id, actor_id, request_key),
  CONSTRAINT pos_payment_request_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_payment_request_bill FOREIGN KEY (bill_id, branch_id) REFERENCES pos_bill (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_payment_request_credit_request FOREIGN KEY (credit_request_id, branch_id)
    REFERENCES pos_credit_request (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_payment_request_result CHECK (num_nonnulls(bill_id, credit_request_id) = 1)
);
CREATE TRIGGER pos_payment_request_immutable BEFORE UPDATE OR DELETE ON pos_payment_request
FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_payment_request_no_truncate BEFORE TRUNCATE ON pos_payment_request
FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 14. Money audit (append-only, same transaction): shifts, bills, customers
-- (incl. every credit setting change and the opening balance, PKQ-33 / 34),
-- payment methods, credit requests, collections; actor, role, session. Bill settings changes go to POS-2's
-- pos_order_audit (SETTING / UPDATE).
CREATE TABLE pos_money_audit (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  entity_type text NOT NULL CHECK (entity_type IN ('SHIFT', 'BILL', 'CUSTOMER', 'PAYMENT_METHOD', 'CREDIT_REQUEST', 'COLLECTION')),
  entity_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW', 'PAY', 'REPRINT', 'CREATE', 'UPDATE',
    'OPENING_BALANCE', 'REQUEST', 'APPROVE', 'REJECT', 'CANCEL', 'COLLECT')),
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  actor_role text NOT NULL CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER')),
  session_id uuid REFERENCES user_session (id) ON DELETE RESTRICT,
  before_data jsonb,
  after_data jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_money_audit_action CHECK (CASE entity_type
    WHEN 'SHIFT' THEN action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW')
    WHEN 'BILL' THEN action IN ('PAY', 'REPRINT')
    WHEN 'CUSTOMER' THEN action IN ('CREATE', 'UPDATE', 'OPENING_BALANCE')
    WHEN 'CREDIT_REQUEST' THEN action IN ('REQUEST', 'APPROVE', 'REJECT', 'CANCEL')
    WHEN 'COLLECTION' THEN action = 'COLLECT'
    ELSE action IN ('CREATE', 'UPDATE') END)
);
CREATE INDEX pos_money_audit_entity_idx ON pos_money_audit (entity_id, occurred_at);
CREATE INDEX pos_money_audit_branch_idx ON pos_money_audit (branch_id, occurred_at);
CREATE TRIGGER pos_money_audit_stamp BEFORE INSERT ON pos_money_audit FOR EACH ROW EXECUTE FUNCTION pos_stamp_audit();
CREATE TRIGGER pos_money_audit_immutable BEFORE UPDATE OR DELETE ON pos_money_audit FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_money_audit_no_truncate BEFORE TRUNCATE ON pos_money_audit FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 15. Notifications (P1a) for the credit approval (PKQ-32): the entity type
-- POS_CREDIT_REQUEST in the outbox, the notifications and the recorded
-- actions. The P1b lock-screen token table is NOT widened (review M-2): no
-- money decision from a locked phone; Approve opens the request in the app.
ALTER TABLE outbox_event DROP CONSTRAINT outbox_event_entity_type_check;
ALTER TABLE outbox_event ADD CONSTRAINT outbox_event_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST'));
ALTER TABLE notification DROP CONSTRAINT notification_entity_type_check;
ALTER TABLE notification ADD CONSTRAINT notification_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST'));
ALTER TABLE notification_action DROP CONSTRAINT notification_action_entity_type_check;
ALTER TABLE notification_action ADD CONSTRAINT notification_action_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST'));

-- 16. Permissions (contract 4). Manager starts with every new code (ADR-0015);
-- Cashier with own shift, cash in / out, payments incl. credit, reprint,
-- customer.view and credit collection; Store Keeper, Kitchen and Station with none. ON CONFLICT: an
-- Owner's earlier choice stays.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'pos.shift.own'), ('MANAGER', 'pos.cash.inout'), ('MANAGER', 'pos.payment.take'), ('MANAGER', 'pos.payment.credit'),
  ('MANAGER', 'pos.bill.reprint'), ('MANAGER', 'pos.shift.manage'), ('MANAGER', 'pos.bill.setup'),
  ('MANAGER', 'customer.view'), ('MANAGER', 'customer.credit.manage'), ('MANAGER', 'customer.credit.collect'),
  ('MANAGER', 'pos.credit.approve'),
  ('CASHIER', 'pos.shift.own'), ('CASHIER', 'pos.cash.inout'), ('CASHIER', 'pos.payment.take'), ('CASHIER', 'pos.payment.credit'),
  ('CASHIER', 'pos.bill.reprint'), ('CASHIER', 'customer.view'), ('CASHIER', 'customer.credit.collect')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once any POS-3 record exists: a shift, cash
-- entry, bill, bill number, payment, retry identity, customer, ledger entry,
-- money audit row, a paid order, a tax or receipt setting, a payment method
-- added or changed by a user, or a per-user override of a POS-3 code.
-- Otherwise it removes the POS-3 objects and seeds and restores the POS-2
-- order and business-day guards exactly.
LOCK TABLE pos_setting, pos_order, pos_payment_method, pos_shift, pos_bill, pos_customer, pos_credit_request, pos_credit_collection,
  outbox_event, notification, notification_action, user_permission_override IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_shift) OR EXISTS (SELECT 1 FROM pos_cash_entry) OR EXISTS (SELECT 1 FROM pos_bill)
     OR EXISTS (SELECT 1 FROM pos_doc_counter) OR EXISTS (SELECT 1 FROM pos_payment) OR EXISTS (SELECT 1 FROM pos_payment_request)
     OR EXISTS (SELECT 1 FROM pos_credit_request) OR EXISTS (SELECT 1 FROM pos_credit_collection)
     OR EXISTS (SELECT 1 FROM pos_order WHERE paid_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of POS-3 refused: shifts, bills or payments exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_customer) OR EXISTS (SELECT 1 FROM pos_customer_ledger) THEN
    RAISE EXCEPTION 'Rollback of POS-3 refused: customers exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_money_audit) THEN
    RAISE EXCEPTION 'Rollback of POS-3 refused: the money audit has rows';
  END IF;
  IF EXISTS (SELECT 1 FROM outbox_event WHERE entity_type = 'POS_CREDIT_REQUEST')
     OR EXISTS (SELECT 1 FROM notification WHERE entity_type = 'POS_CREDIT_REQUEST')
     OR EXISTS (SELECT 1 FROM notification_action WHERE entity_type = 'POS_CREDIT_REQUEST') THEN
    RAISE EXCEPTION 'Rollback of POS-3 refused: credit approval notifications exist';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_setting WHERE tax_mode IS NOT NULL OR receipt_header IS NOT NULL OR receipt_footer IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_payment_method WHERE created_by IS NOT NULL OR updated_by IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of POS-3 refused: bill settings or payment methods were set by a user';
  END IF;
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('pos.shift.own', 'pos.cash.inout', 'pos.payment.take',
       'pos.payment.credit', 'pos.bill.reprint', 'pos.shift.manage', 'pos.bill.setup', 'customer.view', 'customer.credit.manage',
       'customer.credit.collect', 'pos.credit.approve')) THEN
    RAISE EXCEPTION 'Rollback of POS-3 refused: per-user overrides of POS-3 permissions exist; an Owner must remove them first';
  END IF;
END $$;

DELETE FROM role_permission WHERE permission_code IN ('pos.shift.own', 'pos.cash.inout', 'pos.payment.take', 'pos.payment.credit',
  'pos.bill.reprint', 'pos.shift.manage', 'pos.bill.setup', 'customer.view', 'customer.credit.manage', 'customer.credit.collect',
  'pos.credit.approve');

ALTER TABLE notification_action DROP CONSTRAINT notification_action_entity_type_check;
ALTER TABLE notification_action ADD CONSTRAINT notification_action_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION'));
ALTER TABLE notification DROP CONSTRAINT notification_entity_type_check;
ALTER TABLE notification ADD CONSTRAINT notification_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION'));
ALTER TABLE outbox_event DROP CONSTRAINT outbox_event_entity_type_check;
ALTER TABLE outbox_event ADD CONSTRAINT outbox_event_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION'));

CREATE OR REPLACE FUNCTION pos_guard_business_day() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' OR NEW.last_token <> 0 THEN
      RAISE EXCEPTION 'A business day starts OPEN with no token used';
    END IF;
    NEW.opened_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.business_date IS DISTINCT FROM OLD.business_date OR NEW.opened_by IS DISTINCT FROM OLD.opened_by
     OR NEW.opened_at IS DISTINCT FROM OLD.opened_at THEN
    RAISE EXCEPTION 'A business day keeps its branch, date and opening';
  END IF;
  IF OLD.status = 'CLOSED' THEN
    RAISE EXCEPTION 'A closed business day cannot change';
  END IF;
  IF NEW.status = 'CLOSED' THEN
    IF NEW.last_token <> OLD.last_token THEN
      RAISE EXCEPTION 'Closing a day does not use a token';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_order WHERE business_day_id = NEW.id AND kitchen_status <> 'DONE') THEN
      RAISE EXCEPTION 'A business day with orders that are not Done cannot be closed';
    END IF;
    NEW.closed_at := clock_timestamp();
  ELSIF NEW.last_token NOT IN (OLD.last_token, OLD.last_token + 1) THEN
    RAISE EXCEPTION 'The token counter grows by one per order';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION pos_guard_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.kitchen_status <> 'IN_KITCHEN' OR NEW.last_batch_no <> 1 OR NEW.live_version <> 0 THEN
      RAISE EXCEPTION 'An order starts IN_KITCHEN with its first batch';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pos_business_day WHERE id = NEW.business_day_id AND status = 'OPEN') THEN
      RAISE EXCEPTION 'An order needs an OPEN business day';
    END IF;
    NEW.last_batch_tx := pg_current_xact_id();
    NEW.created_at := clock_timestamp();
    NEW.updated_at := NEW.created_at;
    RETURN NEW;
  END IF;
  IF NEW.live_version IS DISTINCT FROM OLD.live_version THEN
    IF NEW.live_version <= OLD.live_version THEN
      RAISE EXCEPTION 'live_version only grows';
    END IF;
    IF (to_jsonb(NEW) - 'live_version') IS DISTINCT FROM (to_jsonb(OLD) - 'live_version') THEN
      RAISE EXCEPTION 'A live_version bump changes nothing else';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.order_number IS DISTINCT FROM OLD.order_number OR NEW.business_day_id IS DISTINCT FROM OLD.business_day_id
     OR NEW.token_no IS DISTINCT FROM OLD.token_no OR NEW.order_type IS DISTINCT FROM OLD.order_type
     OR NEW.pos_table_id IS DISTINCT FROM OLD.pos_table_id OR NEW.customer_name IS DISTINCT FROM OLD.customer_name
     OR NEW.customer_phone IS DISTINCT FROM OLD.customer_phone OR NEW.delivery_address IS DISTINCT FROM OLD.delivery_address
     OR NEW.pos_counter_id IS DISTINCT FROM OLD.pos_counter_id OR NEW.taken_by IS DISTINCT FROM OLD.taken_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'An order keeps its number, day, token, type, table, customer, counter and taker';
  END IF;
  IF OLD.kitchen_status = 'DONE' THEN
    RAISE EXCEPTION 'A Done order cannot change';
  END IF;
  IF NEW.last_batch_no = OLD.last_batch_no + 1 THEN
    IF NEW.items_total < OLD.items_total THEN
      RAISE EXCEPTION 'Adding a batch never lowers the order total';
    END IF;
    NEW.last_batch_tx := pg_current_xact_id();
  ELSIF NEW.last_batch_no <> OLD.last_batch_no OR NEW.items_total <> OLD.items_total
        OR NEW.last_batch_tx IS DISTINCT FROM OLD.last_batch_tx THEN
    RAISE EXCEPTION 'The order total changes only with a new batch, and batches are numbered one by one';
  END IF;
  IF NEW.kitchen_status <> OLD.kitchen_status AND NOT (
       (OLD.kitchen_status = 'IN_KITCHEN' AND NEW.kitchen_status IN ('READY', 'DONE'))
    OR (OLD.kitchen_status = 'READY' AND NEW.kitchen_status IN ('IN_KITCHEN', 'DONE'))) THEN
    RAISE EXCEPTION 'Order kitchen status % cannot become %', OLD.kitchen_status, NEW.kitchen_status;
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;

DROP TABLE pos_money_audit;
DROP TABLE pos_payment_request;
DROP TRIGGER pos_order_paid_state ON pos_order;
DROP FUNCTION pos_check_order_paid();
DROP INDEX pos_order_unpaid_idx;
ALTER TABLE pos_order DROP COLUMN paid_at;
DROP TABLE pos_customer_ledger;
DROP TABLE pos_cash_entry;
DROP TABLE pos_credit_collection;
DROP TABLE pos_credit_request;
DROP TABLE pos_payment;
DROP TABLE pos_bill;
DROP TABLE pos_doc_counter;
DROP TABLE pos_shift;
DROP TABLE pos_customer;
DROP TABLE pos_payment_method;
DROP FUNCTION pos_check_collection_state();
DROP FUNCTION pos_check_doc_counter_used();
DROP FUNCTION pos_guard_credit_collection();
DROP FUNCTION pos_guard_credit_request();
DROP FUNCTION pos_check_shift_float();
DROP FUNCTION pos_check_bill_state();
DROP FUNCTION pos_guard_cash_entry();
DROP FUNCTION pos_guard_payment();
DROP FUNCTION pos_guard_bill();
DROP FUNCTION pos_guard_customer_ledger();
DROP FUNCTION pos_guard_doc_counter();
DROP FUNCTION pos_guard_shift();
DROP FUNCTION pos_guard_money_master();
DROP FUNCTION pos_phone_key(text);
ALTER TABLE pos_setting DROP CONSTRAINT pos_setting_tax;
ALTER TABLE pos_setting DROP COLUMN receipt_footer, DROP COLUMN receipt_header, DROP COLUMN tax_label, DROP COLUMN tax_rate, DROP COLUMN tax_mode;
DROP FUNCTION pos_bill_tax(numeric, text, numeric);
```

Notes for the backend agent:

- The trigger messages are a backstop. The service checks every rule first and answers the codes of 6.12; a trigger message reaching a client is a bug (500), except a lost race on a unique index, mapped by constraint name: `pos_shift_one_open_per_cashier` → `409 SHIFT_ALREADY_OPEN`, `pos_shift_one_open_per_counter` → `409 COUNTER_HAS_OPEN_SHIFT`, `pos_bill_one_per_order` → `409 ORDER_ALREADY_PAID`, `pos_credit_request_one_pending` → `409 CREDIT_APPROVAL_PENDING`, `pos_customer_phone_unique` → `409 DUPLICATE_CUSTOMER_PHONE`, `pos_payment_method_name_key_unique` → `409 DUPLICATE_PAYMENT_METHOD_NAME`, `pos_customer_ledger_one_opening` → `409 OPENING_BALANCE_EXISTS` (normally not reached: the service checks under the customer's lock, and the guard refuses an OPENING after any entry), `pos_cash_entry_request_unique` / `pos_credit_collection_request_unique` / `pos_payment_request_pkey` → read the stored row and replay (6.1).
- **Signed balance (PKQ-38).** The ledger's `balance_after` and the request's `outstanding_before` are the signed balance: > 0 owed, < 0 advance. The service shows `outstanding = max(balance, 0)` and `advance = max(−balance, 0)`; every limit comparison uses the signed balance (`balance + credit ≤ limit`).
- **The guards lock the customer** (ledger, credit request) as a backstop. The service always locks the customer **before** drawing a CREDIT_REQUEST or COLLECTION number (2.4), so the guard's lock is a no-op; a service that drew the number first could deadlock with a correct one (PostgreSQL aborts one of them).
- Stamped by triggers (no grant): `opened_at`, `closed_at`, `reviewed_at`, `decided_at`, `paid_tx`, `paid_at` (bill and order: the service writes `paid_at = now()`, the guard replaces it), `collected_tx`, `created_at`, `updated_at`, `entry_no`, `balance_after` (read them back with `RETURNING`), `occurred_at`; `phone_key` is generated.
- **Write order inside one transaction** (the guards depend on it): bill → its payments → (approval only) the request `APPROVED` → cash `SALE` entries and ledger `CHARGE` rows → `UPDATE pos_order SET paid_at` → audit → live. A collection: collection → `COLLECTION` cash entry (cash) → ledger `COLLECTION`. A shift: shift → its `FLOAT` entry.
- `pos_bill_tax` is the only tax formula; the service and the browser implement the same integer algorithm (5.1) and a unit test compares them with the database function over the vector table of 5.1.
- `pos_guard_order` and `pos_guard_business_day` are POS-2's functions re-created with POS-2's text unchanged plus the marked POS-3 blocks; Down restores POS-2's text exactly.

### 2.3 Runtime grants — append to `backend/scripts/runtime-grants.sql`

```sql
-- POS-3 (migration 202612140010_pos_bills_payments_shifts, docs/engineering/pos-3-contract.md 2.3).
-- Insert the columns the service sets; update only what the guards allow to
-- change. Stamped by triggers (no grant): opened_at, closed_at, reviewed_at,
-- paid_tx, paid_at (bill and order), collected_tx, decided_at, created_at,
-- updated_at, entry_no, balance_after, occurred_at; phone_key is generated. No DELETE or TRUNCATE.
GRANT UPDATE (tax_mode, tax_rate, tax_label, receipt_header, receipt_footer) ON pos_setting TO :"runtime_role";
GRANT SELECT ON pos_payment_method, pos_customer, pos_shift, pos_doc_counter, pos_bill, pos_payment, pos_cash_entry,
  pos_customer_ledger, pos_payment_request, pos_credit_request, pos_credit_collection TO :"runtime_role";
GRANT INSERT (id, branch_id, name, kind, reference_required, sort_order, active, created_by),
  UPDATE (name, reference_required, sort_order, active, updated_by) ON pos_payment_method TO :"runtime_role";
GRANT INSERT (id, branch_id, name, phone, credit_allowed, credit_limit, note, active, created_by),
  UPDATE (name, phone, credit_allowed, credit_limit, note, active, updated_by) ON pos_customer TO :"runtime_role";
GRANT INSERT (id, branch_id, business_day_id, pos_counter_id, cashier_id, opening_float),
  UPDATE (status, expected_cash, counted_cash, cash_difference, close_note, closed_by, reviewed_by, review_note) ON pos_shift TO :"runtime_role";
GRANT INSERT (branch_id, doc_kind, last_number), UPDATE (last_number) ON pos_doc_counter TO :"runtime_role";
GRANT INSERT (id, branch_id, bill_number, order_id, business_day_id, shift_id, pos_counter_id, paid_by, subtotal, tax_mode, tax_rate,
  tax_label, tax_amount, total), UPDATE (reprint_count) ON pos_bill TO :"runtime_role";
GRANT INSERT (id, branch_id, bill_id, part_no, shift_id, method_id, method_kind, method_name, amount, reference, tendered, change_due,
  customer_id, received_by) ON pos_payment TO :"runtime_role";
GRANT INSERT (id, branch_id, shift_id, kind, amount, payment_id, collection_id, reason, request_key, request_hash, created_by)
  ON pos_cash_entry TO :"runtime_role";
GRANT INSERT (id, branch_id, customer_id, kind, amount, payment_id, credit_request_id, collection_id, note, created_by)
  ON pos_customer_ledger TO :"runtime_role";
GRANT INSERT (id, branch_id, request_number, order_id, customer_id, shift_id, requested_by, bill_total, credit_amount, outstanding_before,
  credit_limit, parts, note), UPDATE (status, decided_by, decision_note, cancel_reason, bill_id) ON pos_credit_request TO :"runtime_role";
GRANT INSERT (id, branch_id, collection_number, customer_id, shift_id, received_by, method_id, method_kind, method_name, amount, reference,
  tendered, change_due, note, request_key, request_hash) ON pos_credit_collection TO :"runtime_role";
GRANT INSERT (branch_id, actor_id, request_key, request_hash, order_id, bill_id, credit_request_id) ON pos_payment_request TO :"runtime_role";
GRANT INSERT (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, session_id, before_data, after_data)
  ON pos_money_audit TO :"runtime_role";
-- Orders: paid_at is set once (the guard stamps the time).
GRANT UPDATE (paid_at) ON pos_order TO :"runtime_role";
```

Without these grants every POS-3 write fails with a permission error. The notification tables keep their P1a / P1b grants (the outbox writer, the worker and the push store already insert and update them).

### 2.4 Lock order and write order (one order everywhere; no deadlock between actions)

**Lock order** (extends POS-2 2.4: business day → order counter → order → tickets):
**shift → business day → order counter → order → tickets → credit request → customer → document counter.** An action takes only the locks it needs, always in this order. Day close locks only the day (and reads shifts and orders); shift open reads the day `FOR SHARE` (guard). Shift, credit request, customer and counter rows are locked with `SELECT … FOR UPDATE` by the service; the guards lock them again (no-op for the holder) as a backstop.

| Action | Transaction steps (in this order) |
|---|---|
| **Pay & Send** (6.4, 7) | (1) `claimRetryIdentity` (POS-2 advisory lock `pos-order:` + `pos_order_request`); replay → 7.3; (2) lock the caller's OPEN shift `FOR UPDATE` (`409 NO_OPEN_SHIFT`), counter = the shift's (`409 SHIFT_COUNTER_MISMATCH`); (3) read the payment methods and settings (no lock), validate the parts' shape (400) and methods (`409 PAYMENT_METHOD_INACTIVE`, `REFERENCE_REQUIRED`); (4) `createOrderInTransaction` (POS-2: refs, menu, day / token, order number, order, tickets, lines, add-ons, retry identity, audit); (5) the bill (5.1) from `cart total` and the settings read in (3); compare with `payment.expected_bill_total` (`409 BILL_TOTAL_CHANGED`) and Σ parts (`409 PAYMENT_TOTAL_MISMATCH`); (6) credit part: lock the customer `FOR UPDATE`, balance = last `balance_after` (0 if none; < 0 = advance, PKQ-38); not allowed / inactive → `409 CREDIT_NOT_ALLOWED`; balance + credit part > limit → `409 CREDIT_LIMIT_EXCEEDED`, or with `credit_over_limit: 'REQUEST_APPROVAL'` go to (6b); (7) draw the BILL number; bill; payments; SALE entry; CHARGE; `paid_at`; `pos_money_audit` BILL / PAY; (6b) instead of (7): draw the CREDIT_REQUEST number; insert the request (PENDING, `outstanding_before` = the balance of (6), `credit_limit` = the limit of (6), the plan as `parts`: one object per part `{ part_no, method_id, method_kind, method_name, amount, tendered, reference, customer_id }`, money as 2-decimal strings, `customer_id` (lower-case UUID text) only on the CREDIT part; the guard checks Σ amounts = `bill_total` and exactly one CREDIT part of `credit_amount` and this customer); audit CREDIT_REQUEST / REQUEST; outbox `pos.credit_approval_needed`; (8) live: `appendPosChanges` with the POS_ORDER row (`payment_state` PAID or APPROVAL_PENDING) and the new tickets — **last**, after every payment write; COMMIT |
| **Pay later** (6.5) | (1) advisory lock `pos-payment:<branch>:<user>:<key>`, read `pos_payment_request`; same hash → replay (a paid row: the bill and receipt, `201`; a waiting row: the credit request **in its current state** and the order row, `202`; both with `Idempotent-Replay: true`), other hash → `409 IDEMPOTENCY_CONFLICT`; (2) lock the caller's OPEN shift; (3) lock the order `FOR UPDATE` (branch; `404`); paid → `409 ORDER_ALREADY_PAID` (with the bill); its day not OPEN → `409 ORDER_DAY_CLOSED` (review MINOR-6); (4) lock its PENDING credit request if any: it is cancelled (`PAID_OTHERWISE`) in this transaction when the new payment is not the same request (audit CANCEL, outbox resolve); (5) – (7) as Pay & Send from the order's `items_total`; (8) `pos_payment_request` with `bill_id`; (9) live: POS_ORDER; COMMIT. With `REQUEST_APPROVAL` over the limit: (6b) of Pay & Send, then (8) `pos_payment_request` with `credit_request_id` (review MINOR-5), answer `202`. A second `REQUEST_APPROVAL` with **another** key while one is PENDING → `409 CREDIT_APPROVAL_PENDING` (with it) |
| **Credit request decision** (6.10) | Approve: (1) read the request (branch; `404`); (2) lock the request's shift `FOR UPDATE`; (3) lock the order; (4) lock the request; not PENDING → `409 ALREADY_DECIDED` (with status, by, at); (5) re-check: order unpaid, bill total now = `bill_total` (`409 CREDIT_REQUEST_STALE`), every planned method active, the customer active and credit-allowed (`409 CREDIT_NOT_ALLOWED`); (6) lock the customer; balance now = last `balance_after` (0 if none); **balance now > `outstanding_before` or limit now < `credit_limit` → `409 CREDIT_REQUEST_STALE`** with `outstanding_now`, `advance_now`, `credit_limit_now`, `over_by_now` = balance now + credit − limit now (review M-1; the ledger guard is the backstop; the request stays PENDING: the cashier withdraws it and asks again, or takes cash / card); (7) BILL number; bill (in the **request's shift**, paid by the requesting cashier); payments exactly as planned; request → APPROVED with `bill_id`, `decided_by` = approver; SALE entry; CHARGE with `credit_request_id`; `paid_at`; audits (BILL / PAY with `approved_by`, CREDIT_REQUEST / APPROVE); outbox `pos.credit_approval_resolved` (APPROVED); live POS_ORDER. Reject: (1), (3), (4), then → REJECTED, audit, outbox resolve (REJECTED), live. Withdraw (the cashier): (1), (3), (4), → CANCELLED `WITHDRAWN`, audit, outbox resolve (CANCELLED), live |
| **Shift open** (6.7) | insert the shift (guard reads the day `FOR SHARE`; unique indexes → `409`), its FLOAT entry, audit SHIFT / OPEN |
| **Cash in / out** | advisory lock `pos-cash:<branch>:<user>:<key>`; read the stored entry (replay / `409 IDEMPOTENCY_CONFLICT`); lock the shift; not OPEN → `409 SHIFT_NOT_OPEN`; drawer = Σ entries; cash out > drawer → `409 CASH_OUT_EXCEEDS_DRAWER`; insert; audit |
| **Shift close** | lock the shift; not OPEN → `409 SHIFT_NOT_OPEN` (with the shift); a PENDING credit request of it → `409 SHIFT_HAS_PENDING_CREDIT`; expected = Σ entries; ≠ the body's `expected_cash` → `409 SHIFT_CHANGED` (with the new figures); difference ≠ 0 without note → `400 CLOSE_NOTE_REQUIRED`; update; audit |
| **Shift review** | lock the shift; not CLOSED → `409 SHIFT_NOT_CLOSED`; reviewed → `409 SHIFT_ALREADY_REVIEWED`; the caller is its cashier **or its closer** → `403 OWN_SHIFT_REVIEW` (review MINOR-2); update; audit |
| **Collection** (6.8) | advisory lock `pos-collection:<branch>:<user>:<key>`, replay from `pos_credit_collection.request_key`; lock the caller's OPEN shift; lock the customer; balance; amount > outstanding (an advance would remain) and the customer not active and credit-allowed → `409 ADVANCE_NOT_ALLOWED` (`outstanding`; PKQ-38 DEFAULT); COLLECTION number; collection; COLLECTION cash entry (cash); ledger COLLECTION; audit COLLECTION / COLLECT (with `advance_after`) |
| **Opening balance** | the OPEN day `FOR SHARE` when there is one (POS-5 2.4, PKQ-359); lock the customer; an OPENING exists → `409 OPENING_BALANCE_EXISTS`; any other ledger entry exists → `409 CUSTOMER_LEDGER_STARTED` (review MINOR-1); ledger OPENING; audit CUSTOMER / OPENING_BALANCE |
| **Customer create / edit** | (edit) lock the customer; write; audit CUSTOMER / CREATE or UPDATE with before / after (PKQ-33) |
| **Reprint** | lock the bill `FOR UPDATE`; `reprint_count + 1`; audit BILL / REPRINT |
| **Day close** (POS-2 6.4, extended) | lock the day; blockers (8.5) → `409`; close |
| **Add items** (POS-2 6.6, extended) | after locking the order: paid → `409 ORDER_PAID`; PENDING credit request → `409 CREDIT_APPROVAL_PENDING` |

### 2.5 Indexes and expected sizes

Expected [technical estimate]: ≤ 1 500 bills per day (one per order), ≤ 2 parts per bill on average, ≤ 5 open shifts, ≤ 600 cash entries per shift (one per cash sale), ≤ 2 000 customers, ≤ 50 credit bills and ≤ 50 collections per day, ≤ 20 credit requests per day. Indexes in the migration: unpaid orders (`pos_order_unpaid_idx`, partial: the unpaid list and the day-close check), bills by day and shift, payments by shift and method, cash entries by shift (newest first), the ledger by customer (newest entry first: the outstanding is one index lookup), pending credit requests (partial), shifts by day / branch / not reviewed, customers by phone key and name. The shift figures (8.3) read one shift's entries, payments and collections by index.

### 2.6 What was run on PostgreSQL (2026-12-11; revision 2 re-run in full)

Throwaway databases `pos3arch2_*` built from all 28 repo migrations at 08a1113 plus 2.2 as extracted from this file, the runtime role with `runtime-grants.sql` + 2.3; all dropped afterwards.

- **Happy paths, as the runtime role.** Path 1: day start with the method seed; two shifts (float 5 000 and 0); a **Pay & Send** takeaway 2 × 850 paid card 700 (reference) + cash 1 000 (tendered 2 000, change 1 000); a dine-in sent unpaid, items added (batch 2), handed over Done, then **paid later** by another cashier at another counter **on credit** (customer phone `+92 300 1234567`, key `03001234567`; retry row names the bill); cash in 500, cash out 300; a reprint; the first cashier closes his own shift (expected 6 200, counted 6 150, difference −50, note); a Manager reviews it; tax switched on (EXCLUSIVE 16 %, GST) and a bill 850 + 136 = 986 paid in cash; the Manager closes a shift left open; day close; **the Owner reviews the shift the Manager closed** (MINOR-2: the closer may not). Path 2: opening balance 600 (first entry); an **over-limit request** (600 + 1 700 > 1 000) by cashier 2 recording balance 600 and limit 1 000, with its **pay-later retry row naming the request** (MINOR-5); after the request the balance **falls** (card collection 100 → 500) and the limit is **raised** to 1 200 — the approval is **not stale** and goes through (bill in cashier 2's shift, ledger 2 200 with the request); a request rejected, a second request **cancelled by a cash payment** in the same transaction; collections 1 000 cash (POS 1) and 300 card (POS 2) → 900; **PKQ-38:** a cash collection of 1 200 (tendered 1 500, change 300) while 900 is outstanding → balance **−300** (outstanding 0, advance 300); the next credit bill 850 uses the advance first → 550; a card collection 1 050 → −500; a credit bill 1 700 at limit 1 200 → **1 200, allowed exactly at limit + advance**; ledger 600 → 500 → 2 200 → 1 200 → 900 → −300 → 550 → −500 → 1 200; cashier 1's expected cash 4 900 = float 1 000 + two cash sales 850 + 850 + cash collections 1 000 + 1 200; document numbers BILL 5, CREDIT_REQUEST 3, COLLECTION 5. Path 3: split card 200 + cash 250 (change 250) + credit 400; credit 400 + 600 exactly at the limit 1 000; the limit lowered below the balance (allowed); a Done order paid later; cash out of the whole drawer then close at 0; two reprints; a method renamed (payments keep the old name).
- **164 refusals**, each for the intended reason (the guard message, CHECK, unique index or missing grant was checked one by one). The 142 of the first check, with the credit-request cases rewritten so that every other field is valid (the new MINOR-3 checks would otherwise refuse them first): shifts (second open of a cashier / counter, closed day, switched-off counter, STATION user, no FLOAT / wrong FLOAT / second FLOAT at COMMIT, inserted CLOSED, float / counter changed, close with wrong expected / difference / without counted, note without close, close and review together, reopen, counted changed after close, own review, second review, review of an open shift, delete / truncate as owner, close with a pending credit request); cash entries (closed shift, other user, cash out beyond the drawer, missing reason / key, positive cash out, duplicate key, SALE without / with a wrong payment, second SALE, owner update / delete, runtime update); bills (second bill, wrong subtotal, closed shift, other cashier, other counter, tax while off, wrong tax, wrong total, a discount, parts ≠ total, no parts, order left unpaid, order paid without bill, number drawn unused / skipped, owner total change, reprint + 2, runtime change, delete, paid while a credit request stays pending); payments (added later, inactive method, wrong method name, missing reference, tendered < amount, wrong change, two cash parts, credit without customer, card with customer, kind ≠ method kind, other shift, cash part without SALE, credit part without CHARGE, owner update / delete); credit (not allowed, inactive, over the limit, over the limit with a pending request, approved request of another amount, wrong amount, caller-supplied balance, request within the limit, request for a paid order / in a closed shift / by another cashier / for a non-credit customer / inserted APPROVED / second pending / number unused / items added while pending / own decision / approved without its bill or with another total / amount changed / decided twice / delete); opening (twice — now refused by the "first entry" rule —, no note, negative); collections (an advance for a customer not allowed credit, closed shift, other cashier, CREDIT method, no ledger row, cash not in the drawer, card in the drawer, duplicate key, owner update); customers (same phone as `0300-1234567` and `0092 300 1234567`, negative limit, delete, creator changed); orders (items on a paid order, unpaid again, inserted paid, Done order paid with another change); day close (orders not Done, unpaid order, open shift); methods (cash off, second CASH / CREDIT, reference on cash, kind change, duplicate name with a hidden ZWNJ, delete); settings (mode without rate, rate 0, 100); audits (STATION role, action of another entity, owner update / truncate); retry rows (same key twice, owner update); notifications (**a lock-screen token for a credit request: refused by the unchanged entity-type CHECK, M-2**; an unknown entity type); grants (runtime delete of a cash entry, runtime change of `paid_at`). **22 new:** approval stale because the balance rose (a within-limit charge after the request) and because the limit was lowered (M-1); opening after a charge and after a collection that left an advance (MINOR-1); review by the shift's closer (MINOR-2); credit request with a balance or a limit other than the customer's, two CREDIT parts, a CREDIT part of another amount or for another customer, parts not adding up to the bill total, a part without an amount, a part that is not an object, no CREDIT part (MINOR-3); a retry row naming both a bill and a request, or neither (MINOR-5); a bill and a credit request for an order of a closed day (MINOR-6); an advance for an inactive customer and after the customer's credit was switched off; a charge beyond limit + advance (advance 200, limit 1 000, charge 1 700 → 1 500); a within-limit charge naming a request that is not its bill's.
- **Concurrency, two real sessions each** (one holds its transaction 2 s). The 8 of the first check, unchanged results: two cashiers charge one customer at once (700 + 700 > 1 000) → the second waits on the customer row and is refused, balance 700; two cashiers pay one order at once → one bill; two approvers approve one request at once → one bill, one charge; approve while the cashier pays the same order in cash → the second refused, the request APPROVED; two cash-outs together beyond the drawer → the second refused; a shift close computed before a cash-out commits → refused (expected changed); a shift opened while the day is being closed (both orders) → whichever commits first wins, the other is refused, never an open shift in a closed day. **5 new:** (M-1) a within-limit charge of 850 holds the customer while an older over-limit request (recorded at balance 0) is approved → the approval waits and is refused as **stale** (balance now 850), the request stays PENDING; (M-1, other order) the approval holds the customer, a within-limit charge waits and is refused over the limit (1 700 + 850); (MINOR-3) a credit request written from a balance read before a concurrent charge committed → the guard waits on the customer row and refuses it (balance 850 ≠ 0); (MINOR-1) an opening balance entered while a charge of the customer is being saved → waits, refused; (PKQ-38) a collection that would leave an advance while the Manager switches the customer's credit off → waits, refused. **Five parallel cashiers × 20 Pay & Send transactions:** bill numbers 1 … 101, order numbers 1 … 103, tokens 1 … 102, each contiguous with no duplicate; every shift's account = float + its cash sales.
- **Upgrade (MINOR-6):** POS-2 only: a day closed with a Done takeaway left unpaid (POS-2 allows it); POS-3 Up applied with no OPEN day; a new day and shift; paying the old order → refused by the bill guard ("Only an order of the OPEN business day is paid in POS-3"); the order stays unpaid.
- **Down / Up:** as stated above 2.2's SQL (identical schema and 68 `role_permission` rows after Down; Up again; Down refused with shifts / bills, with a customer, and after a user changed a seeded method).
- **Speed (database part, localhost, `pgbench`, 400 runs, one session; re-run):** a 1-line order create alone p50 0.95 ms / p95 1.18 ms; the same create **plus** the payment (shift lock, BILL number, bill with the day check, payment, SALE entry, `paid_at`, all deferred checks) p50 2.85 ms / p95 3.46 ms (first check: 3.1 / 4.6 ms): the payment adds about 2 – 3 ms to POS-2's measured 10-line create (p50 5.7 ms). POS_ORDER worst case (first check, row shape unchanged) **980 bytes** ≤ 1 024.

---

## 3. Rules and where each is enforced

| # | Rule | Source | API (clean error) | Database backstop |
|---|---|---|---|---|
| 3.1 | Pay & Send: order, payment and tickets in one transaction; a failed payment check leaves no order, token, number or ticket; the kitchen gets nothing before COMMIT | PKQ-05, R-43 | 7 | one transaction; live rows written last, published at COMMIT |
| 3.2 | Send without payment for every order type; payment later through the payment request; an unpaid order is on the unpaid list | PKQ-05, R-43 | 6.5, 6.6 | `pos_order.paid_at` NULL |
| 3.3 | A paid bill never changes; nothing is added to a paid order (new small order instead) | PKQ-27, R-46, R-49 | `409 ORDER_PAID` | bill guard (only `reprint_count + 1`), order guard |
| 3.4 | Payments only in the caller's own OPEN shift; the money is in that cashier's account | R-50, R-61, PKQ-06 | `409 NO_OPEN_SHIFT` | bill / payment / cash-entry guards (shift OPEN, cashier = shift's) |
| 3.5 | One OPEN shift per cashier and per counter; a shift belongs to the OPEN day | R-50 DEFAULT | `409 SHIFT_ALREADY_OPEN`, `COUNTER_HAS_OPEN_SHIFT`, `NO_OPEN_DAY` | two partial unique indexes; shift guard (`FOR SHARE` on the day) |
| 3.6 | Parts add up to the bill total exactly; cash shows the change; at most one cash and one credit part; reference when the method requires it | R-41, R-42 | `409 PAYMENT_TOTAL_MISMATCH`, `REFERENCE_REQUIRED`, `400` | deferred `pos_check_bill_state`; `pos_payment_by_kind`; unique indexes; payment guard |
| 3.7 | Expected cash = float + cash sales + cash collections + cash in − cash out (the sum of the account) | R-50 | 8.3 | close guard (expected = Σ); entries insert-only |
| 3.8 | The cashier sees his figures and closes his own shift; the difference is stored, with his reason when it is not 0 (PKQ-36); a Manager / Owner reviews later (neither its cashier nor its closer) | PKQ-06, PKQ-36; review MINOR-2 | 8, `400 CLOSE_NOTE_REQUIRED`, `403 OWN_SHIFT_REVIEW` | `pos_shift_closed`, `pos_shift_difference`, review CHECK, guard |
| 3.9 | Cash in / out with a reason; the drawer never below zero | PKQ-06 DEFAULT | `409 CASH_OUT_EXCEEDS_DRAWER` | cash-entry CHECK and guard (shift row lock) |
| 3.10 | No tax now; a tax setting switched on later; the bill keeps the setting of its moment | PKQ-07 | 5.1 | `pos_setting_tax`, bill guard (= setting), `pos_bill_tax` CHECK |
| 3.11 | Credit only to an active customer marked credit-allowed, within the limit (balance + credit ≤ limit; an advance is used first and adds headroom) | PKQ-08, PKQ-38 | `409 CREDIT_NOT_ALLOWED`, `CREDIT_LIMIT_EXCEEDED` | ledger guard under the customer's row lock |
| 3.12 | Over the limit only with an Owner / Manager approval of this bill; the limit does not change; nobody decides his own request; the request records the balance and limit of its moment; an approval is refused when the balance rose or the limit fell since | PKQ-32; review M-1, MINOR-3 | 9.2, `409 CREDIT_REQUEST_STALE` | `pos_credit_request` CHECKs and guard (balance, limit and plan under the customer's lock); ledger guard (APPROVED request of this bill and amount, not stale) |
| 3.13 | While a credit request is pending: no items added, the shift cannot close, the day cannot close (unpaid); paying otherwise cancels it | PKQ-32 DEFAULT | `409 CREDIT_APPROVAL_PENDING`, `SHIFT_HAS_PENDING_CREDIT` | order guard, shift guard, deferred bill check |
| 3.14 | Collection at the POS into the receiving cashier's shift; more than the outstanding becomes an advance (only for an active, credit-allowed customer); opening balance once per customer with a note, only as his first ledger entry | PKQ-34, PKQ-38; review MINOR-1 | `409 ADVANCE_NOT_ALLOWED`, `OPENING_BALANCE_EXISTS`, `CUSTOMER_LEDGER_STARTED` | ledger guard; unique OPENING; collection guard and deferred check |
| 3.15 | Credit allowed and limit set by Owner / Manager (`customer.credit.manage`); every change recorded | PKQ-33 | 4, 12 | `pos_money_audit` CUSTOMER UPDATE (before / after) |
| 3.16 | Bill, request and collection numbers per branch, never restart, no gap | DEFAULT | — | `pos_doc_counter` guard + deferred "drawn = used" |
| 3.17 | Retried saves happen once (Pay & Send, pay later incl. its 202 approval path, cash in / out, collection) | C.0.5; review MINOR-5 | `Idempotency-Key` | `pos_order_request`, `pos_payment_request` (bill or credit request), unique request keys |
| 3.18 | Day close refused while a shift is open or an order is unpaid (and, from POS-2, not Done) | R-75; Master DEFAULT | `409 DAY_HAS_OPEN_SHIFTS`, `DAY_HAS_UNPAID_ORDERS` | day guard |
| 3.19 | Nothing is deleted; corrections are new linked rows (POS-5) | R-06 | no DELETE route | triggers |
| 3.20 | No money on a department screen or in KDS_TICKET; the POS board row carries only `payment_state` | R-24, R-112 | 11 | KDS shapes unchanged |
| 3.21 | Only orders of the OPEN business day are paid (orders left unpaid in days closed under POS-2 stay unpaid; POS-4 changes the rule for riders) | review MINOR-6 | `409 ORDER_DAY_CLOSED` | bill and credit-request guards |
| 3.22 | Bill totals are not rounded to whole rupees | PKQ-37 | 5.1 | `pos_bill_total` CHECK (exact) |
| 3.23 | No money decision from a locked phone: the credit approval has no lock-screen token | review M-2 | 9.2 | `notification_action_token` entity type stays `REQUISITION` |

---

## 4. Roles and permissions

### 4.1 Codes (new)

| Code | Group | Label (catalog text) | Requires | Owner-only | Starting roles |
|---|---|---|---|---|---|
| `pos.shift.own` | POS payments | Open, see and close my own shift at a counter | `pos.order.view` | No | Owner, Manager, Cashier |
| `pos.cash.inout` | POS payments | Cash in and cash out (with a reason) in my own shift | `pos.shift.own` | No | Owner, Manager, Cashier |
| `pos.payment.take` | POS payments | Take payments (Pay & Send, pay later) in my own shift | `pos.order.view`, `pos.shift.own` | No | Owner, Manager, Cashier |
| `pos.payment.credit` | POS payments | Use Credit (udhaar) in a payment, and ask for approval over the limit | `pos.payment.take`, `customer.view` | No | Owner, Manager, Cashier |
| `pos.bill.reprint` | POS payments | Reprint a receipt (printed "Duplicate") | `pos.order.view` | No | Owner, Manager, Cashier |
| `pos.shift.manage` | POS payments | See every shift with its cash figures, close a shift left open, review closed shifts | `pos.order.view` | No | Owner, Manager |
| `pos.bill.setup` | POS payments | Payment methods, receipt text and the tax setting | — | No | Owner, Manager (open point O-1) |
| `pos.credit.approve` | Customers and credit | Approve or reject a credit bill over the customer's limit | `customer.view` | No | Owner, Manager |
| `customer.view` | Customers and credit | Find customers; see their outstanding, limit and ledger | — | No | Owner, Manager, Cashier |
| `customer.credit.manage` | Customers and credit | Add and edit customers, credit allowed and limit, enter the opening balance | `customer.view` | No | Owner, Manager (PKQ-33 CONFIRMED; the Owner can take it away on the matrix) |
| `customer.credit.collect` | Customers and credit | Receive a credit customer's payment at the counter (into my own shift) | `customer.view`, `pos.shift.own` | No | Owner, Manager, Cashier |

- Pay & Send needs `pos.order.create` (POS-2) **and** `pos.payment.take`; a credit part also `pos.payment.credit`. The unpaid list and the bill view need `pos.order.view`.
- Manager starts with every new code (ADR-0015); Store Keeper, Kitchen and Station with none; a STATION can never hold any of them (POS-2 4.3: only `kds.*`).
- Registered in `backend/src/identity/domain/permissions.ts`: the `REQUIRES` rows above; `PERMISSION_CATALOG` groups "POS payments" (after "POS orders") and "Customers and credit" (after "POS payments", before "Kitchen screens"); `CASHIER_STARTING_CODES` += `pos.shift.own`, `pos.cash.inout`, `pos.payment.take`, `pos.payment.credit`, `pos.bill.reprint`, `customer.view`, `customer.credit.collect`. Migration seed 2.2 part 16. Tests: `tests/unit/permissions.test.ts` (Manager seed of all migrations = `GRANTABLE_CODES`; Cashier seed = starting codes); `frontend/src/test/permissions.ts`. Regenerate `docs/reference/PERMISSIONS.md`, `ERROR-CODES.md`, `DATABASE.md`.
- **Approval phone / lock-screen tick (P1b; review MINOR-4, O-11 accepted with these conditions):** today granted only to holders of `requisition.approve`. POS-3 widens "approver" to **holders of `requisition.approve` or `pos.credit.approve`**:
  - `backend/src/identity/domain/` defines `APPROVER_CODES = ['requisition.approve', 'pos.credit.approve'] as const` and one helper `holdsApproverCode(permissions: Iterable<string> | ReadonlySet<string>): boolean` (true when any approver code is held). No other file lists the codes.
  - Used by `approvalPhoneEligible` and `approvalPhoneUserEligible` (`identity/domain/session-class.ts`, replacing `permissions.includes('requisition.approve')`), by `permission-service.ts` (an approval phone falls back in the same transaction when **either** code is removed from a role or a user — today only `requisition.approve`; `endIneligibleApprovalPhones` re-checks each user with the helper, so a user who still holds the other code keeps his phone), by the role-change path in `user-service.ts`, and by `canApprove` in `notifications/application/push-service.ts` (the `lock_screen_ack` tick, `lock_screen_approve`, `approval_phone_eligible`).
  - What it widens: a holder of only `pos.credit.approve` may tick the lock-screen acknowledgement and get the 12-hour / 7-day approval-phone session. It does **not** add a lock-screen Approve for credit (M-2): the P1b token is minted only for requisitions, so a stolen approval phone can approve credit **only after opening the app** (the in-app notification or `/pos/credit-approvals`, behind the phone's own session). Recorded in ADR-0014, "Update 2026-12-11 (POS-3)".
  - Tests: the helper (each code alone, both, none); an approval phone of a user holding only `pos.credit.approve` starts, and ends with `PERMISSION_CHANGED` when that code is blocked for him; a user holding both keeps it when one is removed.

### 4.2 Who may do what (one table for QA)

| Action | Permission (+ rule) |
|---|---|
| Pay & Send | `pos.order.create` + `pos.payment.take` (+ `pos.payment.credit` for a credit part); own OPEN shift, its counter |
| pay an unpaid order | `pos.payment.take` (+ `pos.payment.credit`); own OPEN shift |
| ask for over-limit approval; withdraw it | `pos.payment.credit`; own OPEN shift; withdraw: the requester, or `pos.credit.approve` holders by Reject |
| approve / reject a credit request | `pos.credit.approve`; not the requester |
| view a bill, print the unpaid bill, unpaid list | `pos.order.view` |
| reprint a receipt | `pos.bill.reprint` |
| open / see / close own shift | `pos.shift.own` |
| cash in / out | `pos.cash.inout`, own OPEN shift |
| list all shifts, close another's shift, review | `pos.shift.manage` (review: neither his own shift nor one he closed, MINOR-2) |
| customers: find, see outstanding and ledger | `customer.view` |
| customers: add, edit, credit allowed / limit, opening balance (only while the customer has no ledger entry, MINOR-1) | `customer.credit.manage` |
| collect from a credit customer (more than he owes = an advance, only for an active credit customer, PKQ-38) | `customer.credit.collect`, own OPEN shift |
| payment methods, receipt text, tax | `pos.bill.setup` |
| close the day | `pos.day.manage` (POS-2) |

---

## 5. Money rules

### 5.1 Bill and tax (PKQ-07)

- **Subtotal** = the order's `items_total` (POS-2: Σ line totals, prices from the menu at Send). **Discount** = 0 (POS-5 hook). **Base** = subtotal − discount.
- **Tax setting** (per branch, `pos_setting`): `tax: null` (default: no tax) or `{ mode: 'EXCLUSIVE' | 'INCLUSIVE', rate: "16.00", label: "GST" }` (rate 0.01 … 99.99, label 1 … 20 characters). It is not live: a POS reads it at `GET /api/pos/start`, and a payment with a stale total answers `409 BILL_TOTAL_CHANGED` with the current figures and settings.
- **Algorithm (exact, integers; the database function `pos_bill_tax`, the service and the browser use the same):** b = base in paisa, r = rate in hundredths of a percent (16.00 % → 1 600).
  - EXCLUSIVE: tax = ⌊(2·b·r + 10 000) / 20 000⌋ (half up); total = b + tax.
  - INCLUSIVE: net = ⌊(2·b·10 000 + (10 000 + r)) / (2·(10 000 + r))⌋; tax = b − net; total = b.
  - no tax: tax = 0; total = b.
- **Vectors** (unit tests in backend and frontend, and the database function): 1 700.00 EXCL 16 → tax 272.00, total 1 972.00; 1 700.00 INCL 16 → 234.48, total 1 700.00; 850.00 EXCL 16 → 136.00, 986.00; 0.05 EXCL 5 → 0.00 (0.0025 rounds down); 0.10 EXCL 5 → 0.01 (0.005 rounds up); 999.99 INCL 17.50 → 148.93 (net 851.06); 1 234.56 EXCL 0.01 → 0.12; 100.00 INCL 99.99 → 50.00 (net 50.00: 100 / 1.9999 = 50.0025).
- The bill stores the mode, rate and label of the moment it was paid; a later setting change never changes a bill. The receipt shows the tax line only when the bill has a mode: EXCLUSIVE "GST 16% 136.00" above the total; INCLUSIVE "Includes GST 16% 234.48" below the total.
- No rounding of totals to whole rupees (**CONFIRMED, PKQ-37**: "Nahi, jaisa bane"; O-6 resolved). A total with paisa (only possible with tax on) is shown and paid as it is; cash change is given in paisa as computed.

### 5.2 Payment parts

`parts` (1 … 5; none only when the total is 0):

| Method kind | Part fields | Rules |
|---|---|---|
| CASH | `amount`, `tendered` | at most one; `tendered ≥ amount`; `change_due = tendered − amount` (server-computed); `tendered ≤ amount + 100 000.00` (typo guard) [DEFAULT] |
| CARD / ONLINE | `amount`, `reference?` | `reference` 1 … 40 characters, required when the method says so; no terminal connection |
| CREDIT | `amount`, `customer_id` | at most one; 9.1 |

Σ `amount` = bill total exactly (`409 PAYMENT_TOTAL_MISMATCH` with `total`, `parts_total`). Over-tendering is possible only in cash. Methods must be active (`409 PAYMENT_METHOD_INACTIVE`, `method_ids`). The bill's `change_due` (receipt and answer) = the cash part's change, or 0.

### 5.3 The cashier's account (R-50, PKQ-06)

The shift's `pos_cash_entry` rows: FLOAT (the opening float), SALE (each cash part, its amount — not the tendered note), COLLECTION (each cash collection), CASH_IN (+, reason), CASH_OUT (−, reason: expenses, drop to the safe …). **Expected cash = their sum.** Card, online and credit parts are not in the drawer; they are shown as figures (8.3). A rider's payment (POS-4) and a credit collection go into the **receiving** cashier's account (R-61, PKQ-34).

### 5.4 Credit

See 9. Balance = the customer's last `balance_after` = Σ ledger (signed; PKQ-38). Outstanding = max(0, balance); advance = max(0, −balance). Available credit = max(0, limit − balance) when credit-allowed and active, else 0 (an advance adds to it: limit 1 000 with an advance of 300 → available 1 300) [DEFAULT, PKQ-38].

---

## 6. API

### 6.1 Common rules

- POS-1 5.1 and POS-2 6.1 apply (JSON, `.strict()`, errors `{ error, message, …details }`, login → permission → read, other branch → 404, decimal-string money, paging `limit` / `cursor` / `X-Next-Cursor`, `server_time` in screen answers).
- **`Idempotency-Key` is required** on `POST /api/pos/orders/pay-and-send`, `POST /api/pos/orders/:id/payments`, `POST /api/pos/shifts/:id/cash-entries`, `POST /api/pos/customers/:id/collections` (`400 IDEMPOTENCY_KEY_REQUIRED` / `INVALID_IDEMPOTENCY_KEY`). Identity = (branch, user, key). Hash = SHA-256 of the canonical JSON of `{ route, body }` with routes `PAY_AND_SEND`, `PAY:<order id>`, `CASH:<shift id>`, `COLLECT:<customer id>`. Same key + same hash → the stored result (`201` + `Idempotent-Replay: true`, no write, no event); other hash → `409 IDEMPOTENCY_CONFLICT`. Pay & Send shares POS-2's `pos_order_request` (kind CREATE) and its advisory lock `pos-order:` — the same key cannot be a plain Send and a Pay & Send. Nothing is stored when the request fails.
- Money in bodies is a decimal string with at most 2 decimals, > 0 unless stated (`^[0-9]{1,12}(\.[0-9]{1,2})?$`); the service normalises to 2 decimals before comparing.
- Free texts (reason, note) 3 … 200 characters (close / review notes 1 … 300), trimmed, the POS-2 order text rules (no control or invisible characters; empty → null).

### 6.2 Shapes (TypeScript = the contract; the frontend copies them into `src/features/pos/types.ts`)

```ts
type Money = string;
type PaymentState = 'UNPAID' | 'APPROVAL_PENDING' | 'PAID';
type MethodKind = 'CASH' | 'CARD' | 'ONLINE' | 'CREDIT';

/** POS-2 PosOrderRow + one field (the POS_ORDER live row, 11). */
interface PosOrderRow { /* POS-2 fields … */ payment_state: PaymentState }

/** POS-2 PosOrder + the bill summary and the credit request. */
interface PosOrder extends PosOrderRow {
  /* POS-2 fields … */
  bill: { id: string; bill_number: number; total: Money; paid_at: string } | null;
  credit_request: CreditRequest | null;              // the PENDING one, else the newest
}

interface TaxSetting { mode: 'EXCLUSIVE' | 'INCLUSIVE'; rate: Money; label: string }
interface BillSettings { tax: TaxSetting | null; receipt_header: string | null; receipt_footer: string | null }

interface PaymentMethod { id: string; name: string; kind: MethodKind; reference_required: boolean; sort_order: number; active: boolean }

interface PaymentPartInput {
  method_id: string; amount: Money;
  tendered?: Money;                                  // CASH: required
  reference?: string | null;                         // CARD / ONLINE: required when the method says so
  customer_id?: string;                              // CREDIT: required
}
interface PaymentInput {
  expected_bill_total: Money;                        // the total the screen showed (subtotal + tax when exclusive)
  parts: PaymentPartInput[];                         // 0 … 5 (0 only for a total of 0)
  credit_over_limit?: 'REFUSE' | 'REQUEST_APPROVAL'; // default REFUSE
  credit_note?: string | null;                       // the cashier's note for the approver (≤ 200)
}

interface BillPayment {
  part_no: number; method_id: string; method_name: string; method_kind: MethodKind; amount: Money;
  reference: string | null; tendered: Money | null; change_due: Money | null;
  customer: { id: string; name: string; phone: string } | null;
}
interface Bill {
  id: string; bill_number: number; status: 'PAID';
  order_id: string; order_number: number; token_no: number | null; order_type: 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY';
  business_day_id: string; shift_id: string; counter_name: string; paid_by: string; paid_by_name: string;
  approved_by_name: string | null;                   // set when paid through an approved credit request
  subtotal: Money; discount_total: Money; tax: (TaxSetting & { amount: Money }) | null; total: Money;
  payments: BillPayment[]; change_due: Money; reprint_count: number; paid_at: string;
}

interface CreditRequest {
  id: string; request_number: number; order_id: string; order_number: number; token_no: number | null; table_name: string | null;
  customer: { id: string; name: string; phone: string };
  shift_id: string; counter_name: string; requested_by_name: string;
  bill_total: Money; credit_amount: Money;
  outstanding_before: Money; advance_before: Money;  // from the signed balance recorded with the request: max(b, 0), max(−b, 0)
  credit_limit: Money; over_by: Money;                // balance before + credit − limit
  parts: { method_name: string; method_kind: MethodKind; amount: Money; tendered: Money | null; reference: string | null }[];
  note: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  decided_by_name: string | null; decided_at: string | null; decision_note: string | null;
  cancel_reason: 'PAID_OTHERWISE' | 'WITHDRAWN' | null; bill_id: string | null; created_at: string;
}

interface CustomerRow {
  id: string; name: string; phone: string; credit_allowed: boolean; credit_limit: Money; active: boolean;
  outstanding: Money; advance: Money;               // max(balance, 0), max(−balance, 0) (PKQ-38)
  available_credit: Money;                           // max(0, limit − balance) when active and credit-allowed, else 0
  has_opening_balance: boolean;
  opening_balance_allowed: boolean;                  // no ledger entry yet (review MINOR-1): the button shows only then
  note: string | null;
}
interface LedgerEntry {
  entry_no: number; kind: 'OPENING' | 'CHARGE' | 'COLLECTION'; amount: Money;
  balance_after: Money;                              // signed: "-300.00" = advance 300 (the screen shows "Advance Rs 300")
  bill_number: number | null; order_number: number | null; collection_number: number | null; credit_request_number: number | null;
  note: string | null; created_by_name: string; created_at: string;
}
interface Collection {
  id: string; collection_number: number; customer: { id: string; name: string; phone: string };
  method_name: string; method_kind: Exclude<MethodKind, 'CREDIT'>; amount: Money; reference: string | null;
  tendered: Money | null; change_due: Money | null; note: string | null;
  received_by_name: string; counter_name: string; outstanding_after: Money; advance_after: Money; created_at: string;
}

interface ShiftFigures {
  opening_float: Money; cash_sales: Money; cash_collections: Money; cash_in: Money; cash_out: Money;
  expected_cash: Money;                              // = Σ account; for a CLOSED shift the stored value
  by_method: { method_id: string; method_name: string; kind: MethodKind; sales: Money; collections: Money; count: number }[];
  sales_total: Money; bill_count: number; credit_total: Money; pending_credit_requests: number;
}
interface CashEntry { id: string; kind: 'FLOAT' | 'SALE' | 'COLLECTION' | 'CASH_IN' | 'CASH_OUT'; amount: Money; reason: string | null;
  bill_number: number | null; collection_number: number | null; created_at: string }
interface ShiftSummary {
  id: string; business_day_id: string; business_date: string; counter_id: string; counter_name: string;
  cashier_id: string; cashier_name: string; status: 'OPEN' | 'CLOSED'; opened_at: string;
  closed_at: string | null; closed_by_name: string | null;
  expected_cash: Money | null; counted_cash: Money | null; cash_difference: Money | null;   // CLOSED only
  cash_out_total: Money;                             // Σ CASH_OUT of the shift (shown on "Not reviewed" rows; review note)
  closed_by_id: string | null; reviewed: boolean;    // closed_by_id: the screen hides Review for the closer (MINOR-2)
}
interface ShiftDetail extends ShiftSummary {
  figures: ShiftFigures; entries: CashEntry[]; entries_truncated: boolean;   // newest first, ≤ 300
  close_note: string | null; reviewed_by_name: string | null; reviewed_at: string | null; review_note: string | null;
  server_time: string;
}
```

Receipt: 10.2.

**Credit view (section 21, security review MINOR-3, Master's decision 2026-12-12).** A caller **without `customer.view`** never sees a customer's credit figures or identity through an order, a bill or a receipt: `PosOrder.credit_request` is reduced to `{ id, request_number, status }` (type `CreditRequestRef`); `Bill.payments[].customer` and `Receipt.credit` are **left out** (the properties are absent), and `Receipt.payments[].customer_name` is `null`. The same applies inside `409 ORDER_ALREADY_PAID` (`bill`) and `409 CREDIT_APPROVAL_PENDING` of add items (`credit_request`). A caller holding `customer.view` gets every shape above unchanged. The screens read the reduced shapes: the receipt prints without the credit block, the order detail shows "Credit approval: <status> (CR-n)". In the day-close refusals of 6.11, `blockers.open_shifts[].cash_out_total` is `null` on another cashier's shift for a caller without `pos.shift.manage` (N-2).

### 6.3 `GET /api/pos/start` (POS-2, extended)

Adds `my_shift: ShiftSummary | null` (the caller's OPEN shift, without figures: one index lookup), `payment_methods: PaymentMethod[]` (active, sort order), `bill_settings: BillSettings`, `unpaid_count: number` (the open day), and per counter `open_shift: { cashier_name: string } | null` (`counters: { id, name, open_shift }[]`). Board rows carry `payment_state`. Still one request opens the Counter.

### 6.4 `POST /api/pos/orders/pay-and-send` — Pay & Send (`Idempotency-Key`)

Permission `pos.order.create` + `pos.payment.take` (+ `pos.payment.credit` when a part is CREDIT). Body: POS-2's `CreateOrderBody` (6.5) **plus** `payment: PaymentInput`. `pos_counter_id` must be the caller's open shift's counter. Steps: 2.4 / 7.

| Answer | When |
|---|---|
| `201 { order: PosOrder, bill: Bill, receipt: Receipt }` + `X-Menu-Version` | paid |
| `201 { order: PosOrder, bill: null, receipt: null, credit_request: CreditRequest }` + `X-Menu-Version` | `credit_over_limit: 'REQUEST_APPROVAL'` and the credit part is over the limit: the order is sent (tickets go to the kitchen at once: **CONFIRMED, PKQ-35**) and waits APPROVAL_PENDING |
| the same with `Idempotent-Replay: true` | replay (7.3) |

Errors: POS-2 6.5's (`ITEM_NOT_AVAILABLE`, `DEAL_CHOICE_INVALID`, `MENU_CHANGED`, `NO_OPEN_DAY`, `COUNTER_INACTIVE`, …) **and** `409 NO_OPEN_SHIFT`, `409 SHIFT_COUNTER_MISMATCH` (`shift_counter_id`), `409 BILL_TOTAL_CHANGED` (`subtotal`, `tax`, `total`, `bill_settings`), `409 PAYMENT_TOTAL_MISMATCH` (`total`, `parts_total`), `409 PAYMENT_METHOD_INACTIVE` (`method_ids`), `409 REFERENCE_REQUIRED` (`part_index`), `404 CUSTOMER_NOT_FOUND`, `409 CREDIT_NOT_ALLOWED` (`customer`), `409 CREDIT_LIMIT_EXCEEDED` (`customer: CustomerRow`, `credit_amount`, `over_by`, `can_request_approval: boolean` = caller holds `pos.payment.credit`), `400 VALIDATION_ERROR` (parts shape: two cash parts, tendered < amount, a field of another kind). Every refusal leaves nothing.

### 6.5 `POST /api/pos/orders/:id/payments` — pay later (`Idempotency-Key`)

Permission `pos.payment.take` (+ `pos.payment.credit`). Body `PaymentInput`. Any unpaid order of the branch **in the OPEN business day** (any counter, Done or not); an order of a closed day (left unpaid under POS-2, before this slice) → `409 ORDER_DAY_CLOSED` (`business_date`) until POS-4 changes the rule for riders (review MINOR-6). A PENDING credit request of the order is cancelled (PAID_OTHERWISE) in the same transaction (PKQ-32 DEFAULT). Answers: `201 { bill: Bill, receipt: Receipt, order: PosOrderRow }`; with an over-limit credit and `REQUEST_APPROVAL`: `202 { credit_request: CreditRequest, order: PosOrderRow }`. **Retry (review MINOR-5):** both answers store a `pos_payment_request` row (the bill, or the credit request); the same key and body replays — `201` with the bill and receipt (`duplicate: false`), or `202` with the request **in its current state** (PENDING, APPROVED with `bill_id`, REJECTED or CANCELLED) and the current order row — with `Idempotent-Replay: true`; the same key with another body → `409 IDEMPOTENCY_CONFLICT`. Errors: as 6.4 (no menu errors) plus `404 POS_ORDER_NOT_FOUND`, `409 ORDER_ALREADY_PAID` (`bill: Bill`), `409 ORDER_DAY_CLOSED`, `409 CREDIT_APPROVAL_PENDING` (`credit_request`; a second `REQUEST_APPROVAL` under another key).

### 6.6 Bills

| Method and path | Permission | Success / errors |
|---|---|---|
| `GET /api/pos/orders/:id/bill` | `pos.order.view` | `200 { bill: Bill \| null, receipt: Receipt }` — paid: the stored bill and its receipt (`kind: 'RECEIPT'`, `duplicate: false`; reading is not a reprint); unpaid: no bill, a computed **unpaid bill** (`kind: 'UNPAID_BILL'`, `bill_number: null`, current tax setting) for printing (not recorded [DEFAULT]) and for the pay dialog. `404 POS_ORDER_NOT_FOUND` |
| `GET /api/pos/bills/:id` | `pos.order.view` | `200 { bill, receipt }`; `404 POS_BILL_NOT_FOUND` |
| `POST /api/pos/bills/:id/reprint` | `pos.bill.reprint` | `200 { bill, receipt }` with `receipt.duplicate: true`, `reprint_no` = new `reprint_count`; audited. No key: every press is one more counted reprint (the button is disabled while pending) [technical] |
| `GET /api/pos/orders/unpaid?day_id&search&limit&cursor` | `pos.order.view` | `200 PosOrderRow[]`, oldest first, `payment_state` UNPAID or APPROVAL_PENDING; default day: the OPEN day, else the newest; search as POS-2 6.8 |

`POST /api/pos/orders/:id/lines` (POS-2 6.6) now refuses a paid order (`409 ORDER_PAID`, "This order is paid; take a new order for the extra item") and an order with a pending credit request (`409 CREDIT_APPROVAL_PENDING`).

### 6.7 Shifts

| Method and path | Permission | Body | Success | Errors |
|---|---|---|---|---|
| `POST /api/pos/shifts` | `pos.shift.own` | `{ pos_counter_id, opening_float: Money (≥ 0, ≤ 10 000 000) }` | `201 ShiftDetail` | `409 NO_OPEN_DAY`; `409 SHIFT_ALREADY_OPEN` (`shift: ShiftSummary`: the screen treats the same counter as success); `409 COUNTER_HAS_OPEN_SHIFT` (`cashier_name`, `opened_at`); `404 POS_COUNTER_NOT_FOUND`; `409 COUNTER_INACTIVE`; `403 STATION_NOT_ALLOWED` (guard) |
| `GET /api/pos/shifts/current` | `pos.shift.own` | — | `200 { shift: ShiftDetail \| null }` | — |
| `GET /api/pos/shifts/:id` | own: `pos.shift.own`; any: `pos.shift.manage` | — | `200 ShiftDetail` | `404 POS_SHIFT_NOT_FOUND` (also another's without manage) |
| `POST /api/pos/shifts/:id/cash-entries` (`Idempotency-Key`) | `pos.cash.inout`, own shift | `{ kind: 'CASH_IN' \| 'CASH_OUT', amount, reason }` | `201 ShiftDetail` | `409 SHIFT_NOT_OPEN`; `409 CASH_OUT_EXCEEDS_DRAWER` (`expected_cash`); `404` (another's) |
| `POST /api/pos/shifts/:id/close` | own: `pos.shift.own`; another's: `pos.shift.manage` | `{ counted_cash: Money (≥ 0), expected_cash: Money (as shown), note?: string }` | `200 ShiftDetail` | `409 SHIFT_NOT_OPEN` (`shift`: a repeat after a lost answer shows the result); `409 SHIFT_CHANGED` (`figures`); `409 SHIFT_HAS_PENDING_CREDIT` (`credit_requests`); `400 CLOSE_NOTE_REQUIRED` (difference ≠ 0) |
| `GET /api/pos/shifts?day_id&status=OPEN\|CLOSED&reviewed=true\|false&cashier_id&limit&cursor` | `pos.shift.manage` | — | `200 ShiftSummary[]` newest first (each with `cash_out_total`); header `X-Not-Reviewed-Count` | — |
| `POST /api/pos/shifts/:id/review` | `pos.shift.manage` | `{ note?: string }` | `200 ShiftDetail` | `409 SHIFT_NOT_CLOSED`; `409 SHIFT_ALREADY_REVIEWED` (`reviewed_by_name`, `reviewed_at`); `403 OWN_SHIFT_REVIEW` (the caller is its cashier **or closed it**, MINOR-2) |

### 6.8 Customers (PKQ-08, PKQ-33, PKQ-34)

| Method and path | Permission | Body / query | Success | Errors |
|---|---|---|---|---|
| `GET /api/pos/customers` | `customer.view` | `search` (name, or digits of the phone: matches the phone key's start / end), `credit_allowed`, `active`, `limit`, `cursor` | `200 CustomerRow[]` by name | — |
| `GET /api/pos/customers/:id` | `customer.view` | — | `200 CustomerRow & { ledger: LedgerEntry[] (newest 20), pending_credit_requests: CreditRequest[] }` | `404 CUSTOMER_NOT_FOUND` |
| `GET /api/pos/customers/:id/ledger` | `customer.view` | `limit`, `cursor` (entry_no) | `200 LedgerEntry[]` newest first | `404` |
| `POST /api/pos/customers` | `customer.credit.manage` | `{ name, phone, credit_allowed, credit_limit: Money (≥ 0), note? }` | `201 CustomerRow` | `409 DUPLICATE_CUSTOMER_PHONE` (`customer`: the existing one) |
| `PATCH /api/pos/customers/:id` | `customer.credit.manage` | any of the create fields + `active` | `200 CustomerRow` (same values: nothing written) | `404`; `409 DUPLICATE_CUSTOMER_PHONE` |
| `POST /api/pos/customers/:id/opening-balance` | `customer.credit.manage` | `{ amount: Money (> 0), note (3 … 200) }` | `201 CustomerRow` | `409 OPENING_BALANCE_EXISTS` (`entry`); `409 CUSTOMER_LEDGER_STARTED` (`first_entry`: the customer already has a charge or collection, MINOR-1) |
| `POST /api/pos/customers/:id/collections` (`Idempotency-Key`) | `customer.credit.collect`, own OPEN shift | `{ method_id, amount, tendered?, reference?, note? }` (method CASH / CARD / ONLINE) | `201 { collection: Collection, receipt: CollectionReceipt, customer: CustomerRow }` (more than the outstanding: the rest is the customer's advance, `customer.advance`, PKQ-38) | `409 NO_OPEN_SHIFT`; `409 ADVANCE_NOT_ALLOWED` (`outstanding`: the amount is above it and the customer is not active and credit-allowed); `409 PAYMENT_METHOD_INACTIVE`; `409 REFERENCE_REQUIRED`; `400` (credit method, tendered < amount) |

The phone is checked with POS-2's phone pattern and compared by its key (`pos_phone_key`): `0300-1234567`, `+92 300 1234567` and `0092 300 1234567` are one customer. A customer is never deleted; `active: false` stops new credit but not collections. Lowering the limit below the outstanding or switching credit off with an outstanding or an advance is allowed (it only blocks new credit and new advance; a pending request then fails as stale or not allowed at Approve) [DEFAULT].

### 6.9 Bill settings and payment methods

| Method and path | Permission | Body | Success | Errors |
|---|---|---|---|---|
| `GET /api/pos/bill-settings` | `pos.order.view` | — | `200 BillSettings` | — |
| `PUT /api/pos/bill-settings` | `pos.bill.setup` | `BillSettings` (whole) | `200 BillSettings`; audit `pos_order_audit` SETTING / UPDATE (before / after) | `400` |
| `GET /api/pos/payment-methods?active` | `pos.order.view` | — | `200 PaymentMethod[]` | — |
| `POST /api/pos/payment-methods` | `pos.bill.setup` | `{ name, kind: 'CARD' \| 'ONLINE', reference_required, sort_order? }` | `201 PaymentMethod` | `409 DUPLICATE_PAYMENT_METHOD_NAME`; `400` (kind CASH / CREDIT: they exist once) |
| `PATCH /api/pos/payment-methods/:id` | `pos.bill.setup` | `{ name?, reference_required?, sort_order?, active? }` | `200 PaymentMethod` | `404 PAYMENT_METHOD_NOT_FOUND`; `409 CASH_METHOD_REQUIRED` (cash off); `400` (reference on CASH / CREDIT) |

Day start also inserts the three starting methods for its branch when missing (`INSERT … ON CONFLICT DO NOTHING`, like `pos_setting`) [technical].

### 6.10 Credit requests (PKQ-32)

| Method and path | Permission | Body / query | Success | Errors |
|---|---|---|---|---|
| `GET /api/pos/credit-requests?status&limit&cursor` | `pos.credit.approve` (all); `pos.payment.credit` (only own) | default `status=PENDING` | `200 CreditRequest[]` (PENDING oldest first, others newest first) | — |
| `GET /api/pos/credit-requests/:id` | as above | — | `200 CreditRequest` | `404 CREDIT_REQUEST_NOT_FOUND` |
| `POST /api/pos/credit-requests/:id/decision` | `pos.credit.approve` | `{ decision: 'APPROVE' \| 'REJECT', note?: string }`; P1a headers `X-Notification-Id`, `X-Notification-Channel` | APPROVE `200 { credit_request, bill, receipt }`; REJECT `200 { credit_request }` | `403 OWN_CREDIT_REQUEST`; `409 ALREADY_DECIDED` (`credit_request`: shown as the outcome, P1a "already handled"); `409 ORDER_ALREADY_PAID`; `409 CREDIT_REQUEST_STALE` (`reason`: `BILL_TOTAL_CHANGED` with `bill_total_now`, or `BALANCE_OR_LIMIT_CHANGED` with `outstanding_now`, `advance_now`, `credit_limit_now`, `over_by_now`; review M-1: the request stays PENDING, the approver's screen shows the new figures and "Ask the cashier to send it again"); `409 CREDIT_NOT_ALLOWED`; `409 PAYMENT_METHOD_INACTIVE` |
| `POST /api/pos/credit-requests/:id/withdraw` | `pos.payment.credit`, the requester | `{}` | `200 { credit_request }` | `409 ALREADY_DECIDED`; `404` (another's) |

The notification action record follows P1a exactly: after the response one `notification_action` row (APPLIED / ALREADY_DONE for `ALREADY_DECIDED`, `ORDER_ALREADY_PAID` / REFUSED), only when the notification is the caller's and names this request.

### 6.11 Business day (POS-2 6.4, extended)

`POST /api/pos/days/:id/close` checks, under the day lock, in this order and answers the **first** that applies, every answer carrying all three lists: `blockers: { open_orders: { count, orders: PosOrderRow[] ≤ 50 }, unpaid_orders: { count, orders: PosOrderRow[] ≤ 50 }, open_shifts: ShiftSummary[] }`:
`409 DAY_HAS_OPEN_ORDERS` (POS-2; still with `count`, `orders`) → `409 DAY_HAS_UNPAID_ORDERS` (incl. APPROVAL_PENDING) → `409 DAY_HAS_OPEN_SHIFTS`. The screen shows the three lists at once with their actions (Done, Pay, Close shift).

### 6.12 Errors (new codes; `docs/reference/ERROR-CODES.md` is generated)

| Status | Code | When |
|---|---|---|
| 400 | `CLOSE_NOTE_REQUIRED` | shift close with a difference and no note |
| 403 | `OWN_SHIFT_REVIEW` (his own shift or one he closed), `OWN_CREDIT_REQUEST` | separation of duties (ADR-0005) |
| 404 | `POS_SHIFT_NOT_FOUND`, `POS_BILL_NOT_FOUND`, `PAYMENT_METHOD_NOT_FOUND`, `CUSTOMER_NOT_FOUND`, `CREDIT_REQUEST_NOT_FOUND` | unknown, other branch, not visible to the caller |
| 409 | `NO_OPEN_SHIFT`, `SHIFT_ALREADY_OPEN`, `COUNTER_HAS_OPEN_SHIFT`, `SHIFT_NOT_OPEN`, `SHIFT_CHANGED`, `SHIFT_HAS_PENDING_CREDIT`, `SHIFT_NOT_CLOSED`, `SHIFT_ALREADY_REVIEWED`, `SHIFT_COUNTER_MISMATCH`, `CASH_OUT_EXCEEDS_DRAWER` | 6.7, 6.4 |
| 409 | `ORDER_ALREADY_PAID`, `ORDER_PAID`, `ORDER_DAY_CLOSED`, `BILL_TOTAL_CHANGED`, `PAYMENT_TOTAL_MISMATCH`, `PAYMENT_METHOD_INACTIVE`, `REFERENCE_REQUIRED` | 6.4 – 6.6 |
| 409 | `CREDIT_NOT_ALLOWED`, `CREDIT_LIMIT_EXCEEDED`, `CREDIT_APPROVAL_PENDING`, `CREDIT_REQUEST_STALE`, `ALREADY_DECIDED`, `ADVANCE_NOT_ALLOWED`, `OPENING_BALANCE_EXISTS`, `CUSTOMER_LEDGER_STARTED`, `DUPLICATE_CUSTOMER_PHONE` (`COLLECTION_EXCEEDS_OUTSTANDING` of the first contract is removed: PKQ-38) | 6.8, 6.10 |
| 409 | `DUPLICATE_PAYMENT_METHOD_NAME`, `CASH_METHOD_REQUIRED` | 6.9 |
| 409 | `DAY_HAS_UNPAID_ORDERS`, `DAY_HAS_OPEN_SHIFTS` | 6.11 |

---

## 7. Pay & Send (built on POS-2's `createOrderInTransaction`)

### 7.1 Unit of work

`backend/src/pos/persistence/pg-pos-order-repository.ts` gains `payAndSend(body, retry, auth)` next to `orderUnitOfWork` (POS-2 12.4):

```
withTransaction(pool, client =>
  mapMenuRace(… ) and mapPaymentRace(… ):
    stored = claimRetryIdentity(client, auth, retry)          // POS-2 helper, 'pos-order:' advisory lock
    if stored → replay (7.3)
    shift = lockOwnOpenShift(client, auth)                    // 409 NO_OPEN_SHIFT; counter check
    settings, methods = readBillContext(client, branch)       // one statement
    plan = validatePlan(body.payment, methods)                // 400 / 409 before any write
    created = createOrderInTransaction(client, { body: orderPart, retry }, auth)   // POS-2, unchanged
    bill = computeBill(created.order.items_total, settings)   // 5.1
    check expected_bill_total and Σ parts                     // 409, rolls back the order too
    if credit part: customer = lockCustomer(…); check allowed / limit
    if over limit and REQUEST_APPROVAL → writeCreditRequest(…)   (no bill)
    else → writeBill(client, { order, shift, bill, plan, customer })   // bill, parts, SALE, CHARGE, paid_at, audit
    row = { …created.live.order, payment_state }               // the POS_ORDER row reflects the payment
    versions = appendPosChanges(client, branch, { orders: [row], tickets: created.live.tickets })   // LAST
    return answer)
```

- `writeBill` is shared with pay later and with Approve (one function, `persistence/bill-write.ts`): the only code that writes bills, payments, SALE entries and CHARGE rows.
- `createOrderInTransaction` is **not changed**: it does not know about payments; its `pos_order_request` row (kind CREATE) is the Pay & Send retry identity, with the hash of `{ route: 'PAY_AND_SEND', body }`.
- Any refusal after `createOrderInTransaction` throws inside the transaction: nothing of the order, token, number, tickets, payment or event survives (POS-2 13.2 "Unit of work" test, now with real payment refusals).
- `mapPaymentRace` maps the guard messages of a lost race (a method switched off, the tax setting changed, the limit lowered, the shift closed by a Manager between the read and the insert) to `409 PAYMENT_METHOD_INACTIVE` / `BILL_TOTAL_CHANGED` / `CREDIT_LIMIT_EXCEEDED` / `NO_OPEN_SHIFT` [technical]; in Approve, the ledger guard's "approval is stale" message (a lost race the service's own check of 2.4 did not see) maps to `409 CREDIT_REQUEST_STALE`; anything else is a 500.

### 7.2 What the kitchen sees

The tickets are inserted by `createOrderInTransaction` but published only by `appendPosChanges` at the end and delivered after COMMIT (live contract): a refused payment means no department ever shows anything (plan POS-3 acceptance 11). With `REQUEST_APPROVAL` the tickets **are** sent (the order exists, unpaid, APPROVAL_PENDING): **CONFIRMED, PKQ-35** ("Haan, kitchen shuru kare" — "Customer intezar na kare; manzoori na mile to cashier cash/card le."; O-3 resolved).

### 7.3 Replay

Same key + same hash → read the order (`readOrder`), its bill (if any) and receipt (`duplicate: false`, not counted) or its credit request; `201` + `Idempotent-Replay: true`; no write, no event. A lost answer is therefore printed once when the retry succeeds. Same key with another body (e.g. the cashier changed the cart or the payment) → `409 IDEMPOTENCY_CONFLICT`; the browser makes a new key whenever the cart **or the payment** changes (13.9).

### 7.4 Speed

Database part measured (2.6): + 2 – 3 ms over the POS-2 create (p50 5.7 ms for 10 lines) → ≈ 8 – 10 ms in the database. Target: Pay & Send answers **< 200 ms p95** (plan POS-3 acceptance 10; the Master's < 300 ms save holds a fortiori) and the ticket is on the department screen **< 1 s** (POS-2 measured 35 ms p95 for Send).

---

## 8. Shifts and day close (PKQ-06)

### 8.1 State machine

`OPEN` → `CLOSED` (by its cashier, or by a `pos.shift.manage` holder for a shift left open) → reviewed once (`reviewed_by`, `reviewed_at`, `review_note`) by a `pos.shift.manage` holder who is not its cashier. Never reopened; a closed shift never changes except its review. A shift belongs to the business day that was OPEN when it opened.

### 8.2 Opening

The cashier presses **Open shift** (Counter header or `/pos/shift`), picks the counter (default: this device's counter, POS-2 O-15; counters with an open shift show its cashier and are disabled) and types the float he finds in the drawer (may be 0). One OPEN shift per cashier and per counter (R-50). From then on the Counter uses **the shift's counter** for every order he sends (the per-device choice of POS-2 is only the default for the dialog); Pay & Send requires it (`SHIFT_COUNTER_MISMATCH`). A user without a shift (e.g. a Manager taking an order) can still Send without payment with the device's counter.

### 8.3 Figures (the cashier sees them: "Hisaab dekh kar")

`ShiftDetail.figures` (6.2), one request: float, cash sales, cash collections, cash in, cash out, **expected cash in the drawer**, sales per method (cash, card, each online method, credit), collections per method, bill count, pending credit requests; entries newest first (300). Computed in SQL from the shift's cash entries, payments and collections (indexes 2.5). The cashier, the closer and the reviewer see the same numbers.

### 8.4 Closing and review

- **Close** (cashier, own shift): the dialog shows expected cash; he counts and types the counted amount (an optional note-count helper Rs 5 000 × n … in the browser only); the screen shows the difference (short in red, excess in amber); a note (the reason) is required when the difference is not 0 (**CONFIRMED, PKQ-36**: "Haan, lazmi" — "Manager baad mein dekhe."; O-4 resolved; `400 CLOSE_NOTE_REQUIRED`); he confirms. The server recomputes expected under the shift lock; a change since the dialog opened (a payment of a credit approval, a collection) answers `409 SHIFT_CHANGED` with the new figures and the dialog updates. A pending credit request blocks the close (withdraw it or wait for the decision). After the close: a summary and **Print shift report** (80 mm; 10.4).
- **Close of a shift left open** (Manager / Owner, `pos.shift.manage`): the same dialog on `/pos/shifts`, the counted cash typed by the closer; `closed_by` is the closer; the cashier's figures are unchanged.
- **Review** ("Manager baad mein dekhe"): `/pos/shifts` lists "Not reviewed" first with expected, counted, difference, the cashier's reason and the shift's **cash-out total** (review note); Review with an optional note; never his own shift and never a shift he closed himself (ADR-0005, review MINOR-2; an Owner who ran a counter is reviewed by another Owner or a Manager, O-9; a shift a Manager closed for an absent cashier is reviewed by another Manager or an Owner). No notification in POS-3: the "Not reviewed" count shows on the Shifts menu entry [DEFAULT, O-5].
- After a close the cashier can still take orders **without payment**; payments need a new shift.

### 8.5 Day close (Master's DEFAULT: refused while any shift is open)

Day close (POS-2, `pos.day.manage`, Owner / Manager / Cashier) is refused while: an order of the day is not Done (POS-2), an order of the day is unpaid (incl. APPROVAL_PENDING), or a shift of the day is OPEN (6.11). The close dialog lists all three with their actions: **Done**, **Pay** (opens the pay dialog — needs the closer's own open shift, so the natural order is: Done → Pay → close every shift → close the day), **Close shift** (own; another's needs `pos.shift.manage`, otherwise the list says "Ask a Manager to close Ali's shift"). The database guard is the backstop (2.2 part 12). POS-4 will exclude rider outstanding from the unpaid check (R-66). (superseded: pos-4-contract.md 0 / 10.2, R-66 changed 2026-12-12)

---

## 9. Customer credit, approval over the limit, collection

### 9.1 Within the limit (PKQ-08)

A payment with a CREDIT part names the customer (picker: search by phone or name; only active, credit-allowed customers are offered; the row shows outstanding and **available credit**). Under the customer's row lock: balance + credit part ≤ limit → the CHARGE row is written with the bill; no approval. The balance is signed (PKQ-38): an advance is used first and adds headroom (advance 300, limit 1 000 → up to 1 300 on credit). Two cashiers charging one customer at once are serialised by that lock (tested, 2.6): the second sees the first's charge. Over the limit → `409 CREDIT_LIMIT_EXCEEDED` with `can_request_approval`.

### 9.2 Over the limit (PKQ-32): approval by notification

1. The pay dialog shows "Over the limit by Rs 700 (outstanding 600, limit 1 000)" and three choices: **Ask for approval**, **Pay by cash / card instead**, **Cancel**. Ask → the same request again with `credit_over_limit: 'REQUEST_APPROVAL'` and an optional note → the request is saved (PENDING) with the whole payment plan; the order shows **"Waiting for approval"** live on every POS (`payment_state` APPROVAL_PENDING); the dialog shows a waiting panel with "Pay by cash / card instead" and "Withdraw request". When the plan has a cash part the panel says **"Keep the customer's cash Rs 500 aside; give it back if the request is rejected"** (review note; the cash is not in the drawer account until the approval writes the bill). The kitchen already has the order (PKQ-35). The cashier can serve other customers meanwhile.
2. **Notification** (P1a, in the same transaction, transactional outbox): event `pos.credit_approval_needed`, entity type `POS_CREDIT_REQUEST`, ACTION with **Approve / Reject**, recipients: active users of the branch holding `pos.credit.approve`, **not the requester** (P1a rule), everyone at once. Title "Credit approval: CR-12" · body "Ali Traders · Token 23 · Cashier One at POS 2" · link `/pos/credit-approvals?open=<id>` · payload `{ request_id, request_number, customer_name, order_number, token_no, table_name, counter_name, requested_by_name, bill_total, credit_amount, outstanding_before, advance_before, credit_limit, over_by, note }`. **Privacy (O-10 resolved by the Security design review):** the in-app payload may carry the amounts, the customer name and the note — an exception to P1a's "never prices or balances", the same kind the plan C.0.4 foresaw for the POS-5 approvals; the **title and body carry no amount**; the **resolve event** `pos.credit_approval_resolved` carries only the outcome and `by_name` (no amount, no customer). Lock screen (P1b `lockScreenText`): title "Credit approval needed", body "CR-12 at POS 2" (no name, no amount). Collapse: one per request. Resolve event `pos.credit_approval_resolved` with outcome `APPROVED` / `REJECTED` / `CANCELLED` and `by_name`: every recipient's notification turns "Approved by Imran · 10:42".
3. **Approve** from the in-app notification (LIVE / CENTRE), from the phone (PUSH: tapping the notification or its Approve opens `/notifications/<id>?via=push&do=approve`, which **reads the request fresh** — `GET /api/pos/credit-requests/:id` — and shows its current figures, outstanding, limit and over-by, before the approver confirms), or from `/pos/credit-approvals`. **No lock-screen Approve** (review M-2): no P1b action token is minted for `pos.credit_approval_needed` and `push-actions.ts` is not changed: on the phone, tapping the notification (or an "Approve" action, if the push shows one) only **opens** the app at that link; it never decides. A money decision always happens inside the signed-in app. (A one-tap lock-screen approval showing only "CR-12 · Rs 1,700 credit · POS 2" is a possible later owner decision: O-26, not built.) The approval transaction (2.4) re-checks everything under lock, including **staleness** (review M-1: the customer's balance now must not be above the balance recorded with the request, and his limit now not below the recorded limit; otherwise `409 CREDIT_REQUEST_STALE` with the new figures, the request stays PENDING), and writes the bill **exactly as the cashier planned it, in the cashier's shift, received by the cashier** (the money is his), with `approved_by` on the bill audit and the request; the CHARGE carries the request id; the limit does not change. Phone push works only with HTTPS hosting (P1b: "BLOCKED until P3"); on the restaurant LAN the approver uses the in-app notification of an open ERP (R-72).
4. **Reject** (optional note): the order stays unpaid; the cashier's screen shows "Not approved by Imran: <note>" and offers cash / card (PKQ-35: "manzoori na mile to cashier cash/card le"); with a cash part kept aside it reminds him to give it back or take it as the new payment.
5. **Cash / card instead**: a normal pay-later payment; it cancels the request (PAID_OTHERWISE) in its transaction; the approvers' notifications resolve as CANCELLED. **Withdraw**: CANCELLED (WITHDRAWN).
6. While pending: no items can be added, the shift cannot close, the day cannot close; the request never expires by time [DEFAULT, O-7]. The cashier's screen learns the decision from the POS_ORDER live row (PAID / UNPAID) and then reads `GET /api/pos/orders/:id/bill` (prints the receipt when PAID) or the request (shows the rejection).
7. Everything is audited (12): REQUEST, APPROVE / REJECT / CANCEL with actor, role, session; P1a's `notification_action` with the channel and device.

### 9.3 Collection at the POS (PKQ-34)

`/pos/customers` → customer → **Receive payment**: method (Cash / Card / Online), amount (quick "Full outstanding"), cash tendered and change, reference when required, optional note. It goes into the receiving cashier's open shift (cash into the drawer as a COLLECTION entry; card / online as figures) and the ledger gets a COLLECTION row. A collection receipt prints (10.3).

**Advance (PKQ-38, CONFIRMED: "Advance ban jaye" — "Agle udhaar se kat jaye."; O-8 resolved):** an amount above the outstanding is accepted; the rest is the customer's **advance** (his balance goes below zero) and the next credit charges use it first (9.1). The dialog shows "Rs 300 more than the outstanding will be kept as advance" before Pay; the customer row and receipts show "Outstanding 0 · Advance Rs 300". DEFAULT (Master): an advance is kept only for an **active, credit-allowed** customer (a collection needs a credit customer); a customer who is inactive or no longer credit-allowed can still pay back **up to** his outstanding, never more (`409 ADVANCE_NOT_ALLOWED`); the limit check uses the signed balance, so an advance adds headroom; the advance appears in the reports (POS-5 day report and customer list); paying an advance back in cash is not in POS-3 (O-25).

### 9.4 Opening balance (PKQ-34)

Before the trial, Owner / Manager enter each customer's old balance once: `POST /api/pos/customers/:id/opening-balance` with a note ("Register page 12"); recorded in the ledger (OPENING, entry by the user) and the money audit. It may exceed the limit and may be entered for a customer who is not credit-allowed (it is a fact, not new credit) [DEFAULT]. It is accepted **only while the customer has no ledger entry** (review MINOR-1: database guard, `409 CUSTOMER_LEDGER_STARTED`, the button hidden once any entry exists), so it is always entry 1. It is a positive amount owed; an old **advance** from the register cannot be entered in POS-3 at all (not as an opening balance, and **not** as a collection: a collection records money received now, which an old advance is not; re-review MINOR-A, 18). It belongs to O-12 (owner). A wrong opening balance is corrected later with an ADJUSTMENT (later slice, O-12); until then it cannot be changed.

### 9.5 Ledger

Append-only; balance = Σ = last `balance_after` (signed: below zero = advance, PKQ-38); entry numbers per customer 1, 2, 3 … computed by the database under the customer's lock; OPENING only as entry 1. The Recovery app will later add its own COLLECTION rows (or take over the ledger through a contract) without changing these rules.

---

## 10. Receipt, token slip, printing

### 10.1 Printing (no new software, ADR-0022)

The browser draws the receipt from the answer (no extra request) and prints with `window.print()` and an 80 mm stylesheet (`@page { size: 80mm auto; margin: 0 }`, content width 72 mm, black only), through a portal as POS-2's `KitchenSlip`. Chrome on each POS PC is started with `--kiosk-printing` so no dialog appears (owner's setup, plan D.3 point 2: the test print decides the width; a 58 mm variant is a stylesheet switch `pos.receipt_width` in `localStorage` [technical]). The drawer opens through the printer driver's "open drawer" setting. A device setting "Print receipt after payment" (default on) lives in `localStorage`.

### 10.2 Receipt data (`Receipt`, built by the server, rendered by the browser)

```ts
interface Receipt {
  kind: 'RECEIPT' | 'UNPAID_BILL';
  duplicate: boolean; reprint_no: number | null;             // "DUPLICATE (2)"
  printed_at: string;                                        // server time
  header: string | null; footer: string | null;              // bill settings (multi-line text)
  bill_number: number | null;                                // null for the unpaid bill
  order_number: number; token_no: number | null; order_type: 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY'; table_name: string | null;
  customer_name: string | null;                              // takeaway / delivery as typed on the order
  customer_phone: string | null; delivery_address: string | null;   // DELIVERY only
  counter_name: string; cashier_name: string | null; taken_by_name: string;
  lines: {
    kind: 'ITEM' | 'DEAL' | 'DEAL_PART'; quantity: number;
    name: string; name_ur: string | null; size_name: string; size_name_ur: string | null; part_label: string | null;
    addons: { name: string; name_ur: string | null; unit_price: Money }[];
    unit_price: Money; line_total: Money;                    // DEAL_PART: 0, printed without price under its deal
  }[];
  subtotal: Money; discount_total: Money; tax: (TaxSetting & { amount: Money }) | null; total: Money;
  payments: { method_name: string; method_kind: MethodKind; amount: Money; reference: string | null;
              tendered: Money | null; change_due: Money | null; customer_name: string | null }[];
  change_due: Money; paid_at: string | null;
  credit: { customer_name: string; customer_phone: string; outstanding_after: Money; advance_after: Money; approved_by_name: string | null } | null;
}
```

### 10.3 Layouts (80 mm; DEFAULT design)

**Receipt:** header lines centred (restaurant name, address, phone, NTN — the owner types them in Billing setup); for takeaway / delivery **"TOKEN 23"** in 40 px bold (dine-in: "TABLE T4" in 32 px); "Bill 1201 · Order #1043 · Takeaway"; date time, counter, cashier; a rule; lines: "2 × Pizza Medium" with the Urdu name on its own line (`dir="rtl" lang="ur"`, POS-1 font stack, 14 px+), size unless "Regular", "+ Extra cheese 100", deal parts indented under their deal without price; line totals right-aligned; Subtotal, tax line (5.1), **TOTAL** bold 20 px; each payment ("Cash 1 000 · Change 150", "Card 700 ref 4321", "Credit (udhaar) 1 700 — Ali Traders"); for a credit part: "Outstanding after this bill: 2 300" (or "Outstanding 0 · Advance left Rs 150" when an advance covered it, PKQ-38), "Approved by Imran" when approved, and a "Customer signature ________" line [DEFAULT]; footer; "DUPLICATE (n)" banner on reprints; **"UNPAID BILL — NOT A RECEIPT"** banner on the unpaid bill (no payments). Text only (no logo image) [DEFAULT].
**Token slip** (after "Send without payment" of a takeaway / delivery, automatically, and from the order detail): "TOKEN 23" 56 px, order number, type, time, "Not paid" — no items, no prices [DEFAULT].
**Collection receipt:** header, "Payment received — Collection 45", customer name and phone, method, amount, tendered / change, "Outstanding now: 1 300" (or "Outstanding 0 · Advance Rs 300", PKQ-38), cashier, counter, time, footer.
**Shift report** (after close): counter, cashier, opened / closed, float, cash sales, collections, cash in / out (with reasons), expected, counted, difference and its reason (PKQ-36), sales by method, bill count.

---

## 11. Live data and notifications

- **POS_ORDER** gains `payment_state` (`UNPAID` | `APPROVAL_PENDING` | `PAID`) in the strict schema (`order-live.ts`), the row SQL (`ORDER_ROW_SELECT`: `CASE WHEN o.paid_at IS NOT NULL THEN 'PAID' WHEN EXISTS (pending request) THEN 'APPROVAL_PENDING' ELSE 'UNPAID' END`) and `createOrderInTransaction`'s built row (`UNPAID`; Pay & Send overrides it before publishing). Worst case 980 bytes (2.6). Every transaction that changes the state locks the order and publishes its row: Pay & Send, pay later, request, approve, reject, withdraw, cancel by payment. `live-data-events-contract.md` must be amended (the field; still `pos.order.view` only).
- **No new live type** [DEFAULT]: shift screens read on open and after their own actions (one request); the approver list re-reads on a `notification` event of `pos.credit_*` (the P1a stream already delivers it). `POS_SHIFT` of the plan C.0.4 is not needed because the cashier closes his own shift (PKQ-06).
- **Notifications:** `pos.credit_approval_needed` (NEED, ACTION, Approve / Reject, `pos.credit.approve`), `pos.credit_approval_resolved` (RESOLVE) in `notifications/domain/templates.ts` (with a strict facts schema in `pos/domain/credit-events.ts`; the Notifications module never reads POS tables), `lockScreenText` case (title "Credit approval needed", body "CR-12 at POS 2": no name, no amount), and the approver helper `holdsApproverCode` of 4.1 in `canApprove`. **No token minting** for it in `push-sender.ts` (it stays requisition only) and **no change** to `push-actions.ts` (review M-2); the push opens `/notifications/<id>?via=push&do=approve`. The facts schema of `pos.credit_approval_resolved` has only `request_id`, `request_number`, `outcome` and `by_name` (O-10). The POS emits them with the outbox writer in the business transaction; `entity_seq` drawn under the request's lock (P1a resolve order).
- KDS_TICKET is unchanged (no money on department screens).

---

## 12. Audit (same transaction as the change)

| Change | Row | Content |
|---|---|---|
| shift open / cash in / cash out / close / review | `pos_money_audit` SHIFT / OPEN, CASH_IN, CASH_OUT, CLOSE, REVIEW | float; amount and reason; expected, counted, difference, note, closer (own or another's); review note |
| bill paid | BILL / PAY | bill number, order, totals, tax snapshot, parts (method, amount, reference, customer), shift, `approved_by` + request id when through an approval |
| reprint | BILL / REPRINT | `reprint_no` |
| customer create / edit | CUSTOMER / CREATE, UPDATE | before / after of every field incl. `credit_allowed`, `credit_limit`, `active` (PKQ-33: every change recorded) |
| opening balance | CUSTOMER / OPENING_BALANCE | amount, note, entry number |
| credit request / decision / cancel | CREDIT_REQUEST / REQUEST, APPROVE, REJECT, CANCEL | the plan, balance and limit at the request, over-by; at APPROVE also the balance and limit at approval; decision note; cancel reason |
| collection | COLLECTION / COLLECT | number, customer, method, amount, reference, outstanding after, advance after (PKQ-38) |
| payment method create / edit | PAYMENT_METHOD / CREATE, UPDATE | before / after |
| bill settings | `pos_order_audit` SETTING / UPDATE (POS-2) | before / after of the tax and receipt texts |
| decision from a notification | `notification_action` (P1a) | channel (LIVE / CENTRE / PUSH-opened; never a lock-screen token for credit, M-2), device, outcome |

Common: actor, role at that time, session, database time. No API reads these audits in POS-3 (POS-5 reports).

---

## 13. Frontend (`src/features/pos/`)

### 13.1 Routes and files (lazy, POS-2 pattern)

| Route / file | Screen | Chunk | Visible with |
|---|---|---|---|
| `/pos` (POS-2 `order/PosPage.tsx`, extended) | Counter: shift chip, Pay & Send, pay dialog, unpaid tab, receipts | `posOrder` | `pos.order.view` |
| `/pos/shift` — `pay/MyShiftPage.tsx` | My shift: figures, entries, cash in / out, close | `posOrder` | `pos.shift.own` |
| `/pos/shifts` — `pay/ShiftsPage.tsx` | All shifts, close left open, review | `posPay` | `pos.shift.manage` |
| `/pos/customers` — `pay/CustomersPage.tsx` | Customers, ledger, receive payment, opening balance | `posPay` | `customer.view` |
| `/pos/credit-approvals` — `pay/CreditApprovalsPage.tsx` | Pending credit requests, Approve / Reject | `posPay` | `pos.credit.approve` |
| `/pos/billing` — `pay/BillingSetupPage.tsx` | Payment methods, tax setting, receipt text with a live receipt preview | `posPay` | `pos.bill.setup` |
| `pay/PayDialog.tsx`, `pay/receipt/*.tsx`, `pay/money.ts` (tax, split, change: string / BigInt paisa, never floats) | shared | `posOrder` | — |

Navigation, section "POS": Counter · My shift · Shifts (badge "n not reviewed") · Customers · Credit approvals (badge = pending) · Kitchen screens · Business days · Billing setup · POS setup. A Cashier sees Counter, My shift, Customers, Business days.

### 13.2 Counter header and shift

- Shift chip: "Shift open · POS 1 · since 10:02" (opens My shift) or **"No shift — Open shift"** (dialog: counter list with open shifts disabled and named, float field, Open). Without a shift Pay & Send and Pay are disabled with the hint "Open your shift to take payments"; Send without payment still works. `409 NO_OPEN_SHIFT` anywhere re-reads `GET /api/pos/start`.

### 13.3 Cart buttons (POS-2 `CartPanel` "POS-3 adds Pay & Send next to this button")

- **Takeaway:** primary **"Pay & Send"** (large), secondary "Send without payment" [DEFAULT, R-43]. **Dine-in / Delivery:** primary "Send to kitchen", secondary "Pay & Send" [DEFAULT]. Adding to a sent order: "Send added items" only; a paid order shows "Paid — take a new order for the extra item" and no Add items (R-49).
- The cart total line shows the bill total with the tax line when tax is on (computed in the browser with `money.ts`, the same algorithm and vectors as 5.1).

### 13.4 Pay dialog (Pay & Send and pay later; one component)

- Opens **at once** from the cart (no request; the bill is computed locally) or from an unpaid order (one `GET /api/pos/orders/:id/bill`). Shows subtotal, tax line, **TOTAL** large.
- Methods as large buttons from `payment_methods` (Cash first). Default: one Cash part = total. **Cash:** "Amount given" field (focused; numeric keypad on touch), quick buttons Exact · next 100 · 500 · 1 000 · 5 000; **Change due** shown very large and green as soon as given ≥ part. **Card / Online:** amount + reference field (required marker when the method requires it). **Credit:** customer picker (search by phone / name; "Ali Traders · 0300-1234567 · Available Rs 400"); available shown under the amount; over available → the amount turns amber with "Over the limit by Rs 700 — approval needed".
- **Split:** "+ Add method" adds a part; the remaining amount is put into the new part; the cash part takes the rest; the dialog shows "Remaining Rs 0" and disables Pay until it is 0 (Σ = total exactly). At most one cash and one credit part.
- Button: "Pay Rs 1,700 & Send" / "Pay Rs 1,700". **Never optimistic** (ADR-0021 D-01.5): pending state on the button, the dialog stays until the answer. Enter = Pay when valid; Esc = cancel (before sending).
- Success: the dialog becomes a result panel "Paid · Bill 1201 · Token 23 — **Give change Rs 150**" (stays until the next tap or 15 s), the receipt prints (10.1), the cart clears, the order appears on the board from the answer (no list read).
- Errors: `BILL_TOTAL_CHANGED` (re-read start's settings / the bill, show the new total, keep the parts, new key); `PAYMENT_TOTAL_MISMATCH` (cannot happen from the UI: a bug toast); `CREDIT_LIMIT_EXCEEDED` → the over-limit panel of 9.2 (Ask for approval · Pay by cash / card instead · Cancel); `CREDIT_NOT_ALLOWED` → the customer is removed from the part with the message; menu errors as POS-2 (the dialog closes, the cart marks the lines); `NO_OPEN_SHIFT` → shift chip; network / 5xx / 20 s → "Retry" with the same key and body (POS-2 11.7 pending-send store, extended with the payment).
- **Waiting for approval** panel: "Waiting for approval — CR-12 (Ali Traders, Rs 1,700)" with Pay by cash / card instead and Withdraw; when the plan has a cash part: **"Keep the customer's cash Rs 500 aside — give it back if rejected"** (review note); "The kitchen has the order" (PKQ-35); it closes when the POS_ORDER row turns PAID (prints the receipt) or UNPAID (shows the rejection note and, with a cash part, "Give back Rs 500 or take it as the payment"). A replay of the pay-later request answers `202` with the request's current state (MINOR-5): the panel shows that state.

### 13.5 Board and order detail

- Board tabs: In kitchen · Ready · Done (POS-2) + **Unpaid (n)** (`GET /api/pos/orders/unpaid`; live: a row arriving PAID leaves, a new UNPAID / APPROVAL_PENDING row of the day enters). Rows show a payment badge: "Unpaid" (grey), "Waiting for approval" (amber, pulsing), "Paid" (green).
- Detail: payment block — unpaid: **Pay**, **Print bill (unpaid)**; approval pending: the request with its state; paid: bill number, payments, change, **Reprint** (`pos.bill.reprint`), "Print token".
- Ready tab rows of unpaid takeaway orders show "Unpaid" so the cashier takes payment before hand-over.

### 13.6 My shift (`/pos/shift`)

One request (`GET /api/pos/shifts/current`). Top: big tiles **Expected cash in drawer**, Cash sales, Collections, Cash in, Cash out, Float; per-method sales (Card, each online method, Credit); bill count; pending credit requests. Buttons **Cash in**, **Cash out** (dialog: amount, reason ≥ 3 characters; `Idempotency-Key`; cash out shows the drawer and refuses beyond it), **Close shift** (8.4). Entries list (time, kind, amount, reason / bill / collection number). After close: summary + Print shift report.

### 13.7 Shifts (`/pos/shifts`, managers)

Filters: day (default the open day), Open / Closed / Not reviewed. Rows: counter, cashier, opened, closed, expected, counted, **difference** (short red "−50", excess amber "+20", 0 green), **cash out total** (on "Not reviewed" rows; review note), the cashier's reason, reviewed tick. Drawer: the ShiftDetail of 13.6 (read-only) + **Close shift** (open, another's: dialog with "You are closing Ali's shift; count the drawer now") + **Review** (closed, not his own and not one he closed — hidden then, `403 OWN_SHIFT_REVIEW` otherwise; note).

### 13.8 Customers and credit approvals

- `/pos/customers`: search (phone or name), list with outstanding (and "Advance Rs X" when the balance is below zero, PKQ-38), limit, available, credit tick; detail drawer: contact, credit settings (edit with `customer.credit.manage`: "Credit allowed", "Limit"; confirm "This change is recorded"), ledger (paged; bill / collection numbers link to the receipt; a negative running balance shown as "Advance Rs X"), **Receive payment** (`customer.credit.collect`, own open shift; 9.3: above the outstanding shows "Rs X will be kept as advance", refused for a customer who is not active and credit-allowed), **Opening balance** (`customer.credit.manage`; shown only while `opening_balance_allowed`, i.e. the customer has no ledger entry, MINOR-1). "Add customer" (manage).
- `/pos/credit-approvals`: pending requests oldest first (customer, amount, outstanding, limit, over by, cashier, counter, waiting minutes, note), Approve / Reject (note) with the P1a headers when opened from a notification; decided ones below. A `409 ALREADY_DECIDED` shows "Already approved by Imran · 10:42" as the outcome, not as an error. A `409 CREDIT_REQUEST_STALE` shows the new outstanding / advance, limit and over-by with "Ask the cashier to send it again" (M-1). `/notifications/<id>?do=approve` (the phone's push) opens this request's card read fresh, never approves on load (M-2).
- The in-app notification panel shows the credit payload's amounts, customer name and note (9.2, O-10) and the Approve / Reject buttons; the resolved notification shows only the outcome and who.

### 13.9 Idempotency keys

POS-2 11.7 rules, extended: one key per **cart + payment**; any change of lines, order type, customer fields, parts, methods, amounts or the over-limit choice → new key. Pay later: one key per (order, payment input). Cash in / out and collections: one key per dialog submission (kept for Retry). Keys and bodies in `sessionStorage` until success (the POS-2 `pos.pending_send` entry, with `userId` / `branchId`, gains `kind: 'PAY_AND_SEND' | 'PAY'`).

### 13.10 Billing setup (`/pos/billing`)

Payment methods table (name, kind, reference required, order, active; Cash cannot be switched off; Credit can); Tax: "No tax" (default) or mode (Exclusive "added to the price" / Inclusive "included in the price"), rate, label — with the warning "Changes the total of every new bill" and a confirmation; receipt header (≤ 300, several lines) and footer (≤ 200); a live receipt preview built with the receipt component and sample lines.

### 13.11 Day close dialog (POS-2, extended)

Three lists from `blockers` (the dialog still re-reads the day when it opens, POS-2 20 MINOR-4): orders not Done (Done), unpaid orders (Pay), open shifts (Close shift / "Ask a Manager"). Close stays pressable; the server checks again.

---

## 14. Acceptance tests and speed

### 14.1 Database (done here, 2.6; to become integration tests `pos-payments-db-postgres.test.ts`)

The happy paths, the 164 refusals, the 13 races, the five-writer contiguity run, the upgrade case and Down / Up of 2.6, as the runtime role with `runtime-grants.sql`.

### 14.2 Backend (vitest; integration against `TEST_DATABASE_URL` in a per-run schema)

| Plan point / owner answer | Tests |
|---|---|
| 1 shift required (PKQ-06) | payment without an open shift → `409 NO_OPEN_SHIFT`, nothing saved; second shift of a cashier / on a counter → `409`; a Pay & Send on another counter → `409 SHIFT_COUNTER_MISMATCH` |
| 2 cash and change | bill 850, cash tendered 1 000 → `change_due` 150, the shift's expected cash + 850 (not 1 000) |
| 3 split | card + cash + credit adding up → paid; parts ≠ total → `409 PAYMENT_TOTAL_MISMATCH`, no bill, no order (Pay & Send) |
| 4 reference | a method with `reference_required` without reference → `409 REFERENCE_REQUIRED` |
| 5 bill and reprint | the bill number from 1 per branch, contiguous; the answer's receipt prints without another request (contract test: the receipt equals `GET /api/pos/bills/:id`'s); reprint → `duplicate: true`, `reprint_no` 1, 2; audit rows |
| 6 paid is final (PKQ-27) | add lines to a paid order → `409 ORDER_PAID`; no route changes a bill; a new order gets a new token and a new bill |
| 7 shift close (PKQ-06) | the cashier sees expected cash in `ShiftDetail`; closes with counted → difference stored; `SHIFT_CHANGED` when a collection comes in after the figures were read; note required with a difference; another cashier cannot close it (`404`), a Manager can; the note required with a difference (PKQ-36); review by a Manager, not by the cashier himself and not by the Manager who closed it (`403 OWN_SHIFT_REVIEW`, MINOR-2: an Owner or another Manager may), once; `cash_out_total` on the list rows; a closed shift accepts no payment / cash entry |
| 8 tax (PKQ-07) | default no tax line; the vectors of 5.1 through the API (EXCLUSIVE and INCLUSIVE) equal the database function; a bill keeps its tax after the setting changes; a payment with the old total after a change → `409 BILL_TOTAL_CHANGED` |
| 9 retry | same key twice → one payment / one Pay & Send (one order, one token, one bill, one set of tickets, one live burst), second answer `Idempotent-Replay: true`; same key, other body → `409`; cash in / out and collection replays |
| 10 speed | 14.4 |
| 11 Pay & Send atomic | a failing payment check (no shift, mismatch, reference, no `pos.payment.take`, credit not allowed, over the limit with REFUSE) → no order, no token or number used, no ticket, **no KDS_TICKET event** on an open department stream (wait 1 s) |
| 12 Pay & Send replay after a lost answer | the client drops the first answer; the retry gets the same order and bill; counts unchanged |
| 13 send first, pay later | dine-in, delivery and takeaway sent without payment appear in `GET /api/pos/orders/unpaid`; paid later by another cashier at another counter: the bill's shift and counter are the payer's, the order's counter unchanged; a Done order can be paid |
| PKQ-08 credit | not credit-allowed / inactive → `409 CREDIT_NOT_ALLOWED`; within the limit → paid, ledger CHARGE, outstanding; exactly at the limit → paid; **two concurrent credit payments** (`Promise.all` on two pool clients, two cashiers) whose sum exceeds the limit → one paid, one `409 CREDIT_LIMIT_EXCEEDED` |
| PKQ-32 approval | over the limit with REFUSE → `409 CREDIT_LIMIT_EXCEEDED` (`can_request_approval`); with REQUEST_APPROVAL → `202` / `201`, POS_ORDER APPROVAL_PENDING on an open POS stream < 1 s; `pos.credit_approval_needed` notification to every `pos.credit.approve` holder except the requester, title / body without amounts, payload with them; Approve → bill in the **cashier's** shift, CHARGE with the request, POS_ORDER PAID, notifications resolved APPROVED for all; second Approve / two approvers at once → one bill, the other `409 ALREADY_DECIDED`; requester approving → `403`; Reject → unpaid, resolved REJECTED; pay by cash while pending → request CANCELLED (PAID_OTHERWISE), resolved CANCELLED; withdraw; add items / close shift / close day while pending → `409`; Approve after the tax setting changed → `409 CREDIT_REQUEST_STALE` (`BILL_TOTAL_CHANGED`); **stale approval (M-1): another credit bill of the customer within the limit after the request → Approve `409 CREDIT_REQUEST_STALE` (`BALANCE_OR_LIMIT_CHANGED`, with `outstanding_now`, `credit_limit_now`, `over_by_now`), the request stays PENDING, no bill; the limit lowered after the request → the same; the balance lowered (a collection) or the limit raised → Approve succeeds; the same two races with `Promise.all` (the approval and a charge on two pool clients) → never a bill beyond what an approver saw**; Approve after the customer's credit was switched off → `409 CREDIT_NOT_ALLOWED`; from a notification with `X-Notification-*` → `notification_action` APPLIED / ALREADY_DONE; **no lock-screen token is minted for `pos.credit_approval_needed`** (stub push service, P1b harness: the push payload has no action token and no Approve action; `push-actions` refuses a forged token of entity `POS_CREDIT_REQUEST`), the push link is `/notifications/<id>?via=push&do=approve` (M-2); pay-later `REQUEST_APPROVAL` replayed with the same key → `202` with the request's **current** state (PENDING, then APPROVED after an approval), another body → `409 IDEMPOTENCY_CONFLICT` (MINOR-5); a request inserted with a wrong balance / limit / plan is refused by the database (MINOR-3, integration test with the runtime role); the resolve event's facts carry no amount (O-10) |
| PKQ-33 | customer create / edit only with `customer.credit.manage`; a Cashier gets `403`; every change in `pos_money_audit` with before / after; a per-user Block of the code removes it from a Manager |
| PKQ-34, PKQ-38 | opening balance once (`409` twice), with a note, only as the first entry (`409 CUSTOMER_LEDGER_STARTED` after a charge or collection, MINOR-1); **advance:** a collection above the outstanding → balance below zero, `CustomerRow.outstanding` 0 and `advance` X, the next credit charge uses the advance first, the limit check counts it (`available_credit` = limit + advance), an inactive / non-credit customer paying above the outstanding → `409 ADVANCE_NOT_ALLOWED`, up to it → accepted; the receipt and the collection receipt show the advance; collection cash → the receiving shift's expected cash rises, ledger COLLECTION; card collection → shift figures only; replay of a collection |
| Day close | refused with an open shift, an unpaid order, a pending request (three lists in every answer); allowed after Done → paid → shifts closed |
| Live rows | for every new route the POS_ORDER row equals `GET /api/pos/orders/:id`'s row; worst case ≤ 1 024 bytes; KDS_TICKET unchanged (contract test: no money key) |
| Audit | every route writes exactly the rows of 12 in its transaction (forced failure after the audit leaves nothing) |
| Branch / permissions | other branch's ids → 404 on every `:id` route; each route `403` without its code; STATION refused by the POS-2 guard on every new route |
| Approver phone (MINOR-4) | `holdsApproverCode` unit tests; an approval phone of a user who holds only `pos.credit.approve` starts and gets the tick; blocking that code for him ends it (`PERMISSION_CHANGED`); a user holding both codes keeps it when one is removed; `canApprove` true for either code |
| Closed-day orders (MINOR-6) | pay later of an order of a closed day (made by closing a POS-2-style day in the test fixture) → `409 ORDER_DAY_CLOSED`, nothing written |

### 14.3 Frontend (vitest + Testing Library, `fetch` stubbed)

Pay dialog: opens from the cart with **no request**; tax line and total from `money.ts` equal the 5.1 vectors; cash quick buttons and change; split keeps Σ = total and blocks Pay otherwise; one cash / one credit part; reference required marker; credit picker shows available and the over-limit warning; Pay & Send sends **one** POST with `Idempotency-Key` and the payment; any change of cart or parts → new key; network error → Retry with the same key and body; result panel shows the change and calls the print function once (stubbed); `BILL_TOTAL_CHANGED` re-reads and shows the new total; `CREDIT_LIMIT_EXCEEDED` shows the three choices and "Ask for approval" re-sends with `REQUEST_APPROVAL`; the waiting panel closes on a POS_ORDER event PAID (prints) / UNPAID (shows the note). Cart buttons per order type (Takeaway: Pay & Send primary). Unpaid tab: live in / out. Paid order: no Add items. Shift chip states; Open shift dialog disables counters with an open shift; My shift tiles; cash out beyond the drawer blocked; close dialog difference colours, note required, `SHIFT_CHANGED` updates the figures. Shifts page review hidden for own shift. Customers: edit only with manage; opening balance shown only while `opening_balance_allowed`; receive payment above the outstanding shows the advance line; "Outstanding 0 · Advance Rs X" when the balance is below zero. Waiting panel: the cash-aside line only with a cash part. Shifts page: review hidden for the closer too; cash-out total on Not reviewed rows. Credit approvals: `CREDIT_REQUEST_STALE` shows the new figures; `?do=approve` never approves on load. Credit approvals: Approve / Reject, `ALREADY_DECIDED` shown as outcome. Receipt component snapshots: token big, Urdu lines `dir="rtl"`, tax line only when set, "DUPLICATE (2)", "UNPAID BILL — NOT A RECEIPT", credit signature line; token slip without prices. Cashier nav. Day close dialog with three lists.

### 14.4 Speed (ADR-0021 D-03; QA states the data volume)

| Check | Target |
|---|---|
| Pay & Send, 10 lines, cash + card (50 sends, HTTP localhost) | < 200 ms p95 (save shown < 300 ms after the tap) |
| Pay & Send → KDS_TICKET on a department stream (20 sends) | < 1 s p95 (expected ≈ 40 ms) |
| pay later (40 payments) | < 200 ms p95 |
| `GET /api/pos/shifts/current` with 600 entries and 600 bills in the shift | < 200 ms p95, one request |
| `GET /api/pos/orders/unpaid` with 200 unpaid orders | < 200 ms p95 |
| approval: Approve → POS_ORDER PAID on the cashier's stream | < 1 s |
| pay dialog opens | no request (cart); one request (unpaid order) |

Data: POS-2's volume (1 500 orders in the day, 400 menu items) + 1 200 bills, 5 shifts, 2 000 customers with 20 ledger entries each.

---

## 15. Parallel build split

All agents work from this file only; a shape change needs the Master. File ownership as POS-2.

**Backend (`feat/pos-3-be`)**
1. Migration `202612140010_pos_bills_payments_shifts.sql` = 2.2 verbatim; grants 2.3 appended to `scripts/runtime-grants.sql`.
2. Identity: the catalog, requires, starting codes (4.1); `APPROVER_CODES` and `holdsApproverCode` in `identity/domain/` used by `approvalPhoneEligible` / `approvalPhoneUserEligible` (`session-class.ts`), `permission-service.ts` (the approval phone ends when **either** code is removed), the role-change path of `user-service.ts`, and `canApprove` in `notifications/application/push-service.ts` (4.1, review MINOR-4).
3. POS: `domain/bill-math.ts` (5.1, vectors), `pay-schemas.ts`, `pay-types.ts`, `credit-events.ts`; `application/payment-service.ts`, `shift-service.ts`, `customer-service.ts`, `credit-request-service.ts`, `bill-settings-service.ts`; `persistence/bill-write.ts` (the only writer of bills / payments / SALE / CHARGE), `pay-and-send.ts` (7.1, around the unchanged `createOrderInTransaction`), `shift-sql.ts`, `customer-store.ts`, `credit-request-store.ts`, `receipt-sql.ts`; POS-2 files changed additively: `order-sql.ts` (`payment_state`, `bill`, `credit_request`), `order-live.ts` (`payment_state`), `order-write.ts` (`payment_state: 'UNPAID'` in the built row; add-lines `ORDER_PAID` / `CREDIT_APPROVAL_PENDING`), `pg-pos-order-repository.ts` (start data, day close blockers, day start method seed); routes in `api/register-pos-payments.ts`. Revision 2 points the services must carry: the signed balance and the advance (5.4, 9.3; `ADVANCE_NOT_ALLOWED`); the stale check in Approve (2.4, M-1); the credit request's recorded balance, limit and plan shape (2.4 Pay & Send 6b, MINOR-3); the pay-later retry row for the 202 path and its replay (6.5, MINOR-5); `ORDER_DAY_CLOSED` (MINOR-6); `CUSTOMER_LEDGER_STARTED` (MINOR-1); `OWN_SHIFT_REVIEW` for the closer (MINOR-2); `cash_out_total` and `closed_by_id` on shift rows; `opening_balance_allowed` and `advance` on customer rows. **Upgrade (MINOR-6):** `backend/scripts/pre-update-check.sql` gets one more read-only check, skipped when `pos_bill` already exists: an OPEN `pos_business_day` prints "A business day is open: close it in POS (Business days) before this update", so `update.ps1` stops before it stops the ERP [technical].
4. Notifications: the two event definitions (the resolve facts: outcome and `by_name` only), lock-screen text, action recording for the decision route; **no** token minting and **no** redeem dispatch for `POS_CREDIT_REQUEST` (M-2); the push link `/notifications/<id>?via=push&do=approve`; `live-data-events-contract.md` amendment (11).
5. **ADR-0014** "Update 2026-12-11 (POS-3)" is written (this revision); the backend only builds what it says.
6. **POS-2 re-check follow-ups (built in this slice):**
   - **C-a Look-alike names through other format / space characters.** `nameText` (`pos/domain/schemas.ts`) refuses **every `\p{Cf}` character except U+200C – U+200F** (today: the default-ignorable ones only), turns **every `\p{Zs}` space separator into U+0020** and **collapses runs of spaces** to one (then trims). The database's `pos_name_key` does the same: a **new additive migration** `202612140005_pos_name_key_spaces.sql` (ordered before `202612140010`, so the payment-method index is built with the new key) that (1) runs the clash pre-check with the **new** key expression over the eight POS-1 name scopes (the query between the `check:pos-name-key` markers, refusing with the clashes listed as in `202612130020`), (2) `CREATE OR REPLACE FUNCTION pos_name_key` with the new body (remove every default-ignorable **and** every Cf character — written out as code-point ranges, PostgreSQL has no `\p{}` —, map every Zs and U+2800 to a space, collapse runs of spaces, trim, NFC, lower case; `IMMUTABLE STRICT PARALLEL SAFE`, SQL-standard body as today), (3) `REINDEX` the eight `*_name_key_unique` indexes (an IMMUTABLE function change does not rebuild them); Down restores the 202612130005 body and reindexes (the old key is finer, so Down never meets a clash). `backend/scripts/pre-update-check.sql` gets the same new query between its markers (ASCII only; the test that compares it with the migration's text follows the new file). `nameKey()` in `schemas.ts` = the new key; a unit test compares its character classes with `\p{Cf}`, `\p{Zs}` and `\p{Default_Ignorable_Code_Point}` of Node 24, an integration test compares it with the database over every code point class boundary.
   - **C-b U+2800.** The new key maps U+2800 (Braille blank, refused by the API since POS-2 but possibly in rows saved before) to a space, so "Grill⠀Pizza" and "Grill Pizza" clash; the pre-check shows it as `<U+2800>` and the update stops before the ERP stops (as today).
   - **C-c Free text.** `optionalText` (`order-schemas.ts`: the line instruction, delivery name / address …) and the POS-3 free texts (6.1) **strip U+FE0E / U+FE0F** (emoji / text variation selectors that phone keyboards add) instead of refusing the text; every other refused character is still refused.
   - **C-d Error text.** The refused-character messages end with one full stop (today the error formatter adds a second one) and name the field, e.g. "Name has a hidden or special character; please retype it." / "Instruction has a hidden …".
   - **C-e `LOCAL-SERVER.md`:** a short "If the update stops because of look-alike names" section. `update.ps1` runs the pre-check (step 3) before it stops the ERP, then makes the backup (step 4); a look-alike name saved in POS setup **between the pre-check and the stop** (the backup window) makes the name-key migration refuse at step 7. Because `202612140005` is the **first** new migration of this update, no migration has been applied when it refuses, so `update.ps1` swaps the old program back and starts it ("UPDATE FAILED - OLD VERSION RUNNING", nothing changed in the database): rename one of the two names in POS setup and run the same update again. (Had another new migration run before it, the ERP would stay stopped and the Master would fix the name and run `update.ps1 -Resume`; keep the name-key migration first in every update that changes it.) The backend agent checks this text against the script before writing it.
7. Tests of 14.2; the C-a / C-b key tests and the migration's clash refusal on a throwaway database; speed run; `npm run db:reference`; `typecheck`, `lint`, `test`.

**Frontend-POS (`feat/pos-3-fe`)** — owns every POS frontend file
1. `types.ts` (6.2, 10.2), `api.ts`, `messages.ts`, `pay/…` (13.1), the Counter changes (13.2 – 13.5), nav / routes, `money.ts` tax and split, receipt / token / collection / shift-report print components, notification panel rendering of the credit payload, `src/test/permissions.ts`. Revision 2: the advance display, the opening-balance button rule, the waiting panel's cash-aside line, review hidden for the closer, the cash-out total, the stale-approval card, `?do=approve` reading the request fresh (13.4, 13.7, 13.8).
2. **POS-2 re-check follow-up C-f (outside the POS files, authorised here):** the Users page (`frontend/src/features/users/UsersPage.tsx`) cuts the "Last login" column off at 1366 px wide: make it fit (shorter date format or column widths) at 1366 × 768 and check it in a screenshot.
3. Tests of 14.3; `typecheck`, `lint`, `test`, `build`.

**Stubs until the backend is merged:** `fetch-routes.ts` and typed fixtures; live events with `dispatchLiveData`; notifications with the existing notification test helpers.

**Merge order:** backend → frontend. QA and Security / Review per AGENTS.md; **Security / Review design check before build:** done on c63c959, **PASS WITH NOTES**; every finding applied in this revision (17). Security / Review re-checks this revision's changes (M-1 stale check, M-2, MINOR-1 … MINOR-7) before build. Running the migration on `erp_local` or the restaurant server needs the owner's approval.

---

## 16. Open points (each with the default used in this contract)

Items marked **Owner** need the owner (or the Master on his behalf); the rest are technical or follow an approved rule. The owner's answers of 0 are not repeated.

| # | Point | Default used | Who |
|---|---|---|---|
| O-1 | Who may switch the **tax** on and change payment methods / receipt text | `pos.bill.setup`: Owner and Manager (an Owner can block a Manager); tax rate and mode only when PKQ-07's later answer comes | **Owner** |
| O-2 | Takeaway Pay & Send as the main button; dine-in / delivery Send as the main button | As stated (R-43 DEFAULT) | Master |
| ~~O-3~~ | Does the kitchen start an order while its over-limit credit approval is pending (Pay & Send with "Ask for approval")? | **Resolved: PKQ-35** (CONFIRMED): yes, the order is sent at once, payment waits; on Reject the cashier takes cash / card | Owner (answered) |
| ~~O-4~~ | Shift close with a difference needs a note; no automatic notification of a difference | **Resolved: PKQ-36** (CONFIRMED): the reason is required; the Manager sees it later. No notification of a difference stays DEFAULT (O-5) | Owner (answered) |
| O-5 | Notify the Manager when a shift is closed (or closed short)? | No notification in POS-3; "Not reviewed" count on the Shifts menu | Master |
| ~~O-6~~ | Rounding totals to whole rupees | **Resolved: PKQ-37** (CONFIRMED): no rounding | Owner (answered) |
| O-7 | Does a pending credit request expire? | No; it waits until decided, withdrawn or paid otherwise; it blocks the shift and day close | Master |
| ~~O-8~~ | Collection more than the outstanding (advance payment) | **Resolved: PKQ-38** (CONFIRMED, not the recommendation): accepted as an advance, used first by the next credit charges. DEFAULT (Master): outstanding shown 0 with "advance Rs X"; the limit check uses the balance (an advance adds headroom); in the reports; only for an active, credit-allowed customer (`ADVANCE_NOT_ALLOWED`) | Owner (answered) · details Master |
| O-9 | Nobody reviews his own shift, nor a shift he closed (review MINOR-2), nor decides his own credit request (ADR-0005); an Owner running a counter is reviewed by another Owner / Manager | As stated | Master |
| ~~O-10~~ | Amounts in the in-app payload of `pos.credit_approval_needed` (P1a privacy exception) | **Resolved by the Security design review:** the in-app payload may carry the amounts, the customer name and the note; title, body and lock screen carry no amount; the resolve event carries only the outcome and `by_name` | Security (done) |
| ~~O-11~~ | Approval phone and lock-screen tick for `pos.credit.approve` holders | **Accepted by the Security design review with the MINOR-4 conditions** (4.1: `APPROVER_CODES` / `holdsApproverCode` in identity, used everywhere; ADR-0014 update; no lock-screen Approve for credit, M-2) | Security (done) |
| O-12 | Correcting a wrong opening balance or a ledger mistake (and entering an old **advance** from the register, which the positive-only OPENING cannot hold) | Not possible in POS-3; a later ADJUSTMENT kind with approval. An old advance cannot be entered in POS-3 (re-review MINOR-A, 18: never as a collection, which would record money not received; no negative OPENING) | **Owner** (later) |
| O-13 | Module boundary: the requirements (POS-47) say the customer balance belongs to Accounts / Recovery; PKQ-34 puts collection at the POS now | Customers and the ledger in the POS module until the Recovery app; Recovery will use a POS contract (or take over by migration); record in MODULE-BOUNDARIES.md | Master |
| O-14 | Plan text superseded by PKQ-06: blind count, "a cashier cannot close his own shift", plan POS-3 acceptance 7, A.7 points 1–2, R-51, R-75 note; plan POS-3 "out of scope: credit balances and limits" superseded by PKQ-08 / 32 / 34 | This contract follows the owner; the plan and requirements are updated by the agent recording the answers | Master |
| O-15 | Starting payment methods | Cash, Card (no reference required), Credit (udhaar); online methods (JazzCash, Easypaisa …) added by the Owner / Manager in Billing setup | **Owner** arranges |
| O-16 | Opening balance may exceed the limit and may be entered for a customer who is not credit-allowed | Yes (it is a fact, not new credit) | Master |
| O-17 | Receipt shows the delivery customer's phone and address; credit receipt has a signature line; no logo | As stated (10.3) | Master |
| O-18 | Unpaid bill prints and token slips are not recorded; receipt reprints are counted and audited | As stated | Master |
| O-19 | A replay of a lost Pay & Send answer returns the receipt as an original (not "Duplicate"), because it was never printed | As stated (same user, same key, same body only) | Master |
| O-20 | A cashier sees customers' outstanding and ledger (`customer.view`) — needed to collect | As stated; an Owner can Block it per person | Master |
| O-21 | Printer width (80 mm) and drawer kick | 80 mm, 58 mm switch; the owner's test print on each POS PC before the trial (plan D.3) | **Owner** arranges |
| O-22 | Pay & Send must use the cashier's shift counter | As stated (`SHIFT_COUNTER_MISMATCH`) | Master |
| O-23 | Cash tendered at most amount + 100 000 (typo guard); cash out never more than the drawer | As stated | Master |
| O-24 | **Keeping or erasing a credit customer's name and phone** (review MINOR-7): how long are they kept, and may an Owner erase them (e.g. a customer who asks, or one with no money left)? | Kept for ever; never deleted (2.2: customers are never deleted; the ledger, bills and receipts name them); a customer can only be switched off. Asked in OWNER-QUESTIONS.md | **Owner** |
| O-25 | Paying a customer's **advance back** in cash (he wants his money, not credit) | Not in POS-3: the advance stays until credit uses it; a later ADJUSTMENT / refund with approval (with O-12). Re-review N-2 (18): when credit is switched off or the customer deactivated while he holds an advance, the CUSTOMER / UPDATE audit row carries the advance of that moment (`advance_at_change`) and the answer (`CustomerRow.advance`, with `available_credit` 0) shows it, so the screen warns "Advance Rs X cannot be used while credit is off" | **Owner** (later) |
| O-26 | **One-tap credit approval on the phone's lock screen** (review M-2) | Not built: Approve on the phone opens the request in the app. A later version could show only "CR-12 · Rs 1,700 credit · POS 2" on the lock screen with Approve, if the owner wants it (a P1b token widening, its own Security review) | **Owner** (later) |
| O-27 | No upper limit on an advance (a typed 15 000 instead of 1 500 becomes an advance of 13 500) | No limit; the dialog shows "Rs X will be kept as advance" before Pay; the cash typo guard of 5.2 applies to tendered cash | Master |
| O-28 | Orders left unpaid in days closed under POS-2 (before this slice) | Not paid in POS-3 (`ORDER_DAY_CLOSED`); they stay without a bill; POS-5 reports show them as "before billing"; POS-4 changes the rule for riders | Master |

---

## 17. Security design review of c63c959 (2026-12-11): PASS WITH NOTES — how each finding is applied

The independent Security / Review agent reviewed the first contract (c63c959) before build. Every finding is applied in this revision; the SQL changes were re-tested (2.6).

| Finding | What it found | Applied in |
|---|---|---|
| **M-1** stale approval | Shown on a database: after a request, the customer's outstanding rose and his limit fell, and the approval still went through | Approve (2.4): after locking the customer, balance now > `outstanding_before` or limit now < `credit_limit` → `409 CREDIT_REQUEST_STALE` with `outstanding_now`, `advance_now`, `credit_limit_now`, `over_by_now`; the request stays PENDING. Database backstop in `pos_guard_customer_ledger`, CHARGE with a request: `balance before this charge ≤ r.outstanding_before AND limit ≥ r.credit_limit` (written with the signed balance of PKQ-38: `NEW.balance_after − NEW.amount` is the balance before). Refusal cases and two races in 2.6; tests in 14.2 |
| **M-2** money approval from the lock screen | The P1b lock-screen token would approve credit from a locked phone | No token for `pos.credit_approval_needed`: the token table's entity-type CHECK stays `REQUISITION` (2.2 part 15, Down simplified), no change to `push-actions.ts`; on the phone Approve opens `/notifications/<id>?do=approve`, which reads the request fresh with its figures (9.2, 13.8). A one-tap lock-screen approval showing only "CR-12 · Rs 1,700 credit · POS 2" is O-26 (later owner decision, not built) |
| **MINOR-1** opening balance after other entries | An OPENING could be entered after charges / collections | Ledger guard refuses an OPENING when any entry exists; API `409 CUSTOMER_LEDGER_STARTED`; `opening_balance_allowed` hides the button (9.4, 6.8, 13.8) |
| **MINOR-2** review by the closer | A Manager who closed a shift left open could review it | CHECK `reviewed_by IS NULL OR (reviewed_by ≠ cashier AND reviewed_by ≠ closed_by)` (the suggested `reviewed_by IS DISTINCT FROM closed_by` alone refuses every OPEN shift, where both are NULL; found by the test run); `403 OWN_SHIFT_REVIEW` for the closer (2.2 part 4, 6.7, 13.7) |
| **MINOR-3** request guard | The request's recorded figures and plan were not checked | The guard locks the customer (no-op after the service's lock, 2.4 order), requires `outstanding_before` = the last `balance_after` (0 if none; signed) and `credit_limit` = the customer's limit, and a plan of objects whose amounts add up to `bill_total` with exactly one CREDIT part of `credit_amount` for this customer (2.2 part 6a) |
| **MINOR-4** approver codes | "Approver" was `requisition.approve` in several places | `APPROVER_CODES` + `holdsApproverCode` in identity/domain, used by `session-class.ts`, `permission-service.ts`, `user-service.ts` and `canApprove` (4.1); ADR-0014 "Update 2026-12-11 (POS-3)" cites PKQ-32 and states that a stolen approval phone can now also approve credit, only after opening the app |
| **MINOR-5** pay later's 202 has no retry record | A retried "Ask for approval" could not be replayed | `pos_payment_request.bill_id` nullable, `credit_request_id` added, CHECK exactly one; the replay returns the request's current state; another body → `409 IDEMPOTENCY_CONFLICT` (2.2 part 13, 2.3, 6.5) |
| **MINOR-6** upgrade | Orders left unpaid in POS-2's closed days; a migration during an open day | Note: migrate with no OPEN day (2.2); pay later refuses an order of a closed day (`409 ORDER_DAY_CLOSED`), bill and request guards as backstop, until POS-4 changes the rule (6.5, O-28); upgrade case run (2.6) |
| **MINOR-7** customer personal data | No rule for keeping or erasing customer name and phone | Owner question added (OWNER-QUESTIONS.md, contract O-24) |
| Note: O-10 | | Resolved: the in-app payload may carry the amounts, the customer name and the note; title and body no amounts; the resolve event only the outcome and `by_name` (9.2, 11) |
| Note: O-11 | | Accepted with the MINOR-4 conditions (4.1) |
| Note: cash part while waiting | | The waiting panel tells the cashier to keep the cash part aside and give it back on Reject (9.2, 13.4) |
| Note: cash out on review | | `ShiftSummary.cash_out_total` on the "Not reviewed" rows (6.2, 13.7) |

---

## 18. Build notes (backend, `feat/pos-3-be`, 2026-12-12)

Built from this file (revision 2) by the Backend agent; every item below is either a finding of the Security re-review of revision 2 (**PASS WITH NOTES**) applied in the build, or a deviation / technical choice the build had to make. Nothing else differs from sections 0 – 17.

### 18.1 Security re-review of revision 2: how each note is applied

| Finding | Applied |
|---|---|
| **MINOR-A** old register advance | The advice to enter an old advance "as a collection right after the opening" is deleted from 9.4 and O-12 (it would record money not received). An old advance cannot be entered in POS-3; it belongs to O-12 (owner). No negative OPENING is built (the ledger CHECK keeps OPENING > 0). |
| **MINOR-B** approver helper scope | `holdsApproverCode` (`backend/src/identity/domain/approver.ts`) decides only the lock-screen **tick** (subscribe / `lock-screen-ack`) and `approval_phone_eligible` (and, as 4.1 says, the approval-phone eligibility and fall-back in `session-class.ts`, `permission-service.ts`, `user-service.ts`). `lock_screen_approve` stays on `requisition.approve` only (`canApproveFromLockScreen` in `push-service.ts`). Test (`push-p1b-postgres.test.ts`): a Manager holding only `pos.credit.approve` gets `lock_screen_ack: true`, `approval_phone_eligible: true`, `lock_screen_approve: false`, and his approval phone starts; blocking that code ends it (`PERMISSION_CHANGED`); a Manager holding both keeps his phone when one is removed (per user and through the role matrix). |
| **MINOR-C** database backstop for PKQ-36 | **Deliberate deviation from 2.2 "copy exactly":** the `pos_shift_closed` CHECK of `202612140010` gains `AND (cash_difference IS NULL OR cash_difference = 0 OR close_note IS NOT NULL)` (column names as in 2.2). Test (`pos-payments-db-postgres.test.ts`, as the runtime role): a close with a difference and no note is refused by `pos_shift_closed`; with a note it is accepted; a difference of 0 needs none. Everything else of 2.2 is verbatim (extracted from this file by script). |
| **N-1** receipt figures | `Receipt.credit.outstanding_after` / `advance_after` come from the `balance_after` of the bill's own CHARGE row (`receipt-sql.ts`), so a reprint or a replay shows the figures of that time, never today's balance. Tested: after a later collection, the reprint still shows the old outstanding. |
| **N-2** credit off with an advance | When `credit_allowed` goes off or the customer is deactivated while he holds an advance, the CUSTOMER / UPDATE audit row carries `advance_at_change` (and the signed `balance`); the answer is the `CustomerRow` with `advance` (and `available_credit` 0), so the screen can warn "Advance Rs X cannot be used while credit is off". O-25 mentions it. |

### 18.2 Deviations and technical choices of the build

1. **Resolve event facts carry `at`.** `pos.credit_approval_resolved` facts are `request_id`, `request_number`, `outcome`, `by_name` **and `at`** (the decision time): P1a's `Resolution` (`{ outcome, by_name, at }`) needs it to show "Approved by Imran · 10:42". Still no amount and no customer (O-10); the facts schema is strict.
2. **`CollectionReceipt`** (6.8 names it without fields) is defined in `backend/src/pos/domain/pay-types.ts`: `kind: 'COLLECTION'`, `printed_at`, `header`, `footer`, `collection_number`, `customer_name`, `customer_phone`, `method_name`, `method_kind`, `amount`, `reference`, `tendered`, `change_due`, `note`, `outstanding_after`, `advance_after`, `cashier_name`, `counter_name`, `created_at`. The frontend copies it.
3. **Approve writes the planned parts under each method's current name.** The payment guard requires `method_name` = the method's name now; if a planned method was renamed after the request, the bill shows the new name (amounts, kinds, tendered, reference and customer exactly as planned). A planned method switched off answers `409 PAYMENT_METHOD_INACTIVE` (2.4).
4. **"Not found" before state answers.** Pay later and a collection check that the order / customer belongs to the caller's branch (plain read, no lock) before locking the caller's shift, so another branch's id answers 404 rather than `409 NO_OPEN_SHIFT` (6.1 "other branch → 404"); the locks then follow 2.4's order.
5. **Payment methods of a new branch.** Day start inserts the three starting methods only for a branch that has **no** method yet (`ON CONFLICT DO NOTHING`), so an Owner's renamed or extra methods are never doubled.
6. **Refused characters (C-a).** `REFUSED_CHARACTERS` (names, Urdu names and the POS free texts) now refuses every `\p{Cf}` except U+200C – U+200F, not only in `nameText`. Space separators become U+0020 (runs collapsed) only in `nameText` (the names that have a key); Urdu and free texts keep their spaces. The key (`nameKey` / `pos_name_key`) ignores every Default_Ignorable **and** Cf code point, reads every Zs other than U+0020 and U+2800 as a space, collapses and trims spaces, then NFC and lower case; unit test against Node 24's classes, integration test against the database over every code point of the three classes and their boundaries.
7. **C-d messages.** "Name has a hidden or special character; please retype it." / "Urdu name …" / "Instruction …" / "Customer name …" / "Delivery address …" / "Reason …" / "Note …" / "Reference …" (one full stop; the frontend's own formatter is the Frontend agent's).
8. **Free-text lengths.** As 6.1: the cash in / out reason and every note (credit note, decision note, customer note, collection note, opening-balance note) 3 … 200 characters; close and review notes 1 … 300. Counted in code points (the database's `char_length`).
9. **Cash out sign.** `pos_cash_entry.amount` of a CASH_OUT is stored negative (2.2); `CashEntry.amount` shows it as stored (`"-300.00"`), while `ShiftFigures.cash_out` and `ShiftSummary.cash_out_total` are positive sums.
10. **Unknown method id in a payment or a collection** → `400 VALIDATION_ERROR` (path `payment.parts[i].method_id` / `method_id`), like any other shape error; an inactive one → `409 PAYMENT_METHOD_INACTIVE`.
11. **Push for a credit approval.** No action token is ever minted for it (`push-sender.ts` unchanged: requisitions only; the token table's entity-type CHECK refuses one, tested). The push payload keeps `actions: ['APPROVE', 'REJECT']` so the phone shows the buttons; without a token the service worker only **opens** `/notifications/<id>?via=push&do=approve` (or `reject`), which reads the request fresh (9.2: "an Approve action, if the push shows one, only opens"). 14.2's "no Approve action" is read as "no lock-screen Approve" (no token). The lock-screen text is "Credit approval needed" / "CR-12 at POS 2".
12. **Credit request `decided_by` for cancellations.** The CHECK needs `decided_by` on every non-PENDING request: CANCELLED (PAID_OTHERWISE) names the cashier who took the other payment, CANCELLED (WITHDRAWN) the requester.
13. **Day close answers.** `409 DAY_HAS_OPEN_ORDERS` keeps POS-2's top-level `count` and `orders` and adds `blockers`; `DAY_HAS_UNPAID_ORDERS` and `DAY_HAS_OPEN_SHIFTS` carry `blockers` only.
14. **Customer search.** Digits are matched at the start of the phone key (also with +92 / 0092 / 92 written as 0, so a partial "+92 300 12" finds "0300 12…") or at its end; any other text matches the name.
15. **`pre-update-check.sql`.** The name query between the markers is now 202612140005's (the newest key finds every clash of the older one; the test compares the two files). The new open-day line is skipped once `pos_bill` exists. `update.ps1` prints any output line under the heading "These names in POS setup look the same"; that heading is not changed by this build (deployment script, outside the backend files) — wording for the Master; LOCAL-SERVER.md explains the open-day line.
16. **POS-2 tests changed for the POS-3 rules** (additive): the board row has `payment_state`; the day-close test now pays every order in a shift and closes the shift before closing the day; the Cashier seed has the seven POS-3 codes; the P1b "approve blocked" fall-back now blocks both approver codes (a Manager also holds `pos.credit.approve`); the name-key test compares the pre-update check with 202612140005 and counts nine name-key indexes.

### 18.3 What was built and tested

Files: migrations `202612140005_pos_name_key_spaces.sql`, `202612140010_pos_bills_payments_shifts.sql`; `scripts/runtime-grants.sql` (2.3), `scripts/pre-update-check.sql`; identity (`approver.ts`, catalog), notifications (templates, lock-screen text, action route, outbox entity type); POS domain (`bill-math.ts`, `pay-schemas.ts`, `pay-types.ts`, `credit-events.ts`), application (five services), persistence (`bill-write.ts`, `pay-and-send.ts`, `shift-sql.ts`, `customer-store.ts`, `credit-request-store.ts`, `credit-request-sql.ts`, `receipt-sql.ts`, `bill-settings-store.ts`, `money-audit.ts`, `order-publish.ts`, `sql-time.ts`, `pg-pos-payment-repository.ts`), routes `register-pos-payments.ts`; POS-2 files changed additively. Tests: `pos-payments-postgres.test.ts` (14.2), `pos-payments-db-postgres.test.ts` (tax function, MINOR-3, MINOR-C, grants, Down / Up), `pos-payments-speed-postgres.test.ts` (14.4), `pos3-domain.test.ts`, and the extended P1b, name-key, permissions, text-rule and notification tests. Speed (14.4, real HTTP on localhost, data: 400 items + 20 deals, 1 500 orders in the day, 1 300 bills, 670 in the measured shift, 5 shifts, 2 000 customers × 20 ledger entries): Pay & Send 10 lines cash + card p95 28.9 ms; Pay & Send → KDS_TICKET on the station stream p95 32.9 ms; pay later p95 13.3 ms; `GET /api/pos/shifts/current` (671 entries) p95 24.4 ms; unpaid list (200) p95 26.8 ms; `GET /api/pos/start` p95 64.9 ms; Approve → POS_ORDER PAID on the cashier's stream p95 17.4 ms (one run on the build machine; QA re-measures).


---

## 19. Build notes (frontend-POS)

Frontend-POS agent, branch `feat/pos-3-fe` (from `feat/pos-3` 2ae398a), 2026-12-12. Built against this contract with stubs only (`fetch` routes and typed fixtures in `frontend/src/features/pos/__tests__/pos3-fixtures.ts`, `dispatchLiveData`, the notification fixtures); nothing was run against the POS-3 backend. Section 18 is left to the backend's build notes. Where the contract left a point open, the safest reading below was used; each one is for the Master to confirm or change.

| # | Point | Reading used in the build |
|---|---|---|
| F-1 | `CollectionReceipt` (6.8) is named but not spelled out | copied exactly from the backend's `backend/src/pos/domain/pay-types.ts` (§18.2 item 2: `kind: 'COLLECTION'`, `printed_at`, `header`, `footer`, `collection_number`, `customer_name`, `customer_phone`, method, amount, reference, tendered, change, note, `outstanding_after`, `advance_after`, `cashier_name`, `counter_name`, `created_at`); the collection receipt of 10.3 is drawn from it |
| F-2 | `GET /api/pos/customers/:id/ledger` cursor "(entry_no)" | the page sends `cursor=<entry_no of the last row shown>`; it stops when `X-Next-Cursor` is absent |
| F-3 | 13.8 "decided ones below" on Credit approvals | the list route takes one status, so the page has status tabs (Waiting · Approved · Rejected · Cancelled); `?open=<id>` puts that request first, read fresh |
| F-4 | 13.1 nav badges ("n not reviewed", pending approvals) | **not built in the sidebar**: a badge there needs a POS request on every page of the app (the sidebar has no badge support and the shell must not import the POS chunks). The not-reviewed count shows on the Shifts page filter "Not reviewed (n)" (`X-Not-Reviewed-Count`); pending approvals reach Owner / Manager as notifications (the bell's action count). The Master decides whether the sidebar badges are wanted (O-5) |
| F-5 | 13.8 "bill / collection numbers link to the receipt" | shown as text ("Bill 1201 · Order #1043 · CR-12", "Collection 45"): `LedgerEntry` carries numbers, not bill ids, and no route reads a bill by its number |
| F-6 | 13.7 "the cashier's reason" on Shifts rows | `ShiftSummary` has no `close_note`; the reason shows in the shift drawer and in its Review panel, not in the table row |
| F-7 | Cash "Amount given" | required: Pay stays disabled until given ≥ the cash part ("Exact" is one tap); Enter pays when the plan is valid; Esc cancels before sending |
| F-8 | Quick cash buttons | Exact · next 100 · next 500 · next 1 000 · next 5 000 (the part rounded **up** to each step, the next step when already round; duplicates dropped) |
| F-9 | Split | the cash part "takes the rest" (total − the other parts) until the cashier types its amount; "+ Add method" pre-fills the new part with the amount the typed parts do not cover; an auto cash part at 0 is not sent; Pay needs Remaining Rs 0; at most one cash and one credit part, five parts |
| F-10 | The waiting panel and serving the next customer | the panel can be closed ("Serve the next customer"); the Counter shows a "Waiting for approval: Token 23 (CR-12)" bar and keeps following the order's POS_ORDER row; when it turns PAID / UNPAID while the dialog is closed, the dialog opens again with the result (the receipt prints on PAID) |
| F-11 | "Print receipt after payment" | device setting `pos.print_receipt` (localStorage, default on; a tick box in the pay dialog). The automatic token slip after "Send without payment" of a takeaway / delivery follows the same setting. 58 mm paper: `pos.receipt_width` = `58` |
| F-12 | Counter with a shift | with an open shift every order is sent at the shift's counter and the device-counter button is hidden; without a shift the POS-2 device counter is used (Send without payment) |
| F-13 | Cart buttons | Takeaway: "Pay & Send" (large) + "Send without payment"; Dine-in / Delivery: "Send to kitchen" + "Pay & Send"; adding to a sent order: "Send added items" only; without `pos.payment.take` only the POS-2 "Send to kitchen". Ctrl+Enter stays "send without payment" (POS-2) |
| F-14 | Pay from the board | besides the order detail, Unpaid tab rows have a quick "Pay" (permission + open shift) |
| F-15 | Day close "Pay" | on the Counter it opens the pay dialog (with the closer's open shift); on Business days the row says "Pay it on the Counter". Open shifts: "Close my shift" (→ My shift), "Close shift" (→ Shifts, `pos.shift.manage`) or "Ask a Manager to close Ali's shift" |
| F-16 | Unpaid (n) | starts from `start.unpaid_count`, follows the live rows (a new unpaid order +1, a row turning PAID −1), exact once the whole unpaid list has been loaded |
| F-17 | Approve from the in-app notification (LIVE / CENTRE) | one tap with the payload's figures on screen; the server re-checks under lock (`CREDIT_REQUEST_STALE` shows the new figures). On `/notifications/<id>` (also the phone's `?via=push&do=approve`) the row has no buttons; the request is read fresh and Approve is a separate tap (M-2). The credit pieces load lazily from the `posPay` chunk (an approver's notification row loads it on demand), so the shell chunk stays as it was (a direct lazy import of the component alone pulled ~6 kB of shared design-system code into the shell chunk) |
| F-18 | A Pay & Send / payment kept from before a reload | the Counter's "Send again" opens the pay dialog with Retry, which sends exactly the kept key and body |
| F-19 | `409 REFERENCE_REQUIRED` `part_index` | mapped to the part through the sent part's `method_id` |
| F-20 | Shifts page day filter | `GET /api/pos/days?limit=30` (needs `pos.day.manage`, which Owner and Manager have); if it is refused the list shows every day |
| F-21 | My shift "Open shift" | reads `GET /api/pos/start` when the dialog opens (the only source of the counters' open shifts) |
| F-22 | Withdraw on the waiting panel | after the withdrawal the dialog turns into the pay-later form of that order |
| F-23 | Advance with credit off (Security re-review note 2) | the customer drawer and the edit dialog show "Advance Rs X cannot be used while credit is off" whenever the advance is above 0 and credit is off or the customer is switched off |
| F-24 | Old register advance (re-review note 1, MINOR-A of §18.1) | no UI enters an old advance; the Opening balance dialog says "An old advance from the register cannot be entered in POS-3 (it waits for an owner decision)" — no advice to record it as a collection |
| F-25 | 13.1 file `pay/money.ts` | the tax of 5.1 sits next to the POS-1 money helpers in `features/pos/money.ts` (one BigInt module, the 5.1 vectors in `__tests__/pay-money.test.ts`); split, change and the plan checks are in `pay/pay-plan.ts` |
| F-26 | The backend's build notes (§18.2), checked against the screens | resolve facts with `at`: the screens show the server's `resolution` (nothing to change); cash-out entries negative: My shift lists them as "Rs -200" in red, the tiles and `cash_out_total` positive; `DAY_HAS_OPEN_ORDERS` with POS-2's `count` / `orders` **and** `blockers`: the day-close dialog reads `blockers` first (POS-2's fields only when `blockers` is absent); an unknown method id (`400 VALIDATION_ERROR` on the payment's path) keeps the pay dialog open with the message and re-reads the start data; customer phone search with +92 / 0092 / 92 is the server's; every free-text note is 3 … 200 characters or empty on the screens too (credit note, decision note, customer note, collection note), close / review notes 1 … 300 |
| C-f | Users "Last login" at 1366 × 768 | date and time on two lines ("11 Dec 2026" / "14:41"), the full text as the tooltip; checked in Chromium 1366 × 768: the cell's content width equals its box (135 px), nothing cut (before: "11 Dec 2026, 14:…") |

---

## 20. Integration notes (branch `feat/pos-3`, 2026-12-12)

Written by the Integration agent after joining `feat/pos-3-be` and `feat/pos-3-fe` on main (POS-1 + POS-2) at 3b9e005. Each point is a fix made at the join, on the side that deviated from this contract, or a reading confirmed on the real server. No shape of section 6 and no business rule changed.

1. **End-to-end shape check.** The real API (freshly migrated test database, runtime role with `runtime-grants.sql`, Owner from `npm run user:create-owner`, two Cashiers, two Managers, a STATION user) was driven through every route the POS-3 frontend calls (`features/pos/api.ts`, `pay/*`, the credit pieces of `features/notifications`). 102 answers, error-body details and live events were written as typed literals against the frontend's own types (`PosStart`, `PosOrder`, `PosOrderRow`, `PayAndSendPaid` / `PayAndSendWaiting`, `PayLaterPaid` / `PayLaterWaiting`, `Bill`, `Receipt`, `BillSettings`, `PaymentMethod`, `ShiftDetail`, `ShiftSummary`, `ShiftFigures`, `CustomerRow`, `CustomerDetail`, `LedgerEntry`, `Collection`, `CollectionReceipt`, `CreditRequest`, `DayCloseBlockers`, `BusinessDay`, `BillFigures`, `StaleFigures`, `LiveEvent`, `Notification`, `NotificationList` and the payload keys `CreditNotificationActions` reads) and type-checked (excess and missing properties, nulls). Confirmed on the real server: `X-Menu-Version` on Pay & Send; `Idempotent-Replay: true` on replays of Pay & Send, pay later (201 and 202), cash entries and collections; `409 IDEMPOTENCY_CONFLICT`, `400 IDEMPOTENCY_KEY_REQUIRED`; `X-Next-Cursor` on the ledger; `X-Not-Reviewed-Count` on the shift list; the POS_ORDER live row's `payment_state` PAID after Pay & Send, UNPAID after a send, APPROVAL_PENDING after a request, PAID after Approve, UNPAID after Reject; cash out `CashEntry.amount` negative (`"-300.00"`) while `ShiftFigures.cash_out` and `cash_out_total` are positive; `CREDIT_REQUEST_STALE` with `reason`, `outstanding_now`, `advance_now`, `credit_limit_now`, `over_by_now` (balance or limit) or `bill_total_now` (tax switched on), plus the request as `credit_request` (the screen ignores it); `DAY_HAS_OPEN_ORDERS` with POS-2's `count` / `orders` and `blockers`, the two other day-close refusals with `blockers` only, all three lists in each; pay later over the limit answers `202`, its replay `202` with the request's current state (REJECTED after a Reject); the `pos.credit_approval_needed` notification reaches both Managers and not the requesting Cashier, its payload carries exactly the 15 keys of the facts schema; Approve from a notification with `X-Notification-*` writes `notification_action` (CENTRE, APPLIED); the resolve updates the notification to `actions: []` with `resolution: { outcome: 'APPROVED', by_name, at }` (18.2 item 1), which the notification page shows as "Approved by Imran Manager · 00:58". Every POS-3 error code of 6.12 has its own message on the screens except the `*_NOT_FOUND` codes and `DUPLICATE_PAYMENT_METHOD_NAME`, whose server messages are shown as they are (staff wording).
2. **Withdraw answer (fixed in the backend).** `POST /api/pos/credit-requests/:id/withdraw` returned the bare `CreditRequest`; 6.10 (and the frontend's type) say `200 { credit_request }`. The route now wraps it; the integration test reads `withdrawn.credit_request`.
3. **Ledger "Load more" (fixed in the frontend).** The customer drawer sent `cursor=<entry_no>` (19 F-2); the API's ledger cursor is the opaque `X-Next-Cursor` of 6.1 and answered `400 VALIDATION_ERROR`. Reading of 6.8 "`cursor` (entry_no)": the cursor *encodes* the entry number. The first "Load more" now reads the newest rows again with one page more (`limit` = rows shown + 20, no cursor; rows already shown are skipped) and keeps the page's `X-Next-Cursor`; later ones send that cursor. Test in `PosCustomers.test.tsx`.
4. **Ledger collection sign (fixed in the frontend).** `LedgerEntry.amount` is signed as stored (a COLLECTION is negative, 2.2); the drawer added its own minus and showed "−Rs -2,000". The sign now comes from the kind and the amount is shown without its sign ("−Rs 2,000"). The test fixture uses the real negative amount.
5. **`update.ps1` open-day line (18.2 item 15, fixed in the deployment script).** The pre-update check's line "A business day is open: …" is printed under its own heading "A business day is still open in POS"; look-alike names keep theirs; the stop message names what to do for each kind (rename / close the day). `LOCAL-SERVER.md` follows. PowerShell is not run here: `deploy/local-server/test/check-powershell.mjs` (static check) passes.
6. **Readings confirmed on the screens.** Tapping a credit notification in the list opens its link `/pos/credit-approvals?open=<id>` (19 F-3), where the request is read fresh; `/notifications/<id>?via=push&do=approve` (the phone's push, M-2) shows "These are the figures now…" with the request read fresh and Approve as a separate tap; after the decision the resolve event replaces the request card by the outcome line. A stale Approve keeps the request PENDING and the card shows the new figures with "Ask the cashier to send it again".
7. **Smoke (Python Playwright, built app served by the API).** Owner created with the repository script (throwaway password, not stored in the repository); Cashier, two Managers and the Pizza department screen created on the Users page (first logins change their passwords); credit customer (limit 1 000, opening balance 200) on Customers; the Cashier opens the day and a shift (float 5 000); Pay & Send of a takeaway (1 250, cash 1 500, change 250) → the ticket on the Pizza screen and the receipt printed (print preview kept); a dine-in sent without payment, paid later split card 500 + cash 600 (given 1 000); credit within the limit; credit over the limit → waiting panel → a Manager approves on `/notifications/<id>?via=push&do=approve` with the figures read fresh → the Cashier's panel turns Paid; a second over-limit request rejected → the Cashier takes cash; a stale approval (another request of the customer approved first) → 409 with the new figures; a collection of 2 000 against 1 750 → "Advance Rs 250"; cash out 300 with a reason; the day-close dialog with its three lists (7 orders not Done, 1 unpaid waiting for approval, 1 open shift); hand-over from the dialog; shift closed with a difference of −50 and its reason; the second Manager reviews; the day closes. Timings and screenshots are in the integration report (screenshots outside the repository).

---

## 21. Review fixes (branch `feat/pos-3`, 2026-12-12)

Independent Security and QA reviews of d7822f8 both answered **PASS WITH NOTES**. Each note is fixed below (the Master's decisions included); no business rule, permission, threshold or database object changed (no migration). Section 6.2 has the new "Credit view" note.

### 21.1 Security

| Finding | Fix | Tests |
|---|---|---|
| **MINOR-1** a forged customer-list cursor with a NUL character → 500 | `cursorParam` (`backend/src/inventory/domain/paging.ts`) itself refuses a decoded cursor holding NUL in any string (also an object key) → `400 VALIDATION_ERROR`, so every list that uses it is covered (POS-3 and the older lists alike). | `pos3-review-fixes-postgres.test.ts`: customers, ledger, shifts, credit requests, unpaid orders each answer 400; a NUL in an object key 400; a forged cursor without NUL still pages (200) |
| **MINOR-2** ledger cursor above the integer range → 500 (`$2::int`) | Ledger cursor `entry_no` is `1 … 2 147 483 647` (`pay-schemas.ts`). Audit of the other numbers of POS-3: `limit` is 1 … 500 on every list (a digit string beyond any number fails); the POS-1 cursors' sort orders are 0 … 9 999; `sort_order` 0 … 9 999; `opening_float` ≤ 10 000 000; timestamps and ids are checked text. Nothing else reaches a cast. | ledger cursor 2 147 483 648, 1e20, 0, −1, 1.5 → 400; 2 147 483 647 → 200 `[]`; a 23-digit `limit` → 400 on four lists |
| **MINOR-3** credit figures reach users with `customer.view` blocked | Master's decision, applied in the services through `backend/src/pos/application/credit-view.ts` (see 6.2 "Credit view"): order detail, Send / add items / Done answers, Pay & Send, pay later, the order bill, the bill, the reprint, and the refusals `ORDER_ALREADY_PAID` and `CREDIT_APPROVAL_PENDING` (add items). Not reduced: the top-level `credit_request` of the Pay & Send / pay-later waiting answers (and pay later's `CREDIT_APPROVAL_PENDING`, `CREDIT_LIMIT_EXCEEDED`, `CREDIT_NOT_ALLOWED`): they are only reached with a credit part, which needs `pos.payment.credit`, which requires `customer.view` (effective permissions are closed under the requirements); only a replay after the caller lost `customer.view` returns the request he made then. The approver's routes need `pos.credit.approve`, which also requires `customer.view`. `Receipt.payments[].customer_name` is set to `null` as well (it names the credit customer, like `Bill.payments[].customer`). Frontend: `CreditRequestRef` and `isFullCreditRequest` (`features/pos/types.ts`); the order detail shows "Credit approval: Waiting / Approved / Rejected / Cancelled (CR-n)"; receipts print without the credit block and signature line; the bill's payment list has no customer. | backend: a Cashier with `customer.view` DENY gets `{ id, request_number, status }` (PENDING, later CANCELLED), no `customer` in the bill's parts and no `credit` in the receipt on the order bill, the bill and a reprint, the reduced bill in `ORDER_ALREADY_PAID` and the reduced request in `CREDIT_APPROVAL_PENDING`; a holder still gets the full shapes. Frontend: `PosPay.test.tsx` (order detail with the reduced request; a paid credit bill without the customer), `PosReceipts.test.tsx` (receipt without `credit`) |
| **N-2** day close shows other cashiers' `cash_out_total` | `blockers.open_shifts[].cash_out_total` is `null` on another cashier's shift when the caller lacks `pos.shift.manage` (his own shift keeps its figure). The day-close dialog does not show the figure; its types accept null. | a Cashier closing the day sees his own 100.00 and null for another's; a Manager sees 40.00; frontend blockers test with a null |
| **N-3** numeric(14,2) overflow by typed amounts | Opening balance, credit limit (create and edit), collection amount and cash in / out amount: at most **99 999 999.99**; above → `400 VALIDATION_ERROR` with "Opening balance / Credit limit / Amount can be at most Rs 99,999,999.99" (`MONEY_INPUT_MAX`, `pay-schemas.ts`). | each field over the cap → 400 with the message; 99 999 999.99 accepted (limit, opening balance, cash in) |
| **N-4** receipt header / footer size | After the line trimming of 6.9, a run of blank (or space-only) lines collapses to one blank line; then at most **8 lines** (`400`, "Receipt header: at most 8 lines" / "Receipt footer: …"). The Billing setup page applies the same reading (`receiptTextOf`), shows "At most 8 lines." and saves the collapsed text. A text stored before this fix is not changed. | 9 lines → 400 (header and footer); 12 typed lines with blank runs saved as 8; frontend: the error, Save disabled, the collapsed body sent |

### 21.2 QA

| Finding | Fix | Tests |
|---|---|---|
| **MINOR-1** dialogs open with focus on "Close dialog" | Cause: `showModal()` (after React's `autoFocus`, which cannot focus inside a closed dialog) puts focus on the first focusable element, the ✕. The shared `Modal` (`frontend/src/design-system/components/Modal.tsx`) now focuses, right after `showModal()`, the first enabled element marked **`data-autofocus`** inside it (not one of a stacked dialog); without one the browser's choice stays, so every other dialog behaves as before. Marked: Amount given (pay dialog, first cash part), Cash in / Cash out amount, Receive payment amount, Open shift float, Close shift counted cash, Add / edit customer name, Opening balance amount, new payment method name, the Reject note of a credit request. `autoFocus` stays for a field that appears after the dialog is open (a part added later, the credit customer picker). | `Modal.test.tsx` (a browser-like `showModal` that focuses the ✕: the marked field gets focus, also under StrictMode; without a mark or with a disabled one the ✕ keeps it; focus returns to the opener). Real Chromium (Python Playwright, built app): `document.activeElement` is Amount given, the Cash in amount and the Receive payment amount |
| **MINOR-2** Enter on the "Paid" panel | While the result panel is shown, Enter is "Next customer" (a document listener added only in the paid phase, so the Enter that paid never counts; a held key's auto-repeat is ignored; a focused button or link keeps its own Enter, e.g. Print receipt). | `PosPay.test.tsx`: Enter pays, the panel stays, a repeat Enter does nothing, a fresh Enter closes (one POST); Enter on Print receipt prints and stays |
| **Flaky watch** POS-2 `POST /api/kds/tickets/:id/ready` p95 291 ms of 300 once under load | `pos-orders-speed-postgres.test.ts`: the first 5 Readies are a warm-up and not counted; 80 measured samples (was 40, none discarded). The 300 ms target is unchanged, so a real regression still fails; the p50 / p95 / max line is still printed. | the speed suite |

### 21.3 Checks run (2026-12-12, on this branch)

Backend: full suite, `typecheck`, `lint`, `db:reference -- --check` (freshly migrated `_test` database: DATABASE.md, PERMISSIONS.md, ERROR-CODES.md up to date). Frontend: full suite, `typecheck`, `lint`, `build`. Real-app smoke (Python Playwright, Chromium, the built app served by the API on a throwaway database): Pay & Send cash with focus on Amount given, Enter pays and the "Paid" panel stays, Enter = Next customer, the receipt printed once; credit over the limit → Ask for approval → a Manager approves on Credit approvals → the Cashier's panel turns Paid live and the receipt prints the credit block; Cash in and Receive payment open with focus on Amount; the order detail (no marked field) keeps focus on "Close dialog"; a Cashier with `customer.view` blocked gets `{ id, request_number, status }` from the API and sees "Credit approval: Waiting (CR-2)" in the order detail.
