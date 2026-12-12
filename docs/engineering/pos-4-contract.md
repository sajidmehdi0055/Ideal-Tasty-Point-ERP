# POS-4 contract: delivery areas, hand-over to a rider, rider change, rider outstanding, payment received at any POS, the "rider late" alert

Status: **DESIGN + CONTRACT for the parallel build** (Backend, Frontend-POS). Nothing here is built yet.
Date: 2026-12-12. Author: Architect / DB + Requirements agent for the Master. Branch `feat/pos-4` (from main ab573cf: POS-1 + POS-2 + POS-3 merged and reviewed).
Binding sources: [pos-kds-purchaser-plan.md](pos-kds-purchaser-plan.md) (A.6, A.7, B.6 R-60 … R-69, R-75, C.0, the POS-4 section; names and columns may change, rules may not); [pos-3-contract.md](pos-3-contract.md) (all, incl. 2.4 lock order, 6.1 idempotency, 7 `writeBill`, 8 shifts, 11 live data, 17 – 21 review and build notes) and the POS-3 code in `backend/src/pos`, `frontend/src/features/pos`; [pos-2-contract.md](pos-2-contract.md) (2.4, 6.1, 9, 12.4, the Done / hand-over of 6.7 and R-39); ADR-0005, ADR-0014 / ADR-0015, ADR-0021 (speed), ADR-0022 (LAN); [live-data-events-contract.md](live-data-events-contract.md); [notifications-p1a-contract.md](notifications-p1a-contract.md), [notifications-p1b-contract.md](notifications-p1b-contract.md); [pos-waiter-kitchen-module.md](../requirements/pos-waiter-kitchen-module.md) (POS-16, POS-28, POS-43 … POS-45, "Owner answers 2026-12-12").

Marks: **[technical]** = a routine technical choice made here; **[DEFAULT]** = a business-facing default chosen by the Architect or the Master as the safest reading, which the Master (and the owner) may change; every DEFAULT is listed in section 17. Rule ids (R-nn, PKQ-nn) are the plan's.

Contents: 0 Owner answers · 1 Scope · 2 Database (exact SQL) · 3 Rules and where each is enforced · 4 Roles and permissions · 5 Money rules · 6 API · 7 Hand-over · 8 Rider receipt ("payment received") · 9 The "rider late" alert · 10 Shifts and day close · 11 Live data · 12 Audit · 13 Printing (rider slip, rider receipt, the bill's delivery line) · 14 Frontend · 15 Acceptance tests and speed · 16 Parallel build split · 17 Open points.

---

## 0. Owner answers this contract is built on

| Point | Owner's answer | Effect here |
|---|---|---|
| R-60 (2026-12-10) | "delivery boy ko jab delivery wli cheez di jti ha tab us k name pr handover ki jati ha" | CONFIRMED: a delivery order is handed over in the rider's name and stays on him until he pays (`pos_rider_handover` OUT) |
| R-61 (2026-12-10) | "jis pos pr payment krta woh pos wala larka us say payment lay kr pc ma us say payment recived krta ha aor payment usi pos walay k khaty m chali jti h" | CONFIRMED: the rider pays at **any** POS; that cashier records "payment received"; the money goes into **that** cashier's account: the rider receipt is written in the **receiving** cashier's own open shift; its bills are paid there (8) |
| R-62 (2026-12-09) | "Rider say cash POS wala wasool kray ga" | CONFIRMED: collection at the POS, not the Recovery app |
| **PKQ-09a** (2026-12-12, about 14:30) | "Rider ko delivery par jate waqt khula (change) diya jata hai?" — picked "Haan, cashier ke khate se (Recommended)" — "Jis cashier ne diya us ke drawer se cash-out; rider ke baqaye mein jur jaye; wapsi par hisaab." | CONFIRMED: change leaves the **giving** cashier's drawer (cash entry RIDER_CHANGE), is added to the rider's outstanding, is settled on his return. DEFAULT (Master): given only with a hand-over, never more than the drawer; on his return it is counted back on the same rider receipt as his bills (RIDER_CHANGE_BACK into the receiving shift; the cashier may untick it, then it stays on the rider): PKQ-42 asks the owner |
| **PKQ-09b** | "Delivery charge lagta hai?" — picked "Haan, area ke hisaab se" (not the recommendation "Abhi nahi, setting rahe") | CONFIRMED: a delivery charge is taken and it depends on the **delivery area**. DEFAULT (Master): areas (name, Urdu name, charge, return time, active) kept by Owner / Manager; the cashier picks the area on every delivery order; the charge is a separate "Delivery charge" line on the bill (not a menu item, no kitchen ticket), **in the tax base** when tax is on (5.1); the order keeps the area's charge of the moment it was taken (a later change of the area does not change it); the cashier cannot change it on one order: PKQ-41 asks the owner |
| **PKQ-39** | "Rider ki list (naam, phone) kaun banaye aur rider kaun assign kare?" — picked "List Owner/Manager, assign cashier (Recommended)" — "Rider login nahi karta; cashier handover par rider chune." | CONFIRMED: Owner / Manager keep the riders list (`pos.rider.manage`); the cashier picks the rider at hand-over (`pos.delivery.handover`, Cashier's starting set); no rider login |
| **PKQ-40** | "Rider kitni der tak paise wapas na laye to Manager ko notification jaye?" — he typed: "har erea ka time alag hota ha to usi hissab say wapisi ka time setup ho ga" | CONFIRMED: each delivery area has its own expected return time; the late alert uses that area's time. DEFAULT (Master): an **INFO** notification (not an approval) to holders of `pos.rider.alert` (Owner, Manager) when a hand-over is still OUT after its due time (hand-over time + its area's minutes of that moment), once per hand-over, resolved when the rider pays (9) |
| Day close (Master DEFAULT, 2026-12-12) | — (not an owner answer) | The day is **not** closed while any hand-over is OUT or a rider's change is not back; the close lists them (`409 DAY_HAS_RIDERS_OUT`). Replaces plan R-66 "carried over the day close" and POS-3 8.5's "POS-4 will exclude rider outstanding". Open point O-3 |

The earlier answers stand: PKQ-05 (Pay & Send; send first, pay later — a delivery may be paid before hand-over), PKQ-27 (a paid bill never changes), PKQ-31 (hand-over without Ready after the cashier confirms), PKQ-06 / PKQ-36 (the cashier closes his own shift seeing the figures), PKQ-07 (no tax now; a setting), PKQ-28 (Cashier may close the day).

---

## 1. Scope

### 1.1 In scope

**Delivery areas** (name, Urdu name, delivery charge, return minutes, sort order, active; Owner / Manager). **Delivery orders name their area**: the order takes the area's charge of that moment; Send, Pay & Send and pay later bill it as a "Delivery charge" line. **Riders** (name, phone, note, active; Owner / Manager). **Hand-over** of one or more Done-able delivery orders of the OPEN day to one active rider on one **rider slip**, unpaid (amount due = the bill of that moment) or paid before (nothing due); the hand-over marks each order Done (PKQ-31 confirmation when not Ready); optional **change** out of the giving cashier's own open shift (RIDER_CHANGE). **Rider outstanding** per rider = Σ amounts of his OUT hand-overs + his change not back, derived, live on every POS (POS_RIDER). **Payment received** (rider receipt) at **any** POS with the receiving cashier's own open shift: one or many of the rider's OUT orders, each paid in cash (default), card or online (one part each, the slip's amount), plus his change counted back; bills, payments and cash entries go into the receiving shift. The **"rider late" alert** scheduled at each hand-over's due time. The **outstanding list** and hand-over history for Owner / Manager. **Printing**: rider slip, the customer's bill copy with the delivery line, rider receipt (80 mm). **Day close** blocked while a rider is out (list); **tax setting** locked while unpaid bills are out with riders; shift figures show rider change and rider cash.

### 1.2 Out of scope (and the hook left for each)

| Out | Slice | Hook |
|---|---|---|
| A customer refuses the order, a rider loses money, cancelling or discounting an order OUT with a rider, discount on a delivery charge | POS-5 | POS-5 cancellation sets the hand-over to a new status (e.g. CANCELLED) by widening `pos_rider_handover.status` and its guard; discount: `pos_bill.discount_total` (still 0) is already in the rider bill's base |
| Changing the delivery charge on one order | owner, PKQ-41 | the order guard keeps `delivery_charge` fixed; a later slice would add an audited override column |
| Rider keeps change over the night, rider ledger, commission, trips, map, assignment by distance, rider login / app | Delivery module (Q-024) | `pos_rider_slip` / `pos_rider_settlement` are append-only facts a ledger can read |
| Repeated "still late" alerts, escalation | later (O-5) | P1c escalation timers |
| Day report lines (rider cash, delivery charges, late returns) | POS-5 | bills carry `delivery_charge` and `rider_settlement_id`; hand-overs carry `due_at` / `settled_at` |
| Service charge | — | not asked (PQ-16 answered only for delivery) |
| Stock | POS-6 | none |

**Module:** POS (`backend/src/pos/`, `frontend/src/features/pos/`). Platform changes (authorised here, additive): the outbox writer's optional `notBefore` (9.2), the health backlog counting only due events (9.4), the live type POS_RIDER (`data-change-writer.ts`, `visibility.ts`, `record-locks.ts`), the notification entity type `POS_RIDER_HANDOVER`, two event definitions and one lock-screen text (`notifications/`). Nothing from Inventory.

---

## 2. Database

### 2.1 Tables (summary)

| Table | Purpose | Key rules |
|---|---|---|
| `pos_delivery_area` | name, Urdu name, delivery charge (≥ 0), return minutes (5 … 720), sort, active | name unique per branch (`pos_name_key`); identity, creator fixed; never deleted |
| `pos_rider` | name, phone, note, active, `live_version` | name unique per branch (`pos_name_key`); identity, creator fixed; a `live_version` bump changes nothing else and only grows; never deleted |
| `pos_order` (changed) | + `delivery_area_id`, `delivery_charge` | only DELIVERY has an area; no area → charge 0; a new DELIVERY order needs an **active** area of its branch and takes **its charge of that moment**; neither changes afterwards |
| `pos_bill` (changed) | + `delivery_charge`, `rider_settlement_id` | `pos_bill_tax` / `pos_bill_total` CHECKs include the charge; the charge = the order's; an order OUT with a rider is paid **only** by a rider receipt of the same transaction, of that rider, in the receipt's shift, for the slip's amount; a receipt pays only orders OUT with its rider |
| `pos_rider_slip` | one hand-over action: number, day, rider, handed by, shift (the giver's own open shift, required with change), change amount, `change_settlement_id` | only in the OPEN day (day `FOR SHARE`), to an active rider; ≥ 1 hand-over and (change) its RIDER_CHANGE entry, checked at COMMIT; afterwards only the change coming back, once, in a receipt of the same rider and transaction; Idempotency-Key; never deleted |
| `pos_rider_handover` | one per delivery order (unique): slip, rider (= the slip's), order, day, area, return minutes and `due_at` (stamped: the slip's time + minutes), `paid_before`, the bill of that moment (subtotal, charge, tax snapshot, `amount_due`), status OUT / SETTLED, settlement | only for a DELIVERY order of the slip's day, **Done** (the hand-over marks it Done in its transaction), with no pending credit request; area and minutes = the order's area and its minutes now; the bill = the order's items, its charge and the tax setting now (setting `FOR SHARE`), or nothing due when paid; OUT → SETTLED once, by a receipt of this transaction for its rider, with its order's bill written in that receipt for `amount_due` (unless paid before); never changes afterwards; never deleted |
| `pos_rider_settlement` | rider receipt: number, rider, the receiving shift and cashier, orders total, change total, cash total, note | in the receiving cashier's **own OPEN** shift (R-61); ≥ 1 order or change; totals = what it settled; every bill it wrote is for an order it settled; every change taken back is a RIDER_CHANGE_BACK entry; cash total = cash parts + change (all checked at COMMIT); Idempotency-Key; insert-only |
| `pos_cash_entry` (changed) | + kinds RIDER_CHANGE (−, the slip's change, out of the slip's shift, never more than the drawer), RIDER_CHANGE_BACK (+, into the receipt's shift); + `rider_slip_id`, `rider_settlement_id` | one of each per slip; insert-only (POS-3) |
| `pos_doc_counter` (changed) | + kinds RIDER_SLIP, RIDER_RECEIPT | from 1, +1, each drawn number used (POS-3 deferred check, re-created) |
| `pos_business_day` (extra guard) | | not CLOSED while a hand-over of the day is OUT or a slip's change is not back |
| `pos_setting` (extra guard) | | tax mode / rate / label do not change while an unpaid bill is OUT with a rider |
| `pos_credit_request` (extra guard) | | no credit request for an order OUT with a rider |
| `pos_money_audit` (changed CHECKs) | + DELIVERY_AREA, RIDER (CREATE / UPDATE), RIDER_SLIP / HANDOVER, RIDER_RECEIPT / RECEIVE | append-only (POS-3) |
| `outbox_event`, `notification`, `notification_action` (changed CHECKs) | + entity type `POS_RIDER_HANDOVER` | `notification_action_token` unchanged (no lock-screen action) |
| `data_change` (changed CHECKs) | + type `POS_RIDER`, view permission `pos.rider.view` | 1 KB row limit (POS_RIDER ≈ 350 bytes) |

**Rider outstanding is never stored** [the task's guard]: it is `Σ amount_due` of his OUT hand-overs + `Σ change_amount` of his slips whose change is not back (two partial-index lookups, 2.5). Money `numeric(14,2)`; ids `uuid` made by the service; child rows reach parents through composite foreign keys with `branch_id`; nothing of POS-4 is ever deleted (triggers refuse DELETE / TRUNCATE for every role, the schema owner included).

**Design choice — guards beside, not inside, POS-2 / POS-3's.** Every new rule on an existing table is a **separate** trigger (`pos_order_delivery_guard`, `pos_bill_rider_guard`, `pos_cash_entry_rider_guard`, `pos_business_day_riders_guard`, `pos_setting_tax_riders_guard`, `pos_credit_request_rider_guard`), so POS-2 / POS-3's guard functions stay byte-identical and Down only drops triggers. PostgreSQL fires BEFORE triggers in name order: the POS-3 guards (`pos_bill_guard`, `pos_cash_entry_guard`, `pos_business_day_guard`, `pos_credit_request_guard`) run first (they lock the shift and check the POS-3 rules), the POS-4 ones after (`…_rider_…` sorts later); `pos_order_delivery_guard` sorts before `pos_order_guard` and is independent of it. The only re-created function is `pos_check_doc_counter_used` (its ELSE branch was COLLECTION).

**Design choice — the tax setting is locked while unpaid bills are out** [DEFAULT, O-16]. The rider collects the amount printed on his slip. POS-3's bill guard requires a bill to take the tax setting of the moment it is paid; rather than relax that guard for rider bills, the setting cannot change while an unpaid hand-over is OUT (`409 TAX_LOCKED_RIDERS_OUT`; database backstop). The hand-over reads the setting `FOR SHARE`, so a concurrent change waits or wins (2.6 races r4a / r4b). Hence the bill written at the receipt always equals the slip (`pos_bill_rider_guard`: total = `amount_due`).

**Design choice — the day close keeps POS-3's "only orders of the OPEN day are paid" (review MINOR-6).** Because a rider out blocks the day close, a rider's orders are always received in their own day; POS-3's bill guard is unchanged (POS-3 O-28 "POS-4 changes the rule for riders" is therefore **not** needed).

### 2.2 Migration `backend/migrations/202612150010_pos_riders_delivery.sql` (copy exactly)

**Checked 2026-12-12** on PostgreSQL 16.15 with throwaway `pos4arch_*` databases built from **all 30 repo migrations** at ab573cf (POS-1 … POS-3 as merged, incl. `202612140005` and the built `202612140010`) plus this file, `scripts/runtime-grants.sql` + 2.3 granted to a non-owner runtime role (all dropped afterwards): the happy path, **89 refusal cases + 11 controls**, 3 day-close refusals, **12 two-session races**, a three-writer contiguity run, the upgrade case, Down / Up; 2.6. Each migration runs in its own transaction (node-pg-migrate default; Down's `LOCK TABLE` needs it). **Upgrade:** run with **no OPEN business day** (POS-3's pre-update check already stops the update while a day is open): every DELIVERY order made before has no area and charge 0 and lies in a closed day (it is never handed over: the slip guard needs the OPEN day); existing bills keep `delivery_charge` 0 and pass the widened CHECKs (tested with a POS-3 bill taxed 16 %).

```sql
-- Up Migration
-- POS-4 (docs/engineering/pos-4-contract.md; plan docs/engineering/pos-kds-purchaser-plan.md
-- B.6, POS-4; owner answers 2026-12-10 R-60 / R-61 (hand-over in the rider's
-- name; he pays at any POS into that cashier's account) and 2026-12-12
-- PKQ-09a (change for the rider from the giving cashier's drawer, added to
-- what he owes), PKQ-09b (the delivery charge depends on the delivery area),
-- PKQ-39 (Owner / Manager keep the riders list; the cashier picks the rider),
-- PKQ-40 (every area has its own return time; the late alert uses it)):
-- delivery areas (charge, return time), riders, rider slips (one hand-over:
-- one or more delivery orders and the change given), hand-overs (one per
-- order, OUT -> SETTLED), rider receipts (money received from a rider at any
-- POS, into the receiving cashier's open shift; bills written there), cash
-- entries RIDER_CHANGE / RIDER_CHANGE_BACK, orders get their delivery area
-- and charge, bills their delivery charge; the day is not closed while a
-- rider is out; the tax setting does not change while unpaid bills are out
-- with riders; document numbers RIDER_SLIP / RIDER_RECEIPT; the money audit,
-- the notification entity POS_RIDER_HANDOVER and the live type POS_RIDER.
-- Rider outstanding is never stored: it is the sum of his OUT hand-overs and
-- his change not yet returned.
-- Additive: new tables, columns, functions and triggers. No POS-2 / POS-3
-- function is re-created except pos_check_doc_counter_used (new kinds);
-- CHECKs widened: pos_bill tax / total (with the delivery charge), cash-entry
-- kinds, money-audit kinds, document kinds, outbox / notification entity
-- types, data_change types. No existing row changes.

-- 1. Delivery areas (PKQ-09b, PKQ-40): name, Urdu name, delivery charge,
-- return time in minutes; kept by Owner / Manager; never deleted.
CREATE TABLE pos_delivery_area (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  name_ur text CHECK (name_ur IS NULL OR (char_length(name_ur) BETWEEN 1 AND 60 AND name_ur = btrim(name_ur))),
  delivery_charge numeric(14,2) NOT NULL CHECK (delivery_charge >= 0),
  return_minutes integer NOT NULL CHECK (return_minutes BETWEEN 5 AND 720),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_delivery_area_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX pos_delivery_area_name_key_unique ON pos_delivery_area (branch_id, pos_name_key(name));
CREATE INDEX pos_delivery_area_list_idx ON pos_delivery_area (branch_id, sort_order, lower(name), id);
CREATE TRIGGER pos_delivery_area_guard BEFORE UPDATE ON pos_delivery_area FOR EACH ROW EXECUTE FUNCTION pos_guard_money_master();
CREATE TRIGGER pos_delivery_area_no_delete BEFORE DELETE ON pos_delivery_area FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_delivery_area_no_truncate BEFORE TRUNCATE ON pos_delivery_area FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 2. Riders (R-63, PKQ-39): name and phone, no login; kept by Owner /
-- Manager; never deleted (switched off). live_version: the POS_RIDER row.
CREATE TABLE pos_rider (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  phone text NOT NULL CHECK (phone ~ '^[+]?[0-9][0-9 -]{5,18}[0-9]$'),
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 3 AND 200 AND note = btrim(note))),
  active boolean NOT NULL DEFAULT true,
  live_version bigint NOT NULL DEFAULT 0 CHECK (live_version >= 0),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_rider_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX pos_rider_name_key_unique ON pos_rider (branch_id, pos_name_key(name));
CREATE INDEX pos_rider_list_idx ON pos_rider (branch_id, lower(name), id);

CREATE FUNCTION pos_guard_rider() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.live_version <> 0 THEN
      RAISE EXCEPTION 'A rider starts at live version 0';
    END IF;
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
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'A rider keeps his id, branch, creator and creation time';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_rider_guard BEFORE INSERT OR UPDATE ON pos_rider FOR EACH ROW EXECUTE FUNCTION pos_guard_rider();
CREATE TRIGGER pos_rider_no_delete BEFORE DELETE ON pos_rider FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_rider_no_truncate BEFORE TRUNCATE ON pos_rider FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 3. Orders: a DELIVERY order names its delivery area and takes the area's
-- charge of that moment (PKQ-09b); a later change of the area's charge never
-- changes it; neither changes after the order is made. Other order types
-- have neither. (Orders made before this migration keep NULL / 0.)
ALTER TABLE pos_order
  ADD COLUMN delivery_area_id uuid,
  ADD COLUMN delivery_charge numeric(14,2) NOT NULL DEFAULT 0 CHECK (delivery_charge >= 0),
  ADD CONSTRAINT pos_order_delivery_area FOREIGN KEY (delivery_area_id, branch_id)
    REFERENCES pos_delivery_area (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_order_delivery_fields CHECK ((delivery_area_id IS NULL OR order_type = 'DELIVERY')
    AND (delivery_area_id IS NOT NULL OR delivery_charge = 0));

CREATE FUNCTION pos_guard_order_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  a record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.order_type = 'DELIVERY' THEN
      SELECT active, delivery_charge INTO a FROM pos_delivery_area WHERE id = NEW.delivery_area_id AND branch_id = NEW.branch_id;
      IF NOT FOUND OR NOT a.active THEN
        RAISE EXCEPTION 'A delivery order names an active delivery area of its branch (PKQ-09b)';
      END IF;
      IF NEW.delivery_charge <> a.delivery_charge THEN
        RAISE EXCEPTION 'A delivery order takes its area''s delivery charge of this moment (%)', a.delivery_charge;
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.delivery_area_id IS DISTINCT FROM OLD.delivery_area_id OR NEW.delivery_charge IS DISTINCT FROM OLD.delivery_charge THEN
    RAISE EXCEPTION 'An order keeps its delivery area and delivery charge';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_order_delivery_guard BEFORE INSERT OR UPDATE OF delivery_area_id, delivery_charge ON pos_order
FOR EACH ROW EXECUTE FUNCTION pos_guard_order_delivery();

-- 4. Bills: the delivery charge is a line of its own, in the tax base
-- (DEFAULT) and in the total. rider_settlement_id: the rider receipt that
-- wrote the bill (5c).
ALTER TABLE pos_bill
  ADD COLUMN delivery_charge numeric(14,2) NOT NULL DEFAULT 0 CHECK (delivery_charge >= 0),
  ADD COLUMN rider_settlement_id uuid,
  DROP CONSTRAINT pos_bill_tax,
  DROP CONSTRAINT pos_bill_total,
  ADD CONSTRAINT pos_bill_tax CHECK (tax_amount = pos_bill_tax(subtotal + delivery_charge - discount_total, tax_mode, tax_rate)),
  ADD CONSTRAINT pos_bill_total CHECK (total = subtotal + delivery_charge - discount_total
    + CASE WHEN tax_mode = 'EXCLUSIVE' THEN tax_amount ELSE 0 END);
CREATE INDEX pos_bill_rider_settlement_idx ON pos_bill (rider_settlement_id) WHERE rider_settlement_id IS NOT NULL;

-- 5. Rider slips, hand-overs and rider receipts.
-- 5a. A rider slip: one hand-over action (R-60): one or more delivery orders
-- of the OPEN day to one active rider, and the change given to him
-- (PKQ-09a: out of the giving cashier's open shift as a RIDER_CHANGE cash
-- entry; added to what he owes). The change comes back once, in a rider
-- receipt (change_settlement_id). Idempotency-Key per (branch, user, key).
CREATE TABLE pos_rider_slip (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  slip_number bigint NOT NULL CHECK (slip_number > 0),
  business_day_id uuid NOT NULL,
  rider_id uuid NOT NULL,
  handed_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  shift_id uuid,
  change_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (change_amount >= 0),
  change_settlement_id uuid,
  change_returned_at timestamptz,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  handed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_rider_slip_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_rider_slip_id_rider_unique UNIQUE (id, rider_id),
  CONSTRAINT pos_rider_slip_number_unique UNIQUE (branch_id, slip_number),
  CONSTRAINT pos_rider_slip_request_unique UNIQUE (branch_id, handed_by, request_key),
  CONSTRAINT pos_rider_slip_day FOREIGN KEY (business_day_id, branch_id) REFERENCES pos_business_day (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_slip_rider FOREIGN KEY (rider_id, branch_id) REFERENCES pos_rider (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_slip_shift FOREIGN KEY (shift_id, branch_id) REFERENCES pos_shift (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_slip_change CHECK ((change_amount = 0 OR shift_id IS NOT NULL)
    AND (change_settlement_id IS NULL OR change_amount > 0)
    AND (change_settlement_id IS NULL) = (change_returned_at IS NULL))
);
CREATE INDEX pos_rider_slip_change_out_idx ON pos_rider_slip (rider_id, handed_at, id) WHERE change_amount > 0 AND change_settlement_id IS NULL;
CREATE INDEX pos_rider_slip_change_out_day_idx ON pos_rider_slip (business_day_id) WHERE change_amount > 0 AND change_settlement_id IS NULL;
CREATE INDEX pos_rider_slip_day_idx ON pos_rider_slip (business_day_id, handed_at DESC, id DESC);
CREATE INDEX pos_rider_slip_shift_idx ON pos_rider_slip (shift_id) WHERE shift_id IS NOT NULL;

-- 5b. One hand-over per delivery order (R-60): OUT until the rider's money for
-- it is received (SETTLED), never again. It records the bill of that moment
-- (items, delivery charge, the tax setting; the slip and the customer's copy
-- show it; the bill written at the receipt must equal it) or, for an order
-- paid before hand-over, nothing due (paid_before). due_at = the slip's time
-- + the area's return time of that moment (PKQ-40); a later change of the
-- area's time never changes it.
CREATE TABLE pos_rider_handover (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  slip_id uuid NOT NULL,
  rider_id uuid NOT NULL,
  order_id uuid NOT NULL,
  business_day_id uuid NOT NULL,
  delivery_area_id uuid NOT NULL,
  return_minutes integer NOT NULL CHECK (return_minutes BETWEEN 5 AND 720),
  due_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  paid_before boolean NOT NULL,
  subtotal numeric(14,2) CHECK (subtotal >= 0),
  delivery_charge numeric(14,2) CHECK (delivery_charge >= 0),
  tax_mode text CHECK (tax_mode IN ('EXCLUSIVE', 'INCLUSIVE')),
  tax_rate numeric(5,2) CHECK (tax_rate > 0 AND tax_rate < 100),
  tax_label text CHECK (tax_label IS NULL OR char_length(tax_label) BETWEEN 1 AND 20),
  tax_amount numeric(14,2) CHECK (tax_amount >= 0),
  amount_due numeric(14,2) NOT NULL CHECK (amount_due >= 0),
  status text NOT NULL DEFAULT 'OUT' CHECK (status IN ('OUT', 'SETTLED')),
  settlement_id uuid,
  settled_at timestamptz,
  CONSTRAINT pos_rider_handover_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_rider_handover_one_per_order UNIQUE (order_id),
  CONSTRAINT pos_rider_handover_slip FOREIGN KEY (slip_id, rider_id) REFERENCES pos_rider_slip (id, rider_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_handover_rider FOREIGN KEY (rider_id, branch_id) REFERENCES pos_rider (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_handover_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_handover_day FOREIGN KEY (business_day_id, branch_id) REFERENCES pos_business_day (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_handover_area FOREIGN KEY (delivery_area_id, branch_id) REFERENCES pos_delivery_area (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_handover_bill CHECK (CASE WHEN paid_before THEN amount_due = 0 AND subtotal IS NULL AND delivery_charge IS NULL
      AND tax_mode IS NULL AND tax_rate IS NULL AND tax_label IS NULL AND tax_amount IS NULL
    ELSE subtotal IS NOT NULL AND delivery_charge IS NOT NULL AND tax_amount IS NOT NULL
      AND (tax_mode IS NULL) = (tax_rate IS NULL) AND (tax_mode IS NULL) = (tax_label IS NULL)
      AND tax_amount = pos_bill_tax(subtotal + delivery_charge, tax_mode, tax_rate)
      AND amount_due = subtotal + delivery_charge + CASE WHEN tax_mode = 'EXCLUSIVE' THEN tax_amount ELSE 0 END END),
  CONSTRAINT pos_rider_handover_settled CHECK ((status = 'SETTLED') = (settlement_id IS NOT NULL)
    AND (settlement_id IS NULL) = (settled_at IS NULL))
);
CREATE INDEX pos_rider_handover_out_rider_idx ON pos_rider_handover (rider_id, due_at, id) WHERE status = 'OUT';
CREATE INDEX pos_rider_handover_out_branch_idx ON pos_rider_handover (branch_id, due_at, id) WHERE status = 'OUT';
CREATE INDEX pos_rider_handover_out_day_idx ON pos_rider_handover (business_day_id) WHERE status = 'OUT';
CREATE INDEX pos_rider_handover_day_idx ON pos_rider_handover (business_day_id, due_at DESC, id DESC);
CREATE INDEX pos_rider_handover_slip_idx ON pos_rider_handover (slip_id);
CREATE INDEX pos_rider_handover_settlement_idx ON pos_rider_handover (settlement_id) WHERE settlement_id IS NOT NULL;

-- 5c. Rider receipts ("payment received", R-61): at ANY POS, by the cashier
-- of his own OPEN shift; the money goes into that shift: each unpaid order
-- gets its bill there (paid by the receiving cashier, cash / card / online,
-- one part, the slip's amount), each returned change a RIDER_CHANGE_BACK cash
-- entry (PKQ-09a "wapsi par hisaab"). orders_total = the sum of the settled
-- hand-overs' amounts, change_total = the sum of the change returned,
-- cash_total = the cash parts + the change (checked at COMMIT). Insert-only;
-- numbered; Idempotency-Key.
CREATE TABLE pos_rider_settlement (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  receipt_number bigint NOT NULL CHECK (receipt_number > 0),
  rider_id uuid NOT NULL,
  shift_id uuid NOT NULL,
  received_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  orders_total numeric(14,2) NOT NULL CHECK (orders_total >= 0),
  change_total numeric(14,2) NOT NULL CHECK (change_total >= 0),
  cash_total numeric(14,2) NOT NULL CHECK (cash_total >= 0),
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 3 AND 200 AND note = btrim(note))),
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  settled_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_rider_settlement_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_rider_settlement_number_unique UNIQUE (branch_id, receipt_number),
  CONSTRAINT pos_rider_settlement_request_unique UNIQUE (branch_id, received_by, request_key),
  CONSTRAINT pos_rider_settlement_rider FOREIGN KEY (rider_id, branch_id) REFERENCES pos_rider (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_settlement_shift FOREIGN KEY (shift_id, branch_id) REFERENCES pos_shift (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_settlement_cash CHECK (cash_total >= change_total AND cash_total <= orders_total + change_total)
);
CREATE INDEX pos_rider_settlement_rider_idx ON pos_rider_settlement (rider_id, created_at DESC, id DESC);
CREATE INDEX pos_rider_settlement_shift_idx ON pos_rider_settlement (shift_id);
CREATE INDEX pos_rider_settlement_branch_idx ON pos_rider_settlement (branch_id, created_at DESC, id DESC);

ALTER TABLE pos_rider_slip ADD CONSTRAINT pos_rider_slip_change_settlement FOREIGN KEY (change_settlement_id, branch_id)
  REFERENCES pos_rider_settlement (id, branch_id) ON DELETE RESTRICT;
ALTER TABLE pos_rider_handover ADD CONSTRAINT pos_rider_handover_settlement FOREIGN KEY (settlement_id, branch_id)
  REFERENCES pos_rider_settlement (id, branch_id) ON DELETE RESTRICT;
ALTER TABLE pos_bill ADD CONSTRAINT pos_bill_rider_settlement FOREIGN KEY (rider_settlement_id, branch_id)
  REFERENCES pos_rider_settlement (id, branch_id) ON DELETE RESTRICT;

-- 5d. Guards. Lock order (contract 2.4): shift -> business day -> rider ->
-- order -> tickets -> hand-over -> slip -> POS setting -> document counter.
-- The service takes every lock first; the guards' locks are no-op backstops.
CREATE FUNCTION pos_guard_rider_slip() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  day_status text;
  r record;
  s record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.change_settlement_id IS NOT NULL OR NEW.change_returned_at IS NOT NULL THEN
      RAISE EXCEPTION 'A rider slip starts with its change out';
    END IF;
    IF NEW.shift_id IS NOT NULL THEN
      SELECT status, cashier_id, business_day_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
      IF s.status IS DISTINCT FROM 'OPEN' OR s.cashier_id <> NEW.handed_by OR s.business_day_id <> NEW.business_day_id THEN
        RAISE EXCEPTION 'A rider slip names the open shift of the cashier who hands over, in its day';
      END IF;
    END IF;
    SELECT status INTO day_status FROM pos_business_day WHERE id = NEW.business_day_id FOR SHARE;
    IF day_status IS DISTINCT FROM 'OPEN' THEN
      RAISE EXCEPTION 'Orders are handed to a rider only in the OPEN business day';
    END IF;
    SELECT active INTO r FROM pos_rider WHERE id = NEW.rider_id FOR SHARE;
    IF NOT r.active THEN
      RAISE EXCEPTION 'Orders are handed only to an active rider';
    END IF;
    NEW.created_tx := pg_current_xact_id();
    NEW.handed_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['change_settlement_id', 'change_returned_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['change_settlement_id', 'change_returned_at']) THEN
    RAISE EXCEPTION 'A rider slip keeps what was handed over';
  END IF;
  IF OLD.change_settlement_id IS NOT NULL THEN
    RAISE EXCEPTION 'A rider''s change is received back once';
  END IF;
  IF NEW.change_settlement_id IS NULL THEN
    IF NEW.change_returned_at IS NOT NULL THEN
      RAISE EXCEPTION 'A rider''s change is received back only in a rider receipt';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pos_rider_settlement t WHERE t.id = NEW.change_settlement_id AND t.rider_id = NEW.rider_id
                   AND t.settled_tx = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'A rider''s change comes back in a rider receipt of this transaction, for his own slip';
  END IF;
  NEW.change_returned_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_rider_slip_guard BEFORE INSERT OR UPDATE ON pos_rider_slip FOR EACH ROW EXECUTE FUNCTION pos_guard_rider_slip();
CREATE TRIGGER pos_rider_slip_no_delete BEFORE DELETE ON pos_rider_slip FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_rider_slip_no_truncate BEFORE TRUNCATE ON pos_rider_slip FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

CREATE FUNCTION pos_guard_rider_handover() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sl record;
  o record;
  minutes integer;
  st record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OUT' OR NEW.settlement_id IS NOT NULL OR NEW.settled_at IS NOT NULL THEN
      RAISE EXCEPTION 'A hand-over starts OUT';
    END IF;
    SELECT business_day_id, created_tx, handed_at INTO sl FROM pos_rider_slip WHERE id = NEW.slip_id;
    IF sl.created_tx IS DISTINCT FROM pg_current_xact_id() OR sl.business_day_id <> NEW.business_day_id THEN
      RAISE EXCEPTION 'A hand-over is written with its rider slip, in its transaction and day';
    END IF;
    SELECT order_type, business_day_id, kitchen_status, paid_at, items_total, delivery_charge, delivery_area_id INTO o
      FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
    IF o.order_type IS DISTINCT FROM 'DELIVERY' THEN
      RAISE EXCEPTION 'Only a delivery order is handed to a rider';
    END IF;
    IF o.business_day_id <> NEW.business_day_id THEN
      RAISE EXCEPTION 'An order is handed to a rider in its own business day';
    END IF;
    IF o.kitchen_status <> 'DONE' THEN
      RAISE EXCEPTION 'An order is marked Done (handed over) in the same transaction before it goes with a rider';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'An order waiting for a credit approval is not handed to a rider';
    END IF;
    IF NEW.delivery_area_id IS DISTINCT FROM o.delivery_area_id THEN
      RAISE EXCEPTION 'A hand-over takes its order''s delivery area';
    END IF;
    SELECT return_minutes INTO minutes FROM pos_delivery_area WHERE id = NEW.delivery_area_id;
    IF NEW.return_minutes <> minutes THEN
      RAISE EXCEPTION 'A hand-over takes its area''s return time of this moment (% minutes)', minutes;
    END IF;
    IF NEW.paid_before <> (o.paid_at IS NOT NULL) THEN
      RAISE EXCEPTION 'paid_before states whether the order is paid at hand-over';
    END IF;
    IF NOT NEW.paid_before THEN
      SELECT tax_mode, tax_rate, tax_label INTO st FROM pos_setting WHERE branch_id = NEW.branch_id FOR SHARE;
      IF NEW.subtotal <> o.items_total OR NEW.delivery_charge <> o.delivery_charge
         OR NEW.tax_mode IS DISTINCT FROM st.tax_mode OR NEW.tax_rate IS DISTINCT FROM st.tax_rate
         OR NEW.tax_label IS DISTINCT FROM st.tax_label THEN
        RAISE EXCEPTION 'A hand-over records its order''s bill of this moment (items, delivery charge, tax setting)';
      END IF;
    END IF;
    NEW.due_at := sl.handed_at + make_interval(mins => NEW.return_minutes);
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'settlement_id', 'settled_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'settlement_id', 'settled_at']) THEN
    RAISE EXCEPTION 'A hand-over keeps its rider, order and amount';
  END IF;
  IF OLD.status <> 'OUT' THEN
    RAISE EXCEPTION 'A settled hand-over never changes';
  END IF;
  IF NEW.status = 'OUT' THEN
    IF NEW.settled_at IS NOT NULL THEN
      RAISE EXCEPTION 'A hand-over is settled only by a rider receipt';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pos_rider_settlement t WHERE t.id = NEW.settlement_id AND t.rider_id = NEW.rider_id
                   AND t.settled_tx = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'A hand-over is settled by a rider receipt of this transaction, for its own rider';
  END IF;
  IF NOT NEW.paid_before AND NOT EXISTS (
       SELECT 1 FROM pos_bill b WHERE b.order_id = NEW.order_id AND b.rider_settlement_id = NEW.settlement_id
         AND b.total = NEW.amount_due AND b.paid_tx = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'A hand-over is settled with its order''s bill, written in the same rider receipt for the slip''s amount';
  END IF;
  NEW.settled_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_rider_handover_guard BEFORE INSERT OR UPDATE ON pos_rider_handover FOR EACH ROW EXECUTE FUNCTION pos_guard_rider_handover();
CREATE TRIGGER pos_rider_handover_no_delete BEFORE DELETE ON pos_rider_handover FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_rider_handover_no_truncate BEFORE TRUNCATE ON pos_rider_handover FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

CREATE FUNCTION pos_guard_rider_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
BEGIN
  SELECT status, cashier_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
  IF s.status IS DISTINCT FROM 'OPEN' OR s.cashier_id <> NEW.received_by THEN
    RAISE EXCEPTION 'A rider''s money is received by the cashier of an open shift, into that shift (R-61)';
  END IF;
  NEW.settled_tx := pg_current_xact_id();
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_rider_settlement_guard BEFORE INSERT ON pos_rider_settlement FOR EACH ROW EXECUTE FUNCTION pos_guard_rider_settlement();
CREATE TRIGGER pos_rider_settlement_immutable BEFORE UPDATE OR DELETE ON pos_rider_settlement FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_rider_settlement_no_truncate BEFORE TRUNCATE ON pos_rider_settlement FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- Bills (POS-3 pos_guard_bill runs first, unchanged): the delivery charge is
-- the order's; an order OUT with a rider is paid only by a rider receipt of
-- this transaction, for that rider, in the receipt's shift, for the slip's
-- amount (R-61); a rider receipt pays only orders OUT with its rider.
CREATE FUNCTION pos_guard_bill_rider() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  charge numeric(14,2);
  h record;
  t record;
BEGIN
  SELECT delivery_charge INTO charge FROM pos_order WHERE id = NEW.order_id;
  IF NEW.delivery_charge <> charge THEN
    RAISE EXCEPTION 'A bill carries its order''s delivery charge (%)', charge;
  END IF;
  SELECT rider_id, status, amount_due INTO h FROM pos_rider_handover WHERE order_id = NEW.order_id;
  IF h.status = 'OUT' THEN
    IF NEW.rider_settlement_id IS NULL THEN
      RAISE EXCEPTION 'This order is out with a rider: it is paid when his money is received (rider receipt, R-61)';
    END IF;
    SELECT rider_id, shift_id, settled_tx INTO t FROM pos_rider_settlement WHERE id = NEW.rider_settlement_id;
    IF t.rider_id IS DISTINCT FROM h.rider_id OR t.shift_id <> NEW.shift_id OR t.settled_tx <> pg_current_xact_id() THEN
      RAISE EXCEPTION 'A rider''s order is paid by a rider receipt of this transaction, for his own order, in the receipt''s shift';
    END IF;
    IF NEW.total <> h.amount_due THEN
      RAISE EXCEPTION 'A rider''s order is paid at the amount on his slip (%)', h.amount_due;
    END IF;
  ELSIF NEW.rider_settlement_id IS NOT NULL THEN
    RAISE EXCEPTION 'A rider receipt pays only orders out with that rider';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_bill_rider_guard BEFORE INSERT ON pos_bill FOR EACH ROW EXECUTE FUNCTION pos_guard_bill_rider();

-- A credit approval request is not made for an order out with a rider.
CREATE FUNCTION pos_guard_credit_request_rider() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_rider_handover WHERE order_id = NEW.order_id AND status = 'OUT') THEN
    RAISE EXCEPTION 'This order is out with a rider: it is paid when his money is received';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_credit_request_rider_guard BEFORE INSERT ON pos_credit_request FOR EACH ROW EXECUTE FUNCTION pos_guard_credit_request_rider();

-- 6. The cashier's account: RIDER_CHANGE (minus, the change given with a
-- slip, out of the giver's open shift; never more than the drawer) and
-- RIDER_CHANGE_BACK (plus, that change received back in a rider receipt,
-- into the receiving shift). One of each per slip at most.
ALTER TABLE pos_cash_entry
  ADD COLUMN rider_slip_id uuid,
  ADD COLUMN rider_settlement_id uuid,
  ADD CONSTRAINT pos_cash_entry_rider_slip FOREIGN KEY (rider_slip_id, branch_id) REFERENCES pos_rider_slip (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_cash_entry_rider_settlement FOREIGN KEY (rider_settlement_id, branch_id)
    REFERENCES pos_rider_settlement (id, branch_id) ON DELETE RESTRICT,
  DROP CONSTRAINT pos_cash_entry_kind_check,
  ADD CONSTRAINT pos_cash_entry_kind_check CHECK (kind IN ('FLOAT', 'SALE', 'COLLECTION', 'CASH_IN', 'CASH_OUT', 'RIDER_CHANGE', 'RIDER_CHANGE_BACK')),
  DROP CONSTRAINT pos_cash_entry_by_kind,
  ADD CONSTRAINT pos_cash_entry_by_kind CHECK ((kind = 'SALE') = (payment_id IS NOT NULL) AND (kind = 'COLLECTION') = (collection_id IS NOT NULL)
    AND (kind IN ('RIDER_CHANGE', 'RIDER_CHANGE_BACK')) = (rider_slip_id IS NOT NULL)
    AND (kind = 'RIDER_CHANGE_BACK') = (rider_settlement_id IS NOT NULL)
    AND CASE kind
    WHEN 'FLOAT' THEN amount >= 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'SALE' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'COLLECTION' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'CASH_IN' THEN amount > 0 AND reason IS NOT NULL AND request_key IS NOT NULL
    WHEN 'CASH_OUT' THEN amount < 0 AND reason IS NOT NULL AND request_key IS NOT NULL
    WHEN 'RIDER_CHANGE' THEN amount < 0 AND reason IS NULL AND request_key IS NULL
    ELSE amount > 0 AND reason IS NULL AND request_key IS NULL END);
CREATE UNIQUE INDEX pos_cash_entry_one_rider_change ON pos_cash_entry (rider_slip_id) WHERE kind = 'RIDER_CHANGE';
CREATE UNIQUE INDEX pos_cash_entry_one_rider_change_back ON pos_cash_entry (rider_slip_id) WHERE kind = 'RIDER_CHANGE_BACK';
CREATE INDEX pos_cash_entry_rider_settlement_idx ON pos_cash_entry (rider_settlement_id) WHERE rider_settlement_id IS NOT NULL;

-- Runs after POS-3's pos_cash_entry_guard (trigger names in order), which
-- locks the shift and checks it is OPEN and the writer is its cashier.
CREATE FUNCTION pos_guard_cash_entry_rider() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sl record;
  t record;
  drawer numeric(14,2);
BEGIN
  IF NEW.kind = 'RIDER_CHANGE' THEN
    SELECT shift_id, change_amount, created_tx INTO sl FROM pos_rider_slip WHERE id = NEW.rider_slip_id;
    IF sl.shift_id IS DISTINCT FROM NEW.shift_id OR sl.change_amount <> -NEW.amount OR sl.created_tx <> pg_current_xact_id() THEN
      RAISE EXCEPTION 'A RIDER_CHANGE entry is the change of a rider slip of this transaction, out of the slip''s shift';
    END IF;
    SELECT COALESCE(sum(amount), 0) INTO drawer FROM pos_cash_entry WHERE shift_id = NEW.shift_id;
    IF drawer + NEW.amount < 0 THEN
      RAISE EXCEPTION 'Change for a rider cannot be more than the cash in the drawer (%)', drawer;
    END IF;
  ELSIF NEW.kind = 'RIDER_CHANGE_BACK' THEN
    SELECT change_amount, change_settlement_id INTO sl FROM pos_rider_slip WHERE id = NEW.rider_slip_id;
    SELECT shift_id, settled_tx INTO t FROM pos_rider_settlement WHERE id = NEW.rider_settlement_id;
    IF sl.change_settlement_id IS DISTINCT FROM NEW.rider_settlement_id OR t.shift_id <> NEW.shift_id
       OR sl.change_amount <> NEW.amount OR t.settled_tx <> pg_current_xact_id() THEN
      RAISE EXCEPTION 'A RIDER_CHANGE_BACK entry is a slip''s change received back in a rider receipt of this transaction, into its shift';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_cash_entry_rider_guard BEFORE INSERT ON pos_cash_entry FOR EACH ROW EXECUTE FUNCTION pos_guard_cash_entry_rider();

-- 7. Checked at COMMIT (deferred):
--   slip: it hands over at least one order; its change left the giver's
--         drawer (RIDER_CHANGE of its amount in its shift);
--   rider receipt: it settles at least one order or one change; its totals
--         are the sums of what it settled; every bill it wrote belongs to an
--         order it settled; every change it took back is in the receiving
--         drawer; cash_total = its cash parts + the change.
CREATE FUNCTION pos_check_rider_slip_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pos_rider_handover h WHERE h.slip_id = NEW.id) THEN
    RAISE EXCEPTION 'Rider slip %: it hands over no order', NEW.slip_number;
  END IF;
  IF NEW.change_amount > 0 AND NOT EXISTS (
       SELECT 1 FROM pos_cash_entry e WHERE e.rider_slip_id = NEW.id AND e.kind = 'RIDER_CHANGE'
         AND e.amount = -NEW.change_amount AND e.shift_id = NEW.shift_id) THEN
    RAISE EXCEPTION 'Rider slip %: the change did not leave the giving cashier''s account', NEW.slip_number;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_rider_slip_state AFTER INSERT ON pos_rider_slip
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_rider_slip_state();

CREATE FUNCTION pos_check_rider_settlement_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  orders numeric(14,2);
  order_count integer;
  changes numeric(14,2);
  slip_count integer;
  cash numeric(14,2);
BEGIN
  SELECT COALESCE(sum(amount_due), 0), count(*) INTO orders, order_count FROM pos_rider_handover WHERE settlement_id = NEW.id;
  SELECT COALESCE(sum(change_amount), 0), count(*) INTO changes, slip_count FROM pos_rider_slip WHERE change_settlement_id = NEW.id;
  IF order_count + slip_count = 0 THEN
    RAISE EXCEPTION 'Rider receipt %: it settles no order and no change', NEW.receipt_number;
  END IF;
  IF orders <> NEW.orders_total OR changes <> NEW.change_total THEN
    RAISE EXCEPTION 'Rider receipt %: its totals (% + %) are not what it settled (% + %)',
      NEW.receipt_number, NEW.orders_total, NEW.change_total, orders, changes;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_bill b WHERE b.rider_settlement_id = NEW.id
             AND NOT EXISTS (SELECT 1 FROM pos_rider_handover h WHERE h.order_id = b.order_id AND h.settlement_id = NEW.id)) THEN
    RAISE EXCEPTION 'Rider receipt %: a bill it wrote is not for an order it settled', NEW.receipt_number;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_rider_slip sl WHERE sl.change_settlement_id = NEW.id
             AND NOT EXISTS (SELECT 1 FROM pos_cash_entry e WHERE e.rider_slip_id = sl.id AND e.kind = 'RIDER_CHANGE_BACK'
                               AND e.rider_settlement_id = NEW.id)) THEN
    RAISE EXCEPTION 'Rider receipt %: change taken back is not in the receiving cashier''s account', NEW.receipt_number;
  END IF;
  cash := changes + COALESCE((SELECT sum(p.amount) FROM pos_payment p JOIN pos_bill b ON b.id = p.bill_id
                              WHERE b.rider_settlement_id = NEW.id AND p.method_kind = 'CASH'), 0);
  IF cash <> NEW.cash_total THEN
    RAISE EXCEPTION 'Rider receipt %: cash total % is not its cash parts and change (%)', NEW.receipt_number, NEW.cash_total, cash;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_rider_settlement_state AFTER INSERT ON pos_rider_settlement
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_rider_settlement_state();

-- 8. Document numbers: RIDER_SLIP and RIDER_RECEIPT (per branch, from 1, no
-- gap). The POS-3 check function is re-created with the two new kinds.
ALTER TABLE pos_doc_counter DROP CONSTRAINT pos_doc_counter_doc_kind_check,
  ADD CONSTRAINT pos_doc_counter_doc_kind_check CHECK (doc_kind IN ('BILL', 'CREDIT_REQUEST', 'COLLECTION', 'RIDER_SLIP', 'RIDER_RECEIPT'));
CREATE OR REPLACE FUNCTION pos_check_doc_counter_used() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  used boolean;
BEGIN
  IF NEW.doc_kind = 'BILL' THEN
    used := EXISTS (SELECT 1 FROM pos_bill WHERE branch_id = NEW.branch_id AND bill_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'CREDIT_REQUEST' THEN
    used := EXISTS (SELECT 1 FROM pos_credit_request WHERE branch_id = NEW.branch_id AND request_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'COLLECTION' THEN
    used := EXISTS (SELECT 1 FROM pos_credit_collection WHERE branch_id = NEW.branch_id AND collection_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'RIDER_SLIP' THEN
    used := EXISTS (SELECT 1 FROM pos_rider_slip WHERE branch_id = NEW.branch_id AND slip_number = NEW.last_number);
  ELSE
    used := EXISTS (SELECT 1 FROM pos_rider_settlement WHERE branch_id = NEW.branch_id AND receipt_number = NEW.last_number);
  END IF;
  IF NOT used THEN
    RAISE EXCEPTION '% number % was drawn but no document has it', NEW.doc_kind, NEW.last_number;
  END IF;
  RETURN NULL;
END $$;

-- 9. Business day (Master DEFAULT 2026-12-12, replacing plan R-66 "carried
-- over"): not closed while an order of the day is OUT with a rider or a
-- rider's change of the day is not back. Runs after POS-2 / POS-3's guard.
CREATE FUNCTION pos_guard_business_day_riders() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'OPEN' AND NEW.status = 'CLOSED' THEN
    IF EXISTS (SELECT 1 FROM pos_rider_handover WHERE business_day_id = NEW.id AND status = 'OUT') THEN
      RAISE EXCEPTION 'A business day with orders still out with riders cannot be closed';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_rider_slip WHERE business_day_id = NEW.id AND change_amount > 0 AND change_settlement_id IS NULL) THEN
      RAISE EXCEPTION 'A business day with a rider''s change not yet returned cannot be closed';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_business_day_riders_guard BEFORE UPDATE OF status ON pos_business_day
FOR EACH ROW EXECUTE FUNCTION pos_guard_business_day_riders();

-- 10. The tax setting does not change while an unpaid bill is out with a
-- rider (his slip and the customer's copy show the total of that moment).
CREATE FUNCTION pos_guard_setting_riders() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.tax_mode, NEW.tax_rate, NEW.tax_label) IS DISTINCT FROM (OLD.tax_mode, OLD.tax_rate, OLD.tax_label)
     AND EXISTS (SELECT 1 FROM pos_rider_handover WHERE branch_id = NEW.branch_id AND status = 'OUT' AND NOT paid_before) THEN
    RAISE EXCEPTION 'The tax setting cannot change while unpaid bills are out with riders';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_setting_tax_riders_guard BEFORE UPDATE OF tax_mode, tax_rate, tax_label ON pos_setting
FOR EACH ROW EXECUTE FUNCTION pos_guard_setting_riders();

-- 11. Money audit: delivery areas, riders, slips (HANDOVER), rider receipts
-- (RECEIVE).
ALTER TABLE pos_money_audit
  DROP CONSTRAINT pos_money_audit_entity_type_check,
  ADD CONSTRAINT pos_money_audit_entity_type_check CHECK (entity_type IN ('SHIFT', 'BILL', 'CUSTOMER', 'PAYMENT_METHOD', 'CREDIT_REQUEST',
    'COLLECTION', 'DELIVERY_AREA', 'RIDER', 'RIDER_SLIP', 'RIDER_RECEIPT')),
  DROP CONSTRAINT pos_money_audit_action_check,
  ADD CONSTRAINT pos_money_audit_action_check CHECK (action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW', 'PAY', 'REPRINT', 'CREATE',
    'UPDATE', 'OPENING_BALANCE', 'REQUEST', 'APPROVE', 'REJECT', 'CANCEL', 'COLLECT', 'HANDOVER', 'RECEIVE')),
  DROP CONSTRAINT pos_money_audit_action,
  ADD CONSTRAINT pos_money_audit_action CHECK (CASE entity_type
    WHEN 'SHIFT' THEN action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW')
    WHEN 'BILL' THEN action IN ('PAY', 'REPRINT')
    WHEN 'CUSTOMER' THEN action IN ('CREATE', 'UPDATE', 'OPENING_BALANCE')
    WHEN 'CREDIT_REQUEST' THEN action IN ('REQUEST', 'APPROVE', 'REJECT', 'CANCEL')
    WHEN 'COLLECTION' THEN action = 'COLLECT'
    WHEN 'RIDER_SLIP' THEN action = 'HANDOVER'
    WHEN 'RIDER_RECEIPT' THEN action = 'RECEIVE'
    ELSE action IN ('CREATE', 'UPDATE') END);

-- 12. Notifications (P1a): the "rider late" INFO notification (PKQ-40) and its
-- resolve; entity type POS_RIDER_HANDOVER. No lock-screen token
-- (notification_action_token unchanged).
ALTER TABLE outbox_event DROP CONSTRAINT outbox_event_entity_type_check;
ALTER TABLE outbox_event ADD CONSTRAINT outbox_event_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST', 'POS_RIDER_HANDOVER'));
ALTER TABLE notification DROP CONSTRAINT notification_entity_type_check;
ALTER TABLE notification ADD CONSTRAINT notification_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST', 'POS_RIDER_HANDOVER'));
ALTER TABLE notification_action DROP CONSTRAINT notification_action_entity_type_check;
ALTER TABLE notification_action ADD CONSTRAINT notification_action_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST', 'POS_RIDER_HANDOVER'));

-- 13. Live data: POS_RIDER (one row per rider: what he owes now), view
-- permission pos.rider.view.
ALTER TABLE data_change DROP CONSTRAINT data_change_entity_type_check;
ALTER TABLE data_change ADD CONSTRAINT data_change_entity_type_check
  CHECK (entity_type IN ('TRANSFER', 'REQUISITION', 'COUNT', 'STOCK_POSITION', 'BULK', 'MENU', 'POS_ORDER', 'KDS_TICKET', 'POS_RIDER'));
ALTER TABLE data_change ADD CONSTRAINT data_change_pos_rider_permission
  CHECK (entity_type <> 'POS_RIDER' OR view_permission = 'pos.rider.view');

-- 14. Permissions (contract 4). Manager starts with every new code
-- (ADR-0015); Cashier with view, hand-over and receive (PKQ-39: the cashier
-- assigns the rider); Store Keeper, Kitchen and Station with none.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'pos.rider.view'), ('MANAGER', 'pos.rider.manage'), ('MANAGER', 'pos.delivery.handover'),
  ('MANAGER', 'pos.rider.receive'), ('MANAGER', 'pos.rider.alert'),
  ('CASHIER', 'pos.rider.view'), ('CASHIER', 'pos.delivery.handover'), ('CASHIER', 'pos.rider.receive')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once any POS-4 record exists: a delivery
-- area, rider, slip, hand-over, rider receipt, rider cash entry, rider
-- document number, money-audit row of a POS-4 kind, a "rider late"
-- notification, a POS_RIDER live row, or a per-user override of a POS-4
-- code. Otherwise it removes the POS-4 objects and seeds and restores every
-- POS-3 check and function exactly.
LOCK TABLE pos_setting, pos_business_day, pos_order, pos_bill, pos_cash_entry, pos_doc_counter, pos_money_audit, pos_credit_request,
  outbox_event, notification, notification_action, data_change, user_permission_override IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_rider_slip) OR EXISTS (SELECT 1 FROM pos_rider_handover) OR EXISTS (SELECT 1 FROM pos_rider_settlement)
     OR EXISTS (SELECT 1 FROM pos_cash_entry WHERE rider_slip_id IS NOT NULL OR rider_settlement_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_doc_counter WHERE doc_kind IN ('RIDER_SLIP', 'RIDER_RECEIPT')) THEN
    RAISE EXCEPTION 'Rollback of POS-4 refused: rider hand-overs or receipts exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_delivery_area) OR EXISTS (SELECT 1 FROM pos_rider)
     OR EXISTS (SELECT 1 FROM pos_order WHERE delivery_area_id IS NOT NULL OR delivery_charge <> 0)
     OR EXISTS (SELECT 1 FROM pos_bill WHERE delivery_charge <> 0 OR rider_settlement_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of POS-4 refused: delivery areas or riders exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_money_audit WHERE entity_type IN ('DELIVERY_AREA', 'RIDER', 'RIDER_SLIP', 'RIDER_RECEIPT')) THEN
    RAISE EXCEPTION 'Rollback of POS-4 refused: the money audit has POS-4 rows';
  END IF;
  IF EXISTS (SELECT 1 FROM outbox_event WHERE entity_type = 'POS_RIDER_HANDOVER')
     OR EXISTS (SELECT 1 FROM notification WHERE entity_type = 'POS_RIDER_HANDOVER')
     OR EXISTS (SELECT 1 FROM notification_action WHERE entity_type = 'POS_RIDER_HANDOVER')
     OR EXISTS (SELECT 1 FROM data_change WHERE entity_type = 'POS_RIDER') THEN
    RAISE EXCEPTION 'Rollback of POS-4 refused: rider notifications or live rows exist';
  END IF;
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('pos.rider.view', 'pos.rider.manage',
       'pos.delivery.handover', 'pos.rider.receive', 'pos.rider.alert')) THEN
    RAISE EXCEPTION 'Rollback of POS-4 refused: per-user overrides of POS-4 permissions exist; an Owner must remove them first';
  END IF;
END $$;

DELETE FROM role_permission WHERE permission_code IN ('pos.rider.view', 'pos.rider.manage', 'pos.delivery.handover',
  'pos.rider.receive', 'pos.rider.alert');

ALTER TABLE data_change DROP CONSTRAINT data_change_pos_rider_permission;
ALTER TABLE data_change DROP CONSTRAINT data_change_entity_type_check;
ALTER TABLE data_change ADD CONSTRAINT data_change_entity_type_check
  CHECK (entity_type IN ('TRANSFER', 'REQUISITION', 'COUNT', 'STOCK_POSITION', 'BULK', 'MENU', 'POS_ORDER', 'KDS_TICKET'));
ALTER TABLE notification_action DROP CONSTRAINT notification_action_entity_type_check;
ALTER TABLE notification_action ADD CONSTRAINT notification_action_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST'));
ALTER TABLE notification DROP CONSTRAINT notification_entity_type_check;
ALTER TABLE notification ADD CONSTRAINT notification_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST'));
ALTER TABLE outbox_event DROP CONSTRAINT outbox_event_entity_type_check;
ALTER TABLE outbox_event ADD CONSTRAINT outbox_event_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST'));

ALTER TABLE pos_money_audit
  DROP CONSTRAINT pos_money_audit_action,
  ADD CONSTRAINT pos_money_audit_action CHECK (CASE entity_type
    WHEN 'SHIFT' THEN action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW')
    WHEN 'BILL' THEN action IN ('PAY', 'REPRINT')
    WHEN 'CUSTOMER' THEN action IN ('CREATE', 'UPDATE', 'OPENING_BALANCE')
    WHEN 'CREDIT_REQUEST' THEN action IN ('REQUEST', 'APPROVE', 'REJECT', 'CANCEL')
    WHEN 'COLLECTION' THEN action = 'COLLECT'
    ELSE action IN ('CREATE', 'UPDATE') END),
  DROP CONSTRAINT pos_money_audit_action_check,
  ADD CONSTRAINT pos_money_audit_action_check CHECK (action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW', 'PAY', 'REPRINT', 'CREATE',
    'UPDATE', 'OPENING_BALANCE', 'REQUEST', 'APPROVE', 'REJECT', 'CANCEL', 'COLLECT')),
  DROP CONSTRAINT pos_money_audit_entity_type_check,
  ADD CONSTRAINT pos_money_audit_entity_type_check CHECK (entity_type IN ('SHIFT', 'BILL', 'CUSTOMER', 'PAYMENT_METHOD', 'CREDIT_REQUEST',
    'COLLECTION'));

DROP TRIGGER pos_setting_tax_riders_guard ON pos_setting;
DROP FUNCTION pos_guard_setting_riders();
DROP TRIGGER pos_business_day_riders_guard ON pos_business_day;
DROP FUNCTION pos_guard_business_day_riders();

CREATE OR REPLACE FUNCTION pos_check_doc_counter_used() RETURNS trigger LANGUAGE plpgsql AS $$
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
ALTER TABLE pos_doc_counter DROP CONSTRAINT pos_doc_counter_doc_kind_check,
  ADD CONSTRAINT pos_doc_counter_doc_kind_check CHECK (doc_kind IN ('BILL', 'CREDIT_REQUEST', 'COLLECTION'));

DROP TRIGGER pos_cash_entry_rider_guard ON pos_cash_entry;
DROP FUNCTION pos_guard_cash_entry_rider();
DROP INDEX pos_cash_entry_rider_settlement_idx;
DROP INDEX pos_cash_entry_one_rider_change_back;
DROP INDEX pos_cash_entry_one_rider_change;
ALTER TABLE pos_cash_entry
  DROP CONSTRAINT pos_cash_entry_by_kind,
  ADD CONSTRAINT pos_cash_entry_by_kind CHECK ((kind = 'SALE') = (payment_id IS NOT NULL) AND (kind = 'COLLECTION') = (collection_id IS NOT NULL)
    AND CASE kind
    WHEN 'FLOAT' THEN amount >= 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'SALE' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'COLLECTION' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'CASH_IN' THEN amount > 0 AND reason IS NOT NULL AND request_key IS NOT NULL
    ELSE amount < 0 AND reason IS NOT NULL AND request_key IS NOT NULL END),
  DROP CONSTRAINT pos_cash_entry_kind_check,
  ADD CONSTRAINT pos_cash_entry_kind_check CHECK (kind IN ('FLOAT', 'SALE', 'COLLECTION', 'CASH_IN', 'CASH_OUT')),
  DROP CONSTRAINT pos_cash_entry_rider_settlement,
  DROP CONSTRAINT pos_cash_entry_rider_slip,
  DROP COLUMN rider_settlement_id,
  DROP COLUMN rider_slip_id;

DROP TRIGGER pos_credit_request_rider_guard ON pos_credit_request;
DROP FUNCTION pos_guard_credit_request_rider();
DROP TRIGGER pos_bill_rider_guard ON pos_bill;
DROP FUNCTION pos_guard_bill_rider();
DROP INDEX pos_bill_rider_settlement_idx;
ALTER TABLE pos_bill
  DROP CONSTRAINT pos_bill_rider_settlement,
  DROP CONSTRAINT pos_bill_total,
  DROP CONSTRAINT pos_bill_tax,
  ADD CONSTRAINT pos_bill_tax CHECK (tax_amount = pos_bill_tax(subtotal - discount_total, tax_mode, tax_rate)),
  ADD CONSTRAINT pos_bill_total CHECK (total = subtotal - discount_total + CASE WHEN tax_mode = 'EXCLUSIVE' THEN tax_amount ELSE 0 END),
  DROP COLUMN rider_settlement_id,
  DROP COLUMN delivery_charge;

DROP TABLE pos_rider_handover;
DROP TABLE pos_rider_slip;
DROP TABLE pos_rider_settlement;
DROP FUNCTION pos_check_rider_settlement_state();
DROP FUNCTION pos_check_rider_slip_state();
DROP FUNCTION pos_guard_rider_settlement();
DROP FUNCTION pos_guard_rider_handover();
DROP FUNCTION pos_guard_rider_slip();

DROP TRIGGER pos_order_delivery_guard ON pos_order;
DROP FUNCTION pos_guard_order_delivery();
ALTER TABLE pos_order
  DROP CONSTRAINT pos_order_delivery_fields,
  DROP CONSTRAINT pos_order_delivery_area,
  DROP COLUMN delivery_charge,
  DROP COLUMN delivery_area_id;

DROP TABLE pos_rider;
DROP FUNCTION pos_guard_rider();
DROP TABLE pos_delivery_area;
```

Notes for the backend agent:

- The trigger messages are a backstop. The service checks every rule first and answers the codes of 6.12; a trigger message reaching a client is a bug (500), except a lost race on a unique index, mapped by constraint name: `pos_delivery_area_name_key_unique` → `409 DUPLICATE_DELIVERY_AREA_NAME`, `pos_rider_name_key_unique` → `409 DUPLICATE_RIDER_NAME`, `pos_rider_handover_one_per_order` → `409 ALREADY_HANDED_OVER` (re-read the hand-over), `pos_bill_one_per_order` inside a receipt → `409 HANDOVER_NOT_OUT`, `pos_rider_slip_request_unique` / `pos_rider_settlement_request_unique` → read the stored row and replay (6.1).
- `mapRiderRace` [technical] maps the guard messages of a race the service's own checks could not see (the tax setting changed between the read and the `FOR SHARE`, a rider switched off, the day closing, the drawer emptied by a concurrent cash out): "The tax setting cannot change …" / "records its order's bill of this moment" → `409 BILL_TOTAL_CHANGED`; "only to an active rider" → `409 RIDER_INACTIVE`; "only in the OPEN business day" → `409 NO_OPEN_DAY`; "Change for a rider cannot be more than the cash in the drawer" → `409 CHANGE_EXCEEDS_DRAWER`; "out with a rider" in pay later → `409 ORDER_WITH_RIDER`. Anything else is a 500.
- Stamped by triggers (no grant): `created_at`, `updated_at` (areas through POS-3's `pos_guard_money_master`, riders through `pos_guard_rider`), `handed_at`, `created_tx`, `due_at`, `settled_at`, `change_returned_at`, `settled_tx`. Read them back with `RETURNING` (`due_at` is needed for the alert, 9.2).
- **Write order inside one transaction** (the guards depend on it). Hand-over: slip → per order (id order): POS-2 Done (lines / tickets Ready, order DONE, order audit) → hand-over row → then the RIDER_CHANGE cash entry → audit → outbox (per hand-over) → live. Receipt: settlement → per hand-over (order id order): bill → payment → SALE entry (cash) → `paid_at` (POS-3 `writeBill`, with `riderSettlementId`) → hand-over SETTLED → outbox resolve → then per slip: `change_settlement_id` → RIDER_CHANGE_BACK entry → audit → live.
- The deferred checks (`pos_rider_slip_state`, `pos_rider_settlement_state`) run at COMMIT; a refusal there rolls everything back, including the order Done of the hand-over.

### 2.3 Runtime grants — append to `backend/scripts/runtime-grants.sql`

```sql
-- POS-4 (migration 202612150010_pos_riders_delivery, docs/engineering/pos-4-contract.md 2.3).
-- Insert the columns the service sets; update only what the guards allow to
-- change. Stamped by triggers (no grant): created_at, updated_at, handed_at,
-- created_tx, due_at, settled_at, change_returned_at, settled_tx. No DELETE or TRUNCATE.
GRANT SELECT ON pos_delivery_area, pos_rider, pos_rider_slip, pos_rider_handover, pos_rider_settlement TO :"runtime_role";
GRANT INSERT (id, branch_id, name, name_ur, delivery_charge, return_minutes, sort_order, active, created_by),
  UPDATE (name, name_ur, delivery_charge, return_minutes, sort_order, active, updated_by) ON pos_delivery_area TO :"runtime_role";
GRANT INSERT (id, branch_id, name, phone, note, active, created_by),
  UPDATE (name, phone, note, active, updated_by, live_version) ON pos_rider TO :"runtime_role";
GRANT INSERT (id, branch_id, slip_number, business_day_id, rider_id, handed_by, shift_id, change_amount, request_key, request_hash),
  UPDATE (change_settlement_id) ON pos_rider_slip TO :"runtime_role";
GRANT INSERT (id, branch_id, slip_id, rider_id, order_id, business_day_id, delivery_area_id, return_minutes, paid_before, subtotal,
  delivery_charge, tax_mode, tax_rate, tax_label, tax_amount, amount_due),
  UPDATE (status, settlement_id) ON pos_rider_handover TO :"runtime_role";
GRANT INSERT (id, branch_id, receipt_number, rider_id, shift_id, received_by, orders_total, change_total, cash_total, note,
  request_key, request_hash) ON pos_rider_settlement TO :"runtime_role";
-- Orders: the delivery area and charge are set once, at insert.
GRANT INSERT (delivery_area_id, delivery_charge) ON pos_order TO :"runtime_role";
GRANT INSERT (delivery_charge, rider_settlement_id) ON pos_bill TO :"runtime_role";
GRANT INSERT (rider_slip_id, rider_settlement_id) ON pos_cash_entry TO :"runtime_role";
```

Without these grants every POS-4 write fails with a permission error. The outbox, notification and `data_change` tables keep their grants (the runtime role already inserts `outbox_event` with any column, including `next_attempt_at`).

### 2.4 Lock order and write order (one order everywhere; no deadlock between actions)

**Lock order** (extends POS-3 2.4: shift → business day → order counter → order → tickets → credit request → customer → document counter):
**shift → business day → order counter → rider → order → tickets → rider hand-over → rider slip → credit request → customer → POS setting (`FOR SHARE`) → document counter.** An action takes only the locks it needs, always in this order; several rows of one kind are locked in id order. Document counter rows: a receipt draws **RIDER_RECEIPT before BILL**; a hand-over draws RIDER_SLIP only. No other action locks a rider after an order: pay later, add items and Done read the hand-over **after** locking the order (every write of a hand-over locks its order first), so they need no rider lock.

| Action | Transaction steps (in this order) |
|---|---|
| **Hand-over** (6.6, 7) | (1) advisory lock `pos-rider-handover:<branch>:<user>:<key>`, read `pos_rider_slip` by (branch, `handed_by`, `request_key`): same hash → replay (7.3), other hash → `409 IDEMPOTENCY_CONFLICT`; (2) plain reads: rider and orders of the branch (`404 POS_RIDER_NOT_FOUND` / `POS_ORDER_NOT_FOUND`); (3) change > 0: lock the caller's OPEN shift `FOR UPDATE` (`409 NO_OPEN_SHIFT`); (4) the OPEN day `FOR SHARE` (`409 NO_OPEN_DAY`); (5) the rider `FOR UPDATE` (`409 RIDER_INACTIVE`); (6) the orders `FOR UPDATE` in id order: DELIVERY (`409 NOT_A_DELIVERY_ORDER`), the OPEN day (`409 ORDER_DAY_CLOSED`), no hand-over (`409 ALREADY_HANDED_OVER`), no PENDING credit request (`409 CREDIT_APPROVAL_PENDING`); (7) their tickets `FOR UPDATE` (POS-2 Done): not Ready without `confirm_not_ready` → `409 ORDER_NOT_READY` with every order's open tickets; (8) `pos_setting` `FOR SHARE`; compute each unpaid order's bill (5.1); (9) change: drawer = Σ the shift's entries; change > drawer → `409 CHANGE_EXCEEDS_DRAWER` (`expected_cash`); (10) draw RIDER_SLIP; insert the slip; per order: POS-2 Done write (only when not yet Done; audit ORDER / DONE with `via: 'RIDER_HANDOVER'`), hand-over row (`RETURNING due_at`), outbox `pos.rider_overdue` with `notBefore = due_at` (9.2); RIDER_CHANGE entry; audit RIDER_SLIP / HANDOVER; (11) live: POS_ORDER rows, KDS_TICKET cards of the Done orders, POS_RIDER row — **last**; COMMIT |
| **Rider receipt** (6.7, 8) | (1) advisory lock `pos-rider-receipt:<branch>:<user>:<key>`, read `pos_rider_settlement` by (branch, `received_by`, `request_key`): replay / `409 IDEMPOTENCY_CONFLICT`; (2) plain reads: rider, hand-overs, slips of the branch (`404`); (3) lock the caller's OPEN shift `FOR UPDATE` (`409 NO_OPEN_SHIFT`); (4) the rider `FOR UPDATE`; (5) the hand-overs' orders `FOR UPDATE` in id order; (6) the hand-overs `FOR UPDATE` in id order: this rider (`409 HANDOVER_OTHER_RIDER`), OUT (`409 HANDOVER_NOT_OUT` with who received it, where and when); (7) the slips `FOR UPDATE` in id order: this rider, change > 0 and not back (`409 CHANGE_NOT_OUT`); (8) the methods (no lock): active (`409 PAYMENT_METHOD_INACTIVE`), CASH / CARD / ONLINE only (`400`), reference when required (`409 REFERENCE_REQUIRED`); totals; ≠ `expected_total` → `409 RIDER_TOTAL_CHANGED` (with the current `RiderOutstanding`); (9) draw RIDER_RECEIPT; insert the settlement; per hand-over in order-id order: `writeBill` (draws BILL; bill with `rider_settlement_id`, the hand-over's figures and tax snapshot; one part; SALE entry for cash; `paid_at`; audit BILL / PAY), hand-over → SETTLED, outbox `pos.rider_overdue_resolved`; per slip: `change_settlement_id`, RIDER_CHANGE_BACK entry; audit RIDER_RECEIPT / RECEIVE; (10) live: POS_ORDER rows, POS_RIDER row — **last**; COMMIT |
| **Pay later / Pay & Send / credit request** (POS-3, extended) | after locking the order (POS-3 step 3): an OUT hand-over → `409 ORDER_WITH_RIDER` (`rider_name`, `handover_id`) |
| **Order create / Pay & Send** (POS-2 / POS-3, extended) | inside `createOrderInTransaction`, before the order insert (no extra lock): DELIVERY → read the area (branch, active: `404 DELIVERY_AREA_NOT_FOUND` / `409 DELIVERY_AREA_INACTIVE`), its charge ≠ the body's `expected_delivery_charge` → `409 DELIVERY_CHARGE_CHANGED` (`delivery_area`); insert the order with `delivery_area_id`, `delivery_charge` |
| **Bill settings** (POS-3 6.9, extended) | lock `pos_setting` `FOR UPDATE`; the tax changes and an unpaid hand-over is OUT → `409 TAX_LOCKED_RIDERS_OUT` (`count`) |
| **Rider / area create, edit** | (edit) lock the row; write; audit RIDER / DELIVERY_AREA CREATE or UPDATE; a rider edit publishes its POS_RIDER row |
| **Day close** (POS-3 6.11, extended) | lock the day; blockers (10.2) → `409`; close |
| **Done of a delivery order** (POS-2 6.7) | unchanged; a delivery order Done without a rider (the customer fetched it) is not on any rider |

### 2.5 Indexes and expected sizes

Expected [technical estimate]: ≤ 30 delivery areas, ≤ 30 riders, ≤ 400 delivery orders a day, ≤ 150 slips a day (1 – 4 orders each), ≤ 40 hand-overs OUT at once, ≤ 300 rider receipts a day. Indexes in the migration: OUT hand-overs by rider (`(rider_id, due_at, id) WHERE status = 'OUT'`: the outstanding of one rider, the receive dialog, the POS_RIDER row), by branch (the outstanding list, the tax lock), by day (the day close); change not back by rider and by day (partial); hand-overs by day (history list), slip, settlement; slips by day and shift; receipts by rider, shift and branch; bills and cash entries by receipt (partial). All the hot reads touch only OUT rows (2.6: the six-rider outstanding statement 0.28 ms with 1 900 hand-overs in the table).

### 2.6 What was run on PostgreSQL (2026-12-12)

Throwaway databases `pos4arch_*` built from all 30 repo migrations at ab573cf plus 2.2, the runtime role with `runtime-grants.sql` + 2.3; an owner-run fixture (users, counters, one Pizza item at 850, payment methods Cash / Card / Credit / JazzCash) and helper functions run **as the runtime role** that write exactly what the service will write (order + ticket + line; POS-2 Done; POS-3 bill / payment / SALE / `paid_at`; slip, hand-overs, RIDER_CHANGE; receipt, bills, SALE, SETTLED, change back). All dropped afterwards.

- **Happy path (runtime role).** Day; areas Gulberg (150, 45 min, Urdu name), DHA (200, 60), Model Town (0, 30); riders Imran, Bilal; shifts POS 1 (float 5 000) and POS 2 (2 000). Orders D1 Gulberg 2 × 850 → 1 700 + 150, D2 DHA 850 + 200, D3 Model Town 850 + 0 **paid before** in cash at POS 1, T1 takeaway. **Slip 1** to Imran with D1, D2, D3 and **change 1 000** from POS 1: the three orders Done, hand-overs 1 850 / 1 050 / 0 (`paid_before`), `due_at` = slip time + 45 / 60 / 30 min; POS 1 drawer 5 000 + 850 − 1 000 = **4 850**; Imran owes **3 900** (1 850 + 1 050 + 0 + 1 000). Three `pos.rider_overdue` events scheduled at the due times (not yet due). **Receipt 1 at POS 2 by cashier 2:** D1 cash + D3 (nothing due) + the change → orders 1 850, change 1 000, cash 2 850; POS 2 drawer 2 000 + 1 850 + 1 000 = **4 850**, POS 1 unchanged; Imran owes 1 050; D1's bill is in cashier 2's shift at POS 2, the order's counter stays POS 1 (R-64), total 1 850 with delivery 150. **Receipt 2 at POS 1:** D2 paid by the customer through JazzCash (reference) → cash 0, drawer unchanged; Imran owes 0. **Tax switched on** (exclusive 16 %) with nobody out (allowed); D4 DHA 850 + 200 → tax 168, **1 218**; handed to Bilal by the **Manager without a shift and without change**; DHA's charge and time then changed to 250 / 90: D4 keeps 200 and 60; received at POS 2 → bill 850 + 200 + 168 = 1 218. D5 paid by card before hand-over, handed to Bilal (nothing due), received at POS 1 (receipt 0 / 0 / 0). T1 paid; shifts closed; **day closed**. Numbers: BILL 6, RIDER_SLIP 3, RIDER_RECEIPT 4; expected cash POS 1 **5 836** (5 000 + 850 − 1 000 + 986), POS 2 **6 068** (2 000 + 1 850 + 1 000 + 1 218).
- **89 refusals and 11 controls**, each refused for the intended reason (message, CHECK, unique index or missing grant checked one by one): areas (name clash by case, return 4 / 721 minutes, negative charge, runtime delete, owner delete / truncate, creator changed; control: charge and time edited); riders (name clash, bad phone, owner delete, live version down, bump with another change, inserted at version 3, runtime / owner creator change); orders (delivery without area, with an inactive area, a charge other than the area's, takeaway with an area, takeaway with a charge, area or charge changed afterwards by the owner, runtime change of the charge; control: delivery with area); slips and hand-overs (slip without an order, change without a shift, the shift of another cashier, change not out of the drawer, a RIDER_CHANGE of another amount or into another shift, change beyond the drawer (500 left, 600 asked), an inactive rider, a takeaway, an order not Done, an order already with a rider, an amount not the bill, a subtotal not the order's, a tax the setting does not have, another return time, another area, `paid_before` for an unpaid order, an order waiting for a credit approval, another rider than the slip's, a hand-over on an earlier slip, inserted SETTLED, a slip inserted with its change back, change from a closed shift, runtime writing `handed_at`; controls: a hand-over, change exactly the drawer); hand-over updates (settled without a receipt, by another rider's receipt, without its bill, set back OUT after settling, owner change of the amount, runtime change of the amount / `due_at`, owner delete); bills (pay later of an order out with a rider, a receipt paying an order not out, another rider's receipt, the bill in another shift than the receipt's, a bill without the order's delivery charge, a credit request for an order out; controls: the receipt, a paid order handed over with nothing due); receipts (nothing settled, a closed shift, another cashier's shift, totals wrong, cash total wrong, cash above orders + change, change back not in the drawer, change back twice, change back in another rider's receipt, RIDER_CHANGE_BACK of another amount or into another shift, owner update, same request key twice, a receipt's bill whose hand-over stays OUT, runtime change of a slip's change / update of a receipt / delete of a slip, owner change of a slip's change); tax (switched on while a bill is out; controls: receipt text changed while out, tax on after the rider paid); document numbers (RIDER_SLIP and RIDER_RECEIPT drawn and not used); audit (RIDER_SLIP / RECEIVE; control RIDER_RECEIPT / RECEIVE); live (POS_RIDER with another permission; control); notifications (an unknown entity type; control: an alert scheduled 45 minutes ahead); cash entries (RIDER_CHANGE with a reason, RIDER_CHANGE_BACK without a receipt, a second RIDER_CHANGE for a slip).
- **Day close, in sequence:** a paid order out with Bilal (change 200 given from a shift that was then closed) → close refused "orders still out with riders"; the order received → refused "a rider's change not yet returned"; the change received in a new shift → closed; a hand-over after the close → refused "only in the OPEN business day".
- **Races, two real sessions** (A holds its transaction 2 s, B starts 0.5 s later): **r1** two POS receive the same order and change at once → B waits on the rider and is refused (bill guard "already paid"); one bill, one receipt, Imran owes 0, the money only in A's drawer. **r1b** the same with B **not** taking the rider lock (a service bug) → B waits on the order and is refused by the bill guard; one bill. **r2** one order handed to two riders at once → B refused by `pos_rider_handover_one_per_order`; one hand-over. **r3a** day close while a hand-over is being written → the close waits and is refused (rider out); **r3b** hand-over while the day is being closed → waits, refused (day not OPEN). **r4a** tax switched on while a hand-over is being written → waits, refused (riders out); **r4b** a hand-over while the tax is being switched on → waits and **takes the new tax** (1 160 = 1 000 + 160). **r5a** pay later of an order while it is being handed over → waits, refused ("out with a rider"); **r5b** a hand-over while the order is being paid → waits and is written **paid before, nothing due**. **r6** two receipts of one slip's change → B refused ("received back once"); one RIDER_CHANGE_BACK. **r7** a cash out of 500 while change of 600 is being given from a 700 drawer → B refused (drawer 100). **r8** two cashiers hand different orders to the same rider → both succeed (B waits on the rider), slips 2 and 3, Imran owes 2 600.
- **Contiguity:** three cashiers in parallel, 10 cycles each (order → hand-over with change 10 → receipt with the change): RIDER_SLIP 1 … 31, RIDER_RECEIPT 1 … 30, BILL 1 … 31, each contiguous without duplicates. (A first run with one shift's float 0 had that writer's every change correctly refused by the drawer rule.)
- **Upgrade:** POS-3 only, a closed day with a DELIVERY order paid with tax 16 % (986); POS-4 Up applied: the order keeps no area and charge 0, the bill delivery 0 and total 986, every `pos_bill` CHECK valid.
- **Down / Up:** on a database without POS-4 data, Down restores a schema **identical** to the one before Up (`pg_dump -s -x`, ignoring the `\restrict` lines) and the same **86** `role_permission` rows (94 with POS-4); Up applies again; Down refuses (and changes nothing) with hand-overs ("rider hand-overs or receipts exist"), with only an area or a rider ("delivery areas or riders exist"), and with a per-user override of `pos.rider.alert`.
- **POS_ORDER size** with `rider_id` and `payment_state` (11.1), every text at its maximum in 3-byte characters: a DELIVERY row (customer name 60, counter name 40, no table) **939 bytes**, a DINE_IN row (table 40, no customer, `rider_id` null) **849 bytes** ≤ 1 024 (a row with both names cannot exist: `pos_order_type_fields`).
- **Speed (database part, one session, localhost, no network; 1 900 delivery orders, 1 900 hand-overs, 1 870 bills in the day):** hand-over of 10 orders on one slip (Done + 10 hand-overs) p50 **8.0 ms** / p95 **11.2 ms**; a receipt of 10 orders (10 bills, payments, SALE entries, SETTLED) p50 **13.0 ms** / p95 **16.7 ms** (40 runs each); the outstanding statement for all riders **0.28 ms**; one rider's OUT orders with their order fields **0.21 ms**; the day-close rider check **0.08 ms** (index-only); the notification worker's claim with 60 scheduled alerts and 20 000 processed events **0.036 ms** (the existing pending-order index).

---

## 3. Rules and where each is enforced

| # | Rule | Source | API (clean error) | Database backstop |
|---|---|---|---|---|
| 3.1 | A delivery order names an active delivery area; the area's charge of that moment goes on the order and its bill as a separate line; neither changes afterwards | PKQ-09b; DEFAULT | `400 VALIDATION_ERROR`, `409 DELIVERY_AREA_INACTIVE`, `DELIVERY_CHARGE_CHANGED` | `pos_order_delivery_guard`, `pos_order_delivery_fields`, `pos_bill_rider_guard` (charge = order's), `pos_bill_tax` / `pos_bill_total` |
| 3.2 | Areas and riders are kept by Owner / Manager; never deleted | PKQ-39; DEFAULT | `403` without `pos.rider.manage` | no-delete triggers; masters' guards |
| 3.3 | Only a DELIVERY order of the OPEN day, without a pending credit request, is handed to an **active** rider; the hand-over marks it Done (PKQ-31 confirmation when not Ready); one hand-over per order, ever | R-60, PKQ-31, PKQ-39; DEFAULT | `409 NOT_A_DELIVERY_ORDER`, `ORDER_DAY_CLOSED`, `CREDIT_APPROVAL_PENDING`, `RIDER_INACTIVE`, `ORDER_NOT_READY`, `ALREADY_HANDED_OVER` | slip and hand-over guards; `pos_rider_handover_one_per_order`; POS-2 "a Done order cannot change" (no items after hand-over) |
| 3.4 | The hand-over records the bill of that moment; the rider collects that amount; a paid order goes with nothing due | R-60; plan acceptance 6 | — | `pos_rider_handover_bill`, hand-over guard (items, charge, tax setting `FOR SHARE`) |
| 3.5 | Change for the rider comes out of the **giving** cashier's own open shift, never more than the drawer, and is added to the rider's outstanding | PKQ-09a | `409 NO_OPEN_SHIFT`, `CHANGE_EXCEEDS_DRAWER` | `pos_rider_slip_change`, slip guard (own open shift), cash-entry guard (amount, drawer), deferred slip check |
| 3.6 | Rider outstanding = Σ his OUT hand-overs + his change not back; never stored | plan; task | 6.5 reads | no column exists; partial indexes |
| 3.7 | The rider pays at **any** POS; the money goes into the **receiving** cashier's own open shift; the sale stays with the order's counter | R-61, R-64 | `409 NO_OPEN_SHIFT` | settlement guard (shift OPEN, cashier = receiver); POS-3 bill guard (bill in the shift of its cashier); `pos_bill_rider_guard` (bill shift = receipt shift) |
| 3.8 | An order OUT with a rider is paid **only** through his rider receipt, for the slip's amount; a receipt pays only his OUT orders; each hand-over is settled once | R-61, R-65; task | `409 ORDER_WITH_RIDER`, `HANDOVER_NOT_OUT`, `HANDOVER_OTHER_RIDER` | `pos_bill_rider_guard`, hand-over guard (OUT → SETTLED once, bill of this receipt), `pos_credit_request_rider_guard`, `pos_bill_one_per_order` |
| 3.9 | Whole orders only (one or many); an unpaid order stays on him | R-65 DEFAULT | the receipt names hand-overs, never amounts | `pos_rider_settlement_state` (totals = what it settled) |
| 3.10 | The change comes back once, on a receipt of the same rider (by default together with his bills) into the receiving shift | PKQ-09a; DEFAULT (PKQ-42) | `409 CHANGE_NOT_OUT` | slip guard, cash-entry guard, deferred receipt check |
| 3.11 | Sums enforced at commit: receipt totals and cash total; slip has orders and its change entry; drawn numbers used | task | — | `pos_rider_settlement_state`, `pos_rider_slip_state`, `pos_doc_counter_used` |
| 3.12 | Retried saves happen once (hand-over, receipt) | C.0.5 | `Idempotency-Key` | `pos_rider_slip_request_unique`, `pos_rider_settlement_request_unique` |
| 3.13 | A hand-over still OUT after its area's return time alerts Owner / Manager once | PKQ-40; DEFAULT | 9 | outbox event scheduled at `due_at`; resolved by the receipt |
| 3.14 | No day close while a hand-over is OUT or change is not back | Master DEFAULT (R-66 changed) | `409 DAY_HAS_RIDERS_OUT` | `pos_business_day_riders_guard` |
| 3.15 | The tax setting does not change while an unpaid bill is out with a rider | DEFAULT | `409 TAX_LOCKED_RIDERS_OUT` | `pos_setting_tax_riders_guard` |
| 3.16 | Nothing is deleted; corrections are new rows (POS-5) | R-06 | no DELETE route | triggers |
| 3.17 | No money on a department screen; KDS_TICKET unchanged; POS_ORDER carries only `payment_state` and `rider_id` | R-24, R-112 | 11 | KDS shapes unchanged |

---

## 4. Roles and permissions

### 4.1 Codes (new)

| Code | Group | Label (catalog text) | Requires | Owner-only | Starting roles |
|---|---|---|---|---|---|
| `pos.rider.view` | Riders and delivery | See riders, what each owes and their hand-overs | `pos.order.view` | No | Owner, Manager, Cashier |
| `pos.rider.manage` | Riders and delivery | Riders list and delivery areas (charge and return time) | `pos.rider.view` | No | Owner, Manager (**PKQ-39 CONFIRMED** for the list; areas DEFAULT) |
| `pos.delivery.handover` | Riders and delivery | Hand delivery orders to a rider (and give him change from my shift) | `pos.rider.view`, `pos.order.done` | No | Owner, Manager, Cashier (**PKQ-39 CONFIRMED**: the cashier assigns) |
| `pos.rider.receive` | Riders and delivery | Receive a rider's money for his orders (into my own shift) | `pos.rider.view`, `pos.payment.take` | No | Owner, Manager, Cashier (R-61) |
| `pos.rider.alert` | Riders and delivery | Get the "rider late" notification | `pos.rider.view` | No | Owner, Manager (PKQ-40 DEFAULT) |

- Manager starts with every new code (ADR-0015); Store Keeper, Kitchen and Station with none; a STATION can never hold any (only `kds.*`).
- Registered in `backend/src/identity/domain/permissions.ts`: the `REQUIRES` rows above; `PERMISSION_CATALOG` group "Riders and delivery" after "Customers and credit"; `CASHIER_STARTING_CODES` += `pos.rider.view`, `pos.delivery.handover`, `pos.rider.receive`. Migration seed 2.2 part 14. Tests: `tests/unit/permissions.test.ts` (Manager seed of all migrations = `GRANTABLE_CODES`; Cashier seed = starting codes); `frontend/src/test/permissions.ts`. Regenerate `docs/reference/PERMISSIONS.md`, `ERROR-CODES.md`, `DATABASE.md`.
- `pos.rider.alert` is **not** an approver code (`APPROVER_CODES` unchanged): the alert is INFO, no approval phone, no lock-screen action.

### 4.2 Who may do what (one table for QA)

| Action | Permission (+ rule) |
|---|---|
| pick a delivery area on an order (Send, Pay & Send) | `pos.order.create` (POS-2) |
| list areas (start data, cart picker) | `pos.order.view` |
| add / edit areas and riders | `pos.rider.manage` |
| see riders, outstanding, slips, receipts, hand-over history; reprint a slip or a receipt | `pos.rider.view` |
| hand over (incl. Done of the orders) | `pos.delivery.handover`; with change: own OPEN shift |
| receive from a rider | `pos.rider.receive`; own OPEN shift |
| get the "rider late" notification | `pos.rider.alert` |
| close the day (riders out are listed) | `pos.day.manage` (POS-2) |

---

## 5. Money rules

### 5.1 Delivery charge and the bill (PKQ-09b)

- `pos_order.delivery_charge` = the area's charge when the order is made (Send or Pay & Send); 0 for dine-in and takeaway. The cart shows "Delivery charge (Gulberg) Rs 150" under the items; the screen sends `expected_delivery_charge` with the area so a charge changed meanwhile answers `409 DELIVERY_CHARGE_CHANGED` (the dialog shows the new charge; like `MENU_CHANGED`).
- **Bill:** subtotal = items (`items_total`, unchanged meaning); delivery charge = the order's; base = subtotal + delivery charge − discount (0); tax = `pos_bill_tax(base, mode, rate)` (POS-3 5.1 algorithm and vectors unchanged, applied to the larger base); total = base + tax when EXCLUSIVE. **The charge is taxed like the items** [DEFAULT, O-6: while PKQ-07 keeps tax off, it changes nothing]. `bill-math.ts`: `computeBill(subtotal, tax, deliveryCharge = '0.00')`; the browser's `money.ts` the same; new vectors: 1 700 + 150 EXCL 16 → tax 296.00, total 2 146.00; 850 + 200 INCL 16 → tax 144.83, total 1 050.00; 850 + 0 → as POS-3.
- **Not a menu item, no kitchen ticket**: it is not an order line, so it never reaches a department, KDS_TICKET or stock (POS-6).
- `expected_bill_total` (Pay & Send, pay later) includes the charge.

### 5.2 Hand-over amounts

Per order: unpaid → `amount_due` = the bill of that moment (items + charge + exclusive tax), with the snapshot stored on the hand-over; **paid before** (Pay & Send or pay later before hand-over, any method incl. credit) → `amount_due` 0, `paid_before` true. The slip's **bring back** = Σ `amount_due` + change.

### 5.3 Rider outstanding (derived)

`outstanding(rider) = Σ amount_due (hand-overs OUT) + Σ change_amount (slips with change not back)`; shown as orders out (count), orders due, change out, total; `next_due_at` = min `due_at` of his OUT hand-overs; **late** when `next_due_at` < now (the browser compares with the server time offset). Never stored, never cached server-side.

### 5.4 Rider receipt (R-61)

- The cashier ticks hand-overs and change slips (default: **all** the rider's OUT hand-overs and **all** his change: netting, PKQ-42 DEFAULT). Each ticked unpaid hand-over is paid by **one part** of its full `amount_due` with method CASH (default), CARD or ONLINE (+ reference when the method requires one) [DEFAULT, O-8: a customer may have paid online; no split, no credit — a credit customer's delivery is paid on credit **before** hand-over]. Paid-before hand-overs are ticked as "delivered" (Rs 0).
- **Cash to take from the rider** = Σ cash parts + Σ change ticked; non-cash parts are shown as "online / card, Rs X — check the reference". No tendered / change-back on the receipt [DEFAULT, O-9].
- The receiving shift's account gets one SALE entry per cash bill (POS-3) and one RIDER_CHANGE_BACK entry per change slip. The giver's shift is never touched again.
- `expected_total` = Σ `amount_due` ticked + Σ change ticked, as the dialog showed it; any difference (another POS received one meanwhile) → `409 RIDER_TOTAL_CHANGED` with the current outstanding.

### 5.5 The cashier's account (POS-3 5.3, extended)

Expected cash = FLOAT + SALE + COLLECTION + CASH_IN − CASH_OUT − RIDER_CHANGE + RIDER_CHANGE_BACK (the sum of the entries, unchanged rule). `ShiftFigures` (6.2) adds `rider_change_out`, `rider_change_back` and `rider_cash` (the part of `cash_sales` received from riders).

---

## 6. API

### 6.1 Common rules

POS-1 5.1, POS-2 6.1 and POS-3 6.1 apply (JSON, `.strict()`, errors `{ error, message, …details }`, login → permission → read, other branch → 404, decimal-string money, paging `limit` / `cursor` / `X-Next-Cursor`, `server_time` in screen answers, the POS-3 free-text rules and `MONEY_INPUT_MAX`). **`Idempotency-Key` is required** on `POST /api/pos/riders/:id/handovers` and `POST /api/pos/riders/:id/receipts`; identity (branch, user, key); hash = SHA-256 of the canonical JSON of `{ route, body }` with routes `HANDOVER:<rider id>`, `RIDER_RECEIPT:<rider id>`; same key + hash → the stored result **in its current state** (`201` + `Idempotent-Replay: true`, no write, no event, no second alert); other hash → `409 IDEMPOTENCY_CONFLICT`; nothing is stored when the request fails. The browser makes a new key whenever the dialog's selection, change or methods change (POS-3 13.9 rule).

### 6.2 Shapes (TypeScript = the contract; the frontend copies them into `src/features/pos/types.ts`)

```ts
type Money = string;
type PaymentState = 'UNPAID' | 'APPROVAL_PENDING' | 'WITH_RIDER' | 'PAID';   // + WITH_RIDER: unpaid and OUT with a rider

/** POS-3 PosOrderRow + one field (the POS_ORDER live row, 11.1). */
interface PosOrderRow { /* POS-3 fields … */ payment_state: PaymentState; rider_id: string | null }   // the hand-over's rider (OUT or SETTLED)

/** POS-3 PosOrder + delivery and hand-over. */
interface PosOrder extends PosOrderRow {
  /* POS-3 fields … */
  delivery_area: { id: string; name: string; name_ur: string | null } | null;
  delivery_charge: Money;                                // "0.00" unless DELIVERY
  rider_handover: RiderHandover | null;
}

interface DeliveryArea { id: string; name: string; name_ur: string | null; delivery_charge: Money; return_minutes: number; sort_order: number; active: boolean }
interface Rider { id: string; name: string; phone: string; note: string | null; active: boolean }

/** The POS_RIDER live row (11.2) and the outstanding list row. */
interface RiderRow extends Rider {
  out_orders: number; orders_due: Money; change_out: Money; outstanding: Money;   // outstanding = orders_due + change_out
  oldest_handed_at: string | null; next_due_at: string | null;                    // late when next_due_at < now
  live_version: string;
}

interface RiderHandover {
  id: string; slip_id: string; slip_number: number; rider_id: string; rider_name: string;
  order_id: string; order_number: number; token_no: number | null;
  customer_name: string; customer_phone: string; delivery_address: string;
  area: { id: string; name: string; name_ur: string | null }; return_minutes: number;
  handed_at: string; due_at: string; handed_by_name: string;
  paid_before: boolean;
  subtotal: Money | null; delivery_charge: Money | null; tax: (TaxSetting & { amount: Money }) | null; amount_due: Money;
  status: 'OUT' | 'SETTLED'; settled_at: string | null;
  receipt: { id: string; receipt_number: number; received_by_name: string; counter_name: string } | null;
}
interface ChangeOut { slip_id: string; slip_number: number; amount: Money; handed_at: string; handed_by_name: string; counter_name: string }
interface RiderOutstanding { rider: RiderRow; handovers: RiderHandover[]; change: ChangeOut[]; server_time: string }   // OUT only; oldest due first

interface RiderSlip {
  id: string; slip_number: number; business_day_id: string;
  rider: { id: string; name: string; phone: string };
  handed_by_name: string; counter_name: string | null;       // the giver's shift counter (change), else null
  handed_at: string; change_amount: Money; change_back: { receipt_number: number; at: string } | null;
  handovers: RiderHandover[]; orders_due: Money; bring_back: Money; due_by: string;   // bring_back = orders_due + change; due_by = max due_at
}
interface RiderReceipt {
  id: string; receipt_number: number; rider: { id: string; name: string; phone: string };
  received_by_name: string; counter_name: string; shift_id: string; created_at: string;
  lines: { handover_id: string; order_number: number; token_no: number | null; customer_name: string; area_name: string;
           paid_before: boolean; amount: Money; method_name: string | null; method_kind: 'CASH' | 'CARD' | 'ONLINE' | null;
           reference: string | null; bill_number: number | null }[];
  change_back: { slip_number: number; amount: Money }[];
  orders_total: Money; change_total: Money; cash_total: Money; non_cash_total: Money; note: string | null;
}

/** POS-3 ShiftFigures + three figures; CashEntry kinds + two. */
interface ShiftFigures { /* POS-3 fields … */ rider_cash: Money; rider_change_out: Money; rider_change_back: Money }
interface CashEntry { /* POS-3 fields; kind + 'RIDER_CHANGE' | 'RIDER_CHANGE_BACK' */ rider_slip_number: number | null; rider_receipt_number: number | null }

/** POS-3 Bill / Receipt + the delivery line and the rider. */
interface Bill { /* POS-3 fields … */ delivery_charge: Money; delivery_area_name: string | null; rider_receipt_number: number | null }
interface Receipt { /* POS-3 fields … */ delivery_charge: Money; delivery_area_name: string | null; delivery_area_name_ur: string | null;
                    rider_name: string | null }                          // UNPAID_BILL of an order OUT: the slip's figures and the rider
```

### 6.3 `GET /api/pos/start` (POS-3, extended)

Adds `delivery_areas: DeliveryArea[]` (active, sort order) and, for a holder of `pos.rider.view`, `riders: RiderRow[]` (active riders and any inactive one who still owes; by name). Still one request opens the Counter.

### 6.4 Orders (POS-2 6.5 / POS-3 6.4, 6.5, extended)

`CreateOrderBody` (Send and Pay & Send) gains `delivery_area_id?: uuid` and `expected_delivery_charge?: Money`: **required** for DELIVERY, **refused** for other types (`400 VALIDATION_ERROR` with the field path). Errors: `404 DELIVERY_AREA_NOT_FOUND`, `409 DELIVERY_AREA_INACTIVE` (`delivery_area`), `409 DELIVERY_CHARGE_CHANGED` (`delivery_area: DeliveryArea`). Pay later (`POST /api/pos/orders/:id/payments`) and a credit request: an order OUT with a rider → `409 ORDER_WITH_RIDER` (`rider_name`, `handover_id`). `GET /api/pos/orders/:id/bill` of an order OUT returns the UNPAID_BILL with the slip's figures and `rider_name`. `GET /api/pos/orders/unpaid` includes WITH_RIDER rows (no Pay action on the screen).

### 6.5 Delivery areas and riders

| Method and path | Permission | Body / query | Success | Errors |
|---|---|---|---|---|
| `GET /api/pos/delivery-areas?active` | `pos.order.view` | — | `200 DeliveryArea[]` (sort, name) | — |
| `POST /api/pos/delivery-areas` | `pos.rider.manage` | `{ name (1 … 40), name_ur? (1 … 60), delivery_charge: Money (≥ 0, ≤ 100 000), return_minutes: int 5 … 720, sort_order? }` | `201 DeliveryArea` | `409 DUPLICATE_DELIVERY_AREA_NAME` (`delivery_area`); `400` |
| `PATCH /api/pos/delivery-areas/:id` | `pos.rider.manage` | any create field + `active` | `200 DeliveryArea` (same values: nothing written) | `404 DELIVERY_AREA_NOT_FOUND`; `409 DUPLICATE_DELIVERY_AREA_NAME` |
| `GET /api/pos/riders?active` | `pos.rider.view` | — | `200 RiderRow[]` (by name) | — |
| `POST /api/pos/riders` | `pos.rider.manage` | `{ name (1 … 40), phone (POS-2 phone pattern), note? (3 … 200) }` | `201 RiderRow` | `409 DUPLICATE_RIDER_NAME` (`rider`) |
| `PATCH /api/pos/riders/:id` | `pos.rider.manage` | any create field + `active` | `200 RiderRow` | `404 POS_RIDER_NOT_FOUND`; `409 DUPLICATE_RIDER_NAME` |

Names use POS-1's `nameText` and `pos_name_key` (look-alike names clash). An area's change never touches existing orders or hand-overs (the screen says so: "New orders only"). Switching a rider off with an outstanding is allowed (he can still pay; no new hand-over) [DEFAULT].

### 6.6 `POST /api/pos/riders/:id/handovers` — hand-over (`Idempotency-Key`)

Permission `pos.delivery.handover`. Body `{ order_ids: uuid[] (1 … 10, distinct), change_amount?: Money ("0.00" default, ≤ "100000.00"), confirm_not_ready?: boolean }`. Steps 2.4 / 7.

| Answer | When |
|---|---|
| `201 { slip: RiderSlip, rider: RiderRow, orders: PosOrderRow[], customer_bills: Receipt[] }` | handed over; `customer_bills`: the UNPAID_BILL receipt of each unpaid order with the slip's figures, for printing (13.2) |
| the same with `Idempotent-Replay: true` | replay (7.3) |

Errors: `404 POS_RIDER_NOT_FOUND`, `404 POS_ORDER_NOT_FOUND` (`order_ids`); `409 RIDER_INACTIVE`; `409 NOT_A_DELIVERY_ORDER` (`order_ids`); `409 ORDER_DAY_CLOSED`; `409 NO_OPEN_DAY`; `409 ALREADY_HANDED_OVER` (`handovers: RiderHandover[]`); `409 CREDIT_APPROVAL_PENDING` (`order_ids`); `409 ORDER_NOT_READY` (POS-2 shape per order: `orders: { order_id, tickets }[]`); `409 NO_OPEN_SHIFT` (change > 0 without the caller's open shift); `409 CHANGE_EXCEEDS_DRAWER` (`expected_cash`); `400 VALIDATION_ERROR`. Every refusal leaves nothing (no Done, no number).

### 6.7 `POST /api/pos/riders/:id/receipts` — payment received (`Idempotency-Key`)

Permission `pos.rider.receive`. Body `{ handovers: { handover_id: uuid, method_id?: uuid, reference?: string | null }[] (0 … 50, distinct), change_slip_ids: uuid[] (0 … 20, distinct), expected_total: Money, note?: string (3 … 200) }`; at least one hand-over or slip; `method_id` default = the branch's CASH method; ignored (must be absent) for a paid-before hand-over. Steps 2.4 / 8.

| Answer | When |
|---|---|
| `201 { receipt: RiderReceipt, rider: RiderRow, orders: PosOrderRow[] }` | received |
| the same with `Idempotent-Replay: true` | replay |

Errors: `404 POS_RIDER_NOT_FOUND`, `404 RIDER_HANDOVER_NOT_FOUND` / `RIDER_SLIP_NOT_FOUND` (ids); `409 NO_OPEN_SHIFT`; `409 HANDOVER_OTHER_RIDER` (ids); `409 HANDOVER_NOT_OUT` (`handovers: RiderHandover[]` with `receipt`: "Already received at POS 2 by Ali · 14:05"); `409 CHANGE_NOT_OUT` (`slips`); `409 RIDER_TOTAL_CHANGED` (`outstanding: RiderOutstanding`); `409 PAYMENT_METHOD_INACTIVE` (`method_ids`); `409 REFERENCE_REQUIRED` (`handover_id`); `400 VALIDATION_ERROR` (a CREDIT method, a method on a paid-before hand-over, nothing selected, duplicates).

### 6.8 Reads

| Method and path | Permission | Success / errors |
|---|---|---|
| `GET /api/pos/riders/outstanding` | `pos.rider.view` | `200 { riders: RiderRow[], server_time }` — every rider who owes or is out, then the other active riders; one statement (2.6) |
| `GET /api/pos/riders/:id/outstanding` | `pos.rider.view` | `200 RiderOutstanding`; `404` |
| `GET /api/pos/rider-handovers?day_id&rider_id&status=OUT\|SETTLED&late=true&limit&cursor` | `pos.rider.view` | `200 RiderHandover[]`, newest due first (OUT: oldest due first); default day: the OPEN day, else the newest |
| `GET /api/pos/rider-slips/:id` | `pos.rider.view` | `200 RiderSlip` (reprint: not counted [DEFAULT, O-14]); `404 RIDER_SLIP_NOT_FOUND` |
| `GET /api/pos/rider-receipts?day_id&rider_id&limit&cursor` | `pos.rider.view` | `200 RiderReceipt[]` newest first |
| `GET /api/pos/rider-receipts/:id` | `pos.rider.view` | `200 RiderReceipt` (reprint, printed "DUPLICATE", not counted); `404 RIDER_RECEIPT_NOT_FOUND` |

### 6.9 Bill settings (POS-3 6.9, extended)

`PUT /api/pos/bill-settings` with a changed tax while an unpaid hand-over is OUT → `409 TAX_LOCKED_RIDERS_OUT` (`count`, "Receive the riders' money first"). Receipt texts may change.

### 6.10 Business day (POS-3 6.11, extended)

`POST /api/pos/days/:id/close` checks under the day lock in this order and answers the **first** that applies, every answer carrying all four lists `blockers: { open_orders, riders_out: { count: number; handovers: RiderHandover[] ≤ 50; change: (ChangeOut & { rider_name: string })[] }, unpaid_orders (now without WITH_RIDER orders: they are in riders_out), open_shifts }`: `409 DAY_HAS_OPEN_ORDERS` → **`409 DAY_HAS_RIDERS_OUT`** → `409 DAY_HAS_UNPAID_ORDERS` → `409 DAY_HAS_OPEN_SHIFTS`.

### 6.11 Shifts (POS-3 6.7, extended)

`ShiftDetail.figures` gains `rider_cash`, `rider_change_out`, `rider_change_back`; entries show RIDER_CHANGE (negative, with the slip number) and RIDER_CHANGE_BACK (with the receipt number). The shift close is **not** blocked by change given from the shift (the change left the drawer; it comes back into whichever shift receives it) [DEFAULT].

### 6.12 Errors (new codes; `docs/reference/ERROR-CODES.md` is generated)

| Status | Code | When |
|---|---|---|
| 404 | `DELIVERY_AREA_NOT_FOUND`, `POS_RIDER_NOT_FOUND`, `RIDER_HANDOVER_NOT_FOUND`, `RIDER_SLIP_NOT_FOUND`, `RIDER_RECEIPT_NOT_FOUND` | unknown, other branch |
| 409 | `DUPLICATE_DELIVERY_AREA_NAME`, `DUPLICATE_RIDER_NAME`, `DELIVERY_AREA_INACTIVE`, `DELIVERY_CHARGE_CHANGED` | 6.4, 6.5 |
| 409 | `RIDER_INACTIVE`, `NOT_A_DELIVERY_ORDER`, `ALREADY_HANDED_OVER`, `CHANGE_EXCEEDS_DRAWER` | 6.6 |
| 409 | `ORDER_WITH_RIDER`, `HANDOVER_NOT_OUT`, `HANDOVER_OTHER_RIDER`, `CHANGE_NOT_OUT`, `RIDER_TOTAL_CHANGED` | 6.4, 6.7 |
| 409 | `DAY_HAS_RIDERS_OUT`, `TAX_LOCKED_RIDERS_OUT` | 6.9, 6.10 |

Reused: `NO_OPEN_SHIFT`, `NO_OPEN_DAY`, `ORDER_DAY_CLOSED`, `ORDER_NOT_READY`, `CREDIT_APPROVAL_PENDING`, `PAYMENT_METHOD_INACTIVE`, `REFERENCE_REQUIRED`, `BILL_TOTAL_CHANGED`, `IDEMPOTENCY_CONFLICT`, `IDEMPOTENCY_KEY_REQUIRED`.

---

## 7. Hand-over

### 7.1 Unit of work

`backend/src/pos/persistence/rider-handover.ts` [technical]:

```
withTransaction(pool, client => mapRiderRace(async () => {
  stored = claimSlipRetry(client, auth, retry)                // advisory lock 'pos-rider-handover:', slip by request_key
  if stored → replay (7.3)
  rider, orders = plain reads (branch; 404)
  shift = change > 0 ? lockOwnOpenShift(client, auth) : null   // POS-3 helper; 409 NO_OPEN_SHIFT
  day = lockOpenDayShare(client, branch)                       // FOR SHARE; 409 NO_OPEN_DAY
  lockRider(client, rider.id)                                  // FOR UPDATE; markRecordLocked('POS_RIDER'); 409 RIDER_INACTIVE
  lockOrders(client, ids sorted)                               // FOR UPDATE; markRecordLocked('POS_ORDER'); 409 checks of 2.4 (6)
  tickets = lockTickets(client, ids)                           // POS-2 done(): ORDER_NOT_READY unless confirm
  setting = readSettingShare(client, branch)                   // FOR SHARE; bills computed with computeBill (5.1)
  change: drawer check                                         // 409 CHANGE_EXCEEDS_DRAWER
  slip = insertSlip(…, drawDocNumber('RIDER_SLIP'))
  for order in ids: markDoneInTransaction(client, auth, order, tickets)   // POS-2 done() body, extracted, unchanged; audit DONE via RIDER_HANDOVER
                    handover = insertHandover(…) RETURNING due_at
                    appendOutboxEvent(client, overdueEvent(handover), { notBefore: due_at })   // 9.2
  change: insert RIDER_CHANGE entry
  appendMoneyAudit(RIDER_SLIP / HANDOVER)
  appendPosChanges(client, branch, { orders: rows, tickets: cards, riders: [riderRow] })   // LAST
}))
```

- `markDoneInTransaction` is POS-2's `done()` body moved into a function taking a locked client (POS-2's route calls it unchanged) [technical]; it is the only code that marks an order Done.
- The hand-over of an already Done order (the cashier pressed Done earlier) skips the Done write.
- Any refusal throws inside the transaction: no Done, no number, no event.

### 7.2 What the screens see

At COMMIT: the orders' POS_ORDER rows (DONE; `payment_state` WITH_RIDER or PAID; `rider_id`), their KDS_TICKET cards (order done, the cards leave the department screens as for any Done), and the rider's POS_RIDER row on every POS.

### 7.3 Replay

Same key + hash → read the slip **now** (`RiderSlip`, the rider row, the order rows, the customer bills); `201` + `Idempotent-Replay: true`; no write, no event. A lost answer prints the slip when the retry succeeds.

---

## 8. Rider receipt ("payment received")

### 8.1 Unit of work

`backend/src/pos/persistence/rider-receipt.ts` [technical]:

```
withTransaction(pool, client => mapRiderRace(async () => {
  stored = claimReceiptRetry(client, auth, retry)             // advisory lock 'pos-rider-receipt:', settlement by request_key
  if stored → replay
  rider, handovers, slips = plain reads (branch; 404)
  shift = lockOwnOpenShift(client, auth)                       // 409 NO_OPEN_SHIFT (R-61: the RECEIVING cashier's shift)
  lockRider(client, rider.id)
  lockOrders(client, handover order ids sorted)
  hs = lockHandovers(client, ids sorted)                       // 409 HANDOVER_OTHER_RIDER / HANDOVER_NOT_OUT
  ss = lockSlips(client, ids sorted)                           // 409 CHANGE_NOT_OUT
  methods = readBillContext(client, branch).methods            // POS-3 helper; 409 PAYMENT_METHOD_INACTIVE / REFERENCE_REQUIRED
  totals; ≠ expected_total → 409 RIDER_TOTAL_CHANGED
  settlement = insertSettlement(…, drawDocNumber('RIDER_RECEIPT'))
  for h in hs (order id order): if !h.paid_before: writeBill(client, auth, { cashierId: auth.userId, shift, orderId: h.order_id,
                                    figures: h's snapshot, tax: h's snapshot, plan: [one part], riderSettlementId: settlement.id })
                                 settleHandover(h, settlement); appendOutboxEvent(resolveEvent(h))
  for s in ss: returnChange(s, settlement); insert RIDER_CHANGE_BACK entry
  appendMoneyAudit(RIDER_RECEIPT / RECEIVE)
  appendPosChanges(client, branch, { orders: rows, tickets: [], riders: [riderRow] })   // LAST
}))
```

- `writeBill` (POS-3, the only writer of bills / payments / SALE / CHARGE) gains `deliveryCharge` in its figures and an optional `riderSettlementId`; its bill insert writes both columns. Pay & Send, pay later and Approve pass the order's charge and no settlement.
- The figures and tax of a rider bill are the hand-over's snapshot, which equals the current setting (the tax is locked while it is OUT, 2.1); the bill guard and `pos_bill_rider_guard` re-check.

### 8.2 Replay and concurrency

Replay: the receipt as stored, with the rider row **now**. Two POS receiving the same order: the second waits on the rider row, then sees the hand-over SETTLED → `409 HANDOVER_NOT_OUT` naming who received it (2.6 r1); if a service ever skipped the rider lock, the order lock and the bill guard still refuse (r1b).

---

## 9. The "rider late" alert (PKQ-40)

### 9.1 Design: scheduled in the outbox, no scanning

At each hand-over the POS appends **one outbox event** `pos.rider_overdue` (entity `POS_RIDER_HANDOVER`, entity id = the hand-over) whose **`next_attempt_at` is the hand-over's `due_at`**. The existing notification worker (P1a, `notification-worker.ts`, polled every 5 s and woken by NOTIFY) claims only events with `next_attempt_at <= now`, so it simply **does not see** the event until it is due; then it renders it like any other event. When the rider pays, the receipt appends **`pos.rider_overdue_resolved`** for the same entity: the worker's existing resolve step marks the need event `resolved_at` — if it is not yet due, it later creates **nothing** (P1a 2.6: "a need whose resolve was processed first creates nothing"); if it already fired, every recipient's notification turns "Received at POS 2 by Ali · 15:05".

Why this way [technical]: no timer table, no per-minute scan of POS tables, no new worker; the Notifications module still never reads POS tables; the only cost is the worker's claim query, which with 60 scheduled alerts beside 20 000 processed events stays **0.036 ms** (2.6). The alert fires at most one poll interval (5 s) after the due time; if the server was down then, it fires when it comes back (still unresolved). The time comes from the database (`due_at` stamped by the hand-over guard = slip time + the area's minutes), never from a browser clock.

### 9.2 Platform change (outbox writer)

`platform/outbox/outbox-writer.ts`: `OutboxEventInput` gains `notBefore?: string` (an ISO timestamp read from the database); the insert writes `next_attempt_at = COALESCE($11::timestamptz, clock_timestamp())`. Nothing else changes in the writer or the worker. `ENTITY_TYPES` += `'POS_RIDER_HANDOVER'`.

### 9.3 The two event definitions (`notifications/domain/templates.ts`; facts schemas in `pos/domain/rider-events.ts`)

- `pos.rider_overdue`: `role: 'NEED', kind: 'INFO'`, `requiredPermission: 'pos.rider.alert'`, `kitchenOnly: false`; `actorId: null` (the hand-over's cashier, if he holds the code, is told too). Facts (strict): `handover_id`, `rider_id`, `rider_name`, `order_number`, `token_no`, `area_name`, `handed_by_name`, `handed_at`, `due_at`. **No amount and no customer** [DEFAULT, O-18]. Title "Rider late: Imran"; body "Order #1043 (token 23) · Gulberg · due 14:30"; link `/pos/riders?rider=<id>`; no actions; dedupe `pos.rider_overdue:<handover id>`; payload = the facts. Lock-screen text (P1b `lockScreenText`): title "Rider late", body "Imran · order #1043".
- `pos.rider_overdue_resolved`: `role: 'RESOLVE'`, resolves `pos.rider_overdue`; facts `handover_id`, `outcome: 'RECEIVED'`, `by_name`, `at`; dedupe `pos.rider_overdue_resolved:<handover id>`.
- Once per hand-over; no repeat [DEFAULT, O-5]. A slip of three orders to one area gives three notifications at the same time (they read "Order #1043", "#1044", "#1045") [DEFAULT, O-5].
- Both events are written under the hand-over's lock (its order is locked): `entity_seq` is drawn in commit order (P1a).

### 9.4 Health

`platform/health/health-routes.ts` `outboxBacklog`: `pending` and `oldest_pending_seconds` count only events **due** (`next_attempt_at <= clock_timestamp()`), and a new `scheduled` count shows the future ones, so a rider out for 45 minutes is not reported as a stuck outbox [technical]. `deploy/local-server/status.ps1` already uses `next_attempt_at` (unchanged).

---

## 10. Shifts and day close

### 10.1 Shifts

Change is given only from the giver's **own OPEN shift** (PKQ-09a "jis cashier ne diya us ke drawer se"); a hand-over without change needs no shift (a Manager can hand over). The receipt needs the receiver's own OPEN shift. A shift with change still out **can close** (6.11). Figures: 5.5.

### 10.2 Day close (Master DEFAULT; O-3)

Refused while any hand-over of the day is OUT or any change of the day is not back; the close dialog lists riders out (rider, orders, amount, change, late since) with the action **Receive** (opens the receive dialog; needs the closer's own open shift: the natural order is Receive → close shifts → close the day). Database backstop `pos_business_day_riders_guard`.

---

## 11. Live data

### 11.1 POS_ORDER (POS-3, extended)

`payment_state` gains `WITH_RIDER` (`CASE WHEN o.paid_at IS NOT NULL THEN 'PAID' WHEN EXISTS (pending credit request) THEN 'APPROVAL_PENDING' WHEN EXISTS (hand-over OUT) THEN 'WITH_RIDER' ELSE 'UNPAID' END`) and the row gains `rider_id: uuid | null` (the order's hand-over rider, OUT or SETTLED). Strict schema `order-live.ts`; `ORDER_ROW_SELECT` joins `pos_rider_handover` by order (unique index). Worst case 939 bytes (2.6). The board shows "With Imran" from the POS_RIDER rows the screen holds (no rider name in the order row). Every hand-over and receipt publishes the rows of its orders. `live-data-events-contract.md` is amended (the field and the value).

### 11.2 POS_RIDER (new type)

One row per rider: `{ id, name, phone, note, active, out_orders, orders_due, change_out, outstanding, oldest_handed_at, next_due_at }` (strict, `pos/domain/rider-live.ts`; = `RiderRow` without `live_version`, which the writer adds); view permission `pos.rider.view` (CHECKed in `data_change`); no location, no department; ≈ 350 bytes. Written by `appendPosChanges` extended with `riders: PosChangeInput[]` (a third locked / bumped CTE on `pos_rider`, `POS_VIEW_PERMISSION.POS_RIDER`, `LockedRecordType` + `'POS_RIDER'`), in every transaction that changes a rider's outstanding or profile (hand-over, receipt, rider create / edit), after locking the rider. `LIVE_TOPICS` / `TOPIC_PERMISSION` += `POS_RIDER: 'pos.rider.view'`; a STATION never receives it. The "late" state changes with time without a write: the screen compares `next_due_at` with its server-time offset and re-renders each minute [technical].

### 11.3 No other new type

Areas change rarely: the cart reads them at `GET /api/pos/start` (an area switched off meanwhile answers `409 DELIVERY_AREA_INACTIVE`, the screen re-reads start). Slips and receipts are read on demand.

---

## 12. Audit (same transaction as the change)

| Change | Row | Content |
|---|---|---|
| area create / edit | `pos_money_audit` DELIVERY_AREA / CREATE, UPDATE | before / after (charge, minutes, active) |
| rider create / edit | RIDER / CREATE, UPDATE | before / after (name, phone, active), the outstanding at the change |
| hand-over | RIDER_SLIP / HANDOVER | slip number, rider, orders with amount due / paid before, area and due time, change and shift; plus POS-2 `pos_order_audit` ORDER / DONE per order (`via: 'RIDER_HANDOVER'`, forced tickets) |
| rider receipt | RIDER_RECEIPT / RECEIVE | receipt number, rider, shift, each hand-over with bill number, method, amount, reference; change slips; totals; plus POS-3 BILL / PAY per bill (with `rider_receipt_id`) |
| notification | `notification` rows (P1a) | recipients, resolution |

Common: actor, role at that time, session, database time. No API reads these audits in POS-4 (POS-5 reports).

---

## 13. Printing (80 mm; POS-3 10.1 mechanism, DEFAULT design)

### 13.1 Rider slip (after every hand-over, automatically; reprint from the slip)

Header lines; **"RIDER SLIP 17"**; rider name 24 px bold and phone; date / time, handed by, counter (when change); a rule; per order: "Order #1043 · Token 23", customer name, phone, address (wrapped), area (Urdu name on its own line, `dir="rtl"`), then **"Collect Rs 1,850"** (bill incl. delivery 150) or **"PAID — collect nothing"**; a rule; "Change (khula) given Rs 1,000"; **"BRING BACK Rs 3,900"** 22 px bold; "Back by 14:30" (the latest due); "Rider ________ Cashier ________"; footer.

### 13.2 Customer's copy

For each unpaid order: POS-3's UNPAID BILL receipt with the delivery line and "Pay the rider (Imran)" in place of "NOT A RECEIPT" wording (`kind: 'UNPAID_BILL'`, `rider_name` set); paid-before orders: their POS-3 receipt is printed by the cashier as usual (reprint not needed).

### 13.3 Bill and receipt (POS-3 10.3, extended)

Under the items: "Delivery charge (Gulberg) 150" (Urdu area name on its own line when set); the tax line on the larger base; for a bill written by a rider receipt: "Received from rider Imran · Rider receipt 45".

### 13.4 Rider receipt (after every receipt; reprint "DUPLICATE")

Header; **"RIDER RECEIPT 45"**; rider; date / time; counter; cashier; per line "#1043 T23 Ali Khan · Gulberg · Cash 1,850 · Bill 1201" / "· JazzCash 1,050 ref 7788" / "#1045 · paid before · 0"; "Change returned (slip 17) 1,000"; totals: Orders, Change, **"CASH TAKEN Rs 3,900"** bold, "Card / online Rs 1,050"; note; footer.

### 13.5 Shift report (POS-3 10.4, extended)

Adds "Change given to riders", "Change back from riders", "Of which cash from riders".

---

## 14. Frontend (`src/features/pos/`)

### 14.1 Routes and files (lazy, POS-2 / POS-3 pattern)

| Route / file | Screen | Chunk | Visible with |
|---|---|---|---|
| `/pos` (POS-2 / POS-3 Counter, extended) | area picker and delivery line in the cart; "Hand over to rider" on delivery orders; **Riders** tab; receive dialog; slip / receipt printing | `posOrder` | `pos.order.view` |
| `/pos/riders` — `riders/RidersPage.tsx` | Outstanding list (riders who owe, late first) + hand-over history (day filter, OUT / SETTLED / late) + receipts | `posPay` | `pos.rider.view` |
| `/pos/delivery-setup` — `riders/DeliverySetupPage.tsx` | tabs Riders · Delivery areas (add, edit, switch off) | `posPay` | `pos.rider.manage` |
| `riders/HandoverDialog.tsx`, `riders/ReceiveDialog.tsx`, `riders/RidersPanel.tsx`, `riders/receipt/RiderSlip.tsx`, `riders/receipt/RiderReceipt.tsx`, `riders/rider-math.ts` (outstanding, netting: string / BigInt paisa) | shared | `posOrder` | — |

Navigation, section "POS": … · Riders (badge: late riders, from the live rows the Counter holds when loaded) · Delivery setup. A Cashier sees Riders.

### 14.2 Cart (order type Delivery)

Area picker (required; large buttons by sort order with the charge, Urdu name under; search when > 12): "Gulberg · Rs 150". The cart total shows "Delivery charge (Gulberg) Rs 150" and the tax on the larger base. The body sends `delivery_area_id` and `expected_delivery_charge`; `DELIVERY_CHARGE_CHANGED` / `DELIVERY_AREA_INACTIVE` re-read start and show the new charge (the cart stays). Changing the area changes the key (POS-3 13.9).

### 14.3 Hand-over dialog

Opened from a delivery order (board row, order detail, Ready / Done tab) with `pos.delivery.handover`; POS-2's "Done" on a delivery order offers **"Hand over to rider"** (primary) and "Customer collected (Done)" (secondary). Content: rider picker (active riders, large buttons, each with "owes Rs X · 2 out", late in red; last used first); **other delivery orders** of the day not yet handed over, with Ready state, tick to add (≤ 10); per order "Collect Rs 1,850" or "Paid"; change field (optional; quick 500 · 1 000 · 2 000; shows "From my drawer (Rs 4,850 in drawer)" and refuses above it; hidden without an open shift with "Open your shift to give change"); "Bring back Rs 3,900 · back by 14:30" (computed from the areas' minutes); not-Ready orders listed with "Kitchen has not pressed Ready" and a confirm tick (PKQ-31). **Hand over & print** → one POST; never optimistic; prints the rider slip and the customer copies (device setting "Print rider slip", default on); errors per 6.6 shown on the order lines; network → Retry with the same key.

### 14.4 Riders panel (Counter tab "Riders (n out)")

Live from POS_RIDER: per rider name, "2 orders · Rs 2,900 · change Rs 1,000 → Rs 3,900", "late 12 min" in red when `next_due_at` passed (re-rendered each minute), oldest first. Tap → the rider's OUT orders (one `GET /api/pos/riders/:id/outstanding`) with **Payment received**.

### 14.5 Receive dialog

Opens with every OUT order and every change ticked (netting, PKQ-42 DEFAULT); per order: order, token, customer, area, due time (late in red), amount, method (Cash default; Card / Online with reference, required marker); paid-before orders "Delivered · Rs 0"; change slips "Change from slip 17 · Rs 1,000"; totals: Orders, Change, **"Take Rs 3,900 cash from Imran"** (large, green), "Card / online Rs 1,050 — check the reference"; untick allowed (the rest stays on him). **Receive & print** → one POST with `expected_total`; `RIDER_TOTAL_CHANGED` re-reads and shows "Already received at POS 2 by Ali · 14:05" on the affected line; `HANDOVER_NOT_OUT` likewise; `NO_OPEN_SHIFT` → shift chip. Enter = Receive when valid; result panel "Received · Rider receipt 45 — take Rs 3,900" (POS-3 MINOR-2 Enter rule: Enter = close).

### 14.6 Riders page (`/pos/riders`)

Top: outstanding per rider (late first) with total; per rider expand: OUT orders, change, last receipts. History tab: hand-overs of the day (filters OUT / SETTLED / late; who handed, who received, where, when), receipts list with reprint. "Receive" here needs an open shift (otherwise the hint).

### 14.7 Delivery setup (`/pos/delivery-setup`)

Riders: name, phone, note, active (switch off allowed with outstanding: "Imran owes Rs 1,050; he can still pay"). Areas: name, Urdu name, charge, return time (minutes, with "45 min"), order, active; the edit dialog says "Changes new orders only".

### 14.8 Day close dialog (POS-3 13.11, extended)

Four lists from `blockers`: not Done, **riders out** (Receive), unpaid, open shifts.

### 14.9 My shift / Shifts (POS-3, extended)

Tiles add "Change to riders", "Change back", "Cash from riders"; entries show the slip / receipt numbers.

---

## 15. Acceptance tests and speed

### 15.1 Database (done here, 2.6; to become integration tests `pos-riders-db-postgres.test.ts`)

The happy path, the 89 refusals and 11 controls, the day-close sequence, the 12 races, the contiguity run, the upgrade case and Down / Up of 2.6, as the runtime role with `runtime-grants.sql`.

### 15.2 Backend (vitest; integration against `TEST_DATABASE_URL` in a per-run schema)

| Plan point / owner answer | Tests |
|---|---|
| 1 hand-over (R-60) | a Ready delivery order handed to A → POS_ORDER `WITH_RIDER` + `rider_id`, POS_RIDER row of A with the amount on an open POS stream < 1 s; the order Done; no cashier's account changes (without change) |
| 2 any POS (R-61, R-64) | bills made at POS 1, three orders received at POS 2 → three bills in POS 2's shift, `paid_by` the receiver, POS 2's expected cash + their total, POS 1's shift unchanged, the orders' counter unchanged |
| 3 unpaid stays | an order not ticked stays OUT with its age; the outstanding read shows it |
| 4 races / retry | two receipts of the same hand-over (`Promise.all`, two cashiers, two pool clients) → one bill, the other `409 HANDOVER_NOT_OUT` naming the first; the same key twice → one receipt, `Idempotent-Replay: true`, no second event; another body → `409 IDEMPOTENCY_CONFLICT`; the same for hand-overs (two cashiers hand one order to two riders → one `ALREADY_HANDED_OVER`) |
| 5 no shift | receipt without an open shift → `409 NO_OPEN_SHIFT`, nothing written; change without an open shift → `409 NO_OPEN_SHIFT`; hand-over without change and without a shift → allowed |
| 6 types | takeaway / dine-in → `409 NOT_A_DELIVERY_ORDER`; a paid delivery order → handed over, amount 0, received as "delivered" |
| 7 delivery charge (PKQ-09b) | delivery without area → `400`; inactive area → `409`; charge changed meanwhile → `409 DELIVERY_CHARGE_CHANGED`; the bill and receipt show the line; tax on: 1 700 + 150 EXCL 16 → 2 146.00 through the API = the database function; the area's charge changed later → the order and its bill keep the old charge; Pay & Send with `expected_bill_total` incl. the charge |
| 8 change (PKQ-09a) | change 1 000 → giver's expected cash − 1 000, rider + 1 000; beyond the drawer → `409 CHANGE_EXCEEDS_DRAWER`; received with the bills at another POS → that drawer + bills in cash + 1 000; unticked → stays on him; the shift with change out can close |
| 9 late alert (PKQ-40) | area 5 minutes (the test moves the scheduled `next_attempt_at` to now, or uses a 5-minute area and a fake clock in the worker test) → one `pos.rider_overdue` INFO notification to each `pos.rider.alert` holder (Manager, Owner; not a Cashier), title / body without amounts; received before due → no notification ever (the worker processes the due need and creates nothing); received after → resolved "RECEIVED" by the receiver; one per hand-over; the health backlog counts the scheduled event as `scheduled`, not pending |
| 10 day close | refused with a rider out (`DAY_HAS_RIDERS_OUT`, four lists, WITH_RIDER orders not in `unpaid_orders`), with only his change out; allowed after the receipt |
| Tax lock | `PUT /api/pos/bill-settings` changing the tax while an unpaid hand-over is OUT → `409 TAX_LOCKED_RIDERS_OUT`; with only paid-before ones OUT → allowed |
| Pay later / credit on an OUT order | `409 ORDER_WITH_RIDER`; add items → POS-2's Done refusal |
| Ready confirm (PKQ-31) | not Ready → `409 ORDER_NOT_READY` per order; with `confirm_not_ready` → lines Ready stamped with the cashier, order Done, hand-over written |
| Live rows | for every new route the POS_ORDER row equals `GET /api/pos/orders/:id`'s row and the POS_RIDER row equals `GET /api/pos/riders/outstanding`'s row; worst cases ≤ 1 024 bytes; KDS_TICKET unchanged; a Cashier without `pos.rider.view` does not receive POS_RIDER; a STATION never |
| Audit | every route writes exactly the rows of 12 in its transaction |
| Branch / permissions | other branch's ids → 404 on every `:id` route; each route `403` without its code; Cashier seed has the three codes, Manager all five |
| Upgrade | a POS-3 closed day with a delivery order without area: lists and reads work (area null, charge 0) |

### 15.3 Frontend (vitest + Testing Library, `fetch` stubbed)

Cart: Delivery requires an area; the delivery line and the total (tax on the larger base, the 5.1 vectors); a changed charge re-reads start. Hand-over dialog: rider picker with outstanding and late; add other orders; change quick buttons, drawer limit, hidden without a shift; bring-back and back-by computed; one POST with `Idempotency-Key`; Retry keeps key and body; ORDER_NOT_READY confirm; prints the slip and the customer copies once each (stubbed). Riders panel: live from `dispatchLiveData` POS_RIDER rows; late after `next_due_at` (fake timers). Receive dialog: everything ticked by default; untick changes totals and key; per-order method with reference; "Take Rs X cash"; `RIDER_TOTAL_CHANGED` / `HANDOVER_NOT_OUT` show the line as received elsewhere; Enter rules. Riders page and Delivery setup: manage-only buttons; switch-off warning with outstanding. Day close: four lists. Receipt snapshots: rider slip (PAID line, change, bring back, Urdu area), rider receipt (cash / online lines, change back, DUPLICATE), bill with the delivery line. Board: "With Imran" badge from `rider_id` + the POS_RIDER rows; no Pay on WITH_RIDER rows.

### 15.4 Speed (ADR-0021 D-03; QA states the data volume)

| Check | Target |
|---|---|
| Hand-over of 1 and of 4 orders, HTTP localhost (40 runs) | < 200 ms p95 (database part measured 8.0 / 11.2 ms for 10 orders) |
| Receipt of 10 orders, one request (40 runs) | < 200 ms p95 (plan acceptance 11; database part 13.0 / 16.7 ms) |
| Hand-over / receipt → POS_RIDER and POS_ORDER on another POS stream | < 1 s p95 |
| `GET /api/pos/riders/outstanding` (30 riders, 40 OUT, 2 000 hand-overs in the day) | < 200 ms p95, one request |
| `GET /api/pos/riders/:id/outstanding` (10 OUT) | < 200 ms p95 |
| "Rider late" notification after the due time | ≤ 1 minute (expected ≤ 5 s: the worker poll) |
| `GET /api/pos/start` with areas and riders | POS-3's measured 64.9 ms p95 + < 20 ms |

Data: POS-3's volume (1 500 orders in the day, 400 menu items, 1 300 bills) + 400 delivery orders, 30 areas, 30 riders, 2 000 hand-overs over the test days.

---

## 16. Parallel build split

All agents work from this file only; a shape change needs the Master. File ownership as POS-3.

**Backend (`feat/pos-4-be`)**
1. Migration `202612150010_pos_riders_delivery.sql` = 2.2 verbatim; grants 2.3 appended to `scripts/runtime-grants.sql`.
2. Identity: catalog group, requires, Cashier starting codes (4.1).
3. Platform: `outbox-writer.ts` (`notBefore`, `POS_RIDER_HANDOVER`), `data-change-writer.ts` (`appendPosChanges` + riders, `POS_VIEW_PERMISSION.POS_RIDER`), `record-locks.ts` (`POS_RIDER`), `live/visibility.ts` (topic), `health-routes.ts` (9.4).
4. Notifications: the two definitions and the lock-screen text (9.3); entity type.
5. POS: `domain/rider-schemas.ts`, `rider-types.ts`, `rider-live.ts`, `rider-events.ts`, `bill-math.ts` (delivery charge in `computeBill`, vectors); `application/rider-service.ts`, `delivery-area-service.ts`; `persistence/rider-handover.ts`, `rider-receipt.ts`, `rider-sql.ts` (rows, outstanding, slips, receipts), `rider-store.ts` (areas, riders); POS-2 / POS-3 files changed additively: `order-schemas.ts` (`delivery_area_id`, `expected_delivery_charge`), `order-write.ts` (area read and insert; the Done body extracted as `markDoneInTransaction`), `order-sql.ts` / `order-live.ts` (`payment_state` WITH_RIDER, `rider_id`, detail fields), `bill-write.ts` (`deliveryCharge`, `riderSettlementId`), `receipt-sql.ts` (delivery line, rider), `pay-and-send.ts` / `pg-pos-payment-repository.ts` (`ORDER_WITH_RIDER`, charge in the bill, tax lock in bill settings), `shift-sql.ts` (figures, entry numbers), `pg-pos-order-repository.ts` (start data, day-close blockers); routes `api/register-pos-riders.ts`.
6. **POS-2 / POS-3 tests that create DELIVERY orders** now send an area (the database requires it): add a fixture area in `tests/integration/helpers/pos2-harness.ts` and update those bodies (additive); the name-key test counts eleven `*_name_key_unique` indexes; the day-close tests expect four blocker lists.
7. Tests of 15.2; `pos-riders-db-postgres.test.ts` from 2.6; the speed run 15.4; `npm run db:reference`; `typecheck`, `lint`, `test`.

**Frontend-POS (`feat/pos-4-fe`)** — owns every POS frontend file
1. `types.ts` (6.2), `api.ts`, `messages.ts` (every new code), `money.ts` (delivery charge in the bill, vectors), cart area picker and delivery line, `riders/…` (14.1), board / detail (WITH_RIDER, "With Imran", Hand over), day-close dialog, My shift / Shifts figures, nav / routes, `src/test/permissions.ts`, live handling of POS_RIDER (`dispatchLiveData`), the notification row of `pos.rider_overdue` (INFO, link only).
2. Tests of 15.3; `typecheck`, `lint`, `test`, `build`.

**Stubs until the backend is merged:** `fetch-routes.ts` and typed fixtures; live events with `dispatchLiveData`; notifications with the existing helpers.

**Merge order:** backend → frontend. QA and Security / Review per AGENTS.md; a **Security / Review design check of this contract before build** (money paths: change, receipts, the tax lock, the scheduled alert) is recommended, as for POS-3. Running the migration on `erp_local` or the restaurant server needs the owner's approval.

---

## 17. Open points (each with the default used in this contract)

Items marked **Owner** need the owner (or the Master on his behalf); the rest are technical or follow an approved rule. The owner's answers of 0 are not repeated.

| # | Point | Default used | Who |
|---|---|---|---|
| O-1 | **PKQ-41:** may a cashier change or remove the delivery charge on one order? | No: the area's charge, fixed on the order; a wrong area is a POS-5 cancellation / new order; a lower charge is a Manager's POS-5 discount | **Owner** (asked) |
| O-2 | **PKQ-42:** the rider's change counted back on the same receipt as his bills, or separately? | Same receipt, ticked by default; may be unticked (he keeps it), but it must be back before the day close | **Owner** (asked) |
| O-3 | Day close while a rider is out | Refused, with the list (Master DEFAULT, R-66 changed). Risk: a rider who never comes back stops the day close until POS-5 can cancel his orders and record his shortfall (a "rider short" write-off with Owner approval is a later decision) | Master; **Owner** later |
| O-4 | Paid-before orders stay OUT until the rider is back (ticked "Delivered") and get the late alert like the others | As stated | Master |
| O-5 | The alert fires once per hand-over (a three-order slip gives three), no repeat, no escalation | As stated (P1c escalation later if wanted) | Master |
| O-6 | The delivery charge is in the tax base | Yes (moot while tax is off, PKQ-07); to be confirmed with the tax consultant when tax is switched on | Master; **Owner** with PQ-15 |
| O-7 | The area of an order cannot change after it is taken (like the address, POS-2) | As stated; a wrong area → POS-5 | Master |
| O-8 | A rider receipt pays each order with one part: Cash (default), Card or Online; no split, no credit | As stated; a credit customer's delivery is paid on credit before hand-over | Master |
| O-9 | No tendered / change-back figure on the rider receipt | "Take Rs X" only | Master |
| O-10 | Change is given only with a hand-over (no "change only" action) | As stated | Master |
| O-11 | Limits: ≤ 10 orders per slip, ≤ 50 hand-overs and ≤ 20 change slips per receipt, change ≤ Rs 100 000, charge ≤ Rs 100 000 | As stated (typo guards) | Master |
| O-12 | Return time 5 … 720 minutes per area | As stated | Master |
| O-13 | Rider names unique per branch; phone not unique | As stated | Master |
| O-14 | Rider slip reprints are not counted; receipt reprints print "DUPLICATE", not counted | As stated | Master |
| O-15 | The hand-over marks the order Done (with the PKQ-31 confirmation when not Ready); "Customer collected (Done)" stays for a delivery fetched by the customer | As stated | Master |
| O-16 | The tax setting cannot change while unpaid bills are out with riders | As stated (2.1) | Master |
| O-17 | POS-3's "only orders of the OPEN day are paid" stays (riders out block the close); POS-3 O-28's "POS-4 changes the rule for riders" is not needed | As stated | Master |
| O-18 | The late notification carries no amount and no customer; title "Rider late: Imran" | As stated (P1a privacy) | Master / Security |
| O-19 | Recipients: holders of `pos.rider.alert` (Owner, Manager), not the approver codes | As stated; an Owner can give it to a Cashier on the matrix | Master |
| O-20 | `restaurant-cash-control` (Q-024) keeps running beside POS-4 during the trial? | Not decided here; two systems for rider cash is a risk (plan D.5) | **Owner** (Q-024) |
