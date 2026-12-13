# POS-4 contract: delivery areas, hand-over to a rider, rider change, rider outstanding, payment received at any POS, the "rider late" alert

Status: **DESIGN + CONTRACT for the parallel build** (Backend, Frontend-POS), **revision 2**. Nothing here is built yet, except the POS-4 block of `backend/scripts/pre-update-check.sql` (18).
Date: 2026-12-12. Author: Architect / DB + Requirements agent for the Master. Branch `feat/pos-4` (from main ab573cf: POS-1 + POS-2 + POS-3 merged and reviewed). Revision 2 (same day): the owner's answers PKQ-41, PKQ-42, PKQ-43 and the independent Security / Design + Docs review of 127f978 (PASS WITH NOTES) are applied; section 18 lists every change.
Binding sources: [pos-kds-purchaser-plan.md](pos-kds-purchaser-plan.md) (A.6, A.7, B.6 R-60 … R-69, R-75, C.0, the POS-4 section; names and columns may change, rules may not); [pos-3-contract.md](pos-3-contract.md) (all, incl. 2.4 lock order, 6.1 idempotency, 7 `writeBill`, 8 shifts, 11 live data, 17 – 21 review and build notes) and the POS-3 code in `backend/src/pos`, `frontend/src/features/pos`; [pos-2-contract.md](pos-2-contract.md) (2.4, 6.1, 9, 12.4, the Done / hand-over of 6.7 and R-39); ADR-0005, ADR-0014 / ADR-0015, ADR-0021 (speed), ADR-0022 (LAN); [live-data-events-contract.md](live-data-events-contract.md); [notifications-p1a-contract.md](notifications-p1a-contract.md), [notifications-p1b-contract.md](notifications-p1b-contract.md); [pos-waiter-kitchen-module.md](../requirements/pos-waiter-kitchen-module.md) (POS-16, POS-28, POS-43 … POS-45, "Owner answers 2026-12-12").

Marks: **[technical]** = a routine technical choice made here; **[DEFAULT]** = a business-facing default chosen by the Architect or the Master as the safest reading, which the Master (and the owner) may change; every DEFAULT is listed in section 17. Rule ids (R-nn, PKQ-nn) are the plan's.

Contents: 0 Owner answers · 1 Scope · 2 Database (exact SQL) · 3 Rules and where each is enforced · 4 Roles and permissions · 5 Money rules · 6 API · 7 Hand-over · 8 Rider receipt ("payment received") · 9 The "rider late" alert · 10 Shifts and day close · 11 Live data · 12 Audit · 13 Printing (rider slip, rider receipt, the bill's delivery line) · 14 Frontend · 15 Acceptance tests and speed · 16 Parallel build split · 17 Open points · 18 Revision 2: owner answers PKQ-41 – 43 and the review of 127f978 · 19 Build notes (backend) · 20 Build notes (frontend-POS) · 21 Integration notes.

---

## 0. Owner answers this contract is built on

| Point | Owner's answer | Effect here |
|---|---|---|
| R-60 (2026-12-10) | "delivery boy ko jab delivery wli cheez di jti ha tab us k name pr handover ki jati ha" | CONFIRMED: a delivery order is handed over in the rider's name and stays on him until he pays (`pos_rider_handover` OUT) |
| R-61 (2026-12-10) | "jis pos pr payment krta woh pos wala larka us say payment lay kr pc ma us say payment received krta ha aor payment usi pos walay k khaty m chali jti h" | CONFIRMED: the rider pays at **any** POS; that cashier records "payment received"; the money goes into **that** cashier's account: the rider receipt is written in the **receiving** cashier's own open shift; its bills are paid there (8) |
| R-62 (2026-12-09) | "Rider say cash POS wala wasool kray ga" | CONFIRMED: collection at the POS, not the Recovery app |
| **PKQ-09a** (2026-12-12, about 14:30) | "Rider ko delivery par jate waqt khula (change) diya jata hai?" — picked "Haan, cashier ke khate se (Recommended)" — "Jis cashier ne diya us ke drawer se cash-out; rider ke baqaye mein jur jaye; wapsi par hisaab." | CONFIRMED: change leaves the **giving** cashier's drawer (cash entry RIDER_CHANGE), is added to the rider's outstanding, is settled on his return. DEFAULT (Master): given only with a hand-over, never more than the drawer; on his return it is counted back on the same rider receipt as his bills (RIDER_CHANGE_BACK into the receiving shift; the cashier may untick it, then it stays on the rider): **CONFIRMED by PKQ-42** below |
| **PKQ-09b** | "Delivery charge lagta hai?" — picked "Haan, area ke hisaab se" (not the recommendation "Abhi nahi, setting rahe") | CONFIRMED: a delivery charge is taken and it depends on the **delivery area**. DEFAULT (Master): areas (name, Urdu name, charge, return time, active) kept by Owner / Manager; the cashier picks the area on every delivery order; the charge is a separate "Delivery charge" line on the bill (not a menu item, no kitchen ticket), **in the tax base** when tax is on (5.1); the order keeps the area's charge of the moment it was taken (a later change of the area does not change it); the cashier may lower or remove it on one order: **PKQ-41** below |
| **PKQ-39** | "Rider ki list (naam, phone) kaun banaye aur rider kaun assign kare?" — picked "List Owner/Manager, assign cashier (Recommended)" — "Rider login nahi karta; cashier handover par rider chune." | CONFIRMED: Owner / Manager keep the riders list (`pos.rider.manage`); the cashier picks the rider at hand-over (`pos.delivery.handover`, Cashier's starting set); no rider login |
| **PKQ-40** | "Rider kitni der tak paise wapas na laye to Manager ko notification jaye?" — he typed: "har erea ka time alag hota ha to usi hissab say wapisi ka time setup ho ga" | CONFIRMED: each delivery area has its own expected return time; the late alert uses that area's time. DEFAULT (Master): an **INFO** notification (not an approval) to holders of `pos.rider.alert` (Owner, Manager) when a hand-over is still OUT after its due time (hand-over time + its area's minutes of that moment), once per hand-over, resolved when the rider pays (9) |
| **PKQ-41** (question form 2026-12-12) | "Delivery charge area se khud lag jata hai. Kya cashier kisi aik order par delivery charge badal ya hata sake (maslan qareeb ka ghar ya purana customer)?" Options: "Nahi, cashier na badle (Recommended)" — "Ghalat area ho to order cancel/naya; kam karna ho to Manager discount de (record ke saath)."; "Haan, cashier badal sake" — "Wajah likh kar, record ke saath." — picked **"Haan, cashier badal sake"** (not the recommendation) | CONFIRMED: the cashier may change or remove the delivery charge on one order, with a reason, recorded. DEFAULT (Master): only while the order is unpaid and not handed over (and not waiting for a credit approval, 5.6); the new charge is between 0 and the area's charge the order took (never raised); reason 3 … 200 characters; audited (old, new, by, reason: `pos_delivery_charge_change` + money audit ORDER / DELIVERY_CHARGE); the bill and receipt say "Delivery charge (changed)"; new permission `pos.delivery.charge.edit` in the Cashier's starting set, so the Owner can take it from one person; POS-5 reports list the changes (5.6, 6.4.1) |
| **PKQ-42** (same form) | "Rider wapas aa kar paise de to jo khula (change) us ko diya tha, woh usi raseed mein bills ke saath hisaab ho, ya alag se?" Options: "Aik hi raseed mein (Recommended)" — "Cashier chahe to rider ke paas rehne de (agle trip ke liye), lekin din band se pehle wapas ho."; "Alag se wapas" — picked **"Aik hi raseed mein (Recommended)"** | CONFIRMED: the change is counted back on the same rider receipt as his bills (ticked by default; the cashier may untick it and leave it with the rider for his next trip), as designed (5.4, 8). "Din band se pehle wapas ho" (in the option's description) is changed by PKQ-43: change not back may carry over a day close that a Manager / Owner confirms |
| **PKQ-43** (same form; new) | "Agar koi rider raat ko wapas na aaye (ya apne paas khula rakh le), to din band kaise ho?" Options: "Manager din band kar sake (Recommended)" — "Rider ka baqaya agle din chala jaye aur list mein nazar aaye; rider jis din paise laye usi din wasool."; "Jab tak rider na aaye, din band na ho" — picked **"Manager din band kar sake (Recommended)"** | CONFIRMED: a Manager / Owner can close the day while orders are out with a rider or his change is not back; what the rider owes carries to the next day and shows in the list; money he brings later is received on that day, into that day's receiving shift. Replaces the Master DEFAULT of revision 1 ("no day close while a rider is out", O-3) and plan R-66. DEFAULT (Master): a Cashier cannot close the day in that case — it needs `pos.day.close.override` (Owner, Manager) and a confirmation listing the riders (what carries over is written with the close: `pos_day_riders_carry`, money audit BUSINESS_DAY / CLOSE_RIDERS_OUT); carried hand-overs keep their order, slip and day; the late alert still fires; the bill is written when the rider pays, in the receiving day's shift; an order of a closed day is paid **only** through the rider receipt of an order out with a rider — ordinary pay later of a closed-day order stays refused (POS-3 `ORDER_DAY_CLOSED`) (10.2, 6.10) |

The earlier answers stand: PKQ-05 (Pay & Send; send first, pay later — a delivery may be paid before hand-over), PKQ-27 (a paid bill never changes), PKQ-31 (hand-over without Ready after the cashier confirms), PKQ-06 / PKQ-36 (the cashier closes his own shift seeing the figures), PKQ-07 (no tax now; a setting), PKQ-28 (Cashier may close the day).

---

## 1. Scope

### 1.1 In scope

**Delivery areas** (name, Urdu name, delivery charge, return minutes, sort order, active; Owner / Manager). **Delivery orders name their area**: the order takes the area's charge of that moment; Send, Pay & Send and pay later bill it as a "Delivery charge" line. **Delivery charge change** (PKQ-41): the cashier lowers or removes the charge of one unpaid delivery order not yet handed over, with a reason, recorded; the bill says "Delivery charge (changed)". **Riders** (name, phone, note, active; Owner / Manager). **Hand-over** of one or more Done-able delivery orders of the OPEN day to one active rider on one **rider slip**, unpaid (amount due = the bill of that moment) or paid before (nothing due); the hand-over marks each order Done (PKQ-31 confirmation when not Ready); optional **change** out of the giving cashier's own open shift (RIDER_CHANGE). **Rider outstanding** per rider = Σ amounts of his OUT hand-overs + his change not back, derived, live on every POS (POS_RIDER). **Payment received** (rider receipt) at **any** POS with the receiving cashier's own open shift: one or many of the rider's OUT orders, each paid in cash (default), card or online (one part each, the slip's amount), plus his change counted back; bills, payments and cash entries go into the receiving shift. The **"rider late" alert** scheduled at each hand-over's due time. The **outstanding list** and hand-over history for Owner / Manager. **Printing**: rider slip, the customer's bill copy with the delivery line, rider receipt (80 mm). **Day close with riders out** (PKQ-43): only a Manager / Owner (`pos.day.close.override`) after confirming the list; what the riders owe carries over and is received on a later day into that day's receiving shift; **tax setting** locked while unpaid bills are out with riders; shift figures show rider change and rider cash.

### 1.2 Out of scope (and the hook left for each)

| Out | Slice | Hook |
|---|---|---|
| A customer refuses the order, a rider loses money, cancelling or discounting an order OUT with a rider, discount on a delivery charge | POS-5 | POS-5 cancellation sets the hand-over to a new status (e.g. CANCELLED) by widening `pos_rider_handover.status` and its guard; discount: `pos_bill.discount_total` (still 0) is already in the rider bill's base |
| A rider who never comes back (his orders and change written off, his shortfall) | POS-5 / owner | his hand-overs stay OUT and carry over every confirmed day close; POS-5 cancellation (above) closes them |
| Rider ledger, commission, trips, map, assignment by distance, rider login / app | Delivery module (Q-024) | `pos_rider_slip` / `pos_rider_settlement` are append-only facts a ledger can read |
| Repeated "still late" alerts, escalation | later (O-5) | P1c escalation timers |
| Day report lines (rider cash, delivery charges, late returns), the list of delivery charge changes (PKQ-41), riders carried over a day close (PKQ-43) | POS-5 | bills carry `delivery_charge` and `rider_settlement_id`; hand-overs carry `due_at` / `settled_at`; `pos_delivery_charge_change` (old, new, by, reason, when); `pos_day_riders_carry` + money audit BUSINESS_DAY / CLOSE_RIDERS_OUT; a carried order's bill has the receiving day's `business_day_id`, its order keeps its own day (O-22) |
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
| `pos_order` (changed) | + `delivery_area_id`, `area_delivery_charge` | only DELIVERY has an area; no area → 0; a new DELIVERY order needs an **active** area of its branch and takes **its charge of that moment** as `area_delivery_charge`; neither column changes afterwards. The order's **delivery charge now** is `pos_order_delivery_charge(order_id)`: the newest `pos_delivery_charge_change`, else `area_delivery_charge` |
| `pos_delivery_charge_change` (PKQ-41) | one row per change: order, `change_no` (1, 2, … stamped), old, new, reason, changed by, when | only a DELIVERY order with an area, unpaid, never handed to a rider, no PENDING credit request (the guard locks the order); old = the charge now; 0 ≤ new ≤ `area_delivery_charge`, new ≠ old; reason 3 … 200; insert-only, never deleted |
| `pos_bill` (changed) | + `delivery_charge`, `rider_settlement_id` | `pos_bill_tax` / `pos_bill_total` CHECKs include the charge; the charge = `pos_order_delivery_charge` (the order's charge now); an order of a **closed** day is paid only by a rider receipt for an order OUT with that rider (PKQ-43; POS-3's guard re-created); an order OUT with a rider is paid **only** by a rider receipt of the same transaction, of that rider, in the receipt's shift, for the slip's amount; a receipt pays only orders OUT with its rider |
| `pos_rider_slip` | one hand-over action: number, day, rider, handed by, shift (the giver's own open shift, required with change), change amount, `change_settlement_id` | only in the OPEN day (day `FOR SHARE`), to an active rider; ≥ 1 hand-over and (change) its RIDER_CHANGE entry, checked at COMMIT; afterwards only the change coming back, once, in a receipt of the same rider and transaction; Idempotency-Key; never deleted |
| `pos_rider_handover` | one per delivery order (unique): slip, rider (= the slip's), order, day, area, return minutes and `due_at` (stamped: the slip's time + minutes), `paid_before`, the bill of that moment (subtotal, charge, tax snapshot, `amount_due`), status OUT / SETTLED, settlement | only for a DELIVERY order of the slip's day, **Done** (the hand-over marks it Done in its transaction), with no pending credit request; area and minutes = the order's area and its minutes now; the bill = the order's items, its charge and the tax setting now (setting `FOR SHARE`), or nothing due when paid; OUT → SETTLED once, by a receipt of this transaction for its rider, with its order's bill written in that receipt for `amount_due` (unless paid before); never changes afterwards; never deleted |
| `pos_rider_settlement` | rider receipt: number, rider, the receiving shift and cashier, orders total, change total, cash total, note | in the receiving cashier's **own OPEN** shift (R-61); ≥ 1 order or change; totals = what it settled; every bill it wrote is for an order it settled; every change taken back is a RIDER_CHANGE_BACK entry; cash total = cash parts + change (all checked at COMMIT); Idempotency-Key; insert-only |
| `pos_cash_entry` (changed) | + kinds RIDER_CHANGE (−, the slip's change, out of the slip's shift, never more than the drawer), RIDER_CHANGE_BACK (+, into the receipt's shift); + `rider_slip_id`, `rider_settlement_id` | one of each per slip; insert-only (POS-3) |
| `pos_doc_counter` (changed) | + kinds RIDER_SLIP, RIDER_RECEIPT | from 1, +1, each drawn number used (POS-3 deferred check, re-created) |
| `pos_business_day` (extra guard; POS-3 guard re-created) | | closed while any hand-over of the branch is OUT or any slip's change is not back **only** with a `pos_day_riders_carry` row written in the closing transaction by the closer, naming exactly what is out (PKQ-43); orders OUT with a rider are not "unpaid" for POS-3's check |
| `pos_day_riders_carry` (PKQ-43) | one row per day closed with riders out: day, `confirmed_by`, hand-overs out (count, amount due), change slips not back (count, amount) | written only while the day is OPEN, figures = what is out now (branch-wide); insert-only, never deleted |
| `pos_setting` (extra guard) | | tax mode / rate / label do not change while an unpaid bill is OUT with a rider |
| `pos_credit_request` (extra guard) | | no credit request for an order OUT with a rider |
| `pos_money_audit` (changed CHECKs) | + DELIVERY_AREA, RIDER (CREATE / UPDATE), RIDER_SLIP / HANDOVER, RIDER_RECEIPT / RECEIVE, ORDER / DELIVERY_CHARGE (PKQ-41), BUSINESS_DAY / CLOSE_RIDERS_OUT (PKQ-43) | append-only (POS-3) |
| `outbox_event`, `notification`, `notification_action` (changed CHECKs) | + entity type `POS_RIDER_HANDOVER` | `notification_action_token` unchanged (no lock-screen action) |
| `data_change` (changed CHECKs) | + type `POS_RIDER`, view permission `pos.rider.view` | 1 KB row limit (POS_RIDER ≈ 350 bytes) |

**Rider outstanding is never stored** [the task's guard]: it is `Σ amount_due` of his OUT hand-overs + `Σ change_amount` of his slips whose change is not back (two partial-index lookups, 2.5). Money `numeric(14,2)`; ids `uuid` made by the service; child rows reach parents through composite foreign keys with `branch_id`; nothing of POS-4 is ever deleted (triggers refuse DELETE / TRUNCATE for every role, the schema owner included).

**Design choice — guards beside, not inside, POS-2 / POS-3's.** Every new rule on an existing table is a **separate** trigger (`pos_order_delivery_guard`, `pos_bill_rider_guard`, `pos_cash_entry_rider_guard`, `pos_business_day_riders_guard`, `pos_setting_tax_riders_guard`, `pos_credit_request_rider_guard`), so POS-2's guard functions and most of POS-3's stay byte-identical and Down only drops triggers. PostgreSQL fires BEFORE triggers in name order: the POS-3 guards (`pos_bill_guard`, `pos_cash_entry_guard`, `pos_business_day_guard`, `pos_credit_request_guard`) run first (they lock the shift and check the POS-3 rules), the POS-4 ones after (`…_rider_…` sorts later); `pos_order_delivery_guard` sorts before `pos_order_guard` and is independent of it. Three POS-3 functions are re-created, each with POS-3's text and one change, and Down restores POS-3's text exactly (checked with `pg_dump`, 2.6): `pos_check_doc_counter_used` (its ELSE branch was COLLECTION), `pos_guard_bill` (PKQ-43: its "only an order of the OPEN day is paid" check lets through a bill that names a rider receipt for an order OUT with a rider) and `pos_guard_business_day` (PKQ-43: an order OUT with a rider is not "unpaid" at the close; the riders guard decides). A refusal from a trigger placed beside cannot be undone by a later one, so these two rules had to change inside the POS-3 functions.

**Design choice — the tax setting is locked while unpaid bills are out** [DEFAULT, O-16]. The rider collects the amount printed on his slip. POS-3's bill guard requires a bill to take the tax setting of the moment it is paid; rather than relax that guard for rider bills, the setting cannot change while an unpaid hand-over is OUT (`409 TAX_LOCKED_RIDERS_OUT`; database backstop). The hand-over reads the setting `FOR SHARE`, so a concurrent change waits or wins (2.6 races r4a / r4b). Hence the bill written at the receipt always equals the slip (`pos_bill_rider_guard`: total = `amount_due`).

**Design choice — a closed day's order is paid only through its rider (PKQ-43; POS-3 review MINOR-6 kept).** A Manager / Owner may close the day while riders are out; their hand-overs stay OUT with their own order, slip and day, and the money they bring later is received on the day they bring it, into that day's receiving shift: the bill is written there (its `business_day_id` is the shift's day, as POS-3's bill guard requires) and the order keeps its own day. POS-3's "only an order of the OPEN day is paid" stays for everything else: the re-created bill guard lets through only a bill that names a rider receipt **and** whose order is OUT with a rider; `pos_bill_rider_guard` then checks the receipt (this transaction, this rider, this shift, the slip's amount). Ordinary pay later, Pay & Send and credit approval of a closed-day order are refused as in POS-3 (`409 ORDER_DAY_CLOSED`). This is POS-3 O-28 "POS-4 changes the rule for riders", limited to riders.

**Design choice — the delivery charge change is a row, not an update of the order (PKQ-41).** POS-2's order guard refuses any change of a Done order, and a Done delivery order may still be unpaid and not handed over (pressed Done before the hand-over, or "Customer collected"). So the order keeps `area_delivery_charge` for ever, each change is an insert-only `pos_delivery_charge_change` row, and the charge the bill and the hand-over take is `pos_order_delivery_charge(order_id)` (one indexed lookup; used by the guards and by the service's reads). No POS-2 function changes.

### 2.2 Migration `backend/migrations/202612150010_pos_riders_delivery.sql` (copy exactly)

**Checked 2026-12-12** on PostgreSQL 16.15. Revision 1: throwaway `pos4arch_*` databases built from **all 30 repo migrations** at ab573cf (POS-1 … POS-3 as merged, incl. `202612140005` and the built `202612140010`) plus this file, `scripts/runtime-grants.sql` + 2.3 granted to a non-owner runtime role (all dropped afterwards): the happy path, **89 refusal cases + 11 controls**, 3 day-close refusals, **12 two-session races**, a three-writer contiguity run, the upgrade case, Down / Up (2.6). **Revision 2** (this text): throwaway `pos4arch2_*` databases built the same way from the 30 migrations at 127f978 plus this file (node-pg-migrate CLI, as `npm run migrate`): the changed SQL re-tested (2.6.1). Each migration runs in its own transaction (node-pg-migrate default; Down's `LOCK TABLE` needs it). **Upgrade:** run with **no OPEN business day**. POS-3's own pre-update block is skipped once `pos_bill` exists, so `scripts/pre-update-check.sql` gets a **POS-4 block** (built in this revision, 18): while `pos_bill` exists and `pos_rider` does not, an OPEN day prints "A business day is open: close it in POS (Business days) before this update" and `update.ps1` stops before changing anything (checked on a POS-3 database: the line appears with a day open, not after the close, not once POS-4 is installed). Then every DELIVERY order made before has no area and charge 0 and lies in a closed day (never handed over: the slip guard needs the OPEN day; the API answers `409 ORDER_HAS_NO_DELIVERY_AREA` before that, 6.6); existing bills keep `delivery_charge` 0 and pass the widened CHECKs (tested with a POS-3 bill taxed 16 %, revision 1 and 2).

```sql
-- Up Migration
-- POS-4 (docs/engineering/pos-4-contract.md; plan docs/engineering/pos-kds-purchaser-plan.md
-- B.6, POS-4; owner answers 2026-12-10 R-60 / R-61 (hand-over in the rider's
-- name; he pays at any POS into that cashier's account) and 2026-12-12
-- PKQ-09a (change for the rider from the giving cashier's drawer, added to
-- what he owes), PKQ-09b (the delivery charge depends on the delivery area),
-- PKQ-39 (Owner / Manager keep the riders list; the cashier picks the rider),
-- PKQ-40 (every area has its own return time; the late alert uses it),
-- PKQ-41 (the cashier may change or remove the delivery charge of one order,
-- with a reason, recorded), PKQ-43 (a Manager / Owner may close the day while
-- a rider is still out; what he owes carries to the next day and is received
-- on the day he brings it)): delivery areas (charge, return time), riders,
-- rider slips (one hand-over: one or more delivery orders and the change
-- given), hand-overs (one per order, OUT -> SETTLED), rider receipts (money
-- received from a rider at any POS, into the receiving cashier's open shift;
-- bills written there, also for an order of a day already closed), cash
-- entries RIDER_CHANGE / RIDER_CHANGE_BACK, orders get their delivery area
-- and the area's charge, delivery charge changes, bills their delivery
-- charge; the day is closed while a rider is out only with a confirmation of
-- what carries over; the tax setting does not change while unpaid bills are
-- out with riders; document numbers RIDER_SLIP / RIDER_RECEIPT; the money
-- audit, the notification entity POS_RIDER_HANDOVER and the live type
-- POS_RIDER. Rider outstanding is never stored: it is the sum of his OUT
-- hand-overs and his change not yet returned.
-- Additive: new tables, columns, functions and triggers. Re-created POS-3
-- functions (Down restores their POS-3 text): pos_check_doc_counter_used
-- (new kinds), pos_guard_bill (an order of a closed day is paid only by a
-- rider receipt, for an order out with that rider) and pos_guard_business_day
-- (orders out with a rider are not "unpaid" at the close; the riders guard
-- decides). CHECKs widened: pos_bill tax / total (with the delivery charge),
-- cash-entry kinds, money-audit kinds, document kinds, outbox / notification
-- entity types, data_change types. No existing row changes.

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
-- charge of that moment (PKQ-09b) as area_delivery_charge; a later change of
-- the area never changes it; neither column changes after the order is made.
-- Other order types have neither. (Orders made before this migration keep
-- NULL / 0.) The charge the bill takes is pos_order_delivery_charge(order):
-- the newest delivery charge change (3b), else area_delivery_charge.
ALTER TABLE pos_order
  ADD COLUMN delivery_area_id uuid,
  ADD COLUMN area_delivery_charge numeric(14,2) NOT NULL DEFAULT 0 CHECK (area_delivery_charge >= 0),
  ADD CONSTRAINT pos_order_delivery_area FOREIGN KEY (delivery_area_id, branch_id)
    REFERENCES pos_delivery_area (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_order_delivery_fields CHECK ((delivery_area_id IS NULL OR order_type = 'DELIVERY')
    AND (delivery_area_id IS NOT NULL OR area_delivery_charge = 0));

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
      IF NEW.area_delivery_charge <> a.delivery_charge THEN
        RAISE EXCEPTION 'A delivery order takes its area''s delivery charge of this moment (%)', a.delivery_charge;
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.delivery_area_id IS DISTINCT FROM OLD.delivery_area_id OR NEW.area_delivery_charge IS DISTINCT FROM OLD.area_delivery_charge THEN
    RAISE EXCEPTION 'An order keeps its delivery area and its area''s charge (a change of the charge is a delivery charge change)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_order_delivery_guard BEFORE INSERT OR UPDATE OF delivery_area_id, area_delivery_charge ON pos_order
FOR EACH ROW EXECUTE FUNCTION pos_guard_order_delivery();

-- 3b. Delivery charge changes (PKQ-41): the cashier lowers or removes the
-- charge of one delivery order, with a reason, while it is unpaid, not handed
-- to a rider and not waiting for a credit approval; never above the area's
-- charge the order took. One row per change (old, new, by, reason, when);
-- insert-only; the newest row is the order's charge.
CREATE TABLE pos_delivery_charge_change (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  order_id uuid NOT NULL,
  change_no integer NOT NULL DEFAULT 1 CHECK (change_no > 0),
  old_charge numeric(14,2) NOT NULL CHECK (old_charge >= 0),
  new_charge numeric(14,2) NOT NULL CHECK (new_charge >= 0),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 200 AND reason = btrim(reason)),
  changed_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_delivery_charge_change_no_unique UNIQUE (order_id, change_no),
  CONSTRAINT pos_delivery_charge_change_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_delivery_charge_change_changes CHECK (new_charge <> old_charge)
);
CREATE INDEX pos_delivery_charge_change_branch_idx ON pos_delivery_charge_change (branch_id, changed_at DESC, id DESC);

CREATE FUNCTION pos_order_delivery_charge(p_order_id uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT c.new_charge FROM pos_delivery_charge_change c WHERE c.order_id = p_order_id
                   ORDER BY c.change_no DESC LIMIT 1),
                  (SELECT o.area_delivery_charge FROM pos_order o WHERE o.id = p_order_id))
$$;

CREATE FUNCTION pos_guard_delivery_charge_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o record;
  charge_now numeric(14,2);
BEGIN
  SELECT order_type, delivery_area_id, area_delivery_charge, paid_at INTO o FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
  IF o.order_type IS DISTINCT FROM 'DELIVERY' OR o.delivery_area_id IS NULL THEN
    RAISE EXCEPTION 'Only the delivery charge of a delivery order with a delivery area is changed (PKQ-41)';
  END IF;
  IF o.paid_at IS NOT NULL THEN
    RAISE EXCEPTION 'The delivery charge of a paid order never changes (PKQ-41)';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_rider_handover WHERE order_id = NEW.order_id) THEN
    RAISE EXCEPTION 'The delivery charge of an order handed to a rider does not change (PKQ-41)';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'The delivery charge does not change while a credit approval waits';
  END IF;
  charge_now := pos_order_delivery_charge(NEW.order_id);
  IF NEW.old_charge <> charge_now THEN
    RAISE EXCEPTION 'A delivery charge change starts from the order''s charge now (%)', charge_now;
  END IF;
  IF NEW.new_charge > o.area_delivery_charge THEN
    RAISE EXCEPTION 'A delivery charge is lowered or removed, never raised above its area''s charge (%)', o.area_delivery_charge;
  END IF;
  NEW.change_no := COALESCE((SELECT max(c.change_no) FROM pos_delivery_charge_change c WHERE c.order_id = NEW.order_id), 0) + 1;
  NEW.created_tx := pg_current_xact_id();
  NEW.changed_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_delivery_charge_change_guard BEFORE INSERT ON pos_delivery_charge_change
FOR EACH ROW EXECUTE FUNCTION pos_guard_delivery_charge_change();
CREATE TRIGGER pos_delivery_charge_change_immutable BEFORE UPDATE OR DELETE ON pos_delivery_charge_change
FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_delivery_charge_change_no_truncate BEFORE TRUNCATE ON pos_delivery_charge_change
FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 4. Bills: the delivery charge (the order's charge when it is paid,
-- pos_order_delivery_charge) is a line of its own, in the tax base (DEFAULT)
-- and in the total. rider_settlement_id: the rider receipt that wrote the
-- bill (5c).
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
CREATE INDEX pos_rider_slip_change_out_branch_idx ON pos_rider_slip (branch_id) WHERE change_amount > 0 AND change_settlement_id IS NULL;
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
-- order -> tickets -> delivery area -> hand-over -> slip -> POS setting ->
-- document counter.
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
    SELECT order_type, business_day_id, kitchen_status, paid_at, items_total, delivery_area_id INTO o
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
    -- FOR SHARE (lock order 2.4: ... tickets -> delivery area -> hand-over):
    -- an area edit waits for the hand-over, or the hand-over for the edit.
    SELECT return_minutes INTO minutes FROM pos_delivery_area WHERE id = NEW.delivery_area_id FOR SHARE;
    IF NEW.return_minutes IS DISTINCT FROM minutes THEN
      RAISE EXCEPTION 'A hand-over takes its area''s return time of this moment (% minutes)', minutes;
    END IF;
    IF NEW.paid_before <> (o.paid_at IS NOT NULL) THEN
      RAISE EXCEPTION 'paid_before states whether the order is paid at hand-over';
    END IF;
    IF NOT NEW.paid_before THEN
      SELECT tax_mode, tax_rate, tax_label INTO st FROM pos_setting WHERE branch_id = NEW.branch_id FOR SHARE;
      IF NEW.subtotal <> o.items_total OR NEW.delivery_charge <> pos_order_delivery_charge(NEW.order_id)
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

-- Bills. POS-3's pos_guard_bill is re-created with one change (PKQ-43): an
-- order of a closed day is still refused, except by a rider receipt for an
-- order out with a rider (the receipt is written in the receiving day's
-- shift; pos_guard_bill_rider below checks the receipt). Everything else is
-- POS-3's text.
CREATE OR REPLACE FUNCTION pos_guard_bill() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF ord.day_status IS DISTINCT FROM 'OPEN' AND NOT (NEW.rider_settlement_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM pos_rider_handover h WHERE h.order_id = NEW.order_id AND h.status = 'OUT')) THEN
    RAISE EXCEPTION 'Only an order of the OPEN business day is paid; an order out with a rider is paid by his rider receipt, also after its day is closed (PKQ-43)';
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

-- Then (pos_bill_rider_guard sorts after pos_bill_guard): the delivery charge
-- is the order's charge now; an order OUT with a rider is paid only by a rider receipt of
-- this transaction, for that rider, in the receipt's shift, for the slip's
-- amount (R-61); a rider receipt pays only orders OUT with its rider.
CREATE FUNCTION pos_guard_bill_rider() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  charge numeric(14,2);
  h record;
  t record;
BEGIN
  charge := pos_order_delivery_charge(NEW.order_id);
  IF NEW.delivery_charge IS DISTINCT FROM charge THEN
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

-- 9. Business day (PKQ-43, 2026-12-12; replaces the Master DEFAULT "not
-- closed while a rider is out"): the day may be closed while orders are out
-- with riders or a rider's change is not back (of this day or of an earlier
-- one), but only with a confirmation of what carries over, written in the
-- closing transaction by the closer (the API lets only holders of
-- pos.day.close.override confirm). The carried hand-overs keep their order and
-- day; their bills are written when the rider pays, in that day's receiving
-- shift (pos_guard_bill above). POS-3's day guard is re-created with one
-- change: an order out with a rider is not "unpaid" at the close.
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
    IF EXISTS (SELECT 1 FROM pos_order o WHERE o.business_day_id = NEW.id AND o.paid_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM pos_rider_handover h WHERE h.order_id = o.id AND h.status = 'OUT')) THEN
      RAISE EXCEPTION 'A business day with unpaid orders cannot be closed';
    END IF;
    NEW.closed_at := clock_timestamp();
  ELSIF NEW.last_token NOT IN (OLD.last_token, OLD.last_token + 1) THEN
    RAISE EXCEPTION 'The token counter grows by one per order';
  END IF;
  RETURN NEW;
END $$;

CREATE TABLE pos_day_riders_carry (
  business_day_id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  confirmed_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  handover_count integer NOT NULL CHECK (handover_count >= 0),
  orders_due numeric(14,2) NOT NULL CHECK (orders_due >= 0),
  change_count integer NOT NULL CHECK (change_count >= 0),
  change_out numeric(14,2) NOT NULL CHECK (change_out >= 0),
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_day_riders_carry_day FOREIGN KEY (business_day_id, branch_id) REFERENCES pos_business_day (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_day_riders_carry_something CHECK (handover_count + change_count > 0)
);

CREATE FUNCTION pos_riders_out_matches(p_branch_id text, p_handovers integer, p_orders_due numeric, p_changes integer, p_change_out numeric)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT (SELECT count(*) FROM pos_rider_handover WHERE branch_id = p_branch_id AND status = 'OUT') = p_handovers
     AND (SELECT COALESCE(sum(amount_due), 0) FROM pos_rider_handover WHERE branch_id = p_branch_id AND status = 'OUT') = p_orders_due
     AND (SELECT count(*) FROM pos_rider_slip WHERE branch_id = p_branch_id AND change_amount > 0 AND change_settlement_id IS NULL) = p_changes
     AND (SELECT COALESCE(sum(change_amount), 0) FROM pos_rider_slip
          WHERE branch_id = p_branch_id AND change_amount > 0 AND change_settlement_id IS NULL) = p_change_out
$$;

CREATE FUNCTION pos_guard_day_riders_carry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  day_status text;
BEGIN
  SELECT status INTO day_status FROM pos_business_day WHERE id = NEW.business_day_id AND branch_id = NEW.branch_id FOR UPDATE;
  IF day_status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'What carries over is confirmed while closing the OPEN business day';
  END IF;
  IF NOT pos_riders_out_matches(NEW.branch_id, NEW.handover_count, NEW.orders_due, NEW.change_count, NEW.change_out) THEN
    RAISE EXCEPTION 'The confirmation names exactly the orders and change out with riders now';
  END IF;
  NEW.created_tx := pg_current_xact_id();
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_day_riders_carry_guard BEFORE INSERT ON pos_day_riders_carry FOR EACH ROW EXECUTE FUNCTION pos_guard_day_riders_carry();
CREATE TRIGGER pos_day_riders_carry_immutable BEFORE UPDATE OR DELETE ON pos_day_riders_carry FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_day_riders_carry_no_truncate BEFORE TRUNCATE ON pos_day_riders_carry FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- Runs after POS-2 / POS-3's day guard (trigger names in order).
CREATE FUNCTION pos_guard_business_day_riders() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  k record;
BEGIN
  IF OLD.status = 'OPEN' AND NEW.status = 'CLOSED'
     AND (EXISTS (SELECT 1 FROM pos_rider_handover WHERE branch_id = NEW.branch_id AND status = 'OUT')
          OR EXISTS (SELECT 1 FROM pos_rider_slip WHERE branch_id = NEW.branch_id AND change_amount > 0 AND change_settlement_id IS NULL)) THEN
    SELECT confirmed_by, created_tx, handover_count, orders_due, change_count, change_out INTO k
      FROM pos_day_riders_carry WHERE business_day_id = NEW.id;
    IF NOT FOUND OR k.created_tx <> pg_current_xact_id() OR k.confirmed_by IS DISTINCT FROM NEW.closed_by
       OR NOT pos_riders_out_matches(NEW.branch_id, k.handover_count, k.orders_due, k.change_count, k.change_out) THEN
      RAISE EXCEPTION 'A business day with orders or change still out with riders is closed only with a Manager''s confirmation of what carries over (PKQ-43)';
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
-- (RECEIVE), delivery charge changes (ORDER / DELIVERY_CHARGE, PKQ-41), a day
-- closed with riders out (BUSINESS_DAY / CLOSE_RIDERS_OUT, PKQ-43).
ALTER TABLE pos_money_audit
  DROP CONSTRAINT pos_money_audit_entity_type_check,
  ADD CONSTRAINT pos_money_audit_entity_type_check CHECK (entity_type IN ('SHIFT', 'BILL', 'CUSTOMER', 'PAYMENT_METHOD', 'CREDIT_REQUEST',
    'COLLECTION', 'DELIVERY_AREA', 'RIDER', 'RIDER_SLIP', 'RIDER_RECEIPT', 'ORDER', 'BUSINESS_DAY')),
  DROP CONSTRAINT pos_money_audit_action_check,
  ADD CONSTRAINT pos_money_audit_action_check CHECK (action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW', 'PAY', 'REPRINT', 'CREATE',
    'UPDATE', 'OPENING_BALANCE', 'REQUEST', 'APPROVE', 'REJECT', 'CANCEL', 'COLLECT', 'HANDOVER', 'RECEIVE', 'DELIVERY_CHARGE',
    'CLOSE_RIDERS_OUT')),
  DROP CONSTRAINT pos_money_audit_action,
  ADD CONSTRAINT pos_money_audit_action CHECK (CASE entity_type
    WHEN 'SHIFT' THEN action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW')
    WHEN 'BILL' THEN action IN ('PAY', 'REPRINT')
    WHEN 'CUSTOMER' THEN action IN ('CREATE', 'UPDATE', 'OPENING_BALANCE')
    WHEN 'CREDIT_REQUEST' THEN action IN ('REQUEST', 'APPROVE', 'REJECT', 'CANCEL')
    WHEN 'COLLECTION' THEN action = 'COLLECT'
    WHEN 'RIDER_SLIP' THEN action = 'HANDOVER'
    WHEN 'RIDER_RECEIPT' THEN action = 'RECEIVE'
    WHEN 'ORDER' THEN action = 'DELIVERY_CHARGE'
    WHEN 'BUSINESS_DAY' THEN action = 'CLOSE_RIDERS_OUT'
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
-- (ADR-0015); Cashier with view, hand-over, receive (PKQ-39: the cashier
-- assigns the rider) and the delivery charge change (PKQ-41; an Owner can
-- take it from one person on the matrix), not with closing the day while
-- riders are out (PKQ-43: Manager / Owner); Store Keeper, Kitchen and Station
-- with none.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'pos.rider.view'), ('MANAGER', 'pos.rider.manage'), ('MANAGER', 'pos.delivery.handover'),
  ('MANAGER', 'pos.rider.receive'), ('MANAGER', 'pos.rider.alert'), ('MANAGER', 'pos.delivery.charge.edit'),
  ('MANAGER', 'pos.day.close.override'),
  ('CASHIER', 'pos.rider.view'), ('CASHIER', 'pos.delivery.handover'), ('CASHIER', 'pos.rider.receive'),
  ('CASHIER', 'pos.delivery.charge.edit')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once any POS-4 record exists: a delivery
-- area, rider, slip, hand-over, rider receipt, rider cash entry, rider
-- document number, delivery charge change, day closed with riders out,
-- money-audit row of a POS-4 kind, a "rider late" notification, a POS_RIDER
-- live row, or a per-user override of a POS-4 code. Otherwise it removes the
-- POS-4 objects and seeds and restores every POS-3 check and function
-- exactly.
LOCK TABLE pos_setting, pos_business_day, pos_order, pos_bill, pos_cash_entry, pos_doc_counter, pos_money_audit, pos_credit_request,
  outbox_event, notification, notification_action, data_change, user_permission_override, pos_delivery_charge_change,
  pos_day_riders_carry IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_rider_slip) OR EXISTS (SELECT 1 FROM pos_rider_handover) OR EXISTS (SELECT 1 FROM pos_rider_settlement)
     OR EXISTS (SELECT 1 FROM pos_cash_entry WHERE rider_slip_id IS NOT NULL OR rider_settlement_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_doc_counter WHERE doc_kind IN ('RIDER_SLIP', 'RIDER_RECEIPT')) THEN
    RAISE EXCEPTION 'Rollback of POS-4 refused: rider hand-overs or receipts exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_delivery_area) OR EXISTS (SELECT 1 FROM pos_rider)
     OR EXISTS (SELECT 1 FROM pos_order WHERE delivery_area_id IS NOT NULL OR area_delivery_charge <> 0)
     OR EXISTS (SELECT 1 FROM pos_bill WHERE delivery_charge <> 0 OR rider_settlement_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_delivery_charge_change) OR EXISTS (SELECT 1 FROM pos_day_riders_carry) THEN
    RAISE EXCEPTION 'Rollback of POS-4 refused: delivery areas or riders exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_money_audit WHERE entity_type IN ('DELIVERY_AREA', 'RIDER', 'RIDER_SLIP', 'RIDER_RECEIPT', 'ORDER',
       'BUSINESS_DAY')) THEN
    RAISE EXCEPTION 'Rollback of POS-4 refused: the money audit has POS-4 rows';
  END IF;
  IF EXISTS (SELECT 1 FROM outbox_event WHERE entity_type = 'POS_RIDER_HANDOVER')
     OR EXISTS (SELECT 1 FROM notification WHERE entity_type = 'POS_RIDER_HANDOVER')
     OR EXISTS (SELECT 1 FROM notification_action WHERE entity_type = 'POS_RIDER_HANDOVER')
     OR EXISTS (SELECT 1 FROM data_change WHERE entity_type = 'POS_RIDER') THEN
    RAISE EXCEPTION 'Rollback of POS-4 refused: rider notifications or live rows exist';
  END IF;
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('pos.rider.view', 'pos.rider.manage',
       'pos.delivery.handover', 'pos.rider.receive', 'pos.rider.alert', 'pos.delivery.charge.edit', 'pos.day.close.override')) THEN
    RAISE EXCEPTION 'Rollback of POS-4 refused: per-user overrides of POS-4 permissions exist; an Owner must remove them first';
  END IF;
END $$;

DELETE FROM role_permission WHERE permission_code IN ('pos.rider.view', 'pos.rider.manage', 'pos.delivery.handover',
  'pos.rider.receive', 'pos.rider.alert', 'pos.delivery.charge.edit', 'pos.day.close.override');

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
DROP TABLE pos_day_riders_carry;
DROP FUNCTION pos_guard_day_riders_carry();
DROP FUNCTION pos_riders_out_matches(text, integer, numeric, integer, numeric);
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
CREATE OR REPLACE FUNCTION pos_guard_bill() RETURNS trigger LANGUAGE plpgsql AS $$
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

DROP TABLE pos_delivery_charge_change;
DROP FUNCTION pos_guard_delivery_charge_change();
DROP FUNCTION pos_order_delivery_charge(uuid);
DROP TRIGGER pos_order_delivery_guard ON pos_order;
DROP FUNCTION pos_guard_order_delivery();
ALTER TABLE pos_order
  DROP CONSTRAINT pos_order_delivery_fields,
  DROP CONSTRAINT pos_order_delivery_area,
  DROP COLUMN area_delivery_charge,
  DROP COLUMN delivery_area_id;

DROP TABLE pos_rider;
DROP FUNCTION pos_guard_rider();
DROP TABLE pos_delivery_area;
```

Notes for the backend agent:

- The trigger messages are a backstop. The service checks every rule first and answers the codes of 6.12; a trigger message reaching a client is a bug (500), except a lost race on a unique index, mapped by constraint name: `pos_delivery_area_name_key_unique` → `409 DUPLICATE_DELIVERY_AREA_NAME`, `pos_rider_name_key_unique` → `409 DUPLICATE_RIDER_NAME`, `pos_rider_handover_one_per_order` → `409 ALREADY_HANDED_OVER` (re-read the hand-over), `pos_bill_one_per_order` inside a receipt → `409 HANDOVER_NOT_OUT`, `pos_rider_slip_request_unique` / `pos_rider_settlement_request_unique` → read the stored row and replay (6.1).
- `mapRiderRace` [technical] maps the guard messages of a race the service's own checks could not see (the tax setting changed between the read and the `FOR SHARE`, a rider switched off, the day closing, the drawer emptied by a concurrent cash out): "The tax setting cannot change …" / "records its order's bill of this moment" → `409 BILL_TOTAL_CHANGED`; "only to an active rider" → `409 RIDER_INACTIVE`; "only in the OPEN business day" → `409 NO_OPEN_DAY`; "Change for a rider cannot be more than the cash in the drawer" → `409 CHANGE_EXCEEDS_DRAWER`; "out with a rider" in pay later → `409 ORDER_WITH_RIDER`. Order create (Send, Pay & Send; review MINOR-2: the area is read without a lock, so an area edit can commit between the read and the insert): "takes its area's delivery charge of this moment" → `409 DELIVERY_CHARGE_CHANGED` (re-read the area for the body); "names an active delivery area" → `409 DELIVERY_AREA_INACTIVE`. Delivery charge change (6.4.1): "never changes" / "handed to a rider" / "while a credit approval waits" / "starts from the order's charge now" → the matching 409 of 6.4.1 after re-reading the order (the service locks the order first, so these are backstops only). Day close (6.10): "names exactly the orders and change out with riders now" / "closed only with a Manager's confirmation" → `409 DAY_HAS_RIDERS_OUT` with the lists read again. Anything else is a 500. A return time changed during a hand-over is **not** mapped: the hand-over locks the areas `FOR SHARE` before it reads their minutes (2.4 step 7a), so it waits for the edit and takes the new time, or the edit waits for it (2.6.1 races).
- Stamped by triggers (no grant): `change_no`, `changed_at` (charge changes), `created_at`, `updated_at` (areas through POS-3's `pos_guard_money_master`, riders through `pos_guard_rider`), `handed_at`, `created_tx`, `due_at`, `settled_at`, `change_returned_at`, `settled_tx`. Read them back with `RETURNING` (`due_at` is needed for the alert, 9.2).
- **Write order inside one transaction** (the guards depend on it). Hand-over: slip → per order (id order): POS-2 Done (lines / tickets Ready, order DONE, order audit) → hand-over row → then the RIDER_CHANGE cash entry → audit → outbox (per hand-over) → live. Receipt: settlement → per hand-over (order id order): bill → payment → SALE entry (cash) → `paid_at` (POS-3 `writeBill`, with `riderSettlementId`) → hand-over SETTLED → outbox resolve → then per slip: `change_settlement_id` → RIDER_CHANGE_BACK entry → audit → live.
- The deferred checks (`pos_rider_slip_state`, `pos_rider_settlement_state`) run at COMMIT; a refusal there rolls everything back, including the order Done of the hand-over.
- **The charge the bill and the hand-over take** is `pos_order_delivery_charge(order_id)`, read **after** the order is locked (pay later, Approve, hand-over, receipt's hand-over snapshot), never `area_delivery_charge` alone; Pay & Send creates the order in its own transaction, so there it equals `area_delivery_charge`. Every read shape that shows an order's charge (`PosOrder.delivery_charge`, `Bill`, `Receipt`, the unpaid list's bill total) uses the function; `delivery_charge_changed` = a `pos_delivery_charge_change` row exists for the order.
- **Delivery charge change write order** (6.4.1): lock the order → checks → insert the `pos_delivery_charge_change` row (`old_charge` = the charge now) → money audit ORDER / DELIVERY_CHARGE → live (the order's POS_ORDER row republished, version bump only) — one transaction.
- **Day close with riders out write order** (6.10): lock the day → POS-2 / POS-3 / POS-4 checks → insert `pos_day_riders_carry` (the figures the closer confirmed) → money audit BUSINESS_DAY / CLOSE_RIDERS_OUT (the riders' list) → close the day (`closed_by` = the same user) — one transaction.

### 2.3 Runtime grants — append to `backend/scripts/runtime-grants.sql`

```sql
-- POS-4 (migration 202612150010_pos_riders_delivery, docs/engineering/pos-4-contract.md 2.3).
-- Insert the columns the service sets; update only what the guards allow to
-- change. Stamped by triggers (no grant): created_at, updated_at, handed_at,
-- created_tx, due_at, settled_at, change_returned_at, settled_tx, change_no, changed_at. No DELETE or TRUNCATE.
GRANT SELECT ON pos_delivery_area, pos_rider, pos_rider_slip, pos_rider_handover, pos_rider_settlement, pos_delivery_charge_change,
  pos_day_riders_carry TO :"runtime_role";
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
-- Orders: the delivery area and the area's charge are set once, at insert;
-- a change of the charge is a row of pos_delivery_charge_change (PKQ-41).
GRANT INSERT (delivery_area_id, area_delivery_charge) ON pos_order TO :"runtime_role";
GRANT INSERT (id, branch_id, order_id, old_charge, new_charge, reason, changed_by) ON pos_delivery_charge_change TO :"runtime_role";
-- A day closed with riders out (PKQ-43): the confirmation of what carries over.
GRANT INSERT (business_day_id, branch_id, confirmed_by, handover_count, orders_due, change_count, change_out)
  ON pos_day_riders_carry TO :"runtime_role";
GRANT INSERT (delivery_charge, rider_settlement_id) ON pos_bill TO :"runtime_role";
GRANT INSERT (rider_slip_id, rider_settlement_id) ON pos_cash_entry TO :"runtime_role";
```

Without these grants every POS-4 write fails with a permission error. The outbox, notification and `data_change` tables keep their grants (the runtime role already inserts `outbox_event` with any column, including `next_attempt_at`).

### 2.4 Lock order and write order (one order everywhere; no deadlock between actions)

**Lock order** (extends POS-3 2.4: shift → business day → order counter → order → tickets → credit request → customer → document counter):
**shift → business day → order counter → rider → order → tickets → delivery area (`FOR SHARE`) → rider hand-over → rider slip → credit request → customer → POS setting (`FOR SHARE`) → document counter.** An action takes only the locks it needs, always in this order; several rows of one kind are locked in id order. Document counter rows: a receipt draws **RIDER_RECEIPT before BILL**; a hand-over draws RIDER_SLIP only. No other action locks a rider after an order: pay later, add items and Done read the hand-over **after** locking the order (every write of a hand-over locks its order first), so they need no rider lock.

| Action | Transaction steps (in this order) |
|---|---|
| **Hand-over** (6.6, 7) | (1) advisory lock `pos-rider-handover:<branch>:<user>:<key>`, read `pos_rider_slip` by (branch, `handed_by`, `request_key`): same hash → replay (7.3), other hash → `409 IDEMPOTENCY_CONFLICT`; (2) plain reads: rider and orders of the branch (`404 POS_RIDER_NOT_FOUND` / `POS_ORDER_NOT_FOUND`); (3) change > 0: lock the caller's OPEN shift `FOR UPDATE` (`409 NO_OPEN_SHIFT`); (4) the OPEN day `FOR SHARE` (`409 NO_OPEN_DAY`); (5) the rider `FOR UPDATE` (`409 RIDER_INACTIVE`); (6) the orders `FOR UPDATE` in id order: DELIVERY (`409 NOT_A_DELIVERY_ORDER`), the OPEN day (`409 ORDER_DAY_CLOSED`), a delivery area (`409 ORDER_HAS_NO_DELIVERY_AREA`: an order made before POS-4; the dialog never offers one), no hand-over (`409 ALREADY_HANDED_OVER`), no PENDING credit request (`409 CREDIT_APPROVAL_PENDING`); (7) their tickets `FOR UPDATE` (POS-2 Done): not Ready without `confirm_not_ready` → `409 ORDER_NOT_READY` with every order's open tickets; (7a) their delivery areas `FOR SHARE` in id order, then read each area's return minutes (review MINOR-2: an area edit waits for the hand-over or the hand-over for the edit, so the guard's "return time of this moment" always agrees); (8) `pos_setting` `FOR SHARE`; compute each unpaid order's bill (5.1); (9) change: drawer = Σ the shift's entries; change > drawer → `409 CHANGE_EXCEEDS_DRAWER` (`expected_cash`); (10) draw RIDER_SLIP; insert the slip; per order: POS-2 Done write (only when not yet Done; audit ORDER / DONE with `via: 'RIDER_HANDOVER'`), hand-over row (`RETURNING due_at`), outbox `pos.rider_overdue` with `notBefore = due_at` (9.2); RIDER_CHANGE entry; audit RIDER_SLIP / HANDOVER; (11) live: POS_ORDER rows, KDS_TICKET cards of the Done orders, POS_RIDER row — **last**; COMMIT |
| **Rider receipt** (6.7, 8) | (1) advisory lock `pos-rider-receipt:<branch>:<user>:<key>`, read `pos_rider_settlement` by (branch, `received_by`, `request_key`): replay / `409 IDEMPOTENCY_CONFLICT`; (2) plain reads: rider, hand-overs, slips of the branch (`404`); (3) lock the caller's OPEN shift `FOR UPDATE` (`409 NO_OPEN_SHIFT`); (4) the rider `FOR UPDATE`; (5) the hand-overs' orders `FOR UPDATE` in id order (no "OPEN day" check: an order OUT with a rider is received on any later day, PKQ-43); (6) the hand-overs `FOR UPDATE` in id order: this rider (`409 HANDOVER_OTHER_RIDER`), OUT (`409 HANDOVER_NOT_OUT` with who received it, where and when); (7) the slips `FOR UPDATE` in id order: this rider, change > 0 and not back (`409 CHANGE_NOT_OUT`); (8) the methods (no lock): active (`409 PAYMENT_METHOD_INACTIVE`), CASH / CARD / ONLINE only (`400`), reference when required (`409 REFERENCE_REQUIRED`); totals; ≠ `expected_total` → `409 RIDER_TOTAL_CHANGED` (with the current `RiderOutstanding`); (9) draw RIDER_RECEIPT; insert the settlement; per hand-over in order-id order: `writeBill` (draws BILL; bill with `rider_settlement_id`, the hand-over's figures and tax snapshot; one part; SALE entry for cash; `paid_at`; audit BILL / PAY), hand-over → SETTLED, outbox `pos.rider_overdue_resolved`; per slip: `change_settlement_id`, RIDER_CHANGE_BACK entry; audit RIDER_RECEIPT / RECEIVE; (10) live: POS_ORDER rows, POS_RIDER row — **last**; COMMIT |
| **Pay later / Pay & Send / credit request** (POS-3, extended) | after locking the order (POS-3 step 3), in this order: paid → `409 ORDER_ALREADY_PAID`; an OUT hand-over → `409 ORDER_WITH_RIDER` (`rider_name`, `handover_id`), also when its day is closed; its day not OPEN → `409 ORDER_DAY_CLOSED` (POS-3, unchanged). The bill takes `pos_order_delivery_charge` read after the lock |
| **Delivery charge change** (6.4.1, PKQ-41) | (1) plain read of the order (branch; `404 POS_ORDER_NOT_FOUND`); (2) lock the order `FOR UPDATE`; DELIVERY (`409 NOT_A_DELIVERY_ORDER`), with an area (`409 ORDER_HAS_NO_DELIVERY_AREA`), unpaid (`409 ORDER_ALREADY_PAID`), no hand-over (`409 ALREADY_HANDED_OVER`), no PENDING credit request (`409 CREDIT_APPROVAL_PENDING`); (3) charge now = `pos_order_delivery_charge`; the body's `delivery_charge` = charge now → `200` with the order, nothing written (a retry after success lands here); charge now ≠ `expected_delivery_charge` → `409 DELIVERY_CHARGE_CHANGED`; new > `area_delivery_charge` → `409 DELIVERY_CHARGE_ABOVE_AREA`; (4) insert the change row, money audit ORDER / DELIVERY_CHARGE; (5) live: POS_ORDER row (version bump) — **last**; COMMIT. Locks only the order, after nothing else: no deadlock with pay later, hand-over or credit request (each locks the order first) |
| **Order create / Pay & Send** (POS-2 / POS-3, extended) | inside `createOrderInTransaction`, before the order insert (no extra lock): DELIVERY → read the area (branch, active: `404 DELIVERY_AREA_NOT_FOUND` / `409 DELIVERY_AREA_INACTIVE`), its charge ≠ the body's `expected_delivery_charge` → `409 DELIVERY_CHARGE_CHANGED` (`delivery_area`); insert the order with `delivery_area_id`, `area_delivery_charge`; with `delivery_charge_change` (6.4): right after the order insert, the change row and its audit, before Pay & Send's bill (the order is already locked by its own insert) |
| **Bill settings** (POS-3 6.9, extended) | lock `pos_setting` `FOR UPDATE`; the tax changes and an unpaid hand-over is OUT → `409 TAX_LOCKED_RIDERS_OUT` (`count`) |
| **Rider / area create, edit** | (edit) lock the row; write; audit RIDER / DELIVERY_AREA CREATE or UPDATE; a rider edit publishes its POS_RIDER row |
| **Day close** (POS-3 6.11, extended; PKQ-43) | lock the day `FOR UPDATE`; read what is out with riders (branch-wide: every OUT hand-over and every change not back, of any day); blockers in the order of 6.10 → `409`; riders out are accepted only from a holder of `pos.day.close.override` whose body's `riders_out_confirm` equals what is out now; then insert `pos_day_riders_carry`, money audit BUSINESS_DAY / CLOSE_RIDERS_OUT, close. No other lock is needed: a hand-over needs the day `FOR SHARE` (it waits and is then refused, day CLOSED), and a rider receipt needs an OPEN shift, which itself refuses the close (`DAY_HAS_OPEN_SHIFTS`), so what is out cannot change under a successful close |
| **Done of a delivery order** (POS-2 6.7) | unchanged; a delivery order Done without a rider (the customer fetched it) is not on any rider |

### 2.5 Indexes and expected sizes

Expected [technical estimate]: ≤ 30 delivery areas, ≤ 30 riders, ≤ 400 delivery orders a day, ≤ 150 slips a day (1 – 4 orders each), ≤ 40 hand-overs OUT at once, ≤ 300 rider receipts a day. Indexes in the migration: OUT hand-overs by rider (`(rider_id, due_at, id) WHERE status = 'OUT'`: the outstanding of one rider, the receive dialog, the POS_RIDER row), by branch (the outstanding list, the tax lock, the day close, which is branch-wide since PKQ-43); change not back by rider and by branch (partial); hand-overs by day (history list), slip, settlement; delivery charge changes by order (unique `(order_id, change_no)`: the charge now) and by branch and time (POS-5 list); slips by day and shift; receipts by rider, shift and branch; bills and cash entries by receipt (partial). All the hot reads touch only OUT rows (2.6: the six-rider outstanding statement 0.28 ms with 1 900 hand-overs in the table).

### 2.6 What was run on PostgreSQL (2026-12-12)

Revision 1 (the SQL of 127f978). Where revision 2 changed the SQL, the cases were re-run (2.6.1); the "Day close, in sequence" bullet below describes revision 1's rule (no close while a rider is out), which PKQ-43 replaced.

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

### 2.6.1 Revision 2, re-run of the changed SQL (2026-12-12)

Throwaway databases `pos4arch2_*` (all dropped afterwards): the 30 repo migrations at 127f978 plus 2.2 of this revision through the node-pg-migrate CLI (as `npm run migrate`), `scripts/runtime-grants.sql` + 2.3 granted to a non-owner runtime role; an owner-run fixture (Owner, Manager, two Cashiers, one Pizza at 850, two counters, Cash / Card / JazzCash) and helper functions run **as the runtime role** that write what the service writes (order + ticket + line, POS-2 Done, shift + FLOAT, POS-3 bill / payment / SALE / `paid_at`, slip + hand-overs (areas read `FOR SHARE`) + RIDER_CHANGE, receipt + bills + SETTLED + change back, charge change, day close with the carry row). Every refusal below was checked against its message, CHECK or grant (a further database `pos4arch2_s3`: an order, its charge change to 0 and its bill in **one** transaction, as Pay & Send with `delivery_charge_change` will write them → bill 0 / 850):

- **PKQ-41 charge change** (order Gulberg, charge 150): 150 → 100 "Near home" (charge now 100, `area_delivery_charge` stays 150); refused: raising to 200 ("never raised above its area's charge (150.00)"), no reason (NOT NULL), reason of 2 characters and a reason with spaces around it (CHECK), the same value (CHECK `…_changes`), a negative charge, an `old_charge` that is not the charge now ("starts from the order's charge now (100.00)"), a takeaway, the runtime writing `change_no`, updating or deleting a change, setting `area_delivery_charge` later (no grant), the owner setting it (guard); control: back up to 150 (= the area's charge). Then 100 → 0 "Old customer": rows 1 (150 → 100) and 2 (100 → 0). A bill with the area's 150 instead of 0 refused ("A bill carries its order's delivery charge (0.00)"); pay later → bill charge 0, total 850; a change after payment refused ("paid order never changes"); an order waiting for a credit approval: change refused ("while a credit approval waits"). D1 (2 × 850, Gulberg) changed 150 → 120 and handed to Imran with D2 (DHA 850 + 200) and change 1 000 from POS 1: hand-overs 1 820 (charge 120) and 1 050, Imran owes 3 870, POS 1 drawer 4 850; a change after the hand-over refused ("handed to a rider does not change"); received at POS 2 with the change: D1's bill 120 / 1 820 in POS 2's shift, POS 2 drawer 2 000 + 1 820 + 1 000 = 4 820, Imran owes 1 050.
- **PKQ-43 day close with riders out:** D2 still out with Imran, D4 (DHA) with Bilal plus change 500; refused: while shifts are open (POS-3), without a confirmation ("closed only with a Manager's confirmation of what carries over (PKQ-43)"), a confirmation with other figures ("names exactly the orders and change out with riders now"), a confirmation by the Manager and the close by a Cashier, a confirmation while an ordinary takeaway is unpaid ("unpaid orders cannot be closed"); the runtime deleting and the owner changing a carry row. After paying the takeaway: closed by the Manager with the confirmation (2 hand-overs, 2 100, 1 change slip, 500); D2 unpaid in the CLOSED day. **Day 2:** a confirmation for the closed day refused; **ordinary pay later of D2 refused** ("Only an order of the OPEN business day is paid; an order out with a rider is paid by his rider receipt …"); D2 paid through **Bilal's** receipt refused ("for his own order"); a new slip in the closed day refused; Imran's receipt at POS 2 (day 2, JazzCash): D2's bill 1 050 in the **day-2 shift**, the order stays in day 1; Imran owes 0; day 2's close without a confirmation refused (Bilal's day-1 orders and change still out: the check is branch-wide), closed with one. **Day 3:** Bilal's receipt: D4's bill in day 3, the day-3 drawer 100 + 1 050 + 500 = 1 650, Bilal owes 0; day 3 closed by a **Cashier** without a confirmation (nothing out; no carry row). Numbers: BILL 7, CREDIT_REQUEST 1, RIDER_SLIP 2, RIDER_RECEIPT 3, each contiguous.
- **Closed-day and old orders:** an unpaid DELIVERY order without an area in a closed day and one in the OPEN day, written past the guards (as orders made before POS-4): ordinary pay later of the closed-day one refused, and so is a bill for it naming a rider receipt (re-created bill guard: not OUT with a rider); a hand-over of the open-day one refused (`delivery_area_id` NOT NULL; the API answers `409 ORDER_HAS_NO_DELIVERY_AREA` first); its charge change refused ("with a delivery area"). Order create: a stale charge refused ("takes its area's delivery charge of this moment (150.00)" → `409 DELIVERY_CHARGE_CHANGED`), an inactive area and no area refused ("names an active delivery area" → `409 DELIVERY_AREA_INACTIVE` / `400`).
- **Races, two real sessions** (A holds its transaction 2 s, B starts 0.5 s later; B waited ≈ 1.55 s in each): **c1** pay later holds the order, a charge change waits → refused ("paid order never changes"); **c2** a charge change (→ 50) holds, pay later waits → bill charge 50, total 900; **c3** a hand-over holds, a charge change waits → refused ("handed to a rider"); **c4** a charge change (→ 0) holds, a hand-over waits → hand-over charge 0, amount 850; **c5** an area's return time 45 → 90 holds, a hand-over to it waits (area `FOR SHARE`) → 90 minutes, `due_at` = slip time + 90 (no error); **c6** a hand-over holds the area `FOR SHARE`, the area edit (→ 30) waits and then succeeds, the hand-over keeps 90; a hand-over with stale minutes written straight into the table refused ("return time of this moment (60 minutes)"); **c7** the closer's figures read before a hand-over commits (4 / 3 850), the close waits on the day and its confirmation is refused ("names exactly …"); **c8** a confirmed close holds the day, a hand-over waits on the day `FOR SHARE` → refused ("only in the OPEN business day"); the day closed with 5 hand-overs (4 900) carried.
- **Upgrade:** a POS-3 database with a closed day holding a DELIVERY order paid with tax 16 % (986): the pre-update check prints nothing before, the POS-4 line with a day OPEN (the current POS-3 block printed nothing: MAJOR-1 reproduced), nothing after the close and nothing once POS-4 is installed; Up applied: the order has no area, `area_delivery_charge` 0, `pos_order_delivery_charge` 0, the bill charge 0 / total 986, every `pos_bill` constraint validated.
- **Down / Up:** on a database without POS-4 data, Down restores a schema **identical** to the one before Up (`pg_dump -s -x`, ignoring the `\restrict` lines; this covers the re-created `pos_guard_bill`, `pos_guard_business_day`, `pos_check_doc_counter_used`) and the same **86** `role_permission` rows (**97** with POS-4); Up applies again; Down refuses (and changes nothing) with a per-user override of `pos.day.close.override` and on the scenario databases ("rider hand-overs or receipts exist").
- **Not re-run in revision 2** (SQL unchanged since revision 1, still valid as 2.6 records): the other refusal cases of 2.6, the contiguity run, the speed figures. The new branch-wide day-close check and `pos_order_delivery_charge` use partial / unique indexes (2.5); their speed was not measured here (15.4 covers it in the build).

---

## 3. Rules and where each is enforced

| # | Rule | Source | API (clean error) | Database backstop |
|---|---|---|---|---|
| 3.1 | A delivery order names an active delivery area; the area's charge of that moment goes on the order (`area_delivery_charge`, never changes) and its bill as a separate line | PKQ-09b; DEFAULT | `400 VALIDATION_ERROR`, `409 DELIVERY_AREA_INACTIVE`, `DELIVERY_CHARGE_CHANGED` | `pos_order_delivery_guard`, `pos_order_delivery_fields`, `pos_bill_rider_guard` (charge = `pos_order_delivery_charge`), `pos_bill_tax` / `pos_bill_total` |
| 3.1a | The cashier may lower or remove the charge of one delivery order, with a reason (3 … 200), while it is unpaid, not handed over and not waiting for a credit approval; never above the area's charge it took; each change recorded (old, new, by, reason, when); the bill says "(changed)" | **PKQ-41** CONFIRMED; limits DEFAULT | `403` without `pos.delivery.charge.edit`, `409 ORDER_ALREADY_PAID`, `ALREADY_HANDED_OVER`, `CREDIT_APPROVAL_PENDING`, `DELIVERY_CHARGE_ABOVE_AREA`, `DELIVERY_CHARGE_CHANGED`, `ORDER_HAS_NO_DELIVERY_AREA`, `400` (reason) | `pos_delivery_charge_change` guard (locks the order) and CHECKs; insert-only; `pos_bill_rider_guard` and the hand-over guard take the charge now |
| 3.2 | Areas and riders are kept by Owner / Manager; never deleted | PKQ-39; DEFAULT | `403` without `pos.rider.manage` | no-delete triggers; masters' guards |
| 3.3 | Only a DELIVERY order of the OPEN day, without a pending credit request, is handed to an **active** rider; the hand-over marks it Done (PKQ-31 confirmation when not Ready); one hand-over per order, ever | R-60, PKQ-31, PKQ-39; DEFAULT | `409 NOT_A_DELIVERY_ORDER`, `ORDER_HAS_NO_DELIVERY_AREA`, `ORDER_DAY_CLOSED`, `CREDIT_APPROVAL_PENDING`, `RIDER_INACTIVE`, `ORDER_NOT_READY`, `ALREADY_HANDED_OVER` | slip and hand-over guards; `pos_rider_handover_one_per_order`; POS-2 "a Done order cannot change" (no items after hand-over) |
| 3.4 | The hand-over records the bill of that moment; the rider collects that amount; a paid order goes with nothing due | R-60; plan acceptance 6 | — | `pos_rider_handover_bill`, hand-over guard (items, charge, tax setting `FOR SHARE`) |
| 3.5 | Change for the rider comes out of the **giving** cashier's own open shift, never more than the drawer, and is added to the rider's outstanding | PKQ-09a | `409 NO_OPEN_SHIFT`, `CHANGE_EXCEEDS_DRAWER` | `pos_rider_slip_change`, slip guard (own open shift), cash-entry guard (amount, drawer), deferred slip check |
| 3.6 | Rider outstanding = Σ his OUT hand-overs + his change not back; never stored | plan; task | 6.5 reads | no column exists; partial indexes |
| 3.7 | The rider pays at **any** POS; the money goes into the **receiving** cashier's own open shift; the sale stays with the order's counter | R-61, R-64 | `409 NO_OPEN_SHIFT` | settlement guard (shift OPEN, cashier = receiver); POS-3 bill guard (bill in the shift of its cashier); `pos_bill_rider_guard` (bill shift = receipt shift) |
| 3.8 | An order OUT with a rider is paid **only** through his rider receipt, for the slip's amount; a receipt pays only his OUT orders; each hand-over is settled once | R-61, R-65; task | `409 ORDER_WITH_RIDER`, `HANDOVER_NOT_OUT`, `HANDOVER_OTHER_RIDER` | `pos_bill_rider_guard`, hand-over guard (OUT → SETTLED once, bill of this receipt), `pos_credit_request_rider_guard`, `pos_bill_one_per_order` |
| 3.9 | Whole orders only (one or many); an unpaid order stays on him | R-65 DEFAULT | the receipt names hand-overs, never amounts | `pos_rider_settlement_state` (totals = what it settled) |
| 3.10 | The change comes back once, on a receipt of the same rider (by default together with his bills; the cashier may leave it with him) into the receiving shift | PKQ-09a; **PKQ-42** CONFIRMED | `409 CHANGE_NOT_OUT` | slip guard, cash-entry guard, deferred receipt check |
| 3.11 | Sums enforced at commit: receipt totals and cash total; slip has orders and its change entry; drawn numbers used | task | — | `pos_rider_settlement_state`, `pos_rider_slip_state`, `pos_doc_counter_used` |
| 3.12 | Retried saves happen once (hand-over, receipt) | C.0.5 | `Idempotency-Key` | `pos_rider_slip_request_unique`, `pos_rider_settlement_request_unique` |
| 3.13 | A hand-over still OUT after its area's return time alerts Owner / Manager once | PKQ-40; DEFAULT | 9 | outbox event scheduled at `due_at`; resolved by the receipt |
| 3.14 | The day is closed while a hand-over is OUT or change is not back (any day's) only by a Manager / Owner confirming the list of what carries over; it carries to the next day | **PKQ-43** CONFIRMED; who and how DEFAULT | `409 DAY_HAS_RIDERS_OUT` (`can_close_with_riders_out`) | `pos_business_day_riders_guard` + `pos_day_riders_carry` (this transaction, by the closer, exactly what is out) |
| 3.14a | An order OUT with a rider is received on any later day, its bill in that day's receiving shift; every other order of a closed day stays unpayable | **PKQ-43** CONFIRMED ("usi din wasool"); POS-3 MINOR-6 | `409 ORDER_DAY_CLOSED` (ordinary pay later), receipts unaffected | re-created `pos_guard_bill`, `pos_bill_rider_guard` |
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
| `pos.delivery.charge.edit` | Riders and delivery | Change or remove the delivery charge of one order (with a reason) | `pos.order.create` | No | Owner, Manager, Cashier (**PKQ-41 CONFIRMED** for the cashier; the code itself DEFAULT, so an Owner can take it from one person) |
| `pos.day.close.override` | POS orders (after "Start and close the business day") | Close the day while riders are still out (what they owe carries to the next day) | `pos.day.manage` | No | Owner, Manager (**PKQ-43 CONFIRMED**: "Manager din band kar sake"; a Cashier not: DEFAULT) |

- Manager starts with every new code (ADR-0015); Store Keeper, Kitchen and Station with none; a STATION can never hold any (only `kds.*`).
- Registered in `backend/src/identity/domain/permissions.ts`: the `REQUIRES` rows above; `PERMISSION_CATALOG` group "Riders and delivery" after "Customers and credit"; `CASHIER_STARTING_CODES` += `pos.rider.view`, `pos.delivery.handover`, `pos.rider.receive`, `pos.delivery.charge.edit`. Migration seed 2.2 part 14. Tests: `tests/unit/permissions.test.ts` (Manager seed of all migrations = `GRANTABLE_CODES`; Cashier seed = starting codes); `frontend/src/test/permissions.ts`. Regenerate `docs/reference/PERMISSIONS.md`, `ERROR-CODES.md`, `DATABASE.md`.
- `pos.day.close.override` sits in the catalog group "POS orders" right after `pos.day.manage` (it is about the day, not about riders) [technical].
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
| change or remove the delivery charge of one order | `pos.delivery.charge.edit` (+ 5.6) |
| close the day when nobody is out | `pos.day.manage` (POS-2; Cashier too, PKQ-28) |
| close the day while riders are out (confirming the list) | `pos.day.manage` **and** `pos.day.close.override` (Owner, Manager) |

---

## 5. Money rules

### 5.1 Delivery charge and the bill (PKQ-09b)

- `pos_order.area_delivery_charge` = the area's charge when the order is made (Send or Pay & Send); 0 for dine-in and takeaway. The order's **delivery charge now** = `pos_order_delivery_charge(order_id)`: that, or the newest change of 5.6. The cart shows "Delivery charge (Gulberg) Rs 150" under the items; the screen sends `expected_delivery_charge` with the area so a charge changed meanwhile answers `409 DELIVERY_CHARGE_CHANGED` (the dialog shows the new charge; like `MENU_CHANGED`).
- **Bill:** subtotal = items (`items_total`, unchanged meaning); delivery charge = the order's charge now (read after the order is locked); base = subtotal + delivery charge − discount (0); tax = `pos_bill_tax(base, mode, rate)` (POS-3 5.1 algorithm and vectors unchanged, applied to the larger base); total = base + tax when EXCLUSIVE. **The charge is taxed like the items** [DEFAULT, O-6: while PKQ-07 keeps tax off, it changes nothing]. `bill-math.ts`: `computeBill(subtotal, tax, deliveryCharge = '0.00')`; the browser's `money.ts` the same; new vectors: 1 700 + 150 EXCL 16 → tax 296.00, total 2 146.00; 850 + 200 INCL 16 → tax 144.83, total 1 050.00; 850 + 0 → as POS-3.
- **Not a menu item, no kitchen ticket**: it is not an order line, so it never reaches a department, KDS_TICKET or stock (POS-6).
- `expected_bill_total` (Pay & Send, pay later) includes the charge.

### 5.2 Hand-over amounts

Per order: unpaid → `amount_due` = the bill of that moment (items + the charge now + exclusive tax), with the snapshot stored on the hand-over; **paid before** (Pay & Send or pay later before hand-over, any method incl. credit) → `amount_due` 0, `paid_before` true. The slip's **bring back** = Σ `amount_due` + change.

### 5.3 Rider outstanding (derived)

`outstanding(rider) = Σ amount_due (hand-overs OUT) + Σ change_amount (slips with change not back)`; shown as orders out (count), orders due, change out, total; `next_due_at` = min `due_at` of his OUT hand-overs; **late** when `next_due_at` < now (the browser compares with the server time offset). Never stored, never cached server-side.

### 5.4 Rider receipt (R-61)

- The cashier ticks hand-overs and change slips (default: **all** the rider's OUT hand-overs, of any day, and **all** his change: netting, **PKQ-42 CONFIRMED**; the cashier may untick his change and leave it with him for his next trip, also over a day close a Manager confirms, PKQ-43). Each ticked unpaid hand-over is paid by **one part** of its full `amount_due` with method CASH (default), CARD or ONLINE (+ reference when the method requires one) [DEFAULT, O-8: a customer may have paid online; no split, no credit — a credit customer's delivery is paid on credit **before** hand-over]. Paid-before hand-overs are ticked as "delivered" (Rs 0).
- **Cash to take from the rider** = Σ cash parts + Σ change ticked; non-cash parts are shown as "online / card, Rs X — check the reference". No tendered / change-back on the receipt [DEFAULT, O-9].
- The receiving shift's account gets one SALE entry per cash bill (POS-3) and one RIDER_CHANGE_BACK entry per change slip. The giver's shift is never touched again.
- `expected_total` = Σ `amount_due` ticked + Σ change ticked, as the dialog showed it; any difference (another POS received one meanwhile) → `409 RIDER_TOTAL_CHANGED` with the current outstanding.
- **Sales and cash are counted in different places (R-64; review MINOR-4).** Sales by POS use the order's counter, `pos_order.pos_counter_id` (the POS that took the order); cash uses the bill's shift and counter (`pos_bill.shift_id`, `pos_bill.pos_counter_id` = the **receiving** shift's counter, as POS-3's bill guard requires). A rider bill therefore has `pos_bill.pos_counter_id` ≠ `pos_order.pos_counter_id` when he pays at another POS: POS-5's sales report must group by the order's counter, its cash report by the bill's shift. Likewise a carried order (PKQ-43) has the bill's `business_day_id` = the receiving day and the order's = its own day (O-22).

### 5.5 The cashier's account (POS-3 5.3, extended)

Expected cash = FLOAT + SALE + COLLECTION + CASH_IN − CASH_OUT − RIDER_CHANGE + RIDER_CHANGE_BACK (the sum of the entries, unchanged rule). `ShiftFigures` (6.2) adds `rider_change_out`, `rider_change_back` and `rider_cash` (the part of `cash_sales` received from riders).

### 5.6 Delivery charge change (PKQ-41)

- **Who:** holders of `pos.delivery.charge.edit` (Owner, Manager, Cashier; an Owner can block it for one person on the matrix). **When:** a DELIVERY order with an area, unpaid, never handed to a rider, without a PENDING credit request [DEFAULT: a pending request holds the bill total the approver sees; withdraw it first]. Done or not does not matter (a delivery may be pressed Done before the hand-over, or collected by the customer).
- **How much:** any amount from 0 (removed) up to the area's charge the order took (`area_delivery_charge`); never raised above it [DEFAULT, Master]; several changes are allowed, each recorded; the charge now is the newest.
- **Why:** a reason of 3 … 200 characters (POS-3 free-text rules), required. Recorded in `pos_delivery_charge_change` (old, new, by, reason, when) and the money audit (ORDER / DELIVERY_CHARGE: order number, area, old, new, reason).
- **Effect:** the bill (pay later, Approve), the hand-over snapshot and the customer's copy take the charge now; the bill and the receipt show "Delivery charge (changed) (Gulberg) 100" (`delivery_charge_changed: true`), the order detail shows the area's charge, each change and who made it. No cash moves (the order is unpaid). POS-5 lists the changes (by day, by person) in its reports.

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
  area_delivery_charge: Money;                           // the area's charge the order took; "0.00" unless DELIVERY
  delivery_charge: Money;                                // the charge now (pos_order_delivery_charge): the bill takes it
  delivery_charge_changes: DeliveryChargeChange[];       // oldest first; [] when never changed (PKQ-41)
  rider_handover: RiderHandoverBrief | RiderHandoverRef | null;   // no phone / address here (review MINOR-3; the order's own fields have them);
                                                         // RiderHandoverRef for a caller without pos.rider.view (22, MINOR-1)
}

/** PKQ-41: one change of an order's delivery charge. */
interface DeliveryChargeChange { change_no: number; old_charge: Money; new_charge: Money; reason: string; changed_by_name: string; changed_at: string }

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
  business_date: string;                                     // the hand-over's day; ≠ the OPEN day's date → "carried from 12 Dec" (PKQ-43)
  receipt: { id: string; receipt_number: number; received_by_name: string; counter_name: string } | null;
}
/** Review MINOR-3: the customer's phone and address appear only in RiderSlip, RiderOutstanding and customer_bills (Receipt).
 *  Everywhere else (409 bodies, day-close blockers, the hand-over history, PosOrder.rider_handover) the brief shape is used. */
type RiderHandoverBrief = Omit<RiderHandover, 'customer_phone' | 'delivery_address'>;
/** 22 (review fix MINOR-1): PosOrder.rider_handover for a caller without pos.rider.view — no rider name, no amounts, no slip or receipt. */
type RiderHandoverRef = Pick<RiderHandoverBrief, 'rider_id' | 'status'>;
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
interface Bill { /* POS-3 fields … */ delivery_charge: Money; delivery_charge_changed: boolean; delivery_area_name: string | null;
                 rider_receipt_number: number | null }
interface Receipt { /* POS-3 fields … */ delivery_charge: Money; delivery_charge_changed: boolean;   // true → "Delivery charge (changed)"
                    delivery_area_name: string | null; delivery_area_name_ur: string | null;
                    rider_name: string | null }                          // UNPAID_BILL of an order OUT: the slip's figures and the rider

/** POS-3 DayCloseBlockers + riders out (6.10). */
interface RidersOut {
  count: number;                                              // hand-overs OUT + change slips not back, branch-wide (any day)
  handovers: RiderHandoverBrief[];                            // ≤ 50, oldest due first; the rest = confirm.handovers − handovers.length
  change: (ChangeOut & { rider_name: string })[];             // ≤ 50, oldest first; the rest = confirm.change_slips − change.length (22, Nit-1)
  riders: { rider_id: string; name: string; out_orders: number; orders_due: Money; change_out: Money; outstanding: Money }[];
  confirm: { handovers: number; orders_due: Money; change_slips: number; change_out: Money; out_digest: string } | null;
                                                              // what the closer confirms (6.10; out_digest: 19.1 MINOR-2)
  can_close_with_riders_out: boolean;                         // the caller holds pos.day.close.override and pos.rider.view (22)
}
/** 22 (review fix MINOR-1): a caller without pos.rider.view gets only the count:
 *  { count, handovers: [], change: [], riders: [], confirm: null, can_close_with_riders_out: false }. */
```

### 6.3 `GET /api/pos/start` (POS-3, extended)

Adds `delivery_areas: DeliveryArea[]` (active, sort order) and, for a holder of `pos.rider.view`, `riders: RiderRow[]` (active riders and any inactive one who still owes; by name). Still one request opens the Counter.

### 6.4 Orders (POS-2 6.5 / POS-3 6.4, 6.5, extended)

`CreateOrderBody` (Send and Pay & Send) gains `delivery_area_id?: uuid` and `expected_delivery_charge?: Money`: **required** for DELIVERY, **refused** for other types (`400 VALIDATION_ERROR` with the field path); and, for DELIVERY only, `delivery_charge_change?: { delivery_charge: Money, reason: string (3 … 200) }` (PKQ-41: the cashier lowers or removes the charge in the cart, before Send or Pay & Send; needs `pos.delivery.charge.edit`, else `403`; above the area's charge → `409 DELIVERY_CHARGE_ABOVE_AREA`; equal to it → `400 VALIDATION_ERROR`, nothing to change). It is written in the same transaction right after the order insert (a `pos_delivery_charge_change` row with `old_charge` = the area's charge, money audit ORDER / DELIVERY_CHARGE), before Pay & Send's bill, which then takes the new charge (2.6.1: checked in one transaction, bill 0 / 850); `expected_bill_total` is computed with the new charge. It is part of the body, so of the retry hash. Errors: `404 DELIVERY_AREA_NOT_FOUND`, `409 DELIVERY_AREA_INACTIVE` (`delivery_area`), `409 DELIVERY_CHARGE_CHANGED` (`delivery_area: DeliveryArea`). Order create maps the guard's race messages too (2.2 notes, review MINOR-2). Pay later (`POST /api/pos/orders/:id/payments`) and a credit request: an order OUT with a rider → `409 ORDER_WITH_RIDER` (`rider_name`, `handover_id`), also after its day is closed; any other order of a closed day → `409 ORDER_DAY_CLOSED` (POS-3, unchanged). `GET /api/pos/orders/:id/bill` of an order OUT returns the UNPAID_BILL with the slip's figures and `rider_name`. `GET /api/pos/orders/unpaid` includes WITH_RIDER rows (no Pay action on the screen), also carried ones of earlier days.

#### 6.4.1 `PUT /api/pos/orders/:id/delivery-charge` — change or remove the delivery charge (PKQ-41)

Permission `pos.delivery.charge.edit`. Body `{ delivery_charge: Money (≥ "0.00"), expected_delivery_charge: Money, reason: string (3 … 200, POS-3 free-text rules) }` (`.strict()`). No `Idempotency-Key`: the request names the target value, so a retry after success finds the charge already at it and answers `200` without writing. Steps 2.4.

| Answer | When |
|---|---|
| `200 PosOrder` | changed (one `pos_delivery_charge_change` row, money audit ORDER / DELIVERY_CHARGE, POS_ORDER republished); or `delivery_charge` = the charge now: nothing written |

Errors: `404 POS_ORDER_NOT_FOUND`; `409 NOT_A_DELIVERY_ORDER`; `409 ORDER_HAS_NO_DELIVERY_AREA` (an order made before POS-4); `409 ORDER_ALREADY_PAID` (POS-3, with the bill); `409 ALREADY_HANDED_OVER` (`handovers: RiderHandoverBrief[]`); `409 CREDIT_APPROVAL_PENDING` (POS-3, with the request); `409 DELIVERY_CHARGE_CHANGED` (`delivery_charge`: the charge now, `changes: DeliveryChargeChange[]`; someone changed it meanwhile); `409 DELIVERY_CHARGE_ABOVE_AREA` (`area_delivery_charge`); `400 VALIDATION_ERROR` (reason missing or 1 – 2 characters, a negative or malformed amount); `403` without the code.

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

Errors: `404 POS_RIDER_NOT_FOUND`, `404 POS_ORDER_NOT_FOUND` (`order_ids`); `409 RIDER_INACTIVE`; `409 NOT_A_DELIVERY_ORDER` (`order_ids`); `409 ORDER_HAS_NO_DELIVERY_AREA` (`order_ids`; review MAJOR-1: an order made before POS-4; the dialog never offers one); `409 ORDER_DAY_CLOSED`; `409 NO_OPEN_DAY`; `409 ALREADY_HANDED_OVER` (`handovers: RiderHandoverBrief[]`); `409 CREDIT_APPROVAL_PENDING` (`order_ids`); `409 ORDER_NOT_READY` (POS-2 shape per order: `orders: { order_id, tickets }[]`); `409 NO_OPEN_SHIFT` (change > 0 without the caller's open shift); `409 CHANGE_EXCEEDS_DRAWER` (`expected_cash`); `400 VALIDATION_ERROR`. Every refusal leaves nothing (no Done, no number).

### 6.7 `POST /api/pos/riders/:id/receipts` — payment received (`Idempotency-Key`)

Permission `pos.rider.receive`. Body `{ handovers: { handover_id: uuid, method_id?: uuid, reference?: string | null }[] (0 … 50, distinct), change_slip_ids: uuid[] (0 … 20, distinct), expected_total: Money, note?: string (3 … 200) }`; at least one hand-over or slip; `method_id` default = the branch's CASH method; ignored (must be absent) for a paid-before hand-over. Steps 2.4 / 8.

| Answer | When |
|---|---|
| `201 { receipt: RiderReceipt, rider: RiderRow, orders: PosOrderRow[] }` | received |
| the same with `Idempotent-Replay: true` | replay |

Errors: `404 POS_RIDER_NOT_FOUND`, `404 RIDER_HANDOVER_NOT_FOUND` / `RIDER_SLIP_NOT_FOUND` (ids); `409 NO_OPEN_SHIFT`; `409 HANDOVER_OTHER_RIDER` (ids); `409 HANDOVER_NOT_OUT` (`handovers: RiderHandoverBrief[]` with `receipt`: "Already received at POS 2 by Ali · 14:05"); `409 CHANGE_NOT_OUT` (`slips`); `409 RIDER_TOTAL_CHANGED` (`outstanding: RiderOutstanding`); `409 PAYMENT_METHOD_INACTIVE` (`method_ids`); `409 REFERENCE_REQUIRED` (`handover_id`); `400 VALIDATION_ERROR` (a CREDIT method, a method on a paid-before hand-over, nothing selected, duplicates).

### 6.8 Reads

| Method and path | Permission | Success / errors |
|---|---|---|
| `GET /api/pos/riders/outstanding` | `pos.rider.view` | `200 { riders: RiderRow[], server_time }` — every rider who owes or is out, then the other active riders; one statement (2.6) |
| `GET /api/pos/riders/:id/outstanding` | `pos.rider.view` | `200 RiderOutstanding`; `404` |
| `GET /api/pos/rider-handovers?day_id&rider_id&status=OUT\|SETTLED&late=true&limit&cursor` | `pos.rider.view` | `200 RiderHandoverBrief[]`, newest due first (OUT: oldest due first); default day: the OPEN day, else the newest; `status=OUT` without `day_id`: every OUT hand-over of the branch, of any day (carried ones included, PKQ-43) |
| `GET /api/pos/rider-slips/:id` | `pos.rider.view` | `200 RiderSlip` (reprint: not counted [DEFAULT, O-14]); `404 RIDER_SLIP_NOT_FOUND` |
| `GET /api/pos/rider-receipts?day_id&rider_id&limit&cursor` | `pos.rider.view` | `200 RiderReceipt[]` newest first |
| `GET /api/pos/rider-receipts/:id` | `pos.rider.view` | `200 RiderReceipt` (reprint, printed "DUPLICATE", not counted); `404 RIDER_RECEIPT_NOT_FOUND` |
| `GET /api/pos/orders/handover-candidates` (22, Nit-2) | `pos.delivery.handover` | `200 PosOrderRow[]` — the OPEN day's DELIVERY orders with a delivery area, no hand-over and no credit approval waiting, kitchen status READY or DONE; oldest first, ≤ 50; no OPEN day → `[]` |

### 6.9 Bill settings (POS-3 6.9, extended)

`PUT /api/pos/bill-settings` with a changed tax while an unpaid hand-over is OUT → `409 TAX_LOCKED_RIDERS_OUT` (`count`, "Receive the riders' money first"). Receipt texts may change.

### 6.10 Business day (POS-3 6.11, extended)

`POST /api/pos/days/:id/close` (permission `pos.day.manage`, POS-2) gains the optional body field `riders_out_confirm: { handovers: int ≥ 0, orders_due: Money, change_slips: int ≥ 0, change_out: Money }` — the `RidersOut.confirm` figures the dialog showed. "Out" is **branch-wide**: every OUT hand-over and every change not back, of this day or carried from an earlier one (PKQ-43). Under the day lock it checks in this order and answers the **first** that applies, every answer carrying all four lists `blockers: { open_orders, riders_out: RidersOut, unpaid_orders (without WITH_RIDER orders: they are in riders_out), open_shifts }`:

1. `409 DAY_HAS_OPEN_ORDERS` (POS-2);
2. **`409 DAY_HAS_RIDERS_OUT`** when something is out and (the caller does not hold `pos.day.close.override` → `can_close_with_riders_out: false`, the dialog says "Riders are still out. A Manager or the Owner can close the day; what they owe carries to the next day"; or `riders_out_confirm` is missing or differs from what is out now → `can_close_with_riders_out: true`, the dialog shows the list again for confirmation);
3. `409 DAY_HAS_UNPAID_ORDERS` (POS-3);
4. `409 DAY_HAS_OPEN_SHIFTS` (POS-3).

Success (POS-2's `200 BusinessDay`) gains `riders_carried: { handovers: number; orders_due: Money; change_slips: number; change_out: Money; confirmed_by_name: string } | null` (also on `GET /api/pos/days`). With riders out the close writes `pos_day_riders_carry` and the money audit BUSINESS_DAY / CLOSE_RIDERS_OUT (`after_data`: the four figures and the `riders` list of `RidersOut`). A Cashier (PKQ-28) still closes a day with nobody out.

### 6.11 Shifts (POS-3 6.7, extended)

`ShiftDetail.figures` gains `rider_cash`, `rider_change_out`, `rider_change_back`; entries show RIDER_CHANGE (negative, with the slip number) and RIDER_CHANGE_BACK (with the receipt number). The shift close is **not** blocked by change given from the shift (the change left the drawer; it comes back into whichever shift receives it) [DEFAULT].

### 6.12 Errors (new codes; `docs/reference/ERROR-CODES.md` is generated)

| Status | Code | When |
|---|---|---|
| 404 | `DELIVERY_AREA_NOT_FOUND`, `POS_RIDER_NOT_FOUND`, `RIDER_HANDOVER_NOT_FOUND`, `RIDER_SLIP_NOT_FOUND`, `RIDER_RECEIPT_NOT_FOUND` | unknown, other branch |
| 409 | `DUPLICATE_DELIVERY_AREA_NAME`, `DUPLICATE_RIDER_NAME`, `DELIVERY_AREA_INACTIVE`, `DELIVERY_CHARGE_CHANGED` | 6.4, 6.4.1, 6.5 |
| 409 | `DELIVERY_CHARGE_ABOVE_AREA`, `ORDER_HAS_NO_DELIVERY_AREA` | 6.4.1, 6.6 |
| 409 | `RIDER_INACTIVE`, `NOT_A_DELIVERY_ORDER`, `ALREADY_HANDED_OVER`, `CHANGE_EXCEEDS_DRAWER` | 6.6 |
| 409 | `ORDER_WITH_RIDER`, `HANDOVER_NOT_OUT`, `HANDOVER_OTHER_RIDER`, `CHANGE_NOT_OUT`, `RIDER_TOTAL_CHANGED` | 6.4, 6.7 |
| 409 | `DAY_HAS_RIDERS_OUT`, `TAX_LOCKED_RIDERS_OUT` | 6.9, 6.10 |

Reused: `NO_OPEN_SHIFT`, `NO_OPEN_DAY`, `ORDER_DAY_CLOSED`, `ORDER_ALREADY_PAID`, `ORDER_NOT_READY`, `CREDIT_APPROVAL_PENDING`, `PAYMENT_METHOD_INACTIVE`, `REFERENCE_REQUIRED`, `BILL_TOTAL_CHANGED`, `IDEMPOTENCY_CONFLICT`, `IDEMPOTENCY_KEY_REQUIRED`.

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
- `lockOrders` also refuses an order without a delivery area (`409 ORDER_HAS_NO_DELIVERY_AREA`); after `lockTickets` the orders' areas are locked `FOR SHARE` in id order and their return minutes read (2.4 step 7a); each unpaid order's bill uses `pos_order_delivery_charge` (5.1).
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
- **Carried orders (PKQ-43).** A receipt does not check the order's day: a hand-over OUT since a day that was closed with the Manager's confirmation is received like any other. `writeBill` writes the bill with the **receiving shift's** day and counter (POS-3's bill guard requires them); the order, its hand-over and its slip keep their own day. The re-created POS-3 bill guard lets such a bill through only because it names this receipt and the order is OUT with a rider.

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

`platform/health/health-routes.ts` `outboxBacklog` (now lines 76 – 96) [technical; review MINOR-1]: an event never tried and not yet due (`attempts = 0 AND next_attempt_at > clock_timestamp()`: a scheduled "rider late" alert) is counted only in a new `scheduled` figure, so a rider out for 45 minutes is not reported as a stuck outbox; everything else stays as today. `oldest_pending_seconds` is measured from when an event became due — `next_attempt_at` for a never-tried event (= `created_at` for every other event type, which is written with `next_attempt_at = clock_timestamp()`), `created_at` once it has been tried — not from `created_at`, which for a scheduled alert lies up to 12 hours before it is due:

```sql
SELECT count(*) FILTER (WHERE NOT scheduled) AS pending,
       count(*) FILTER (WHERE next_attempt_at < clock_timestamp() - interval '1 minute') AS overdue,
       count(*) FILTER (WHERE attempts > 0) AS failing,
       count(*) FILTER (WHERE scheduled) AS scheduled,
       floor(extract(epoch FROM clock_timestamp()
         - min(CASE WHEN attempts = 0 THEN next_attempt_at ELSE created_at END) FILTER (WHERE NOT scheduled)))::text AS oldest
  FROM (SELECT attempts, next_attempt_at, created_at, (attempts = 0 AND next_attempt_at > clock_timestamp()) AS scheduled
          FROM outbox_event WHERE processed_at IS NULL) e
```

`OutboxBacklog` gains `scheduled: number`; the `/api/health/details` answer's `outbox` object gains `scheduled`. Tests to change: `tests/unit/local-server.test.ts` line 152 (the fake pool's outbox row gains `scheduled`) and line 214 (the expected `outbox` object gains `scheduled`); a new case: a never-tried event due in 45 minutes is `scheduled: 1`, `pending: 0`, `oldest_pending_seconds: null`. `deploy/local-server/status.ps1` already uses `next_attempt_at` (unchanged).

---

## 10. Shifts and day close

### 10.1 Shifts

Change is given only from the giver's **own OPEN shift** (PKQ-09a "jis cashier ne diya us ke drawer se"); a hand-over without change needs no shift (a Manager can hand over). The receipt needs the receiver's own OPEN shift. A shift with change still out **can close** (6.11). Figures: 5.5.

### 10.2 Day close with riders out (PKQ-43)

- **Who:** with any hand-over OUT or any change not back (of this day or carried from an earlier one), only a holder of `pos.day.close.override` (Owner, Manager) closes the day, after confirming the list; a Cashier gets `409 DAY_HAS_RIDERS_OUT` with `can_close_with_riders_out: false` [DEFAULT]. With nobody out, POS-2 / POS-3 rules unchanged (a Cashier may close, PKQ-28).
- **What a caller without `pos.rider.view` sees (22, MINOR-1):** `riders_out` carries only `count` (lists empty, `confirm: null`, `can_close_with_riders_out: false`); the dialog says how many are out and that a Manager or the Owner closes the day. Without the view there is nothing to confirm, so such a caller cannot close with riders out even when holding the override.
- **The dialog** lists riders out (rider, orders, amount, change, late since, "carried from 12 Dec") with **Receive** (needs the closer's own open shift: Receive → close shifts → close the day) and, for a holder of the code, **"Close the day — carry Rs 2,600 to tomorrow"**, which repeats the list and asks once more ("Imran: 2 orders Rs 2,100 + change Rs 500 …; this money will be received tomorrow"); the request sends the confirmed figures (6.10).
- **What carries:** the hand-overs stay OUT with their order, slip, area, due time and day; the change stays on the rider; POS_RIDER rows and the outstanding list keep showing them (carried ones marked); the late alert still fires at its due time (scheduled in the outbox, 9; the close does not touch it); the tax lock (O-16) stays while unpaid ones are out.
- **When he pays** (any later day, any POS with an open shift): the receipt and its bills go into **that** day's receiving shift (5.4, 8.1); his change back into that shift; nothing is written into the closed day.
- **Record:** `pos_day_riders_carry` (the confirmed figures, by whom) and the money audit BUSINESS_DAY / CLOSE_RIDERS_OUT (the riders' list), in the closing transaction. Database backstop `pos_business_day_riders_guard` (2.2 part 9).
- POS-3's "only orders of the OPEN day are paid" stays for every other payment of a closed-day order (`409 ORDER_DAY_CLOSED`).

---

## 11. Live data

### 11.1 POS_ORDER (POS-3, extended)

`payment_state` gains `WITH_RIDER` (`CASE WHEN o.paid_at IS NOT NULL THEN 'PAID' WHEN EXISTS (pending credit request) THEN 'APPROVAL_PENDING' WHEN EXISTS (hand-over OUT) THEN 'WITH_RIDER' ELSE 'UNPAID' END`) and the row gains `rider_id: uuid | null` (the order's hand-over rider, OUT or SETTLED). Strict schema `order-live.ts`; `ORDER_ROW_SELECT` joins `pos_rider_handover` by order (unique index). Worst case 939 bytes (2.6). The board shows "With Imran" from the POS_RIDER rows the screen holds (no rider name in the order row). Every hand-over and receipt publishes the rows of its orders; a delivery charge change republishes its order's row (version bump only: the row has no money, so another POS showing the order's detail re-reads it). `live-data-events-contract.md` is amended (the field and the value).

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
| delivery charge change (PKQ-41) | ORDER / DELIVERY_CHARGE (entity = the order) | order number, area, old, new, the area's charge, reason; plus the `pos_delivery_charge_change` row itself |
| day closed with riders out (PKQ-43) | BUSINESS_DAY / CLOSE_RIDERS_OUT (entity = the day) | the confirmed figures and the riders' list (`RidersOut.riders`); plus the `pos_day_riders_carry` row |
| notification | `notification` rows (P1a) | recipients, resolution |

Common: actor, role at that time, session, database time. No API reads these audits in POS-4 (POS-5 reports). For POS-5's reports (review MINOR-4): **sales** by POS group by the order's counter (`pos_order.pos_counter_id`); **cash** by the bill's shift and counter (`pos_bill.shift_id` / `pos_bill.pos_counter_id`, the receiving POS for a rider bill); a carried order's bill falls in the receiving day (`pos_bill.business_day_id`) while the order stays in its own day (O-22).

---

## 13. Printing (80 mm; POS-3 10.1 mechanism, DEFAULT design)

### 13.1 Rider slip (after every hand-over, automatically; reprint from the slip)

Header lines; **"RIDER SLIP 17"**; rider name 24 px bold and phone; date / time, handed by, counter (when change); a rule; per order: "Order #1043 · Token 23", customer name, phone, address (wrapped), area (Urdu name on its own line, `dir="rtl"`), then **"Collect Rs 1,850"** (bill incl. delivery 150) or **"PAID — collect nothing"**; a rule; "Change (khula) given Rs 1,000"; **"BRING BACK Rs 3,900"** 22 px bold; "Back by 14:30" (the latest due); "Rider ________ Cashier ________"; footer.

### 13.2 Customer's copy

For each unpaid order: POS-3's UNPAID BILL receipt with the delivery line and "Pay the rider (Imran)" in place of "NOT A RECEIPT" wording (`kind: 'UNPAID_BILL'`, `rider_name` set); paid-before orders: their POS-3 receipt is printed by the cashier as usual (reprint not needed).

### 13.3 Bill and receipt (POS-3 10.3, extended)

Under the items: "Delivery charge (Gulberg) 150", or "Delivery charge (changed) (Gulberg) 100" when `delivery_charge_changed` (PKQ-41; the old amount is not printed) (Urdu area name on its own line when set); the tax line on the larger base; for a bill written by a rider receipt: "Received from rider Imran · Rider receipt 45".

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

### 14.2a Delivery charge change (PKQ-41)

In the cart of a new delivery order (sent with the order as `delivery_charge_change`, 6.4) and on an unpaid delivery order not handed over (order detail, and the cart of an order already sent: 6.4.1), with `pos.delivery.charge.edit`: **"Change delivery charge"** opens a small dialog: the area and its charge ("Gulberg · Rs 150"), quick **"Remove (Rs 0)"**, an amount field (0 … the area's charge; above it the field says "Not more than Rs 150"), **reason** (required, 3 … 200; quick chips "Near home", "Old customer" fill it, editable), **Save** → `PUT /api/pos/orders/:id/delivery-charge` with `expected_delivery_charge` = the charge shown. `DELIVERY_CHARGE_CHANGED` shows the new charge and who changed it; `ORDER_ALREADY_PAID` / `ALREADY_HANDED_OVER` close the dialog with the message. The order detail lists the changes ("Delivery charge 150 → 100 · Ali · Near home · 14:05"); the pay dialog's total uses the charge now; the bill line reads "Delivery charge (changed)". Hidden without the code, on paid orders and on orders with a rider.

### 14.3 Hand-over dialog

Opened from a delivery order (board row, order detail, Ready / Done tab) with `pos.delivery.handover`; POS-2's "Done" on a delivery order offers **"Hand over to rider"** (primary) and "Customer collected (Done)" (secondary). Content: rider picker (active riders, large buttons, each with "owes Rs X · 2 out", late in red; last used first); **other delivery orders** of the day not yet handed over, with Ready state, tick to add (≤ 10); per order "Collect Rs 1,850" or "Paid"; change field (optional; quick 500 · 1 000 · 2 000; shows "From my drawer (Rs 4,850 in drawer)" and refuses above it; hidden without an open shift with "Open your shift to give change"); "Bring back Rs 3,900 · back by 14:30" (computed from the areas' minutes); not-Ready orders listed with "Kitchen has not pressed Ready" and a confirm tick (PKQ-31). **Hand over & print** → one POST; never optimistic; prints the rider slip and the customer copies (device setting "Print rider slip", default on); errors per 6.6 shown on the order lines; network → Retry with the same key.

### 14.4 Riders panel (Counter tab "Riders (n out)")

Live from POS_RIDER: per rider name, "2 orders · Rs 2,900 · change Rs 1,000 → Rs 3,900", "late 12 min" in red when `next_due_at` passed (re-rendered each minute), oldest first. Tap → the rider's OUT orders (one `GET /api/pos/riders/:id/outstanding`) with **Payment received**.

### 14.5 Receive dialog

Opens with every OUT order (carried ones of earlier days included, marked "from 12 Dec") and every change ticked (netting, PKQ-42 CONFIRMED); per order: order, token, customer, area, due time (late in red), amount, method (Cash default; Card / Online with reference, required marker); paid-before orders "Delivered · Rs 0"; change slips "Change from slip 17 · Rs 1,000"; totals: Orders, Change, **"Take Rs 3,900 cash from Imran"** (large, green), "Card / online Rs 1,050 — check the reference"; untick allowed (the rest stays on him). **Receive & print** → one POST with `expected_total`; `RIDER_TOTAL_CHANGED` re-reads and shows "Already received at POS 2 by Ali · 14:05" on the affected line; `HANDOVER_NOT_OUT` likewise; `NO_OPEN_SHIFT` → shift chip. Enter = Receive when valid; result panel "Received · Rider receipt 45 — take Rs 3,900" (POS-3 MINOR-2 Enter rule: Enter = close).

### 14.6 Riders page (`/pos/riders`)

Top: outstanding per rider (late first) with total; per rider expand: OUT orders, change, last receipts; hand-overs of an earlier day carry a "from 12 Dec" mark (`business_date`, PKQ-43). History tab: hand-overs of the day (filters OUT / SETTLED / late; who handed, who received, where, when), receipts list with reprint. "Receive" here needs an open shift (otherwise the hint).

### 14.7 Delivery setup (`/pos/delivery-setup`)

Riders: name, phone, note, active (switch off allowed with outstanding: "Imran owes Rs 1,050; he can still pay"). Areas: name, Urdu name, charge, return time (minutes, with "45 min"), order, active; the edit dialog says "Changes new orders only".

### 14.8 Day close dialog (POS-3 13.11, extended)

Four lists from `blockers`: not Done, **riders out** (Receive; and, when `can_close_with_riders_out`, "Close the day — carry Rs X to tomorrow" with the second confirmation of 10.2, sending `riders_out_confirm` = `riders_out.confirm`; otherwise "A Manager or the Owner can close the day with riders out"), unpaid, open shifts. Business days list: a day closed with riders out shows "Closed with 2 orders and Rs 500 change carried (Ahmed)" from `riders_carried`.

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
| 7a charge change (PKQ-41) | a Cashier lowers 150 → 100 with a reason → `200`, one change row, money audit ORDER / DELIVERY_CHARGE, the pay dialog's bill and the bill / receipt show 100 "(changed)"; remove → 0; the same value again → `200`, nothing written; refused: paid (`ORDER_ALREADY_PAID`), handed over (`ALREADY_HANDED_OVER`), credit approval pending, raising above the area (`DELIVERY_CHARGE_ABOVE_AREA`), stale `expected_delivery_charge` (`DELIVERY_CHARGE_CHANGED`), no / short reason (`400`), takeaway (`NOT_A_DELIVERY_ORDER`), an order made before POS-4 (`ORDER_HAS_NO_DELIVERY_AREA`), a Cashier whose code an Owner blocked (`403`); a Done (customer collected) unpaid order → allowed; the hand-over after a change carries the new charge; two cashiers changing at once (`Promise.all`) → one `200`, one `409 DELIVERY_CHARGE_CHANGED` |
| 10 day close (PKQ-43) | with a rider out: a Cashier → `409 DAY_HAS_RIDERS_OUT` (`can_close_with_riders_out: false`, four lists, WITH_RIDER orders not in `unpaid_orders`); a Manager without `riders_out_confirm` or with other figures → the same with `true`; with the figures → closed, `pos_day_riders_carry` and BUSINESS_DAY / CLOSE_RIDERS_OUT written, `riders_carried` in the answer; with only change out → the same; next day: the rider's receipt at any POS writes the bills into that day's shift (`business_day_id` = the new day, the order's day unchanged), the receiving drawer + cash + change; pay later of the carried order → `409 ORDER_WITH_RIDER`; the next day's close still lists the carried rider until he pays; the late alert of a carried hand-over still fires; a day with nobody out is closed by a Cashier as before |
| Tax lock | `PUT /api/pos/bill-settings` changing the tax while an unpaid hand-over is OUT → `409 TAX_LOCKED_RIDERS_OUT`; with only paid-before ones OUT → allowed |
| Pay later / credit on an OUT order | `409 ORDER_WITH_RIDER`; add items → POS-2's Done refusal |
| Ready confirm (PKQ-31) | not Ready → `409 ORDER_NOT_READY` per order; with `confirm_not_ready` → lines Ready stamped with the cashier, order Done, hand-over written |
| Live rows | for every new route the POS_ORDER row equals `GET /api/pos/orders/:id`'s row and the POS_RIDER row equals `GET /api/pos/riders/outstanding`'s row; worst cases ≤ 1 024 bytes; KDS_TICKET unchanged; a Cashier without `pos.rider.view` does not receive POS_RIDER; a STATION never |
| Audit | every route writes exactly the rows of 12 in its transaction |
| Branch / permissions | other branch's ids → 404 on every `:id` route; each route `403` without its code; Cashier seed has the four codes (not `pos.day.close.override`), Manager all seven |
| Upgrade | a POS-3 closed day with a delivery order without area: lists and reads work (area null, charge 0) |

### 15.3 Frontend (vitest + Testing Library, `fetch` stubbed)

Cart: Delivery requires an area; the delivery line and the total (tax on the larger base, the 5.1 vectors); a changed charge re-reads start. Charge change dialog (14.2a): hidden without the code / on paid or handed-over orders; Remove sets 0; above the area refused on screen; reason required; `DELIVERY_CHARGE_CHANGED` shows the new charge; the bill line "(changed)". Day close: with `can_close_with_riders_out` the carry button and the second confirmation send `riders_out_confirm`; without it the "ask a Manager" text; "from 12 Dec" marks on carried hand-overs. Hand-over dialog: rider picker with outstanding and late; add other orders; change quick buttons, drawer limit, hidden without a shift; bring-back and back-by computed; one POST with `Idempotency-Key`; Retry keeps key and body; ORDER_NOT_READY confirm; prints the slip and the customer copies once each (stubbed). Riders panel: live from `dispatchLiveData` POS_RIDER rows; late after `next_due_at` (fake timers). Receive dialog: everything ticked by default; untick changes totals and key; per-order method with reference; "Take Rs X cash"; `RIDER_TOTAL_CHANGED` / `HANDOVER_NOT_OUT` show the line as received elsewhere; Enter rules. Riders page and Delivery setup: manage-only buttons; switch-off warning with outstanding. Day close: four lists. Receipt snapshots: rider slip (PAID line, change, bring back, Urdu area), rider receipt (cash / online lines, change back, DUPLICATE), bill with the delivery line. Board: "With Imran" badge from `rider_id` + the POS_RIDER rows; no Pay on WITH_RIDER rows.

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
2. Identity: catalog group, requires, Cashier starting codes (4.1), incl. `pos.delivery.charge.edit` (Cashier) and `pos.day.close.override` (group "POS orders").
3. Platform: `outbox-writer.ts` (`notBefore`, `POS_RIDER_HANDOVER`), `data-change-writer.ts` (`appendPosChanges` + riders, `POS_VIEW_PERMISSION.POS_RIDER`), `record-locks.ts` (`POS_RIDER`), `live/visibility.ts` (topic), `health-routes.ts` (9.4: `scheduled`, `oldest_pending_seconds` from when due) with `tests/unit/local-server.test.ts` lines 152 and 214 (the outbox shape gains `scheduled`) and the new scheduled-event case. `scripts/pre-update-check.sql` already has its POS-4 block (built in revision 2, 18); `deploy/local-server/update.ps1` needs no change (it matches the line's text "A business day is open*"); `docs/engineering/LOCAL-SERVER.md` already says the check stops the POS-3 **and POS-4** updates while a day is open.
4. Notifications: the two definitions and the lock-screen text (9.3); entity type.
5. POS: `domain/rider-schemas.ts`, `rider-types.ts`, `rider-live.ts`, `rider-events.ts`, `bill-math.ts` (delivery charge in `computeBill`, vectors); `application/rider-service.ts`, `delivery-area-service.ts`, the charge change (6.4.1) in the order service; `persistence/rider-handover.ts`, `rider-receipt.ts`, `rider-sql.ts` (rows, outstanding, slips, receipts), `rider-store.ts` (areas, riders); POS-2 / POS-3 files changed additively: `order-schemas.ts` (`delivery_area_id`, `expected_delivery_charge`), `order-write.ts` (area read and insert; the Done body extracted as `markDoneInTransaction`), `order-sql.ts` / `order-live.ts` (`payment_state` WITH_RIDER, `rider_id`, detail fields), `bill-write.ts` (`deliveryCharge`, `riderSettlementId`), `receipt-sql.ts` (delivery line, rider), `pay-and-send.ts` / `pg-pos-payment-repository.ts` (`ORDER_WITH_RIDER`, charge in the bill, tax lock in bill settings), `shift-sql.ts` (figures, entry numbers), `pg-pos-order-repository.ts` (start data, day-close blockers, `riders_out_confirm`, `riders_carried`); every read of an order's charge through `pos_order_delivery_charge` (2.2 notes); routes `api/register-pos-riders.ts` and the charge-change route.
6. **POS-2 / POS-3 tests that create DELIVERY orders** now send an area (the database requires it): add a fixture area in `tests/integration/helpers/pos2-harness.ts` and update those bodies (additive); the name-key test counts eleven `*_name_key_unique` indexes; the day-close tests expect four blocker lists; POS-3 database tests that read `pos_guard_bill` / `pos_guard_business_day` messages keep passing (the POS-3 texts of the other branches are unchanged; the closed-day message now ends "… also after its day is closed (PKQ-43)").
7. Tests of 15.2; `pos-riders-db-postgres.test.ts` from 2.6 and 2.6.1; the speed run 15.4; `npm run db:reference`; `typecheck`, `lint`, `test`.

**Frontend-POS (`feat/pos-4-fe`)** — owns every POS frontend file
1. `types.ts` (6.2), `api.ts`, `messages.ts` (every new code), `money.ts` (delivery charge in the bill, vectors), cart area picker and delivery line, the charge change dialog (14.2a), `riders/…` (14.1), board / detail (WITH_RIDER, "With Imran", Hand over, charge changes), day-close dialog (carry confirmation, 14.8), My shift / Shifts figures, nav / routes, `src/test/permissions.ts`, live handling of POS_RIDER (`dispatchLiveData`), the notification row of `pos.rider_overdue` (INFO, link only).
2. Tests of 15.3; `typecheck`, `lint`, `test`, `build`.

**Stubs until the backend is merged:** `fetch-routes.ts` and typed fixtures; live events with `dispatchLiveData`; notifications with the existing helpers.

**Merge order:** backend → frontend. QA and Security / Review per AGENTS.md; a **Security / Review design check of this contract before build** (money paths: change, receipts, the tax lock, the scheduled alert) is recommended, as for POS-3. Running the migration on `erp_local` or the restaurant server needs the owner's approval.

---

## 17. Open points (each with the default used in this contract)

Items marked **Owner** need the owner (or the Master on his behalf); the rest are technical or follow an approved rule. The owner's answers of 0 are not repeated.

| # | Point | Default used | Who |
|---|---|---|---|
| O-1 | ~~PKQ-41~~ **answered 2026-12-12** ("Haan, cashier badal sake") | CONFIRMED: the cashier may change or remove it on one order, with a reason, recorded. DEFAULTs (Master): only unpaid, not handed over, no pending credit request; 0 … the area's charge (never raised); reason 3 … 200; `pos.delivery.charge.edit` in the Cashier's starting set; "(changed)" on the bill; POS-5 lists the changes (5.6) | resolved; DEFAULTs: Master |
| O-2 | ~~PKQ-42~~ **answered 2026-12-12** ("Aik hi raseed mein (Recommended)") | CONFIRMED as designed (same receipt, ticked by default, may be left with the rider); its "din band se pehle wapas ho" is replaced by PKQ-43 (change may carry over a confirmed close) | resolved |
| O-3 | ~~Day close while a rider is out~~ **answered 2026-12-12 by PKQ-43** ("Manager din band kar sake (Recommended)") | CONFIRMED: a Manager / Owner closes the day; what the rider owes carries over and is received on the day he pays. DEFAULTs (Master): a Cashier cannot (`pos.day.close.override`, Owner / Manager); a confirmation of the list, recorded; carried hand-overs keep their day; ordinary payment of a closed-day order stays refused (10.2). The revision-1 risk (a rider who never comes back stops the day close) is gone; what remains is O-21 | resolved; DEFAULTs: Master |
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
| O-17 | POS-3's "only orders of the OPEN day are paid" stays for everything except a rider receipt of an order OUT with that rider (PKQ-43; POS-3 O-28 "POS-4 changes the rule for riders", limited to riders; 2.1 design choice) | As stated | Master |
| O-18 | The late notification carries no amount and no customer; title "Rider late: Imran" | As stated (P1a privacy) | Master / Security |
| O-19 | Recipients: holders of `pos.rider.alert` (Owner, Manager), not the approver codes | As stated; an Owner can give it to a Cashier on the matrix | Master |
| O-20 | `restaurant-cash-control` (Q-024) keeps running beside POS-4 during the trial? | Not decided here; two systems for rider cash is a risk (plan D.5) | **Owner** (Q-024) |
| O-21 | A rider who never comes back: his hand-overs stay OUT, carried over every day close a Manager confirms, shown in the list and on the day-close dialog; while an **unpaid** one is out the tax setting stays locked (O-16) | Until POS-5's cancellation / rider-shortfall write-off (1.2), which the owner decides with POS-5 | Master; **Owner** with POS-5 |
| O-22 | A carried order's bill falls in the day the rider paid (`pos_bill.business_day_id`) while the order stays in its own day; the day report of POS-5 must say which it counts (sales of the day by bill or by order) | Recorded here; POS-5 decides the report (5.4, 12) | Master (POS-5) |
| O-23 | `pos.day.close.override` is a separate code (not every `pos.day.manage` holder); Owner and Manager start with it, a Cashier does not; an Owner may give it to one Cashier on the matrix | As stated (PKQ-43 said "Manager") | Master |
| O-24 | The day-close confirmation covers **everything** out in the branch (any day's), not only this day's, so each close with a rider still out is a Manager's decision again | As stated (2.2 part 9, 10.2) | Master |
| O-25 | No delivery charge change while a credit approval waits (the approver sees the bill total of the request) | As stated: the cashier withdraws the request first (POS-3) | Master |

---

## 18. Revision 2 (2026-12-12): owner answers PKQ-41 – 43 and the review of 127f978

The owner answered three questions in the question form of 2026-12-12 (0; recorded word for word in the plan B.10, [OWNER-QUESTIONS.md](OWNER-QUESTIONS.md) and [pos-waiter-kitchen-module.md](../requirements/pos-waiter-kitchen-module.md)). The independent Security / Design + Docs review of 127f978 answered **PASS WITH NOTES**. Every point is applied below; the changed SQL was re-run (2.6.1).

### 18.1 Owner answers

| Answer | Applied in |
|---|---|
| **PKQ-41** "Haan, cashier badal sake": the cashier may change or remove the delivery charge of one order, with a reason, recorded | 2.2 parts 3 / 3b (`area_delivery_charge`, `pos_delivery_charge_change`, `pos_order_delivery_charge`), the bill and hand-over guards take the charge now; 2.3; 2.4 (new row); 3.1a; 4.1 `pos.delivery.charge.edit` (Cashier's starting set); 5.6; 6.2 (`DeliveryChargeChange`, `delivery_charge_changed`); 6.4.1 `PUT /api/pos/orders/:id/delivery-charge`; 12; 13.3 "(changed)"; 14.2a; 15.2 row 7a; O-1, O-25 |
| **PKQ-42** "Aik hi raseed mein (Recommended)": as designed | 0, 3.10, 5.4, O-2; its "din band se pehle wapas ho" is replaced by PKQ-43 |
| **PKQ-43** "Manager din band kar sake (Recommended)": a Manager / Owner closes the day with riders out; what they owe carries over and is received on the day they pay | 2.1 (design choices), 2.2 part 9 (`pos_day_riders_carry`, branch-wide riders guard, POS-3 `pos_guard_business_day` re-created), POS-3 `pos_guard_bill` re-created (a closed day's order is paid only by its rider receipt); 2.4 (day close, receipt, pay later); 3.14 / 3.14a; 4.1 `pos.day.close.override` (Owner, Manager); 6.2 `RidersOut`, `business_date`; 6.10; 8.1; 10.2; 12; 14.6, 14.8; 15.2 row 10; O-3, O-17, O-21 – O-24. Replaces revision 1's Master DEFAULT "no day close while a rider is out" and plan R-66 |

### 18.2 Review of 127f978

| Finding | What it found | Applied |
|---|---|---|
| **MAJOR-1** upgrade during an open day | 2.2 said POS-3's pre-update check stops the update while a day is open; it is skipped once `pos_bill` exists, so a POS-3 server with an open day would take POS-4, leaving delivery orders without an area in the open day | **Built:** `backend/scripts/pre-update-check.sql` gets a POS-4 block (while `pos_bill` exists and `pos_rider` does not, an OPEN day prints "A business day is open: close it in POS (Business days) before this update"; `update.ps1` already stops on that text). Checked on a POS-3 database (2.6.1: before the block nothing was printed; with it the line appears with a day open, not after the close, not once POS-4 is installed). The sentence of 2.2 is corrected. Defence in depth: hand-over and charge change answer `409 ORDER_HAS_NO_DELIVERY_AREA` for an order without an area (2.4, 6.4.1, 6.6, 7.1); the dialog never offers one. `LOCAL-SERVER.md` mentions POS-4 |
| **MAJOR-2** day close blocked with no way out | A rider who never came back stopped every day close (O-3) and the contract contradicted itself on it | Solved by PKQ-43 (10.2): the Manager / Owner closes with the list confirmed; O-3 closed; the remaining point (his orders until POS-5) is O-21 |
| **MINOR-1** health `oldest_pending_seconds` | Measured from `created_at`, so a scheduled alert looks hours old the moment it is due; the tests that pin the shape were not listed | 9.4: never-tried future events are only `scheduled`; the age is measured from `next_attempt_at` for a never-tried event, from `created_at` once tried (exact SQL); `tests/unit/local-server.test.ts` lines 152 and 214 listed in 9.4 and 16 item 3 |
| **MINOR-2** races giving 500 | An area edit between the service's read and the insert / hand-over reached the client as a trigger message | Order create maps "takes its area's delivery charge" → `409 DELIVERY_CHARGE_CHANGED` and "names an active delivery area" → `409 DELIVERY_AREA_INACTIVE` (2.2 notes, 6.4). Return time during a hand-over: **chosen: lock** — the hand-over locks the orders' areas `FOR SHARE` after the tickets and before reading their minutes (lock order 2.4: … tickets → delivery area → hand-over …; the guard takes the same lock as a backstop), so it never fails: it waits for an edit and takes the new time, or the edit waits (2.6.1 races c5 / c6). No retry or 409 needed |
| **MINOR-3** phone / address in too many shapes | The customer's phone and address went into 409 bodies, the day-close blockers and the history | `RiderHandoverBrief` (no phone, no address) for `ALREADY_HANDED_OVER`, `HANDOVER_NOT_OUT`, the day-close `riders_out`, `GET /api/pos/rider-handovers`, `PosOrder.rider_handover`; the full `RiderHandover` only in `RiderSlip`, `RiderOutstanding` and (as `Receipt`) `customer_bills` (6.2) |
| **MINOR-4** sales vs cash | Not stated which counter a rider bill's sale and cash count for | 5.4 and 12: sales by POS use `pos_order.pos_counter_id`; cash uses the bill's shift and counter (the receiving POS); a carried order's bill falls in the receiving day (O-22) |
| Docs leftovers | MODULE-BOUNDARIES open decisions and live type; a misquoted source word; POS-3 8.5's note | `docs/architecture/MODULE-BOUNDARIES.md`: open decisions "PKQ-02, PKQ-10, PKQ-11 (PKQ-09, PKQ-39 … 43 answered 2026-12-12)", live type `POS_RIDER`; 0: "recived" → "received" as in the source (requirements, plan R-61); `pos-3-contract.md` 8.5: "(superseded: pos-4-contract.md 0 / 10.2, R-66 changed 2026-12-12)" |

---

## 19. Build notes (backend, `feat/pos-4-be`, 2026-12-12)

Built from this file (revision 2) by the Backend agent. Every item below is either a finding of the independent re-review of revision 2 (**PASS WITH NOTES**) applied in the build, or a deviation / technical choice the build had to make. Nothing else differs from sections 0 – 18. The migration is 2.2 extracted by script, with only the MINOR-1 / MINOR-2 changes below; the grants are 2.3 appended to `backend/scripts/runtime-grants.sql` with `out_digest` added.

### 19.1 Re-review of revision 2: how each finding is applied

| Finding | Applied |
|---|---|
| **MINOR-1** a `pos_day_riders_carry` row committed without the close blocks every later close | **Deliberate deviation from 2.2 "copy exactly":** `pos_check_day_riders_carry_closed()` and `CREATE CONSTRAINT TRIGGER pos_day_riders_carry_closed AFTER INSERT ON pos_day_riders_carry DEFERRABLE INITIALLY DEFERRED FOR EACH ROW` raise at COMMIT unless the day `NEW.business_day_id` is CLOSED with `closed_by = NEW.confirmed_by` ("A confirmation of what carries over is written only with the close of its day, by its closer (PKQ-43)"). Down drops the trigger and the function before `DROP TABLE pos_day_riders_carry`. Test (`pos-riders-db-postgres.test.ts`, runtime role): a carry row alone is refused at COMMIT and nothing stays; a carry row by the Manager with the close by a Cashier is refused (riders guard); with the close by the confirmer it commits. |
| **MINOR-2** the confirmation compares only counts and sums | **Deliberate deviation from 2.2:** `pos_day_riders_carry.out_digest text NOT NULL CHECK (out_digest ~ '^[0-9a-f]{32}$')`; a new SQL function `pos_riders_out_digest(branch)` = `md5('H:' || <the OUT hand-over ids, sorted, comma-separated> || ';C:' || <the ids of the slips whose change is not back, sorted>)` (branch-wide, any day); `pos_riders_out_matches(branch, handovers, orders_due, changes, change_out, out_digest)` gains the sixth argument and compares the digest; `pos_guard_day_riders_carry` and `pos_guard_business_day_riders` pass it. `RidersOut.confirm` and the body's `riders_out_confirm` gain `out_digest` (required when `riders_out_confirm` is sent); the service compares all five values, the database the same through the guards. Grants: `out_digest` in the INSERT list. Down drops `pos_riders_out_matches(text, integer, numeric, integer, numeric, text)` and `pos_riders_out_digest(text)`. Tests: the API (one OUT order received and another of the same amount handed out: counts and sums equal, digest different, the old confirmation `409 DAY_HAS_RIDERS_OUT`) and the database (a carry row with the old digest, or with a forged one, refused by the carry guard; `pos_riders_out_matches` false with the old digest, true with the new). |
| Docs nit | `docs/engineering/pos-kds-purchaser-plan.md` (PKQ-41 row of the struck table): "pura customer" is marked as the pre-form draft wording; the form as asked says "purana customer" (0). |

### 19.2 Deviations and technical choices of the build

1. **POS_RIDER live row and 1 KB.** The worst row (name 40 and note 200 characters of 3- or 4-byte UTF-8) is about 1 100 bytes, over `data_change`'s 1 024 (the "≈ 350 bytes" of 2.1 / 11.2 did not count the note). As KDS_TICKET's `lines_omitted`: when the row would exceed 1 KB its `note` is `null` and `note_omitted: true` is added (`posRiderFields`, `rider-live.ts`); the screen reads the rider for the note. Otherwise the row equals `RiderRow` without `live_version`. Tested (unit and integration: the stored row ≤ 1 024 bytes).
2. **Start data.** `PosStart.delivery_areas` (active, sort order); `riders` only for a holder of `pos.rider.view` — the key is **absent** otherwise (not `null`). `unpaid_count` counts the open day's unpaid orders plus orders carried OUT with a rider from closed days (as the unpaid list).
3. **Unpaid list.** `GET /api/pos/orders/unpaid` of the OPEN day (default or its id) also lists the orders still OUT with a rider from closed days (PKQ-43); the list of a closed day lists only its own orders.
4. **`BusinessDay.riders_carried`** is on every day shape (close answer, `GET /api/pos/days`, start's `day`): the confirmed figures and `confirmed_by_name`, or `null`.
5. **Error bodies the contract named without fields:** `404 POS_ORDER_NOT_FOUND` on a hand-over `{ order_ids }`; `409 ORDER_DAY_CLOSED` on a hand-over `{ order_ids }`; `409 CREDIT_APPROVAL_PENDING` on a hand-over `{ order_ids }` (no request body: nothing behind `customer.view` is sent); `404 RIDER_HANDOVER_NOT_FOUND` `{ handover_ids }`; `404 RIDER_SLIP_NOT_FOUND` `{ slip_ids }`; `409 HANDOVER_OTHER_RIDER` `{ handover_ids }`; `409 CHANGE_NOT_OUT` `{ slips: { slip_id, slip_number, change_amount, returned }[] }` (also for a slip of another rider or without change); `409 RIDER_INACTIVE` (message only); `409 CHANGE_EXCEEDS_DRAWER` `{ expected_cash }`; `409 TAX_LOCKED_RIDERS_OUT` `{ count }`; `409 DELIVERY_CHARGE_ABOVE_AREA` `{ area_delivery_charge }`; `409 DELIVERY_CHARGE_CHANGED` from order create `{ delivery_area: DeliveryArea }`, from the charge change `{ delivery_charge, changes: DeliveryChargeChange[] }`; `409 DELIVERY_AREA_INACTIVE` `{ delivery_area }`; `409 BILL_TOTAL_CHANGED` (POS-3) gains `delivery_charge`.
6. **Receipt validation** (`400 VALIDATION_ERROR`, before any write): a CREDIT method, a method or a reference on a paid-before hand-over, a reference on a cash line, an unknown method, nothing selected, a hand-over or slip twice. An unpaid hand-over of amount 0 is billed without a payment part.
7. **Late alert facts and text.** `handed_at` / `due_at` are the database's ISO times (microseconds); the body's "due 14:30" is in Asia/Karachi. Resolve facts carry `at` (as POS-3's resolve events, P1a `Resolution`). The lock-screen text is "Rider late" / "Imran · order #1043".
8. **One repository for every POS-4 route.** `PgPosRiderRepository` / `RiderService` / `api/register-pos-riders.ts` serve areas, riders, hand-over, receipts, reads **and** `PUT /api/pos/orders/:id/delivery-charge` (16 item 5 put the charge change "in the order service"; the logic is `persistence/delivery-charge.ts`, shared with order create). `buildApp` gains the option `posRiderRepository` (wired in `server.ts` and the test harness).
9. **Race mapping.** `mapRiderRace` maps the messages of 2.2 notes (tax / bill of this moment → `BILL_TOTAL_CHANGED`, inactive rider, closed day, drawer, closed shift), `pos_rider_handover_one_per_order` → `ALREADY_HANDED_OVER` (re-read), `pos_bill_one_per_order` → `HANDOVER_NOT_OUT`, the two request-key indexes → one retry (then replay). Order create maps the area messages (`mapDeliveryAreaRace`); pay later maps "out with a rider" → `ORDER_WITH_RIDER`; the day close maps the riders guard → `DAY_HAS_RIDERS_OUT` with the four lists read again. The charge-change guard messages are **not** mapped: the service locks the order first and reads the charge in its own statement after the lock, so they cannot be reached by a race (a 500 there would be a bug).
10. **Charge reads after the lock.** Every bill / hand-over / receipt figure reads `pos_order_delivery_charge` in a statement of its own after the order lock (a STABLE function in the locking statement would use the snapshot taken before the wait).
11. **Audit.** ORDER / CREATE of a delivery order (POS-2 `pos_order_audit`) also records `delivery_area` and `area_delivery_charge`; RIDER / UPDATE records the outstanding at the change (12); BILL / PAY of a rider bill records `rider_receipt_id` and every bill `delivery_charge`.
12. **Health** exactly as 9.4 (`scheduled`; `oldest_pending_seconds` from when due).
13. **Down / Up check** compares a catalog fingerprint (functions with their definitions, constraints, triggers, indexes, columns) instead of `pg_dump` (no client binary needed by the tests); Down refuses with a rider.
14. **POS-2 / POS-3 tests changed (16 item 6, additive):** `pos2-harness.ts` gains `deliveryAreaFixture()` (charge 0, so the old totals stay) and `pos3-fixtures.ts`'s `delivery()` names it; `pos-orders` (delivery body, `rider_id` in the row keys and the worst row), `pos-payments` (row keys, four blocker lists), `pos-station` (Cashier column), `permissions` (unit and integration: catalog, seeds, closure), `pos-name-key` (eleven indexes), `pos-payments-db` (Down / Up of POS-3 now first steps back over POS-4), `item` and `uom-brand-pack` (migration list), `notifications`, `local-server` (lines 152, 214 and the new scheduled case), `pos3-domain` (`BillFigures.delivery_charge`), `pos-text-rules` (delivery body).
16. **Master's request (frontend build): the "rider late" resolve carries the receiving POS.** `pos.rider_overdue_resolved` facts are `handover_id`, `outcome` (`RECEIVED`), `by_name`, `at` **and `counter_name`** (the receiving shift's counter); the notification's `resolution` is `{ outcome, by_name, at, counter_name }` ("Received at POS 2 by Ali · 15:05"). P1a's `Resolution` gains the optional `counter_name` (other event types are unchanged). Still no amount and no customer (strict schema, unit-tested).
17. **Master's request (frontend build): `Receipt.rider_receipt_number`** — the rider receipt number of a bill paid through a rider receipt ("Received from rider Imran · Rider receipt 45"), `null` for every other receipt and for an UNPAID_BILL (`Bill.rider_receipt_number` as 6.2).
18. **Not done here:** `docs/engineering/live-data-events-contract.md` is not amended (11.1 asks for it; it is outside the backend's files): the POS_ORDER row gains `rider_id` and `payment_state` `WITH_RIDER`; the new type POS_RIDER (`pos.rider.view`, no location, `note_omitted` as item 1).

### 19.3 What was built and tested

Files: migration `202612150010_pos_riders_delivery.sql`; `scripts/runtime-grants.sql`; identity catalog; platform (`outbox-writer.ts` `notBefore`, `data-change-writer.ts` riders, `record-locks.ts`, `visibility.ts`, `health-routes.ts`); notifications (two definitions, lock-screen text); POS domain (`rider-types.ts`, `rider-schemas.ts`, `rider-live.ts`, `rider-events.ts`, `bill-math.ts`, order / pay types and schemas), application (`rider-service.ts`, `rider-repository.ts`; order / payment services), persistence (`rider-handover.ts`, `rider-receipt.ts`, `rider-sql.ts`, `rider-store.ts`, `rider-race.ts`, `delivery-charge.ts`, `pg-pos-rider-repository.ts`; POS-2 / POS-3 files changed additively: `order-write.ts` with `markDoneInTransaction`, `order-sql.ts`, `pay-and-send.ts`, `bill-write.ts`, `receipt-sql.ts`, `shift-sql.ts`, `credit-request-store.ts`, `bill-settings-store.ts`, `pg-pos-order-repository.ts`, `money-audit.ts`); routes `register-pos-riders.ts`. Regenerated `docs/reference/DATABASE.md`, `PERMISSIONS.md`, `ERROR-CODES.md`. Tests: `pos-riders-postgres.test.ts` (15.2), `pos-riders-db-postgres.test.ts` (guards as the runtime role, MINOR-1, MINOR-2, Down / Up), `pos-riders-speed-postgres.test.ts` (15.4), `pos4-domain.test.ts`.

Speed (15.4; real HTTP on localhost, one run on the build machine; QA re-measures). Data: the POS-3 volume (400 items + 20 deals, 1 500 takeaway orders in the day, 1 300 of them paid) + 30 areas, 30 riders and **2 000 hand-overs in the same day** (1 560 delivery orders paid before hand-over, handed in slips of 4 and received; 400 unpaid handed and received in the measured runs; 40 OUT at the end): hand-over of 1 order p95 **41.0 ms**, of 4 orders p95 **32.0 ms** (40 runs each); hand-over → POS_RIDER / POS_ORDER on another POS stream p95 **39.5 ms**; receipt of 10 orders (cash) p95 **52.4 ms**, → POS_RIDER on another stream p95 **56.2 ms**; `GET /api/pos/riders/outstanding` (30 riders, 40 OUT) p95 **4.9 ms**; `GET /api/pos/riders/:id/outstanding` (12 OUT) p95 **7.1 ms**; `GET /api/pos/start` with 30 areas and 30 riders p95 **50.2 ms** (POS-3's 64.9 ms + 20 ms budget: within); "rider late" notification after the due time by a worker polling every 5 s with no wake-up (production setting) p95 **4.0 s** (5 alerts; target ≤ 1 minute).

## 20. Build notes (frontend-POS)

Built on `feat/pos-4-fe` from 997437b against this contract only (the backend is not merged yet: every request is stubbed in the tests with `fetch-routes.ts` and the typed fixtures `src/features/pos/__tests__/pos4-fixtures.ts`; live rows with `dispatchLiveData`). Where the contract left a screen detail open, the safest reading below was used; none changes a business rule. Items marked **deviation** differ from a sentence of 13 / 14 and need the Master's word if the sentence must hold.

| # | Point | Reading used |
|---|---|---|
| F-1 | `out_digest` (re-review note) | `RidersOutConfirm.out_digest` is typed optional; the day-close dialog sends `riders_out.confirm` **as received** as `riders_out_confirm` (digest included whenever present), never rebuilt from the figures. A confirmed carry is sent again with every later Close press (e.g. after `DAY_HAS_UNPAID_ORDERS`) while it equals the latest `riders_out.confirm` (digest compared too); a new `DAY_HAS_RIDERS_OUT` clears it and the list is confirmed again |
| F-2 | `expected_total` of `CreateOrderBody` | Keeps its POS-2 meaning (the items total). The charge is checked by `expected_delivery_charge` = the area's charge shown, also when `delivery_charge_change` is sent (6.4: the change's `old_charge` is the area's charge). `expected_bill_total` (Pay & Send, pay later) includes the charge now (5.1) |
| F-3 | Cart charge change (14.2a) | Offered only when the chosen area's charge is above 0; choosing another area drops the change; a value equal to the area's charge is not sent (it would be `400`). `DELIVERY_CHARGE_CHANGED` / `DELIVERY_CHARGE_ABOVE_AREA` drop the change, re-read start and show the new charge; `DELIVERY_AREA_INACTIVE` / `_NOT_FOUND` clear the area with "Choose another area" (the cart stays) |
| F-4 | Order detail charge change | Shown for an UNPAID delivery order with an area, no hand-over, area charge above 0 (raising back up to the area's charge is allowed by 2.2 3b and offered). `ORDER_ALREADY_PAID` / `ALREADY_HANDED_OVER` close the dialog with the message and re-read the order. The detail's Total line = items + charge now (before tax, like POS-3's items total) |
| F-5 | Hand-over "Collect Rs X" and "back by" (14.3) | The row carries no charge, so each ticked order is read once (`GET /api/pos/orders/:id`: charge now, area) and its amount is `computeBill(items, start tax setting, charge)` (0 when PAID); "back by" = now (server clock) + the largest return minutes of the ticked orders' areas from the start data. The server's slip (stamped `due_at`, `amount_due`) is what prints |
| F-6 | Orders offered in the hand-over | The order it was opened from (any kitchen state, Done included: 7.1 "already Done skips the Done write") plus the board's In kitchen / Ready delivery orders without `rider_id`, not `APPROVAL_PENDING` / `WITH_RIDER`; ≤ 10 ticked. An order read without a delivery area blocks the button on screen |
| F-7 | Drawer cap | One `GET /api/pos/shifts/current` when the dialog opens with an open shift (`figures.expected_cash`); `CHANGE_EXCEEDS_DRAWER.expected_cash` replaces it. Without an open shift the change field is hidden ("Open your shift to give change") |
| F-8 | PKQ-31 in the hand-over | A ticked order not Ready (row / detail state) shows "Kitchen has not pressed Ready" and one confirmation tick; `confirm_not_ready: true` is sent only then. After `409 ORDER_NOT_READY` the confirmation is asked; the new body gets a new key (a refused request stores nothing, 6.1) |
| F-9 | Printing | The rider slip and the customer copies print as **one** print job (page break between them), under the device setting "Print rider slip" (`pos.print_rider_slip`, default on, tick box in the dialog). The rider receipt prints under POS-3's "Print receipt after payment" (`pos.print_receipt`). Reprints: slip from the Riders page (not counted, O-14), rider receipt with "DUPLICATE" |
| F-10 | Receive body | `method_id` is sent for every unpaid ticked hand-over (Cash by default, from the start data / `GET /api/pos/payment-methods`), none for a paid-before one; `reference` only for card / online when typed. `expected_total` = Σ amounts ticked + Σ change ticked |
| F-11 | "Already received elsewhere" | `HANDOVER_NOT_OUT` → "Already received at POS 2 by Ali · 14:05" from the brief's `receipt` and `settled_at`, then one re-read. `RIDER_TOTAL_CHANGED` carries the outstanding but not who received, so the dropped line says "Already received elsewhere" |
| F-12 | Riders tab and badge | "Riders (n out)" counts riders with orders or change out; "late" = orders out and `next_due_at` passed on the server clock, re-rendered each minute. The sidebar's late badge is set by the Counter while it is open (new shell helper `src/lib/nav-badges.ts`, a few lines in `Sidebar.tsx`); the Riders page does not set it |
| F-13 | "from 12 Dec" | On the Counter: `business_date` before the OPEN day's date. On the Riders page (no start data): before today's Asia/Karachi date on the server's clock |
| F-14 | Day-close "Receive" | On the Counter it opens the receive dialog for that rider; on Business days (no receive dialog there) it says "Receive on the Counter" |
| F-15 | Board | Delivery rows Ready without a rider get **Hand over** (opens the dialog) instead of Done for a holder of `pos.delivery.handover`; "Customer collected (Done)" is in the order detail (secondary). A WITH_RIDER row shows "With Imran" (blue) and no Pay; a paid order out shows "Paid" + "Rider Imran" |
| F-16 | Notification | `pos.rider_overdue` uses the generic INFO row (title, body, link, no buttons); entity `POS_RIDER_HANDOVER`, "Open riders" on the notification page. The resolved text is the generic "Received by Ali · 15:05" (the resolve facts carry `by_name` and `at`, not the counter) — **deviation** from 9.1's "Received at POS 2 by Ali". **Resolved at integration (21.2 item 1)** |
| F-17 | Bill of a rider receipt (13.3) | Prints "Received from rider Imran" when `Receipt.rider_name` is set. `Receipt` (6.2) has no rider receipt number, so "· Rider receipt 45" is not printed — **deviation**; it needs `rider_receipt_number` on `Receipt` (backend). **Resolved at integration (21.2 item 2)** |
| F-18 | Customer copy banner (13.2) | "UNPAID — PAY THE RIDER (Imran)" in place of "UNPAID BILL — NOT A RECEIPT" |
| F-19 | Unpaid tab | WITH_RIDER rows of the open day are listed (no Pay). Carried WITH_RIDER orders of an earlier day returned by `GET /api/pos/orders/unpaid` are not shown on the Counter's Unpaid tab (the board holds the open day only); they show on the Riders tab and page — **deviation** from 6.4's "also carried ones of earlier days" for that tab. **Resolved at integration (21.2 item 3): shown** |
| F-20 | Dialog width | Hand-over and receive use the 640 px modal; big touch targets (≥ 44 – 56 px), `data-autofocus` on the first rider / first line / first field; Enter = Receive when valid, Enter = close on the result panel |
| F-21 | Requests | The Counter opens with one request as before (areas and riders come with `GET /api/pos/start`); POS_RIDER is added to the stream only for a holder of `pos.rider.view` (its own hello handler re-reads start on a fresh connection). Riders page: four parallel reads (outstanding, payment methods, bill settings, current shift); a rider expanded: his outstanding + his last 5 receipts |
| F-22 | Not verified | Everything against the real backend (not merged): field names of the POS_RIDER live row (11.2, `live_version` from the event), the 409 detail keys (`order_ids`, `orders`, `handovers`, `slips`, `outstanding`, `expected_cash`, `delivery_area`, `delivery_charge`, `changes`, `blockers.riders_out`), the `riders` field absent for a caller without `pos.rider.view`, and `riders_carried` on `GET /api/pos/days`. QA should run the screens against the backend branch once merged. **Verified at integration (21.1)** |


---

## 21. Integration notes (branch `feat/pos-4`, 2026-12-12)

Written by the Integration agent after joining `feat/pos-4-be` and `feat/pos-4-fe` on main (POS-1 – POS-3) at c7ddb2a. Each point is a fix made at the join, on the side that deviated, or a reading confirmed on the real server. No shape of section 6, no business rule, permission, threshold or database object changed (no migration); the backend needed no change.

### 21.1 Shapes end to end

The real API (freshly migrated throwaway database, runtime role with `runtime-grants.sql`, Owner from `npm run user:create-owner`, two Cashiers, a Manager, and a Cashier with `pos.rider.view` DENY) was driven through every route the POS-4 frontend calls (`features/pos/api.ts` POS-4 block, `riders/*`, the delivery pieces of `order/*` and `pay/*`, the notifications of `pos.rider_overdue`): areas and riders (create, edit, same-values edit, lists, `?active`), Send / Pay & Send of delivery orders (with and without `delivery_charge_change`), order detail, order bill (unpaid, OUT, paid by a rider receipt, carried), bill, charge change (change, same value, raise back to the area's charge), hand-over (two orders + change, replay, no change), receipts (cash with change netted, replay, carried on the next day, online with a reference), outstanding list, one rider's outstanding (also carried), hand-over history (`status`, `day_id`, `rider_id`, `late`, paging with `X-Next-Cursor`), slip, receipt list and reprint, current shift and shift detail, day close with riders out, `GET /api/pos/days`, start data (no day, with a shift, riders out, next day, without `pos.rider.view`), and the live and notification events. **117 answers, error-body details and events** were written as typed literals against the frontend's own types (`PosStart`, `DeliveryArea`, `RiderRow`, `PosOrder`, `PosOrderRow`, `PayAndSendPaid`, `Bill`, `Receipt`, `HandoverResult`, `ReceiveResult`, `RiderOutstanding`, `RiderHandoverBrief`, `RiderSlip`, `RiderReceipt`, `ShiftDetail`, `BusinessDay`, `RidersCarried`, `DayCloseBlockers`, `RidersOut` with a required `out_digest`, `BillFigures`, `BillSettings`, `CreditRequest`, `NotReadyTicket`, `LiveEvent`, `Notification`, `NotificationList`, `Resolution`) and type-checked (excess and missing properties, nulls). After the fixes of 21.2 every one passes. Every item F-22 listed as not verified is verified here.

Confirmed on the real server:
- **POS_RIDER live row**: exactly `RiderRow` without `live_version` in the strict fields (the writer adds `live_version`); after a hand-over on POS 1 the row reached another POS's stream in 46 ms; a rider with a 200-character note of 4-byte characters is sent with `note: null, note_omitted: true` (408 bytes), a 3-byte note of the same length still fits (983 bytes, no omission). A Cashier with `pos.rider.view` DENY who asks for `POS_RIDER` gets the stream (200) but no POS_RIDER row; `GET /api/pos/riders` answers him 403.
- **Start data**: `delivery_areas` (active, sort order; an inactive area left out); `riders` present for a holder of `pos.rider.view`, the key **absent** otherwise (19.2 item 2); `unpaid_count` counts carried orders (2 on the next day).
- **POS_ORDER**: `payment_state` `WITH_RIDER` and `rider_id` after a hand-over; `PAID` after the receipt; a paid-before order out keeps `PAID` with `rider_id`.
- **Hand-over answer**: `slip.counter_name` "POS 1" with change, `null` without; `bring_back` = orders due + change; `customer_bills` only for the unpaid order (`UNPAID_BILL`, `rider_name` set); `Idempotent-Replay: true` on the replay; another body with the same key → `409 IDEMPOTENCY_CONFLICT`; no key → `400 IDEMPOTENCY_KEY_REQUIRED`.
- **Receipts and bills**: `Receipt.rider_receipt_number` and `rider_name` on the bill of a rider receipt, `null` on an `UNPAID_BILL` of an order OUT (which carries `rider_name`); `delivery_charge_changed: true` and the lowered charge on a changed order's bill; the online line keeps its reference.
- **Shift figures**: giver's shift `rider_change_out` 500 and a `RIDER_CHANGE` entry −500 with `rider_slip_number`; receiver's shift `rider_cash` 1 250 (inside `cash_sales`), `rider_change_back` 500, expected cash = float + 1 250 + 500; its `RIDER_CHANGE_BACK` entry carries **both** `rider_receipt_number` and the `rider_slip_number` of the change returned (6.2 allows both; see 21.2 item 6).
- **"Rider late"**: INFO, link `/pos/riders?rider=<id>`, entity `POS_RIDER_HANDOVER`, payload exactly the nine keys of `riderOverdueFacts` (no amount, no customer), one per hand-over (a paid-before order out gets one too, O-4); not sent to a Cashier; resolved with `{ outcome: 'RECEIVED', by_name, at, counter_name: 'POS 2' }`.
- **Day close (6.10)**: a Cashier → `409 DAY_HAS_RIDERS_OUT`, `can_close_with_riders_out: false`; a Manager without or with changed figures → the same with `true`; with the confirmed figures (and `out_digest`) the next blocker (`DAY_HAS_OPEN_SHIFTS`) follows, then `200` with `riders_carried` (also on `GET /api/pos/days`); every refusal carries the four lists.
- **Every 404 / 409 body** of 19.2 item 5, as the screens read them: `ALREADY_HANDED_OVER { handovers: RiderHandoverBrief[] }` (hand-over and charge change), `HANDOVER_NOT_OUT { handovers }` (brief with `receipt` and `settled_at`), `RIDER_TOTAL_CHANGED { outstanding: RiderOutstanding }`, `ORDER_NOT_READY { orders: { order_id, tickets }[] }`, `CHANGE_EXCEEDS_DRAWER { expected_cash }`, `NOT_A_DELIVERY_ORDER` / `POS_ORDER_NOT_FOUND` / `ORDER_DAY_CLOSED` / `ORDER_HAS_NO_DELIVERY_AREA` / `CREDIT_APPROVAL_PENDING` on a hand-over `{ order_ids }`, `HANDOVER_OTHER_RIDER` and `RIDER_HANDOVER_NOT_FOUND { handover_ids }`, `RIDER_SLIP_NOT_FOUND { slip_ids }` (receipt; none on the slip read), `CHANGE_NOT_OUT { slips: { slip_id, slip_number, change_amount, returned }[] }`, `REFERENCE_REQUIRED { handover_id }`, `PAYMENT_METHOD_INACTIVE { method_ids }`, `ORDER_WITH_RIDER { rider_name, handover_id }`, `TAX_LOCKED_RIDERS_OUT { count }`, `DELIVERY_CHARGE_ABOVE_AREA { area_delivery_charge }` (order create and charge change), `DELIVERY_CHARGE_CHANGED { delivery_area: DeliveryArea }` (order create) / `{ delivery_charge, changes }` (charge change), `DELIVERY_AREA_INACTIVE { delivery_area }`, `DUPLICATE_DELIVERY_AREA_NAME { delivery_area }`, `DUPLICATE_RIDER_NAME { rider }`, `BILL_TOTAL_CHANGED { subtotal, delivery_charge, tax, total, bill_settings }`, `ORDER_ALREADY_PAID { bill }` and `CREDIT_APPROVAL_PENDING { credit_request }` on the charge change; `RIDER_INACTIVE`, `NO_OPEN_SHIFT`, `NO_OPEN_DAY`, `DELIVERY_AREA_NOT_FOUND`, `POS_RIDER_NOT_FOUND`, `RIDER_RECEIPT_NOT_FOUND` with the message only; `400 VALIDATION_ERROR` with `issues` (no area on a delivery, an area on a takeaway, a charge change equal to the area's charge, a reason of two characters, a CREDIT method or nothing selected on a receipt); `403` without the code.
- **Carried over a closed day (PKQ-43)**: on the next day the order is in `GET /api/pos/orders/unpaid` (`WITH_RIDER`, the old day's id) and its hand-over in the rider's outstanding with the old `business_date`; a hand-over of a closed day's order → `ORDER_DAY_CLOSED`, before the next day is started → `NO_OPEN_DAY`; the rider's receipt writes the bill with the **new** day's id and the receiving shift.

### 21.2 Mismatches and fixes

| # | Found | Side | Fix |
|---|---|---|---|
| 1 | F-16: the resolve facts carry `counter_name` (19.2 item 16) but the frontend's `Resolution` did not, so the row read "Received by Ali" | frontend | `Resolution.counter_name?` (optional: other event types have none); `resolutionText` reads "Received at POS 2 by Ali · 15:05" when it is set. Tests: `format.test.ts`, `PosRidersPages.test.tsx` |
| 2 | F-17: the real `Receipt` has `rider_receipt_number` (19.2 item 17); the frontend type lacked it (an excess property in the shape check) and the bill printed no number | frontend | `Receipt.rider_receipt_number: number \| null`; the bill prints "Received from rider Imran · Rider receipt 45" (13.3). Test: `PosReceipts.test.tsx` |
| 3 | F-19: `GET /api/pos/orders/unpaid` and `unpaid_count` include orders of an earlier day still OUT with a rider, but the board dropped every row of another day, so "Unpaid (2)" became "(0)" once the list loaded | frontend | **Decided: shown.** A carried order (another day, `WITH_RIDER`) is on the Unpaid tab only, with "With Aslam" and "From 12 Dec 2026", no Pay; kept across start re-reads; it leaves when its POS_ORDER row turns PAID; the count follows. Test: `PosRiders.test.tsx` (F-19) |
| 4 | POS_RIDER rows with `note_omitted` replaced the held note by `null` | frontend | `useRiders` keeps the note it holds when `note_omitted` is set (the note does not change with the money; Delivery setup reads the riders list for edits). Test: `pos4-units.test.ts` |
| 5 | `BILL_TOTAL_CHANGED` carries `delivery_charge` (19.2 item 5); the pay dialog kept the old delivery line with the new total | frontend | the dialog takes `delivery_charge` from the refusal and marks the line "(changed)" when it moved. Test: `PosRiders.test.tsx` (pay later) |
| 6 | The cash account showed the `RIDER_CHANGE_BACK` entry as "Rider slip 1" because the real entry carries both numbers | frontend | the entry reads "Rider receipt 1 (slip 1)"; `RIDER_CHANGE` keeps "Rider slip 1" (6.11). Test: `PosRidersPages.test.tsx` |
| 7 | 19.2 item 18: `live-data-events-contract.md` not amended | docs | amended: POS_ORDER `rider_id` and `WITH_RIDER`; the type POS_RIDER (fields, `pos.rider.view`, no location / department, `note_omitted`), topics, the money exception, per-page topic |

### 21.3 Readings left as they are

- **"Back by" in the hand-over dialog (F-5)** is computed from the start data's area minutes; after a Manager changes an area's return time, a Counter that has not re-read its start data shows the old estimate (smoke: "back by 18:12" on screen, "Back by 17:57" on the printed slip, which takes the server's `due_by`). The server stamps the due time; only the on-screen estimate lags until the next start read. Left as is (no business effect).
- The smoke ran both "days" on one calendar date, so the carried order reads "From 12 Dec 2026" on a day also dated 12 Dec; on a real next day the dates differ.

### 21.4 Real end-to-end (Python Playwright, Chromium, the built app served by the API)

Throwaway database, runtime role, Owner from the repository script with a throwaway password (kept outside the repository); menu, counters POS 1 / POS 2 and the users (Sana and Bilal, Cashiers; Imran, Manager) set up through the API. On the screens: the Owner adds area Gulberg (Rs 150, 45 min) and rider Imran, the Manager area DHA (Rs 200, 30 min) and rider Aslam (Delivery setup); Sana starts the day and opens her shift on POS 1 (float 5 000); order #1 Delivery / Gulberg, the cart shows "Delivery charge (Gulberg) 150", total 1 250, sent without payment; order #2 Delivery / DHA, charge lowered to 100 with a reason ("Delivery charge (changed) (DHA)"), Pay & Send cash 1 200, the receipt prints "(changed)"; Bilal opens his shift on POS 2 with the Riders tab open; the Manager sets Gulberg's return time to 5 minutes; Sana hands #1 and #2 to Imran from the order detail with change 500 ("From my drawer (Rs 6,200 in drawer)", bring back Rs 1,750), the rider slip and the customer copy print as one job; #3 (DHA) is handed to Aslam and left out. Measured: **hand-over click → Imran's row "Rs 1,750" on POS 2's Riders tab 100 ms** (63 – 100 ms over four runs); after 5 minutes the Manager's notifications page shows the live toast "Rider late: Imran Rider · Order #1 (token 1) · Gulberg · due 17:50" **301 s after the hand-over** (due time + the worker's 5-second poll); the Cashiers get no such notification; POS 2's row turns red "late". Bilal (POS 2) opens Imran: order #1 cash Rs 1,250, order #2 "Delivered · Rs 0", change from slip 1 Rs 500 ticked → "Take Rs 1,750 cash from Imran Rider" → Receive & print: "Received · Rider receipt 1", the rider receipt prints ("CASH TAKEN Rs 1,750"); **receipt click → Imran's row gone from POS 1's Riders tab 55 ms** (55 – 80 ms over four runs). POS 2's shift: cash sales 1 250 = cash from riders 1 250, change back 500, expected cash 2 750 (float 1 000 + 1 750), cash account "Change back · Rider receipt 1 (slip 1)"; order #1's bill is written in POS 2's shift (counter POS 2, rider receipt 1); POS 1's shift: change to riders 500, expected 5 700. The Manager's notification now reads **"Received at POS 2 by Bilal Cashier · 17:51"**. Both shifts closed; Sana presses Close day: "Riders are still out. A Manager or the Owner can close the day with riders out …", no carry button; the Manager presses Close day: the riders-out list (Aslam: 1 order Rs 1,300), "Close the day — carry Rs 1,300 to tomorrow" → the second confirmation naming Aslam → closed, `riders_carried` `{ handovers: 1, orders_due: 1300.00, change_slips: 0, change_out: 0.00, confirmed_by_name: Imran Manager }`. Next day: Bilal starts the day and his shift on POS 2; Unpaid (1) shows Token 3 "With Aslam Rider" "From 12 Dec 2026" without Pay; Aslam pays (Rider receipt 2): the bill has the **new day's id and the new shift** (cash from riders 1 300); the Unpaid list is empty. Screenshots (24, outside the repository): delivery setup (areas, riders), the cart's area and charge change, the changed-charge receipt, the hand-over dialog with the drawer cap, the rider slip with the customer copy (print preview), POS 2's Riders tab (outstanding, late), the Manager's toast and notification (open, resolved), the receive dialog and result, the rider receipt (print preview), POS 1's panel after the receipt, POS 2's My shift, the Cashier's blocked close, the Manager's riders-out list and carry confirmation, the closed day, the next day's Unpaid tab, receive and result.

### 21.5 Checks run (2026-12-12, on this branch)

Backend (`/opt/node24`, Node 24): full suite **77 files, 1 625 tests passed** (438.6 s, real PostgreSQL 16, throwaway database); `typecheck` and `lint` clean; `db:reference -- --check` on a freshly migrated `_test` database: DATABASE.md, PERMISSIONS.md, ERROR-CODES.md up to date. The suite's POS-4 speed lines on this machine: hand-over of 1 order p95 20.4 ms, of 4 orders p95 30.6 ms; hand-over → POS_RIDER / POS_ORDER on another stream p95 40.1 ms; receipt of 10 orders p95 81.9 ms, → POS_RIDER on another stream p95 81.8 ms; outstanding list p95 3.8 ms; one rider's outstanding p95 6.1 ms; start with 30 areas and 30 riders p95 52.2 ms; "rider late" after its due time 3.9 s.

Frontend: full suite **101 files, 1 229 tests passed** (233 s). The first full run had one failure outside POS-4, `RolesPermissionsPage.test.tsx` "a group tick box … shows 'some' when mixed" (`indeterminate` read right after the first render, set in a passive effect): it passed alone three times and in the full re-run; recorded as a flaky test under load, not changed here (permissions module). `typecheck`, `lint` clean; `build` passes: `order` 131.95 kB (gzip 36.38; 131.35 / 36.09 before the fixes of 21.2), `pay` 76.40 kB (19.06), `cart` 62.67 kB (18.21), `index` 75.22 kB (23.24), `vendor` 314.27 kB (99.29), CSS 50.94 kB (10.58).

The temporary shape-check file (the 117 typed literals) and the smoke script stay outside the repository; the throwaway databases and role were dropped.

---

## 22. Review fixes (independent Security review of 7497004: PASS WITH NOTES; branch `feat/pos-4`, 2026-12-13)

Each fix below is the Master's decision on a finding of the review; no business rule, permission code, threshold or database object changed (no migration). Shapes changed in 6.2 / 6.8 / 10.2 as marked "(22)".

| Finding | Fix | Tests |
|---|---|---|
| **MINOR-1** a Cashier without `pos.rider.view` still saw rider names and amounts in (a) the day-close 409 body `blockers.riders_out` and (b) `PosOrder.rider_handover` (decision: reduce) | (a) `readRidersOut` takes the caller's `pos.day.close.override` **and** `pos.rider.view`; without the view it returns `{ count, handovers: [], change: [], riders: [], confirm: null, can_close_with_riders_out: false }` (only the figures query runs). Every day-close answer carries this shape for such a caller (all four 409s and the riders-guard race re-read). The close itself compares the confirmation only against figures the caller could see: without the view nothing matches, so the close stays refused with riders out. `can_close_with_riders_out` = override **and** view (a custom role with the override but the view denied gets `false`: it has nothing to confirm; the shipped roles give the override only to Owner and Manager, who hold the view). (b) `viewOrder` (the same view function as the credit view, POS-3 21) reduces `rider_handover` to `{ rider_id, status }` (`RiderHandoverRef`) for every answer that carries a `PosOrder` (order detail, Done, delivery charge change, the order of create / add lines / pay answers). Frontend: `RidersOut.confirm` nullable; the day-close dialog shows "n deliveries or change are still out with riders" and the Manager / Owner sentence, no names, amounts or carry button, and sends no `riders_out_confirm`; the order detail shows "With a rider — the rider pays at any POS" / "Delivered by a rider" (or the rider's name from POS_RIDER rows when held), never a slip, time or amount; `isHandoverBrief` tells the shapes apart. | backend `pos-riders-postgres.test.ts`: the NoRider Cashier's order detail `rider_handover` = `{ rider_id, status: 'OUT' }` (the Cashier with the view gets the brief); the NoRider Cashier's close and a Manager with `pos.rider.view` DENY sending the right figures → `409 DAY_HAS_RIDERS_OUT` with the reduced `riders_out`. Frontend `PosRiders.test.tsx` (detail OUT / SETTLED reduced), `PosRidersPages.test.tsx` (count-only riders-out block, no carry, close body `{}`) |
| **MINOR-2** the rider-late resolve's `at` came from the API's clock (`new Date()`) | `rider-receipt.ts`: the settle `UPDATE … RETURNING ts(settled_at)` (the guard stamps `clock_timestamp()`); the resolve facts' `at` is that value (ISO, UTC, microseconds, as every POS time) | `pos-riders-postgres.test.ts` (rider late): the resolve event's `facts.at` equals the hand-over's `settled_at` formatted by the database |
| **Nit-1** the day-close change-slip list had no limit | `LIMIT 50` (oldest first), as the hand-overs; the "more" count is derived the same way as for hand-overs: `confirm.change_slips − change.length` (no new field) | `pos-riders-postgres.test.ts` (review fixes): 51 change slips out → `change` 50, `confirm.change_slips` ≥ 51; `handovers` 50 with `confirm.handovers` > 50 |
| **Nit-2** the hand-over dialog offered only the board's In kitchen / Ready rows, not delivery orders already Done but not handed over | No existing listing fits (`GET /api/pos/orders?state=DONE` cannot filter by type or hand-over, so the newest 50 Done could be all takeaways), so **one small read is added** (6.8): `GET /api/pos/orders/handover-candidates`, `pos.delivery.handover`, `200 PosOrderRow[]` of the OPEN day: DELIVERY, with an area (MAJOR-1: never one without), no hand-over, no credit approval waiting, READY or DONE, oldest first, ≤ 50. The dialog reads it once when it opens (F-6 extended) and lists those rows after the board's, one row per order (the board's live row wins, so a row the board shows with a rider is not offered); a Done row is handed over without the PKQ-31 confirmation (7.1: already Done skips the Done write); a row handed over meanwhile elsewhere is refused by the server with `ALREADY_HANDED_OVER` (line marked, 14.3). Note: a Done delivery order the customer collected himself ("Customer collected (Done)") has no hand-over either, so it is offered too; the cashier does not tick it. "The cashier's orders": the list is the branch's open day, as the board (rows carry no taker). | backend `pos-riders-postgres.test.ts`: Ready and Done delivery orders listed, in-kitchen / takeaway not, both leave the list once handed over (the Done one handed over without `confirm_not_ready`); the row equals the `GET /api/pos/orders?state=DONE` row; `403` for Store Keeper, Kitchen and a Cashier with `pos.delivery.handover` DENY, `STATION_NOT_ALLOWED` for a department screen; another branch `[]`. Frontend `PosRiders.test.tsx`: a Done delivery order from the server is offered and sent (`order_ids: ['o9', 'o11']`, no `confirm_not_ready`), takeaway / with-rider / duplicate rows are not, one read per dialog |

### 22.1 Independent QA of 7497004 (PASS WITH NOTES): fixes

| Finding | Fix | Tests |
|---|---|---|
| **QA MINOR-1** Receive dialog: Enter closed it (the close button had the first focus: the Modal focuses on open, before the rider's lines are read) | When the lines arrive (once), the first enabled line tick box takes the focus, so Enter = Receive (14.5) | `PosRiders.test.tsx`: the first line has the focus, Enter → one receipt (fails without the fix) |
| **QA MINOR-2** Shifts detail dialog (Manager): tile labels cut ("Change…", "Cash fr…") and values broken between "Rs" and the number at 1366 / 1920 | `ShiftFiguresView` gains `compact` (used by the Shifts detail dialog): at most three columns and wrapping labels whatever the screen width; values never wrap (every tile). My shift keeps the page grid | `PosRidersPages.test.tsx` (compact grid, wrapping labels, nowrap values; My shift grid unchanged), `PosShifts.test.tsx` (the dialog is compact, My shift is not) |
| **QA MINOR-3** day close: a confirmation refused because the riders-out list changed meanwhile was not explained; no tokens per rider | The dialog says "What is out with riders changed since you confirmed — check and confirm again" (a `DAY_HAS_RIDERS_OUT` after a confirmed carry, or a later refusal whose `riders_out.confirm` differs) until the list is confirmed again; each rider's line lists his orders ("Token 24, Token 23", "#1044" without a token, "and n more" past the 50 listed) | `PosRidersPages.test.tsx` |
| **QA MINOR-4** (Master's decision) an order with a rider showed only the items total | A delivery order **OUT** with a rider shows "Collect Rs …" — the slip's amount (bill total with the delivery charge), "Rs 0" when paid before the hand-over — on the board rows and in the order detail ("Out with Imran · Collect Rs 1,850", the rider line "paid before · collect Rs 0"); every other row keeps POS-3's items total. POS_ORDER carries no bill amount (live-data contract), so the Counter reads `GET /api/pos/rider-handovers?status=OUT` (6.8, `pos.rider.view`, ≤ 500) **only while some rider has orders out**, and again whenever a POS_RIDER row with orders out changes; with nobody out the Counter still opens with one request (6.3). Without `pos.rider.view` nothing is read (MINOR-1): the items total stays | `PosRiders.test.tsx` (Unpaid row, paid-before Done row, plain row; the detail line) |
| **QA MINOR-5** the rider picker (role `radio` buttons) ignored the arrow keys | Radio pattern: one Tab stop (the chosen rider, else the first), the arrow keys move to the next / previous rider (wrapping) and choose it | `PosRiders.test.tsx` |
| **QA note, POS-3 bug** (Master's decision: fix here): on a fresh database an Owner who added Card / JazzCash before the first day start left the branch without Cash and Credit for good ("Cash and Credit exist once") | `seedPaymentMethods`: each of Cash and Credit is added whenever its kind is missing — at day start (also repairs a branch already in that state) and before a new method is added; Card only with the branch's very first methods (day start). The unique indexes `pos_payment_method_one_cash` / `_one_credit` and `ON CONFLICT DO NOTHING` keep it safe against a concurrent call. No migration | `pos-riders-postgres.test.ts`: JazzCash first on a fresh branch → Cash, Credit, JazzCash; a branch with only JazzCash (old state) → day start adds Cash and Credit once; a rider receipt there defaults to Cash |
| Test flake found by this branch's full run | The privacy checks `/…|850/` and `/1000|…/` matched an amount inside a UUID ("…c850b"); they now match the amount as a word (`\b850\b`, `\b1000\b`) | — |

### 22.2 Checks run (2026-12-13, on this branch after the merge of main df6d496, merge commit 0c6a128)

Backend (`/opt/node24`, Node 24, real PostgreSQL 16, throwaway database): full suite **77 files, 1 628 tests passed** (569 s); `typecheck` and `lint` clean; `db:reference -- --check` on a freshly migrated `_test` database: DATABASE.md, PERMISSIONS.md, ERROR-CODES.md up to date. POS-4 speed lines of that run: hand-over of 1 order p95 39.9 ms, of 4 orders p95 49.1 ms; hand-over → POS_RIDER / POS_ORDER on another stream p95 40.6 ms; receipt of 10 orders p95 85.9 ms, → POS_RIDER p95 93.0 ms; outstanding list p95 3.9 ms; one rider's outstanding p95 7.1 ms; start with 30 areas and 30 riders p95 52.9 ms; "rider late" 4.0 s. (An earlier full run on this branch failed once on the UUID flake of 22.1 and once on a 15 s timeout of `notifications-p1a-postgres.test.ts` "migration proof" under parallel load, which passed alone; the last run is all green.)

Frontend: full suite **101 files, 1 237 tests passed** (283 s); `typecheck`, `lint` clean; `build` passes: `order` 135.08 kB (gzip 37.19), `pay` 76.41 kB (19.06), `cart` 63.08 kB (18.35), `index` 75.22 kB (23.24), `vendor` 314.27 kB (99.29), CSS 50.98 kB (10.59).
