# POS-5 contract: discounts, cancellations, refunds of paid bills, approvals, the rider write-off, the day-close report

Status: **DESIGN + CONTRACT for the parallel build** (Backend, Frontend-POS), **revision 1**. Nothing here is built yet.
Date: 2026-12-13. Author: Architect / DB agent for the Master. Branch `feat/pos-5` (from `feat/pos-4` 7497004 = main with POS-1 … POS-3 + POS-4 riders and delivery, under final QA).
Binding sources: [pos-kds-purchaser-plan.md](pos-kds-purchaser-plan.md) (A.7 point 4, B.7 R-70 … R-76, R-47, R-74, R-85 / R-86 / R-88, C.0.4, C.0.5, the POS-5 section and its acceptance 1 – 9; names and columns may change, rules may not); [pos-4-contract.md](pos-4-contract.md) (all, incl. 1.2 hooks, 2.4 lock order, 5.4 "sales vs cash", 12, O-21, O-22 and the build / integration notes 19 – 21); [pos-3-contract.md](pos-3-contract.md) (1.2 hooks, 2.4, 5.1 tax algorithm, 6.1 idempotency, 7 `writeBill`, 9.2 credit approval, 17 – 21); [pos-2-contract.md](pos-2-contract.md) (3.8, 6.7 Done, 12.3 "Cancellation and Seen (POS-5)"); the POS-2 … POS-4 code in `backend/src/pos` and `frontend/src/features/pos`; [live-data-events-contract.md](live-data-events-contract.md); [notifications-p1a-contract.md](notifications-p1a-contract.md), [notifications-p1b-contract.md](notifications-p1b-contract.md); [pos-waiter-kitchen-module.md](../requirements/pos-waiter-kitchen-module.md) (POS-20, POS-29, POS-31 … POS-36, POS-43); ADR-0005 (separation of duties), ADR-0014 / ADR-0015, ADR-0020 D-03, ADR-0021 (speed), ADR-0022 (LAN).

Marks: **[technical]** = a routine technical choice made here; **[DEFAULT]** = a business-facing default chosen by the Architect or the Master as the safest reading, which the Master (and the owner) may change; every DEFAULT is listed in section 17. Rule ids (R-nn, PKQ-nn) are the plan's.

Contents: 0 Owner answers · 1 Scope · 2 Database (exact SQL) · 3 Rules and where each is enforced · 4 Roles and permissions · 5 Money rules · 6 API · 7 The approval request · 8 Units of work · 9 The day-close report · 10 Live data · 11 Notifications · 12 Audit · 13 Printing · 14 Frontend · 15 Acceptance tests and speed · 16 Parallel build split · 17 Open points.

---

## 0. Owner answers this contract is built on

| Point | Owner's answer | Effect here |
|---|---|---|
| **PKQ-10** (2026-12-13) | "Discount / cancel: Manager khud counter par ho to bina kisi doosre ki manzoori ke kar sake?" — picked **"Haan, wajah ke saath (Recommended)"** — option description: "Record ke saath. Cashier hamesha manzoori le. Koi apni request khud approve na kare." | CONFIRMED: (a) a Manager / Owner at the counter discounts or cancels **directly**, with a reason, recorded (who, when, why, how much); (b) a **Cashier always asks**: an approval request goes to Owner / Manager through the P1 notifications (in-app decision with fresh figures; no lock-screen money decision, POS-3 Security M-2); (c) **nobody approves his own request** (database CHECK). DEFAULT (Master): "Manager / Owner" = a holder of the approve code of that action (`pos.discount.approve`, `pos.cancel.approve`, `pos.refund.approve`; Owner and Manager start with them, an Owner can take one from a Manager on the matrix); a refund of a paid bill is a cancellation after payment and follows the same rule with its own pair of codes (4.1, O-1) |
| **PKQ-11** (2026-12-13) | Day-close reports — the owner picked **all four** options (as relayed by the Master; the form's exact wording is to be recorded word for word in OWNER-QUESTIONS.md and the plan B.10 by the Master): (1) sales by POS, cashier and order type; (2) payment methods and cash — cash, card, JazzCash / online, credit (udhaar) — with each shift's cash and difference; (3) discounts, cancellations and delivery-charge changes — who, when, why; (4) item sales, and riders' and credit outstanding | CONFIRMED: the day-close report has exactly these four sections (9). DEFAULT (Master): one screen / A4 detail report and an 80 mm printed summary, computed on demand from the day's records (fast SQL, nothing stored), visible to `pos.report.view` (Owner, Manager; R-75: a Cashier who closes the day sees the blockers, not the report); CSV export of each section |
| PKQ-21 (2026-12-10) | "Jab bikri se stock kam hoga, to Lower Kitchen ki rozana ginti ka farq sirf zaya/kami (wastage) dikhayega. Theek hai?" — "Haan, theek (Recommended)" | Food cancelled after the kitchen made it is recorded as **wastage** (stage AFTER_READY / AFTER_DONE, with its reason); POS-5 writes no stock; POS-6 reverses the deduction of a line cancelled after Ready (R-88) — the hook is 5.3 |
| PKQ-27 (2026-12-11) | "Naya chhota order banayein" — "Paid bill kabhi nahi badalta; naya token, naya bill." | A paid bill row is **never touched** by POS-5: a refund is a new numbered document linked to the bill and to the payment parts it reverses; a "void" is a bill refunded in full (derived, not a status) |
| PKQ-41 (2026-12-12) | "Haan, cashier badal sake" — "Wajah likh kar, record ke saath." | The delivery charge changes (POS-4 `pos_delivery_charge_change`) are listed in report section (3) with who, when, why, old and new |
| PKQ-43 (2026-12-12) | "Manager din band kar sake (Recommended)" | Carried rider orders: their sale counts in the order's day, their cash in the day the rider pays (O-22 decided, 5.7); a rider who never returns is written off by a Manager / Owner (O-21 designed, 5.5) |
| PKQ-07 (2026-12-11) | "Tax abhi ni ha magr bad ma lagna ga" | Tax is off now; when it is on, the **discount is taken before tax** (5.1, vectors), and a refund carries its share of the bill's tax (5.4) |
| PKQ-28 (2026-12-11) | "Cashier bhi" (day close) | A Cashier still closes the day; POS-5 adds "no request waiting" to the refusals (R-75) |

The earlier answers stand: PKQ-05 (Pay & Send; send first, pay later), PKQ-06 / PKQ-36 (the cashier closes his own shift seeing the figures; a difference needs a reason), PKQ-08 / PKQ-32 … PKQ-38 (credit and its approval), PKQ-09 / PKQ-39 … PKQ-43 (riders), PKQ-29 (screens stay signed in).

---

## 1. Scope

### 1.1 In scope

**Discounts** (R-70, POS-33): AMOUNT or PERCENT, on one item or deal line, or on the whole order (its items after cancellations and line discounts; never the delivery charge), **before payment only** (after payment: a refund); one active discount per line and one per order; removable while unpaid; 100 % = complimentary. **Cancellations** (R-37, R-70, R-74, POS-31): of a quantity of an item line, of a whole deal (with its parts), or of the whole order; **before the kitchen made it** (BEFORE_READY), **after** (AFTER_READY: wastage), or after hand-over (AFTER_DONE: wastage); the department screen shows the cancel (struck through, quantity reduced, alert and sound) until **"Seen"**; an order out with a rider is cancelled only as a whole and leaves his outstanding (plan acceptance 5). **Refunds of paid bills** (R-46, POS-29, POS-32): full or partial, one part per payment part reversed (same method); **cash out of the refunding cashier's own open shift, never more than the drawer**; credit back into the customer's ledger (REVERSAL); card / online recorded with a reference; optionally with a cancellation of the lines that came back (the kitchen sees it when the order is not Done). **Approval requests** (R-71, R-73, PKQ-10): DISCOUNT / CANCEL / REFUND, PENDING → APPROVED / REJECTED / WITHDRAWN / STALE, one waiting request per order, re-checked under lock against the order as it was when asked, idempotent decisions, in-app approval with fresh figures, notifications to the approvers. **Rider write-off** (POS-4 O-21): a Manager / Owner writes off the OUT orders and the unreturned change of a rider who never came back, with a reason. **Day close** (R-75): refused while any request waits; the "day closed" notification. **The day-close report** (PKQ-11, R-76): sales by POS / cashier / order type; payment methods, cash and every shift's difference; discounts, cancellations, refunds, delivery-charge changes, write-offs and decisions (who, when, why); item sales; riders' and credit outstanding; screen / A4 detail, 80 mm summary, CSV.

### 1.2 Out of scope (and the hook left for each)

| Out | Slice | Hook |
|---|---|---|
| Stock reversal of a line cancelled after Ready (R-88); wastage quantities | POS-6 | `pos_cancellation_line.stage` (AFTER_READY / AFTER_DONE) and `ready_seq` (the Ready the deduction belongs to), `quantity`; POS-6 deducts `quantity − cancelled before Ready` at Ready and reverses `quantity` of every AFTER_READY / AFTER_DONE cancellation line once (idempotent per cancellation line). Whichever of POS-5 / POS-6 is built second wires the call into the cancellation's transaction (plan POS-5 "Stock effect") |
| Discount limits per role without approval (POS-33 "who may give how much"); promo codes; loyalty | later (owner) | PKQ-10 makes every Cashier discount an approval; a limit would let the request route skip approval below a threshold (`pos_discount` unchanged) |
| Escalation of a request nobody decides (POS-34, POS-35) | P1c | requests never expire (O-9); the outbox events are the escalation points |
| Partial cancellation of a deal (one of its pizzas) | later | a deal is cancelled whole (O-7) |
| Rider ledger / salary deduction of a shortfall | Delivery / HR (Q-024) | `pos_rider_writeoff` (rider, amounts, reason, by, when) is an append-only fact a ledger can read |
| Paying a customer's advance back in cash (POS-3 O-25) | later | a credit refund that leaves an advance stays an advance (5.4) |
| Multi-day and period reports (week, month), export to Accounts | later | the day report's SQL takes one day; a period report groups the same statements over a range of days |
| Lock-screen (one-tap) approval of a discount / cancel / refund | later, if the owner asks | the P1b token CHECK stays `REQUISITION` only (POS-3 M-2) |

**Module:** POS (`backend/src/pos/`, `frontend/src/features/pos/`, `frontend/src/features/kitchen-screen/` for the "Seen" button). Platform changes (authorised here, additive): three approval event definitions with their resolves and `pos.day_closed` (`notifications/domain/templates.ts`, payload allow-list, lock-screen text), the entity types `POS_APPROVAL_REQUEST` and `POS_BUSINESS_DAY` (outbox writer `ENTITY_TYPES`), `APPROVER_CODES` += the three approve codes (`identity/domain/approver.ts`, approval-phone eligibility only; the lock-screen Approve stays requisition-only), the POS_ORDER and KDS_TICKET strict live schemas (`pos/domain/order-live.ts`). Nothing from Inventory.

---

## 2. Database

### 2.1 Tables (summary)

| Table | Purpose | Key rules |
|---|---|---|
| `pos_discount` | one discount: order, line (or none = the order), AMOUNT / PERCENT, value, `base_amount` and `amount` fixed when given, reason, requested by, approved by + request (or both empty = direct), ACTIVE / REMOVED | insert: the order unpaid, not cancelled, never handed to a rider, no credit approval waiting, no other request waiting (unless it is the request it carries out); a line of the order that is ITEM / DEAL and not fully cancelled; base = what is left now; `amount` = `pos_discount_amount(base, kind, value)`; AMOUNT ≤ base; PERCENT ≤ 100; approver ≠ requester; one ACTIVE per line and one per order (unique indexes). Update: only ACTIVE → REMOVED once (who, why), while unpaid and not with a rider. Never deleted |
| `pos_cancellation` | one cancel action: order, scope LINES / ORDER, reason, amount (Σ lines), requested by, approved by + request, `refund_id` (paid order) | the order locked; no credit approval waiting; an unpaid order without a refund, a paid one only with a refund of this transaction; an order OUT with a rider only scope ORDER (its hand-over → CANCELLED in this transaction); not an order written off with its rider; one scope ORDER per order; at COMMIT: lines exist and add up, a cancelled deal took all its parts, ORDER left nothing and closed the order (Done), LINES left something, every ticket line fully cancelled before Done is CANCELLED, the order's kitchen status agrees with its tickets, no hand-over left OUT. Insert-only |
| `pos_cancellation_line` | one line it cancels: quantity, amount (selling value), `stage` BEFORE_READY / AFTER_READY / AFTER_DONE, `ready_seq`, `ticket_id` (when the screen must see it), "Seen" (`seen_by`, `seen_at`) | at most what is left of the line; a DEAL only whole, its parts only whole and with it; a discounted ITEM line only whole; amount, stage, ready_seq and ticket as the line is now; only "Seen" changes, once, by the line's department (a STATION of another department is refused). Never deleted |
| `pos_refund` | refund document REFUND n: bill, order, the OPEN day, the refunding cashier's shift (with a cash part), refunded by, approved by + request, amount, `tax_amount` (its share), reason | the bill locked (refunds of one bill one at a time); Σ refunds ≤ bill total; `tax_amount` = `pos_refund_tax(…)`; the shift is the refunder's own open shift in the refund's day; approver ≠ refunder; at COMMIT: parts = amount, every cash part is a REFUND cash entry, every credit part a REVERSAL ledger entry. Insert-only, numbered |
| `pos_refund_part` | one part per payment part reversed: the payment, its method kind and name (and customer), amount, reference | the payment belongs to the refunded bill; same kind / name / customer; Σ parts of one payment ≤ its amount; a CASH part only with a shift. Insert-only |
| `pos_approval_request` | AR n: kind DISCOUNT / CANCEL / REFUND, order, bill (REFUND), shift (REFUND with cash), requested by, `action` (the exact body to carry out), amount, bill total before / after, `basis` (the order's fingerprint when asked), reason, status, decided by / at / in which transaction, decision note | insert PENDING with `basis` = `pos_order_fingerprint(order)` now, no credit approval waiting, a REFUND names the order's bill and (cash) the requester's own open shift; one PENDING per order (unique index); PENDING → APPROVED (only while the order is still in its basis state; at COMMIT exactly one document carries it out) / REJECTED / WITHDRAWN (by the requester) / STALE (only when the order changed), once; decider ≠ requester. Never deleted |
| `pos_rider_writeoff`, `pos_rider_writeoff_line` | write-off W n of a rider: the OPEN day, by, reason, orders total, change total; one line per OUT hand-over (at its amount due) or per slip whose change is not back (at its change) | in the OPEN day; the rider locked; each hand-over OUT and his (its order locked first, POS-4 2.4), each slip his and its change not back; one line per hand-over / slip ever; at COMMIT totals = lines and each hand-over taken is WRITTEN_OFF by it. Insert-only, numbered |
| `pos_action_request` | `Idempotency-Key` of the four POS-5 POST routes | (branch, user, key) → exactly one result (discount, cancellation, refund, write-off or approval request); insert-only |
| `pos_bill` (changed) | + `cancelled_total`; `discount_total` lifted from "= 0" | CHECKs: base = subtotal − cancelled + delivery − discount (discount before tax); tax and total on that base; cancelled ≤ subtotal, discount ≤ subtotal − cancelled; beside guard: both equal the order's now (`pos_order_cancelled_total`, `pos_order_discount_total`); no bill for a cancelled order or one written off with its rider; none while a request of the order waits. The row itself never changes (POS-3) |
| `pos_order_line`, `kds_ticket` (changed) | line status NEW / READY → **CANCELLED** (final); ticket status + **CANCELLED** | a line becomes CANCELLED only when a cancellation of this transaction cancelled all of it (re-created POS-2 guard); a ticket is CANCELLED exactly when every line of it is (re-created POS-2 check); both keep their Ready time if they had one |
| `pos_rider_handover` (changed) | + `cancelled_total`, `discount_total` in the snapshot; status + CANCELLED / WRITTEN_OFF (`cancellation_id`, `writeoff_id`, `closed_at`) | the snapshot is the bill after cancellations and discount; OUT → CANCELLED with the order's whole cancellation, OUT → WRITTEN_OFF with a write-off, of this transaction, once; no hand-over while a request waits or of a cancelled order (re-created POS-4 guard) |
| `pos_cash_entry` (changed) | + kind **REFUND** (−, `refund_part_id`) | a cash refund part of this transaction, out of the refund's shift, never more than the drawer |
| `pos_customer_ledger` (changed) | + kind **REVERSAL** (−, `refund_part_id`) | a credit refund part of this transaction, for its customer and amount, written by the refunder; below zero is an advance |
| `pos_business_day` (changed) | | re-created POS-4 guard: an order cancelled whole or written off with its rider is not "unpaid"; beside guard: not closed while any request of the branch waits (R-75) |
| `pos_rider_slip` (beside guard), POS-4 functions | | written-off change is never received back; `pos_riders_out_digest` / `pos_riders_out_matches` / `pos_guard_business_day_riders` re-created: written-off change is no longer "out" |
| `pos_shift`, `pos_credit_request` (beside guards) | | a shift named by a waiting refund request does not close; no credit request while an approval request of the order waits (and the other way round) |
| `pos_doc_counter`, `pos_money_audit`, `kds_ticket_audit`, `outbox_event` / `notification` / `notification_action` (changed CHECKs) | + APPROVAL, REFUND, RIDER_WRITEOFF; + DISCOUNT, CANCELLATION, REFUND, APPROVAL_REQUEST, RIDER_WRITEOFF entity types and their actions; + CANCEL_SEEN; + POS_APPROVAL_REQUEST, POS_BUSINESS_DAY | append-only |

Money `numeric(14,2)`; ids `uuid` made by the service; child rows reach parents through composite foreign keys with `branch_id`; nothing of POS-5 is ever deleted (triggers refuse DELETE / TRUNCATE for every role, the schema owner included; the runtime role has no DELETE grant).

**Design choice — the order keeps what was sold; cancellations and discounts are rows.** POS-2's guards keep every line as sold and refuse any change of a Done order, while a dine-in order is often Done (served) before it is paid and still needs a line taken off. So `pos_order.items_total` keeps its POS-2 meaning (Σ lines as sent, never lowered), every cancellation is an insert-only `pos_cancellation_line`, every discount an insert-only `pos_discount`, and the bill's figures come from three STABLE functions read after the order is locked: `pos_order_cancelled_total(order)` (Σ cancellation lines not written with a refund), `pos_order_discount_total(order)` and POS-4's `pos_order_delivery_charge(order)` — the pattern of PKQ-41. A ticket line's kitchen status becomes CANCELLED only so that the ticket and the department screen follow it (and only while the order is not Done); the money never depends on it. No POS-2 / POS-3 order or bill guard changes: the bill keeps `subtotal = items_total` (POS-3 bill guard and deferred check unchanged) and gains `cancelled_total` beside `discount_total`.

**Design choice — an approval is checked against the order "as asked" (fingerprint).** A request stores `basis` = `pos_order_fingerprint(order)`: md5 of the items total and batch, payment, delivery charge now, every discount (id + status), every cancellation line, every refund and the hand-over status. Approve re-reads it under the order lock; if anything changed (items added, a charge change, another discount, a refund…), the approval is refused as **stale** and the request is closed STALE (the cashier asks again with fresh figures). The guard enforces both directions (APPROVED only while equal, STALE only when different), so a stale approval cannot be forced and a valid request cannot be marked stale. This is the POS-3 M-1 lesson generalised (no stale money approval).

**Design choice — one waiting request per order, and waiting blocks the money.** One PENDING row per order (unique index) across DISCOUNT / CANCEL / REFUND, and none beside a PENDING credit request (beside guards both ways, each locking the order). While it waits: no payment, no hand-over, no credit request, no direct action by a Manager on that order (he decides it first), the day does not close; adding items or changing the delivery charge is allowed (the request then becomes stale) [DEFAULT].

**Design choice — guards beside, re-created only where a refusal must be relaxed.** New refusals are separate triggers (`pos_bill_pos5_guard`, `pos_credit_request_pos5_guard`, `pos_shift_pos5_guard`, `pos_business_day_approvals_guard`, `pos_rider_slip_pos5_guard`, `pos_cash_entry_refund_guard`, `pos_customer_ledger_reversal_guard`). Eight existing functions had to be re-created because they refuse something POS-5 must allow; each keeps its earlier text with the stated change, and Down restores the earlier text exactly (checked with `pg_dump -s`, 2.6): `pos_guard_order_line` (POS-2: NEW / READY → CANCELLED), `pos_check_ticket_state` (POS-2: CANCELLED ticket), `pos_guard_business_day` (POS-4: cancelled / written-off orders are not unpaid), `pos_guard_rider_handover` (POS-4: snapshot with cancelled / discount; OUT → CANCELLED / WRITTEN_OFF), `pos_riders_out_digest`, `pos_riders_out_matches`, `pos_guard_business_day_riders` (POS-4: written-off change is not out), `pos_check_doc_counter_used` (new kinds).

**Design choice — the rider write-off changes hand-over statuses, not slips.** A written-off hand-over becomes WRITTEN_OFF (its order stays sold and unpaid; the money is a shortfall); written-off change is a `pos_rider_writeoff_line` naming the slip (the slip row is not touched, so POS-4's slip guard stays). Everything that asks "is this change still out" adds `NOT EXISTS (writeoff line of the slip)`: the three re-created POS-4 functions and the backend's rider SQL (16, item B5).

### 2.2 Migration `backend/migrations/202612160010_pos_discounts_cancels_refunds.sql` (copy exactly)

**Checked 2026-12-13** on PostgreSQL 16.15: throwaway databases `pos5arch_*` built from **all 31 repo migrations** at 7497004 plus this file through the node-pg-migrate CLI (as `npm run migrate`), `scripts/runtime-grants.sql` + 2.3 granted to a non-owner runtime role `pos5arch_rt`, an owner-run fixture and helper functions run **as the runtime role** that write what the service will write (2.6); every database and the role were dropped afterwards. Each migration runs in its own transaction (node-pg-migrate default; Down's `LOCK TABLE` needs it). **Upgrade:** like POS-3 / POS-4, run with **no OPEN business day** (the pre-update check of `scripts/pre-update-check.sql` gets a POS-5 block, 16 item B1); existing bills, hand-overs, lines and tickets pass every widened CHECK unchanged (tested with a POS-4 database holding a bill taxed 16 % and a hand-over OUT with change, 2.6).

```sql
-- Up Migration
-- POS-5 (docs/engineering/pos-5-contract.md; plan docs/engineering/pos-kds-purchaser-plan.md
-- B.7 R-70 ... R-76, the POS-5 section; owner answers 2026-12-13: PKQ-10 "Haan,
-- wajah ke saath" -- a Manager / Owner at the counter discounts or cancels
-- directly with a reason, recorded; a Cashier always asks for approval;
-- nobody approves his own request -- and PKQ-11 (the four day-close reports)):
-- discounts (amount or percent, on a line or the whole order, before
-- payment), cancellations of lines or of a whole order (before or after the
-- kitchen made it; the department screen sees it until "Seen"; food already
-- made is recorded as wastage), refunds of paid bills (new numbered
-- documents linked to the bill and to the payment parts they reverse; cash
-- out of the refunding cashier's own shift, never more than the drawer;
-- credit back into the customer's ledger), approval requests (PENDING ->
-- APPROVED / REJECTED / WITHDRAWN / STALE), the write-off of what a rider
-- never brought back (POS-4 O-21; Manager / Owner, with a reason), retry
-- identities, document numbers APPROVAL / REFUND / RIDER_WRITEOFF, the money
-- audit, the notification entity types POS_APPROVAL_REQUEST and
-- POS_BUSINESS_DAY, permissions.
-- A paid bill never changes (PKQ-27): its row is not touched; a refund is a
-- new document. The order keeps every line as sold: a cancellation is a row;
-- a line's kitchen status becomes CANCELLED only so that the department
-- screen and the ticket follow it.
-- Additive: new tables, columns, functions and triggers. Re-created functions
-- (Down restores their earlier text exactly): pos_guard_order_line (POS-2;
-- NEW / READY -> CANCELLED), pos_check_ticket_state (POS-2; a ticket whose
-- lines are all cancelled is CANCELLED), pos_guard_business_day (POS-4; a
-- cancelled order and an order written off with its rider are not
-- "unpaid"), pos_guard_rider_handover (POS-4; the snapshot carries the
-- cancelled and discounted amounts; OUT -> CANCELLED / WRITTEN_OFF),
-- pos_riders_out_digest, pos_riders_out_matches, pos_guard_business_day_riders
-- (POS-4; change written off is no longer out), pos_check_doc_counter_used
-- (new kinds). CHECKs replaced: pos_bill discount / tax / total,
-- pos_rider_handover status / bill, kds_ticket status / ready,
-- pos_order_line ready, pos_cash_entry kind / by-kind, pos_customer_ledger
-- kind / by-kind, document kinds, money-audit kinds, kds-ticket-audit
-- actions, outbox / notification entity types. No existing row changes.

-- 1. The money of a discount.
-- A discount's money: PERCENT = base x value / 100, half up to the paisa (the
-- tax function's EXCLUSIVE formula, POS-3 5.1); AMOUNT = the value, never
-- more than the base.
CREATE FUNCTION pos_discount_amount(p_base numeric, p_kind text, p_value numeric) RETURNS numeric
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT (CASE p_kind WHEN 'PERCENT' THEN pos_bill_tax(p_base, 'EXCLUSIVE', p_value) ELSE LEAST(p_value, p_base) END)::numeric(14,2)
$$;

-- 2. Cancellations (R-37, R-70, R-74): one header per action, one row per
-- line it cancels. A cancellation of an UNPAID order changes its bill; a
-- cancellation of a PAID order is written only together with a refund
-- (refund_id). scope ORDER cancels everything left and closes the order.
CREATE TABLE pos_cancellation (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  order_id uuid NOT NULL,
  scope text NOT NULL CHECK (scope IN ('LINES', 'ORDER')),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 200 AND reason = btrim(reason)),
  requested_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  approved_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  approval_request_id uuid,
  refund_id uuid,
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_cancellation_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_cancellation_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_cancellation_approval CHECK ((approved_by IS NULL) = (approval_request_id IS NULL)
    AND (approved_by IS NULL OR approved_by <> requested_by))
);
CREATE UNIQUE INDEX pos_cancellation_one_whole ON pos_cancellation (order_id) WHERE scope = 'ORDER';
CREATE INDEX pos_cancellation_order_idx ON pos_cancellation (order_id);
CREATE INDEX pos_cancellation_branch_idx ON pos_cancellation (branch_id, created_at DESC, id DESC);

CREATE TABLE pos_cancellation_line (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  cancellation_id uuid NOT NULL,
  line_id uuid NOT NULL,
  quantity smallint NOT NULL CHECK (quantity BETWEEN 1 AND 999),
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  -- The kitchen state at the cancel (R-74): BEFORE_READY (not made), AFTER_READY
  -- (made: wastage; POS-6 reverses its deduction, R-88), AFTER_DONE (handed over).
  stage text NOT NULL CHECK (stage IN ('BEFORE_READY', 'AFTER_READY', 'AFTER_DONE')),
  ready_seq integer NOT NULL CHECK (ready_seq >= 0),
  -- Set when the department screen must see the cancel (the order was not Done):
  -- the line's ticket; "Seen" once (seen_by: the screen or the person).
  ticket_id uuid,
  seen_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  seen_at timestamptz,
  CONSTRAINT pos_cancellation_line_once UNIQUE (cancellation_id, line_id),
  CONSTRAINT pos_cancellation_line_head FOREIGN KEY (cancellation_id, branch_id) REFERENCES pos_cancellation (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_cancellation_line_line FOREIGN KEY (line_id, branch_id) REFERENCES pos_order_line (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_cancellation_line_ticket FOREIGN KEY (ticket_id, branch_id) REFERENCES kds_ticket (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_cancellation_line_seen CHECK ((seen_at IS NULL) = (seen_by IS NULL) AND (seen_at IS NULL OR ticket_id IS NOT NULL))
);
CREATE INDEX pos_cancellation_line_line_idx ON pos_cancellation_line (line_id);
CREATE INDEX pos_cancellation_line_unseen_idx ON pos_cancellation_line (ticket_id) WHERE ticket_id IS NOT NULL AND seen_at IS NULL;

-- How much of a line is cancelled (all cancellations, before or after payment).
CREATE FUNCTION pos_line_cancelled_quantity(p_line_id uuid) RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT COALESCE(sum(quantity), 0)::integer FROM pos_cancellation_line WHERE line_id = p_line_id
$$;

-- The value cancelled before payment (the bill takes it); a cancellation
-- written with a refund belongs to the refund, not to the bill.
CREATE FUNCTION pos_order_cancelled_total(p_order_id uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE(sum(cl.amount), 0)::numeric(14,2) FROM pos_cancellation c JOIN pos_cancellation_line cl ON cl.cancellation_id = c.id
  WHERE c.order_id = p_order_id AND c.refund_id IS NULL
$$;

-- 3. Discounts (R-70, PKQ-10): AMOUNT or PERCENT, on one ITEM / DEAL line or on
-- the whole order (its items after cancellations and line discounts; never
-- the delivery charge), before payment only. `amount` is the money fixed when
-- the discount is given (the approver saw it); an order discount later only
-- goes down (pos_order_discount_total). At most one active discount per line
-- and one per order; removed (status REMOVED) only while the order is unpaid.
CREATE TABLE pos_discount (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  order_id uuid NOT NULL,
  line_id uuid,
  discount_kind text NOT NULL CHECK (discount_kind IN ('AMOUNT', 'PERCENT')),
  value numeric(14,2) NOT NULL CHECK (value > 0),
  base_amount numeric(14,2) NOT NULL CHECK (base_amount > 0),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 200 AND reason = btrim(reason)),
  requested_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  approved_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  approval_request_id uuid,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REMOVED')),
  removed_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  removed_at timestamptz,
  remove_reason text CHECK (remove_reason IS NULL OR (char_length(remove_reason) BETWEEN 3 AND 200 AND remove_reason = btrim(remove_reason))),
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_discount_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_discount_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_discount_line FOREIGN KEY (line_id, branch_id) REFERENCES pos_order_line (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_discount_value CHECK (discount_kind = 'AMOUNT' OR value <= 100),
  CONSTRAINT pos_discount_money CHECK (amount <= base_amount AND amount = pos_discount_amount(base_amount, discount_kind, value)),
  CONSTRAINT pos_discount_approval CHECK ((approved_by IS NULL) = (approval_request_id IS NULL)
    AND (approved_by IS NULL OR approved_by <> requested_by)),
  CONSTRAINT pos_discount_removed CHECK ((status = 'REMOVED') = (removed_at IS NOT NULL)
    AND (removed_at IS NULL) = (removed_by IS NULL) AND (removed_at IS NULL) = (remove_reason IS NULL))
);
CREATE UNIQUE INDEX pos_discount_one_per_order ON pos_discount (order_id) WHERE status = 'ACTIVE' AND line_id IS NULL;
CREATE UNIQUE INDEX pos_discount_one_per_line ON pos_discount (line_id) WHERE status = 'ACTIVE' AND line_id IS NOT NULL;
CREATE INDEX pos_discount_order_idx ON pos_discount (order_id);
CREATE INDEX pos_discount_branch_idx ON pos_discount (branch_id, created_at DESC, id DESC);

-- The discount of an order now: its active line discounts (of lines not fully
-- cancelled) + its active order discount, which is at most the amount fixed
-- when it was given, for a PERCENT at most that percent of the base now, and
-- never more than the base now (items after cancellations - line discounts).
CREATE FUNCTION pos_order_discount_total(p_order_id uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
  WITH lines AS (
    SELECT COALESCE(sum(d.amount), 0) AS amount FROM pos_discount d JOIN pos_order_line l ON l.id = d.line_id
    WHERE d.order_id = p_order_id AND d.status = 'ACTIVE' AND l.quantity > pos_line_cancelled_quantity(l.id)),
  base AS (
    SELECT GREATEST(o.items_total - pos_order_cancelled_total(o.id) - lines.amount, 0) AS amount FROM pos_order o, lines WHERE o.id = p_order_id)
  SELECT (lines.amount + COALESCE((
    SELECT LEAST(d.amount, pos_discount_amount(base.amount, d.discount_kind, d.value)) FROM pos_discount d
    WHERE d.order_id = p_order_id AND d.status = 'ACTIVE' AND d.line_id IS NULL), 0))::numeric(14,2)
  FROM lines, base
$$;

-- 4. Refunds of a paid bill (R-46, PKQ-27: the bill never changes): a numbered
-- document in the refunding cashier's OPEN day; one part per payment part it
-- reverses (the same method; never more than that part less earlier refunds).
-- A CASH part leaves the refunding cashier's own open shift (REFUND cash
-- entry, never more than the drawer); a CREDIT part goes back into the
-- customer's ledger (REVERSAL); CARD / ONLINE parts are paid back outside the
-- system and recorded with a reference. tax_amount: the tax inside the
-- refund (pos_refund_tax). Never changes, never deleted.
CREATE TABLE pos_refund (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  refund_number bigint NOT NULL CHECK (refund_number > 0),
  bill_id uuid NOT NULL,
  order_id uuid NOT NULL,
  business_day_id uuid NOT NULL,
  shift_id uuid,
  refunded_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  approved_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  approval_request_id uuid,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  tax_amount numeric(14,2) NOT NULL CHECK (tax_amount >= 0),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 200 AND reason = btrim(reason)),
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_refund_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_refund_number_unique UNIQUE (branch_id, refund_number),
  CONSTRAINT pos_refund_bill FOREIGN KEY (bill_id, branch_id) REFERENCES pos_bill (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_refund_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_refund_day FOREIGN KEY (business_day_id, branch_id) REFERENCES pos_business_day (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_refund_shift FOREIGN KEY (shift_id, branch_id) REFERENCES pos_shift (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_refund_approval CHECK ((approved_by IS NULL) = (approval_request_id IS NULL)
    AND (approved_by IS NULL OR approved_by <> refunded_by)),
  CONSTRAINT pos_refund_tax_part CHECK (tax_amount <= amount)
);
CREATE INDEX pos_refund_bill_idx ON pos_refund (bill_id);
CREATE INDEX pos_refund_day_idx ON pos_refund (business_day_id, created_at, id);
CREATE INDEX pos_refund_shift_idx ON pos_refund (shift_id) WHERE shift_id IS NOT NULL;

CREATE TABLE pos_refund_part (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  refund_id uuid NOT NULL,
  part_no smallint NOT NULL CHECK (part_no BETWEEN 1 AND 10),
  payment_id uuid NOT NULL,
  method_kind text NOT NULL CHECK (method_kind IN ('CASH', 'CARD', 'ONLINE', 'CREDIT')),
  method_name text NOT NULL CHECK (char_length(method_name) BETWEEN 1 AND 40),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  reference text CHECK (reference IS NULL OR (char_length(reference) BETWEEN 1 AND 40 AND reference = btrim(reference))),
  customer_id uuid,
  CONSTRAINT pos_refund_part_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_refund_part_no_unique UNIQUE (refund_id, part_no),
  CONSTRAINT pos_refund_part_payment_once UNIQUE (refund_id, payment_id),
  CONSTRAINT pos_refund_part_refund FOREIGN KEY (refund_id, branch_id) REFERENCES pos_refund (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_refund_part_payment FOREIGN KEY (payment_id, branch_id) REFERENCES pos_payment (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_refund_part_customer FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_refund_part_by_kind CHECK ((method_kind = 'CREDIT') = (customer_id IS NOT NULL)
    AND (reference IS NULL OR method_kind IN ('CARD', 'ONLINE')))
);
CREATE INDEX pos_refund_part_payment_idx ON pos_refund_part (payment_id);

-- The tax inside a refund of `amount` from a bill of `bill_total` with
-- `bill_tax`: in proportion, half up to the paisa; the refund that completes
-- the bill takes the rest, so the refunds' tax never exceeds the bill's.
CREATE FUNCTION pos_refund_tax(p_amount numeric, p_bill_total numeric, p_bill_tax numeric, p_refunded_before numeric,
  p_tax_refunded_before numeric) RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT (CASE
    WHEN p_bill_tax = 0 OR p_bill_total = 0 THEN 0
    WHEN p_refunded_before + p_amount >= p_bill_total THEN GREATEST(p_bill_tax - p_tax_refunded_before, 0)
    ELSE LEAST(div(2 * (p_amount * 100) * (p_bill_tax * 100) + (p_bill_total * 100), 2 * (p_bill_total * 100)) / 100,
               GREATEST(p_bill_tax - p_tax_refunded_before, 0)) END)::numeric(14,2)
$$;

-- 5. Approval requests (PKQ-10, R-70, R-71, R-73): a Cashier's discount,
-- cancellation or refund waits here for an Owner / Manager (notification,
-- in-app decision with fresh figures; no lock-screen money decision). One
-- PENDING request per order (any kind, POS-3 credit requests included).
-- action: the exact body the approval will carry out. basis: the order's
-- fingerprint when it was asked; an approval is possible only while the order
-- is still in that state, otherwise the request becomes STALE (asked again).
-- shift_id: a refund with a cash part names the requester's open shift (the
-- cash leaves it on approval). Nobody decides his own request.
CREATE TABLE pos_approval_request (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  request_number bigint NOT NULL CHECK (request_number > 0),
  kind text NOT NULL CHECK (kind IN ('DISCOUNT', 'CANCEL', 'REFUND')),
  order_id uuid NOT NULL,
  bill_id uuid,
  shift_id uuid,
  requested_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  action jsonb NOT NULL CHECK (jsonb_typeof(action) = 'object' AND octet_length(action::text) <= 4096),
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  bill_total_before numeric(14,2) NOT NULL CHECK (bill_total_before >= 0),
  bill_total_after numeric(14,2) NOT NULL CHECK (bill_total_after >= 0),
  basis text NOT NULL CHECK (basis ~ '^[0-9a-f]{32}$'),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 200 AND reason = btrim(reason)),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'STALE')),
  decided_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  decided_at timestamptz,
  decided_tx xid8,
  decision_note text CHECK (decision_note IS NULL OR (char_length(decision_note) BETWEEN 1 AND 200 AND decision_note = btrim(decision_note))),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_approval_request_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_approval_request_number_unique UNIQUE (branch_id, request_number),
  CONSTRAINT pos_approval_request_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_approval_request_bill FOREIGN KEY (bill_id, branch_id) REFERENCES pos_bill (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_approval_request_shift FOREIGN KEY (shift_id, branch_id) REFERENCES pos_shift (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_approval_request_by_kind CHECK ((kind = 'REFUND') = (bill_id IS NOT NULL) AND (shift_id IS NULL OR kind = 'REFUND')),
  CONSTRAINT pos_approval_request_decision CHECK ((status = 'PENDING') = (decided_at IS NULL)
    AND (decided_at IS NULL) = (decided_by IS NULL) AND (decided_at IS NULL) = (decided_tx IS NULL)
    AND (decision_note IS NULL OR status IN ('APPROVED', 'REJECTED'))
    AND (status NOT IN ('APPROVED', 'REJECTED', 'STALE') OR decided_by <> requested_by)
    AND (status <> 'WITHDRAWN' OR decided_by = requested_by))
);
CREATE UNIQUE INDEX pos_approval_request_one_pending ON pos_approval_request (order_id) WHERE status = 'PENDING';
CREATE INDEX pos_approval_request_pending_idx ON pos_approval_request (branch_id, created_at, id) WHERE status = 'PENDING';
CREATE INDEX pos_approval_request_list_idx ON pos_approval_request (branch_id, created_at DESC, id DESC);
CREATE INDEX pos_approval_request_order_idx ON pos_approval_request (order_id);
CREATE INDEX pos_approval_request_shift_idx ON pos_approval_request (shift_id) WHERE status = 'PENDING' AND shift_id IS NOT NULL;

ALTER TABLE pos_discount ADD CONSTRAINT pos_discount_request FOREIGN KEY (approval_request_id, branch_id)
  REFERENCES pos_approval_request (id, branch_id) ON DELETE RESTRICT;
ALTER TABLE pos_cancellation ADD CONSTRAINT pos_cancellation_request FOREIGN KEY (approval_request_id, branch_id)
  REFERENCES pos_approval_request (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_cancellation_refund FOREIGN KEY (refund_id, branch_id) REFERENCES pos_refund (id, branch_id) ON DELETE RESTRICT;
ALTER TABLE pos_refund ADD CONSTRAINT pos_refund_request FOREIGN KEY (approval_request_id, branch_id)
  REFERENCES pos_approval_request (id, branch_id) ON DELETE RESTRICT;
CREATE INDEX pos_cancellation_refund_idx ON pos_cancellation (refund_id) WHERE refund_id IS NOT NULL;

-- 6. Rider write-off (POS-4 O-21): what a rider never brought back -- his OUT
-- hand-overs (the order stays sold and unpaid; the money is a shortfall) and
-- his change not returned -- written off by a Manager / Owner with a reason,
-- in the OPEN day. Numbered; insert-only; one line per hand-over or slip.
CREATE TABLE pos_rider_writeoff (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  writeoff_number bigint NOT NULL CHECK (writeoff_number > 0),
  rider_id uuid NOT NULL,
  business_day_id uuid NOT NULL,
  written_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 200 AND reason = btrim(reason)),
  orders_total numeric(14,2) NOT NULL CHECK (orders_total >= 0),
  change_total numeric(14,2) NOT NULL CHECK (change_total >= 0),
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_rider_writeoff_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_rider_writeoff_number_unique UNIQUE (branch_id, writeoff_number),
  CONSTRAINT pos_rider_writeoff_rider FOREIGN KEY (rider_id, branch_id) REFERENCES pos_rider (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_writeoff_day FOREIGN KEY (business_day_id, branch_id) REFERENCES pos_business_day (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX pos_rider_writeoff_day_idx ON pos_rider_writeoff (business_day_id, created_at, id);
CREATE INDEX pos_rider_writeoff_rider_idx ON pos_rider_writeoff (rider_id, created_at DESC);

CREATE TABLE pos_rider_writeoff_line (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  writeoff_id uuid NOT NULL,
  handover_id uuid,
  slip_id uuid,
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  CONSTRAINT pos_rider_writeoff_line_head FOREIGN KEY (writeoff_id, branch_id) REFERENCES pos_rider_writeoff (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_writeoff_line_handover FOREIGN KEY (handover_id, branch_id) REFERENCES pos_rider_handover (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_writeoff_line_slip FOREIGN KEY (slip_id, branch_id) REFERENCES pos_rider_slip (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_writeoff_line_one CHECK (num_nonnulls(handover_id, slip_id) = 1),
  CONSTRAINT pos_rider_writeoff_line_handover_once UNIQUE (handover_id),
  CONSTRAINT pos_rider_writeoff_line_slip_once UNIQUE (slip_id)
);
CREATE INDEX pos_rider_writeoff_line_head_idx ON pos_rider_writeoff_line (writeoff_id);

-- 7. Retry identities (C.0.5) of the POS-5 actions: one per (branch, user,
-- Idempotency-Key); the result is the document written or the request made.
CREATE TABLE pos_action_request (
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  kind text NOT NULL CHECK (kind IN ('DISCOUNT', 'CANCEL', 'REFUND', 'RIDER_WRITEOFF')),
  discount_id uuid,
  cancellation_id uuid,
  refund_id uuid,
  writeoff_id uuid,
  approval_request_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (branch_id, actor_id, request_key),
  CONSTRAINT pos_action_request_discount FOREIGN KEY (discount_id, branch_id) REFERENCES pos_discount (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_action_request_cancellation FOREIGN KEY (cancellation_id, branch_id) REFERENCES pos_cancellation (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_action_request_refund FOREIGN KEY (refund_id, branch_id) REFERENCES pos_refund (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_action_request_writeoff FOREIGN KEY (writeoff_id, branch_id) REFERENCES pos_rider_writeoff (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_action_request_approval FOREIGN KEY (approval_request_id, branch_id)
    REFERENCES pos_approval_request (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_action_request_result CHECK (num_nonnulls(discount_id, cancellation_id, refund_id, writeoff_id, approval_request_id) = 1
    AND CASE kind WHEN 'DISCOUNT' THEN cancellation_id IS NULL AND refund_id IS NULL AND writeoff_id IS NULL
                  WHEN 'CANCEL' THEN discount_id IS NULL AND refund_id IS NULL AND writeoff_id IS NULL
                  WHEN 'REFUND' THEN discount_id IS NULL AND cancellation_id IS NULL AND writeoff_id IS NULL
                  ELSE writeoff_id IS NOT NULL END)
);

-- 8. Bills: the discount (lifted from 0, POS-3 hook) and the value cancelled
-- before payment are taken from the order when it is paid (guard below); the
-- base = items - cancelled + delivery charge - discount (discount before tax).
ALTER TABLE pos_bill
  ADD COLUMN cancelled_total numeric(14,2) NOT NULL DEFAULT 0 CHECK (cancelled_total >= 0),
  DROP CONSTRAINT pos_bill_discount_total_check,
  ADD CONSTRAINT pos_bill_discount_total_check CHECK (discount_total >= 0),
  DROP CONSTRAINT pos_bill_tax,
  DROP CONSTRAINT pos_bill_total,
  ADD CONSTRAINT pos_bill_net CHECK (cancelled_total <= subtotal AND discount_total <= subtotal - cancelled_total),
  ADD CONSTRAINT pos_bill_tax CHECK (tax_amount = pos_bill_tax(subtotal - cancelled_total + delivery_charge - discount_total, tax_mode, tax_rate)),
  ADD CONSTRAINT pos_bill_total CHECK (total = subtotal - cancelled_total + delivery_charge - discount_total
    + CASE WHEN tax_mode = 'EXCLUSIVE' THEN tax_amount ELSE 0 END);

-- The order's fingerprint for approvals: everything that changes its bill or
-- what can be done with it (items, payment, delivery charge, discounts,
-- cancellations, refunds, rider hand-over).
CREATE FUNCTION pos_order_fingerprint(p_order_id uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT md5(concat_ws('|', o.items_total::text, o.last_batch_no::text, COALESCE(o.paid_at::text, '-'),
    pos_order_delivery_charge(o.id)::text,
    COALESCE((SELECT string_agg(d.id::text || d.status, ',' ORDER BY d.id) FROM pos_discount d WHERE d.order_id = o.id), '-'),
    COALESCE((SELECT string_agg(cl.id::text, ',' ORDER BY cl.id) FROM pos_cancellation c JOIN pos_cancellation_line cl ON cl.cancellation_id = c.id
              WHERE c.order_id = o.id), '-'),
    COALESCE((SELECT string_agg(r.id::text, ',' ORDER BY r.id) FROM pos_refund r WHERE r.order_id = o.id), '-'),
    COALESCE((SELECT h.status FROM pos_rider_handover h WHERE h.order_id = o.id), '-')))
  FROM pos_order o WHERE o.id = p_order_id
$$;

-- 9. Guards. Lock order (contract 2.4): shift -> business day -> order counter
-- -> rider -> order -> tickets -> delivery area -> hand-over -> rider slip ->
-- bill -> approval request -> credit request -> customer -> POS setting ->
-- document counter. The service takes every lock first; the guards' locks are
-- no-op backstops.

-- 9a. An approval request (insert): PENDING, for an order of its branch in
-- the state it names, no credit approval waiting; a REFUND names the order's
-- bill and, with cash, the requester's open shift. Update: PENDING -> one
-- final state once; APPROVED only while the order is still in its basis
-- state; STALE only when it is not.
CREATE FUNCTION pos_guard_approval_request() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  o record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' OR NEW.decided_by IS NOT NULL THEN
      RAISE EXCEPTION 'An approval request starts PENDING';
    END IF;
    IF NEW.shift_id IS NOT NULL THEN
      SELECT status, cashier_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
      IF s.status IS DISTINCT FROM 'OPEN' OR s.cashier_id <> NEW.requested_by THEN
        RAISE EXCEPTION 'A refund request names the requester''s own open shift';
      END IF;
    END IF;
    SELECT id, branch_id INTO o FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
    IF NEW.kind = 'REFUND' AND NOT EXISTS (SELECT 1 FROM pos_bill b WHERE b.id = NEW.bill_id AND b.order_id = NEW.order_id) THEN
      RAISE EXCEPTION 'A refund request names its order''s bill';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'An order waiting for a credit approval gets no other request';
    END IF;
    IF NEW.basis <> pos_order_fingerprint(NEW.order_id) THEN
      RAISE EXCEPTION 'An approval request records its order as it is now';
    END IF;
    NEW.created_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'decided_by', 'decided_at', 'decided_tx', 'decision_note'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'decided_by', 'decided_at', 'decided_tx', 'decision_note']) THEN
    RAISE EXCEPTION 'An approval request keeps what was asked';
  END IF;
  IF OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION 'A decided approval request never changes';
  END IF;
  IF NEW.status = 'PENDING' THEN
    RAISE EXCEPTION 'An approval request changes only by its decision';
  END IF;
  PERFORM 1 FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
  IF NEW.status = 'APPROVED' AND NEW.basis <> pos_order_fingerprint(NEW.order_id) THEN
    RAISE EXCEPTION 'The order changed since the request: it is stale, ask again';
  END IF;
  IF NEW.status = 'STALE' AND NEW.basis = pos_order_fingerprint(NEW.order_id) THEN
    RAISE EXCEPTION 'A request is stale only when its order changed';
  END IF;
  NEW.decided_tx := pg_current_xact_id();
  NEW.decided_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_approval_request_guard BEFORE INSERT OR UPDATE ON pos_approval_request FOR EACH ROW EXECUTE FUNCTION pos_guard_approval_request();
CREATE TRIGGER pos_approval_request_no_delete BEFORE DELETE ON pos_approval_request FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_approval_request_no_truncate BEFORE TRUNCATE ON pos_approval_request FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- A document written by an approval names that request: APPROVED in this
-- transaction, for this order and kind, asked by the document's requester and
-- decided by its approver. A direct document (a Manager / Owner, PKQ-10) is
-- refused while another request of the order waits.
CREATE FUNCTION pos_check_approval_link(p_order_id uuid, p_request_id uuid, p_kinds text[], p_requested_by uuid, p_approved_by uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  r record;
BEGIN
  IF p_request_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM pos_approval_request WHERE order_id = p_order_id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'A request of this order is waiting for approval: decide it first';
    END IF;
    RETURN;
  END IF;
  SELECT status, kind, order_id, requested_by, decided_by, decided_tx INTO r FROM pos_approval_request WHERE id = p_request_id;
  IF r.status IS DISTINCT FROM 'APPROVED' OR r.decided_tx <> pg_current_xact_id() OR r.order_id <> p_order_id
     OR NOT (r.kind = ANY (p_kinds)) OR r.requested_by <> p_requested_by OR r.decided_by <> p_approved_by THEN
    RAISE EXCEPTION 'A document of an approval names the request approved in this transaction, for its order, kind, requester and approver';
  END IF;
END $$;

-- 9b. Discounts (insert): the order unpaid, not cancelled, never handed to a
-- rider, no credit approval waiting; a line of the order that is ITEM or
-- DEAL and not fully cancelled; base and money computed now. Update: only
-- ACTIVE -> REMOVED once, while the order is unpaid and not with a rider.
CREATE FUNCTION pos_guard_discount() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o record;
  l record;
  base numeric(14,2);
  line_discounts numeric(14,2);
BEGIN
  SELECT id, paid_at, items_total INTO o FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
  IF o.paid_at IS NOT NULL THEN
    RAISE EXCEPTION 'A paid bill never changes: a discount is given before payment (after payment: a refund)';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_rider_handover WHERE order_id = NEW.order_id) THEN
    RAISE EXCEPTION 'An order handed to a rider keeps the amount on his slip';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - ARRAY['status', 'removed_by', 'removed_at', 'remove_reason'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'removed_by', 'removed_at', 'remove_reason']) OR OLD.status <> 'ACTIVE'
       OR NEW.status <> 'REMOVED' THEN
      RAISE EXCEPTION 'A discount is only removed, once';
    END IF;
    NEW.removed_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'A discount starts ACTIVE';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_cancellation WHERE order_id = NEW.order_id AND scope = 'ORDER') THEN
    RAISE EXCEPTION 'A cancelled order gets no discount';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'No discount while a credit approval waits';
  END IF;
  PERFORM pos_check_approval_link(NEW.order_id, NEW.approval_request_id, ARRAY['DISCOUNT'], NEW.requested_by, NEW.approved_by);
  IF NEW.line_id IS NOT NULL THEN
    SELECT order_id, line_kind, quantity, unit_price, addons_unit_total, line_total INTO l FROM pos_order_line WHERE id = NEW.line_id;
    IF l.order_id IS DISTINCT FROM NEW.order_id OR l.line_kind NOT IN ('ITEM', 'DEAL') THEN
      RAISE EXCEPTION 'A line discount is on an item or deal line of its order';
    END IF;
    base := CASE WHEN l.line_kind = 'DEAL' THEN
              CASE WHEN pos_line_cancelled_quantity(NEW.line_id) = 0 THEN l.line_total ELSE 0 END
            ELSE (l.unit_price + l.addons_unit_total) * (l.quantity - pos_line_cancelled_quantity(NEW.line_id)) END;
  ELSE
    SELECT COALESCE(sum(d.amount), 0) INTO line_discounts FROM pos_discount d JOIN pos_order_line ol ON ol.id = d.line_id
      WHERE d.order_id = NEW.order_id AND d.status = 'ACTIVE' AND ol.quantity > pos_line_cancelled_quantity(ol.id);
    base := o.items_total - pos_order_cancelled_total(NEW.order_id) - line_discounts;
  END IF;
  IF base <= 0 THEN
    RAISE EXCEPTION 'Nothing is left to discount';
  END IF;
  IF NEW.base_amount <> base THEN
    RAISE EXCEPTION 'A discount is computed on its base of this moment (%)', base;
  END IF;
  IF NEW.discount_kind = 'AMOUNT' AND NEW.value > base THEN
    RAISE EXCEPTION 'A discount cannot be more than what it is given on (%)', base;
  END IF;
  NEW.created_tx := pg_current_xact_id();
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_discount_guard BEFORE INSERT OR UPDATE ON pos_discount FOR EACH ROW EXECUTE FUNCTION pos_guard_discount();
CREATE TRIGGER pos_discount_no_delete BEFORE DELETE ON pos_discount FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_discount_no_truncate BEFORE TRUNCATE ON pos_discount FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 9c. Cancellations (header): the order of its branch, locked; no credit
-- approval waiting; an UNPAID order without a refund, a PAID order only with
-- a refund of this transaction for its bill; an order OUT with a rider only
-- as a whole (its hand-over becomes CANCELLED in this transaction); not an
-- order written off with its rider; the approval link.
CREATE FUNCTION pos_guard_cancellation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o record;
  h record;
BEGIN
  SELECT id, paid_at INTO o FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'No cancellation while a credit approval waits';
  END IF;
  IF o.paid_at IS NULL AND NEW.refund_id IS NOT NULL THEN
    RAISE EXCEPTION 'An unpaid order is cancelled without a refund';
  END IF;
  IF o.paid_at IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM pos_refund r WHERE r.id = NEW.refund_id AND r.order_id = NEW.order_id AND r.created_tx = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'A paid bill never changes: a paid order is cancelled only with a refund of this transaction';
  END IF;
  SELECT status INTO h FROM pos_rider_handover WHERE order_id = NEW.order_id;
  IF h.status = 'OUT' AND NEW.scope <> 'ORDER' THEN
    RAISE EXCEPTION 'An order out with a rider is cancelled only as a whole';
  END IF;
  IF h.status = 'WRITTEN_OFF' THEN
    RAISE EXCEPTION 'An order written off with its rider is not cancelled';
  END IF;
  IF NEW.refund_id IS NOT NULL THEN
    -- A refund carries the approval (or none, for a Manager); the cancellation is its part.
    IF NEW.approval_request_id IS NOT NULL THEN
      PERFORM pos_check_approval_link(NEW.order_id, NEW.approval_request_id, ARRAY['REFUND'], NEW.requested_by, NEW.approved_by);
    END IF;
  ELSE
    PERFORM pos_check_approval_link(NEW.order_id, NEW.approval_request_id, ARRAY['CANCEL'], NEW.requested_by, NEW.approved_by);
  END IF;
  NEW.created_tx := pg_current_xact_id();
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_cancellation_guard BEFORE INSERT ON pos_cancellation FOR EACH ROW EXECUTE FUNCTION pos_guard_cancellation();
CREATE TRIGGER pos_cancellation_immutable BEFORE UPDATE OR DELETE ON pos_cancellation FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_cancellation_no_truncate BEFORE TRUNCATE ON pos_cancellation FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- Cancellation lines (insert, before the line's status changes): a line of
-- the cancellation's order, at most what is left of it; a DEAL line only
-- whole, its parts only whole and only with their deal line (written first);
-- a discounted line only whole; amount, stage, ready_seq and the ticket as
-- the line is now. Update: only "Seen", once, by the line's department.
CREATE FUNCTION pos_guard_cancellation_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c record;
  l record;
  done boolean;
  left_quantity integer;
BEGIN
  SELECT order_id, created_tx INTO c FROM pos_cancellation WHERE id = NEW.cancellation_id;
  SELECT order_id, line_kind, parent_line_id, quantity, unit_price, addons_unit_total, line_total, status, ready_seq, ticket_id, department_id
    INTO l FROM pos_order_line WHERE id = NEW.line_id;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - ARRAY['seen_by', 'seen_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['seen_by', 'seen_at'])
       OR OLD.seen_at IS NOT NULL OR NEW.seen_by IS NULL OR OLD.ticket_id IS NULL THEN
      RAISE EXCEPTION 'A cancellation is marked Seen once, on the department screen of its ticket';
    END IF;
    PERFORM pos_check_station_department(NEW.seen_by, OLD.seen_by, l.department_id);
    NEW.seen_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF c.created_tx IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'Cancellation lines are written with their cancellation, in its transaction';
  END IF;
  IF l.order_id IS DISTINCT FROM c.order_id THEN
    RAISE EXCEPTION 'A cancellation cancels lines of its own order';
  END IF;
  left_quantity := l.quantity - pos_line_cancelled_quantity(NEW.line_id);
  IF NEW.quantity > left_quantity THEN
    RAISE EXCEPTION 'Only what is left of a line is cancelled (%)', left_quantity;
  END IF;
  IF l.line_kind IN ('DEAL', 'DEAL_PART') AND NEW.quantity <> l.quantity THEN
    RAISE EXCEPTION 'A deal is cancelled whole, with all its parts';
  END IF;
  IF l.line_kind = 'DEAL_PART' AND NOT EXISTS (
       SELECT 1 FROM pos_cancellation_line p WHERE p.cancellation_id = NEW.cancellation_id AND p.line_id = l.parent_line_id) THEN
    RAISE EXCEPTION 'A deal part is cancelled only with its deal';
  END IF;
  IF l.line_kind = 'ITEM' AND NEW.quantity < left_quantity
     AND EXISTS (SELECT 1 FROM pos_discount d WHERE d.line_id = NEW.line_id AND d.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'A discounted line is cancelled whole (or remove its discount first)';
  END IF;
  IF NEW.amount <> (CASE l.line_kind WHEN 'ITEM' THEN (l.unit_price + l.addons_unit_total) * NEW.quantity
                                     WHEN 'DEAL' THEN l.line_total ELSE 0 END) THEN
    RAISE EXCEPTION 'A cancelled line is valued at its selling price';
  END IF;
  SELECT kitchen_status = 'DONE' INTO done FROM pos_order WHERE id = c.order_id;
  IF NEW.stage IS DISTINCT FROM (CASE
       WHEN done THEN 'AFTER_DONE'
       WHEN l.line_kind = 'DEAL' THEN CASE WHEN EXISTS (SELECT 1 FROM pos_order_line p WHERE p.parent_line_id = NEW.line_id AND p.status = 'READY')
                                           THEN 'AFTER_READY' ELSE 'BEFORE_READY' END
       WHEN l.status = 'READY' THEN 'AFTER_READY' ELSE 'BEFORE_READY' END)
     OR NEW.ready_seq <> l.ready_seq
     OR NEW.ticket_id IS DISTINCT FROM (CASE WHEN done THEN NULL ELSE l.ticket_id END) THEN
    RAISE EXCEPTION 'A cancelled line records its kitchen state of this moment (stage, ready count, ticket)';
  END IF;
  IF NEW.seen_at IS NOT NULL OR NEW.seen_by IS NOT NULL THEN
    RAISE EXCEPTION 'A cancellation starts not yet seen';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_cancellation_line_guard BEFORE INSERT OR UPDATE ON pos_cancellation_line FOR EACH ROW EXECUTE FUNCTION pos_guard_cancellation_line();
CREATE TRIGGER pos_cancellation_line_no_delete BEFORE DELETE ON pos_cancellation_line FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_cancellation_line_no_truncate BEFORE TRUNCATE ON pos_cancellation_line FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- Order lines: POS-2's guard re-created with one change: a ticket line goes
-- from NEW or READY to CANCELLED (final) when a cancellation of this
-- transaction has cancelled all of it.
CREATE OR REPLACE FUNCTION pos_guard_order_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  item record;
  size_price numeric(14,2);
  parent record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pos_check_batch_open(NEW.order_id, NEW.batch_no);
    IF NEW.ready_seq <> 0 OR NEW.ready_at IS NOT NULL OR NEW.status IS DISTINCT FROM (CASE WHEN NEW.line_kind = 'DEAL' THEN NULL ELSE 'NEW' END) THEN
      RAISE EXCEPTION 'A ticket line starts NEW (a deal line has no kitchen status)';
    END IF;
    SELECT i.kind, i.active, i.available, i.department_id, d.active AS department_active
      INTO item FROM menu_item i LEFT JOIN pos_department d ON d.id = i.department_id WHERE i.id = NEW.menu_item_id;
    IF NOT item.active OR NOT item.available OR (item.kind = 'ITEM' AND NOT item.department_active) THEN
      RAISE EXCEPTION 'A line needs an active, available menu item of an active department';
    END IF;
    IF item.kind <> (CASE WHEN NEW.line_kind = 'DEAL' THEN 'DEAL' ELSE 'ITEM' END) THEN
      RAISE EXCEPTION 'A % line needs a menu item of kind %', NEW.line_kind, CASE WHEN NEW.line_kind = 'DEAL' THEN 'DEAL' ELSE 'ITEM' END;
    END IF;
    SELECT price INTO size_price FROM menu_item_size WHERE id = NEW.menu_item_size_id AND menu_item_id = NEW.menu_item_id AND active;
    IF size_price IS NULL THEN
      RAISE EXCEPTION 'A line needs an active size of its menu item';
    END IF;
    IF NEW.line_kind <> 'DEAL' AND NEW.department_id IS DISTINCT FROM item.department_id THEN
      RAISE EXCEPTION 'A line goes to its menu item''s department';
    END IF;
    IF NEW.line_kind <> 'DEAL_PART' AND NEW.unit_price <> size_price THEN
      RAISE EXCEPTION 'A line is sold at its size''s menu price';
    END IF;
    IF NEW.line_kind = 'DEAL_PART' THEN
      SELECT p.menu_item_id, p.batch_no INTO parent FROM pos_order_line p WHERE p.id = NEW.parent_line_id;
      IF parent.batch_no IS DISTINCT FROM NEW.batch_no OR NOT EXISTS (
        SELECT 1 FROM menu_deal_part dp JOIN menu_deal_part_option o ON o.deal_part_id = dp.id AND o.active
        WHERE dp.id = NEW.deal_part_id AND dp.active AND dp.deal_item_id = parent.menu_item_id
          AND o.menu_item_size_id = NEW.menu_item_size_id) THEN
        RAISE EXCEPTION 'A deal part line is an active option of an active part of its deal, in the deal line''s batch';
      END IF;
    END IF;
    NEW.created_at := clock_timestamp();
    NEW.updated_at := NEW.created_at;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'ready_seq', 'ready_at', 'ready_by', 'updated_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'ready_seq', 'ready_at', 'ready_by', 'updated_at']) THEN
    RAISE EXCEPTION 'An order line keeps what was sold; only its kitchen status changes';
  END IF;
  IF OLD.line_kind = 'DEAL' THEN
    RAISE EXCEPTION 'A deal line has no kitchen status';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_order WHERE id = NEW.order_id AND kitchen_status = 'DONE') THEN
    RAISE EXCEPTION 'A line of a Done order cannot change';
  END IF;
  IF OLD.status = 'NEW' AND NEW.status = 'READY' THEN
    IF NEW.ready_seq <> OLD.ready_seq + 1 THEN
      RAISE EXCEPTION 'Each Ready raises ready_seq by one';
    END IF;
  ELSIF OLD.status = 'READY' AND NEW.status = 'NEW' THEN
    IF NEW.ready_seq <> OLD.ready_seq THEN
      RAISE EXCEPTION 'Taking a Ready back keeps ready_seq';
    END IF;
  ELSIF OLD.status IN ('NEW', 'READY') AND NEW.status = 'CANCELLED' THEN
    -- POS-5: all of the line is cancelled by a cancellation of this transaction.
    IF NEW.ready_seq <> OLD.ready_seq OR NEW.ready_at IS DISTINCT FROM OLD.ready_at OR NEW.ready_by IS DISTINCT FROM OLD.ready_by
       OR pos_line_cancelled_quantity(NEW.id) <> NEW.quantity OR NOT EXISTS (
         SELECT 1 FROM pos_cancellation_line cl JOIN pos_cancellation c ON c.id = cl.cancellation_id
         WHERE cl.line_id = NEW.id AND c.created_tx = pg_current_xact_id()) THEN
      RAISE EXCEPTION 'A line is CANCELLED only when a cancellation of this transaction has cancelled all of it';
    END IF;
  ELSE
    RAISE EXCEPTION 'An order line cannot go from % to %', OLD.status, NEW.status;
  END IF;
  PERFORM pos_check_station_department(NEW.ready_by, OLD.ready_by, NEW.department_id);
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
ALTER TABLE pos_order_line DROP CONSTRAINT pos_order_line_ready,
  ADD CONSTRAINT pos_order_line_ready CHECK (CASE status WHEN 'READY' THEN ready_at IS NOT NULL WHEN 'NEW' THEN ready_at IS NULL ELSE true END
    AND (ready_at IS NULL) = (ready_by IS NULL));

-- Tickets: CANCELLED when every line of it is cancelled (it keeps when it was
-- Ready, if it was). POS-2's ticket check re-created: NEW <=> some line NEW;
-- CANCELLED <=> every line CANCELLED; otherwise READY.
ALTER TABLE kds_ticket DROP CONSTRAINT kds_ticket_status_check,
  ADD CONSTRAINT kds_ticket_status_check CHECK (status IN ('NEW', 'READY', 'CANCELLED')),
  DROP CONSTRAINT kds_ticket_ready,
  ADD CONSTRAINT kds_ticket_ready CHECK (CASE status WHEN 'READY' THEN ready_at IS NOT NULL WHEN 'NEW' THEN ready_at IS NULL ELSE true END
    AND (ready_at IS NULL) = (ready_by IS NULL));
CREATE OR REPLACE FUNCTION pos_check_ticket_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  t record;
  ticket uuid;
BEGIN
  IF TG_TABLE_NAME = 'kds_ticket' THEN
    ticket := NEW.id;
  ELSE
    ticket := NEW.ticket_id;
  END IF;
  SELECT * INTO t FROM kds_ticket WHERE id = ticket;
  IF NOT EXISTS (SELECT 1 FROM pos_order_line WHERE ticket_id = t.id) THEN
    RAISE EXCEPTION 'A ticket needs at least one line';
  END IF;
  IF (t.status = 'NEW') <> EXISTS (SELECT 1 FROM pos_order_line WHERE ticket_id = t.id AND status = 'NEW') THEN
    RAISE EXCEPTION 'Ticket % is % but its lines say otherwise', t.id, t.status;
  END IF;
  -- POS-5: CANCELLED exactly when every line of the ticket is cancelled.
  IF (t.status = 'CANCELLED') <> NOT EXISTS (SELECT 1 FROM pos_order_line WHERE ticket_id = t.id AND status <> 'CANCELLED') THEN
    RAISE EXCEPTION 'Ticket % is % but its lines say otherwise', t.id, t.status;
  END IF;
  RETURN NULL;
END $$;

-- Checked at COMMIT: a cancellation has lines and its amount is their sum; a
-- cancelled deal took all its parts; scope ORDER left nothing and closed the
-- order (Done), scope LINES left something; every ticket line fully cancelled
-- while the order was not Done is CANCELLED; the order's kitchen status
-- agrees with its tickets; an order OUT with a rider had its hand-over
-- CANCELLED by this cancellation.
CREATE FUNCTION pos_check_cancellation_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o record;
  lines_total numeric(14,2);
  line_count integer;
BEGIN
  SELECT COALESCE(sum(amount), 0), count(*) INTO lines_total, line_count FROM pos_cancellation_line WHERE cancellation_id = NEW.id;
  IF line_count = 0 OR lines_total <> NEW.amount THEN
    RAISE EXCEPTION 'Cancellation of order %: its amount (%) is not the sum of its lines (%)', NEW.order_id, NEW.amount, lines_total;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_cancellation_line cl JOIN pos_order_line d ON d.id = cl.line_id AND d.line_kind = 'DEAL'
             JOIN pos_order_line p ON p.parent_line_id = d.id
             WHERE cl.cancellation_id = NEW.id
               AND NOT EXISTS (SELECT 1 FROM pos_cancellation_line x WHERE x.cancellation_id = NEW.id AND x.line_id = p.id)) THEN
    RAISE EXCEPTION 'Cancellation of order %: a cancelled deal keeps a part', NEW.order_id;
  END IF;
  SELECT kitchen_status INTO o FROM pos_order WHERE id = NEW.order_id;
  IF NEW.scope = 'ORDER' AND (o.kitchen_status <> 'DONE' OR EXISTS (
       SELECT 1 FROM pos_order_line l WHERE l.order_id = NEW.order_id AND l.line_kind <> 'DEAL_PART'
         AND l.quantity > pos_line_cancelled_quantity(l.id))) THEN
    RAISE EXCEPTION 'Cancellation of order %: a whole cancellation cancels every line and closes the order', NEW.order_id;
  END IF;
  IF NEW.scope = 'LINES' AND NOT EXISTS (
       SELECT 1 FROM pos_order_line l WHERE l.order_id = NEW.order_id AND l.line_kind <> 'DEAL_PART'
         AND l.quantity > pos_line_cancelled_quantity(l.id)) THEN
    RAISE EXCEPTION 'Cancellation of order %: cancelling every line is a whole cancellation (scope ORDER)', NEW.order_id;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_cancellation_line cl JOIN pos_order_line l ON l.id = cl.line_id
             WHERE cl.cancellation_id = NEW.id AND cl.ticket_id IS NOT NULL AND l.status <> 'CANCELLED'
               AND l.quantity = pos_line_cancelled_quantity(l.id)) THEN
    RAISE EXCEPTION 'Cancellation of order %: a line fully cancelled before Done is CANCELLED on its ticket', NEW.order_id;
  END IF;
  IF (o.kitchen_status = 'IN_KITCHEN') <> EXISTS (SELECT 1 FROM kds_ticket WHERE order_id = NEW.order_id AND status = 'NEW') THEN
    RAISE EXCEPTION 'Cancellation of order %: the order is % but its tickets say otherwise', NEW.order_id, o.kitchen_status;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_rider_handover h WHERE h.order_id = NEW.order_id AND h.status = 'OUT') THEN
    RAISE EXCEPTION 'Cancellation of order %: its hand-over to the rider is CANCELLED with it', NEW.order_id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_cancellation_state AFTER INSERT ON pos_cancellation
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_cancellation_state();

-- 9d. Refunds: the bill of the refund's order, locked (refunds of one bill one
-- at a time); the OPEN day; with a shift: the refunding cashier's own open
-- shift in that day; not more than what is left of the bill; the tax inside
-- it by pos_refund_tax; the approval link.
CREATE FUNCTION pos_guard_refund() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  b record;
  day_status text;
  before_amount numeric(14,2);
  before_tax numeric(14,2);
BEGIN
  IF NEW.shift_id IS NOT NULL THEN
    SELECT status, cashier_id, business_day_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
    IF s.status IS DISTINCT FROM 'OPEN' OR s.cashier_id <> NEW.refunded_by OR s.business_day_id <> NEW.business_day_id THEN
      RAISE EXCEPTION 'A refund names the open shift of the cashier who pays it back, in its day';
    END IF;
  END IF;
  SELECT status INTO day_status FROM pos_business_day WHERE id = NEW.business_day_id AND branch_id = NEW.branch_id FOR SHARE;
  IF day_status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'A refund is made in the OPEN business day';
  END IF;
  PERFORM 1 FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
  SELECT order_id, total, tax_amount INTO b FROM pos_bill WHERE id = NEW.bill_id FOR UPDATE;
  IF b.order_id IS DISTINCT FROM NEW.order_id THEN
    RAISE EXCEPTION 'A refund names its order''s bill';
  END IF;
  SELECT COALESCE(sum(amount), 0), COALESCE(sum(tax_amount), 0) INTO before_amount, before_tax FROM pos_refund WHERE bill_id = NEW.bill_id;
  IF before_amount + NEW.amount > b.total THEN
    RAISE EXCEPTION 'A refund cannot be more than what is left of the bill (%)', b.total - before_amount;
  END IF;
  IF NEW.tax_amount <> pos_refund_tax(NEW.amount, b.total, b.tax_amount, before_amount, before_tax) THEN
    RAISE EXCEPTION 'A refund carries its share of the bill''s tax (%)', pos_refund_tax(NEW.amount, b.total, b.tax_amount, before_amount, before_tax);
  END IF;
  PERFORM pos_check_approval_link(NEW.order_id, NEW.approval_request_id, ARRAY['REFUND'], NEW.refunded_by, NEW.approved_by);
  NEW.created_tx := pg_current_xact_id();
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_refund_guard BEFORE INSERT ON pos_refund FOR EACH ROW EXECUTE FUNCTION pos_guard_refund();
CREATE TRIGGER pos_refund_immutable BEFORE UPDATE OR DELETE ON pos_refund FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_refund_no_truncate BEFORE TRUNCATE ON pos_refund FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

CREATE FUNCTION pos_guard_refund_part() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
  p record;
  before_amount numeric(14,2);
BEGIN
  SELECT bill_id, shift_id, created_tx INTO r FROM pos_refund WHERE id = NEW.refund_id;
  IF r.created_tx IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'Refund parts are written with their refund, in its transaction';
  END IF;
  SELECT bill_id, method_kind, method_name, amount, customer_id INTO p FROM pos_payment WHERE id = NEW.payment_id;
  IF p.bill_id IS DISTINCT FROM r.bill_id OR NEW.method_kind <> p.method_kind OR NEW.method_name <> p.method_name
     OR NEW.customer_id IS DISTINCT FROM p.customer_id THEN
    RAISE EXCEPTION 'A refund part reverses a payment part of the refunded bill, by its method (and customer)';
  END IF;
  SELECT COALESCE(sum(amount), 0) INTO before_amount FROM pos_refund_part WHERE payment_id = NEW.payment_id;
  IF before_amount + NEW.amount > p.amount THEN
    RAISE EXCEPTION 'A refund part cannot be more than what is left of its payment part (%)', p.amount - before_amount;
  END IF;
  IF NEW.method_kind = 'CASH' AND r.shift_id IS NULL THEN
    RAISE EXCEPTION 'Cash is refunded only from an open shift';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_refund_part_guard BEFORE INSERT ON pos_refund_part FOR EACH ROW EXECUTE FUNCTION pos_guard_refund_part();
CREATE TRIGGER pos_refund_part_immutable BEFORE UPDATE OR DELETE ON pos_refund_part FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_refund_part_no_truncate BEFORE TRUNCATE ON pos_refund_part FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- The cashier's account: REFUND (minus; a cash refund part, out of the
-- refund's shift, never more than the drawer). The customer's ledger:
-- REVERSAL (minus; a credit refund part; below zero is an advance, the money
-- is his).
ALTER TABLE pos_cash_entry
  ADD COLUMN refund_part_id uuid,
  ADD CONSTRAINT pos_cash_entry_refund_part FOREIGN KEY (refund_part_id, branch_id) REFERENCES pos_refund_part (id, branch_id) ON DELETE RESTRICT,
  DROP CONSTRAINT pos_cash_entry_kind_check,
  ADD CONSTRAINT pos_cash_entry_kind_check CHECK (kind IN ('FLOAT', 'SALE', 'COLLECTION', 'CASH_IN', 'CASH_OUT', 'RIDER_CHANGE', 'RIDER_CHANGE_BACK',
    'REFUND')),
  DROP CONSTRAINT pos_cash_entry_by_kind,
  ADD CONSTRAINT pos_cash_entry_by_kind CHECK ((kind = 'SALE') = (payment_id IS NOT NULL) AND (kind = 'COLLECTION') = (collection_id IS NOT NULL)
    AND (kind IN ('RIDER_CHANGE', 'RIDER_CHANGE_BACK')) = (rider_slip_id IS NOT NULL)
    AND (kind = 'RIDER_CHANGE_BACK') = (rider_settlement_id IS NOT NULL)
    AND (kind = 'REFUND') = (refund_part_id IS NOT NULL)
    AND CASE kind
    WHEN 'FLOAT' THEN amount >= 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'SALE' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'COLLECTION' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'CASH_IN' THEN amount > 0 AND reason IS NOT NULL AND request_key IS NOT NULL
    WHEN 'CASH_OUT' THEN amount < 0 AND reason IS NOT NULL AND request_key IS NOT NULL
    WHEN 'RIDER_CHANGE' THEN amount < 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'REFUND' THEN amount < 0 AND reason IS NULL AND request_key IS NULL
    ELSE amount > 0 AND reason IS NULL AND request_key IS NULL END);
CREATE UNIQUE INDEX pos_cash_entry_one_refund ON pos_cash_entry (refund_part_id) WHERE refund_part_id IS NOT NULL;

-- Runs after POS-3's pos_cash_entry_guard (it locks the shift, checks OPEN and
-- that the writer is its cashier).
CREATE FUNCTION pos_guard_cash_entry_refund() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p record;
  drawer numeric(14,2);
BEGIN
  IF NEW.kind = 'REFUND' THEN
    SELECT rp.method_kind, rp.amount, r.shift_id, r.created_tx INTO p
      FROM pos_refund_part rp JOIN pos_refund r ON r.id = rp.refund_id WHERE rp.id = NEW.refund_part_id;
    IF p.method_kind IS DISTINCT FROM 'CASH' OR p.shift_id <> NEW.shift_id OR p.amount <> -NEW.amount OR p.created_tx <> pg_current_xact_id() THEN
      RAISE EXCEPTION 'A REFUND entry is the cash part of a refund of this transaction, out of the refund''s shift';
    END IF;
    SELECT COALESCE(sum(amount), 0) INTO drawer FROM pos_cash_entry WHERE shift_id = NEW.shift_id;
    IF drawer + NEW.amount < 0 THEN
      RAISE EXCEPTION 'A cash refund cannot be more than the cash in the drawer (%)', drawer;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_cash_entry_refund_guard BEFORE INSERT ON pos_cash_entry FOR EACH ROW EXECUTE FUNCTION pos_guard_cash_entry_refund();

ALTER TABLE pos_customer_ledger
  ADD COLUMN refund_part_id uuid,
  ADD CONSTRAINT pos_customer_ledger_refund_part FOREIGN KEY (refund_part_id, branch_id) REFERENCES pos_refund_part (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_customer_ledger_refund_part_unique UNIQUE (refund_part_id),
  DROP CONSTRAINT pos_customer_ledger_kind_check,
  ADD CONSTRAINT pos_customer_ledger_kind_check CHECK (kind IN ('OPENING', 'CHARGE', 'COLLECTION', 'REVERSAL')),
  DROP CONSTRAINT pos_customer_ledger_by_kind,
  ADD CONSTRAINT pos_customer_ledger_by_kind CHECK ((kind = 'CHARGE') = (payment_id IS NOT NULL)
    AND (kind = 'COLLECTION') = (collection_id IS NOT NULL) AND (kind = 'OPENING') = (note IS NOT NULL)
    AND (kind = 'REVERSAL') = (refund_part_id IS NOT NULL)
    AND (credit_request_id IS NULL OR kind = 'CHARGE')
    AND CASE WHEN kind IN ('COLLECTION', 'REVERSAL') THEN amount < 0 ELSE amount > 0 END);

-- Runs after POS-3's pos_customer_ledger_guard (it locks the customer and
-- computes entry_no and balance_after).
CREATE FUNCTION pos_guard_customer_ledger_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p record;
BEGIN
  IF NEW.kind = 'REVERSAL' THEN
    SELECT rp.method_kind, rp.amount, rp.customer_id, r.refunded_by, r.created_tx INTO p
      FROM pos_refund_part rp JOIN pos_refund r ON r.id = rp.refund_id WHERE rp.id = NEW.refund_part_id;
    IF p.method_kind IS DISTINCT FROM 'CREDIT' OR p.customer_id <> NEW.customer_id OR p.amount <> -NEW.amount
       OR p.refunded_by <> NEW.created_by OR p.created_tx <> pg_current_xact_id() THEN
      RAISE EXCEPTION 'A REVERSAL entry is the credit part of a refund of this transaction, for its customer and amount';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_customer_ledger_reversal_guard BEFORE INSERT ON pos_customer_ledger FOR EACH ROW EXECUTE FUNCTION pos_guard_customer_ledger_reversal();

-- Checked at COMMIT: a refund's parts add up to it; each cash part left the
-- drawer (REFUND entry), each credit part is in the ledger (REVERSAL).
CREATE FUNCTION pos_check_refund_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parts_total numeric(14,2);
  parts integer;
BEGIN
  SELECT COALESCE(sum(amount), 0), count(*) INTO parts_total, parts FROM pos_refund_part WHERE refund_id = NEW.id;
  IF parts = 0 OR parts_total <> NEW.amount THEN
    RAISE EXCEPTION 'Refund %: its parts (%) must equal its amount (%)', NEW.refund_number, parts_total, NEW.amount;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_refund_part p WHERE p.refund_id = NEW.id AND p.method_kind = 'CASH'
             AND NOT EXISTS (SELECT 1 FROM pos_cash_entry e WHERE e.refund_part_id = p.id)) THEN
    RAISE EXCEPTION 'Refund %: a cash part did not leave the cashier''s account', NEW.refund_number;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_refund_part p WHERE p.refund_id = NEW.id AND p.method_kind = 'CREDIT'
             AND NOT EXISTS (SELECT 1 FROM pos_customer_ledger l WHERE l.refund_part_id = p.id)) THEN
    RAISE EXCEPTION 'Refund %: a credit part is not back in the customer''s ledger', NEW.refund_number;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_refund_state AFTER INSERT ON pos_refund
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_refund_state();

-- Checked at COMMIT: an APPROVED request has written exactly its document.
CREATE FUNCTION pos_check_approval_request_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  written integer;
BEGIN
  IF NEW.status = 'APPROVED' THEN
    written := CASE NEW.kind
      WHEN 'DISCOUNT' THEN (SELECT count(*) FROM pos_discount WHERE approval_request_id = NEW.id)
      WHEN 'CANCEL' THEN (SELECT count(*) FROM pos_cancellation WHERE approval_request_id = NEW.id AND refund_id IS NULL)
      ELSE (SELECT count(*) FROM pos_refund WHERE approval_request_id = NEW.id) END;
    IF written <> 1 THEN
      RAISE EXCEPTION 'Approval request %: an approval carries out exactly what was asked (one document)', NEW.request_number;
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_approval_request_state AFTER UPDATE OF status ON pos_approval_request
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_approval_request_state();

-- 9e. Bills (beside POS-3 / POS-4's guards; runs between pos_bill_guard and
-- pos_bill_rider_guard): the discount and the value cancelled are the
-- order's now; no bill for a cancelled order or one written off with its
-- rider; none while an approval request of the order waits.
CREATE FUNCTION pos_guard_bill_pos5() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  cancelled numeric(14,2);
  discount numeric(14,2);
BEGIN
  IF EXISTS (SELECT 1 FROM pos_cancellation WHERE order_id = NEW.order_id AND scope = 'ORDER') THEN
    RAISE EXCEPTION 'A cancelled order is not paid';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_rider_handover WHERE order_id = NEW.order_id AND status IN ('WRITTEN_OFF', 'CANCELLED')) THEN
    RAISE EXCEPTION 'An order written off with its rider is not paid';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_approval_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'An order is not paid while a request of it waits for approval';
  END IF;
  cancelled := pos_order_cancelled_total(NEW.order_id);
  discount := pos_order_discount_total(NEW.order_id);
  IF NEW.cancelled_total IS DISTINCT FROM cancelled OR NEW.discount_total IS DISTINCT FROM discount THEN
    RAISE EXCEPTION 'A bill carries its order''s cancelled items (%) and discount (%)', cancelled, discount;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_bill_pos5_guard BEFORE INSERT ON pos_bill FOR EACH ROW EXECUTE FUNCTION pos_guard_bill_pos5();

-- A credit approval request is not made while another approval of the order
-- waits (one waiting request per order).
CREATE FUNCTION pos_guard_credit_request_pos5() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM pos_approval_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'An order with a request waiting for approval gets no credit request';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_credit_request_pos5_guard BEFORE INSERT ON pos_credit_request FOR EACH ROW EXECUTE FUNCTION pos_guard_credit_request_pos5();

-- A shift does not close while a refund request names it (the cash would
-- leave it on approval).
CREATE FUNCTION pos_guard_shift_pos5() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'OPEN' AND NEW.status = 'CLOSED'
     AND EXISTS (SELECT 1 FROM pos_approval_request WHERE shift_id = NEW.id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'A shift with a refund request waiting for approval cannot be closed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_shift_pos5_guard BEFORE UPDATE OF status ON pos_shift FOR EACH ROW EXECUTE FUNCTION pos_guard_shift_pos5();

-- 9f. Rider hand-overs (POS-4 guard re-created): the snapshot also carries the
-- value cancelled and the discount of the order now (the rider collects the
-- bill after them); no hand-over while an approval request of the order
-- waits; OUT -> CANCELLED (the order cancelled whole in this transaction) and
-- OUT -> WRITTEN_OFF (a write-off of this transaction for this rider), once.
ALTER TABLE pos_rider_handover
  ADD COLUMN cancelled_total numeric(14,2) NOT NULL DEFAULT 0 CHECK (cancelled_total >= 0),
  ADD COLUMN discount_total numeric(14,2) NOT NULL DEFAULT 0 CHECK (discount_total >= 0),
  ADD COLUMN cancellation_id uuid,
  ADD COLUMN writeoff_id uuid,
  ADD COLUMN closed_at timestamptz,
  ADD CONSTRAINT pos_rider_handover_cancellation FOREIGN KEY (cancellation_id, branch_id) REFERENCES pos_cancellation (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_rider_handover_writeoff FOREIGN KEY (writeoff_id, branch_id) REFERENCES pos_rider_writeoff (id, branch_id) ON DELETE RESTRICT,
  DROP CONSTRAINT pos_rider_handover_status_check,
  ADD CONSTRAINT pos_rider_handover_status_check CHECK (status IN ('OUT', 'SETTLED', 'CANCELLED', 'WRITTEN_OFF')),
  ADD CONSTRAINT pos_rider_handover_closed CHECK ((status = 'CANCELLED') = (cancellation_id IS NOT NULL)
    AND (status = 'WRITTEN_OFF') = (writeoff_id IS NOT NULL) AND (status IN ('CANCELLED', 'WRITTEN_OFF')) = (closed_at IS NOT NULL)),
  DROP CONSTRAINT pos_rider_handover_bill,
  ADD CONSTRAINT pos_rider_handover_bill CHECK (CASE WHEN paid_before THEN amount_due = 0 AND subtotal IS NULL AND delivery_charge IS NULL
      AND tax_mode IS NULL AND tax_rate IS NULL AND tax_label IS NULL AND tax_amount IS NULL AND cancelled_total = 0 AND discount_total = 0
    ELSE subtotal IS NOT NULL AND delivery_charge IS NOT NULL AND tax_amount IS NOT NULL
      AND (tax_mode IS NULL) = (tax_rate IS NULL) AND (tax_mode IS NULL) = (tax_label IS NULL)
      AND cancelled_total <= subtotal AND discount_total <= subtotal - cancelled_total
      AND tax_amount = pos_bill_tax(subtotal - cancelled_total + delivery_charge - discount_total, tax_mode, tax_rate)
      AND amount_due = subtotal - cancelled_total + delivery_charge - discount_total
        + CASE WHEN tax_mode = 'EXCLUSIVE' THEN tax_amount ELSE 0 END END);
CREATE INDEX pos_rider_handover_writeoff_idx ON pos_rider_handover (writeoff_id) WHERE writeoff_id IS NOT NULL;

CREATE OR REPLACE FUNCTION pos_guard_rider_handover() RETURNS trigger LANGUAGE plpgsql AS $$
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
    -- POS-5: not while a request of the order waits; never a cancelled order.
    IF EXISTS (SELECT 1 FROM pos_approval_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'An order with a request waiting for approval is not handed to a rider';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_cancellation WHERE order_id = NEW.order_id AND scope = 'ORDER') THEN
      RAISE EXCEPTION 'A cancelled order is not handed to a rider';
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
         OR NEW.tax_label IS DISTINCT FROM st.tax_label
         OR NEW.cancelled_total <> pos_order_cancelled_total(NEW.order_id) OR NEW.discount_total <> pos_order_discount_total(NEW.order_id) THEN
        RAISE EXCEPTION 'A hand-over records its order''s bill of this moment (items, cancelled, discount, delivery charge, tax setting)';
      END IF;
    END IF;
    IF NEW.cancellation_id IS NOT NULL OR NEW.writeoff_id IS NOT NULL OR NEW.closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'A hand-over starts OUT';
    END IF;
    NEW.due_at := sl.handed_at + make_interval(mins => NEW.return_minutes);
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'settlement_id', 'settled_at', 'cancellation_id', 'writeoff_id', 'closed_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'settlement_id', 'settled_at', 'cancellation_id', 'writeoff_id', 'closed_at']) THEN
    RAISE EXCEPTION 'A hand-over keeps its rider, order and amount';
  END IF;
  IF OLD.status <> 'OUT' THEN
    RAISE EXCEPTION 'A settled, cancelled or written-off hand-over never changes';
  END IF;
  IF NEW.status = 'OUT' THEN
    IF NEW.settled_at IS NOT NULL OR NEW.closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'A hand-over is settled only by a rider receipt';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = 'CANCELLED' THEN
    IF NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.id = NEW.cancellation_id AND c.order_id = NEW.order_id AND c.scope = 'ORDER'
                     AND c.created_tx = pg_current_xact_id()) THEN
      RAISE EXCEPTION 'A hand-over is cancelled with its order''s whole cancellation, in this transaction';
    END IF;
    NEW.closed_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.status = 'WRITTEN_OFF' THEN
    IF NOT EXISTS (SELECT 1 FROM pos_rider_writeoff w JOIN pos_rider_writeoff_line wl ON wl.writeoff_id = w.id
                   WHERE w.id = NEW.writeoff_id AND w.rider_id = NEW.rider_id AND wl.handover_id = NEW.id
                     AND w.created_tx = pg_current_xact_id()) THEN
      RAISE EXCEPTION 'A hand-over is written off by a write-off of this transaction, for its own rider';
    END IF;
    NEW.closed_at := clock_timestamp();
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

-- 9g. Rider write-offs (Manager / Owner, O-21): in the OPEN day, for a rider of
-- the branch (locked); lines: his OUT hand-overs (their orders locked first,
-- POS-4 2.4), valued at what he was to bring, and his change not returned.
CREATE FUNCTION pos_guard_rider_writeoff() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  day_status text;
BEGIN
  SELECT status INTO day_status FROM pos_business_day WHERE id = NEW.business_day_id AND branch_id = NEW.branch_id FOR SHARE;
  IF day_status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'A rider write-off is made in the OPEN business day';
  END IF;
  PERFORM 1 FROM pos_rider WHERE id = NEW.rider_id FOR UPDATE;
  NEW.created_tx := pg_current_xact_id();
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_rider_writeoff_guard BEFORE INSERT ON pos_rider_writeoff FOR EACH ROW EXECUTE FUNCTION pos_guard_rider_writeoff();
CREATE TRIGGER pos_rider_writeoff_immutable BEFORE UPDATE OR DELETE ON pos_rider_writeoff FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_rider_writeoff_no_truncate BEFORE TRUNCATE ON pos_rider_writeoff FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

CREATE FUNCTION pos_guard_rider_writeoff_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  w record;
  h record;
  sl record;
BEGIN
  SELECT rider_id, created_tx INTO w FROM pos_rider_writeoff WHERE id = NEW.writeoff_id;
  IF w.created_tx IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'Write-off lines are written with their write-off, in its transaction';
  END IF;
  IF NEW.handover_id IS NOT NULL THEN
    PERFORM 1 FROM pos_order o JOIN pos_rider_handover x ON x.order_id = o.id WHERE x.id = NEW.handover_id FOR UPDATE OF o;
    SELECT rider_id, status, amount_due INTO h FROM pos_rider_handover WHERE id = NEW.handover_id FOR UPDATE;
    IF h.rider_id IS DISTINCT FROM w.rider_id OR h.status <> 'OUT' OR NEW.amount <> h.amount_due THEN
      RAISE EXCEPTION 'A write-off takes an OUT hand-over of its rider, at the amount on his slip';
    END IF;
  ELSE
    SELECT rider_id, change_amount, change_settlement_id INTO sl FROM pos_rider_slip WHERE id = NEW.slip_id FOR UPDATE;
    IF sl.rider_id IS DISTINCT FROM w.rider_id OR sl.change_amount = 0 OR sl.change_settlement_id IS NOT NULL OR NEW.amount <> sl.change_amount THEN
      RAISE EXCEPTION 'A write-off takes change of its rider that is not back, at its amount';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_rider_writeoff_line_guard BEFORE INSERT ON pos_rider_writeoff_line FOR EACH ROW EXECUTE FUNCTION pos_guard_rider_writeoff_line();
CREATE TRIGGER pos_rider_writeoff_line_immutable BEFORE UPDATE OR DELETE ON pos_rider_writeoff_line FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_rider_writeoff_line_no_truncate BEFORE TRUNCATE ON pos_rider_writeoff_line FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- Checked at COMMIT: a write-off has lines, its totals are their sums, and
-- each hand-over it took is WRITTEN_OFF by it.
CREATE FUNCTION pos_check_rider_writeoff_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  orders numeric(14,2);
  changes numeric(14,2);
  line_count integer;
BEGIN
  SELECT COALESCE(sum(amount) FILTER (WHERE handover_id IS NOT NULL), 0), COALESCE(sum(amount) FILTER (WHERE slip_id IS NOT NULL), 0), count(*)
    INTO orders, changes, line_count FROM pos_rider_writeoff_line WHERE writeoff_id = NEW.id;
  IF line_count = 0 OR orders <> NEW.orders_total OR changes <> NEW.change_total THEN
    RAISE EXCEPTION 'Rider write-off %: its totals are not what it wrote off', NEW.writeoff_number;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_rider_writeoff_line wl JOIN pos_rider_handover h ON h.id = wl.handover_id
             WHERE wl.writeoff_id = NEW.id AND (h.status <> 'WRITTEN_OFF' OR h.writeoff_id <> NEW.id)) THEN
    RAISE EXCEPTION 'Rider write-off %: a hand-over it took is not WRITTEN_OFF', NEW.writeoff_number;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_rider_writeoff_state AFTER INSERT ON pos_rider_writeoff
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_rider_writeoff_state();

-- Change written off is never received back later.
CREATE FUNCTION pos_guard_rider_slip_pos5() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.change_settlement_id IS NOT NULL AND EXISTS (SELECT 1 FROM pos_rider_writeoff_line WHERE slip_id = NEW.id) THEN
    RAISE EXCEPTION 'This change was written off; it is not received back';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_rider_slip_pos5_guard BEFORE UPDATE OF change_settlement_id ON pos_rider_slip
FOR EACH ROW EXECUTE FUNCTION pos_guard_rider_slip_pos5();

-- What is out with riders (POS-4 functions re-created): change written off
-- is no longer out.
CREATE OR REPLACE FUNCTION pos_riders_out_digest(p_branch_id text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT md5('H:' || COALESCE((SELECT string_agg(id::text, ',' ORDER BY id) FROM pos_rider_handover
                               WHERE branch_id = p_branch_id AND status = 'OUT'), '')
          || ';C:' || COALESCE((SELECT string_agg(s.id::text, ',' ORDER BY s.id) FROM pos_rider_slip s
                               WHERE s.branch_id = p_branch_id AND s.change_amount > 0 AND s.change_settlement_id IS NULL
                                 AND NOT EXISTS (SELECT 1 FROM pos_rider_writeoff_line w WHERE w.slip_id = s.id)), ''))
$$;

CREATE OR REPLACE FUNCTION pos_riders_out_matches(p_branch_id text, p_handovers integer, p_orders_due numeric, p_changes integer, p_change_out numeric,
  p_out_digest text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT (SELECT count(*) FROM pos_rider_handover WHERE branch_id = p_branch_id AND status = 'OUT') = p_handovers
     AND (SELECT COALESCE(sum(amount_due), 0) FROM pos_rider_handover WHERE branch_id = p_branch_id AND status = 'OUT') = p_orders_due
     AND (SELECT count(*) FROM pos_rider_slip s WHERE s.branch_id = p_branch_id AND s.change_amount > 0 AND s.change_settlement_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM pos_rider_writeoff_line w WHERE w.slip_id = s.id)) = p_changes
     AND (SELECT COALESCE(sum(s.change_amount), 0) FROM pos_rider_slip s
          WHERE s.branch_id = p_branch_id AND s.change_amount > 0 AND s.change_settlement_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM pos_rider_writeoff_line w WHERE w.slip_id = s.id)) = p_change_out
     AND pos_riders_out_digest(p_branch_id) = p_out_digest
$$;

CREATE OR REPLACE FUNCTION pos_guard_business_day_riders() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  k record;
BEGIN
  IF OLD.status = 'OPEN' AND NEW.status = 'CLOSED'
     AND (EXISTS (SELECT 1 FROM pos_rider_handover WHERE branch_id = NEW.branch_id AND status = 'OUT')
          OR EXISTS (SELECT 1 FROM pos_rider_slip s WHERE s.branch_id = NEW.branch_id AND s.change_amount > 0 AND s.change_settlement_id IS NULL
                       AND NOT EXISTS (SELECT 1 FROM pos_rider_writeoff_line w WHERE w.slip_id = s.id))) THEN
    SELECT confirmed_by, created_tx, handover_count, orders_due, change_count, change_out, out_digest INTO k
      FROM pos_day_riders_carry WHERE business_day_id = NEW.id;
    IF NOT FOUND OR k.created_tx <> pg_current_xact_id() OR k.confirmed_by IS DISTINCT FROM NEW.closed_by
       OR NOT pos_riders_out_matches(NEW.branch_id, k.handover_count, k.orders_due, k.change_count, k.change_out, k.out_digest) THEN
      RAISE EXCEPTION 'A business day with orders or change still out with riders is closed only with a Manager''s confirmation of what carries over (PKQ-43)';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- 10. Business day. POS-4's guard re-created with one change: an order
-- cancelled whole, or written off with its rider, is not "unpaid". Beside it:
-- not closed while any approval request of the branch waits (R-75).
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
               AND NOT EXISTS (SELECT 1 FROM pos_rider_handover h WHERE h.order_id = o.id AND h.status IN ('OUT', 'WRITTEN_OFF'))
               AND NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = o.id AND c.scope = 'ORDER')) THEN
      RAISE EXCEPTION 'A business day with unpaid orders cannot be closed';
    END IF;
    NEW.closed_at := clock_timestamp();
  ELSIF NEW.last_token NOT IN (OLD.last_token, OLD.last_token + 1) THEN
    RAISE EXCEPTION 'The token counter grows by one per order';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION pos_guard_business_day_approvals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'OPEN' AND NEW.status = 'CLOSED'
     AND EXISTS (SELECT 1 FROM pos_approval_request WHERE branch_id = NEW.branch_id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'A business day with requests waiting for approval cannot be closed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_business_day_approvals_guard BEFORE UPDATE OF status ON pos_business_day
FOR EACH ROW EXECUTE FUNCTION pos_guard_business_day_approvals();

-- 11. Insert-only: the retry identities.
CREATE TRIGGER pos_action_request_immutable BEFORE UPDATE OR DELETE ON pos_action_request FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_action_request_no_truncate BEFORE TRUNCATE ON pos_action_request FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 12. Document numbers: APPROVAL, REFUND, RIDER_WRITEOFF (per branch, from 1,
-- no gap). The POS-4 check function re-created with the three kinds.
ALTER TABLE pos_doc_counter DROP CONSTRAINT pos_doc_counter_doc_kind_check,
  ADD CONSTRAINT pos_doc_counter_doc_kind_check CHECK (doc_kind IN ('BILL', 'CREDIT_REQUEST', 'COLLECTION', 'RIDER_SLIP', 'RIDER_RECEIPT',
    'APPROVAL', 'REFUND', 'RIDER_WRITEOFF'));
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
  ELSIF NEW.doc_kind = 'RIDER_RECEIPT' THEN
    used := EXISTS (SELECT 1 FROM pos_rider_settlement WHERE branch_id = NEW.branch_id AND receipt_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'APPROVAL' THEN
    used := EXISTS (SELECT 1 FROM pos_approval_request WHERE branch_id = NEW.branch_id AND request_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'REFUND' THEN
    used := EXISTS (SELECT 1 FROM pos_refund WHERE branch_id = NEW.branch_id AND refund_number = NEW.last_number);
  ELSE
    used := EXISTS (SELECT 1 FROM pos_rider_writeoff WHERE branch_id = NEW.branch_id AND writeoff_number = NEW.last_number);
  END IF;
  IF NOT used THEN
    RAISE EXCEPTION '% number % was drawn but no document has it', NEW.doc_kind, NEW.last_number;
  END IF;
  RETURN NULL;
END $$;

-- 13. Money audit: DISCOUNT (APPLY, REMOVE), CANCELLATION (CANCEL), REFUND
-- (REFUND), APPROVAL_REQUEST (REQUEST, APPROVE, REJECT, WITHDRAW, STALE),
-- RIDER_WRITEOFF (WRITE_OFF). The department screen's "Seen": kds_ticket_audit
-- CANCEL_SEEN.
ALTER TABLE pos_money_audit
  DROP CONSTRAINT pos_money_audit_entity_type_check,
  ADD CONSTRAINT pos_money_audit_entity_type_check CHECK (entity_type IN ('SHIFT', 'BILL', 'CUSTOMER', 'PAYMENT_METHOD', 'CREDIT_REQUEST',
    'COLLECTION', 'DELIVERY_AREA', 'RIDER', 'RIDER_SLIP', 'RIDER_RECEIPT', 'ORDER', 'BUSINESS_DAY', 'DISCOUNT', 'CANCELLATION', 'REFUND',
    'APPROVAL_REQUEST', 'RIDER_WRITEOFF')),
  DROP CONSTRAINT pos_money_audit_action_check,
  ADD CONSTRAINT pos_money_audit_action_check CHECK (action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW', 'PAY', 'REPRINT', 'CREATE',
    'UPDATE', 'OPENING_BALANCE', 'REQUEST', 'APPROVE', 'REJECT', 'CANCEL', 'COLLECT', 'HANDOVER', 'RECEIVE', 'DELIVERY_CHARGE',
    'CLOSE_RIDERS_OUT', 'APPLY', 'REMOVE', 'REFUND', 'WITHDRAW', 'STALE', 'WRITE_OFF')),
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
    WHEN 'DISCOUNT' THEN action IN ('APPLY', 'REMOVE')
    WHEN 'CANCELLATION' THEN action = 'CANCEL'
    WHEN 'REFUND' THEN action = 'REFUND'
    WHEN 'APPROVAL_REQUEST' THEN action IN ('REQUEST', 'APPROVE', 'REJECT', 'WITHDRAW', 'STALE')
    WHEN 'RIDER_WRITEOFF' THEN action = 'WRITE_OFF'
    ELSE action IN ('CREATE', 'UPDATE') END);
ALTER TABLE kds_ticket_audit DROP CONSTRAINT kds_ticket_audit_action_check,
  ADD CONSTRAINT kds_ticket_audit_action_check CHECK (action IN ('READY', 'RECALL', 'HANDOVER_READY', 'CANCEL_SEEN'));

-- 14. Notifications (P1a): discount / cancel / refund approvals (ACTION,
-- Approve / Reject in the app; no lock-screen token) and "day closed" (INFO).
ALTER TABLE outbox_event DROP CONSTRAINT outbox_event_entity_type_check;
ALTER TABLE outbox_event ADD CONSTRAINT outbox_event_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST', 'POS_RIDER_HANDOVER',
    'POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY'));
ALTER TABLE notification DROP CONSTRAINT notification_entity_type_check;
ALTER TABLE notification ADD CONSTRAINT notification_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST', 'POS_RIDER_HANDOVER',
    'POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY'));
ALTER TABLE notification_action DROP CONSTRAINT notification_action_entity_type_check;
ALTER TABLE notification_action ADD CONSTRAINT notification_action_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST', 'POS_RIDER_HANDOVER',
    'POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY'));

-- 15. Permissions (contract 4). Manager starts with every new code (ADR-0015);
-- Cashier with the three "ask" codes (PKQ-10: a Cashier always asks);
-- Store Keeper, Kitchen and Station with none.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'pos.discount.request'), ('MANAGER', 'pos.discount.approve'), ('MANAGER', 'pos.cancel.request'),
  ('MANAGER', 'pos.cancel.approve'), ('MANAGER', 'pos.refund.request'), ('MANAGER', 'pos.refund.approve'),
  ('MANAGER', 'pos.rider.writeoff'), ('MANAGER', 'pos.report.view'),
  ('CASHIER', 'pos.discount.request'), ('CASHIER', 'pos.cancel.request'), ('CASHIER', 'pos.refund.request')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once any POS-5 record exists: a discount,
-- cancellation, refund, approval request, rider write-off or retry identity;
-- a document number of a POS-5 kind; a REFUND cash entry or REVERSAL ledger
-- entry; a bill with a discount or cancelled items; a CANCELLED line or
-- ticket; a hand-over CANCELLED / WRITTEN_OFF or with a discount or cancelled
-- items; a money-audit or ticket-audit row of a POS-5 kind; a notification of
-- a POS-5 entity type; a per-user override of a POS-5 code. Otherwise it
-- removes the POS-5 objects and seeds and restores every earlier check and
-- function exactly.
LOCK TABLE pos_business_day, pos_order, pos_order_line, kds_ticket, pos_bill, pos_cash_entry, pos_customer_ledger, pos_doc_counter,
  pos_money_audit, kds_ticket_audit, pos_rider_handover, pos_rider_slip, pos_shift, pos_credit_request, outbox_event, notification,
  notification_action, user_permission_override, pos_discount, pos_cancellation, pos_cancellation_line, pos_refund, pos_refund_part,
  pos_approval_request, pos_rider_writeoff, pos_rider_writeoff_line, pos_action_request IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_discount) OR EXISTS (SELECT 1 FROM pos_cancellation) OR EXISTS (SELECT 1 FROM pos_refund)
     OR EXISTS (SELECT 1 FROM pos_approval_request) OR EXISTS (SELECT 1 FROM pos_rider_writeoff) OR EXISTS (SELECT 1 FROM pos_action_request)
     OR EXISTS (SELECT 1 FROM pos_doc_counter WHERE doc_kind IN ('APPROVAL', 'REFUND', 'RIDER_WRITEOFF'))
     OR EXISTS (SELECT 1 FROM pos_cash_entry WHERE refund_part_id IS NOT NULL) OR EXISTS (SELECT 1 FROM pos_customer_ledger WHERE refund_part_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of POS-5 refused: discounts, cancellations, refunds, approval requests or write-offs exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_bill WHERE discount_total <> 0 OR cancelled_total <> 0)
     OR EXISTS (SELECT 1 FROM pos_order_line WHERE status = 'CANCELLED') OR EXISTS (SELECT 1 FROM kds_ticket WHERE status = 'CANCELLED')
     OR EXISTS (SELECT 1 FROM pos_rider_handover WHERE status IN ('CANCELLED', 'WRITTEN_OFF') OR discount_total <> 0 OR cancelled_total <> 0) THEN
    RAISE EXCEPTION 'Rollback of POS-5 refused: bills, lines, tickets or hand-overs carry POS-5 states';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_money_audit WHERE entity_type IN ('DISCOUNT', 'CANCELLATION', 'REFUND', 'APPROVAL_REQUEST', 'RIDER_WRITEOFF'))
     OR EXISTS (SELECT 1 FROM kds_ticket_audit WHERE action = 'CANCEL_SEEN') THEN
    RAISE EXCEPTION 'Rollback of POS-5 refused: the audit has POS-5 rows';
  END IF;
  IF EXISTS (SELECT 1 FROM outbox_event WHERE entity_type IN ('POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY'))
     OR EXISTS (SELECT 1 FROM notification WHERE entity_type IN ('POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY'))
     OR EXISTS (SELECT 1 FROM notification_action WHERE entity_type IN ('POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY')) THEN
    RAISE EXCEPTION 'Rollback of POS-5 refused: POS-5 notifications exist';
  END IF;
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('pos.discount.request', 'pos.discount.approve', 'pos.cancel.request',
       'pos.cancel.approve', 'pos.refund.request', 'pos.refund.approve', 'pos.rider.writeoff', 'pos.report.view')) THEN
    RAISE EXCEPTION 'Rollback of POS-5 refused: per-user overrides of POS-5 permissions exist; an Owner must remove them first';
  END IF;
END $$;

DELETE FROM role_permission WHERE permission_code IN ('pos.discount.request', 'pos.discount.approve', 'pos.cancel.request', 'pos.cancel.approve',
  'pos.refund.request', 'pos.refund.approve', 'pos.rider.writeoff', 'pos.report.view');

ALTER TABLE notification_action DROP CONSTRAINT notification_action_entity_type_check;
ALTER TABLE notification_action ADD CONSTRAINT notification_action_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST', 'POS_RIDER_HANDOVER'));
ALTER TABLE notification DROP CONSTRAINT notification_entity_type_check;
ALTER TABLE notification ADD CONSTRAINT notification_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST', 'POS_RIDER_HANDOVER'));
ALTER TABLE outbox_event DROP CONSTRAINT outbox_event_entity_type_check;
ALTER TABLE outbox_event ADD CONSTRAINT outbox_event_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST', 'POS_RIDER_HANDOVER'));

ALTER TABLE kds_ticket_audit DROP CONSTRAINT kds_ticket_audit_action_check,
  ADD CONSTRAINT kds_ticket_audit_action_check CHECK (action IN ('READY', 'RECALL', 'HANDOVER_READY'));
ALTER TABLE pos_money_audit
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
    ELSE action IN ('CREATE', 'UPDATE') END),
  DROP CONSTRAINT pos_money_audit_action_check,
  ADD CONSTRAINT pos_money_audit_action_check CHECK (action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW', 'PAY', 'REPRINT', 'CREATE',
    'UPDATE', 'OPENING_BALANCE', 'REQUEST', 'APPROVE', 'REJECT', 'CANCEL', 'COLLECT', 'HANDOVER', 'RECEIVE', 'DELIVERY_CHARGE',
    'CLOSE_RIDERS_OUT')),
  DROP CONSTRAINT pos_money_audit_entity_type_check,
  ADD CONSTRAINT pos_money_audit_entity_type_check CHECK (entity_type IN ('SHIFT', 'BILL', 'CUSTOMER', 'PAYMENT_METHOD', 'CREDIT_REQUEST',
    'COLLECTION', 'DELIVERY_AREA', 'RIDER', 'RIDER_SLIP', 'RIDER_RECEIPT', 'ORDER', 'BUSINESS_DAY'));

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
ALTER TABLE pos_doc_counter DROP CONSTRAINT pos_doc_counter_doc_kind_check,
  ADD CONSTRAINT pos_doc_counter_doc_kind_check CHECK (doc_kind IN ('BILL', 'CREDIT_REQUEST', 'COLLECTION', 'RIDER_SLIP', 'RIDER_RECEIPT'));

DROP TRIGGER pos_action_request_no_truncate ON pos_action_request;
DROP TRIGGER pos_action_request_immutable ON pos_action_request;
DROP TRIGGER pos_business_day_approvals_guard ON pos_business_day;
DROP FUNCTION pos_guard_business_day_approvals();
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

CREATE OR REPLACE FUNCTION pos_guard_business_day_riders() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  k record;
BEGIN
  IF OLD.status = 'OPEN' AND NEW.status = 'CLOSED'
     AND (EXISTS (SELECT 1 FROM pos_rider_handover WHERE branch_id = NEW.branch_id AND status = 'OUT')
          OR EXISTS (SELECT 1 FROM pos_rider_slip WHERE branch_id = NEW.branch_id AND change_amount > 0 AND change_settlement_id IS NULL)) THEN
    SELECT confirmed_by, created_tx, handover_count, orders_due, change_count, change_out, out_digest INTO k
      FROM pos_day_riders_carry WHERE business_day_id = NEW.id;
    IF NOT FOUND OR k.created_tx <> pg_current_xact_id() OR k.confirmed_by IS DISTINCT FROM NEW.closed_by
       OR NOT pos_riders_out_matches(NEW.branch_id, k.handover_count, k.orders_due, k.change_count, k.change_out, k.out_digest) THEN
      RAISE EXCEPTION 'A business day with orders or change still out with riders is closed only with a Manager''s confirmation of what carries over (PKQ-43)';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION pos_riders_out_matches(p_branch_id text, p_handovers integer, p_orders_due numeric, p_changes integer, p_change_out numeric,
  p_out_digest text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT (SELECT count(*) FROM pos_rider_handover WHERE branch_id = p_branch_id AND status = 'OUT') = p_handovers
     AND (SELECT COALESCE(sum(amount_due), 0) FROM pos_rider_handover WHERE branch_id = p_branch_id AND status = 'OUT') = p_orders_due
     AND (SELECT count(*) FROM pos_rider_slip WHERE branch_id = p_branch_id AND change_amount > 0 AND change_settlement_id IS NULL) = p_changes
     AND (SELECT COALESCE(sum(change_amount), 0) FROM pos_rider_slip
          WHERE branch_id = p_branch_id AND change_amount > 0 AND change_settlement_id IS NULL) = p_change_out
     AND pos_riders_out_digest(p_branch_id) = p_out_digest
$$;

CREATE OR REPLACE FUNCTION pos_riders_out_digest(p_branch_id text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT md5('H:' || COALESCE((SELECT string_agg(id::text, ',' ORDER BY id) FROM pos_rider_handover
                               WHERE branch_id = p_branch_id AND status = 'OUT'), '')
          || ';C:' || COALESCE((SELECT string_agg(id::text, ',' ORDER BY id) FROM pos_rider_slip
                               WHERE branch_id = p_branch_id AND change_amount > 0 AND change_settlement_id IS NULL), ''))
$$;

DROP TRIGGER pos_rider_slip_pos5_guard ON pos_rider_slip;
DROP FUNCTION pos_guard_rider_slip_pos5();
CREATE OR REPLACE FUNCTION pos_guard_rider_handover() RETURNS trigger LANGUAGE plpgsql AS $$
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
DROP INDEX pos_rider_handover_writeoff_idx;
ALTER TABLE pos_rider_handover
  DROP CONSTRAINT pos_rider_handover_bill,
  ADD CONSTRAINT pos_rider_handover_bill CHECK (CASE WHEN paid_before THEN amount_due = 0 AND subtotal IS NULL AND delivery_charge IS NULL
      AND tax_mode IS NULL AND tax_rate IS NULL AND tax_label IS NULL AND tax_amount IS NULL
    ELSE subtotal IS NOT NULL AND delivery_charge IS NOT NULL AND tax_amount IS NOT NULL
      AND (tax_mode IS NULL) = (tax_rate IS NULL) AND (tax_mode IS NULL) = (tax_label IS NULL)
      AND tax_amount = pos_bill_tax(subtotal + delivery_charge, tax_mode, tax_rate)
      AND amount_due = subtotal + delivery_charge + CASE WHEN tax_mode = 'EXCLUSIVE' THEN tax_amount ELSE 0 END END),
  DROP CONSTRAINT pos_rider_handover_closed,
  DROP CONSTRAINT pos_rider_handover_status_check,
  ADD CONSTRAINT pos_rider_handover_status_check CHECK (status IN ('OUT', 'SETTLED')),
  DROP CONSTRAINT pos_rider_handover_writeoff,
  DROP CONSTRAINT pos_rider_handover_cancellation,
  DROP COLUMN closed_at,
  DROP COLUMN writeoff_id,
  DROP COLUMN cancellation_id,
  DROP COLUMN discount_total,
  DROP COLUMN cancelled_total;

DROP TRIGGER pos_shift_pos5_guard ON pos_shift;
DROP FUNCTION pos_guard_shift_pos5();
DROP TRIGGER pos_credit_request_pos5_guard ON pos_credit_request;
DROP FUNCTION pos_guard_credit_request_pos5();
DROP TRIGGER pos_bill_pos5_guard ON pos_bill;
DROP FUNCTION pos_guard_bill_pos5();

DROP TRIGGER pos_customer_ledger_reversal_guard ON pos_customer_ledger;
DROP FUNCTION pos_guard_customer_ledger_reversal();
ALTER TABLE pos_customer_ledger
  DROP CONSTRAINT pos_customer_ledger_by_kind,
  ADD CONSTRAINT pos_customer_ledger_by_kind CHECK ((kind = 'CHARGE') = (payment_id IS NOT NULL)
    AND (kind = 'COLLECTION') = (collection_id IS NOT NULL) AND (kind = 'OPENING') = (note IS NOT NULL)
    AND (credit_request_id IS NULL OR kind = 'CHARGE')
    AND CASE kind WHEN 'COLLECTION' THEN amount < 0 ELSE amount > 0 END),
  DROP CONSTRAINT pos_customer_ledger_kind_check,
  ADD CONSTRAINT pos_customer_ledger_kind_check CHECK (kind IN ('OPENING', 'CHARGE', 'COLLECTION')),
  DROP CONSTRAINT pos_customer_ledger_refund_part_unique,
  DROP CONSTRAINT pos_customer_ledger_refund_part,
  DROP COLUMN refund_part_id;
DROP TRIGGER pos_cash_entry_refund_guard ON pos_cash_entry;
DROP FUNCTION pos_guard_cash_entry_refund();
DROP INDEX pos_cash_entry_one_refund;
ALTER TABLE pos_cash_entry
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
    ELSE amount > 0 AND reason IS NULL AND request_key IS NULL END),
  DROP CONSTRAINT pos_cash_entry_kind_check,
  ADD CONSTRAINT pos_cash_entry_kind_check CHECK (kind IN ('FLOAT', 'SALE', 'COLLECTION', 'CASH_IN', 'CASH_OUT', 'RIDER_CHANGE', 'RIDER_CHANGE_BACK')),
  DROP CONSTRAINT pos_cash_entry_refund_part,
  DROP COLUMN refund_part_id;

CREATE OR REPLACE FUNCTION pos_check_ticket_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  t record;
  ticket uuid;
BEGIN
  IF TG_TABLE_NAME = 'kds_ticket' THEN
    ticket := NEW.id;
  ELSE
    ticket := NEW.ticket_id;
  END IF;
  SELECT * INTO t FROM kds_ticket WHERE id = ticket;
  IF NOT EXISTS (SELECT 1 FROM pos_order_line WHERE ticket_id = t.id) THEN
    RAISE EXCEPTION 'A ticket needs at least one line';
  END IF;
  IF (t.status = 'NEW') <> EXISTS (SELECT 1 FROM pos_order_line WHERE ticket_id = t.id AND status = 'NEW') THEN
    RAISE EXCEPTION 'Ticket % is % but its lines say otherwise', t.id, t.status;
  END IF;
  RETURN NULL;
END $$;
ALTER TABLE kds_ticket DROP CONSTRAINT kds_ticket_ready,
  ADD CONSTRAINT kds_ticket_ready CHECK ((status = 'READY') = (ready_at IS NOT NULL) AND (ready_at IS NULL) = (ready_by IS NULL)),
  DROP CONSTRAINT kds_ticket_status_check,
  ADD CONSTRAINT kds_ticket_status_check CHECK (status IN ('NEW', 'READY'));
ALTER TABLE pos_order_line DROP CONSTRAINT pos_order_line_ready,
  ADD CONSTRAINT pos_order_line_ready CHECK ((status = 'READY') = (ready_at IS NOT NULL) AND (ready_at IS NULL) = (ready_by IS NULL));
CREATE OR REPLACE FUNCTION pos_guard_order_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  item record;
  size_price numeric(14,2);
  parent record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pos_check_batch_open(NEW.order_id, NEW.batch_no);
    IF NEW.ready_seq <> 0 OR NEW.ready_at IS NOT NULL OR NEW.status IS DISTINCT FROM (CASE WHEN NEW.line_kind = 'DEAL' THEN NULL ELSE 'NEW' END) THEN
      RAISE EXCEPTION 'A ticket line starts NEW (a deal line has no kitchen status)';
    END IF;
    SELECT i.kind, i.active, i.available, i.department_id, d.active AS department_active
      INTO item FROM menu_item i LEFT JOIN pos_department d ON d.id = i.department_id WHERE i.id = NEW.menu_item_id;
    IF NOT item.active OR NOT item.available OR (item.kind = 'ITEM' AND NOT item.department_active) THEN
      RAISE EXCEPTION 'A line needs an active, available menu item of an active department';
    END IF;
    IF item.kind <> (CASE WHEN NEW.line_kind = 'DEAL' THEN 'DEAL' ELSE 'ITEM' END) THEN
      RAISE EXCEPTION 'A % line needs a menu item of kind %', NEW.line_kind, CASE WHEN NEW.line_kind = 'DEAL' THEN 'DEAL' ELSE 'ITEM' END;
    END IF;
    SELECT price INTO size_price FROM menu_item_size WHERE id = NEW.menu_item_size_id AND menu_item_id = NEW.menu_item_id AND active;
    IF size_price IS NULL THEN
      RAISE EXCEPTION 'A line needs an active size of its menu item';
    END IF;
    IF NEW.line_kind <> 'DEAL' AND NEW.department_id IS DISTINCT FROM item.department_id THEN
      RAISE EXCEPTION 'A line goes to its menu item''s department';
    END IF;
    IF NEW.line_kind <> 'DEAL_PART' AND NEW.unit_price <> size_price THEN
      RAISE EXCEPTION 'A line is sold at its size''s menu price';
    END IF;
    IF NEW.line_kind = 'DEAL_PART' THEN
      SELECT p.menu_item_id, p.batch_no INTO parent FROM pos_order_line p WHERE p.id = NEW.parent_line_id;
      IF parent.batch_no IS DISTINCT FROM NEW.batch_no OR NOT EXISTS (
        SELECT 1 FROM menu_deal_part dp JOIN menu_deal_part_option o ON o.deal_part_id = dp.id AND o.active
        WHERE dp.id = NEW.deal_part_id AND dp.active AND dp.deal_item_id = parent.menu_item_id
          AND o.menu_item_size_id = NEW.menu_item_size_id) THEN
        RAISE EXCEPTION 'A deal part line is an active option of an active part of its deal, in the deal line''s batch';
      END IF;
    END IF;
    NEW.created_at := clock_timestamp();
    NEW.updated_at := NEW.created_at;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'ready_seq', 'ready_at', 'ready_by', 'updated_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'ready_seq', 'ready_at', 'ready_by', 'updated_at']) THEN
    RAISE EXCEPTION 'An order line keeps what was sold; only its kitchen status changes';
  END IF;
  IF OLD.line_kind = 'DEAL' THEN
    RAISE EXCEPTION 'A deal line has no kitchen status';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_order WHERE id = NEW.order_id AND kitchen_status = 'DONE') THEN
    RAISE EXCEPTION 'A line of a Done order cannot change';
  END IF;
  IF OLD.status = 'NEW' AND NEW.status = 'READY' THEN
    IF NEW.ready_seq <> OLD.ready_seq + 1 THEN
      RAISE EXCEPTION 'Each Ready raises ready_seq by one';
    END IF;
  ELSIF OLD.status = 'READY' AND NEW.status = 'NEW' THEN
    IF NEW.ready_seq <> OLD.ready_seq THEN
      RAISE EXCEPTION 'Taking a Ready back keeps ready_seq';
    END IF;
  ELSE
    RAISE EXCEPTION 'An order line cannot go from % to %', OLD.status, NEW.status;
  END IF;
  PERFORM pos_check_station_department(NEW.ready_by, OLD.ready_by, NEW.department_id);
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;

ALTER TABLE pos_bill
  DROP CONSTRAINT pos_bill_total,
  DROP CONSTRAINT pos_bill_tax,
  DROP CONSTRAINT pos_bill_net,
  ADD CONSTRAINT pos_bill_tax CHECK (tax_amount = pos_bill_tax(subtotal + delivery_charge - discount_total, tax_mode, tax_rate)),
  ADD CONSTRAINT pos_bill_total CHECK (total = subtotal + delivery_charge - discount_total
    + CASE WHEN tax_mode = 'EXCLUSIVE' THEN tax_amount ELSE 0 END),
  DROP CONSTRAINT pos_bill_discount_total_check,
  ADD CONSTRAINT pos_bill_discount_total_check CHECK (discount_total = 0),
  DROP COLUMN cancelled_total;

DROP TABLE pos_action_request;
DROP TABLE pos_rider_writeoff_line;
DROP TABLE pos_rider_writeoff;
DROP FUNCTION pos_check_rider_writeoff_state();
DROP FUNCTION pos_guard_rider_writeoff_line();
DROP FUNCTION pos_guard_rider_writeoff();
DROP TABLE pos_cancellation_line;
DROP TABLE pos_cancellation;
DROP TABLE pos_discount;
DROP TABLE pos_refund_part;
DROP TABLE pos_refund;
DROP TABLE pos_approval_request;
DROP FUNCTION pos_check_approval_request_state();
DROP FUNCTION pos_check_refund_state();
DROP FUNCTION pos_check_cancellation_state();
DROP FUNCTION pos_guard_refund_part();
DROP FUNCTION pos_guard_refund();
DROP FUNCTION pos_guard_cancellation_line();
DROP FUNCTION pos_guard_cancellation();
DROP FUNCTION pos_guard_discount();
DROP FUNCTION pos_check_approval_link(uuid, uuid, text[], uuid, uuid);
DROP FUNCTION pos_guard_approval_request();
DROP FUNCTION pos_order_fingerprint(uuid);
DROP FUNCTION pos_refund_tax(numeric, numeric, numeric, numeric, numeric);
DROP FUNCTION pos_order_discount_total(uuid);
DROP FUNCTION pos_order_cancelled_total(uuid);
DROP FUNCTION pos_line_cancelled_quantity(uuid);
DROP FUNCTION pos_discount_amount(numeric, text, numeric);
```

Notes for the backend agent:

- The trigger messages are a backstop. The service checks every rule first and answers the codes of 6.12; a trigger message reaching a client is a bug (500), except these, mapped by constraint name or message [technical] (`mapPos5Race`): `pos_discount_one_per_order` / `pos_discount_one_per_line` → `409 DISCOUNT_EXISTS` (re-read the discount); `pos_approval_request_one_pending` → `409 APPROVAL_PENDING` (re-read the request); `pos_cancellation_one_whole` → `409 ORDER_CANCELLED`; `pos_action_request` primary key → read the stored row and replay (6.1); "The order changed since the request" → the STALE path of 7.3 (the service compares the fingerprint itself under the order lock, so this is a backstop); "cannot be more than the cash in the drawer" (a concurrent cash out) → `409 REFUND_EXCEEDS_DRAWER` with the drawer read again; "A refund is made in the OPEN business day" / "A rider write-off is made in the OPEN business day" (the day closing meanwhile) → `409 NO_OPEN_DAY`. Anything else is a 500.
- Stamped by triggers (no grant): `created_tx`, `created_at` (discount, cancellation, refund, write-off, request), `removed_at`, `seen_at`, `decided_at`, `decided_tx`, `closed_at` (hand-over). Read them back with `RETURNING`.
- **Figures after the lock, in statements of their own** (POS-4 build note 10): `pos_order_cancelled_total`, `pos_order_discount_total`, `pos_order_delivery_charge` and `pos_order_fingerprint` are read in a statement **after** the order is locked (a STABLE function inside the locking statement would use the snapshot taken before the wait).
- **Write orders inside one transaction** (the guards depend on them): discount: (request APPROVED →) discount row → audit → live. Cancellation: (refund and its parts first, when paid) → cancellation header → its lines in `line_no` order (a DEAL line before its parts) → line statuses CANCELLED (fully cancelled ticket lines, order not Done) → tickets (CANCELLED when every line is; READY when no line is NEW any more) → the order (READY when no ticket is NEW; DONE with `done_by` = the canceller when the whole order is cancelled and it was not Done) → active discounts of fully cancelled lines REMOVED (order unpaid, never handed over) → the hand-over CANCELLED (whole cancel of an order OUT) → audits → outbox → live. Refund: refund → parts → REFUND cash entries → REVERSAL ledger rows → (cancellation as above with `refund_id`) → audits → live. Write-off: write-off → lines → hand-overs WRITTEN_OFF → outbox resolves → audit → live. Approval: the request APPROVED first (its guard compares the fingerprint before anything changes), then the action's documents naming it.
- The deferred checks (`pos_cancellation_state`, `pos_refund_state`, `pos_approval_request_state`, `pos_rider_writeoff_state`, and POS-2's ticket / order checks) run at COMMIT; a refusal there rolls everything back.
- `writeBill` (POS-3, the only bill writer) takes `cancelledTotal` and `discountTotal` (read after the order lock with the two functions; the rider receipt passes the hand-over's snapshot, which equals them: no discount or line cancel is possible while OUT). `computeBill` gains both (5.1).

### 2.3 Runtime grants — append to `backend/scripts/runtime-grants.sql`

```sql
-- POS-5 (migration 202612160010_pos_discounts_cancels_refunds, docs/engineering/pos-5-contract.md 2.3).
-- Insert the columns the service sets; update only what the guards allow to
-- change. Stamped by triggers (no grant): created_tx, created_at, removed_at,
-- seen_at, decided_at, decided_tx, closed_at. No DELETE or TRUNCATE.
GRANT SELECT ON pos_discount, pos_cancellation, pos_cancellation_line, pos_refund, pos_refund_part, pos_approval_request,
  pos_rider_writeoff, pos_rider_writeoff_line, pos_action_request TO :"runtime_role";
GRANT INSERT (id, branch_id, order_id, line_id, discount_kind, value, base_amount, amount, reason, requested_by, approved_by,
  approval_request_id), UPDATE (status, removed_by, remove_reason) ON pos_discount TO :"runtime_role";
GRANT INSERT (id, branch_id, order_id, scope, reason, requested_by, approved_by, approval_request_id, refund_id, amount)
  ON pos_cancellation TO :"runtime_role";
GRANT INSERT (id, branch_id, cancellation_id, line_id, quantity, amount, stage, ready_seq, ticket_id), UPDATE (seen_by)
  ON pos_cancellation_line TO :"runtime_role";
GRANT INSERT (id, branch_id, refund_number, bill_id, order_id, business_day_id, shift_id, refunded_by, approved_by, approval_request_id,
  amount, tax_amount, reason) ON pos_refund TO :"runtime_role";
GRANT INSERT (id, branch_id, refund_id, part_no, payment_id, method_kind, method_name, amount, reference, customer_id)
  ON pos_refund_part TO :"runtime_role";
GRANT INSERT (id, branch_id, request_number, kind, order_id, bill_id, shift_id, requested_by, action, amount, bill_total_before,
  bill_total_after, basis, reason), UPDATE (status, decided_by, decision_note) ON pos_approval_request TO :"runtime_role";
GRANT INSERT (id, branch_id, writeoff_number, rider_id, business_day_id, written_by, reason, orders_total, change_total)
  ON pos_rider_writeoff TO :"runtime_role";
GRANT INSERT (id, branch_id, writeoff_id, handover_id, slip_id, amount) ON pos_rider_writeoff_line TO :"runtime_role";
GRANT INSERT (branch_id, actor_id, request_key, request_hash, kind, discount_id, cancellation_id, refund_id, writeoff_id, approval_request_id)
  ON pos_action_request TO :"runtime_role";
-- Bills: the discount (POS-3 hook, now lifted) and the value cancelled before payment.
GRANT INSERT (discount_total, cancelled_total) ON pos_bill TO :"runtime_role";
GRANT INSERT (refund_part_id) ON pos_cash_entry TO :"runtime_role";
GRANT INSERT (refund_part_id) ON pos_customer_ledger TO :"runtime_role";
GRANT INSERT (cancelled_total, discount_total), UPDATE (cancellation_id, writeoff_id) ON pos_rider_handover TO :"runtime_role";
```

Without these grants every POS-5 write fails with a permission error. The outbox, notification and `data_change` tables keep their grants.

### 2.4 Lock order and write order (one order everywhere; no deadlock between actions)

**Lock order** (extends POS-4 2.4): **shift → business day → order counter → rider → order → tickets → delivery area (`FOR SHARE`) → rider hand-over → rider slip → bill → approval request → credit request → customer → POS setting (`FOR SHARE`) → document counter.** An action takes only the locks it needs, always in this order; several rows of one kind in id order. Every POS-5 action locks the **order** before reading its figures; a request is locked only after its order; a bill only after its order. Document counters: each POS-5 transaction draws one kind (APPROVAL, REFUND or RIDER_WRITEOFF) [technical].

| Action | Transaction steps (in this order) |
|---|---|
| **Discount** (6.4; direct or request) | (1) advisory lock `pos-action:<branch>:<user>:<key>`, read `pos_action_request`: same hash → replay (the stored result **in its current state**), other hash → `409 IDEMPOTENCY_CONFLICT`; (2) plain reads: the order and the line of the branch (`404 POS_ORDER_NOT_FOUND` / `POS_ORDER_LINE_NOT_FOUND`); (3) lock the order `FOR UPDATE`; in this order: paid → `409 ORDER_ALREADY_PAID`; cancelled whole → `409 ORDER_CANCELLED`; any hand-over → `409 ALREADY_HANDED_OVER`; a PENDING credit request → `409 CREDIT_APPROVAL_PENDING`; a PENDING approval request → `409 APPROVAL_PENDING`; the line a deal part or fully cancelled → `409 LINE_NOT_DISCOUNTABLE`; an ACTIVE discount on the same target → `409 DISCOUNT_EXISTS`; (4) base and amount (statements after the lock, 5.2): base 0 → `409 NOTHING_TO_DISCOUNT`; AMOUNT > base → `409 DISCOUNT_TOO_LARGE`; amount ≠ the body's `expected_amount` → `409 DISCOUNT_CHANGED` (fresh figures); (5a) **direct** (the caller holds `pos.discount.approve`): insert the discount, audit DISCOUNT / APPLY, the retry row; (5b) **request** (only `pos.discount.request`): draw APPROVAL, insert the request (`basis` = the fingerprint read after the lock, `action` = the normalised body), audit APPROVAL_REQUEST / REQUEST, outbox `pos.discount_approval_needed`, the retry row; (6) live: the POS_ORDER row — **last**; COMMIT |
| **Remove a discount** (6.4.1) | (1) plain read of the discount (branch, `404 DISCOUNT_NOT_FOUND`); (2) lock its order; paid → `409 ORDER_ALREADY_PAID`; any hand-over → `409 ALREADY_HANDED_OVER`; a PENDING approval request → `409 APPROVAL_PENDING`; (3) lock the discount; not ACTIVE → `409 DISCOUNT_NOT_ACTIVE` (with it: a repeat after a lost answer shows the outcome); (4) REMOVED (who, reason), audit DISCOUNT / REMOVE; (5) live POS_ORDER; COMMIT |
| **Cancellation** (6.5; direct or request) | (1) idempotency as above (`CANCEL:<order>`); (2) plain reads: order, lines (`404`); (3) the order's hand-over OUT → lock its rider `FOR UPDATE`; (4) lock the order; paid → `409 ORDER_ALREADY_PAID` (with the bill: "Refund the bill instead"); cancelled whole → `409 ORDER_CANCELLED`; PENDING credit / approval request → `409 CREDIT_APPROVAL_PENDING` / `APPROVAL_PENDING`; hand-over OUT and scope LINES → `409 ORDER_WITH_RIDER`; WRITTEN_OFF → `409 ORDER_WRITTEN_OFF`; (5) lock the tickets of the order `FOR UPDATE` in id order; (6) lock the hand-over (OUT) `FOR UPDATE`; (7) validate (5.3): quantity > left → `409 QUANTITY_EXCEEDS_LEFT` (`lines` with what is left); a deal part named alone or a deal partly → `400 VALIDATION_ERROR`; a partial cancel of a discounted line → `409 LINE_HAS_DISCOUNT`; lines that cover everything left → scope ORDER [technical]; amount ≠ `expected_amount` → `409 CANCEL_CHANGED`; (8a) direct (`pos.cancel.approve`): write order of 2.2 notes; audit CANCELLATION / CANCEL (+ POS-2 `pos_order_audit` ORDER / DONE `via: 'CANCEL'` when it closes the order); outbox `pos.rider_overdue_resolved` (outcome CANCELLED) for a cancelled hand-over; (8b) request (`pos.cancel.request`): APPROVAL number, request, audit, outbox `pos.cancel_approval_needed` (nothing reaches the kitchen yet); the retry row; (9) live: POS_ORDER, the KDS_TICKET cards of the changed tickets, POS_RIDER (hand-over cancelled) — **last**; COMMIT |
| **Refund** (6.6; direct or request) | (1) idempotency (`REFUND:<bill>`); (2) plain reads: the bill (`404 POS_BILL_NOT_FOUND`), its payments, the lines to cancel; (3) a cash part: lock the **refunding cashier's** OPEN shift — direct: the caller's; request: the requester's (`409 NO_OPEN_SHIFT`); (4) the OPEN day `FOR SHARE` (`409 NO_OPEN_DAY`); (5) a cancel of an order OUT with a rider (paid before): lock the rider; (6) lock the order; PENDING approval request → `409 APPROVAL_PENDING`; (7) tickets (with a cancel); (8) hand-over (with a cancel); (9) lock the bill `FOR UPDATE`; refunded so far; Σ parts > what is left → `409 REFUND_EXCEEDS_BILL` (`refundable`); a part above what is left of its payment → `409 REFUND_PART_EXCEEDS_PAYMENT` (`payment_id`, `left`); what is left ≠ the body's `expected_refundable` → `409 REFUNDABLE_CHANGED`; cash parts > the drawer → `409 REFUND_EXCEEDS_DRAWER` (`expected_cash`); a cancel: the checks of the cancellation (7); (10) credit parts: lock the customer; (11a) direct (`pos.refund.approve`): draw REFUND; refund, parts, REFUND entries, REVERSAL rows; the cancellation with `refund_id`; audits REFUND / REFUND (+ CANCELLATION / CANCEL); (11b) request (`pos.refund.request`): APPROVAL number, request with `shift_id` (a cash part), audit, outbox `pos.refund_approval_needed`; the retry row; (12) live — **last**; COMMIT |
| **Decision APPROVE** (6.7) | (1) plain read of the request (branch, `404 APPROVAL_REQUEST_NOT_FOUND`); the caller holds the kind's approve code (`403`) and is not the requester (`403 OWN_APPROVAL_REQUEST`); (2) REFUND with a cash part: lock the request's shift; (3) REFUND: the OPEN day `FOR SHARE`; (4) a cancel of an order OUT: lock the rider; (5) lock the order; (6) tickets; (7) hand-over; (8) REFUND: lock the bill; (9) lock the request; not PENDING → `409 ALREADY_DECIDED` (P1a "already handled", with the request); (10) fingerprint now ≠ `basis` → the request becomes **STALE** (decided by the approver), audit APPROVAL_REQUEST / STALE, outbox resolve (STALE), live POS_ORDER, **COMMIT**, answer `409 APPROVAL_STALE` (7.3); (11) re-check the action exactly as the direct route does, as the requester (the refunding cashier = the requester; his shift and drawer) — any refusal answers its code and leaves the request PENDING; (12) the request → APPROVED; the documents with `approval_request_id`, `requested_by` = the requester, `approved_by` = the approver; audits APPROVAL_REQUEST / APPROVE + the document's; outbox resolve (APPROVED); live — **last**; COMMIT; after the answer the P1a `notification_action` row |
| **Decision REJECT / withdraw** | (1); (5) lock the order; (9) lock the request; not PENDING → `409 ALREADY_DECIDED`; → REJECTED (approver, note) / WITHDRAWN (only the requester, `404` for anyone else); audit; outbox resolve; live POS_ORDER; COMMIT |
| **"Seen"** (6.8) | lock the ticket `FOR UPDATE` (POS-2 order: ticket); the caller's department (a STATION: its own department, else `404`); every unseen cancellation line of the ticket's lines gets `seen_by`; `kds_ticket_audit` CANCEL_SEEN with the line ids; live KDS_TICKET; nothing unseen → `200`, nothing written |
| **Rider write-off** (6.9) | (1) idempotency (`WRITEOFF:<rider>`); (2) plain reads (`404`); (3) the OPEN day `FOR SHARE` (`409 NO_OPEN_DAY`); (4) the rider `FOR UPDATE`; (5) the hand-overs' orders `FOR UPDATE` in id order; (6) the hand-overs `FOR UPDATE`: this rider (`409 HANDOVER_OTHER_RIDER`), OUT (`409 HANDOVER_NOT_OUT`); (7) the slips `FOR UPDATE`: this rider, change not back and not written off (`409 CHANGE_NOT_OUT`); totals ≠ `expected_total` → `409 RIDER_TOTAL_CHANGED`; (8) draw RIDER_WRITEOFF; write-off, lines, hand-overs WRITTEN_OFF; outbox `pos.rider_overdue_resolved` (outcome WRITTEN_OFF) per hand-over; audit RIDER_WRITEOFF / WRITE_OFF; (9) live: POS_ORDER rows, POS_RIDER row — **last**; COMMIT |
| **Pay later / Pay & Send / credit request / hand-over / delivery-charge change** (POS-3, POS-4, extended) | after locking the order: a PENDING approval request → `409 APPROVAL_PENDING` (with the request; not for the delivery-charge change, which only makes the request stale, O-10); cancelled whole → `409 ORDER_CANCELLED`; written off → `409 ORDER_WRITTEN_OFF` (the charge change: service check only [technical]); the bill and the hand-over snapshot take `cancelled_total` and `discount_total` read after the lock |
| **Day close** (POS-4 6.10, extended) | lock the day; blockers in the order of 6.10; a PENDING approval request anywhere in the branch → `409 DAY_HAS_PENDING_APPROVALS`; on success also outbox `pos.day_closed` |

### 2.5 Indexes and expected sizes

Expected [technical estimate]: ≤ 1 500 orders a day; ≤ 300 discounts, ≤ 200 cancellations (≤ 600 lines), ≤ 50 refunds, ≤ 100 approval requests, ≤ 5 write-offs a day. Indexes in the migration: discounts by order and one ACTIVE per order / per line (partial unique); cancellations by order, one whole per order (partial unique), by refund; cancellation lines by line (what is left of a line, the item report) and **unseen by ticket** (partial: the department board); refunds by bill (what is left of a bill), by day (report), by shift (shift figures); refund parts by payment; requests: one PENDING per order (partial unique), PENDING by branch (approver list, day close), by order, by shift (PENDING: shift close), list by branch and time; write-offs by day and rider, lines by write-off; hand-overs by write-off (partial). The report reads every table by `business_day_id` or by order of the day through existing indexes (`pos_order_board_idx`, `pos_bill_day_idx`, `pos_order_line_order_idx`, `pos_cash_entry_shift_idx`, …).

### 2.6 What was run on PostgreSQL (2026-12-13)

Throwaway databases `pos5arch_base` (the 31 repo migrations), `pos5arch_t` (scenario), `pos5arch_r` (races), `pos5arch_s` (speed), `pos5arch_u` (upgrade), `pos5arch_a` (Down / Up); the runtime role `pos5arch_rt` with `scripts/runtime-grants.sql` + 2.3; an owner fixture (Owner, Manager Ahmed, Cashiers Ali and Bilal, departments Pizza and Grill, Pizza 850 / Burger 500 / Drink 100, deal Combo 1 200 = 1 Pizza + 2 Drinks, Cash / Card / Credit / JazzCash, customer Ali Traders, area Gulberg 150 / 45 min, rider Imran) and helper functions run **as the runtime role** that write what the service writes (order + tickets + lines, Ready, Done, POS-3 bill / payment / SALE / CHARGE / `paid_at` with the POS-5 figures, discount, cancellation with its line / ticket / order statuses, refund with parts / REFUND / REVERSAL, approval request and decision, POS-4 hand-over with its snapshot and change, write-off, day close with the carry row). All dropped afterwards.

- **Happy path (runtime role).** Day; shifts POS 1 (Ali, 5 000) and POS 2 (Bilal, 2 000). **T1** = 2 Pizza 1 700 + Burger 500 + Combo 1 200 = **3 400**. Ali asks 10 % (request AR-1, 340): pay refused while it waits; Ahmed approves → discount 340. Ahmed cancels 1 of the 2 pizzas directly (BEFORE_READY, the line stays NEW with 1 left): cancelled 850, the 10 % order discount **goes down to 255** (10 % of 2 550). The burger Ready, then cancelled: line CANCELLED, stage **AFTER_READY**, `ready_seq` 1 (wastage; POS-6 hook). The combo cancelled with its three part lines: the Grill ticket (burger + drinks) **CANCELLED**, the Pizza ticket still NEW; net items 850, discount **85**; four cancellation lines unseen on the screens; "Seen" once. **Bill T1: subtotal 3 400 / cancelled 2 550 / discount 85 / total 765**, paid cash. Refund 300 asked by Ali from his shift (AR-2): his shift close refused while it waits; approved → REFUND 1 with the whole cancellation of what was left (the kitchen sees it); the bill row unchanged (765, reprint 0); **POS 1 drawer 5 000 + 765 − 300 = 5 465**. The second refund of 466 refused ("more than what is left (465.00)"), of 465 approved → refunded in full. **T2** pizza on credit to Ali Traders, refunded by Ahmed to the ledger without a shift (REVERSAL −850): balance **0.00**. **T3** burger at POS 2; a cash out leaves 100 in the drawer: a refund of 400 refused ("… drawer (100.00)"), of 100 accepted. **Tax on** (exclusive 16 %, nobody out): **T4** = Pizza + Burger 1 350, line discount 100 on the burger, order discount 10 % on 1 250 = 125: **bill discount 225, tax 180.00, total 1 305.00** (discount before tax); refund 500 → tax share **68.97**; refund of the rest 805 → tax share **111.03** (the rest of 180); tax off. **T5** whole cancellation before Ready: order DONE, every ticket CANCELLED; pay and discount refused. **T6** Done and unpaid (customer left): whole cancel, stage **AFTER_DONE**, no ticket. **T7**: a cancel request; items added → approval refused **stale**, marked STALE by the approver; asked again; withdrawn by the requester; paid 950. **D1** delivery Pizza + 150 with discount 50 before hand-over → hand-over **950** (snapshot discount 50) with change 500; discount and line cancel then refused; customer refused → whole cancel: hand-over **CANCELLED**, Imran owes only the change. **D2** Burger + 150 handed over; Ahmed writes off D2 and slip 1's change: hand-over WRITTEN_OFF, `pos_riders_out_matches('b', 0, 0, 0, 0, …)` true, digest = the empty digest; paying D2, receiving the written-off change and cancelling D2 refused. **T8** discount 100: a bill without it refused, paid 750. **T9** with a waiting request: the day close refused; rejected; an ordinary unpaid order still refuses the close; T9 cancelled whole → **the day closes** with cancelled orders and an order written off with its rider unpaid; a refund and a write-off after the close refused (no OPEN day). Numbers: BILL 7, APPROVAL 6, REFUND 6, RIDER_WRITEOFF 1, each contiguous. A further check (`pos5arch_s`): a POS-4 rider receipt of a delivery order discounted by 50 before hand-over writes its bill **850 / discount 50 / delivery 150 / total 950** = the slip.
- **84 refusals and 59 controls**, each refused for the intended reason (message, CHECK, unique index, missing grant or trigger checked one by one), 28 value checks: requests (payment while waiting, a second waiting request, self-approval, APPROVED without its document (deferred), a direct discount while a request waits, STALE while not stale, decided twice, withdrawn by another, a wrong basis, inserted APPROVED by the runtime (no grant) and by the owner (guard), a refund request naming another cashier's shift or no bill, a credit request while an approval waits, a stale approval after items were added); discounts (on a paid order, AMOUNT above its base, PERCENT above 100, on a deal part, a wrong base, a wrong amount, a 2-character reason, naming an unapproved or a CANCEL request, approver = requester, a second one per line / per order, after hand-over, on a cancelled order, the runtime changing an amount, the owner changing a reason, removed twice, deleted); cancellations (more than is left, a deal partly, a deal part alone, a discounted line partly, a wrong value / stage / ticket, without lines, LINES cancelling everything, a fully cancelled line left NEW, CANCELLED without a cancellation, ORDER on an order not Done, the order left IN_KITCHEN with no NEW ticket, a ticket CANCELLED with a live line, a second whole cancellation, a paid order without a refund, lines of an order OUT, a whole cancel leaving the hand-over OUT, a hand-over CANCELLED without one, an order written off); refunds (above what is left, a credit part without its REVERSAL, a cash part of a credit payment, cash without a shift, another cashier's shift, another bill's payment, a wrong tax share, parts ≠ amount, a cash part without its REFUND entry, a REFUND entry of another amount, above the drawer, the runtime updating and the owner deleting a refund, in a closed day); write-offs (a wrong amount, a cancelled hand-over, no lines, its hand-over left OUT, a hand-over WRITTEN_OFF without one, change written off then received back, in a closed day); bills (without the order's discount, a total ignoring it, for a cancelled order, for an order written off); hand-over (a snapshot without the discount); shift close and day close while a request waits; "Seen" twice and the runtime writing `seen_at`.
- **Races, two real sessions** (A holds its transaction 2 s, B starts 0.5 s later; B waited ≈ 1.5 s in each): **r1** two approvers approve one request → B refused ("never changes"), one discount; **r2** a discount while the order is being paid → refused ("paid bill never changes"); **r2b** a payment while a discount is being given → waits and **the bill takes the discount** (50 / 800); **r3** two full refunds of one bill → B refused ("… left of the bill (0.00)"), refunded once; **r4** a discount while the order is handed to a rider → refused; **r5** two cancellations of the same last pizza → B refused ("… (0)"), one cancellation line; **r6** a cash out of 500 while a cash refund of 600 empties a 700 drawer → B refused ("drawer (100.00)"); **r7** a credit request while an approval request is made → refused; **r8** a whole cancel while the rider's order is written off → refused, **r8b** the other way → refused; **r9** withdraw while the approver approves → refused; **r10** two screens press "Seen" → one; **r11** an approval while items are added → **stale**; **r12** a refund while the day is closed (with the riders' carry confirmation) → refused ("OPEN business day").
- **Upgrade:** a POS-4 database (`pos5arch_u`) with a paid takeaway taxed 16 % (bill 850 + 136 = 986) and a delivery order OUT with Imran (1 160) and change 200; Up applied: the bill reads cancelled 0 / discount 0 / total 986, the hand-over OUT 1 160 with cancelled / discount 0, the POS-5 functions answer 0 for the old orders, `pos_riders_out_matches('b', 1, 1160, 1, 200, digest)` still true, no constraint left NOT VALID.
- **Down / Up:** on a database without POS-5 data, Down restores a schema **identical** to the one before Up (`pg_dump -s -x`, ignoring the `\restrict` lines; this covers the eight re-created functions and every replaced CHECK) and the same **97** `role_permission` rows (**108** with POS-5); Up applies again. Down refuses (and changes nothing) on the scenario database ("discounts, cancellations, refunds, approval requests or write-offs exist") and with only a per-user override of `pos.report.view` ("per-user overrides of POS-5 permissions exist").
- **Speed (database part, one session, localhost; `pos5arch_s` with 3 days × 1 500 orders = 4 500 orders, 11 700 lines, 450 discounts, 360 cancellations, 75 refunds, 225 hand-overs):** the report statements of 9.3 for one closed day of 1 500 orders (1 475 bills, 1 480 sold, 20 cancelled whole) take **≈ 50 ms in total** (R1 sales 15.4 ms, R4a items 13.4 ms, every other statement ≤ 5 ms); the sales total equals Σ bills + the unpaid hand-overs (2 903 500 + 11 750 = 2 915 250). Writes (40 runs each, through the helpers, with the 4 500 orders present): request (fingerprint) p50 4.7 / p95 7.7 ms; approve + discount p50 6.1 / p95 13.8 ms; cancel one pizza p50 18.8 / p95 34.6 ms; cancel a deal (3 lines, 2 tickets) p50 18.8 / p95 30.8 ms; pay with discount and cancellations p50 9.3 / p95 15.1 ms; cash refund p50 4.0 / p95 7.2 ms.

---

## 3. Rules and where each is enforced

| # | Rule | Source | API (clean error) | Database backstop |
|---|---|---|---|---|
| 3.1 | A Manager / Owner (holder of the action's approve code) discounts, cancels or refunds **directly**, with a reason, recorded | **PKQ-10** CONFIRMED; codes DEFAULT | `403` without a code; `400` (reason) | reason CHECKs; `approved_by` / `approval_request_id` both empty = direct |
| 3.2 | A Cashier **always asks**: the request goes to the approvers; nothing changes until approved | **PKQ-10** CONFIRMED; R-70 | `202` with the request | the documents' approval link (`pos_check_approval_link`) |
| 3.3 | **Nobody approves his own request**; nobody but the requester withdraws it | **PKQ-10** CONFIRMED; R-73, ADR-0005 | `403 OWN_APPROVAL_REQUEST`; `404` (withdraw by another) | `pos_approval_request_decision` CHECK; documents: `approved_by <> requested_by` |
| 3.4 | An approval carries out exactly what was asked, only while the order is as it was when asked; otherwise the request is STALE and asked again | R-71; POS-3 M-1 lesson; DEFAULT | `409 APPROVAL_STALE` | request guard (fingerprint both ways); deferred `pos_approval_request_state` (one document) |
| 3.5 | One waiting request per order (incl. a credit request); while it waits: no payment, hand-over, other request or direct action on that order; the day does not close; the requester's shift does not close (refund with cash) | plan acceptance 1, 7; DEFAULT | `409 APPROVAL_PENDING`, `CREDIT_APPROVAL_PENDING`, `DAY_HAS_PENDING_APPROVALS`, `SHIFT_HAS_PENDING_REFUND` | unique `pos_approval_request_one_pending`; `pos_bill_pos5_guard`, hand-over guard, `pos_credit_request_pos5_guard`, `pos_check_approval_link`, `pos_business_day_approvals_guard`, `pos_shift_pos5_guard` |
| 3.6 | A discount is AMOUNT or PERCENT (≤ 100 %), on one ITEM / DEAL line or the whole order (items after cancellations and line discounts, never the delivery charge), **before payment only**; one per line, one per order; the money fixed when given; an order discount only goes down afterwards | R-70, POS-33; DEFAULT | `409 ORDER_ALREADY_PAID`, `DISCOUNT_EXISTS`, `DISCOUNT_TOO_LARGE`, `NOTHING_TO_DISCOUNT`, `LINE_NOT_DISCOUNTABLE`, `DISCOUNT_CHANGED`, `ALREADY_HANDED_OVER` | discount guard + CHECKs (`pos_discount_value`, `pos_discount_money`), unique indexes; `pos_order_discount_total` |
| 3.7 | Discount before tax; the bill = items − cancelled + delivery − discount (+ tax when exclusive) | PKQ-07; DEFAULT | `409 BILL_TOTAL_CHANGED` (POS-3) | `pos_bill_tax`, `pos_bill_total`, `pos_bill_net`; `pos_bill_pos5_guard` (figures = the order's now) |
| 3.8 | A cancellation takes a quantity of an item line, a whole deal with its parts, or the whole order; never more than is left; a discounted line only whole; recorded with its kitchen stage; nothing is deleted | R-37, R-70, R-74, POS-31; DEFAULT | `409 QUANTITY_EXCEEDS_LEFT`, `LINE_HAS_DISCOUNT`, `CANCEL_CHANGED`; `400` | cancellation guards, deferred `pos_cancellation_state` |
| 3.9 | The department screen shows a cancel of an order not Done (struck, quantity reduced, alert) until "Seen"; a ticket whose lines are all cancelled is CANCELLED | POS-31, plan acceptance 3; POS-2 12.3 | `POST /api/kds/tickets/:id/ack-cancel` | re-created line guard and ticket check; `pos_cancellation_line_seen` |
| 3.10 | Food cancelled after Ready (or after hand-over) is wastage with its reason; POS-5 writes no stock; POS-6 reverses its deduction | R-74, PKQ-21, R-88 | — | `stage`, `ready_seq` |
| 3.11 | A paid bill never changes; after payment money goes back only by a **refund** document linked to the bill and to each payment part it reverses, by the same method; Σ refunds ≤ bill; a paid order is cancelled only with a refund | PKQ-27, R-46, POS-29, POS-32, plan acceptance 4 | `409 REFUND_EXCEEDS_BILL`, `REFUND_PART_EXCEEDS_PAYMENT`, `REFUNDABLE_CHANGED`, `ORDER_ALREADY_PAID` (cancel) | POS-3 bill guard (unchanged), refund / part guards, deferred `pos_refund_state`, cancellation guard |
| 3.12 | Cash is refunded out of the **refunding cashier's own open shift**, never more than the drawer; credit goes back to the customer's ledger (REVERSAL; an advance if he had paid); card / online recorded with a reference | task; R-47 (REVERSAL); DEFAULT | `409 NO_OPEN_SHIFT`, `REFUND_EXCEEDS_DRAWER` | refund guard (shift), `pos_cash_entry_refund_guard` (drawer), `pos_customer_ledger_reversal_guard`, deferred refund check |
| 3.13 | A refund carries its share of the bill's tax; the refunds' tax never exceeds the bill's | PKQ-07; DEFAULT | — | `pos_refund_tax` in the refund guard |
| 3.14 | An order out with a rider is cancelled only as a whole; its hand-over becomes CANCELLED and leaves his outstanding | plan acceptance 5; POS-4 1.2 hook | `409 ORDER_WITH_RIDER` | cancellation guard, re-created hand-over guard, deferred cancellation check |
| 3.15 | What a rider never brought back (OUT orders, change) is written off only by a Manager / Owner, with a reason, recorded; the order stays sold and unpaid; the shortfall shows in the report | **POS-4 O-21**; who / how DEFAULT | `403` without `pos.rider.writeoff`; `409 HANDOVER_NOT_OUT`, `CHANGE_NOT_OUT`, `RIDER_TOTAL_CHANGED` | write-off guards, deferred `pos_rider_writeoff_state`, `pos_rider_slip_pos5_guard`, re-created POS-4 functions |
| 3.16 | The day closes while orders are cancelled whole or written off with their rider unpaid; not while a request waits | R-75; DEFAULT | `409 DAY_HAS_PENDING_APPROVALS` | re-created `pos_guard_business_day`, `pos_business_day_approvals_guard` |
| 3.17 | Sales of a day are counted by the **order's** day; cash by the **bill's** (and refund's) day | **POS-4 O-22** decided here (Master) | 9 | — (report SQL) |
| 3.18 | Retried saves happen once (discount, cancellation, refund, write-off) | C.0.5 | `Idempotency-Key` | `pos_action_request` |
| 3.19 | No money on a department screen; the approver's in-app payload carries the figures, titles and bodies never | R-24, R-112; C.0.4 privacy | 10, 11 | KDS shape without prices |

---

## 4. Roles and permissions

### 4.1 Codes (new)

| Code | Group | Label (catalog text) | Requires | Starting roles |
|---|---|---|---|---|
| `pos.discount.request` | POS approvals | Ask for a discount on an unpaid order (an Owner or Manager approves) | `pos.order.view` | Owner, Manager, **Cashier** (PKQ-10: a Cashier always asks) |
| `pos.discount.approve` | POS approvals | Give a discount directly (with a reason) and approve or reject discount requests | `pos.order.view` | Owner, Manager (**PKQ-10 CONFIRMED**) |
| `pos.cancel.request` | POS approvals | Ask to cancel items or a whole order (an Owner or Manager approves) | `pos.order.view` | Owner, Manager, **Cashier** |
| `pos.cancel.approve` | POS approvals | Cancel items or orders directly (with a reason) and approve or reject cancel requests | `pos.order.view` | Owner, Manager (**PKQ-10 CONFIRMED**) |
| `pos.refund.request` | POS approvals | Ask to refund a paid bill (cash from my own shift; an Owner or Manager approves) | `pos.order.view` | Owner, Manager, **Cashier** (DEFAULT, O-1) |
| `pos.refund.approve` | POS approvals | Refund a paid bill directly (with a reason; cash from my own shift) and approve or reject refund requests | `pos.order.view` | Owner, Manager (DEFAULT, O-1) |
| `pos.rider.writeoff` | Riders and delivery | Write off what a rider never brought back (orders and change), with a reason | `pos.rider.view` | Owner, Manager (**O-21**: "Manager / Owner only") |
| `pos.report.view` | POS reports | See and print the day-close report (sales, payments and cash, discounts / cancels / refunds, items, outstanding) | `pos.order.view` | Owner, Manager (R-75 DEFAULT: a Cashier closes the day without seeing the report) |

- Manager starts with every new code (ADR-0015); Store Keeper, Kitchen and Station with none; a STATION can never hold any (only `kds.*`). An Owner holds every code (ADR-0015). "Seen" on the department screen uses the existing `kds.ticket.ready` (a STATION holds it; a person with it too) [technical].
- **Who decides direct or request** [DEFAULT, PKQ-10]: a holder of the approve code of that action acts directly; a holder of only the request code asks. A Manager whose approve code an Owner blocked on the matrix therefore asks like a Cashier.
- `APPROVER_CODES` += `pos.discount.approve`, `pos.cancel.approve`, `pos.refund.approve` (approval-phone eligibility and the lock-screen acknowledgement, POS-3 MINOR-4 / MINOR-B); `canApproveFromLockScreen` stays requisition-only (no money decision from a locked phone).
- Registered in `backend/src/identity/domain/permissions.ts`: the `REQUIRES` rows; catalog groups "POS approvals" (after "Customers and credit") and "POS reports" (after "Riders and delivery"), `pos.rider.writeoff` at the end of "Riders and delivery"; `CASHIER_STARTING_CODES` += the three request codes. Seed: 2.2 part 15. Tests: `tests/unit/permissions.test.ts` (Manager seed = `GRANTABLE_CODES`; Cashier seed = starting codes), `frontend/src/test/permissions.ts`. Regenerate `docs/reference/PERMISSIONS.md`, `ERROR-CODES.md`, `DATABASE.md`.

### 4.2 Who may do what (one table for QA)

| Action | Permission (+ rule) |
|---|---|
| discount: give directly / ask | `pos.discount.approve` / `pos.discount.request` |
| remove a discount (raises the bill) | `pos.discount.request` **or** `pos.discount.approve` [DEFAULT] |
| cancel items or an order: directly / ask | `pos.cancel.approve` / `pos.cancel.request` |
| refund a paid bill: directly / ask | `pos.refund.approve` / `pos.refund.request`; a cash part: the refunding cashier's own OPEN shift (direct: the caller's; request: the requester's) |
| approve or reject a request | the approve code of its kind; never his own |
| withdraw a request | its requester |
| see the request list | an approve code: every request of its kinds; a request code: his own |
| "Seen" on a department screen | `kds.ticket.ready` (a STATION: its own department) |
| write off a rider's orders / change | `pos.rider.writeoff` |
| day-close report, print, CSV | `pos.report.view` |
| close the day | POS-2 / POS-4 unchanged (`pos.day.manage`; riders out: `pos.day.close.override`) |

---

## 5. Money rules

### 5.1 The bill (POS-3 5.1, POS-4 5.1, extended)

- **Subtotal** = `items_total` (Σ lines as sent; POS-2 meaning, unchanged). **Cancelled** = `pos_order_cancelled_total(order)` = Σ amounts of the order's cancellation lines not written with a refund (5.3). **Delivery charge** = `pos_order_delivery_charge(order)` (POS-4). **Discount** = `pos_order_discount_total(order)` (5.2). **Base** = subtotal − cancelled + delivery − discount. **Tax** = `pos_bill_tax(base, mode, rate)` (POS-3 algorithm unchanged, on the smaller base: **discount before tax**). **Total** = base + tax when EXCLUSIVE, else base. `bill-math.ts` `computeBill(subtotal, tax, deliveryCharge = '0.00', cancelled = '0.00', discount = '0.00')`; the browser's `money.ts` the same.
- **Vectors** (unit tests backend and frontend; the database CHECKs): 3 400 − 2 550 cancelled − 85 discount, no tax → **765.00**; 1 350 − 225 discount EXCL 16 → tax **180.00**, total **1 305.00**; 850 + 150 delivery − 50 discount, no tax → **950.00**; 1 350 − 225 INCL 16 → tax 155.17 (1 125 − 969.83), total 1 125.00; 850 + 150 − 50 EXCL 16 → tax 152.00, total 1 102.00; the POS-3 and POS-4 vectors unchanged with cancelled = discount = 0.
- A bill row stores `cancelled_total` and `discount_total` of the moment it is paid and never changes; later cancellations or refunds never touch it.
- `expected_bill_total` (Pay & Send, pay later, credit request) includes cancellations and discounts. `BILL_TOTAL_CHANGED` (POS-3) gains `cancelled_total` and `discount_total`.

### 5.2 Discounts

- **Target:** one ITEM line (base = (unit price + add-ons) × the quantity left), one DEAL line (base = its line total; the deal must not be cancelled) — never a deal part — or the **order** (base = items − cancelled − the counted line discounts; the delivery charge is never discounted: lower it with the PKQ-41 charge change) [DEFAULT].
- **Kind:** AMOUNT (0.01 … base) or PERCENT (0.01 … 100.00); `amount` = `pos_discount_amount(base, kind, value)`: PERCENT = base × value / 100, half up to the paisa (POS-3's exclusive-tax formula; 10 % of 2 550.00 = 255.00, 7.5 % of 999.99 = 75.00); AMOUNT = the value. 100 % is a complimentary line or order (POS-33).
- **Fixed when given:** `base_amount` and `amount` are stored (the approver saw them). Afterwards an **order** discount counts as min(its amount, its percent of the base now (PERCENT), the base now) — it only goes down when lines are cancelled, never up when items are added [DEFAULT]; a **line** discount counts fully while its line is not fully cancelled (a discounted line is cancelled only whole, and its discount is then REMOVED by the cancellation).
- **When:** the order unpaid, not cancelled, never handed to a rider (the rider collects the slip's amount), no credit request and no other request waiting. One ACTIVE per line and one per order; to change it: remove (raises the bill; no approval [DEFAULT]) and give a new one.
- **Reason** 3 … 200 characters (POS-3 free-text rules), required, quick chips on screen ("Regular customer", "Complaint", "Staff meal", "Owner's guest") [DEFAULT texts].
- **Pay & Send / Send with a discount** [DEFAULT]: a holder of `pos.discount.approve` may add `discount: { kind, value, reason, expected_amount }` (order level only) to `CreateOrderBody`; it is written right after the order insert, before Pay & Send's bill, in the same transaction (as POS-4's `delivery_charge_change`). A Cashier's discount needs the order to exist: Send → ask → pay after the approval.

### 5.3 Cancellations

- **What:** a quantity of an ITEM line (1 … what is left); a DEAL line whole with all its parts (O-7); the **whole order** (everything left; the order is closed: Done if it was not, `payment_state` CANCELLED). Selected lines that cover everything left become a whole cancellation [technical].
- **Value:** ITEM (unit price + add-ons) × quantity; DEAL its line total; a deal part 0. The bill takes Σ values of the cancellations before payment (5.1).
- **Stage** (recorded per line, R-74): **BEFORE_READY** (the line NEW, order not Done: not made; no wastage), **AFTER_READY** (the line READY, or for a deal one of its parts READY: made → **wastage**), **AFTER_DONE** (the order Done: handed over → **wastage**). The reason is the cancellation's reason. The report lists wastage value and lines (9.2 section 3).
- **Kitchen:** for an order not Done, every cancelled line carries its ticket and needs **"Seen"**: the department screen draws the line struck through (or "2 → 1"), plays the cancel sound, shows a red "CANCELLED" band until "Seen"; a line fully cancelled becomes CANCELLED; a ticket whose lines are all cancelled becomes CANCELLED and stays on the board until "Seen", then leaves; a ticket whose remaining lines are all Ready becomes READY; an order whose remaining tickets are all Ready becomes READY. For a Done order nothing reaches the kitchen.
- **POS-6 hook (R-88):** a deduction belongs to (line, `ready_seq`); POS-6 deducts the line's quantity left at Ready and, for each AFTER_READY / AFTER_DONE cancellation line, calls Inventory's reverse once with its quantity (idempotent per cancellation line id). BEFORE_READY lines call nothing. Food thrown away then shows in the department's count difference (R-86), explained by this record.
- **Paid orders:** cancelled only through a **refund** (5.4) that names the lines (or the whole order) — the kitchen is told the same way when the order is not Done.
- **Orders with a rider:** OUT → only a whole cancellation (customer refused, rider brought it back); the hand-over becomes CANCELLED, the rider's outstanding drops by its amount; a paid-before order OUT is cancelled through a refund of its bill. The "rider late" alert is resolved (outcome CANCELLED).

### 5.4 Refunds of paid bills

- **Document:** REFUND n (per branch, from 1, no gap), in the **OPEN day**, linked to the bill and order; amount 0.01 … what is left of the bill (bill total − earlier refunds); a reason; optionally the lines (or the whole order) that came back (a cancellation written with it, 5.3). A bill refunded in full reads **"REFUNDED"** everywhere ("void" = refunded in full; the bill row is unchanged, PKQ-27).
- **Parts:** one per payment part reversed, by **the same method** (a card payment is not refunded in cash, O-2), never more than that part less its earlier refunds. The screen proposes the split: credit first, then card / online, then cash, up to each part [DEFAULT]; the cashier may change it within the limits.
- **Cash:** out of the **refunding cashier's own OPEN shift** (a REFUND cash entry), never more than the drawer (`409 REFUND_EXCEEDS_DRAWER` with the drawer). Direct by a Manager: his own open shift (without one he cannot refund cash: he asks the cashier to request it, or refunds by card / credit); by request: the requester's shift, named in the request (it cannot close while the request waits); the approval writes the money into that shift (the cash leaves that drawer). Any day's bill may be refunded today (O-3): the refund falls in today's shift and report.
- **Credit:** a REVERSAL entry (negative) in the customer's ledger, for the credit part's customer; if he has paid meanwhile, his balance goes below zero = an **advance** (it is his money), also for a customer no longer credit-allowed [DEFAULT, O-4]. The receipt and the customer's ledger show "Refund 12 · bill 1201".
- **Card / online:** paid back outside the system (terminal reversal, JazzCash transfer); recorded with an optional reference ("JazzCash 7788") [DEFAULT].
- **Tax share** (PKQ-07): `tax_amount` = the refund's amount × bill tax / bill total, half up to the paisa; the refund that completes the bill takes the rest of the bill's tax (vectors: 500 of 1 305 with tax 180 → 68.97; then 805 → 111.03). Tax collected (report) = Σ bill tax − Σ refund tax.

### 5.5 Rider write-off (POS-4 O-21)

- **Who:** `pos.rider.writeoff` (Owner, Manager), with a reason (3 … 200), in the OPEN day. **What:** any of the rider's OUT hand-overs (of any day, carried ones included) and any of his slips whose change is not back.
- **Effect:** each hand-over → WRITTEN_OFF (its "rider late" alert resolved WRITTEN_OFF); its order stays **sold and unpaid** (counted in its own day's sales, `payment_state` WRITTEN_OFF, never paid later: `409 ORDER_WRITTEN_OFF`); the change stays out of the giver's drawer (it already left it, POS-4); the rider's outstanding drops; the **shortfall** = orders written off + change written off, listed in the write-off day's report (section 3) and the rider's history. No cash entry.
- **Customer refused, rider returned the food:** not a write-off: a whole **cancellation** of the order (5.3), available on the rider's list to the Cashier (as a request) and to the Manager (directly).
- **Money he brings later** (after a write-off): recorded as a cash in with a reason by the cashier (POS-3) [DEFAULT, O-5]; the write-off stays.

### 5.6 The cashier's account (POS-3 5.3, POS-4 5.5, extended)

Expected cash = FLOAT + SALE + COLLECTION + CASH_IN − CASH_OUT − RIDER_CHANGE + RIDER_CHANGE_BACK − **REFUND** (the sum of the entries, unchanged rule). `ShiftFigures` gains `cash_refunds` (positive sum) and `refunds_by_method` (`{ method_name, kind, amount, count }[]`, the refunds written in the shift); `CashEntry` kind + `REFUND` with `refund_number`; `ShiftSummary` gains `cash_refund_total` (shown on "Not reviewed" rows beside `cash_out_total`) [DEFAULT].

### 5.7 Which day counts what (POS-4 O-22, decided)

- **Sales** (report section 1, items in section 4) are counted in the **order's** business day (`pos_order.business_day_id`), whenever and wherever it is paid: a carried rider order's sale belongs to the day it was taken; an order written off with its rider stays in its day's sales.
- **Money** (section 2) is counted in the day of the document that moved it: a bill's payments in `pos_bill.business_day_id` (the receiving shift's day: a rider who pays tomorrow is tomorrow's cash), a refund in `pos_refund.business_day_id`, a collection in its shift's day, a write-off in its day.
- **Refunds** are money: they appear in the refund's day (section 2 by method, section 3 as actions), never subtracted from an earlier day's sales; the report shows "Sales − refunds made today" as a separate line, labelled.
- **Discounts and cancellations before payment** belong to the order (its day); cancellations after payment belong to their refund (its day).

---

## 6. API

### 6.1 Common rules

POS-1 5.1, POS-2 6.1, POS-3 6.1 and POS-4 6.1 apply (JSON, `.strict()`, errors `{ error, message, …details }`, login → permission → read, other branch → 404, decimal-string money, paging `limit` / `cursor` / `X-Next-Cursor`, `server_time` in screen answers, the POS-3 free-text rules: reasons 3 … 200, decision notes 1 … 200). **`Idempotency-Key` is required** on `POST /api/pos/orders/:id/discounts`, `POST /api/pos/orders/:id/cancellations`, `POST /api/pos/bills/:id/refunds`, `POST /api/pos/riders/:id/writeoffs`; identity (branch, user, key) in `pos_action_request`; hash = SHA-256 of the canonical JSON of `{ route, body }` with routes `DISCOUNT:<order id>`, `CANCEL:<order id>`, `REFUND:<bill id>`, `WRITEOFF:<rider id>`; same key + hash → the stored result **in its current state** (`201` or `202` as first answered, + `Idempotent-Replay: true`, no write, no event); other hash → `409 IDEMPOTENCY_CONFLICT`; nothing is stored when the request fails. The browser makes a new key whenever the dialog's body changes (POS-3 13.9). Decisions, withdraw, discount removal and "Seen" need no key: they are state changes whose repeat answers the state (`ALREADY_DECIDED`, `DISCOUNT_NOT_ACTIVE`, nothing unseen).

### 6.2 Shapes (TypeScript = the contract; the frontend copies them into `src/features/pos/types.ts`)

```ts
type Money = string;
type ApprovalKind = 'DISCOUNT' | 'CANCEL' | 'REFUND';
type ApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | 'STALE';
type PaymentState = 'UNPAID' | 'APPROVAL_PENDING' | 'WITH_RIDER' | 'PAID' | 'CANCELLED' | 'WRITTEN_OFF';   // + CANCELLED, WRITTEN_OFF
type CancelStage = 'BEFORE_READY' | 'AFTER_READY' | 'AFTER_DONE';

/** POS-4 PosOrderRow + one field; items_total now = the items after cancellations before payment (10.1). */
interface PosOrderRow { /* POS-4 fields … */ payment_state: PaymentState; pending_approval: ApprovalKind | null }

/** The order's money now (read after the lock; for a paid order: its bill's figures and the refunds). */
interface OrderFigures {
  items_total: Money;            // as sent (Σ lines)
  cancelled_total: Money;        // before payment
  discount_total: Money;         // pos_order_discount_total now (paid: the bill's)
  delivery_charge: Money;
  tax: (TaxSetting & { amount: Money }) | null;
  bill_total: Money;             // what is (or was) to pay
  refunded_total: Money;         // Σ refunds of the bill ("0.00" unpaid)
  refundable: Money;             // bill_total − refunded_total (paid), else "0.00"
}

/** POS-4 PosOrder + POS-5. */
interface PosOrder extends PosOrderRow {
  /* POS-4 fields … */
  lines: (PosOrderLine & { cancelled_quantity: number; left_quantity: number })[];   // POS-2 lines, each with what is cancelled / left
  figures: OrderFigures;
  discounts: Discount[];                  // oldest first, ACTIVE and REMOVED
  cancellations: Cancellation[];          // oldest first
  refunds: RefundBrief[];                 // oldest first
  approval_request: ApprovalRequest | null;   // the PENDING one, else the newest (reduced to { id, request_number, kind, status } without the kind's request or approve code)
}

interface Discount {
  id: string; line_id: string | null; line_label: string | null;     // "2 × Pizza Large"; null = the order
  kind: 'AMOUNT' | 'PERCENT'; value: Money; base_amount: Money; amount: Money;
  counted_amount: Money;                                             // what counts now (an order discount may have gone down; a removed one "0.00")
  reason: string; requested_by_name: string; approved_by_name: string | null; approval_request_number: number | null;
  status: 'ACTIVE' | 'REMOVED'; removed_by_name: string | null; removed_at: string | null; remove_reason: string | null; created_at: string;
}
interface Cancellation {
  id: string; scope: 'LINES' | 'ORDER'; reason: string; amount: Money; wastage_amount: Money;   // Σ lines AFTER_READY / AFTER_DONE
  requested_by_name: string; approved_by_name: string | null; approval_request_number: number | null;
  refund_number: number | null; created_at: string;
  lines: { line_id: string; line_no: number; kind: 'ITEM' | 'DEAL' | 'DEAL_PART'; label: string; quantity: number; amount: Money;
           stage: CancelStage; needs_seen: boolean; seen_by_name: string | null; seen_at: string | null }[];
}
interface RefundPartOut { part_no: number; method_name: string; method_kind: 'CASH' | 'CARD' | 'ONLINE' | 'CREDIT'; amount: Money; reference: string | null;
                          customer: { id: string; name: string; phone: string } | null }   // left out without customer.view (POS-3 credit view)
interface RefundBrief { id: string; refund_number: number; amount: Money; tax_amount: Money; reason: string; refunded_by_name: string;
                        approved_by_name: string | null; created_at: string; business_date: string }
interface Refund extends RefundBrief {
  bill_id: string; bill_number: number; order_id: string; order_number: number; token_no: number | null;
  counter_name: string | null;            // the refunding shift's counter (null: no cash part, no shift)
  approval_request_number: number | null; parts: RefundPartOut[]; cancellation: Cancellation | null;
  bill_total: Money; refunded_total: Money; refundable: Money;        // after this refund
}

/** Request bodies (also the request's `action`). */
interface DiscountInput { line_id: string | null; kind: 'AMOUNT' | 'PERCENT'; value: Money; reason: string; expected_amount: Money }
interface CancelInput { scope: 'LINES' | 'ORDER'; lines?: { line_id: string; quantity: number }[];   // LINES: ITEM / DEAL lines, 1 … 50, distinct
                        reason: string; expected_amount: Money }
interface RefundInput { parts: { payment_id: string; amount: Money; reference?: string | null }[];   // 1 … 5, distinct payments
                        reason: string; expected_refundable: Money;
                        cancel?: { scope: 'LINES' | 'ORDER'; lines?: { line_id: string; quantity: number }[] } | null }

interface ApprovalRequest {
  id: string; request_number: number; kind: ApprovalKind; status: ApprovalStatus;
  order: { id: string; order_number: number; token_no: number | null; order_type: 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY'; table_name: string | null;
           counter_name: string };
  bill_number: number | null;                       // REFUND
  shift_counter_name: string | null;                // REFUND with cash: whose drawer pays
  requested_by_name: string; reason: string; created_at: string;
  action: DiscountInput | CancelInput | RefundInput;
  summary: string;                                  // server-made: "10 % on the order", "1 × Pizza Large, 1 × Combo", "Cash 300 · Card 200"
  amount: Money;                                    // the discount, the value cancelled, the refund
  bill_total_before: Money; bill_total_after: Money;   // REFUND: what is left of the bill before / after
  decided_by_name: string | null; decided_at: string | null; decision_note: string | null;
  now?: { stale: boolean; figures: OrderFigures; drawer: Money | null };   // on GET by an approver: fresh figures (7.2); drawer: the request's shift (REFUND with cash)
}

/** POS-2 KdsTicket card (KDS_TICKET live row) + POS-5. */
interface KdsTicket { /* POS-2 fields … */ status: 'NEW' | 'READY' | 'CANCELLED'; cancel_alert: boolean;   // unseen cancellations on this ticket
                      lines: (KdsLine & { cancelled_quantity: number })[] | null }   // KdsLine.status already has CANCELLED (POS-2)

/** POS-3 Bill / Receipt + POS-5. */
interface Bill { /* POS-4 fields … */ cancelled_total: Money; discount_total: Money; discounts: { label: string; amount: Money }[];
                 refunded_total: Money; refunds: RefundBrief[] }
interface Receipt { /* POS-4 fields … */ cancelled_total: Money;
                    discounts: { label: string; amount: Money }[];   // "Discount 10 %", "Discount · Pizza Large"; no reason printed
                    lines: (ReceiptLine & { quantity: number })[] }  // quantity = what was left when it was paid (UNPAID_BILL: now); fully cancelled lines left out
interface RefundReceipt {
  kind: 'REFUND'; duplicate: boolean; printed_at: string; header: string | null; footer: string | null;
  refund_number: number; bill_number: number; order_number: number; token_no: number | null;
  lines: { label: string; quantity: number }[];   // the cancelled lines, if any
  parts: { method_name: string; amount: Money; reference: string | null; customer_name: string | null }[];
  amount: Money; tax_amount: Money; reason: string; refunded_by_name: string; approved_by_name: string | null; counter_name: string | null;
  credit: { customer_name: string; outstanding_after: Money; advance_after: Money } | null;   // without customer.view: left out
}

/** POS-4 RiderWriteoff. */
interface RiderWriteoff { id: string; writeoff_number: number; rider: { id: string; name: string }; business_date: string;
  handovers: RiderHandoverBrief[]; change: { slip_id: string; slip_number: number; amount: Money }[];
  orders_total: Money; change_total: Money; total: Money; reason: string; written_by_name: string; created_at: string }

/** POS-4 DayCloseBlockers + one list. */
interface DayCloseBlockers { /* POS-4 … */ pending_approvals: { count: number; requests: ApprovalRequest[] /* ≤ 50, oldest first, without `now` */ } }

/** ShiftFigures / CashEntry / ShiftSummary (POS-3, POS-4) + refunds. */
interface ShiftFigures { /* … */ cash_refunds: Money; refunds_by_method: { method_name: string; kind: string; amount: Money; count: number }[] }
interface CashEntry { /* … kind + 'REFUND' */ refund_number: number | null }
interface ShiftSummary { /* … */ cash_refund_total: Money }
```

The day report shape is 9.1.

### 6.3 `GET /api/pos/start` (POS-4, extended)

Adds `pending_approvals: number` (requests the caller may decide, PENDING; 0 without an approve code) for the Counter's badge, and `can: { discount: 'DIRECT' | 'REQUEST' | null; cancel: …; refund: … }` computed from the caller's codes (the screen shows "Discount" or "Ask for discount"). Still one request opens the Counter.

### 6.4 Discounts

#### 6.4.0 `POST /api/pos/orders/:id/discounts` (`Idempotency-Key`)

Permission `pos.discount.approve` (direct) or `pos.discount.request` (request). Body `DiscountInput` (`.strict()`: `value` AMOUNT ≤ "100000.00", PERCENT "0.01" … "100.00"). Steps 2.4.

| Answer | When |
|---|---|
| `201 { discount: Discount, order: PosOrder }` | given directly |
| `202 { approval_request: ApprovalRequest, order: PosOrder }` | asked (the order shows "Waiting for approval") |
| the same with `Idempotent-Replay: true` | replay: the result in its current state (a request may meanwhile be APPROVED, REJECTED …) |

Errors: `404 POS_ORDER_NOT_FOUND`, `404 POS_ORDER_LINE_NOT_FOUND` (`line_id`); `409 ORDER_ALREADY_PAID` (`bill`: "After payment use a refund"); `409 ORDER_CANCELLED`; `409 ALREADY_HANDED_OVER` (`handovers: RiderHandoverBrief[]`); `409 CREDIT_APPROVAL_PENDING` (POS-3 shape); `409 APPROVAL_PENDING` (`approval_request`); `409 LINE_NOT_DISCOUNTABLE` (`line_id`, `why: 'DEAL_PART' | 'CANCELLED'`); `409 DISCOUNT_EXISTS` (`discount: Discount`); `409 NOTHING_TO_DISCOUNT`; `409 DISCOUNT_TOO_LARGE` (`base_amount`); `409 DISCOUNT_CHANGED` (`base_amount`, `amount`, `figures: OrderFigures`); `400 VALIDATION_ERROR`; `403` with neither code.

#### 6.4.1 `POST /api/pos/discounts/:id/remove`

Permission `pos.discount.request` or `pos.discount.approve`. Body `{ reason: string }`. `200 { order: PosOrder }`. Errors: `404 DISCOUNT_NOT_FOUND`; `409 DISCOUNT_NOT_ACTIVE` (`discount`); `409 ORDER_ALREADY_PAID`; `409 ALREADY_HANDED_OVER`; `409 APPROVAL_PENDING`; `400`.

### 6.5 `POST /api/pos/orders/:id/cancellations` — cancel items or the order (`Idempotency-Key`)

Permission `pos.cancel.approve` (direct) or `pos.cancel.request` (request). Body `CancelInput` (LINES: `lines` 1 … 50, distinct, quantity 1 … 999; ORDER: no `lines`). Steps 2.4.

| Answer | When |
|---|---|
| `201 { cancellation: Cancellation, order: PosOrder }` | cancelled directly (the kitchen sees it now) |
| `202 { approval_request: ApprovalRequest, order: PosOrder }` | asked (nothing reaches the kitchen until approved) |
| replay | as 6.4.0 |

Errors: `404 POS_ORDER_NOT_FOUND`, `404 POS_ORDER_LINE_NOT_FOUND` (`line_ids`); `409 ORDER_ALREADY_PAID` (`bill`: "Refund the bill to cancel a paid order"); `409 ORDER_CANCELLED`; `409 ORDER_WITH_RIDER` (scope LINES of an order OUT: `rider_name`, `handover_id`); `409 ORDER_WRITTEN_OFF`; `409 CREDIT_APPROVAL_PENDING`; `409 APPROVAL_PENDING`; `409 QUANTITY_EXCEEDS_LEFT` (`lines: { line_id, left }[]`); `409 LINE_HAS_DISCOUNT` (`line_id`, `discount`); `409 CANCEL_CHANGED` (`amount`, `figures`); `400 VALIDATION_ERROR` (a deal part named, a deal with a quantity other than its own, duplicates, `lines` with ORDER).

### 6.6 `POST /api/pos/bills/:id/refunds` — refund a paid bill (`Idempotency-Key`)

Permission `pos.refund.approve` (direct) or `pos.refund.request` (request); a cash part needs the refunding cashier's own OPEN shift (direct: the caller's; request: the requester's). Body `RefundInput`. Steps 2.4.

| Answer | When |
|---|---|
| `201 { refund: Refund, receipt: RefundReceipt, order: PosOrder }` | refunded directly (print the refund slip) |
| `202 { approval_request: ApprovalRequest, order: PosOrder }` | asked |
| replay | as 6.4.0 |

Errors: `404 POS_BILL_NOT_FOUND`, `404 PAYMENT_PART_NOT_FOUND` (`payment_ids`: not a part of this bill); `409 NO_OPEN_SHIFT` (a cash part without the refunder's open shift); `409 NO_OPEN_DAY`; `409 APPROVAL_PENDING`; `409 REFUND_EXCEEDS_BILL` (`refundable`); `409 REFUND_PART_EXCEEDS_PAYMENT` (`payment_id`, `left`); `409 REFUNDABLE_CHANGED` (`refundable`, `refunds: RefundBrief[]`); `409 REFUND_EXCEEDS_DRAWER` (`expected_cash`); `409 BILL_FULLY_REFUNDED` (`refunds`); with `cancel`: the cancellation's errors of 6.5 (`QUANTITY_EXCEEDS_LEFT`, `ORDER_CANCELLED`, …); `400 VALIDATION_ERROR` (no part, an amount of 0, a reference on a cash or credit part, duplicate payments).

`GET /api/pos/refunds/:id` (`pos.order.view`) → `200 { refund, receipt }` (reprint "DUPLICATE", not counted [DEFAULT]); `GET /api/pos/refunds?day_id&limit&cursor` (`pos.order.view`) → `200 RefundBrief[]` newest first. `GET /api/pos/orders/:id/bill` and `GET /api/pos/bills/:id` carry `refunds` and `refunded_total`.

### 6.7 Approval requests

| Method and path | Permission | Body / query | Success | Errors |
|---|---|---|---|---|
| `GET /api/pos/approval-requests?status&kind&limit&cursor` | an approve code (every request of its kinds) or a request code (his own) | default `status=PENDING` | `200 ApprovalRequest[]` (PENDING oldest first, others newest first; without `now`) | — |
| `GET /api/pos/approval-requests/:id` | as above | — | `200 ApprovalRequest` (an approver of its kind gets `now`: the fingerprint compared, the figures now, the drawer) | `404 APPROVAL_REQUEST_NOT_FOUND` |
| `POST /api/pos/approval-requests/:id/decision` | the approve code of its kind | `{ decision: 'APPROVE' \| 'REJECT', note?: string (1 … 200) }`; P1a headers `X-Notification-Id`, `X-Notification-Channel` | APPROVE `200 { approval_request, order: PosOrder, discount? , cancellation?, refund?, receipt?: RefundReceipt }`; REJECT `200 { approval_request, order }` | `403 OWN_APPROVAL_REQUEST`; `409 ALREADY_DECIDED` (`approval_request`: shown as the outcome, P1a "already handled"); `409 APPROVAL_STALE` (`approval_request` now STALE, `figures`; "The order changed; ask the cashier to send it again"); the action's own 409s (e.g. `REFUND_EXCEEDS_DRAWER`, `QUANTITY_EXCEEDS_LEFT`): the request stays PENDING |
| `POST /api/pos/approval-requests/:id/withdraw` | the requester | `{}` | `200 { approval_request, order }` | `409 ALREADY_DECIDED`; `404` (another's) |

The P1a `notification_action` row follows POS-3 6.10 exactly (APPLIED; ALREADY_DONE for `ALREADY_DECIDED`; REFUSED for `APPROVAL_STALE` and the action's 409s), only when the notification is the caller's and names this request.

### 6.8 `POST /api/kds/tickets/:id/ack-cancel` — "Seen"

Permission `kds.ticket.ready` (a STATION: its own department, else `404 KDS_TICKET_NOT_FOUND`). Body `{}`. `200 { ticket: KdsTicket | null }` (null when the ticket is CANCELLED: the card leaves the board). Nothing unseen → `200`, nothing written. The POS-2 board read (`GET /api/kds/board`) also returns CANCELLED tickets with `cancel_alert: true` and NEW / READY tickets with unseen cancellations.

### 6.9 `POST /api/pos/riders/:id/writeoffs` — write off what a rider never brought back (`Idempotency-Key`)

Permission `pos.rider.writeoff`. Body `{ handover_ids: uuid[] (0 … 50), change_slip_ids: uuid[] (0 … 20), reason: string (3 … 200), expected_total: Money }`; at least one id. Steps 2.4. `201 { writeoff: RiderWriteoff, rider: RiderRow }` (replay as 6.4.0). Errors: `404 POS_RIDER_NOT_FOUND`, `RIDER_HANDOVER_NOT_FOUND`, `RIDER_SLIP_NOT_FOUND`; `409 NO_OPEN_DAY`; `409 HANDOVER_OTHER_RIDER`; `409 HANDOVER_NOT_OUT` (POS-4 shape); `409 CHANGE_NOT_OUT`; `409 RIDER_TOTAL_CHANGED` (`outstanding: RiderOutstanding`); `400`. Reads: `GET /api/pos/rider-writeoffs?day_id&rider_id&limit&cursor` and `GET /api/pos/rider-writeoffs/:id` (`pos.rider.view`). `RiderHandoverBrief.status` gains `CANCELLED` / `WRITTEN_OFF`.

### 6.10 Business day (POS-4 6.10, extended)

`POST /api/pos/days/:id/close` checks, under the day lock, in this order: `409 DAY_HAS_OPEN_ORDERS` → `409 DAY_HAS_RIDERS_OUT` → **`409 DAY_HAS_PENDING_APPROVALS`** (every PENDING request of the branch, any day's) → `409 DAY_HAS_UNPAID_ORDERS` (without orders cancelled whole or written off with their rider) → `409 DAY_HAS_OPEN_SHIFTS`; every answer carries all five lists in `blockers`. A Cashier sees the pending requests (number, kind, order, requester) without their figures, and "An Owner or Manager must decide them, or the cashier withdraws his own". On success the close also writes `pos.day_closed` (11). `BusinessDay` gains `report_available: boolean` (the caller holds `pos.report.view`).

### 6.11 Reports

| Method and path | Permission | Success / errors |
|---|---|---|
| `GET /api/pos/reports/day?day_id` | `pos.report.view` | `200 DayReport` (9.1); default day: the OPEN day ("so far"), else the newest closed; `404 BUSINESS_DAY_NOT_FOUND` |
| `GET /api/pos/reports/day.csv?day_id&section=sales\|payments\|shifts\|actions\|items\|outstanding` | `pos.report.view` | `200 text/csv; charset=utf-8` (UTF-8 BOM, comma, CRLF, header row; money as `1234.50`; names as stored, Urdu kept) with `Content-Disposition: attachment; filename="day-2026-12-13-items.csv"` [DEFAULT, PKQ-11 "CSV export optional": built]; `400` unknown section |

### 6.12 Errors (new codes; `docs/reference/ERROR-CODES.md` is generated)

| Status | Code | When |
|---|---|---|
| 403 | `OWN_APPROVAL_REQUEST` | the requester decides his own (3.3) |
| 404 | `DISCOUNT_NOT_FOUND`, `APPROVAL_REQUEST_NOT_FOUND`, `REFUND_NOT_FOUND`, `RIDER_WRITEOFF_NOT_FOUND`, `POS_ORDER_LINE_NOT_FOUND`, `PAYMENT_PART_NOT_FOUND`, `BUSINESS_DAY_NOT_FOUND` | unknown, other branch, not visible |
| 409 | `APPROVAL_PENDING`, `ALREADY_DECIDED` (POS-3 code, reused), `APPROVAL_STALE` | 6.4 – 6.7 |
| 409 | `DISCOUNT_EXISTS`, `DISCOUNT_NOT_ACTIVE`, `DISCOUNT_TOO_LARGE`, `DISCOUNT_CHANGED`, `NOTHING_TO_DISCOUNT`, `LINE_NOT_DISCOUNTABLE` | 6.4 |
| 409 | `ORDER_CANCELLED`, `ORDER_WRITTEN_OFF`, `QUANTITY_EXCEEDS_LEFT`, `LINE_HAS_DISCOUNT`, `CANCEL_CHANGED` | 6.5 |
| 409 | `REFUND_EXCEEDS_BILL`, `REFUND_PART_EXCEEDS_PAYMENT`, `REFUNDABLE_CHANGED`, `REFUND_EXCEEDS_DRAWER`, `BILL_FULLY_REFUNDED` | 6.6 |
| 409 | `DAY_HAS_PENDING_APPROVALS`, `SHIFT_HAS_PENDING_REFUND` | 6.10, shift close |

Reused: `ORDER_ALREADY_PAID`, `ALREADY_HANDED_OVER`, `ORDER_WITH_RIDER`, `CREDIT_APPROVAL_PENDING`, `NO_OPEN_SHIFT`, `NO_OPEN_DAY`, `HANDOVER_NOT_OUT`, `HANDOVER_OTHER_RIDER`, `CHANGE_NOT_OUT`, `RIDER_TOTAL_CHANGED`, `BILL_TOTAL_CHANGED`, `IDEMPOTENCY_CONFLICT`, `IDEMPOTENCY_KEY_REQUIRED`. Pay later, credit request and hand-over gain `409 APPROVAL_PENDING`, `ORDER_CANCELLED`, `ORDER_WRITTEN_OFF` (Pay & Send creates its order, so none applies); POS-3 shift close gains `409 SHIFT_HAS_PENDING_REFUND` (`approval_requests`).

---

## 7. The approval request

### 7.1 Lifecycle

```
             approve (approver ≠ requester, order unchanged)  ──▶ APPROVED   (the action is carried out in the same transaction)
PENDING ──── reject (approver ≠ requester, note optional)     ──▶ REJECTED   (nothing changes)
   │   ──── withdraw (the requester)                           ──▶ WITHDRAWN
   └────── approve, but the order changed since it was asked   ──▶ STALE      (nothing changes; the cashier asks again)
```

- **One waiting request per order** (any kind, and not beside a POS-3 credit request). The request is made by the person who wants the action (Cashier); it carries the exact body (`action`), the money (`amount`), the bill before and after, the reason and the order's fingerprint (`basis`). Requests **never expire** by time (O-9); they block the day close and (refund with cash) the requester's shift close.
- **Final states never change**; a repeated decision answers `409 ALREADY_DECIDED` with the request (who decided, when) and the screen shows it as the outcome, not as an error (P1a; plan acceptance 6).
- **Idempotent:** two approvers at once: the second waits on the order and then on the request and gets `ALREADY_DECIDED` (2.6 r1); approve and withdraw at once: one wins (r9); a retried decision after a lost answer gets `ALREADY_DECIDED` naming the caller himself ("Approved by you · 14:05").

### 7.2 Fresh figures for the approver (no lock-screen money decision)

The approver decides in the signed-in app only (notification row, notification page, `/pos/approvals`); a phone push or its Approve button only **opens** `/notifications/<id>?via=push&do=approve`, which reads `GET /api/pos/approval-requests/:id` fresh and shows: the order (number, token / table, counter), the requester, the reason, the request's summary and money, **the bill now** (`now.figures`), the bill after approval, for a refund the requester's drawer (`now.drawer`) and the bill's refunds so far, and `now.stale` ("The order changed since it was asked — it cannot be approved; ask the cashier to send it again"). No P1b token is minted for these events (`push-sender.ts` unchanged).

### 7.3 Stale

Approve compares `pos_order_fingerprint(order)` (read after the order lock) with `basis`. Different → the same transaction sets the request STALE (decided by the approver), writes its audit, the resolve event (outcome STALE) and the POS_ORDER row (`pending_approval` null), **commits**, and the route answers `409 APPROVAL_STALE` [technical: the service returns a `stale` result from the unit of work and the route maps it; nothing is thrown before COMMIT]. The requester's screen shows "Not approved: the order changed (Ahmed) — ask again" and offers the dialog with fresh figures. Things that make a request stale: items added or a delivery-charge change while it waits (both allowed, O-10); a rider hand-over's status changing (e.g. a write-off); a refund or cancellation written meanwhile through another order path. A payment, another request or a direct discount / cancel of that order cannot happen while it waits (3.5).

### 7.4 Who sees what

- Approvers (approve code of the kind): the whole request with its money and reason, in-app (C.0.4 exception, as POS-3 O-10); title and body never carry amounts or the reason (11).
- The requester: his own requests (list, the order detail, the waiting panel).
- A refund to a credit customer: the customer's name only to a holder of `customer.view` (POS-3 credit view); otherwise "Credit (udhaar) 850".

---

## 8. Units of work (`backend/src/pos/persistence/`)

`discount-write.ts`, `cancel-write.ts`, `refund-write.ts`, `approval-store.ts`, `rider-writeoff.ts`, `kds-cancel-ack.ts` [technical]. Every route is one transaction (`withTransaction`), checks first, writes in the 2.2 notes' order, `appendPosChanges` **last**:

```
direct action (discount | cancel | refund):
withTransaction(pool, client => mapPos5Race(async () => {
  stored = claimActionRetry(client, auth, key, route, hash)          // advisory lock 'pos-action:', pos_action_request
  if stored → replay (the result in its current state)
  ids = plain reads (branch; 404)
  locks in the order of 2.4 (shift? → day? → rider? → order → tickets → hand-over? → bill? → customer?)
  checks of 2.4 (409s); figures after the lock (5.1 – 5.4)
  mode = holds(approve code) ? DIRECT : REQUEST                       // 403 with neither
  if DIRECT:  write the documents (requested_by = the caller, approved_by = null, approval_request_id = null)
  else:       drawApproval; insertRequest(basis = fingerprint, action = normalised body); outbox <kind>_approval_needed
  insertActionRetry(key → document | request); audits
  appendPosChanges(client, branch, { orders, tickets, riders })      // LAST
}))

decision APPROVE:
withTransaction(pool, client => mapPos5Race(async () => {
  r = plain read (branch; 404); permission of r.kind; r.requested_by ≠ caller (403)
  locks of 2.4 for r.action (the requester's shift for cash) → order → … → request FOR UPDATE
  r.status ≠ PENDING → 409 ALREADY_DECIDED
  if fingerprint(order) ≠ r.basis → markStale(r); outbox resolve STALE; live; return { stale: r }   // committed, route → 409 APPROVAL_STALE
  re-check r.action exactly as the direct route, as r.requested_by       // 409 leaves r PENDING
  approve(r); write the documents (requested_by = r.requested_by, approved_by = caller, approval_request_id = r.id)
  audits; outbox resolve APPROVED; live LAST
}))
```

- The direct route and the approval share one function per action (`applyDiscount`, `applyCancellation`, `applyRefund`) taking `{ requestedBy, approvedBy, approvalRequestId, refunderShift }`; nothing else writes these tables [technical].
- `writeBill` (POS-3) gains `cancelledTotal` / `discountTotal`; Pay & Send, pay later and Approve (credit) pass the functions' values read after the lock; the rider receipt passes the hand-over's snapshot (POS-4 8.1).
- POS-2's `markDoneInTransaction` is reused for the order closed by a whole cancellation (audit ORDER / DONE `via: 'CANCEL'`, no Ready forcing of lines: the lines are CANCELLED).
- Any refusal throws inside the transaction: no document, no number, no event (except STALE, 7.3).

---

## 9. The day-close report (PKQ-11)

### 9.1 Shape

```ts
interface SalesRow {
  orders: number;                // sold (not cancelled whole), billed or with a rider
  orders_cancelled: number;      // cancelled whole
  orders_open: number;           // OPEN day only: not yet paid, not with a rider
  gross_items: Money;            // Σ items as sent
  cancelled: Money;              // before payment (incl. orders cancelled whole)
  discounts: Money; delivery_charges: Money; tax: Money;
  sales_total: Money;            // Σ bill totals + unpaid hand-overs' amounts (5.7)
  with_rider_unpaid: Money;      // carried: in sales, money not yet received
  written_off: Money;            // in sales, money lost (rider)
}
interface DayReport {
  day: { id: string; business_date: string; status: 'OPEN' | 'CLOSED'; opened_at: string; closed_at: string | null;
         opened_by_name: string; closed_by_name: string | null; as_at: string };          // as_at = closed_at, else now
  sales: { total: SalesRow; by_counter: (SalesRow & { counter_id: string; counter_name: string })[];
           by_cashier: (SalesRow & { user_id: string; name: string })[];               // who took the order (taken_by)
           by_order_type: (SalesRow & { order_type: 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY' })[];
           refunds_today: Money; sales_less_refunds: Money };                          // labelled: refunds are of any day's bills
  money: {
    by_method: { method_id: string; method_name: string; kind: 'CASH' | 'CARD' | 'ONLINE' | 'CREDIT';
                 received: Money; refunded: Money; net: Money; parts: number; from_riders: Money }[];   // bills of this day (cash basis)
    collections: { method_name: string; kind: string; amount: Money; count: number }[];
    tax_collected: Money;                                                                // Σ bills' tax − Σ refunds' tax of the day
    shifts: { shift_id: string; counter_name: string; cashier_name: string; status: 'OPEN' | 'CLOSED';
              opening_float: Money; cash_sales: Money; cash_collections: Money; cash_in: Money; cash_out: Money;
              rider_change_out: Money; rider_change_back: Money; cash_refunds: Money;
              expected_cash: Money; counted_cash: Money | null; difference: Money | null; close_note: string | null;
              closed_by_name: string | null; reviewed_by_name: string | null; reviewed_at: string | null }[];
    cash_total: { expected: Money; counted: Money | null; difference: Money | null };
  };
  actions: {
    discounts: (Discount & { order_number: number; token_no: number | null })[];
    cancellations: (Cancellation & { order_number: number; token_no: number | null })[];
    delivery_charge_changes: { order_number: number; area_name: string; old_charge: Money; new_charge: Money; reason: string;
                               changed_by_name: string; changed_at: string }[];
    refunds: Refund[];
    rider_writeoffs: RiderWriteoff[];
    approvals: { request_number: number; kind: ApprovalKind; order_number: number; amount: Money; reason: string; status: ApprovalStatus;
                 requested_by_name: string; decided_by_name: string | null; created_at: string; decided_at: string | null; decision_note: string | null }[];
    totals: { discounts: Money; cancelled_before_payment: Money; wastage: Money; refunds: Money; charge_reductions: Money; written_off: Money };
  };
  items: { lines: { menu_item_id: string; menu_item_size_id: string; kind: 'ITEM' | 'DEAL' | 'DEAL_PART'; item_name: string; size_name: string;
                    sold: number; cancelled: number; net_quantity: number; net_value: Money }[] };   // DEAL_PART: quantities only ("in deals")
  outstanding: {
    riders: { rider_id: string; name: string; orders_out: number; orders_due: Money; change_out: Money; total: Money }[];   // as at as_at
    riders_total: Money;
    credit: { customers_owing: number; outstanding: Money; customers_advance: number; advance: Money;     // as at as_at
              today: { customer_id: string; name: string; charged: Money; collected: Money; reversed: Money }[] };   // customer.view: names; else totals only
  };
  server_time: string;
}
```

### 9.2 What each section counts (definitions for QA)

1. **Sales — by POS, cashier, order type** (PKQ-11 (1)): the day's **orders** (5.7). POS = the order's counter (`pos_order.pos_counter_id`, R-64, POS-4 MINOR-4); cashier = who took the order (`taken_by`) [DEFAULT]; order type. Per group: orders, orders cancelled whole, gross items, cancelled before payment, discounts, delivery charges, tax, **sales total** = Σ bill totals + Σ amounts of unpaid hand-overs (carried or written off); "with rider, unpaid" and "written off" shown inside it. Check: sales total = Σ (gross − cancelled − discounts + delivery + exclusive tax) of the sold orders. Refunds made today (of any day's bills) are shown under it, labelled, with "Sales less refunds".
2. **Payment methods and cash** (PKQ-11 (2)): the **money** of the day (bills with `business_day_id` = the day, incl. a rider's carried orders received today): received, refunded and net per method (Cash, Card, each Online method such as JazzCash, Credit); credit collections per method; tax collected; **every shift** of the day: float, cash sales, collections, cash in / out, rider change out / back, cash refunds, expected, counted, **difference** with its note, closed by, reviewed by (R-51). Check: per shift expected = Σ its cash account (POS-3); Σ received by method = Σ payments of the day's bills.
3. **Discounts, cancellations, delivery-charge changes — who, when, why** (PKQ-11 (3)): every discount of the day's orders (target, kind / value, amount, counted amount, reason, requested by, approved by or "direct", removed by and why); every cancellation of the day's orders and of the day's refunds (lines, stage, value, wastage, reason, requested by, approved by, "Seen" by the kitchen); every delivery-charge change of the day's orders (PKQ-41: area, old → new, reason, by, when); every refund of the day (bill, parts, reason, by, approved by); every rider write-off of the day; every approval request asked while the day was open, with its outcome (incl. REJECTED, WITHDRAWN, STALE). Totals line.
4. **Item sales and outstanding** (PKQ-11 (4)): per menu item and size of the day's orders: sold, cancelled (before and after payment), net quantity and net value (selling prices, before order discounts [DEFAULT]); deals as one row each and their parts as "in deals" quantities; **riders** as at the close (`as_at`): orders out, amount, change out, total, per rider; **credit** as at the close: customers owing and total outstanding, customers with an advance and total advance, and per customer today's credit charged, collected and reversed.

**"As at"** = the day's `closed_at` (a closed day's report never changes, also when a rider pays tomorrow: his outstanding of that night is computed from the timestamps — handed, settled / closed, change returned / written off; the customer's balance from his last ledger entry before `as_at`); for the OPEN day: now ("so far", the screen says so).

### 9.3 Reference SQL (measured, 2.6)

One `REPEATABLE READ READ ONLY` transaction, `$1` = the day id; the statements below are the ones measured (≈ 50 ms in total for 1 500 orders). The backend may reshape the output, not the counting.

```sql
-- R1 sales (order basis, O-22): each order valued by its bill, else by its rider hand-over, else open.
WITH o AS (
  SELECT o.id, o.pos_counter_id, o.taken_by, o.order_type, o.items_total, b.id IS NOT NULL AS billed, h.status AS h_status,
         EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = o.id AND c.scope = 'ORDER' AND c.refund_id IS NULL) AS cancelled_whole,
         COALESCE(b.cancelled_total, CASE WHEN NOT h.paid_before THEN h.cancelled_total END, cx.amount, 0) AS cancelled,
         COALESCE(b.discount_total, CASE WHEN NOT h.paid_before THEN h.discount_total END, 0) AS discount,
         COALESCE(b.delivery_charge, CASE WHEN NOT h.paid_before THEN h.delivery_charge END, 0) AS delivery,
         COALESCE(b.tax_amount, CASE WHEN NOT h.paid_before THEN h.tax_amount END, 0) AS tax,
         COALESCE(b.total, CASE WHEN NOT h.paid_before THEN h.amount_due END) AS total
  FROM pos_order o
  LEFT JOIN pos_bill b ON b.order_id = o.id
  LEFT JOIN pos_rider_handover h ON h.order_id = o.id
  LEFT JOIN LATERAL (SELECT sum(cl.amount) AS amount FROM pos_cancellation c JOIN pos_cancellation_line cl ON cl.cancellation_id = c.id
                     WHERE c.order_id = o.id AND c.refund_id IS NULL) cx ON true
  WHERE o.business_day_id = $1)
SELECT pos_counter_id, taken_by, order_type,
       count(*) FILTER (WHERE NOT cancelled_whole AND total IS NOT NULL) AS orders,
       count(*) FILTER (WHERE cancelled_whole) AS orders_cancelled,
       count(*) FILTER (WHERE NOT cancelled_whole AND total IS NULL) AS orders_open,
       sum(items_total) AS gross_items, sum(cancelled) AS cancelled,
       sum(discount) FILTER (WHERE NOT cancelled_whole) AS discounts, sum(delivery) FILTER (WHERE NOT cancelled_whole) AS delivery_charges,
       sum(tax) FILTER (WHERE NOT cancelled_whole) AS tax, sum(total) FILTER (WHERE NOT cancelled_whole) AS sales_total,
       sum(total) FILTER (WHERE h_status = 'WRITTEN_OFF') AS written_off,
       sum(total) FILTER (WHERE NOT billed AND h_status = 'OUT') AS with_rider_unpaid
FROM o GROUP BY GROUPING SETS ((pos_counter_id), (taken_by), (order_type), ());

-- R2 money (cash basis): payments of the day's bills by method; refunds and collections of the day; every shift's account.
SELECT p.method_kind, p.method_id, p.method_name, count(*) AS parts, sum(p.amount) AS amount,
       sum(p.amount) FILTER (WHERE b.rider_settlement_id IS NOT NULL) AS from_riders
FROM pos_bill b JOIN pos_payment p ON p.bill_id = b.id WHERE b.business_day_id = $1 GROUP BY p.method_kind, p.method_id, p.method_name;
SELECT rp.method_kind, rp.method_name, count(*) AS parts, sum(rp.amount) AS amount
FROM pos_refund r JOIN pos_refund_part rp ON rp.refund_id = r.id WHERE r.business_day_id = $1 GROUP BY rp.method_kind, rp.method_name;
SELECT k.method_kind, k.method_name, count(*) AS collections, sum(k.amount) AS amount
FROM pos_shift s JOIN pos_credit_collection k ON k.shift_id = s.id WHERE s.business_day_id = $1 GROUP BY k.method_kind, k.method_name;
SELECT s.id, s.pos_counter_id, s.cashier_id, s.status, s.opening_float, s.expected_cash, s.counted_cash, s.cash_difference, s.close_note,
       s.closed_by, s.closed_at, s.reviewed_by, s.reviewed_at,
       COALESCE(sum(e.amount) FILTER (WHERE e.kind = 'SALE'), 0) AS cash_sales,
       COALESCE(sum(e.amount) FILTER (WHERE e.kind = 'COLLECTION'), 0) AS cash_collections,
       COALESCE(sum(e.amount) FILTER (WHERE e.kind = 'CASH_IN'), 0) AS cash_in,
       COALESCE(-sum(e.amount) FILTER (WHERE e.kind = 'CASH_OUT'), 0) AS cash_out,
       COALESCE(-sum(e.amount) FILTER (WHERE e.kind = 'RIDER_CHANGE'), 0) AS rider_change_out,
       COALESCE(sum(e.amount) FILTER (WHERE e.kind = 'RIDER_CHANGE_BACK'), 0) AS rider_change_back,
       COALESCE(-sum(e.amount) FILTER (WHERE e.kind = 'REFUND'), 0) AS cash_refunds,
       COALESCE(sum(e.amount), 0) AS account
FROM pos_shift s LEFT JOIN pos_cash_entry e ON e.shift_id = s.id WHERE s.business_day_id = $1 GROUP BY s.id ORDER BY s.opened_at;

-- R3 actions: discounts and cancellations of the day's orders (and of the day's refunds), charge changes, refunds, write-offs,
-- approval requests asked while the day was open (names joined from app_user by the backend).
SELECT d.*, o.order_number FROM pos_discount d JOIN pos_order o ON o.id = d.order_id WHERE o.business_day_id = $1 ORDER BY d.created_at;
SELECT c.*, o.order_number,
       (SELECT sum(cl.amount) FILTER (WHERE cl.stage <> 'BEFORE_READY') FROM pos_cancellation_line cl WHERE cl.cancellation_id = c.id) AS wastage
FROM pos_cancellation c JOIN pos_order o ON o.id = c.order_id
WHERE o.business_day_id = $1 OR c.refund_id IN (SELECT r.id FROM pos_refund r WHERE r.business_day_id = $1) ORDER BY c.created_at;
SELECT x.*, o.order_number FROM pos_delivery_charge_change x JOIN pos_order o ON o.id = x.order_id WHERE o.business_day_id = $1 ORDER BY x.changed_at;
SELECT r.* FROM pos_refund r WHERE r.business_day_id = $1 ORDER BY r.created_at;
SELECT w.* FROM pos_rider_writeoff w WHERE w.business_day_id = $1 ORDER BY w.created_at;
SELECT a.* FROM pos_approval_request a, pos_business_day d
WHERE d.id = $1 AND a.branch_id = d.branch_id AND a.created_at >= d.opened_at AND a.created_at < COALESCE(d.closed_at, 'infinity') ORDER BY a.created_at;

-- R4 items of the day's orders; riders and credit as at the close (else now).
SELECT l.menu_item_id, l.menu_item_size_id, l.line_kind, min(l.item_name) AS item_name, min(l.size_name) AS size_name,
       sum(l.quantity) AS sold, COALESCE(sum(cq.quantity), 0) AS cancelled, sum(l.quantity) - COALESCE(sum(cq.quantity), 0) AS net_quantity,
       sum(CASE WHEN l.line_kind = 'DEAL_PART' THEN 0 ELSE l.line_total END) - COALESCE(sum(cq.amount), 0) AS net_value
FROM pos_order o JOIN pos_order_line l ON l.order_id = o.id
LEFT JOIN LATERAL (SELECT sum(cl.quantity) AS quantity, sum(cl.amount) AS amount FROM pos_cancellation_line cl WHERE cl.line_id = l.id) cq ON true
WHERE o.business_day_id = $1 GROUP BY l.menu_item_id, l.menu_item_size_id, l.line_kind ORDER BY net_value DESC;
WITH t AS (SELECT branch_id, COALESCE(closed_at, clock_timestamp()) AS at FROM pos_business_day WHERE id = $1)
SELECT r.id, r.name, count(h.id) AS orders_out, COALESCE(sum(h.amount_due), 0) AS orders_due,
  (SELECT COALESCE(sum(s.change_amount), 0) FROM pos_rider_slip s WHERE s.rider_id = r.id AND s.change_amount > 0 AND s.handed_at <= t.at
     AND (s.change_returned_at IS NULL OR s.change_returned_at > t.at)
     AND NOT EXISTS (SELECT 1 FROM pos_rider_writeoff_line wl JOIN pos_rider_writeoff w ON w.id = wl.writeoff_id
                     WHERE wl.slip_id = s.id AND w.created_at <= t.at)) AS change_out
FROM pos_rider r CROSS JOIN t
LEFT JOIN pos_rider_handover h ON h.rider_id = r.id AND h.due_at - make_interval(mins => h.return_minutes) <= t.at
  AND (h.status = 'OUT' OR COALESCE(h.settled_at, h.closed_at) > t.at)
WHERE r.branch_id = t.branch_id GROUP BY r.id, r.name, t.at;
WITH t AS (SELECT branch_id, COALESCE(closed_at, clock_timestamp()) AS at FROM pos_business_day WHERE id = $1),
last AS (SELECT DISTINCT ON (l.customer_id) l.customer_id, l.balance_after FROM pos_customer_ledger l, t
         WHERE l.branch_id = t.branch_id AND l.created_at <= t.at ORDER BY l.customer_id, l.entry_no DESC)
SELECT count(*) FILTER (WHERE balance_after > 0) AS customers_owing, COALESCE(sum(balance_after) FILTER (WHERE balance_after > 0), 0) AS outstanding,
       count(*) FILTER (WHERE balance_after < 0) AS customers_advance, COALESCE(-sum(balance_after) FILTER (WHERE balance_after < 0), 0) AS advance
FROM last;
SELECT l.customer_id, l.kind, count(*) AS entries, sum(l.amount) AS amount FROM pos_customer_ledger l, pos_business_day d
WHERE d.id = $1 AND l.branch_id = d.branch_id AND l.created_at >= d.opened_at AND l.created_at < COALESCE(d.closed_at, 'infinity')
  AND l.kind IN ('CHARGE', 'COLLECTION', 'REVERSAL') GROUP BY l.customer_id, l.kind;
```

### 9.4 Screens and print

- **Screen / A4** (`/pos/reports/day`, `@page { size: A4 }` print stylesheet): day picker (business days list, newest first; the OPEN day marked "so far"), four section cards with the tables of 9.2, totals rows, each table sortable on screen; "Print summary (80 mm)", "Print (A4)", "Download CSV" per section. Names of users and counters as now; Urdu item names on their own line (`dir="rtl"`).
- **80 mm summary** (POS-3 10.1 mechanism): header; "DAY REPORT 13 Dec 2026"; opened / closed, by; **Sales**: orders, cancelled, gross, cancelled, discounts, delivery, tax, **SALES** bold; by POS (one line each), by order type; **Money**: per method received / refunded / net; collections; tax collected; **Shifts**: per shift "POS 1 · Ali  exp 5,465 · cnt 5,465 · diff 0" (a difference in bold with its note); **Actions**: counts and totals of discounts, cancellations (wastage), refunds, charge changes, write-offs; **Outstanding**: riders total and per rider, credit outstanding / advance totals; "Printed 23:58 by Ahmed"; footer. No item list on the summary (A4 / CSV) [DEFAULT].
- **After the close:** the close dialog of a holder of `pos.report.view` offers "Open day report" and "Print summary"; a Cashier sees only "Day closed".

---

## 10. Live data

### 10.1 POS_ORDER (POS-4, extended)

`payment_state` gains `CANCELLED` (a whole cancellation of an unpaid order, or of a paid order through its refund) and `WRITTEN_OFF` (its hand-over written off): `CASE WHEN EXISTS (whole cancellation) THEN 'CANCELLED' WHEN EXISTS (hand-over WRITTEN_OFF) THEN 'WRITTEN_OFF' WHEN o.paid_at IS NOT NULL THEN 'PAID' WHEN EXISTS (pending credit request) THEN 'APPROVAL_PENDING' WHEN EXISTS (hand-over OUT) THEN 'WITH_RIDER' ELSE 'UNPAID' END`. New field `pending_approval: 'DISCOUNT' | 'CANCEL' | 'REFUND' | null` (the PENDING request's kind). `items_total` becomes the items **after cancellations before payment** (= POS-2's value when nothing is cancelled) so the board shows what will be billed before discount [DEFAULT]; `tickets_total` / `tickets_ready` count tickets not CANCELLED. Strict schema `order-live.ts`; `ORDER_ROW_SELECT` gains the joins. Worst case (POS-4 measured 939 bytes for a DELIVERY row) + `"pending_approval": "DISCOUNT"` (≈ 30 bytes) and the longer state ≈ **975 bytes** ≤ 1 024 — the backend re-measures with every text at its maximum (15.2). Every POS-5 transaction that changes an order publishes its row (discount, removal, cancellation, refund, request, decision, write-off). `live-data-events-contract.md` is amended (the field and values).

### 10.2 KDS_TICKET (POS-2, extended)

`status` gains `CANCELLED`; each line gains `cancelled_quantity` (0 when none); the card gains `cancel_alert: boolean` (an unseen cancellation of one of its lines). A cancellation of an order not Done publishes the cards of every ticket it touched; "Seen" publishes the card (or the CANCELLED card's last state with `cancel_alert: false`, after which the screen drops it). No prices, no customer (R-112). Strict schema `kdsTicketLiveFields`; size well under 16 KB.

### 10.3 POS_RIDER (POS-4)

Unchanged shape; published by a whole cancellation of an order OUT and by a write-off (the rider's outstanding changes).

### 10.4 No new live type

Approvers' lists re-read on a `notification` event of `pos.*_approval_*` (the P1a stream already delivers them, as POS-3 11); the requester learns the outcome from the POS_ORDER row (`pending_approval` back to null, totals changed) and the resolve event, then reads the order. The report is read on demand.

---

## 11. Notifications (P1a; `notifications/domain/templates.ts`; strict facts schemas in `pos/domain/approval-events.ts`)

| Event | Role / kind | Recipients | Title / body (no amount, no reason) | Link, actions | Resolved by |
|---|---|---|---|---|---|
| `pos.discount_approval_needed` | NEED / ACTION | holders of `pos.discount.approve` (not the requester) | "Discount approval: AR-12" / "Token 23 · Ali at POS 2" | `/pos/approvals?open=<id>`, Approve / Reject (in-app only) | `pos.discount_approval_resolved` |
| `pos.cancel_approval_needed` | NEED / ACTION | `pos.cancel.approve` | "Cancel approval: AR-13" / "Table T4 · Ali at POS 1" | same | `pos.cancel_approval_resolved` |
| `pos.refund_approval_needed` | NEED / ACTION | `pos.refund.approve` | "Refund approval: AR-14" / "Bill 1201 · Ali at POS 2" | same | `pos.refund_approval_resolved` |
| `pos.day_closed` | INFO | `pos.report.view` (not the closer) | "Day closed: 13 Dec" / "Closed by Ahmed · 23:41" | `/pos/reports/day?day=<id>`, no actions | — |

- **NEED facts / payload (in-app only, C.0.4 exception like POS-3 O-10):** `request_id`, `request_number`, `kind`, `order_number`, `token_no`, `table_name`, `counter_name`, `requested_by_name`, `bill_number` (refund), `summary`, `amount`, `bill_total_before`, `bill_total_after`, `reason`; the payload allow-list (`PAYLOAD_ALLOW_LIST`) lists exactly these. Dedupe `<type>:<request id>`; collapse one per request.
- **RESOLVE facts:** `request_id`, `request_number`, `outcome: 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | 'STALE'`, `by_name`, `at` (P1a `Resolution`, "Approved by Ahmed · 14:05"). No amount.
- **Lock-screen text** (P1b `lockScreenText`): "Discount approval needed" / "Cancel approval needed" / "Refund approval needed", body "AR-12 at POS 2". **No token** (`push-sender.ts` unchanged); the push opens the app (7.2).
- `pos.day_closed` facts: `day_id`, `business_date`, `closed_by_name`, `closed_at`; entity `POS_BUSINESS_DAY`; written in the close transaction; dedupe `pos.day_closed:<day id>`.
- POS-4 `pos.rider_overdue_resolved` facts: `outcome` widens to `'RECEIVED' | 'CANCELLED' | 'WRITTEN_OFF'` (a cancelled or written-off hand-over resolves its "rider late" alert; `counter_name` null for these two).
- Entity types: `POS_APPROVAL_REQUEST`, `POS_BUSINESS_DAY` (outbox writer `ENTITY_TYPES`; CHECKs 2.2 part 14). Events are written under the order's lock (the request's `entity_seq` in commit order, P1a).

---

## 12. Audit (same transaction as the change)

| Change | Row | Content |
|---|---|---|
| discount given / removed | `pos_money_audit` DISCOUNT / APPLY, REMOVE | order number, target, kind, value, base, amount, reason, requested by, approved by + request number / remove reason |
| cancellation | CANCELLATION / CANCEL | order number, scope, each line (label, quantity, value, stage, ticket), amount, wastage, reason, requested / approved by, refund number; + POS-2 `pos_order_audit` ORDER / DONE `via: 'CANCEL'` when it closes the order |
| refund | REFUND / REFUND | refund and bill numbers, parts (method, amount, reference, customer), tax share, shift, refunded by, approved by + request; with its cancellation (as above) |
| approval request | APPROVAL_REQUEST / REQUEST, APPROVE, REJECT, WITHDRAW, STALE | the action, amount, bill before / after, basis; at APPROVE the document id; at STALE the fingerprint now; decision note |
| rider write-off | RIDER_WRITEOFF / WRITE_OFF | number, rider, hand-overs (order, amount, day), change slips, totals, reason |
| "Seen" on a department screen | `kds_ticket_audit` CANCEL_SEEN | the ticket, the cancellation line ids, the screen (STATION session) or person |
| day closed | POS-2 DAY / DAY_CLOSE (unchanged) + the `pos.day_closed` notification | — |
| decision from a notification | `notification_action` (P1a) | channel (LIVE / CENTRE / PUSH-opened; never a lock-screen token), device, outcome |

Common: actor, role at that time, session, database time. POS-5's report (9) is the first reader of these audits' business facts (it reads the documents, not the audit rows) [technical].

---

## 13. Printing (80 mm; POS-3 10.1 mechanism; DEFAULT design)

- **Bill / receipt / unpaid bill** (POS-3 10.3, POS-4 13.3, extended): lines show the quantity left (fully cancelled lines are not printed); under a discounted line "Discount −100"; under the subtotal "Cancelled items −850" only on the unpaid bill (never on the customer's paid receipt: its subtotal is printed as items − cancelled) [DEFAULT]; "Discount 10 % −125" above the tax line; the tax line on the base after discount; **no reason printed**; a bill refunded in full prints a "REFUNDED" banner on reprints, a partly refunded one "Refunded Rs 300 (Refund 12)".
- **Refund slip** (after every refund, two copies: customer and shop [DEFAULT]): header; **"REFUND 12"**; "Bill 1201 · Order #1043 · Token 23"; date / time, counter, refunded by, approved by; the lines returned (if any); parts ("Cash 300", "Card 200 ref 4321", "Credit (udhaar) 850 — Ali Traders · outstanding now 0"); **"REFUND TOTAL Rs 500"** bold; "Includes GST Rs 68.97" when the bill had tax; reason; "Customer signature ________"; footer; reprint "DUPLICATE".
- **Rider write-off slip** (optional print from the Riders page): "WRITE-OFF 3", rider, orders and change, total, reason, by.
- **Department screens:** no print; the screen shows the cancel (14.5).
- **Day report:** 9.4.

---

## 14. Frontend (`src/features/pos/`, `src/features/kitchen-screen/`)

### 14.1 Routes and files (lazy, POS-2 … POS-4 pattern)

| Route / file | Screen | Chunk | Visible with |
|---|---|---|---|
| `/pos` Counter (extended) | order detail actions: **Discount**, **Cancel items**, **Cancel order**, **Refund** (paid); "Waiting for approval (AR-12)" panel with Withdraw; the cart's order discount (direct holders); board badges; approvals badge | `posOrder` | `pos.order.view` |
| `/pos/approvals` — `approvals/ApprovalsPage.tsx` | requests to decide (PENDING oldest first) and decided ones; the decision dialog with fresh figures | `posPay` | an approve code (own requests: a request code) |
| `/pos/reports/day` — `reports/DayReportPage.tsx` | the day report (9.4) | `posReport` (new) | `pos.report.view` |
| `approvals/DiscountDialog.tsx`, `CancelDialog.tsx`, `RefundDialog.tsx`, `DecisionDialog.tsx`, `WaitingPanel.tsx`; `pay/receipt/RefundSlip.tsx`, `reports/DaySummary80.tsx`; `approvals/discount-math.ts` (percent, base, counted amount: string / BigInt paisa, the 5.1 / 5.2 vectors) | shared | `posOrder` / `posPay` | — |
| `kitchen-screen/TicketCard.tsx`, `use-kds-board.ts` (extended) | cancelled lines, CANCELLED cards, "Seen" | `kitchen` | `kds.ticket.view` |

Navigation, section "POS": … · Approvals (badge: PENDING the caller may decide, from start data and refreshed on approval notifications) · Day report (Owner / Manager).

### 14.2 Discount dialog

From the order detail (unpaid, not with a rider, not cancelled) and, for direct holders, the cart. Target: "Whole order" (default) or a line picker (item / deal lines with what is left; deal parts not offered); kind toggle **% / Rs**; quick 5 % · 10 % · 15 % · 100 % ("Free"); value field; live "Discount Rs 255 · New total Rs 2,295" computed with `discount-math.ts` and the order's figures; reason (required; chips "Regular customer", "Complaint", "Staff meal", "Owner's guest"). Button **"Give discount"** (direct) or **"Ask for approval"** (request) per `start.can.discount`. Sends `expected_amount`. `DISCOUNT_CHANGED` re-reads the order and shows the new figures; `APPROVAL_PENDING` shows the waiting request; `DISCOUNT_EXISTS` offers "Remove the current discount". Active discounts are listed in the order detail with **Remove** (reason).

### 14.3 Cancel dialog

"Cancel items": the lines with what is left, a quantity stepper per item line (0 … left), deals as one tick (with their parts listed), the kitchen state per line ("In kitchen", **"Ready — food made, will be wastage"** in amber, "Served"); a discounted line only whole (the stepper jumps to all, with "Its discount is removed"); "Cancel order" = everything; value "Rs 850 · New total Rs 1,445"; reason (chips "Customer changed mind", "Wrong item", "Customer left", "Took too long"). **"Cancel now"** / **"Ask for approval"**. A paid order shows **"Refund"** instead. An order out with a rider offers only "Cancel order (customer refused)".

### 14.4 Refund dialog (paid bill)

Opened from a paid order, the bill (unpaid list's paid tab, bill search by number) or the receipt reprint. Shows the bill (number, total, parts with what is left of each, refunds so far, "Refundable Rs 765"). Optional "Items returned": the cancel picker (quantities; tells the kitchen when the order is not Done). Amount (default: the value of the returned items with their discount share, or the whole refundable; editable down); the split per payment part (proposed credit → card / online → cash, editable within each part's left; a reference per card / online part); cash shows "From my drawer (Rs 5,465)" and refuses above it; without an open shift the cash part is disabled ("Open your shift to refund cash"); reason. **"Refund"** / **"Ask for approval"** (a cash part names the requester's shift: "Cash will be paid from your drawer when approved; keep your shift open"). Prints the refund slip on success. `REFUNDABLE_CHANGED` re-reads.

### 14.5 Department screen (kitchen)

A line cancelled while the order is not Done: struck through with "CANCELLED" (or "2 → 1" for a partial cancel), the card gets a red band "Cancelled: 1 × Pizza Large" and plays the cancel sound (distinct from the new-order sound) [DEFAULT]; button **"Seen"** (large, ≥ 56 px) → `POST /api/kds/tickets/:id/ack-cancel`; a CANCELLED card stays (grey, red band) until Seen, then leaves; a ticket whose remaining lines are all Ready moves to the Ready column. Works for STATION logins (own department) and people with `kds.ticket.ready`. Offline / retry as POS-2 (the ack is idempotent).

### 14.6 Waiting and the approver

- **Requester:** the order shows "Waiting for approval: 10 % discount (AR-12)" (board badge from `pending_approval`); the waiting panel: summary, "Withdraw", for a refund with cash "Keep your shift open". On the outcome (live row + resolve notification): APPROVED → the order re-reads, the refund slip prints (refund); REJECTED → "Not approved by Ahmed: <note>"; STALE → "The order changed — ask again" with the dialog pre-filled and fresh figures.
- **Approver:** the notification row's Approve / Reject (POS-3 `ApprovalActions` pattern: Approve opens the decision dialog first), `/pos/approvals`, or the push link: the decision dialog reads the request fresh (7.2) and shows the bill now / after, the reason, for a refund the requester's drawer; **Approve** / **Reject** (note); `ALREADY_DECIDED` → "Already approved by Bilal · 14:05" as the outcome; `APPROVAL_STALE` → "The order changed; it cannot be approved" (the request closes); the action's own 409 (e.g. drawer) → the message with "The request stays open".

### 14.7 Riders page (POS-4 14.6, extended)

Per rider with orders or change out, for `pos.rider.writeoff`: **"Write off…"** → a dialog listing his OUT orders and change (tick each, totals, "Rs 1,150 will be written off as Imran's shortfall"), reason (required), a second confirmation; the write-off history tab. For an OUT order: **"Cancel order (customer refused)"** (the cancel dialog, ORDER scope).

### 14.8 Day close dialog, shifts, board

Day close (POS-4 14.8): a fifth list **"Requests waiting"** (AR number, kind, order, requester, age) with Open (approver) / Withdraw (own); after the close, "Open day report" for `pos.report.view`. My shift / Shifts: tile "Cash refunds", entries REFUND with the refund number; the "Not reviewed" rows show cash refunds beside cash out. Board: CANCELLED orders leave the board like Done; WRITTEN_OFF rows show "Written off (Imran)" in the history; badges "Discount waiting", "Cancel waiting", "Refund waiting".

---

## 15. Acceptance tests and speed

### 15.1 Database (done here, 2.6; to become `pos-discounts-db-postgres.test.ts`)

The happy path, the 84 refusals and 59 controls with the 28 value checks, the 12 races, the upgrade case and Down / Up of 2.6, as the runtime role with `runtime-grants.sql`; the money vectors of 5.1 / 5.2 / 5.4 against the database functions.

### 15.2 Backend (vitest; integration against `TEST_DATABASE_URL` in a per-run schema)

| Plan point / owner answer | Tests |
|---|---|
| 1 discount request (plan acc. 1, PKQ-10) | a Cashier asks 10 % with a reason → `202`, every holder of `pos.discount.approve` (Owner, Manager; not the Cashier) gets `pos.discount_approval_needed` on an open stream < 1 s with Approve / Reject, payload with the figures, title / body without amount or reason; pay later → `409 APPROVAL_PENDING`; Approve → the POS_ORDER row (`pending_approval` null) on the Cashier's stream < 1 s, the bill total lowered; Reject → unchanged, "Not approved by …" |
| 2 own request (plan acc. 2, PKQ-10) | a Manager whose `pos.discount.approve` an Owner blocked asks; he cannot decide it (`403 OWN_APPROVAL_REQUEST`); a Manager with the code gives the discount directly (`201`, audit with no approver) |
| 3 cancellation of a sent line (plan acc. 3) | approved → the line struck on the department screen (KDS_TICKET `cancelled_quantity`, `cancel_alert`) < 1 s, "Seen" clears it, stage AFTER_READY when Ready ("food made"), the total recalculated, nothing deleted; a STATION of another department → `404`; a whole ticket cancelled → CANCELLED card, gone after Seen |
| 4 refund of a paid bill (plan acc. 4) | a cash + credit bill: refund approved → a REFUND cash entry in the refunding cashier's shift (expected cash down), a REVERSAL in the customer's ledger (outstanding down, advance if paid), the bill unchanged and shown "REFUNDED" when complete; above the drawer → `409 REFUND_EXCEEDS_DRAWER`; card part with a reference; tax share vectors through the API = the database function |
| 5 delivery order with a rider (plan acc. 5) | whole cancel of an OUT order → hand-over CANCELLED, POS_RIDER row lower < 1 s, the "rider late" alert resolved CANCELLED; LINES → `409 ORDER_WITH_RIDER`; O-21 write-off by a Manager → WRITTEN_OFF, outstanding down, the order unpayable (`409 ORDER_WRITTEN_OFF`), the change written off cannot be received; a Cashier → `403` |
| 6 two approvers (plan acc. 6) | `Promise.all` of two Approves → one `200`, the other `409 ALREADY_DECIDED` "Already approved by …", one document; approve + withdraw at once → one wins |
| 7 day close (plan acc. 7) | a waiting request → `409 DAY_HAS_PENDING_APPROVALS` with the five lists; after deciding → closed, `pos.day_closed` to `pos.report.view` holders (not a Cashier), the next day's tokens from 1; a Cashier closes it without seeing the report; orders cancelled whole and written off do not block |
| 8 report (plan acc. 8, PKQ-11) | for a seeded day: sales by method = the payments; expected cash per shift = its account; counted, difference, closed by, reviewed by per shift; credit bills and collections by customer; every discount / cancellation / refund / charge change with requester, approver, reason; items sold − cancelled = net; sales by POS use the order's counter, cash the bill's shift (a rider bill received at POS 2); a carried order's sale in its own day, its cash in the receiving day (O-22); the report of a closed day unchanged after the rider pays next day; `403` without `pos.report.view`; CSV of each section (header, BOM, money format) |
| Stale | items added (or a charge change) after a request → Approve answers `409 APPROVAL_STALE`, the request STALE (committed), resolve STALE, the cashier's row back to normal |
| Discounts | AMOUNT above base → `409 DISCOUNT_TOO_LARGE`; 101 % → `400`; a deal part → `409 LINE_NOT_DISCOUNTABLE`; second → `409 DISCOUNT_EXISTS`; `expected_amount` stale → `409 DISCOUNT_CHANGED`; remove (Cashier, reason) → bill up; the 5.1 vectors with tax on through Pay later; Pay & Send with `discount` (Manager) → the bill carries it; a Cashier's Pay & Send with `discount` → `403` |
| Cancellations | more than left → `409 QUANTITY_EXCEEDS_LEFT`; a discounted line partly → `409 LINE_HAS_DISCOUNT`; all lines → becomes ORDER; a paid order → `409 ORDER_ALREADY_PAID` (refund instead); a Done unpaid dine-in → AFTER_DONE, nothing to the kitchen; the order READY when its last NEW line is cancelled |
| Retry | the same key twice on each of the four POST routes → one document / one request, `Idempotent-Replay: true`, no second event; another body → `409 IDEMPOTENCY_CONFLICT` |
| Live rows | for every new route the POS_ORDER row equals `GET /api/pos/orders/:id`'s row; worst cases ≤ 1 024 bytes (POS_ORDER with `pending_approval` and every text at its maximum); KDS_TICKET carries no price |
| Audit | every route writes exactly the rows of 12 in its transaction |
| Branch / permissions | other branch's ids → 404 on every `:id` route; each route `403` without its codes; Cashier seed has the three request codes, Manager all eight |
| Upgrade | a POS-4 closed day with bills and a carried hand-over: report, lists and reads work (cancelled / discount 0) |

### 15.3 Frontend (vitest + Testing Library, `fetch` stubbed)

Discount dialog (percent / amount, quick buttons, live total with `discount-math.ts` vectors, reason required, Give / Ask per `start.can`, `DISCOUNT_CHANGED` re-read, Remove). Cancel dialog (steppers ≤ left, deal whole, discounted line whole, "Ready — wastage" mark, whole order, paid → Refund, rider → order only). Refund dialog (split proposal, per-part limits, drawer limit, no shift → cash disabled, reference, items returned, slip printed once). Waiting panel (Withdraw; outcomes APPROVED / REJECTED / STALE from the live row and the resolve). Approvals page and decision dialog (fresh read, stale banner, `ALREADY_DECIDED` as outcome, drawer for refunds, notification Approve opens the dialog). Kitchen card (struck line, "2 → 1", red band, Seen, CANCELLED card leaves after Seen, sound once). Riders write-off dialog (ticks, totals, second confirmation). Day close (fifth list). Day report page (sections, totals, print summary snapshot, A4 print, CSV download link, "so far" on the OPEN day, `403` page without the code). Receipt snapshots: bill with line and order discounts and the tax on the discounted base; unpaid bill with "Cancelled items"; refund slip (cash + credit, tax share, DUPLICATE); 80 mm day summary.

### 15.4 Speed (ADR-0021 D-03; QA states the data volume)

| Check | Target |
|---|---|
| Request → approvers' notification on an open stream; decision → the requester's POS_ORDER row | < 1 s p95 (plan acc. 9) |
| Cancellation → KDS_TICKET card on the department stream | < 1 s p95 |
| Discount / cancellation / refund / decision, HTTP localhost (40 runs each) | < 200 ms p95 (database part ≤ 35 ms p95, 2.6) |
| `GET /api/pos/reports/day` for a day with **1 500 orders** (≈ 4 000 lines, 1 300 bills, 150 discounts, 100 cancellations, 30 refunds), 3 such days in the database | **< 1 s** (task); expected < 300 ms p95 (database part ≈ 50 ms, 2.6) |
| CSV of the items section of that day | < 1 s |
| `GET /api/pos/approval-requests/:id` with `now` | < 200 ms p95 |

Data: POS-3 / POS-4 volumes (1 500 orders a day, 400 menu items, 30 riders) + the POS-5 volume above.

---

## 16. Parallel build split

All agents work from this file only; a shape change needs the Master. File ownership as POS-4.

**Backend (`feat/pos-5-be`)**
1. Migration `202612160010_pos_discounts_cancels_refunds.sql` = 2.2 verbatim (extract by script); grants 2.3 appended to `scripts/runtime-grants.sql`; `scripts/pre-update-check.sql` gets a **POS-5 block** (while `pos_rider` exists and `pos_discount` does not, an OPEN day prints "A business day is open: close it in POS (Business days) before this update"; the POS-4 block's pattern) [technical].
2. Identity: codes, requires, catalog groups, Cashier starting codes (4.1); `APPROVER_CODES` += the three approve codes (approval phone only).
3. Platform / notifications: `ENTITY_TYPES` += `POS_APPROVAL_REQUEST`, `POS_BUSINESS_DAY`; the seven event definitions, payload allow-list, lock-screen texts (11); `pos.rider_overdue_resolved` outcome widened.
4. POS domain: `discount-math` in `bill-math.ts` (`computeBill` with cancelled / discount, `discountAmount`, `refundTax`: same formulas as the database, vectors 5.1 / 5.2 / 5.4), `approval-types.ts`, `approval-schemas.ts`, `approval-events.ts`, `report-types.ts`; `order-live.ts` (POS_ORDER `payment_state` values, `pending_approval`; KDS_TICKET `CANCELLED`, `cancelled_quantity`, `cancel_alert`).
5. POS application / persistence: 8 (`discount-write.ts`, `cancel-write.ts`, `refund-write.ts`, `approval-store.ts`, `rider-writeoff.ts`, `kds-cancel-ack.ts`, `report-sql.ts` with 9.3, `report-csv.ts`, `pos5-race.ts`); routes `api/register-pos-approvals.ts` (discounts, cancellations, refunds, approval requests, reports) and the ack route in the KDS routes; POS-2 / POS-3 / POS-4 files changed additively: `order-sql.ts` / `ORDER_ROW_SELECT` (states, `pending_approval`, `items_total` after cancellations, tickets not CANCELLED, `PosOrder` figures / discounts / cancellations / refunds / request, lines with cancelled / left), KDS board and card SQL (CANCELLED tickets with unseen cancels, `cancelled_quantity`, `cancel_alert`), `bill-write.ts` (`cancelledTotal`, `discountTotal`), `pay-and-send.ts` / `pg-pos-payment-repository.ts` (APPROVAL_PENDING / ORDER_CANCELLED / ORDER_WRITTEN_OFF, the order `discount` of Pay & Send / Send), `credit-request-store.ts` (APPROVAL_PENDING), `receipt-sql.ts` (discount lines, quantities left, refunds), `shift-sql.ts` (REFUND entries, `cash_refunds`, `refunds_by_method`, `cash_refund_total`, `SHIFT_HAS_PENDING_REFUND`), `rider-handover.ts` (snapshot `cancelled_total` / `discount_total`; APPROVAL_PENDING; ORDER_CANCELLED), `rider-receipt.ts` (bill from the snapshot incl. cancelled / discount), **`rider-sql.ts` and every "change not back" query: `AND NOT EXISTS (writeoff line of the slip)`** (outstanding, RidersOut confirm and digest, receive dialog), `pg-pos-order-repository.ts` (day close: pending approvals list, `pos.day_closed`, unpaid without cancelled / written-off).
6. POS-2 … POS-4 tests touched (additive): the board row keys (`pending_approval`), the KDS card keys, the day-close tests (five lists), the permission tests (seeds), the name-key / migration-list tests (one more migration), the POS-3 / POS-4 database tests reading re-created function messages (texts unchanged except the ticket and line guards' new branches).
7. Tests of 15.1 / 15.2; the speed run 15.4; `npm run db:reference`; `typecheck`, `lint`, `test`.

**Frontend-POS (`feat/pos-5-fe`)** — owns every POS and kitchen-screen frontend file
1. `types.ts` (6.2, 9.1), `api.ts`, `messages.ts` (every new code), `money.ts` (`computeBill` with cancelled / discount; `discount-math.ts`; refund tax share), the dialogs (14.2 – 14.4), waiting panel and approvals page (14.6), kitchen card (14.5), riders write-off (14.7), day close / shifts / board (14.8), day report page and prints (9.4, 13), nav / routes, `src/test/permissions.ts`, live handling (POS_ORDER `pending_approval`, KDS_TICKET cancel fields), the three approval notification rows (Approve opens the dialog) and `pos.day_closed` (INFO, link).
2. Tests of 15.3; `typecheck`, `lint`, `test`, `build`.

**Stubs until the backend is merged:** `fetch-routes.ts` and typed fixtures; live events with `dispatchLiveData`; notifications with the existing helpers.

**Merge order:** backend → frontend. QA and Security / Review per AGENTS.md; a **Security / Review design check of this contract before build** is recommended (money paths: direct vs request, stale approvals, refunds and the drawer, the write-off, the in-app payload exception), as for POS-3 and POS-4. Running the migration on `erp_local` or the restaurant server needs the owner's approval.

---

## 17. Open points (each with the default used in this contract)

Items marked **Owner** need the owner (a question in Roman Urdu with the recommended answer is given); the rest are technical or follow an approved rule.

| # | Point | Default used | Who |
|---|---|---|---|
| O-1 | Refunds have their own pair of codes (`pos.refund.request` Cashier, `pos.refund.approve` Owner / Manager), so an Owner can take refunds from one Manager without taking cancels; PKQ-10 applies to them as "cancel after payment" | As stated (4.1) | Master |
| O-2 | A refund goes back by the method it was paid with (a card payment is never refunded in cash) | As stated (5.4) | **Owner** — "Card ya JazzCash se diye gaye paise refund par cash mein wapas diye ja sakte hain?" Options: **"Nahi, usi tareeqe se wapas (Recommended)"** — "Card ka card par, JazzCash ka JazzCash par; cash drawer ka hisaab saaf rahe."; "Haan, Manager ki manzoori se cash bhi" |
| O-3 | Any earlier day's bill may be refunded today (no time limit); the refund is today's money | As stated | **Owner** — "Kitne purane bill ka refund ho sakta hai?" Options: **"Koi had nahi, har refund manzoori aur record ke saath (Recommended)"**; "Sirf usi din ka bill"; "Sirf 7 din tak" |
| O-4 | A credit refund after the customer paid leaves an advance, also for a customer no longer allowed credit | As stated (5.4) | Master |
| O-5 | Money a rider brings after his write-off is a cash in with a reason; the write-off stays | As stated (5.5) | Master |
| O-6 | Food cancelled before the kitchen pressed Ready is not counted as wastage, even if cooking had started | As stated (5.3, R-74) | **Owner** — "Kitchen ne Ready dabane se pehle order cancel ho jaye (khana shayad ban raha tha), to kya use zaya (wastage) likha jaye?" Options: **"Nahi, sirf Ready ke baad wala zaya (Recommended)"** — "Department ki roz ki ginti ka farq baqi zaya khud dikha dega (PKQ-21)."; "Haan, cashier tick kare 'khana ban chuka tha'" |
| O-7 | A deal is cancelled whole (not one of its pizzas) | As stated | Master |
| O-8 | An order discount (percent or amount) is fixed when given and only goes down when lines are cancelled; never on the delivery charge (PKQ-41 changes that) | As stated (5.2) | Master |
| O-9 | Requests never expire; they block the day close and (refund with cash) the requester's shift | As stated; escalation P1c later (POS-35) | Master |
| O-10 | While a request waits: no payment, hand-over or other request on that order; items may be added (the request becomes stale) | As stated (3.5) | Master |
| O-11 | Removing a discount needs no approval (it raises the bill), with a reason | As stated | Master |
| O-12 | "Sales by cashier" = who took the order (`taken_by`); money per shift = who received it | As stated (9.2) | Master |
| O-13 | The report is computed on demand, nothing stored at close; a closed day's riders and credit "as at the close" are computed from timestamps | As stated (9.2); the plan's "stored summary" (acc. 7, 9) is not needed for speed (≈ 50 ms) | Master |
| O-14 | Discount reasons and the refund reason are not printed on the customer's receipt | As stated (13) | Master |
| O-15 | A paid order is cancelled only together with a refund (amount ≥ 0.01) | As stated (5.3) | Master |
| O-16 | Write-off shortfall is only recorded; recovering it from the rider (salary) is outside the ERP for now | As stated (1.2) | **Owner** — "Rider jo paise ya khula wapas na laye aur Manager write-off kare, us ka kya ho?" Options: **"Sirf record ho, report mein nazar aaye (Recommended)"** — "Tankhwah se katna baad mein, ERP ke bahar."; "Rider ke khate mein qarz ban kar rahe" (needs a rider ledger, Delivery module) |
| O-17 | Pay & Send may carry an order discount only for a direct holder (Manager / Owner) | As stated (5.2) | Master |
| O-18 | Refund slips print two copies (customer and shop) | As stated (13) | Master |
| O-19 | The cancel sound on the department screen is a new sound, distinct from the new-order sound | As stated (14.5) | Master |
| O-20 | `pos.report.view` only for Owner / Manager; a Cashier who closes the day does not see it (R-75 DEFAULT) | As stated | Master; the Owner may give it on the matrix |
