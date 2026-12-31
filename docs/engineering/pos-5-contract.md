# POS-5 contract: discounts, cancellations, refunds of paid bills, approvals, the rider write-off, the day-close report

Status: **DESIGN + CONTRACT for the parallel build** (Backend, Frontend-POS), **revision 3** (2026-12-13: revision 2 = the owner's answers PKQ-66 … PKQ-70 to the open points O-2, O-3, O-6, O-16, and the Security / Design review of 2f8f2c0 applied — section 18; revision 3 = the independent re-check of 5b1b48a applied — N-1, MINOR A … F and the nits, with the Master's decisions — section 19). Nothing here is built yet.
Date: 2026-12-13. Author: Architect / DB agent for the Master. Branch `feat/pos-5` (from `feat/pos-4` 7497004; POS-4 is now merged on main at 06be95f, and main was merged into `feat/pos-5` at 93afc9b).
Binding sources: [pos-kds-purchaser-plan.md](pos-kds-purchaser-plan.md) (A.7 point 4, B.7 R-70 … R-76, R-47, R-74, R-85 / R-86 / R-88, C.0.4, C.0.5, the POS-5 section and its acceptance 1 – 9; names and columns may change, rules may not); [pos-4-contract.md](pos-4-contract.md) (all, incl. 1.2 hooks, 2.4 lock order, 5.4 "sales vs cash", 12, O-21, O-22 and the build / integration notes 19 – 21); [pos-3-contract.md](pos-3-contract.md) (1.2 hooks, 2.4, 5.1 tax algorithm, 6.1 idempotency, 7 `writeBill`, 9.2 credit approval, 17 – 21); [pos-2-contract.md](pos-2-contract.md) (3.8, 6.7 Done, 12.3 "Cancellation and Seen (POS-5)"); the POS-2 … POS-4 code in `backend/src/pos` and `frontend/src/features/pos`; [live-data-events-contract.md](live-data-events-contract.md); [notifications-p1a-contract.md](notifications-p1a-contract.md), [notifications-p1b-contract.md](notifications-p1b-contract.md); [pos-waiter-kitchen-module.md](../requirements/pos-waiter-kitchen-module.md) (POS-20, POS-29, POS-31 … POS-36, POS-43); ADR-0005 (separation of duties), ADR-0014 / ADR-0015, ADR-0020 D-03, ADR-0021 (speed), ADR-0022 (LAN).

Marks: **[technical]** = a routine technical choice made here; **[DEFAULT]** = a business-facing default chosen by the Architect or the Master as the safest reading, which the Master (and the owner) may change; every DEFAULT is listed in section 17. Rule ids (R-nn, PKQ-nn) are the plan's.

Contents: 0 Owner answers · 1 Scope · 2 Database (exact SQL) · 3 Rules and where each is enforced · 4 Roles and permissions · 5 Money rules · 6 API · 7 The approval request · 8 Units of work · 9 The day-close report · 10 Live data · 11 Notifications · 12 Audit · 13 Printing · 14 Frontend · 15 Acceptance tests and speed · 16 Parallel build split · 17 Open points · 18 Security design review of 2f8f2c0 — how each finding is applied · 19 Re-check of 5b1b48a — how each finding is applied.

---

## 0. Owner answers this contract is built on

| Point | Owner's answer | Effect here |
|---|---|---|
| **PKQ-10** (2026-12-13, question form of about 15:40) | "Discount / cancel: Manager khud counter par ho to bina kisi doosre ki manzoori ke kar sake?" Options: "Haan, wajah ke saath (Recommended)" — description: "Record ke saath. Cashier hamesha manzoori le. Koi apni request khud approve na kare."; "Manager ko bhi Owner ki manzoori". Picked **"Haan, wajah ke saath (Recommended)"** | CONFIRMED: (a) a Manager / Owner at the counter discounts or cancels **directly**, with a reason, recorded (who, when, why, how much); (b) a **Cashier always asks**: an approval request goes to Owner / Manager through the P1 notifications (in-app decision with fresh figures; no lock-screen money decision, POS-3 Security M-2); (c) **nobody approves his own request** (database CHECK). DEFAULT (Master): "Manager / Owner" = a holder of the approve code of that action (`pos.discount.approve`, `pos.cancel.approve`, `pos.refund.approve`; Owner and Manager start with them, an Owner can take one from a Manager on the matrix); a refund of a paid bill is a cancellation after payment and follows the same rule with its own pair of codes (4.1, O-1) |
| **PKQ-11** (2026-12-13, same form) | "Din band par kaun si reports chahiyen?" (several picks allowed) Options: "Bikri: POS, cashier, order type" — description: "Takeaway/dine-in/delivery, har POS aur cashier ki bikri."; "Payment ke tareeqe + cash" — description: "Cash, card, JazzCash, udhaar; har shift ka cash aur farq."; "Discount, cancel, delivery charge badle" — description: "Kis ne, kab, kyun."; "Items ki bikri + riders/udhaar baqaya" — description: "Kaun sa item kitna bika; rider aur udhaar ka baqaya." Picked **all four** (OWNER-QUESTIONS.md and the plan B.10, "Answered 2026-12-13, visual direction and order of work") | CONFIRMED: the day-close report has exactly these four sections (9). DEFAULT (Master): one screen / A4 detail report and an 80 mm printed summary, computed on demand from the day's records (fast SQL, nothing stored), visible to `pos.report.view` (Owner, Manager; R-75: a Cashier who closes the day sees the blockers, not the report); CSV export of each section |
| PKQ-21 (2026-12-10) | "Jab bikri se stock kam hoga, to Lower Kitchen ki rozana ginti ka farq sirf zaya/kami (wastage) dikhayega. Theek hai?" — "Haan, theek (Recommended)" | Read with PKQ-68 / PKQ-69 (below): a cancellation is **never wastage by itself**; food already made is kept as a **spare** for another customer; only a spare a Manager marks Wasted (or one left unused at day close) is "Unused spare (counted as wastage)". POS-5 writes no stock; the R-88 hook is 5.3 |
| PKQ-27 (2026-12-11) | "Naya chhota order banayein" — "Paid bill kabhi nahi badalta; naya token, naya bill." | A paid bill row is **never touched** by POS-5: a refund is a new numbered document linked to the bill and to the payment parts it reverses; a "void" is a bill refunded in full (derived, not a status) |
| PKQ-41 (2026-12-12) | "Haan, cashier badal sake" — "Wajah likh kar, record ke saath." | The delivery charge changes (POS-4 `pos_delivery_charge_change`) are listed in report section (3) with who, when, why, old and new; a **decrease after an unpaid bill was printed** needs the changer's confirmation (`printed_bill_ack`, else `409 UNPAID_BILL_PRINTED`) and is flagged in the report — the POS-4 route changes in the POS-5 build (6.16; re-check N-1, DEFAULT (Master); owner question PKQ-80 open, 17 O-29) |
| PKQ-43 (2026-12-12) | "Manager din band kar sake (Recommended)" | Carried rider orders: their sale counts in the order's day, their cash in the day the rider pays (O-22 decided, 5.7); a rider who never returns is written off by a Manager / Owner (O-21 designed, 5.5) |
| PKQ-07 (2026-12-11) | "Tax abhi ni ha magr bad ma lagna ga" | Tax is off now; when it is on, the **discount is taken before tax** (5.1, vectors), and a refund carries its share of the bill's tax (5.4) |
| PKQ-28 (2026-12-11) | "Cashier bhi" (day close) | A Cashier still closes the day; POS-5 adds "no request waiting" to the refusals (R-75) |
| **PKQ-66** (O-2; form of 2026-12-13) | "Card ya JazzCash se diye gaye paise refund par cash mein wapas diye ja sakte hain?" Options: "Nahi, usi tareeqe se wapas (Recommended)" — description: "Card ka refund card/JazzCash par; drawer se cash nahi nikalta, chori ka rasta band."; "Haan, Manager ijazat se cash" — description: "Manager/Owner manzoor kare to cash drawer se wapas." Picked **"Haan, Manager ijazat se cash"** (not the recommendation) | CONFIRMED: money paid by card or JazzCash may be given back in cash from the drawer when a Manager / Owner allows it. DEFAULT (Master): only with an approver holding `pos.refund.approve`, never self-approved, reason required — a Cashier **asks** (approval request), an approver acts directly with a reason; the cash still comes out of the refunding cashier's own open shift and never above the drawer; the part records the original method (`method_kind`) and the paid-out method (`payout_kind`); the day report shows it separately as **"Card/JazzCash refunded as cash"**; a credit (udhaar) part is never paid out in cash (5.4) |
| **PKQ-67** (O-3; same form) | "Kitne purane bill ka refund ho sakta hai?" Options: "Koi had nahi, har refund manzoori aur record ke saath (Recommended)"; "Sirf aaj ke bill" — description: "Din band hone ke baad refund nahi."; "Sirf 7 din tak" — description: "Hafte se purane bill ka refund nahi." Picked **"Sirf 7 din tak"** (not the recommendation) | CONFIRMED: a bill older than a week is not refunded. DEFAULT (Master): counted in business days, inclusive — a bill of business date D is refunded only while the refund's business day (the OPEN day, a Karachi date) is ≤ D + 7 (bill of 1 Nov → last refund day 8 Nov; on 9 Nov refused), **and** only while today's Karachi date is ≤ the bill's payment date (Karachi) + 7 (revision 3, re-check MINOR C: a day opened for a wrong date cannot stretch the week; a business day is never opened for a date after today or before the branch's latest day); a carried rider order is billed when the rider pays, so its 7 days count from that payment; API `409 REFUND_TOO_OLD` and a database refusal; for everyone, the Owner included; no override (5.4) |
| **PKQ-68** (O-6; same form) | "Kitchen ne Ready dabane se pehle order cancel ho jaye (khana shayad ban raha tha), to kya use zaya (wastage) likha jaye?" Options: "Nahi, sirf Ready ke baad wala zaya (Recommended)"; "Haan, kitchen ko bheja hua har cancel zaya". The owner **typed**: "ni zaya ni wo dosry kisi ko serve o sakta ha" | CONFIRMED: food cancelled before Ready is not wastage; it can be served to someone else. Nothing is recorded for it beyond the cancellation (stage BEFORE_READY) |
| **PKQ-69** (O-6 follow-up; same form) | "Aap ne kaha Ready se pehle cancel hua khana zaya nahi, kisi aur ko serve ho sakta hai. Agar kitchen Ready daba chuka ho (khana tayyar pada hai) aur phir order cancel ho, to?" Options: "Kisi aur ko serve ho sake, zaya na likho (Recommended)" — description: "Department screen par 'Cancel — dobara istemal' dikhe; agle order mein lag jaye, zaya nahi."; "Ready ke baad wala zaya"; "Kitchen/Manager har dafa chune". The owner **typed**: "yar agar tyr ni howa to koi masla ni agr tayar ho gya to kisi aor customer ko dia ja sakta ha" | CONFIRMED: food cancelled after it was made is not wastage either: it can be given to another customer. DEFAULT (Master): no cancellation is wastage by itself; an AFTER_READY cancel (and an AFTER_DONE cancel whose food came back) creates a **spare** (department, item, size, quantity; no stock reversal); the department screen shows "Spare: 2 × Chicken Biryani (cancelled #45)"; **"Use spare"** marks a new line of the same item and size Ready from it and links it (POS-6 deducts nothing for a linked line); a spare not used is marked **Wasted** by a Manager with a reason; spares still open at day close are listed in the close dialog, do not block it and are closed as wasted ("Unused at day close"); the report shows them as "Unused spare (counted as wastage)" at the cancelled line's selling price — a spare of a **deal part** (its line is valued 0) at its size's menu price current at the report's moment (Master decision, re-check MINOR D); a rider-out whole cancel follows the same rule unless the food stayed with the rider (5.3) |
| **PKQ-70** (O-16; same form) | "Rider jo paise ya khula wapas na laye aur Manager write-off kare, us ka kya ho?" Options: "Sirf record ho, report mein nazar aaye (Recommended)" — description: "Rider ke naam record aur din ki report mein; tankhwah se katoti baad mein HR mein."; "Rider ke khate mein qarz ban jaye" — description: "Rider par baqaya chalta rahe jab tak woh ada na kare." The owner **typed**: "a aorb dono" | CONFIRMED: both — the write-off is recorded and shown in the report, **and** it becomes the rider's debt until he pays it. DEFAULT (Master): debt = Σ his write-offs − Σ his debt payments (never stored); he pays at any POS: cash into the receiving cashier's own shift, linked to a numbered debt payment (not a bare cash in), idempotent, receipt printed, never more than he owes; the Riders page shows "Owes from write-off Rs …"; switching off a rider who owes warns but is allowed; salary deduction is HR's, later (note only); written-off orders stay sold-but-unpaid in the order's day; a debt payment is cash in the day it is received (5.5) |

PKQ-10 and PKQ-11 were asked in the owner's question form of 2026-12-13 at about 15:40 (with the visual direction and the order of work; recorded in OWNER-QUESTIONS.md and the plan B.10 as "Answered 2026-12-13, visual direction and order of work", and in [pos-waiter-kitchen-module.md](../requirements/pos-waiter-kitchen-module.md) "Owner answers 2026-12-13 (visual direction, order of work, POS-5)"); PKQ-66 … PKQ-70 in the owner's question form of 2026-12-13 on this contract's open points ("Owner answers 2026-12-13, POS-5 open points (question form)"). Only the question, the options shown, the picked option (or the typed text) are CONFIRMED, everything else in the Effect column is DEFAULT (Master). PKQ-71 (O-23) and PKQ-80 (the delivery-charge decrease after a print) were asked on 2026-12-13 and not answered: they stay open, their DEFAULT is built (17). O-1 (a Manager refunds directly, cash included, with a reason) stays DEFAULT, consistent with PKQ-10 and PKQ-66.

The earlier answers stand: PKQ-05 (Pay & Send; send first, pay later), PKQ-06 / PKQ-36 (the cashier closes his own shift seeing the figures; a difference needs a reason), PKQ-08 / PKQ-32 … PKQ-38 (credit and its approval), PKQ-09 / PKQ-39 … PKQ-43 (riders), PKQ-29 (screens stay signed in).

---

## 1. Scope

### 1.1 In scope

**Discounts** (R-70, POS-33): AMOUNT or PERCENT, on one item or deal line, or on the whole order (its items after cancellations and line discounts; never the delivery charge), **before payment only** (after payment: a refund); one active discount per line and one per order; removable while unpaid; 100 % = complimentary. **Cancellations** (R-37, R-70, R-74, POS-31): of a quantity of an item line, of a whole deal (with its parts), or of the whole order; **before the kitchen made it** (BEFORE_READY), **after** (AFTER_READY: the food is kept as a **spare** for another customer, PKQ-69), or after hand-over (AFTER_DONE: a spare when the food came back); a spare is used for a new line of the same item ("Use spare") or marked Wasted by a Manager (unused at day close: wasted by the close); the department screen shows the cancel (struck through, quantity reduced, alert and sound) until **"Seen"**; an order out with a rider is cancelled only as a whole and leaves his outstanding (plan acceptance 5). **Refunds of paid bills** (R-46, POS-29, POS-32): full or partial, of a bill **at most 7 business days old** (PKQ-67), one part per payment part reversed (same method, or a card / JazzCash part paid out **in cash with an approver's permission**, PKQ-66); **cash out of the refunding cashier's own open shift, never more than the drawer**; credit back into the customer's ledger (REVERSAL); card / online recorded with a reference; optionally with a cancellation of the lines that came back (the kitchen sees it when the order is not Done). **Approval requests** (R-71, R-73, PKQ-10): DISCOUNT / CANCEL / REFUND, PENDING → APPROVED / REJECTED / WITHDRAWN / STALE, one waiting request per order, re-checked under lock against the order as it was when asked, idempotent decisions, in-app approval with fresh figures, notifications to the approvers. **Rider write-off** (POS-4 O-21): a Manager / Owner writes off the OUT orders and the unreturned change of a rider who never came back, with a reason; the amount becomes the **rider's debt** (PKQ-70), paid back at any POS. **Unpaid-bill prints** are recorded (Security review M-3) so that a discount, a cancellation or a delivery-charge decrease after one (re-check N-1: the same theft path) is shown to the approver, confirmed by a direct actor and flagged in the report. **Day close** (R-75): refused while any request waits; the "day closed" notification. **The day-close report** (PKQ-11, R-76): sales by POS / cashier / order type; payment methods, cash and every shift's difference; discounts, cancellations, refunds, delivery-charge changes, write-offs and decisions (who, when, why); item sales; riders' and credit outstanding; screen / A4 detail, 80 mm summary, CSV.

### 1.2 Out of scope (and the hook left for each)

| Out | Slice | Hook |
|---|---|---|
| Stock effect of cancellations and spares (R-88) | POS-6 | PKQ-69 replaces the R-88 reversal: food cancelled after Ready is **not** reversed (it stays made, as a spare). POS-6 deducts a line at its Ready (`ready_seq`) for the quantity left then; a cancellation line BEFORE_READY needs nothing (never deducted); an AFTER_READY / AFTER_DONE line keeps its deduction (the spare is that food); a line marked Ready **from a spare** (`pos_spare_use` with its `ready_seq`) is **not deducted** (its food was deducted at the first Ready); a spare marked Wasted needs nothing further (already deducted; it shows as wastage in the report and explains the count difference, R-86). Whichever of POS-5 / POS-6 is built second wires the call (plan POS-5 "Stock effect") |
| Discount limits per role without approval (POS-33 "who may give how much"); promo codes; loyalty | later (owner) | PKQ-10 makes every Cashier discount an approval; a limit would let the request route skip approval below a threshold (`pos_discount` unchanged) |
| Escalation of a request nobody decides (POS-34, POS-35) | P1c | requests never expire (O-9); the outbox events are the escalation points |
| Partial cancellation of a deal (one of its pizzas) | later | a deal is cancelled whole (O-7) |
| Salary deduction of a rider's debt | HR (Q-024) | PKQ-70: the debt lives in POS (`pos_rider_debt(rider)` = Σ write-offs − Σ `pos_rider_debt_payment`); HR may later read it and record a deduction as a debt payment of its own kind (note only) |
| Paying a customer's advance back in cash (POS-3 O-25) | later | a credit refund that leaves an advance stays an advance (5.4) |
| Multi-day and period (date range) reports (week, month), sales by department, export to Accounts | later (plan R-76 DEFAULT) | the day report's SQL takes one day; a period report groups the same statements over a range of days |
| Lock-screen (one-tap) approval of a discount / cancel / refund | later, if the owner asks | the P1b token CHECK stays `REQUISITION` only (POS-3 M-2) |

**Module:** POS (`backend/src/pos/`, `frontend/src/features/pos/`, `frontend/src/features/kitchen-screen/` for the "Seen" button). Platform changes (authorised here, additive): three approval event definitions with their resolves, `pos.day_closed`, `pos.rider_written_off` and `pos.refund_cash_payout` (INFO to Owners) (`notifications/domain/templates.ts`, payload allow-list, lock-screen text), the entity types `POS_APPROVAL_REQUEST`, `POS_BUSINESS_DAY`, `POS_RIDER_WRITEOFF` and `POS_REFUND` (outbox writer `ENTITY_TYPES`), the live type `KDS_SPARE` (live-data contract and writer), two STATION routes in `identity/api/station-guard.ts` `STATION_ALLOWED_ROUTES` (16 item 2), the Owner-only codes `pos.writeoff.alert` and `pos.refund.cash_alert`, `APPROVER_CODES` += the three approve codes (`identity/domain/approver.ts`, approval-phone eligibility only; the lock-screen Approve stays requisition-only), the POS_ORDER and KDS_TICKET strict live schemas (`pos/domain/order-live.ts`). POS-2 / POS-4 code changed by this slice (re-check N-1, MINOR C): the delivery-charge route (`pos/persistence/delivery-charge.ts`, `rider-schemas.ts` `ChargeChangeInput`, 6.16) and the day start's refusal mapping (`pg-pos-order-repository.ts` `startDay`, 6.10). Nothing from Inventory.

---

## 2. Database

### 2.1 Tables (summary)

| Table | Purpose | Key rules |
|---|---|---|
| `pos_discount` | one discount: order, line (or none = the order), AMOUNT / PERCENT, value, `base_amount` and `amount` fixed when given, reason, requested by, approved by + request (or both empty = direct), ACTIVE / REMOVED | insert: the order unpaid, not cancelled, never handed to a rider, no credit approval waiting, no other request waiting (unless it is the request it carries out); a line of the order that is ITEM / DEAL and not fully cancelled; base = what is left now; `amount` = `pos_discount_amount(base, kind, value)`; AMOUNT ≤ base; PERCENT ≤ 100; approver ≠ requester; one ACTIVE per line and one per order (unique indexes). Update: only ACTIVE → REMOVED once (who, why), while unpaid and not with a rider. Never deleted |
| `pos_cancellation` | one cancel action: order, scope LINES / ORDER, reason, amount (Σ lines), requested by, approved by + request, `refund_id` (paid order) | the order locked; no credit approval waiting; an unpaid order without a refund, a paid one only with a refund of this transaction; an order OUT with a rider only scope ORDER (its hand-over → CANCELLED in this transaction); not an order written off with its rider; one scope ORDER per order; at COMMIT: lines exist and add up, a cancelled deal took all its parts, ORDER left nothing and closed the order (Done), LINES left something, every ticket line fully cancelled before Done is CANCELLED, the order's kitchen status agrees with its tickets, no hand-over left OUT. Insert-only |
| `pos_cancellation_line` | one line it cancels: quantity, amount (selling value), `stage` BEFORE_READY / AFTER_READY / AFTER_DONE, `ready_seq`, `ticket_id` (when the screen must see it), "Seen" (`seen_by`, `seen_at`) | at most what is left of the line; a DEAL only whole, its parts only whole and with it; a discounted ITEM line only whole; amount, stage, ready_seq and ticket as the line is now; only "Seen" changes, once, by the line's department (a STATION of another department is refused with its own message); at COMMIT every AFTER_READY ITEM / DEAL-part line has its spare (PKQ-69); an approved cancellation cancels exactly the lines asked (M-1). Never deleted |
| `pos_spare` (new, PKQ-68 / PKQ-69) | food already made for a cancelled line: the cancellation line (one spare per line), the OPEN day, department, menu item, size, quantity; OPEN → USED / WASTED (closed by, at, reason) | insert: a cancellation line of this transaction, not BEFORE_READY, not a deal line (its parts carry the food), same department / item / size / quantity, in the OPEN day; update once: USED only when its uses add up to its quantity, WASTED only with uses < quantity and a reason, never by a STATION / KITCHEN user; a day does not close with an OPEN spare (the close wastes them first). Never deleted |
| `pos_spare_use` (new) | "Use spare": a spare given to a new line: spare, line, its `ready_seq`, quantity, used by | the spare OPEN (locked); the line not a deal line, of the same size, department and day, marked Ready **in this transaction by the same user** (`ready_seq` = the line's); the quantity = what is left of the line ≤ what is left of the spare; one use per (line, Ready); at COMMIT the spare is USED exactly when fully used. Insert-only |
| `pos_refund` | refund document REFUND n: bill, order, the OPEN day, the refunding cashier's shift (with a cash payout), refunded by, approved by + request, amount, `tax_amount` (its share), reason | the bill locked (refunds of one bill one at a time); the bill's business date ≥ the refund day's − 7 and its payment's Karachi date ≥ today's Karachi date − 7 (PKQ-67); Σ refunds ≤ bill total; `tax_amount` = `pos_refund_tax(…)`; the shift is the refunder's own open shift in the refund's day; approver ≠ refunder; an approved refund has the request's amount, bill and shift (M-1); at COMMIT: parts = amount, every cash payout is a REFUND cash entry, every credit part a REVERSAL ledger entry, an approved refund's parts = the request's parts (payment, amount, payout) and it has a cancellation exactly when one was asked. Insert-only, numbered |
| `pos_refund_part` | one part per payment part reversed: the payment, its method kind and name (and customer), amount, **`payout_kind`** (how it is paid back), reference | the payment belongs to the refunded bill; same kind / name / customer; `payout_kind` = the method, or CASH for a CARD / ONLINE part (PKQ-66; never for CREDIT); a reference only on a CARD / ONLINE payout; Σ parts of one payment ≤ its amount; a cash payout only with a shift. Insert-only |
| `pos_approval_request` | AR n: kind DISCOUNT / CANCEL / REFUND, order, bill (REFUND), shift (REFUND with cash), requested by, `action` (the exact body to carry out), amount, bill total before / after, `basis` (the order's fingerprint when asked), reason, status, decided by / at / in which transaction, decision note | insert PENDING with `basis` = `pos_order_fingerprint(order, kind ≠ DISCOUNT)` now (with the lines' kitchen stage for CANCEL / REFUND and the tax setting, MINOR-4), the branch's business day OPEN (locked `FOR SHARE` after the shift: a request and a day close never pass each other, re-check MINOR B), the requester not a STATION / KITCHEN user, no credit approval waiting, a REFUND names the order's bill and (cash) the requester's own open shift; one PENDING per order (unique index); PENDING → APPROVED (only while the order is still in its basis state; at COMMIT exactly one document carries it out) / REJECTED / WITHDRAWN (by the requester) / STALE (only when the order changed), once; decider ≠ requester. Never deleted |
| `pos_rider_writeoff`, `pos_rider_writeoff_line` | write-off W n of a rider: the OPEN day, by, reason, orders total, change total, `before_due_confirmed`; one line per OUT hand-over (at its amount due) or per slip whose change is not back (at its change) | in the OPEN day; never by a STATION / KITCHEN user; the rider locked; each hand-over OUT, his and **not paid before** (MINOR-5), its due time passed unless the write-off carries the explicit "write off before due time" confirmation; each slip his and its change not back; one line per hand-over / slip ever; at COMMIT totals = lines and each hand-over taken is WRITTEN_OFF by it. Direct only (no request kind). Insert-only, numbered; its total becomes the rider's debt (PKQ-70) |
| `pos_rider_debt_payment` (new, PKQ-70) | RIDER_DEBT n: rider, the receiving cashier's shift, received by, amount, note, retry key | the receiver not a STATION / KITCHEN user (`pos_check_money_actor`); the shift OPEN and the receiver's; the rider locked; amount ≤ his debt now (`pos_rider_debt`); at COMMIT its RIDER_DEBT cash entry (same amount, same shift) exists. Insert-only, numbered |
| `pos_unpaid_print` (new, M-3; N-1) | one print of an unpaid bill: order, total printed, printed by, at; read for a discount, a cancellation and a delivery-charge decrease after it | the order unpaid and not cancelled whole; the total = the bill of this moment (5.1); never by a STATION / KITCHEN user. Insert-only; written with the audit row ORDER / PRINT_UNPAID |
| `pos_action_request` | `Idempotency-Key` of the four POS-5 POST routes | (branch, user, key) → exactly one result (discount, cancellation, refund, write-off or approval request); insert-only |
| `pos_bill` (changed) | + `cancelled_total`; `discount_total` lifted from "= 0" | CHECKs: base = subtotal − cancelled + delivery − discount (discount before tax); tax and total on that base; cancelled ≤ subtotal, discount ≤ subtotal − cancelled; beside guard: both equal the order's now (`pos_order_cancelled_total`, `pos_order_discount_total`); no bill for a cancelled order or one written off with its rider; none while a request of the order waits. The row itself never changes (POS-3) |
| `pos_order_line`, `kds_ticket` (changed) | line status NEW / READY → **CANCELLED** (final); ticket status + **CANCELLED** | a line becomes CANCELLED only when a cancellation of this transaction cancelled all of it (re-created POS-2 guard); a Ready is **not taken back** (READY → NEW) when a spare exists for a cancellation line of the line or a spare use names (line, current `ready_seq`) (revision 3, Master decision from the RCP-1 re-check: the stock book would drift); a ticket is CANCELLED exactly when every line of it is (re-created POS-2 check); both keep their Ready time if they had one |
| `pos_rider_handover` (changed) | + `cancelled_total`, `discount_total` in the snapshot; status + CANCELLED / WRITTEN_OFF (`cancellation_id`, `writeoff_id`, `closed_at`) | the snapshot is the bill after cancellations and discount; OUT → CANCELLED with the order's whole cancellation, OUT → WRITTEN_OFF with a write-off, of this transaction, once; no hand-over while a request waits or of a cancelled order (re-created POS-4 guard) |
| `pos_cash_entry` (changed) | + kind **REFUND** (−, `refund_part_id`); + kind **RIDER_DEBT** (+, `rider_debt_payment_id`) | REFUND: a cash payout of a refund part of this transaction (a CASH part, or a CARD / ONLINE part paid out in cash), out of the refund's shift, never more than the drawer; RIDER_DEBT: the debt payment of this transaction, its amount, into its shift |
| `pos_customer_ledger` (changed) | + kind **REVERSAL** (−, `refund_part_id`) | a credit refund part of this transaction, for its customer and amount, written by the refunder; below zero is an advance |
| `pos_business_day` (changed) | | re-created POS-4 guard: an order cancelled whole or written off with its rider is not "unpaid"; a day is opened for a date ≤ today's Karachi date and ≥ the branch's latest business date (re-check MINOR C); beside guards: not closed while any request of the branch waits (R-75), nor while a spare of the day is OPEN (the close wastes them first, PKQ-69) |
| `pos_rider_slip` (beside guard), POS-4 functions | | written-off change is never received back; `pos_riders_out_digest` / `pos_riders_out_matches` / `pos_guard_business_day_riders` re-created: written-off change is no longer "out" |
| `pos_shift`, `pos_credit_request` (beside guards) | | a shift named by a waiting refund request does not close; a KITCHEN (or STATION) user opens no shift (`pos_shift_pos5_open_guard`, a POS-3 table changed here, re-check nit; POS-3 already refused a STATION); no credit request while an approval request of the order waits (and the other way round) |
| `pos_doc_counter`, `pos_money_audit`, `kds_ticket_audit`, `outbox_event` / `notification` / `notification_action`, `data_change` (changed CHECKs) | + APPROVAL, REFUND, RIDER_WRITEOFF, RIDER_DEBT; + DISCOUNT, CANCELLATION, REFUND, APPROVAL_REQUEST, RIDER_WRITEOFF, RIDER_DEBT_PAYMENT, SPARE entity types and their actions, ORDER / PRINT_UNPAID; + CANCEL_SEEN, SPARE_USED; + POS_APPROVAL_REQUEST, POS_BUSINESS_DAY, POS_RIDER_WRITEOFF; live + KDS_SPARE (scoped to the spare's department, `kds.ticket.view`) | append-only; the platform lists (outbox, notification, notification action, data change) are widened **relative to their current definition** and Down removes only POS-5's values (MINOR-1, 16); the helper reads every quoted value whole and refuses a list it does not recognise exactly (re-check MINOR F); entity type + `POS_REFUND` (revision 3) |

Money `numeric(14,2)`; ids `uuid` made by the service; child rows reach parents through composite foreign keys with `branch_id`; nothing of POS-5 is ever deleted (triggers refuse DELETE / TRUNCATE for every role, the schema owner included; the runtime role has no DELETE grant).

**Design choice — the order keeps what was sold; cancellations and discounts are rows.** POS-2's guards keep every line as sold and refuse any change of a Done order, while a dine-in order is often Done (served) before it is paid and still needs a line taken off. So `pos_order.items_total` keeps its POS-2 meaning (Σ lines as sent, never lowered), every cancellation is an insert-only `pos_cancellation_line`, every discount an insert-only `pos_discount`, and the bill's figures come from three STABLE functions read after the order is locked: `pos_order_cancelled_total(order)` (Σ cancellation lines not written with a refund), `pos_order_discount_total(order)` and POS-4's `pos_order_delivery_charge(order)` — the pattern of PKQ-41. A ticket line's kitchen status becomes CANCELLED only so that the ticket and the department screen follow it (and only while the order is not Done); the money never depends on it. No POS-2 / POS-3 order or bill guard changes: the bill keeps `subtotal = items_total` (POS-3 bill guard and deferred check unchanged) and gains `cancelled_total` beside `discount_total`.

**Design choice — an approval is checked against the order "as asked" (fingerprint).** A request stores `basis` = `pos_order_fingerprint(order, kitchen)`: md5 of the items total and batch, payment, delivery charge now, the POS tax setting (mode / rate / label), for a CANCEL or REFUND request every line's id, kitchen status and `ready_seq` (MINOR-4: a Ready after the request changes the stage the approver saw; a DISCOUNT request ignores kitchen progress), every discount (id + status), every cancellation line, every refund and the hand-over status. Approve re-reads it under the order lock; if anything changed (items added, a charge change, another discount, a refund…), the approval is refused as **stale** and the request is closed STALE (the cashier asks again with fresh figures). The guard enforces both directions (APPROVED only while equal, STALE only when different), so a stale approval cannot be forced and a valid request cannot be marked stale. This is the POS-3 M-1 lesson generalised (no stale money approval).

**Design choice — an approval carries out exactly what was asked (Security review M-1).** The document of an approval must equal the request, not only name it: `pos_check_approval_link` compares the document's money with the request's `amount`; a discount must have the request's line, kind and value; a cancellation the request's scope and the same set of (line, quantity) (`pos_cancellation_matches`, deal parts follow their deal); a refund the request's shift and bill, and at COMMIT the same set of (payment, amount, payout) and a cancellation exactly when one was asked; the cancellation written with a refund has the refund's requester, approver and request. So a 10 % request cannot be executed as 100 %, nor a 700 cash refund as 700 cash + 1 000 card (both tested, 2.6).

**Design choice — no money decision by a screen account (MINOR-3).** Permission checks stay in the API (POS-2 … POS-4 precedent); the database adds one role backstop: `pos_check_money_actor` refuses a STATION or KITCHEN user as requester, decider, discount giver / remover, canceller, refunder, writer of a write-off, spare waster, unpaid-bill printer or receiver of a rider's debt (revision 3); and `pos_shift_pos5_open_guard` refuses a KITCHEN (or STATION) user opening a shift (revision 3; POS-3 already refused a STATION), so no drawer is ever theirs.

**Design choice — spares instead of wastage (PKQ-68 / PKQ-69).** A cancellation never creates wastage. Food already made (AFTER_READY; AFTER_DONE when it came back) becomes a `pos_spare` row of its department; "Use spare" on the department screen marks a new line of the same size Ready and writes a `pos_spare_use` in the same transaction (the line's `ready_seq` ties the use to that Ready: POS-6 skips its deduction); a spare not used is WASTED by a Manager with a reason, or by the day close. Wastage in the report is the value of wasted spares only.

**Design choice — the rider's debt is computed, never stored (PKQ-70).** `pos_rider_debt(rider)` = Σ write-offs (orders + change) − Σ debt payments. A payment is a numbered `pos_rider_debt_payment` with its own cash-entry kind RIDER_DEBT (not a bare CASH_IN), so the drawer, the receipt and the report all point to the debt.

**Design choice — one waiting request per order, and waiting blocks the money.** One PENDING row per order (unique index) across DISCOUNT / CANCEL / REFUND, and none beside a PENDING credit request (beside guards both ways, each locking the order). While it waits: no payment, no hand-over, no credit request, no direct action by a Manager on that order (he decides it first), the day does not close; adding items or changing the delivery charge is allowed (the request then becomes stale) [DEFAULT].

**Design choice — guards beside, re-created only where a refusal must be relaxed.** New refusals are separate triggers (`pos_bill_pos5_guard`, `pos_credit_request_pos5_guard`, `pos_shift_pos5_guard`, `pos_shift_pos5_open_guard`, `pos_business_day_approvals_guard`, `pos_business_day_spares_guard`, `pos_rider_slip_pos5_guard`, `pos_cash_entry_pos5_guard`, `pos_customer_ledger_reversal_guard`, `data_change_kds_spare_scope`). Eight existing functions had to be re-created because they refuse something POS-5 must allow; each keeps its earlier text with the stated change, and Down restores the earlier text exactly (checked with `pg_dump -s`, 2.6): `pos_guard_order_line` (POS-2: NEW / READY → CANCELLED; revision 3: no take-back of a Ready tied to a spare), `pos_check_ticket_state` (POS-2: CANCELLED ticket), `pos_guard_business_day` (POS-4: cancelled / written-off orders are not unpaid; revision 3: the date of a new day), `pos_guard_rider_handover` (POS-4: snapshot with cancelled / discount; OUT → CANCELLED / WRITTEN_OFF), `pos_riders_out_digest`, `pos_riders_out_matches`, `pos_guard_business_day_riders` (POS-4: written-off change is not out), `pos_check_doc_counter_used` (new kinds).

**Design choice — the rider write-off changes hand-over statuses, not slips.** A written-off hand-over becomes WRITTEN_OFF (its order stays sold and unpaid; the money is a shortfall); written-off change is a `pos_rider_writeoff_line` naming the slip (the slip row is not touched, so POS-4's slip guard stays). Everything that asks "is this change still out" adds `NOT EXISTS (writeoff line of the slip)`: the three re-created POS-4 functions and the backend's rider SQL (16, item B5).

### 2.2 Migration `backend/migrations/202612200010_pos_discounts_cancels_refunds.sql` (copy exactly)

**Checked 2026-12-13 (revision 3 re-run in full, 2.6)** on PostgreSQL 16.15: fresh throwaway databases `pos5arch3_*` built from **all 31 repo migrations** at 8ebc0a6 (POS-4's `202612150010_pos_riders_delivery.sql` included, byte-identical to `feat/pos-4`) plus this file — extracted from this contract by script, byte for byte — through the node-pg-migrate CLI (as `npm run migrate`), `scripts/runtime-grants.sql` + 2.3 (also extracted byte for byte) granted to a non-owner runtime role `pos5arch3_rt`, an owner-run fixture and helper functions run **as the runtime role** that write what the service will write (2.6); every database and the role were dropped afterwards. Each migration runs in its own transaction (node-pg-migrate default; Down's `LOCK TABLE` needs it). **Upgrade:** like POS-3 / POS-4, run with **no OPEN business day** (the pre-update check of `scripts/pre-update-check.sql` gets a POS-5 block, 16 item B1); existing bills, hand-overs, lines and tickets pass every widened CHECK unchanged (tested with a POS-4 database holding a bill taxed 16 % and a hand-over OUT with change, 2.6).

```sql
-- Up Migration
-- POS-5 (docs/engineering/pos-5-contract.md; plan docs/engineering/pos-kds-purchaser-plan.md
-- B.7 R-70 ... R-76, the POS-5 section; owner answers 2026-12-13: PKQ-10 "Haan,
-- wajah ke saath" -- a Manager / Owner at the counter discounts or cancels
-- directly with a reason, recorded; a Cashier always asks for approval;
-- nobody approves his own request -- and PKQ-11 (the four day-close reports);
-- revision 2, owner answers 2026-12-13 (second form): PKQ-66 a card / online
-- payment may be refunded in cash with an Owner / Manager approval, PKQ-67
-- only bills of the last 7 days are refunded, PKQ-68 / PKQ-69 no cancel is
-- wastage by itself: food already made is a "spare" that another customer can
-- get, PKQ-70 a rider write-off is recorded and becomes the rider's debt,
-- paid back later at any POS):
-- discounts (amount or percent, on a line or the whole order, before
-- payment), cancellations of lines or of a whole order (before or after the
-- kitchen made it; the department screen sees it until "Seen"; food already
-- made becomes a spare for another customer, wasted only when unused),
-- refunds of paid bills (new numbered
-- documents linked to the bill and to the payment parts they reverse; cash
-- out of the refunding cashier's own shift, never more than the drawer,
-- also for a card / online part with an approver, PKQ-66; credit back into
-- the customer's ledger; bills of the last 7 days, PKQ-67), approval requests (PENDING ->
-- APPROVED / REJECTED / WITHDRAWN / STALE), the write-off of what a rider
-- never brought back (POS-4 O-21; Manager / Owner, with a reason) and the
-- rider's debt from it, paid back at any POS (PKQ-70), spares and their use,
-- retry identities, document numbers APPROVAL / REFUND / RIDER_WRITEOFF /
-- RIDER_DEBT, the money audit, the notification entity types
-- POS_APPROVAL_REQUEST and POS_BUSINESS_DAY, the live type KDS_SPARE,
-- permissions.
-- Revision 3 (re-check of 5b1b48a): an approval request needs the OPEN day
-- (locked FOR SHARE: no request slips past a day close); PKQ-67 also counts
-- 7 days from the payment (Karachi date); a business day is never opened
-- for a date after today (Karachi) or before the branch's latest day; a
-- department screen or kitchen user opens no shift and receives no rider
-- debt; the entity type POS_REFUND (card / JazzCash paid back in cash,
-- Owners told); the shared-list helper parses quoted values exactly and
-- refuses a list it does not recognise.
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
-- actions, outbox / notification entity types, data_change types and
-- department scope. No existing row changes.

-- 0. Shared CHECK lists of platform tables (outbox / notification entity
-- types, data_change types) are widened relative to their current
-- definition, so another module's values added before or after POS-5 are
-- kept; Down removes only POS-5's own values (Security review MINOR-1). The
-- helper lives in pg_temp for this migration's session only. Revision 3
-- (re-check MINOR F): every quoted value is read whole (any character, a
-- doubled quote un-doubled), and the constraint must be exactly the list
-- PostgreSQL renders for those values (col = ANY (ARRAY['A'::text, ...]));
-- any other shape is refused, so nothing is ever silently dropped.
CREATE OR REPLACE FUNCTION pg_temp.pos5_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  def text;
  current_values text[];
  wanted text[];
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c WHERE c.conrelid = p_table AND c.conname = p_constraint;
  IF def IS NULL THEN
    RAISE EXCEPTION 'Constraint % of % not found', p_constraint, p_table;
  END IF;
  SELECT array_agg(replace(r.m[1], '''''', '''') ORDER BY r.ord) INTO current_values
    FROM regexp_matches(def, '''((?:[^'']|'''')*)''', 'g') WITH ORDINALITY AS r(m, ord);
  IF current_values IS NULL OR def IS DISTINCT FROM format('CHECK ((%I = ANY (ARRAY[%s])))', p_column,
       (SELECT string_agg(quote_literal(x.v) || '::text', ', ' ORDER BY x.o) FROM unnest(current_values) WITH ORDINALITY AS x(v, o))) THEN
    RAISE EXCEPTION 'Constraint % of % is not a plain list of values; refused: %', p_constraint, p_table, def;
  END IF;
  SELECT array_agg(v ORDER BY o) INTO wanted FROM (
    SELECT v, o FROM unnest(current_values) WITH ORDINALITY AS x(v, o) WHERE NOT (v = ANY (p_remove))
    UNION ALL
    SELECT v, 100000 + o FROM unnest(p_add) WITH ORDINALITY AS y(v, o) WHERE NOT (v = ANY (current_values))) z;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', p_table, p_constraint);
  EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (%I IN (%s))', p_table, p_constraint, p_column,
    (SELECT string_agg(quote_literal(v), ', ') FROM unnest(wanted) AS v));
END $$;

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
  -- The kitchen state at the cancel: BEFORE_READY (not made), AFTER_READY
  -- (made: becomes a spare, PKQ-69), AFTER_DONE (handed over: a spare when the
  -- food came back). No cancel is wastage by itself (PKQ-68 / PKQ-69).
  stage text NOT NULL CHECK (stage IN ('BEFORE_READY', 'AFTER_READY', 'AFTER_DONE')),
  ready_seq integer NOT NULL CHECK (ready_seq >= 0),
  -- Set when the department screen must see the cancel (the order was not Done):
  -- the line's ticket; "Seen" once (seen_by: the screen or the person).
  ticket_id uuid,
  seen_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  seen_at timestamptz,
  CONSTRAINT pos_cancellation_line_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_cancellation_line_once UNIQUE (cancellation_id, line_id),
  CONSTRAINT pos_cancellation_line_head FOREIGN KEY (cancellation_id, branch_id) REFERENCES pos_cancellation (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_cancellation_line_line FOREIGN KEY (line_id, branch_id) REFERENCES pos_order_line (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_cancellation_line_ticket FOREIGN KEY (ticket_id, branch_id) REFERENCES kds_ticket (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_cancellation_line_seen CHECK ((seen_at IS NULL) = (seen_by IS NULL) AND (seen_at IS NULL OR ticket_id IS NOT NULL))
);
CREATE INDEX pos_cancellation_line_line_idx ON pos_cancellation_line (line_id);
CREATE INDEX pos_cancellation_line_unseen_idx ON pos_cancellation_line (ticket_id) WHERE ticket_id IS NOT NULL AND seen_at IS NULL;

-- 2b. Spares (PKQ-68 / PKQ-69): food the kitchen already made for a line that
-- was then cancelled (AFTER_READY; AFTER_DONE when it came back) can be given
-- to another customer. One spare per such cancellation line, in its
-- department, for its menu item size and quantity, in the OPEN day. The
-- department uses it for a new line of the same size ("Use spare": the line
-- is marked Ready from the spare, pos_spare_use; POS-6 deducts no stock for
-- that Ready). OPEN -> USED (all of it used) or WASTED (a Manager, with a
-- reason; at the latest the day close, which closes every unused spare of the
-- day as WASTED). Never deleted.
CREATE TABLE pos_spare (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  cancellation_line_id uuid NOT NULL,
  business_day_id uuid NOT NULL,
  department_id uuid NOT NULL,
  menu_item_id uuid NOT NULL,
  menu_item_size_id uuid NOT NULL,
  quantity smallint NOT NULL CHECK (quantity BETWEEN 1 AND 999),
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'USED', 'WASTED')),
  closed_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  closed_at timestamptz,
  close_reason text CHECK (close_reason IS NULL OR (char_length(close_reason) BETWEEN 3 AND 200 AND close_reason = btrim(close_reason))),
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_spare_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_spare_one_per_line UNIQUE (cancellation_line_id),
  CONSTRAINT pos_spare_cancellation_line FOREIGN KEY (cancellation_line_id, branch_id) REFERENCES pos_cancellation_line (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_spare_day FOREIGN KEY (business_day_id, branch_id) REFERENCES pos_business_day (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_spare_department FOREIGN KEY (department_id, branch_id) REFERENCES pos_department (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_spare_item FOREIGN KEY (menu_item_id, branch_id) REFERENCES menu_item (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_spare_size FOREIGN KEY (menu_item_size_id, branch_id) REFERENCES menu_item_size (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_spare_closed CHECK ((status = 'OPEN') = (closed_at IS NULL) AND (closed_at IS NULL) = (closed_by IS NULL)
    AND (status = 'WASTED') = (close_reason IS NOT NULL))
);
CREATE INDEX pos_spare_open_idx ON pos_spare (department_id, menu_item_size_id, created_at) WHERE status = 'OPEN';
CREATE INDEX pos_spare_day_idx ON pos_spare (business_day_id, created_at, id);

CREATE TABLE pos_spare_use (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  spare_id uuid NOT NULL,
  line_id uuid NOT NULL,
  ready_seq integer NOT NULL CHECK (ready_seq > 0),
  quantity smallint NOT NULL CHECK (quantity BETWEEN 1 AND 999),
  used_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_spare_use_spare FOREIGN KEY (spare_id, branch_id) REFERENCES pos_spare (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_spare_use_line FOREIGN KEY (line_id, branch_id) REFERENCES pos_order_line (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_spare_use_once UNIQUE (line_id, ready_seq)
);
CREATE INDEX pos_spare_use_spare_idx ON pos_spare_use (spare_id);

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
-- document in the refunding cashier's OPEN day, only for a bill of that day or
-- of the 7 business dates before it (PKQ-67); one part per payment part it
-- reverses (never more than that part less earlier refunds), paid back by the
-- same method or, for a card / online part, in cash (PKQ-66). Cash leaves the
-- refunding cashier's own open shift (REFUND cash entry, never more than the
-- drawer); a CREDIT part goes back into the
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
  -- How the money goes back (PKQ-66): by the part's own method, or in CASH for
  -- a CARD / ONLINE part (an approver's decision; out of the refunding
  -- cashier's drawer like any cash refund). method_kind / method_name stay the
  -- original payment's.
  payout_kind text NOT NULL CHECK (payout_kind IN ('CASH', 'CARD', 'ONLINE', 'CREDIT')),
  reference text CHECK (reference IS NULL OR (char_length(reference) BETWEEN 1 AND 40 AND reference = btrim(reference))),
  customer_id uuid,
  CONSTRAINT pos_refund_part_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_refund_part_no_unique UNIQUE (refund_id, part_no),
  CONSTRAINT pos_refund_part_payment_once UNIQUE (refund_id, payment_id),
  CONSTRAINT pos_refund_part_refund FOREIGN KEY (refund_id, branch_id) REFERENCES pos_refund (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_refund_part_payment FOREIGN KEY (payment_id, branch_id) REFERENCES pos_payment (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_refund_part_customer FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_refund_part_by_kind CHECK ((method_kind = 'CREDIT') = (customer_id IS NOT NULL)
    AND (payout_kind = method_kind OR (payout_kind = 'CASH' AND method_kind IN ('CARD', 'ONLINE')))
    AND (reference IS NULL OR payout_kind IN ('CARD', 'ONLINE')))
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
  -- Security review MINOR-5: a hand-over is written off before its due time
  -- only with this explicit confirmation (recorded).
  before_due_confirmed boolean NOT NULL DEFAULT false,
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

-- 6b. Rider debt (PKQ-70 "a aorb dono"): a write-off is recorded AND becomes
-- the rider's debt (Σ write-offs - Σ debt payments, never stored), until he
-- pays it back at any POS: a numbered payment in cash into the receiving
-- cashier's own open shift (RIDER_DEBT cash entry), never more than he owes.
-- Insert-only; Idempotency-Key.
CREATE TABLE pos_rider_debt_payment (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  payment_number bigint NOT NULL CHECK (payment_number > 0),
  rider_id uuid NOT NULL,
  shift_id uuid NOT NULL,
  received_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 3 AND 200 AND note = btrim(note))),
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_rider_debt_payment_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_rider_debt_payment_number_unique UNIQUE (branch_id, payment_number),
  CONSTRAINT pos_rider_debt_payment_request_unique UNIQUE (branch_id, received_by, request_key),
  CONSTRAINT pos_rider_debt_payment_rider FOREIGN KEY (rider_id, branch_id) REFERENCES pos_rider (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_debt_payment_shift FOREIGN KEY (shift_id, branch_id) REFERENCES pos_shift (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX pos_rider_debt_payment_rider_idx ON pos_rider_debt_payment (rider_id, created_at DESC);
CREATE INDEX pos_rider_debt_payment_shift_idx ON pos_rider_debt_payment (shift_id);

CREATE FUNCTION pos_rider_debt(p_rider_id uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT (COALESCE((SELECT sum(w.orders_total + w.change_total) FROM pos_rider_writeoff w WHERE w.rider_id = p_rider_id), 0)
        - COALESCE((SELECT sum(p.amount) FROM pos_rider_debt_payment p WHERE p.rider_id = p_rider_id), 0))::numeric(14,2)
$$;

-- 6c. Unpaid-bill prints (Security review M-3): every print of an unpaid bill
-- (the "bill please" slip before payment) with the total printed, so that a
-- discount, a cancellation or a delivery-charge decrease made after it (the
-- customer may pay the printed amount; revision 3, re-check N-1) is shown to
-- the approver ("Unpaid bill printed hh:mm for Rs X"), confirmed by a direct
-- actor and flagged in the day report. Insert-only; written with the
-- money-audit row ORDER / PRINT_UNPAID in the same transaction; readable by the
-- runtime (the audit is not).
CREATE TABLE pos_unpaid_print (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  order_id uuid NOT NULL,
  printed_total numeric(14,2) NOT NULL CHECK (printed_total >= 0),
  printed_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  printed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_unpaid_print_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX pos_unpaid_print_order_idx ON pos_unpaid_print (order_id, printed_at DESC);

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
-- p_kitchen (Security review MINOR-4): also every line's kitchen status and
-- Ready count (a cancel or refund-with-cancel request: the stage decides
-- spares); a discount request ignores the kitchen. Both include the tax setting.
CREATE FUNCTION pos_order_fingerprint(p_order_id uuid, p_kitchen boolean) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT md5(concat_ws('|', o.items_total::text, o.last_batch_no::text, COALESCE(o.paid_at::text, '-'),
    pos_order_delivery_charge(o.id)::text,
    (SELECT concat_ws('/', COALESCE(st.tax_mode, '-'), COALESCE(st.tax_rate::text, '-'), COALESCE(st.tax_label, '-'))
       FROM pos_setting st WHERE st.branch_id = o.branch_id),
    CASE WHEN p_kitchen THEN COALESCE((SELECT string_agg(l.id::text || COALESCE(l.status, '-') || l.ready_seq::text, ',' ORDER BY l.id)
                                       FROM pos_order_line l WHERE l.order_id = o.id), '-') ELSE '-' END,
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
-- bill and, with cash, the requester's open shift; the branch's business day
-- OPEN, locked FOR SHARE after the shift (lock order 2.4; revision 3, re-check
-- MINOR B: a day close waits for the request or the request for the close,
-- so no request is left PENDING in a closed day). Update: PENDING -> one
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
    PERFORM 1 FROM pos_business_day WHERE branch_id = NEW.branch_id AND status = 'OPEN' FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'An approval request is made only while the business day is OPEN';
    END IF;
    SELECT id, branch_id INTO o FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
    IF NEW.kind = 'REFUND' AND NOT EXISTS (SELECT 1 FROM pos_bill b WHERE b.id = NEW.bill_id AND b.order_id = NEW.order_id) THEN
      RAISE EXCEPTION 'A refund request names its order''s bill';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'An order waiting for a credit approval gets no other request';
    END IF;
    IF NEW.basis <> pos_order_fingerprint(NEW.order_id, NEW.kind <> 'DISCOUNT') THEN
      RAISE EXCEPTION 'An approval request records its order as it is now';
    END IF;
    PERFORM pos_check_money_actor(NEW.requested_by);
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
  PERFORM pos_check_money_actor(NEW.decided_by);
  IF NEW.status = 'APPROVED' AND NEW.basis <> pos_order_fingerprint(NEW.order_id, NEW.kind <> 'DISCOUNT') THEN
    RAISE EXCEPTION 'The order changed since the request: it is stale, ask again';
  END IF;
  IF NEW.status = 'STALE' AND NEW.basis = pos_order_fingerprint(NEW.order_id, NEW.kind <> 'DISCOUNT') THEN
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
-- Security review MINOR-3: a money document, decision or write-off is never
-- made by a department screen (STATION) or a KITCHEN user.
CREATE FUNCTION pos_check_money_actor(p_user_id uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_user_id IS NOT NULL AND EXISTS (SELECT 1 FROM app_user WHERE id = p_user_id AND role IN ('STATION', 'KITCHEN')) THEN
    RAISE EXCEPTION 'A department screen or kitchen user does not make money decisions';
  END IF;
END $$;

-- Security review M-1: the document of an approval carries out exactly what
-- was asked: its money (p_amount, NULL = checked elsewhere) is the request's;
-- the target and parts are compared by the guards and the deferred checks.
CREATE FUNCTION pos_check_approval_link(p_order_id uuid, p_request_id uuid, p_kinds text[], p_requested_by uuid, p_approved_by uuid,
  p_amount numeric)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  r record;
BEGIN
  PERFORM pos_check_money_actor(p_requested_by);
  PERFORM pos_check_money_actor(p_approved_by);
  IF p_request_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM pos_approval_request WHERE order_id = p_order_id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'A request of this order is waiting for approval: decide it first';
    END IF;
    RETURN;
  END IF;
  SELECT status, kind, order_id, requested_by, decided_by, decided_tx, amount INTO r FROM pos_approval_request WHERE id = p_request_id;
  IF r.status IS DISTINCT FROM 'APPROVED' OR r.decided_tx <> pg_current_xact_id() OR r.order_id <> p_order_id
     OR NOT (r.kind = ANY (p_kinds)) OR r.requested_by <> p_requested_by OR r.decided_by <> p_approved_by THEN
    RAISE EXCEPTION 'A document of an approval names the request approved in this transaction, for its order, kind, requester and approver';
  END IF;
  IF p_amount IS NOT NULL AND p_amount <> r.amount THEN
    RAISE EXCEPTION 'An approval carries out exactly the amount asked (%)', r.amount;
  END IF;
END $$;

-- The cancelled lines of a cancellation are those of a request's action:
-- {"scope": "LINES" | "ORDER", "lines": [{"line_id", "quantity"}]} (deal
-- parts follow their deal and are not listed).
CREATE FUNCTION pos_cancellation_matches(p_cancellation_id uuid, p_spec jsonb) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT p_spec IS NOT NULL AND c.scope = p_spec ->> 'scope'
     AND (c.scope = 'ORDER' OR (
       NOT EXISTS (SELECT cl.line_id, cl.quantity::integer FROM pos_cancellation_line cl JOIN pos_order_line l ON l.id = cl.line_id
                   WHERE cl.cancellation_id = c.id AND l.line_kind <> 'DEAL_PART'
                   EXCEPT SELECT (e ->> 'line_id')::uuid, (e ->> 'quantity')::integer FROM jsonb_array_elements(p_spec -> 'lines') e)
       AND NOT EXISTS (SELECT (e ->> 'line_id')::uuid, (e ->> 'quantity')::integer FROM jsonb_array_elements(p_spec -> 'lines') e
                       EXCEPT SELECT cl.line_id, cl.quantity::integer FROM pos_cancellation_line cl JOIN pos_order_line l ON l.id = cl.line_id
                       WHERE cl.cancellation_id = c.id AND l.line_kind <> 'DEAL_PART')))
  FROM pos_cancellation c WHERE c.id = p_cancellation_id
$$;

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
    PERFORM pos_check_money_actor(NEW.removed_by);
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
  PERFORM pos_check_approval_link(NEW.order_id, NEW.approval_request_id, ARRAY['DISCOUNT'], NEW.requested_by, NEW.approved_by, NEW.amount);
  IF NEW.approval_request_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM pos_approval_request r WHERE r.id = NEW.approval_request_id
         AND (r.action ->> 'line_id')::uuid IS NOT DISTINCT FROM NEW.line_id AND r.action ->> 'kind' = NEW.discount_kind
         AND (r.action ->> 'value')::numeric = NEW.value) THEN
    RAISE EXCEPTION 'An approved discount is the one asked (target, kind, value)';
  END IF;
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
    -- A refund carries the approval (or none, for a Manager); the cancellation is
    -- its part: the same requester, approver and request (Security review M-1).
    IF NOT EXISTS (SELECT 1 FROM pos_refund r WHERE r.id = NEW.refund_id AND r.refunded_by = NEW.requested_by
                     AND r.approved_by IS NOT DISTINCT FROM NEW.approved_by AND r.approval_request_id IS NOT DISTINCT FROM NEW.approval_request_id) THEN
      RAISE EXCEPTION 'The cancellation of a refund has the refund''s requester, approver and request';
    END IF;
    PERFORM pos_check_money_actor(NEW.requested_by);
    PERFORM pos_check_money_actor(NEW.approved_by);
  ELSE
    PERFORM pos_check_approval_link(NEW.order_id, NEW.approval_request_id, ARRAY['CANCEL'], NEW.requested_by, NEW.approved_by, NEW.amount);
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
    -- Security review nit: "Seen" has its own refusal for a screen of another department.
    IF EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.seen_by AND u.role = 'STATION' AND u.pos_department_id IS DISTINCT FROM l.department_id) THEN
      RAISE EXCEPTION 'A department screen marks Seen only the cancellations of its own department';
    END IF;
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

-- Order lines: POS-2's guard re-created with two changes: a ticket line goes
-- from NEW or READY to CANCELLED (final) when a cancellation of this
-- transaction has cancelled all of it; and (revision 3) a Ready is not taken
-- back (READY -> NEW) once part of the line became a spare or this Ready came
-- from a spare.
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
    -- POS-5 revision 3 (Master decision, RCP-1 re-check): no take-back of a Ready
    -- whose food is now a spare (part of the line cancelled after Ready) or came
    -- from one (this Ready is a spare use): the stock deduction of that Ready
    -- stands (POS-6), so a take-back and a new Ready would count it twice.
    IF EXISTS (SELECT 1 FROM pos_spare sp JOIN pos_cancellation_line cl ON cl.id = sp.cancellation_line_id WHERE cl.line_id = NEW.id)
       OR EXISTS (SELECT 1 FROM pos_spare_use u WHERE u.line_id = NEW.id AND u.ready_seq = OLD.ready_seq) THEN
      RAISE EXCEPTION 'A Ready is not taken back once its food became a spare or came from one';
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
-- CANCELLED by this cancellation; every line cancelled after Ready left a
-- spare (PKQ-69).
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
  -- PKQ-69: food already made (Ready) and cancelled is a spare for another customer.
  IF EXISTS (SELECT 1 FROM pos_cancellation_line cl JOIN pos_order_line l ON l.id = cl.line_id
             WHERE cl.cancellation_id = NEW.id AND cl.stage = 'AFTER_READY' AND l.line_kind <> 'DEAL'
               AND NOT EXISTS (SELECT 1 FROM pos_spare sp WHERE sp.cancellation_line_id = cl.id)) THEN
    RAISE EXCEPTION 'Cancellation of order %: food already made is kept as a spare for another customer (PKQ-69)', NEW.order_id;
  END IF;
  -- Security review M-1: an approved cancellation cancels exactly the lines asked.
  IF NEW.approval_request_id IS NOT NULL AND NOT pos_cancellation_matches(NEW.id,
       (SELECT CASE WHEN r.kind = 'CANCEL' THEN r.action ELSE r.action -> 'cancel' END FROM pos_approval_request r WHERE r.id = NEW.approval_request_id)) THEN
    RAISE EXCEPTION 'Cancellation of order %: an approval cancels exactly the lines asked', NEW.order_id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_cancellation_state AFTER INSERT ON pos_cancellation
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_cancellation_state();

-- 9c2. Spares (PKQ-68 / PKQ-69). Insert: the made food of a cancellation line
-- of this transaction (AFTER_READY, or AFTER_DONE when it came back; never a
-- deal line: its parts carry the food), its department, item, size and
-- quantity, in the OPEN day. Update: OPEN -> USED (all of it used) or WASTED
-- (with a reason; the rest is wastage), once.
CREATE FUNCTION pos_guard_spare() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  cl record;
  day_status text;
  used integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' OR NEW.closed_by IS NOT NULL OR NEW.closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'A spare starts OPEN';
    END IF;
    SELECT x.quantity, x.stage, c.created_tx, l.line_kind, l.department_id, l.menu_item_id, l.menu_item_size_id INTO cl
      FROM pos_cancellation_line x JOIN pos_cancellation c ON c.id = x.cancellation_id JOIN pos_order_line l ON l.id = x.line_id
      WHERE x.id = NEW.cancellation_line_id;
    IF cl.created_tx IS DISTINCT FROM pg_current_xact_id() OR cl.stage = 'BEFORE_READY' OR cl.line_kind = 'DEAL'
       OR NEW.quantity <> cl.quantity OR NEW.department_id IS DISTINCT FROM cl.department_id
       OR NEW.menu_item_id <> cl.menu_item_id OR NEW.menu_item_size_id <> cl.menu_item_size_id THEN
      RAISE EXCEPTION 'A spare is the made food of a line cancelled in this transaction (its department, item, size and quantity)';
    END IF;
    SELECT status INTO day_status FROM pos_business_day WHERE id = NEW.business_day_id AND branch_id = NEW.branch_id FOR SHARE;
    IF day_status IS DISTINCT FROM 'OPEN' THEN
      RAISE EXCEPTION 'A spare is kept only in the OPEN business day';
    END IF;
    NEW.created_tx := pg_current_xact_id();
    NEW.created_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'closed_by', 'closed_at', 'close_reason'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'closed_by', 'closed_at', 'close_reason']) OR OLD.status <> 'OPEN' OR NEW.status = 'OPEN' THEN
    RAISE EXCEPTION 'A spare is closed once (used or wasted)';
  END IF;
  IF NEW.status = 'WASTED' THEN
    PERFORM pos_check_money_actor(NEW.closed_by);
  END IF;
  SELECT COALESCE(sum(quantity), 0) INTO used FROM pos_spare_use WHERE spare_id = NEW.id;
  IF NEW.status = 'USED' AND used <> NEW.quantity THEN
    RAISE EXCEPTION 'A spare is USED only when all of it was used (% of %)', used, NEW.quantity;
  END IF;
  IF NEW.status = 'WASTED' AND used >= NEW.quantity THEN
    RAISE EXCEPTION 'A spare used in full is not wasted';
  END IF;
  NEW.closed_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_spare_guard BEFORE INSERT OR UPDATE ON pos_spare FOR EACH ROW EXECUTE FUNCTION pos_guard_spare();
CREATE TRIGGER pos_spare_no_delete BEFORE DELETE ON pos_spare FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_spare_no_truncate BEFORE TRUNCATE ON pos_spare FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- "Use spare": a line of the same menu item size, in the spare's department
-- and day, marked Ready in this transaction by the user who uses the spare;
-- the whole of what is left of the line, never more than is left of the
-- spare. POS-6 deducts no stock for this Ready (the spare's food was deducted
-- at its own Ready).
CREATE FUNCTION pos_guard_spare_use() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sp record;
  l record;
  used integer;
BEGIN
  SELECT quantity, status, department_id, menu_item_size_id, business_day_id INTO sp FROM pos_spare WHERE id = NEW.spare_id FOR UPDATE;
  IF sp.status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'Only an OPEN spare is used';
  END IF;
  SELECT x.line_kind, x.status, x.ready_seq, x.ready_at, x.ready_by, x.quantity, x.department_id, x.menu_item_size_id, o.business_day_id INTO l
    FROM pos_order_line x JOIN pos_order o ON o.id = x.order_id WHERE x.id = NEW.line_id;
  IF l.line_kind = 'DEAL' OR l.status IS DISTINCT FROM 'READY' OR l.ready_seq <> NEW.ready_seq OR l.ready_at < now()
     OR l.ready_by IS DISTINCT FROM NEW.used_by THEN
    RAISE EXCEPTION 'A spare is used for a line marked Ready from it in this transaction, by the same user';
  END IF;
  IF l.menu_item_size_id <> sp.menu_item_size_id OR l.department_id <> sp.department_id OR l.business_day_id <> sp.business_day_id THEN
    RAISE EXCEPTION 'A spare is used for the same menu item size, in its department and day';
  END IF;
  IF NEW.quantity <> l.quantity - pos_line_cancelled_quantity(NEW.line_id) THEN
    RAISE EXCEPTION 'A spare covers the whole line (%)', l.quantity - pos_line_cancelled_quantity(NEW.line_id);
  END IF;
  SELECT COALESCE(sum(quantity), 0) INTO used FROM pos_spare_use WHERE spare_id = NEW.spare_id;
  IF NEW.quantity > sp.quantity - used THEN
    RAISE EXCEPTION 'Not more than is left of the spare (%)', sp.quantity - used;
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_spare_use_guard BEFORE INSERT ON pos_spare_use FOR EACH ROW EXECUTE FUNCTION pos_guard_spare_use();
CREATE TRIGGER pos_spare_use_immutable BEFORE UPDATE OR DELETE ON pos_spare_use FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_spare_use_no_truncate BEFORE TRUNCATE ON pos_spare_use FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- Checked at COMMIT: a spare used in full is USED.
CREATE FUNCTION pos_check_spare_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sp record;
  used integer;
BEGIN
  SELECT quantity, status INTO sp FROM pos_spare WHERE id = NEW.spare_id;
  SELECT COALESCE(sum(quantity), 0) INTO used FROM pos_spare_use WHERE spare_id = NEW.spare_id;
  IF (sp.status = 'USED') <> (used = sp.quantity) THEN
    RAISE EXCEPTION 'Spare %: used % of %, status %', NEW.spare_id, used, sp.quantity, sp.status;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_spare_use_state AFTER INSERT ON pos_spare_use
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_spare_state();

-- 9d. Refunds: the bill of the refund's order, locked (refunds of one bill one
-- at a time); the OPEN day; with a shift: the refunding cashier's own open
-- shift in that day; not more than what is left of the bill; the tax inside
-- it by pos_refund_tax; the approval link.
CREATE FUNCTION pos_guard_refund() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  b record;
  d record;
  before_amount numeric(14,2);
  before_tax numeric(14,2);
BEGIN
  IF NEW.shift_id IS NOT NULL THEN
    SELECT status, cashier_id, business_day_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
    IF s.status IS DISTINCT FROM 'OPEN' OR s.cashier_id <> NEW.refunded_by OR s.business_day_id <> NEW.business_day_id THEN
      RAISE EXCEPTION 'A refund names the open shift of the cashier who pays it back, in its day';
    END IF;
  END IF;
  SELECT status, business_date INTO d FROM pos_business_day WHERE id = NEW.business_day_id AND branch_id = NEW.branch_id FOR SHARE;
  IF d.status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'A refund is made in the OPEN business day';
  END IF;
  PERFORM 1 FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
  SELECT b2.order_id, b2.total, b2.tax_amount, bd.business_date, (b2.paid_at AT TIME ZONE 'Asia/Karachi')::date AS paid_date INTO b
    FROM pos_bill b2 JOIN pos_business_day bd ON bd.id = b2.business_day_id WHERE b2.id = NEW.bill_id FOR UPDATE OF b2;
  IF b.order_id IS DISTINCT FROM NEW.order_id THEN
    RAISE EXCEPTION 'A refund names its order''s bill';
  END IF;
  -- PKQ-67 "Sirf 7 din tak": the bill's business date is the refund's business
  -- date or one of the 7 business dates before it (inclusive), and (revision 3,
  -- re-check MINOR C) it was paid on today's Karachi date or one of the 7
  -- dates before it: a day opened for a wrong date cannot stretch the week.
  IF b.business_date < d.business_date - 7 THEN
    RAISE EXCEPTION 'A bill older than 7 days is not refunded (bill of %, refunds until %) (PKQ-67)', b.business_date, b.business_date + 7;
  END IF;
  IF b.paid_date < (clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date - 7 THEN
    RAISE EXCEPTION 'A bill paid more than 7 days ago is not refunded (paid %, refunds until %) (PKQ-67)', b.paid_date, b.paid_date + 7;
  END IF;
  SELECT COALESCE(sum(amount), 0), COALESCE(sum(tax_amount), 0) INTO before_amount, before_tax FROM pos_refund WHERE bill_id = NEW.bill_id;
  IF before_amount + NEW.amount > b.total THEN
    RAISE EXCEPTION 'A refund cannot be more than what is left of the bill (%)', b.total - before_amount;
  END IF;
  IF NEW.tax_amount <> pos_refund_tax(NEW.amount, b.total, b.tax_amount, before_amount, before_tax) THEN
    RAISE EXCEPTION 'A refund carries its share of the bill''s tax (%)', pos_refund_tax(NEW.amount, b.total, b.tax_amount, before_amount, before_tax);
  END IF;
  PERFORM pos_check_approval_link(NEW.order_id, NEW.approval_request_id, ARRAY['REFUND'], NEW.refunded_by, NEW.approved_by, NEW.amount);
  IF NEW.approval_request_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM pos_approval_request r WHERE r.id = NEW.approval_request_id AND r.shift_id IS NOT DISTINCT FROM NEW.shift_id
         AND r.bill_id = NEW.bill_id) THEN
    RAISE EXCEPTION 'An approved refund is paid from the shift the request named, for its bill';
  END IF;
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
  IF NEW.payout_kind = 'CASH' AND r.shift_id IS NULL THEN
    RAISE EXCEPTION 'Cash is refunded only from an open shift';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_refund_part_guard BEFORE INSERT ON pos_refund_part FOR EACH ROW EXECUTE FUNCTION pos_guard_refund_part();
CREATE TRIGGER pos_refund_part_immutable BEFORE UPDATE OR DELETE ON pos_refund_part FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_refund_part_no_truncate BEFORE TRUNCATE ON pos_refund_part FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- The cashier's account: REFUND (minus; a part paid back in cash, out of the
-- refund's shift, never more than the drawer) and RIDER_DEBT (plus; a rider's
-- debt payment, into the receiving shift). The customer's ledger:
-- REVERSAL (minus; a credit refund part; below zero is an advance, the money
-- is his).
ALTER TABLE pos_cash_entry
  ADD COLUMN refund_part_id uuid,
  ADD COLUMN rider_debt_payment_id uuid,
  ADD CONSTRAINT pos_cash_entry_refund_part FOREIGN KEY (refund_part_id, branch_id) REFERENCES pos_refund_part (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_cash_entry_rider_debt_payment FOREIGN KEY (rider_debt_payment_id, branch_id)
    REFERENCES pos_rider_debt_payment (id, branch_id) ON DELETE RESTRICT,
  DROP CONSTRAINT pos_cash_entry_kind_check,
  ADD CONSTRAINT pos_cash_entry_kind_check CHECK (kind IN ('FLOAT', 'SALE', 'COLLECTION', 'CASH_IN', 'CASH_OUT', 'RIDER_CHANGE', 'RIDER_CHANGE_BACK',
    'REFUND', 'RIDER_DEBT')),
  DROP CONSTRAINT pos_cash_entry_by_kind,
  ADD CONSTRAINT pos_cash_entry_by_kind CHECK ((kind = 'SALE') = (payment_id IS NOT NULL) AND (kind = 'COLLECTION') = (collection_id IS NOT NULL)
    AND (kind IN ('RIDER_CHANGE', 'RIDER_CHANGE_BACK')) = (rider_slip_id IS NOT NULL)
    AND (kind = 'RIDER_CHANGE_BACK') = (rider_settlement_id IS NOT NULL)
    AND (kind = 'REFUND') = (refund_part_id IS NOT NULL)
    AND (kind = 'RIDER_DEBT') = (rider_debt_payment_id IS NOT NULL)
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
CREATE UNIQUE INDEX pos_cash_entry_one_rider_debt ON pos_cash_entry (rider_debt_payment_id) WHERE rider_debt_payment_id IS NOT NULL;

-- Runs after POS-3's pos_cash_entry_guard (it locks the shift, checks OPEN and
-- that the writer is its cashier).
CREATE FUNCTION pos_guard_cash_entry_pos5() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p record;
  drawer numeric(14,2);
BEGIN
  IF NEW.kind = 'REFUND' THEN
    SELECT rp.payout_kind, rp.amount, r.shift_id, r.created_tx INTO p
      FROM pos_refund_part rp JOIN pos_refund r ON r.id = rp.refund_id WHERE rp.id = NEW.refund_part_id;
    IF p.payout_kind IS DISTINCT FROM 'CASH' OR p.shift_id <> NEW.shift_id OR p.amount <> -NEW.amount OR p.created_tx <> pg_current_xact_id() THEN
      RAISE EXCEPTION 'A REFUND entry is a part of a refund of this transaction paid back in cash, out of the refund''s shift';
    END IF;
    SELECT COALESCE(sum(amount), 0) INTO drawer FROM pos_cash_entry WHERE shift_id = NEW.shift_id;
    IF drawer + NEW.amount < 0 THEN
      RAISE EXCEPTION 'A cash refund cannot be more than the cash in the drawer (%)', drawer;
    END IF;
  ELSIF NEW.kind = 'RIDER_DEBT' THEN
    SELECT shift_id, amount, created_tx INTO p FROM pos_rider_debt_payment WHERE id = NEW.rider_debt_payment_id;
    IF p.shift_id IS DISTINCT FROM NEW.shift_id OR p.amount <> NEW.amount OR p.created_tx <> pg_current_xact_id() THEN
      RAISE EXCEPTION 'A RIDER_DEBT entry is a rider''s debt payment of this transaction, into its shift';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_cash_entry_pos5_guard BEFORE INSERT ON pos_cash_entry FOR EACH ROW EXECUTE FUNCTION pos_guard_cash_entry_pos5();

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

-- Checked at COMMIT: a refund's parts add up to it; each part paid back in
-- cash left the drawer (REFUND entry), each credit part is in the ledger
-- (REVERSAL).
CREATE FUNCTION pos_check_refund_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parts_total numeric(14,2);
  parts integer;
BEGIN
  SELECT COALESCE(sum(amount), 0), count(*) INTO parts_total, parts FROM pos_refund_part WHERE refund_id = NEW.id;
  IF parts = 0 OR parts_total <> NEW.amount THEN
    RAISE EXCEPTION 'Refund %: its parts (%) must equal its amount (%)', NEW.refund_number, parts_total, NEW.amount;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_refund_part p WHERE p.refund_id = NEW.id AND p.payout_kind = 'CASH'
             AND NOT EXISTS (SELECT 1 FROM pos_cash_entry e WHERE e.refund_part_id = p.id)) THEN
    RAISE EXCEPTION 'Refund %: a cash part did not leave the cashier''s account', NEW.refund_number;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_refund_part p WHERE p.refund_id = NEW.id AND p.method_kind = 'CREDIT'
             AND NOT EXISTS (SELECT 1 FROM pos_customer_ledger l WHERE l.refund_part_id = p.id)) THEN
    RAISE EXCEPTION 'Refund %: a credit part is not back in the customer''s ledger', NEW.refund_number;
  END IF;
  -- Security review M-1: an approved refund pays back exactly the parts asked
  -- (payment, amount, how it is paid back), and its cancellation is the one asked.
  IF NEW.approval_request_id IS NOT NULL THEN
    IF EXISTS (SELECT p.payment_id, p.amount, p.payout_kind FROM pos_refund_part p WHERE p.refund_id = NEW.id
               EXCEPT SELECT (e ->> 'payment_id')::uuid, (e ->> 'amount')::numeric, e ->> 'payout_kind'
                      FROM pos_approval_request r, jsonb_array_elements(r.action -> 'parts') e WHERE r.id = NEW.approval_request_id)
       OR EXISTS (SELECT (e ->> 'payment_id')::uuid, (e ->> 'amount')::numeric, e ->> 'payout_kind'
                  FROM pos_approval_request r, jsonb_array_elements(r.action -> 'parts') e WHERE r.id = NEW.approval_request_id
                  EXCEPT SELECT p.payment_id, p.amount, p.payout_kind FROM pos_refund_part p WHERE p.refund_id = NEW.id) THEN
      RAISE EXCEPTION 'Refund %: an approval pays back exactly the parts asked', NEW.refund_number;
    END IF;
    IF (SELECT jsonb_typeof(r.action -> 'cancel') = 'object' FROM pos_approval_request r WHERE r.id = NEW.approval_request_id)
       <> EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.refund_id = NEW.id) THEN
      RAISE EXCEPTION 'Refund %: an approval cancels lines only when that was asked', NEW.refund_number;
    END IF;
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

-- A POS-3 table changed here (revision 3, re-check nit; Down removes it): a
-- department screen (STATION) or a KITCHEN user never opens a shift, so no
-- drawer, sale, refund or debt payment is ever theirs. POS-3's pos_shift_guard
-- already refuses a STATION (it fires first, its message); this adds KITCHEN.
CREATE FUNCTION pos_guard_shift_open_pos5() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app_user WHERE id = NEW.cashier_id AND role IN ('STATION', 'KITCHEN')) THEN
    RAISE EXCEPTION 'A department screen or kitchen user does not open a shift';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_shift_pos5_open_guard BEFORE INSERT ON pos_shift FOR EACH ROW EXECUTE FUNCTION pos_guard_shift_open_pos5();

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
CREATE INDEX pos_rider_handover_cancellation_idx ON pos_rider_handover (cancellation_id) WHERE cancellation_id IS NOT NULL;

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
  PERFORM pos_check_money_actor(NEW.written_by);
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
  SELECT rider_id, created_tx, before_due_confirmed INTO w FROM pos_rider_writeoff WHERE id = NEW.writeoff_id;
  IF w.created_tx IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'Write-off lines are written with their write-off, in its transaction';
  END IF;
  IF NEW.handover_id IS NOT NULL THEN
    PERFORM 1 FROM pos_order o JOIN pos_rider_handover x ON x.order_id = o.id WHERE x.id = NEW.handover_id FOR UPDATE OF o;
    SELECT rider_id, status, amount_due, paid_before, due_at INTO h FROM pos_rider_handover WHERE id = NEW.handover_id FOR UPDATE;
    IF h.rider_id IS DISTINCT FROM w.rider_id OR h.status <> 'OUT' OR NEW.amount <> h.amount_due THEN
      RAISE EXCEPTION 'A write-off takes an OUT hand-over of its rider, at the amount on his slip';
    END IF;
    -- Security review M-4 (b): a paid-before order owes nothing; it is not written off.
    IF h.paid_before THEN
      RAISE EXCEPTION 'A hand-over paid before is not written off (nothing is owed)';
    END IF;
    IF h.due_at >= clock_timestamp() AND NOT w.before_due_confirmed THEN
      RAISE EXCEPTION 'A hand-over is written off before its due time only with that confirmation';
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

-- 9h. Rider debt payments (PKQ-70): by the cashier of an open shift, into it;
-- the rider locked (POS-4 lock order: shift -> ... -> rider); never more than
-- he owes now; at COMMIT the cash is in the drawer (RIDER_DEBT entry).
CREATE FUNCTION pos_guard_rider_debt_payment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  owed numeric(14,2);
BEGIN
  -- Revision 3 (re-check nit): money is never received by a screen account.
  PERFORM pos_check_money_actor(NEW.received_by);
  SELECT status, cashier_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
  IF s.status IS DISTINCT FROM 'OPEN' OR s.cashier_id <> NEW.received_by THEN
    RAISE EXCEPTION 'A rider''s debt is received by the cashier of an open shift, into that shift';
  END IF;
  PERFORM 1 FROM pos_rider WHERE id = NEW.rider_id FOR UPDATE;
  owed := pos_rider_debt(NEW.rider_id);
  IF NEW.amount > owed THEN
    RAISE EXCEPTION 'A rider pays back at most what he owes from write-offs (%)', owed;
  END IF;
  NEW.created_tx := pg_current_xact_id();
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_rider_debt_payment_guard BEFORE INSERT ON pos_rider_debt_payment FOR EACH ROW EXECUTE FUNCTION pos_guard_rider_debt_payment();
CREATE TRIGGER pos_rider_debt_payment_immutable BEFORE UPDATE OR DELETE ON pos_rider_debt_payment FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_rider_debt_payment_no_truncate BEFORE TRUNCATE ON pos_rider_debt_payment FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

CREATE FUNCTION pos_check_rider_debt_payment_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pos_cash_entry e WHERE e.rider_debt_payment_id = NEW.id AND e.kind = 'RIDER_DEBT' AND e.amount = NEW.amount
                   AND e.shift_id = NEW.shift_id) THEN
    RAISE EXCEPTION 'Rider debt payment %: the cash is not in the receiving cashier''s account', NEW.payment_number;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_rider_debt_payment_state AFTER INSERT ON pos_rider_debt_payment
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_rider_debt_payment_state();

-- 9h2. Unpaid-bill prints (M-3): an unpaid order that is not cancelled whole,
-- the total of this moment (the bill rule 5.1), never by a department screen.
CREATE FUNCTION pos_guard_unpaid_print() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o record;
  st record;
  base numeric(14,2);
  total numeric(14,2);
BEGIN
  SELECT branch_id, paid_at, items_total INTO o FROM pos_order WHERE id = NEW.order_id AND branch_id = NEW.branch_id FOR SHARE;
  IF o.paid_at IS NOT NULL OR EXISTS (SELECT 1 FROM pos_cancellation WHERE order_id = NEW.order_id AND scope = 'ORDER') THEN
    RAISE EXCEPTION 'An unpaid bill is printed only for an unpaid order that is not cancelled';
  END IF;
  PERFORM pos_check_money_actor(NEW.printed_by);
  SELECT tax_mode, tax_rate INTO st FROM pos_setting WHERE branch_id = NEW.branch_id;
  base := o.items_total - pos_order_cancelled_total(NEW.order_id) + pos_order_delivery_charge(NEW.order_id) - pos_order_discount_total(NEW.order_id);
  total := base + CASE WHEN st.tax_mode = 'EXCLUSIVE' THEN pos_bill_tax(base, st.tax_mode, st.tax_rate) ELSE 0 END;
  IF NEW.printed_total <> total THEN
    RAISE EXCEPTION 'An unpaid bill print records the total printed, the bill of this moment (%)', total;
  END IF;
  NEW.printed_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_unpaid_print_guard BEFORE INSERT ON pos_unpaid_print FOR EACH ROW EXECUTE FUNCTION pos_guard_unpaid_print();
CREATE TRIGGER pos_unpaid_print_immutable BEFORE UPDATE OR DELETE ON pos_unpaid_print FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_unpaid_print_no_truncate BEFORE TRUNCATE ON pos_unpaid_print FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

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

-- 10. Business day. POS-4's guard re-created with two changes: an order
-- cancelled whole, or written off with its rider, is not "unpaid"; and
-- (revision 3, re-check MINOR C) a day is opened for a date that is not after
-- today's Karachi date and not before the branch's latest business date (the
-- 7 days of PKQ-67 count business dates). Beside it: not closed while any
-- approval request of the branch waits (R-75).
CREATE OR REPLACE FUNCTION pos_guard_business_day() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  latest date;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' OR NEW.last_token <> 0 THEN
      RAISE EXCEPTION 'A business day starts OPEN with no token used';
    END IF;
    IF NEW.business_date > (clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date THEN
      RAISE EXCEPTION 'A business day is not opened for a date after today (%)', (clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date;
    END IF;
    SELECT max(business_date) INTO latest FROM pos_business_day WHERE branch_id = NEW.branch_id;
    IF NEW.business_date < latest THEN
      RAISE EXCEPTION 'A business day is not opened for a date before the branch''s latest business day (%)', latest;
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

-- Unused spares of the day are closed (WASTED, "Unused at day close") by the
-- closing transaction itself, before the day (PKQ-69 DEFAULT): a day is never
-- closed with an OPEN spare.
CREATE FUNCTION pos_guard_business_day_spares() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'OPEN' AND NEW.status = 'CLOSED'
     AND EXISTS (SELECT 1 FROM pos_spare WHERE business_day_id = NEW.id AND status = 'OPEN') THEN
    RAISE EXCEPTION 'A business day closes its unused spares (as wasted) first';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_business_day_spares_guard BEFORE UPDATE OF status ON pos_business_day
FOR EACH ROW EXECUTE FUNCTION pos_guard_business_day_spares();

-- 11. Insert-only: the retry identities.
CREATE TRIGGER pos_action_request_immutable BEFORE UPDATE OR DELETE ON pos_action_request FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_action_request_no_truncate BEFORE TRUNCATE ON pos_action_request FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 12. Document numbers: APPROVAL, REFUND, RIDER_WRITEOFF, RIDER_DEBT (per
-- branch, from 1, no gap). The POS-4 check function re-created with the four kinds.
ALTER TABLE pos_doc_counter DROP CONSTRAINT pos_doc_counter_doc_kind_check,
  ADD CONSTRAINT pos_doc_counter_doc_kind_check CHECK (doc_kind IN ('BILL', 'CREDIT_REQUEST', 'COLLECTION', 'RIDER_SLIP', 'RIDER_RECEIPT',
    'APPROVAL', 'REFUND', 'RIDER_WRITEOFF', 'RIDER_DEBT'));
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
  ELSIF NEW.doc_kind = 'RIDER_WRITEOFF' THEN
    used := EXISTS (SELECT 1 FROM pos_rider_writeoff WHERE branch_id = NEW.branch_id AND writeoff_number = NEW.last_number);
  ELSE
    used := EXISTS (SELECT 1 FROM pos_rider_debt_payment WHERE branch_id = NEW.branch_id AND payment_number = NEW.last_number);
  END IF;
  IF NOT used THEN
    RAISE EXCEPTION '% number % was drawn but no document has it', NEW.doc_kind, NEW.last_number;
  END IF;
  RETURN NULL;
END $$;

-- 13. Money audit: DISCOUNT (APPLY, REMOVE), CANCELLATION (CANCEL), REFUND
-- (REFUND), APPROVAL_REQUEST (REQUEST, APPROVE, REJECT, WITHDRAW, STALE),
-- RIDER_WRITEOFF (WRITE_OFF), RIDER_DEBT_PAYMENT (RECEIVE), SPARE (USE, WASTE),
-- ORDER / PRINT_UNPAID (an unpaid bill printed, with the total printed:
-- Security review M-3).
-- The department screen's "Seen" and "Use spare": kds_ticket_audit CANCEL_SEEN,
-- SPARE_USED.
ALTER TABLE pos_money_audit
  DROP CONSTRAINT pos_money_audit_entity_type_check,
  ADD CONSTRAINT pos_money_audit_entity_type_check CHECK (entity_type IN ('SHIFT', 'BILL', 'CUSTOMER', 'PAYMENT_METHOD', 'CREDIT_REQUEST',
    'COLLECTION', 'DELIVERY_AREA', 'RIDER', 'RIDER_SLIP', 'RIDER_RECEIPT', 'ORDER', 'BUSINESS_DAY', 'DISCOUNT', 'CANCELLATION', 'REFUND',
    'APPROVAL_REQUEST', 'RIDER_WRITEOFF', 'RIDER_DEBT_PAYMENT', 'SPARE')),
  DROP CONSTRAINT pos_money_audit_action_check,
  ADD CONSTRAINT pos_money_audit_action_check CHECK (action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW', 'PAY', 'REPRINT', 'CREATE',
    'UPDATE', 'OPENING_BALANCE', 'REQUEST', 'APPROVE', 'REJECT', 'CANCEL', 'COLLECT', 'HANDOVER', 'RECEIVE', 'DELIVERY_CHARGE',
    'CLOSE_RIDERS_OUT', 'APPLY', 'REMOVE', 'REFUND', 'WITHDRAW', 'STALE', 'WRITE_OFF', 'USE', 'WASTE', 'PRINT_UNPAID')),
  DROP CONSTRAINT pos_money_audit_action,
  ADD CONSTRAINT pos_money_audit_action CHECK (CASE entity_type
    WHEN 'SHIFT' THEN action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW')
    WHEN 'BILL' THEN action IN ('PAY', 'REPRINT')
    WHEN 'CUSTOMER' THEN action IN ('CREATE', 'UPDATE', 'OPENING_BALANCE')
    WHEN 'CREDIT_REQUEST' THEN action IN ('REQUEST', 'APPROVE', 'REJECT', 'CANCEL')
    WHEN 'COLLECTION' THEN action = 'COLLECT'
    WHEN 'RIDER_SLIP' THEN action = 'HANDOVER'
    WHEN 'RIDER_RECEIPT' THEN action = 'RECEIVE'
    WHEN 'ORDER' THEN action IN ('DELIVERY_CHARGE', 'PRINT_UNPAID')
    WHEN 'BUSINESS_DAY' THEN action = 'CLOSE_RIDERS_OUT'
    WHEN 'DISCOUNT' THEN action IN ('APPLY', 'REMOVE')
    WHEN 'CANCELLATION' THEN action = 'CANCEL'
    WHEN 'REFUND' THEN action = 'REFUND'
    WHEN 'APPROVAL_REQUEST' THEN action IN ('REQUEST', 'APPROVE', 'REJECT', 'WITHDRAW', 'STALE')
    WHEN 'RIDER_WRITEOFF' THEN action = 'WRITE_OFF'
    WHEN 'RIDER_DEBT_PAYMENT' THEN action = 'RECEIVE'
    WHEN 'SPARE' THEN action IN ('USE', 'WASTE')
    ELSE action IN ('CREATE', 'UPDATE') END);
ALTER TABLE kds_ticket_audit DROP CONSTRAINT kds_ticket_audit_action_check,
  ADD CONSTRAINT kds_ticket_audit_action_check CHECK (action IN ('READY', 'RECALL', 'HANDOVER_READY', 'CANCEL_SEEN', 'SPARE_USED'));

-- 14. Notifications (P1a): discount / cancel / refund approvals (ACTION,
-- Approve / Reject in the app; no lock-screen token), "day closed" (INFO) and
-- "rider written off" (INFO to Owners, Security review MINOR-5) and "card /
-- JazzCash refunded in cash" (INFO to Owners, entity POS_REFUND, revision 3).
SELECT pg_temp.pos5_set_values('outbox_event', 'outbox_event_entity_type_check', 'entity_type',
  ARRAY['POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND'], ARRAY[]::text[]);
SELECT pg_temp.pos5_set_values('notification', 'notification_entity_type_check', 'entity_type',
  ARRAY['POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND'], ARRAY[]::text[]);
SELECT pg_temp.pos5_set_values('notification_action', 'notification_action_entity_type_check', 'entity_type',
  ARRAY['POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND'], ARRAY[]::text[]);

-- 14b. Live data: KDS_SPARE (one row per spare, scoped to its department like
-- KDS_TICKET, view permission kds.ticket.view; fails closed).
SELECT pg_temp.pos5_set_values('data_change', 'data_change_entity_type_check', 'entity_type', ARRAY['KDS_SPARE'], ARRAY[]::text[]);
ALTER TABLE data_change DROP CONSTRAINT data_change_department_scope;
ALTER TABLE data_change ADD CONSTRAINT data_change_department_scope
  CHECK ((entity_type IN ('KDS_TICKET', 'KDS_SPARE')) = (department_id IS NOT NULL));
ALTER TABLE data_change ADD CONSTRAINT data_change_kds_spare_permission
  CHECK (entity_type <> 'KDS_SPARE' OR view_permission = 'kds.ticket.view');
CREATE FUNCTION pos_guard_data_change_spare() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.entity_type = 'KDS_SPARE' AND NOT EXISTS (
       SELECT 1 FROM pos_spare s WHERE s.id = NEW.entity_id AND s.id::text = NEW.entity_key
         AND s.branch_id = NEW.branch_id AND s.department_id = NEW.department_id) THEN
    RAISE EXCEPTION 'A KDS_SPARE data change is scoped to its spare''s department';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER data_change_kds_spare_scope BEFORE INSERT OR UPDATE ON data_change
FOR EACH ROW EXECUTE FUNCTION pos_guard_data_change_spare();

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
-- a POS-5 entity type, a KDS_SPARE live row; a spare, spare use or rider
-- debt payment, an unpaid-bill print; a per-user override of a POS-5 code. Otherwise it removes the
-- POS-5 objects and seeds and restores every earlier check and function
-- exactly; in the shared CHECK lists it removes only POS-5's own values.
LOCK TABLE pos_business_day, pos_order, pos_order_line, kds_ticket, pos_bill, pos_cash_entry, pos_customer_ledger, pos_doc_counter,
  pos_money_audit, kds_ticket_audit, pos_rider_handover, pos_rider_slip, pos_shift, pos_credit_request, outbox_event, notification,
  notification_action, user_permission_override, pos_discount, pos_cancellation, pos_cancellation_line, pos_refund, pos_refund_part,
  pos_approval_request, pos_rider_writeoff, pos_rider_writeoff_line, pos_action_request, pos_spare, pos_spare_use, pos_rider_debt_payment,
  pos_unpaid_print, data_change IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_discount) OR EXISTS (SELECT 1 FROM pos_cancellation) OR EXISTS (SELECT 1 FROM pos_refund)
     OR EXISTS (SELECT 1 FROM pos_approval_request) OR EXISTS (SELECT 1 FROM pos_rider_writeoff) OR EXISTS (SELECT 1 FROM pos_action_request)
     OR EXISTS (SELECT 1 FROM pos_spare) OR EXISTS (SELECT 1 FROM pos_spare_use) OR EXISTS (SELECT 1 FROM pos_rider_debt_payment)
     OR EXISTS (SELECT 1 FROM pos_unpaid_print)
     OR EXISTS (SELECT 1 FROM pos_doc_counter WHERE doc_kind IN ('APPROVAL', 'REFUND', 'RIDER_WRITEOFF', 'RIDER_DEBT'))
     OR EXISTS (SELECT 1 FROM pos_cash_entry WHERE refund_part_id IS NOT NULL OR rider_debt_payment_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_customer_ledger WHERE refund_part_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of POS-5 refused: discounts, cancellations, refunds, approval requests, write-offs, spares, rider debt payments or unpaid-bill prints exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_bill WHERE discount_total <> 0 OR cancelled_total <> 0)
     OR EXISTS (SELECT 1 FROM pos_order_line WHERE status = 'CANCELLED') OR EXISTS (SELECT 1 FROM kds_ticket WHERE status = 'CANCELLED')
     OR EXISTS (SELECT 1 FROM pos_rider_handover WHERE status IN ('CANCELLED', 'WRITTEN_OFF') OR discount_total <> 0 OR cancelled_total <> 0) THEN
    RAISE EXCEPTION 'Rollback of POS-5 refused: bills, lines, tickets or hand-overs carry POS-5 states';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_money_audit WHERE entity_type IN ('DISCOUNT', 'CANCELLATION', 'REFUND', 'APPROVAL_REQUEST', 'RIDER_WRITEOFF',
       'RIDER_DEBT_PAYMENT', 'SPARE') OR action = 'PRINT_UNPAID')
     OR EXISTS (SELECT 1 FROM kds_ticket_audit WHERE action IN ('CANCEL_SEEN', 'SPARE_USED')) THEN
    RAISE EXCEPTION 'Rollback of POS-5 refused: the audit has POS-5 rows';
  END IF;
  IF EXISTS (SELECT 1 FROM outbox_event WHERE entity_type IN ('POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND'))
     OR EXISTS (SELECT 1 FROM notification WHERE entity_type IN ('POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND'))
     OR EXISTS (SELECT 1 FROM notification_action WHERE entity_type IN ('POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND'))
     OR EXISTS (SELECT 1 FROM data_change WHERE entity_type = 'KDS_SPARE') THEN
    RAISE EXCEPTION 'Rollback of POS-5 refused: POS-5 notifications or live rows exist';
  END IF;
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('pos.discount.request', 'pos.discount.approve', 'pos.cancel.request',
       'pos.cancel.approve', 'pos.refund.request', 'pos.refund.approve', 'pos.rider.writeoff', 'pos.report.view')) THEN
    RAISE EXCEPTION 'Rollback of POS-5 refused: per-user overrides of POS-5 permissions exist; an Owner must remove them first';
  END IF;
END $$;

DELETE FROM role_permission WHERE permission_code IN ('pos.discount.request', 'pos.discount.approve', 'pos.cancel.request', 'pos.cancel.approve',
  'pos.refund.request', 'pos.refund.approve', 'pos.rider.writeoff', 'pos.report.view');

CREATE OR REPLACE FUNCTION pg_temp.pos5_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  def text;
  current_values text[];
  wanted text[];
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c WHERE c.conrelid = p_table AND c.conname = p_constraint;
  IF def IS NULL THEN
    RAISE EXCEPTION 'Constraint % of % not found', p_constraint, p_table;
  END IF;
  SELECT array_agg(replace(r.m[1], '''''', '''') ORDER BY r.ord) INTO current_values
    FROM regexp_matches(def, '''((?:[^'']|'''')*)''', 'g') WITH ORDINALITY AS r(m, ord);
  IF current_values IS NULL OR def IS DISTINCT FROM format('CHECK ((%I = ANY (ARRAY[%s])))', p_column,
       (SELECT string_agg(quote_literal(x.v) || '::text', ', ' ORDER BY x.o) FROM unnest(current_values) WITH ORDINALITY AS x(v, o))) THEN
    RAISE EXCEPTION 'Constraint % of % is not a plain list of values; refused: %', p_constraint, p_table, def;
  END IF;
  SELECT array_agg(v ORDER BY o) INTO wanted FROM (
    SELECT v, o FROM unnest(current_values) WITH ORDINALITY AS x(v, o) WHERE NOT (v = ANY (p_remove))
    UNION ALL
    SELECT v, 100000 + o FROM unnest(p_add) WITH ORDINALITY AS y(v, o) WHERE NOT (v = ANY (current_values))) z;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', p_table, p_constraint);
  EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (%I IN (%s))', p_table, p_constraint, p_column,
    (SELECT string_agg(quote_literal(v), ', ') FROM unnest(wanted) AS v));
END $$;

DROP TRIGGER data_change_kds_spare_scope ON data_change;
DROP FUNCTION pos_guard_data_change_spare();
ALTER TABLE data_change DROP CONSTRAINT data_change_kds_spare_permission;
ALTER TABLE data_change DROP CONSTRAINT data_change_department_scope;
ALTER TABLE data_change ADD CONSTRAINT data_change_department_scope CHECK ((entity_type = 'KDS_TICKET') = (department_id IS NOT NULL));
SELECT pg_temp.pos5_set_values('data_change', 'data_change_entity_type_check', 'entity_type', ARRAY[]::text[], ARRAY['KDS_SPARE']);
SELECT pg_temp.pos5_set_values('notification_action', 'notification_action_entity_type_check', 'entity_type', ARRAY[]::text[],
  ARRAY['POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND']);
SELECT pg_temp.pos5_set_values('notification', 'notification_entity_type_check', 'entity_type', ARRAY[]::text[],
  ARRAY['POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND']);
SELECT pg_temp.pos5_set_values('outbox_event', 'outbox_event_entity_type_check', 'entity_type', ARRAY[]::text[],
  ARRAY['POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND']);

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
DROP TRIGGER pos_business_day_spares_guard ON pos_business_day;
DROP FUNCTION pos_guard_business_day_spares();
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
DROP INDEX pos_rider_handover_cancellation_idx;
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

DROP TRIGGER pos_shift_pos5_open_guard ON pos_shift;
DROP FUNCTION pos_guard_shift_open_pos5();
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
DROP TRIGGER pos_cash_entry_pos5_guard ON pos_cash_entry;
DROP FUNCTION pos_guard_cash_entry_pos5();
DROP INDEX pos_cash_entry_one_rider_debt;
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
  DROP CONSTRAINT pos_cash_entry_rider_debt_payment,
  DROP CONSTRAINT pos_cash_entry_refund_part,
  DROP COLUMN rider_debt_payment_id,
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
DROP TABLE pos_unpaid_print;
DROP FUNCTION pos_guard_unpaid_print();
DROP TABLE pos_rider_debt_payment;
DROP FUNCTION pos_check_rider_debt_payment_state();
DROP FUNCTION pos_guard_rider_debt_payment();
DROP FUNCTION pos_rider_debt(uuid);
DROP TABLE pos_spare_use;
DROP TABLE pos_spare;
DROP FUNCTION pos_check_spare_state();
DROP FUNCTION pos_guard_spare_use();
DROP FUNCTION pos_guard_spare();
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
DROP FUNCTION pos_cancellation_matches(uuid, jsonb);
DROP FUNCTION pos_check_approval_link(uuid, uuid, text[], uuid, uuid, numeric);
DROP FUNCTION pos_check_money_actor(uuid);
DROP FUNCTION pos_guard_approval_request();
DROP FUNCTION pos_order_fingerprint(uuid, boolean);
DROP FUNCTION pos_refund_tax(numeric, numeric, numeric, numeric, numeric);
DROP FUNCTION pos_order_discount_total(uuid);
DROP FUNCTION pos_order_cancelled_total(uuid);
DROP FUNCTION pos_line_cancelled_quantity(uuid);
DROP FUNCTION pos_discount_amount(numeric, text, numeric);
```

Notes for the backend agent:

- The trigger messages are a backstop. The service checks every rule first and answers the codes of 6.12; a trigger message reaching a client is a bug (500), except these, mapped by constraint name or message [technical] (`mapPos5Race`): `pos_discount_one_per_order` / `pos_discount_one_per_line` → `409 DISCOUNT_EXISTS` (re-read the discount); `pos_approval_request_one_pending` → `409 APPROVAL_PENDING` (re-read the request); `pos_cancellation_one_whole` → `409 ORDER_CANCELLED`; `pos_action_request` primary key → read the stored row and replay (6.1); "The order changed since the request" → the STALE path of 7.3 (the service compares the fingerprint itself under the order lock, so this is a backstop); "cannot be more than the cash in the drawer" (a concurrent cash out) → `409 REFUND_EXCEEDS_DRAWER` with the drawer read again; "A refund is made in the OPEN business day" / "A rider write-off is made in the OPEN business day" / "A spare is kept only in the OPEN business day" (the day closing meanwhile) → `409 NO_OPEN_DAY`; "Only an OPEN spare is used" (two screens use one spare) → `409 SPARE_NOT_OPEN`; "A rider pays back at most what he owes" (two counters at once) → `409 DEBT_EXCEEDED` with the debt read again. Revision 3: "An approval request is made only while the business day is OPEN" (the day closing meanwhile) → `409 NO_OPEN_DAY`. Anything else is a 500 (e.g. "older than 7 days" / "paid more than 7 days ago": the service answers `REFUND_TOO_OLD` first). POS-2's `startDay` maps "A business day is not opened for a date before the branch's latest business day" → `409 DAY_DATE_BEFORE_LATEST` (`latest_date`; only a server clock set back can cause it, 6.10) [technical].
- Stamped by triggers (no grant): `created_tx`, `created_at` (discount, cancellation, refund, write-off, request, spare, debt payment), `removed_at`, `seen_at`, `decided_at`, `decided_tx`, `closed_at` (hand-over, spare), `printed_at`. Read them back with `RETURNING`.
- **Figures after the lock, in statements of their own** (POS-4 build note 10): `pos_order_cancelled_total`, `pos_order_discount_total`, `pos_order_delivery_charge` and `pos_order_fingerprint` are read in a statement **after** the order is locked (a STABLE function inside the locking statement would use the snapshot taken before the wait).
- **Write orders inside one transaction** (the guards depend on them): discount: (request APPROVED →) discount row → audit → live. Cancellation: (refund and its parts first, when paid) → cancellation header → its lines in `line_no` order (a DEAL line before its parts) → line statuses CANCELLED (fully cancelled ticket lines, order not Done) → tickets (CANCELLED when every line is; READY when no line is NEW any more) → the order (READY when no ticket is NEW; DONE with `done_by` = the canceller when the whole order is cancelled and it was not Done) → active discounts of fully cancelled lines REMOVED (order unpaid, never handed over; `removed_by` = the cancellation's requester, `remove_reason` = "Cancelled with its line (cancellation of order #1043)", audit DISCOUNT / REMOVE with `via: 'CANCEL'` and the cancellation id) → **spares** (one per AFTER_READY ITEM / deal-part line, and per AFTER_DONE line when the food came back) → the hand-over CANCELLED (whole cancel of an order OUT) → audits → outbox → live (POS_ORDER, KDS_TICKET, KDS_SPARE, POS_RIDER). Refund: refund → parts → REFUND cash entries (every cash payout) → REVERSAL ledger rows → (cancellation as above with `refund_id`, same requester / approver / request) → audits → live. Write-off: write-off → lines → hand-overs WRITTEN_OFF → outbox resolves + `pos.rider_written_off` → audit → live. Use spare: the line READY (`ready_seq` + 1, `ready_by` = the user) → tickets / order as POS-2 Ready → the use → the spare USED when fully used → `kds_ticket_audit` SPARE_USED + money audit SPARE / USE → live. Waste spare: the spare WASTED → audit SPARE / WASTE → live KDS_SPARE. Debt payment: payment → RIDER_DEBT cash entry → audit RIDER_DEBT_PAYMENT / RECEIVE → retry row → live POS_RIDER. Unpaid-bill print: the print row → audit ORDER / PRINT_UNPAID. Refund with a card / JazzCash part paid out in cash: … → outbox `pos.refund_cash_payout` (INFO, Owners; revision 3) before the live rows. Delivery-charge change (POS-4, changed): the change row → audit ORDER / DELIVERY_CHARGE (with `unpaid_bill_printed` and `printed_bill_ack` when it is a decrease after a print) → live. Day close: OPEN spares of the day WASTED ("Unused at day close", closed by the closer) → the day CLOSED. Approval: the request APPROVED first (its guard compares the fingerprint before anything changes), then the action's documents naming it.
- The deferred checks (`pos_cancellation_state`, `pos_refund_state`, `pos_approval_request_state`, `pos_rider_writeoff_state`, `pos_spare_use_state`, `pos_rider_debt_payment_state`, and POS-2's ticket / order checks) run at COMMIT; a refusal there rolls everything back.
- `writeBill` (POS-3, the only bill writer) takes `cancelledTotal` and `discountTotal` (read after the order lock with the two functions; the rider receipt passes the hand-over's snapshot, which equals them: no discount or line cancel is possible while OUT). `computeBill` gains both (5.1).

### 2.3 Runtime grants — append to `backend/scripts/runtime-grants.sql`

```sql
-- POS-5 (migration 202612200010_pos_discounts_cancels_refunds, docs/engineering/pos-5-contract.md 2.3).
-- Insert the columns the service sets; update only what the guards allow to
-- change. Stamped by triggers (no grant): created_tx, created_at, removed_at,
-- seen_at, decided_at, decided_tx, closed_at (hand-over, spare), printed_at. No DELETE or TRUNCATE.
GRANT SELECT ON pos_discount, pos_cancellation, pos_cancellation_line, pos_refund, pos_refund_part, pos_approval_request,
  pos_rider_writeoff, pos_rider_writeoff_line, pos_action_request, pos_spare, pos_spare_use, pos_rider_debt_payment,
  pos_unpaid_print TO :"runtime_role";
GRANT INSERT (id, branch_id, order_id, line_id, discount_kind, value, base_amount, amount, reason, requested_by, approved_by,
  approval_request_id), UPDATE (status, removed_by, remove_reason) ON pos_discount TO :"runtime_role";
GRANT INSERT (id, branch_id, order_id, scope, reason, requested_by, approved_by, approval_request_id, refund_id, amount)
  ON pos_cancellation TO :"runtime_role";
GRANT INSERT (id, branch_id, cancellation_id, line_id, quantity, amount, stage, ready_seq, ticket_id), UPDATE (seen_by)
  ON pos_cancellation_line TO :"runtime_role";
GRANT INSERT (id, branch_id, refund_number, bill_id, order_id, business_day_id, shift_id, refunded_by, approved_by, approval_request_id,
  amount, tax_amount, reason) ON pos_refund TO :"runtime_role";
GRANT INSERT (id, branch_id, refund_id, part_no, payment_id, method_kind, method_name, amount, payout_kind, reference, customer_id)
  ON pos_refund_part TO :"runtime_role";
GRANT INSERT (id, branch_id, request_number, kind, order_id, bill_id, shift_id, requested_by, action, amount, bill_total_before,
  bill_total_after, basis, reason), UPDATE (status, decided_by, decision_note) ON pos_approval_request TO :"runtime_role";
GRANT INSERT (id, branch_id, writeoff_number, rider_id, business_day_id, written_by, reason, orders_total, change_total, before_due_confirmed)
  ON pos_rider_writeoff TO :"runtime_role";
GRANT INSERT (id, branch_id, writeoff_id, handover_id, slip_id, amount) ON pos_rider_writeoff_line TO :"runtime_role";
GRANT INSERT (branch_id, actor_id, request_key, request_hash, kind, discount_id, cancellation_id, refund_id, writeoff_id, approval_request_id)
  ON pos_action_request TO :"runtime_role";
-- Bills: the discount (POS-3 hook, now lifted) and the value cancelled before payment.
GRANT INSERT (discount_total, cancelled_total) ON pos_bill TO :"runtime_role";
GRANT INSERT (refund_part_id, rider_debt_payment_id) ON pos_cash_entry TO :"runtime_role";
-- Spares (PKQ-68 / PKQ-69) and their use; rider debt payments (PKQ-70).
GRANT INSERT (id, branch_id, cancellation_line_id, business_day_id, department_id, menu_item_id, menu_item_size_id, quantity),
  UPDATE (status, closed_by, close_reason) ON pos_spare TO :"runtime_role";
GRANT INSERT (id, branch_id, spare_id, line_id, ready_seq, quantity, used_by) ON pos_spare_use TO :"runtime_role";
GRANT INSERT (id, branch_id, payment_number, rider_id, shift_id, received_by, amount, note, request_key, request_hash)
  ON pos_rider_debt_payment TO :"runtime_role";
-- Unpaid-bill prints (Security review M-3).
GRANT INSERT (id, branch_id, order_id, printed_total, printed_by) ON pos_unpaid_print TO :"runtime_role";
GRANT INSERT (refund_part_id) ON pos_customer_ledger TO :"runtime_role";
GRANT INSERT (cancelled_total, discount_total), UPDATE (cancellation_id, writeoff_id) ON pos_rider_handover TO :"runtime_role";
```

Without these grants every POS-5 write fails with a permission error. The outbox, notification and `data_change` tables keep their grants. The runtime has no SELECT on audit tables; the unpaid-bill print is therefore its own readable table (M-3).

### 2.4 Lock order and write order (one order everywhere; no deadlock between actions)

**Lock order** (extends POS-4 2.4): **shift → business day → order counter → rider → order → tickets → spare → delivery area (`FOR SHARE`) → rider hand-over → rider slip → bill → approval request → credit request → customer → POS setting (`FOR SHARE`) → document counter.** An action takes only the locks it needs, always in this order; several rows of one kind in id order. Every POS-5 action locks the **order** before reading its figures; a request is locked only after its order; a bill only after its order. **Every route that inserts an approval request** takes the branch's OPEN business day `FOR SHARE` first (after the requester's shift for a cash refund, before the order): the request guard does the same as a backstop, so a request and a day close never pass each other — the close waits for the request and is refused ("requests waiting"), or the request waits for the close and is refused (`409 NO_OPEN_DAY`) (re-check MINOR B, race r15 / r15b). The mode (direct or request) is known from the caller's codes before any lock. Document counters: each POS-5 transaction draws one kind (APPROVAL, REFUND, RIDER_WRITEOFF or RIDER_DEBT) [technical].

| Action | Transaction steps (in this order) |
|---|---|
| **Discount** (6.4; direct or request) | (1) advisory lock `pos-action:<branch>:<user>:<key>`, read `pos_action_request`: same hash → replay (the stored result **in its current state**), other hash → `409 IDEMPOTENCY_CONFLICT`; (2) plain reads: the order and the line of the branch (`404 POS_ORDER_NOT_FOUND` / `POS_ORDER_LINE_NOT_FOUND`); (2b) request mode (only `pos.discount.request`): the OPEN day `FOR SHARE` (`409 NO_OPEN_DAY`, MINOR B); (3) lock the order `FOR UPDATE`; in this order: paid → `409 ORDER_ALREADY_PAID`; cancelled whole → `409 ORDER_CANCELLED`; any hand-over → `409 ALREADY_HANDED_OVER`; a PENDING credit request → `409 CREDIT_APPROVAL_PENDING`; a PENDING approval request → `409 APPROVAL_PENDING`; the line a deal part or fully cancelled → `409 LINE_NOT_DISCOUNTABLE`; an ACTIVE discount on the same target → `409 DISCOUNT_EXISTS`; (4) base and amount (statements after the lock, 5.2): base 0 → `409 NOTHING_TO_DISCOUNT`; the order's last unpaid-bill print (`pos_unpaid_print`) is read for the confirmation / request facts (M-3); AMOUNT > base → `409 DISCOUNT_TOO_LARGE`; amount ≠ the body's `expected_amount` → `409 DISCOUNT_CHANGED` (fresh figures); (5a) **direct** (the caller holds `pos.discount.approve`): when an unpaid bill was printed and the body lacks `printed_bill_ack: true` → `409 UNPAID_BILL_PRINTED` ("Unpaid bill printed hh:mm for Rs X" — the confirmation, M-3); insert the discount, audit DISCOUNT / APPLY (with the print time and total), the retry row; (5b) **request** (only `pos.discount.request`): draw APPROVAL, insert the request (`basis` = the fingerprint read after the lock, `action` = the normalised body), audit APPROVAL_REQUEST / REQUEST, outbox `pos.discount_approval_needed`, the retry row; (6) live: the POS_ORDER row — **last**; COMMIT |
| **Remove a discount** (6.4.1) | (1) plain read of the discount (branch, `404 DISCOUNT_NOT_FOUND`); (2) lock its order; paid → `409 ORDER_ALREADY_PAID`; cancelled whole → `409 ORDER_CANCELLED` (21.5); any hand-over → `409 ALREADY_HANDED_OVER`; a PENDING credit request → `409 CREDIT_APPROVAL_PENDING` (21.5); a PENDING approval request → `409 APPROVAL_PENDING`; (3) lock the discount; not ACTIVE → `409 DISCOUNT_NOT_ACTIVE` (with it: a repeat after a lost answer shows the outcome); (4) REMOVED (who, reason), audit DISCOUNT / REMOVE; (5) live POS_ORDER; COMMIT |
| **Cancellation** (6.5; direct or request) | (1) idempotency as above (`CANCEL:<order>`); (2) plain reads: order, lines (`404`); (2b) the OPEN day `FOR SHARE` in every mode (PKQ-356: a cancellation and the day close are in one order); none open: request mode → `409 NO_OPEN_DAY` (MINOR B), direct mode goes on without a day; (3) the order's hand-over OUT → lock its rider `FOR UPDATE`; (4) lock the order; paid → `409 ORDER_ALREADY_PAID` (with the bill: "Refund the bill instead"); cancelled whole → `409 ORDER_CANCELLED`; PENDING credit / approval request → `409 CREDIT_APPROVAL_PENDING` / `APPROVAL_PENDING`; hand-over OUT and scope LINES → `409 ORDER_WITH_RIDER`; WRITTEN_OFF → `409 ORDER_WRITTEN_OFF`; (5) lock the tickets of the order `FOR UPDATE` in id order; (6) lock the hand-over (OUT) `FOR UPDATE`; (7) validate (5.3): the stage of each line now (for the spares and the facts); quantity > left → `409 QUANTITY_EXCEEDS_LEFT` (`lines` with what is left); a deal part named alone or a deal partly → `400 VALIDATION_ERROR`; a partial cancel of a discounted line → `409 LINE_HAS_DISCOUNT`; lines that cover everything left → scope ORDER [technical]; amount ≠ `expected_amount` → `409 CANCEL_CHANGED`; the order's newest unpaid-bill print (`pos_unpaid_print`) is read for the confirmation / request facts (re-check N-1); (8a) direct (`pos.cancel.approve`): when an unpaid bill was printed and the body lacks `printed_bill_ack: true` → `409 UNPAID_BILL_PRINTED` ("Unpaid bill printed hh:mm for Rs X" — the same confirmation as a discount, M-3 / N-1); write order of 2.2 notes (spares included); audit CANCELLATION / CANCEL (with the print time and total when there is one) (+ POS-2 `pos_order_audit` ORDER / DONE `via: 'CANCEL'` when it closes the order); outbox `pos.rider_overdue_resolved` (outcome CANCELLED) for a cancelled hand-over; (8b) request (`pos.cancel.request`): APPROVAL number, request, audit, outbox `pos.cancel_approval_needed` with `unpaid_bill_printed` in its facts and summary (nothing reaches the kitchen yet); the retry row; (9) live: POS_ORDER, the KDS_TICKET cards of the changed tickets, POS_RIDER (hand-over cancelled) — **last**; COMMIT |
| **Refund** (6.6; direct or request) | (1) idempotency (`REFUND:<bill>`); (2) plain reads: the bill (`404 POS_BILL_NOT_FOUND`), its payments, the lines to cancel; (3) a cash part: lock the **refunding cashier's** OPEN shift — direct: the caller's; request: the requester's (`409 NO_OPEN_SHIFT`); (4) the OPEN day `FOR SHARE` (`409 NO_OPEN_DAY`); (5) a cancel of an order OUT with a rider (paid before): lock the rider; (6) lock the order; PENDING approval request → `409 APPROVAL_PENDING`; (7) tickets (with a cancel); (8) hand-over (with a cancel); (9) lock the bill `FOR UPDATE`; its business date < the OPEN day's − 7, or its payment's Karachi date < today's Karachi date − 7 → `409 REFUND_TOO_OLD` (`bill_date`, `paid_date`, `last_refund_date` = the earlier of the two dates + 7; PKQ-67, everyone, re-check MINOR C); a CASH payout of a CARD / ONLINE part on the direct route without `pos.refund.approve` → `403`, of a CREDIT part → `400 VALIDATION_ERROR`; refunded so far; Σ parts > what is left → `409 REFUND_EXCEEDS_BILL` (`refundable`); a part above what is left of its payment → `409 REFUND_PART_EXCEEDS_PAYMENT` (`payment_id`, `left`); what is left ≠ the body's `expected_refundable` → `409 REFUNDABLE_CHANGED`; cash payouts (CASH parts and card / online parts paid out in cash) > the drawer → `409 REFUND_EXCEEDS_DRAWER` (`expected_cash`); a cancel: the checks of the cancellation (7); (10) credit parts: lock the customer; (11a) direct (`pos.refund.approve`): draw REFUND; refund, parts, REFUND entries, REVERSAL rows; the cancellation with `refund_id`; audits REFUND / REFUND (+ CANCELLATION / CANCEL); when a CARD / ONLINE part is paid out in cash, outbox `pos.refund_cash_payout` (INFO, Owners, 11); (11b) request (`pos.refund.request`): APPROVAL number, request with `shift_id` (a cash part), audit, outbox `pos.refund_approval_needed`; the retry row; (12) live — **last**; COMMIT |
| **Decision APPROVE** (6.7) | (1) plain read of the request (branch, `404 APPROVAL_REQUEST_NOT_FOUND`); the caller holds the kind's approve code (`403`) and is not the requester (`403 OWN_APPROVAL_REQUEST`); (2) REFUND with a cash part: lock the request's shift; (3) REFUND and CANCEL: the OPEN day `FOR SHARE` (CANCEL goes on without one, PKQ-356); (4) a cancel of an order OUT: lock the rider; (5) lock the order; (6) tickets; (7) hand-over; (8) REFUND: lock the bill; (9) lock the request; not PENDING → `409 ALREADY_DECIDED` (P1a "already handled", with the request); (10) fingerprint now ≠ `basis` → the request becomes **STALE** (decided by the approver), audit APPROVAL_REQUEST / STALE, outbox resolve (STALE), live POS_ORDER, **COMMIT**, answer `409 APPROVAL_STALE` (7.3); (11) re-check the action exactly as the direct route does, as the requester (the refunding cashier = the requester; his shift and drawer) — any refusal answers its code and leaves the request PENDING; (12) the request → APPROVED; the documents with `approval_request_id`, `requested_by` = the requester, `approved_by` = the approver; audits APPROVAL_REQUEST / APPROVE + the document's; outbox resolve (APPROVED) (+ `pos.refund_cash_payout` for a refund with a card / JazzCash part paid out in cash); live — **last**; COMMIT; after the answer the P1a `notification_action` row |
| **Decision REJECT / withdraw** | (1); (5) lock the order; (9) lock the request; not PENDING → `409 ALREADY_DECIDED`; → REJECTED (approver, note) / WITHDRAWN (only the requester, `404` for anyone else); audit; outbox resolve; live POS_ORDER; COMMIT |
| **Opening balance** (POS-3 9.4, PKQ-359) | the OPEN day `FOR SHARE` (none open: goes on without a day); then the customer and the steps of POS-3 |
| **Menu price write** (POS-1 2.2, PKQ-359): every write that appends to `menu_price_history`, the bulk change and the import too | the **price lock** (advisory, `pos-prices:<branch>`) SHARED; the menu version; the menu rows. It never takes the business day. An import holds only its own try-lock (`itp:data-import`) before it, which nothing here waits for |
| **"Seen"** (6.8) | lock the ticket `FOR UPDATE` (POS-2 order: ticket); the caller's department (a STATION: its own department, else `404`); every unseen cancellation line of the ticket's lines gets `seen_by`; `kds_ticket_audit` CANCEL_SEEN with the line ids; live KDS_TICKET; nothing unseen → `200`, nothing written |
| **Rider write-off** (6.9) | (1) idempotency (`WRITEOFF:<rider>`); (2) plain reads (`404`); (3) the OPEN day `FOR SHARE` (`409 NO_OPEN_DAY`); (4) the rider `FOR UPDATE`; (5) the hand-overs' orders `FOR UPDATE` in id order; (6) the hand-overs `FOR UPDATE`: this rider (`409 HANDOVER_OTHER_RIDER`), OUT (`409 HANDOVER_NOT_OUT`), not paid before (`409 HANDOVER_PAID_BEFORE`), due time passed unless `before_due_confirmed: true` (`409 HANDOVER_NOT_DUE`, MINOR-5); (7) the slips `FOR UPDATE`: this rider, change not back and not written off (`409 CHANGE_NOT_OUT`); totals ≠ `expected_total` → `409 RIDER_TOTAL_CHANGED`; (8) draw RIDER_WRITEOFF; write-off (with `before_due_confirmed`), lines, hand-overs WRITTEN_OFF; outbox `pos.rider_overdue_resolved` (outcome WRITTEN_OFF) per hand-over and `pos.rider_written_off` (INFO, Owners); audit RIDER_WRITEOFF / WRITE_OFF; (9) live: POS_ORDER rows, POS_RIDER row — **last**; COMMIT |
| **Pay later / Pay & Send / credit request / hand-over / delivery-charge change** (POS-3, POS-4, extended) | after locking the order: a PENDING approval request → `409 APPROVAL_PENDING` (with the request; not for the delivery-charge change, which only makes the request stale, O-10); cancelled whole → `409 ORDER_CANCELLED`; written off → `409 ORDER_WRITTEN_OFF` (the charge change: service check only [technical]); the bill and the hand-over snapshot take `cancelled_total` and `discount_total` read after the lock; **delivery-charge decrease** (new charge < the charge now) when an unpaid bill of the order was printed and the body lacks `printed_bill_ack: true` → `409 UNPAID_BILL_PRINTED` (6.16, re-check N-1) |
| **Day close** (POS-4 6.10, extended) | the **price lock** alone, first of all (PKQ-359): while the close waits for a price write it holds nothing, and once it has the lock no price write is open, so the two cannot deadlock over anything taken later; then lock the day; blockers in the order of 6.10; a PENDING approval request anywhere in the branch → `409 DAY_HAS_PENDING_APPROVALS`; open spares of the day are **not** a blocker: the dialog lists them (`open_spares`), the close marks each WASTED ("Unused at day close", closed by the closer, audit SPARE / WASTE) before the day row; on success also outbox `pos.day_closed` |
| **Use spare** (6.13, department screen) | lock the order of the line `FOR UPDATE`; the line's ticket; the spare `FOR UPDATE` (OPEN → else `409 SPARE_NOT_OPEN`); same size / department / day and the line NEW → else `409 SPARE_NOT_SUITABLE`; the line's quantity left ≤ spare left → else `409 SPARE_TOO_SMALL`; write order of 2.2 notes; COMMIT |
| **Waste spare** (6.13) | lock the spare `FOR UPDATE`; OPEN → else `409 SPARE_NOT_OPEN`; WASTED with the reason; audit; live KDS_SPARE; COMMIT |
| **Rider debt payment** (6.14) | (1) idempotency (`DEBT:<rider>`); (2) the caller's OPEN shift `FOR UPDATE` (`409 NO_OPEN_SHIFT`); (3) the rider `FOR UPDATE`; debt now; amount > debt → `409 DEBT_EXCEEDED` (`debt`); the body's `expected_debt` ≠ the debt now → `409 DEBT_CHANGED`; (4) draw RIDER_DEBT; payment, RIDER_DEBT cash entry, audit, retry row; live POS_RIDER; COMMIT; the receipt |
| **Unpaid-bill print** (6.15) | lock the order `FOR SHARE`; paid → `409 ORDER_ALREADY_PAID`; cancelled whole → `409 ORDER_CANCELLED`; written off → `409 ORDER_WRITTEN_OFF` (21.7); the bill now (5.1); insert `pos_unpaid_print` (total printed), audit ORDER / PRINT_UNPAID; COMMIT; answer the receipt |

### 2.5 Indexes and expected sizes

Expected [technical estimate]: ≤ 1 500 orders a day; ≤ 300 discounts, ≤ 200 cancellations (≤ 600 lines), ≤ 50 refunds, ≤ 100 approval requests, ≤ 5 write-offs a day. Indexes in the migration: discounts by order and one ACTIVE per order / per line (partial unique); cancellations by order, one whole per order (partial unique), by refund; cancellation lines by line (what is left of a line, the item report) and **unseen by ticket** (partial: the department board); refunds by bill (what is left of a bill), by day (report), by shift (shift figures); refund parts by payment; requests: one PENDING per order (partial unique), PENDING by branch (approver list, day close), by order, by shift (PENDING: shift close), list by branch and time; write-offs by day and rider, lines by write-off; hand-overs by write-off and by cancellation (partial); spares OPEN by department and size (partial: the department screen and "Use spare"), spares by day (report, day close); spare uses by spare, one per (line, Ready); debt payments by rider (debt) and by shift (shift figures); unpaid-bill prints by order and time (the newest print before a discount). The report reads every table by `business_day_id` or by order of the day through existing indexes (`pos_order_board_idx`, `pos_bill_day_idx`, `pos_order_line_order_idx`, `pos_cash_entry_shift_idx`, …).

### 2.6 What was run on PostgreSQL (2026-12-13)

Throwaway databases `pos5arch_base` (the 31 repo migrations), `pos5arch_t` (scenario), `pos5arch_r` (races), `pos5arch_s` (speed), `pos5arch_u` (upgrade), `pos5arch_a` (Down / Up); the runtime role `pos5arch_rt` with `scripts/runtime-grants.sql` + 2.3; an owner fixture (Owner, Manager Ahmed, Cashiers Ali and Bilal, departments Pizza and Grill, Pizza 850 / Burger 500 / Drink 100, deal Combo 1 200 = 1 Pizza + 2 Drinks, Cash / Card / Credit / JazzCash, customer Ali Traders, area Gulberg 150 / 45 min, rider Imran) and helper functions run **as the runtime role** that write what the service writes (order + tickets + lines, Ready, Done, POS-3 bill / payment / SALE / CHARGE / `paid_at` with the POS-5 figures, discount, cancellation with its line / ticket / order statuses, refund with parts / REFUND / REVERSAL, approval request and decision, POS-4 hand-over with its snapshot and change, write-off, day close with the carry row). All dropped afterwards.

- **Happy path (runtime role).** Day; shifts POS 1 (Ali, 5 000) and POS 2 (Bilal, 2 000). **T1** = 2 Pizza 1 700 + Burger 500 + Combo 1 200 = **3 400**. Ali asks 10 % (request AR-1, 340): pay refused while it waits; Ahmed approves → discount 340. Ahmed cancels 1 of the 2 pizzas directly (BEFORE_READY, the line stays NEW with 1 left): cancelled 850, the 10 % order discount **goes down to 255** (10 % of 2 550). The burger Ready, then cancelled: line CANCELLED, stage **AFTER_READY**, `ready_seq` 1 (revision 2: kept as a spare, PKQ-69). The combo cancelled with its three part lines: the Grill ticket (burger + drinks) **CANCELLED**, the Pizza ticket still NEW; net items 850, discount **85**; four cancellation lines unseen on the screens; "Seen" once. **Bill T1: subtotal 3 400 / cancelled 2 550 / discount 85 / total 765**, paid cash. Refund 300 asked by Ali from his shift (AR-2): his shift close refused while it waits; approved → REFUND 1 with the whole cancellation of what was left (the kitchen sees it); the bill row unchanged (765, reprint 0); **POS 1 drawer 5 000 + 765 − 300 = 5 465**. The second refund of 466 refused ("more than what is left (465.00)"), of 465 approved → refunded in full. **T2** pizza on credit to Ali Traders, refunded by Ahmed to the ledger without a shift (REVERSAL −850): balance **0.00**. **T3** burger at POS 2; a cash out leaves 100 in the drawer: a refund of 400 refused ("… drawer (100.00)"), of 100 accepted. **Tax on** (exclusive 16 %, nobody out): **T4** = Pizza + Burger 1 350, line discount 100 on the burger, order discount 10 % on 1 250 = 125: **bill discount 225, tax 180.00, total 1 305.00** (discount before tax); refund 500 → tax share **68.97**; refund of the rest 805 → tax share **111.03** (the rest of 180); tax off. **T5** whole cancellation before Ready: order DONE, every ticket CANCELLED; pay and discount refused. **T6** Done and unpaid (customer left): whole cancel, stage **AFTER_DONE**, no ticket. **T7**: a cancel request; items added → approval refused **stale**, marked STALE by the approver; asked again; withdrawn by the requester; paid 950. **D1** delivery Pizza + 150 with discount 50 before hand-over → hand-over **950** (snapshot discount 50) with change 500; discount and line cancel then refused; customer refused → whole cancel: hand-over **CANCELLED**, Imran owes only the change. **D2** Burger + 150 handed over; Ahmed writes off D2 and slip 1's change: hand-over WRITTEN_OFF, `pos_riders_out_matches('b', 0, 0, 0, 0, …)` true, digest = the empty digest; paying D2, receiving the written-off change and cancelling D2 refused. **T8** discount 100: a bill without it refused, paid 750. **T9** with a waiting request: the day close refused; rejected; an ordinary unpaid order still refuses the close; T9 cancelled whole → **the day closes** with cancelled orders and an order written off with its rider unpaid; a refund and a write-off after the close refused (no OPEN day). Numbers: BILL 7, APPROVAL 6, REFUND 6, RIDER_WRITEOFF 1, each contiguous. A further check (`pos5arch_s`): a POS-4 rider receipt of a delivery order discounted by 50 before hand-over writes its bill **850 / discount 50 / delivery 150 / total 950** = the slip.
- **84 refusals and 59 controls**, each refused for the intended reason (message, CHECK, unique index, missing grant or trigger checked one by one), 28 value checks: requests (payment while waiting, a second waiting request, self-approval, APPROVED without its document (deferred), a direct discount while a request waits, STALE while not stale, decided twice, withdrawn by another, a wrong basis, inserted APPROVED by the runtime (no grant) and by the owner (guard), a refund request naming another cashier's shift or no bill, a credit request while an approval waits, a stale approval after items were added); discounts (on a paid order, AMOUNT above its base, PERCENT above 100, on a deal part, a wrong base, a wrong amount, a 2-character reason, naming an unapproved or a CANCEL request, approver = requester, a second one per line / per order, after hand-over, on a cancelled order, the runtime changing an amount, the owner changing a reason, removed twice, deleted); cancellations (more than is left, a deal partly, a deal part alone, a discounted line partly, a wrong value / stage / ticket, without lines, LINES cancelling everything, a fully cancelled line left NEW, CANCELLED without a cancellation, ORDER on an order not Done, the order left IN_KITCHEN with no NEW ticket, a ticket CANCELLED with a live line, a second whole cancellation, a paid order without a refund, lines of an order OUT, a whole cancel leaving the hand-over OUT, a hand-over CANCELLED without one, an order written off); refunds (above what is left, a credit part without its REVERSAL, a cash part of a credit payment, cash without a shift, another cashier's shift, another bill's payment, a wrong tax share, parts ≠ amount, a cash part without its REFUND entry, a REFUND entry of another amount, above the drawer, the runtime updating and the owner deleting a refund, in a closed day); write-offs (a wrong amount, a cancelled hand-over, no lines, its hand-over left OUT, a hand-over WRITTEN_OFF without one, change written off then received back, in a closed day); bills (without the order's discount, a total ignoring it, for a cancelled order, for an order written off); hand-over (a snapshot without the discount); shift close and day close while a request waits; "Seen" twice and the runtime writing `seen_at`.
- **Races, two real sessions** (A holds its transaction 2 s, B starts 0.5 s later; B waited ≈ 1.5 s in each): **r1** two approvers approve one request → B refused ("never changes"), one discount; **r2** a discount while the order is being paid → refused ("paid bill never changes"); **r2b** a payment while a discount is being given → waits and **the bill takes the discount** (50 / 800); **r3** two full refunds of one bill → B refused ("… left of the bill (0.00)"), refunded once; **r4** a discount while the order is handed to a rider → refused; **r5** two cancellations of the same last pizza → B refused ("… (0)"), one cancellation line; **r6** a cash out of 500 while a cash refund of 600 empties a 700 drawer → B refused ("drawer (100.00)"); **r7** a credit request while an approval request is made → refused; **r8** a whole cancel while the rider's order is written off → refused, **r8b** the other way → refused; **r9** withdraw while the approver approves → refused; **r10** two screens press "Seen" → one; **r11** an approval while items are added → **stale**; **r12** a refund while the day is closed (with the riders' carry confirmation) → refused ("OPEN business day").
- **Upgrade:** a POS-4 database (`pos5arch_u`) with a paid takeaway taxed 16 % (bill 850 + 136 = 986) and a delivery order OUT with Imran (1 160) and change 200; Up applied: the bill reads cancelled 0 / discount 0 / total 986, the hand-over OUT 1 160 with cancelled / discount 0, the POS-5 functions answer 0 for the old orders, `pos_riders_out_matches('b', 1, 1160, 1, 200, digest)` still true, no constraint left NOT VALID.
- **Down / Up:** on a database without POS-5 data, Down restores a schema **identical** to the one before Up (`pg_dump -s -x`, ignoring the `\restrict` lines; this covers the eight re-created functions and every replaced CHECK) and the same **97** `role_permission` rows (**108** with POS-5); Up applies again. Down refuses (and changes nothing) on the scenario database ("discounts, cancellations, refunds, approval requests or write-offs exist") and with only a per-user override of `pos.report.view` ("per-user overrides of POS-5 permissions exist").
- **Speed (database part, one session, localhost; `pos5arch_s` with 3 days × 1 500 orders = 4 500 orders, 11 700 lines, 450 discounts, 360 cancellations, 75 refunds, 225 hand-overs):** the report statements of 9.3 for one closed day of 1 500 orders (1 475 bills, 1 480 sold, 20 cancelled whole) take **≈ 50 ms in total** (R1 sales 15.4 ms, R4a items 13.4 ms, every other statement ≤ 5 ms); the sales total equals Σ bills + the unpaid hand-overs (2 903 500 + 11 750 = 2 915 250). Writes (40 runs each, through the helpers, with the 4 500 orders present): request (fingerprint) p50 4.7 / p95 7.7 ms; approve + discount p50 6.1 / p95 13.8 ms; cancel one pizza p50 18.8 / p95 34.6 ms; cancel a deal (3 lines, 2 tickets) p50 18.8 / p95 30.8 ms; pay with discount and cancellations p50 9.3 / p95 15.1 ms; cash refund p50 4.0 / p95 7.2 ms.

**Revision 2 (2026-12-13), everything re-run on fresh `pos5arch_*` databases with the revised file and grants** (the fixture gains a STATION user "Pizza screen" of the Pizza department):

- **The revision-1 scenario again:** 84 refusals + 59 controls + 28 value checks, **171 PASS, 0 FAIL** (the raw inserts of the tests now name `payout_kind`, `before_due_confirmed` and the two-argument fingerprint; one refusal message reads "A REFUND entry is a part of a refund of this transaction paid back in cash, out of the refund's shift").
- **Revision-2 / security scenario** (`run2`, four business days 1, 8, 9 and 10 Nov 2026): **51 refusals, 98 controls, 40 value checks — 189 PASS, 0 FAIL**:
  - **PKQ-67:** a bill of 1 Nov refunded on 8 Nov (day 7, inclusive) accepted; on 9 Nov refused "A bill older than 7 days is not refunded (bill of 2026-11-01, refunds until 2026-11-08)", also for the Owner.
  - **M-1 attacks:** a 10 % request (255) approved and a 100 % discount (2 550) inserted naming it → "An approval carries out exactly the amount asked (255.00)"; the same 255 on the pizza line, or as a fixed amount → "An approved discount is the one asked (target, kind, value)"; a CANCEL request for burger line 1 executed on the pizza → amount refused, on the other burger line (same 500) → "an approval cancels exactly the lines asked"; a REFUND request for 700 cash executed as 700 cash + 1 000 card → "exactly the amount asked (700.00)"; the same 700 taken from the card part, or split 400 cash + 300 card → "an approval pays back exactly the parts asked"; approved without a cancellation and executed with one → refused; a card request naming POS 2 executed with no shift → "paid from the shift the request named"; the refund's cancellation written on another requester → "The cancellation of a refund has the refund's requester, approver and request"; each control (exactly what was asked) accepted.
  - **MINOR-3:** the STATION user asking a discount, giving one directly, cancelling, approving, writing off and printing an unpaid bill → "A department screen or kitchen user does not make money decisions".
  - **MINOR-4:** a Ready while a DISCOUNT request waits → still approvable; a Ready while a CANCEL request waits → "stale, ask again", marked STALE; a tax-setting change while a request waits → stale.
  - **PKQ-66:** a card part (850) paid back in cash on an approved request → REFUND entry −850 in POS 1, part `CARD > CASH`; above the 500 drawer of POS 2 → "drawer (500.00)"; a credit part paid out in cash, a cash payout with a reference, a JazzCash part paid to card → CHECK `pos_refund_part_by_kind`; a cash payout without a shift → "Cash is refunded only from an open shift"; JazzCash back to JazzCash with a reference and no shift accepted.
  - **PKQ-68 / PKQ-69 spares:** an AFTER_READY cancellation without its spare → "food already made is kept as a spare for another customer (PKQ-69)" (deferred); a spare of a BEFORE_READY line refused; cancelling 1 of 2 Ready pizzas → spare of 1, OPEN, Pizza department; "Use spare" for 2 pizzas → "Not more than is left of the spare (1)"; for a burger → "same menu item size, in its department and day"; for a line made Ready in an earlier transaction → "marked Ready from it in this transaction, by the same user"; a proper use → spare USED, the new line READY and linked; a used spare used again → "Only an OPEN spare is used"; WASTED by the screen user / without a reason / USED without uses refused; WASTED by the Manager with a reason accepted; a whole cancel after Ready kept its pizza as a spare; a KDS_SPARE live row for another department / with another view permission refused, its own accepted; the Pizza screen marking a Grill cancel Seen → "A department screen marks Seen only the cancellations of its own department".
  - **MINOR-5 / PKQ-70:** a write-off before due time without the confirmation → refused; of a hand-over paid before → "A hand-over paid before is not written off (nothing is owed)"; with the confirmation accepted, `before_due_confirmed` true; the rider owes **650**; he pays 200 at POS 1 → owes **450**, a RIDER_DEBT entry of 200 linked to the payment; 500 → "at most what he owes from write-offs (450.00)"; into another cashier's shift, without its cash entry (deferred), with a cash entry of another amount, or with a bare CASH_IN instead → refused; switching the rider off while he owes accepted.
  - **M-3:** an unpaid-bill print with another total than the bill now → "records the total printed, the bill of this moment (850.00)"; of a paid order / by the screen user refused; the print row + audit ORDER / PRINT_UNPAID accepted; PRINT_UNPAID on another entity → CHECK `pos_money_audit_action`; the print row never changes.
  - **Day close with spares and carried rider orders:** with an OPEN spare → "A business day closes its unused spares (as wasted) first"; the close wastes it ("Unused at day close") and carries three rider orders.
  - **M-4 (report as at):** the closed day 9 Nov reads with-rider-unpaid **2 300** (1 000 + 650 + 650), written off **650** (the paid-before hand-over not counted), 1 order cancelled whole, cancelled **3 550** (incl. the order cancelled whole after Ready: its items, not a hand-over snapshot), 3 spares (1 used, 2 unused = **1 700** wastage), card refunded as cash **850**, the discount after the unpaid-bill print flagged (850), rider debt as at the close **450**, debt received **200**. Next day (10 Nov): the rider brings one carried order (1 000), another is written off, he pays 450 of his debt, the third is cancelled whole, a 9 Nov bill is refunded — **every one of the 17 report statements for 9 Nov returns exactly the same rows as before**; the 10 Nov report shows no orders of its own, 1 000 received from the rider, 450 debt received, debt now 650.
- **Races (two sessions, A holds 2 s, B starts 0.5 s later), 21 PASS:** the 12 of revision 1 plus **r13** two "Use spare" of one spare at once → B waits 1.5 s, "Only an OPEN spare is used", one use; **r14** the rider pays his whole debt at POS 1 while POS 2 takes 100 → B waits, "at most what he owes from write-offs (0.00)".
- **Upgrade** (POS-4 data: bill taxed 16 %, hand-over OUT 1 160 with change 200): Up applied; bill 850 / 0 / 0 / 986, hand-over OUT 1 160 with 0 / 0, `pos_riders_out_matches(…)` true, rider debt 0, no constraint NOT VALID; Down with only POS-4 data accepted, Up again.
- **Down / Up:** schema after Down **identical** to before Up (`pg_dump -s -x`, `\restrict` lines removed, `cmp`), `role_permission` 97 ↔ 108; Down refused with data ("… write-offs, spares, rider debt payments or unpaid-bill prints exist …", also with only one unpaid-bill print) and with only a per-user override.
- **Speed (as-at report of 9.3, `pos5arch_s` = 3 days × 1 500 orders, the closed third day):** **≈ 43 ms in total** for the 17 statements (6 runs: 72 cold, then 43 – 58 ms; R4 items 11.5 ms, R1 sales 9.0 ms, R3 cancellations 5.0 ms, every other ≤ 4 ms).

**Revision 3 (2026-12-13, re-check of 5b1b48a), everything re-run on fresh `pos5arch3_*` databases** — the template `pos5arch3_base` = the 31 repo migrations at 8ebc0a6 (POS-4's file byte-identical to `feat/pos-4`); 2.2 and 2.3 extracted from this file by script (so the tested SQL is this text, byte for byte); the runtime role `pos5arch3_rt` (non-owner) with `scripts/runtime-grants.sql` + 2.3; the 9.3 statements also read from this file by the test harness. The fixture gains a KITCHEN user "Cook" (linked to a kitchen location). All databases and the role dropped afterwards.

- **Revision-1 scenario again:** 84 refusals + 59 controls + 28 value checks, **171 PASS, 0 FAIL**. **Revision-2 scenario again:** 51 refusals, 98 controls, 41 value checks, **190 PASS, 0 FAIL** (the as-at comparison now covers the 18 statements; one test pattern updated for the renumbered message "(PKQ-69)").
- **Revision-3 scenario** (`run3`, days 1 Dec 2026 and today's Karachi date): **15 refusals, 76 controls, 40 value checks — 131 PASS, 0 FAIL**:
  - **N-1 repro:** Pizza 850 + 2 Drinks, unpaid bill printed **1 050**, the Manager's direct discount 100 and his direct cancel of the 2 drinks (200) after it, paid **750**; the day report flags both: R3_discounts (1 050) and **R3_cancellations (200, printed 1 050)**. Not flagged: a cancel made before the order's first print, cancels of orders never printed, the cancellation written with a refund of a printed, paid order. Delivery charge: a decrease 150 → 50 after a print of 1 000 is flagged in **R3_charge_changes**; the increase back 50 → 150 and a decrease on an order never printed are not. (The `printed_bill_ack` / `409 UNPAID_BILL_PRINTED` gate is the API's, like the discount's: 15.2.)
  - **MINOR A:** a shift reviewed in its own day shows reviewer and note; a day-1 shift reviewed the next day reads not reviewed in day 1's report (reviewer, time and note all null).
  - **MINOR D:** a combo cancelled after its pizza part was Ready keeps the pizza as a spare (its line valued 0); wasted at the close it reads **850** (the size's menu price at the close), an item spare 500 (its line price); next day the Pizza price changes to 900: day 1 still reads 850, today's ("so far") wasted deal-part spare reads **900**.
  - **As at, every statement:** after the next day's review of a day-1 shift, a "Seen" on a day-1 cancel line and the price change, **all 18 statements for day 1 return exactly the same rows**; R3_cancellation_lines shows the line unseen as at the close.
  - **MINOR C:** a day for 30 Nov after 1 Dec → "A business day is not opened for a date before the branch's latest business day (2026-12-01)" (the re-check's attack, a day for 2 Nov after later days, likewise); a day for tomorrow → "… not opened for a date after today", also for the schema owner; a day for today as the service opens it, and a second day for the same date after the close, accepted. A bill of today's business day whose payment is set (test set-up, owner, triggers off) to 8 Karachi days ago → "A bill paid more than 7 days ago is not refunded (paid …, refunds until …) (PKQ-67)", the Owner too; paid 7 days ago → refunded.
  - **Take-back of a Ready tied to a spare (Master, from the RCP-1 re-check):** 3 pizzas Ready, 1 cancelled after Ready (spare; the line stays READY with 2) → taking the Ready back refused "A Ready is not taken back once its food became a spare or came from one"; a burger made Ready by "Use spare" → its take-back refused the same way; control: an ordinary Ready taken back and made Ready again (`ready_seq` 2).
  - **Rider on a cancellation (re-check of c411950, note 2):** a delivery order handed to Imran (slip 650) and cancelled whole reads in R3_cancellations with his `rider_id` and `amount_due` 650; no other cancellation carries a rider.
  - **MINOR B:** a request with no OPEN day → "An approval request is made only while the business day is OPEN" (runtime and schema owner); a request in the OPEN day accepted.
  - **Nits:** a KITCHEN user opening a shift → "A department screen or kitchen user does not open a shift" (also for the schema owner); a STATION → POS-3's existing refusal ("never a department screen"); a STATION or KITCHEN user receiving a rider's debt → "… does not make money decisions"; a cashier receiving it accepted. The three platform lists carry `POS_REFUND` beside every earlier value.
- **Races, 24 PASS** (A holds 2 s, B starts 0.5 s later): the 21 of revision 2 plus **r15b** an approval request holds the day → the day close waits 1.5 s and is refused ("requests waiting for approval"), **r15** the day close holds the day → a request waits 1.5 s and is refused ("only while the business day is OPEN"), the day CLOSED with no PENDING request. With the revision-2 file both reproduce the finding (B does not wait and commits: a day closed with a PENDING request).
- **MINOR F (shared lists), Down / Up, upgrade — 22 PASS:** with another module's values `FAKE-Y` and `O'X` in `outbox_event_entity_type_check` and `PUR-1 ORDER` in `data_change_entity_type_check`, Up keeps them (the full definition compared) and adds POS-5's; Down removes only POS-5's and keeps them. An unexpected shape (`IN (…) AND entity_type <> 'X'`, `IN (…) OR entity_type LIKE 'INV_%'`, a single `=`) → "Constraint notification_entity_type_check of notification is not a plain list of values; refused: …", the migration rolled back (no POS-5 table, no `pgmigrations` row). Down restores a schema **identical** to before Up (`pg_dump -s -x`, `cmp`), `role_permission` 97 ↔ 108; Up again; Down refused on the scenario database ("Rollback of POS-5 refused …"). Upgrade with POS-4 data (bill taxed 16 % = 986, hand-over OUT 1 160 with change 200): bill 0 / 0 / 986, hand-over 0 / 0, `pos_riders_out_matches(…, 1, 1160, 1, 200, …)` true, rider debt 0, no constraint NOT VALID; Down with only POS-4 data accepted, Up again.
- **Speed** (`pos5arch3_s` = 3 days × 1 500 orders, 11 700 lines, 450 discounts, 360 cancellations, 75 refunds, 225 hand-overs, 864 unpaid-bill prints, 150 spares, 114 charge changes; the closed third day): the **18** statements of 9.3 **≈ 45 – 56 ms** in total warm (12 runs; the first of each series 67 – 82 ms cold; R4 items 10.1, R1 sales 7.8, R3 cancellations 7.2, R3 cancellation lines 6.7, every other ≤ 3.6 ms). Writes (40 runs each): request p50 2.6 / p95 4.5 ms (the day `FOR SHARE` included); approve + discount 3.7 / 6.4; cancel a pizza 9.5 / 14.0; cancel a deal 10.5 / 16.3; pay 4.7 / 7.0; cash refund 2.2 / 5.1.
- **Re-run on the merged head** (main 06be95f — POS-4 merged — merged into `feat/pos-5` as 93afc9b; its 31 migrations and `runtime-grants.sql` are unchanged): a fresh template from the merged head's migrations, then every suite again — revision 1 **171**, revision 2 **190**, revision 3 **127**, races **24**, shared lists / Down / Up / upgrade **22**, all PASS, 0 FAIL; the 18 report statements 43 – 54 ms warm, the writes as above.
- **Re-check of c411950 (PASS WITH NOTES) applied** — R3_cancellations joins the hand-over its whole cancellation closed (`pos_rider_handover_cancellation_idx` added, Down drops it): every suite re-run on fresh databases — revision 1 **171**, revision 2 **190**, revision 3 **131**, races **24**, shared lists / Down / Up (schema identical) / upgrade **22**, all PASS, 0 FAIL. Speed on a loaded host (load average ≈ 8): the 18 statements 41 – 100 ms warm (best runs 41 – 56 ms, as before); same-session A/B of R3_cancellations, median of 30: 10.6 ms with the hand-over join, 11.9 ms without — the join costs nothing measurable.

---

## 3. Rules and where each is enforced

| # | Rule | Source | API (clean error) | Database backstop |
|---|---|---|---|---|
| 3.1 | A Manager / Owner (holder of the action's approve code) discounts, cancels or refunds **directly**, with a reason, recorded | **PKQ-10** CONFIRMED; codes DEFAULT | `403` without a code; `400` (reason) | reason CHECKs; `approved_by` / `approval_request_id` both empty = direct |
| 3.2 | A Cashier **always asks**: the request goes to the approvers; nothing changes until approved | **PKQ-10** CONFIRMED; R-70 | `202` with the request; `403` for a direct action without the approve code | **API only** for the permission (POS-2 … POS-4 precedent: the database does not know codes); the database refuses a STATION / KITCHEN actor (`pos_check_money_actor`, MINOR-3) and an approved document that differs from its request (`pos_check_approval_link`) |
| 3.3 | **Nobody approves his own request**; nobody but the requester withdraws it | **PKQ-10** CONFIRMED; R-73, ADR-0005 | `403 OWN_APPROVAL_REQUEST`; `404` (withdraw by another) | `pos_approval_request_decision` CHECK; documents: `approved_by <> requested_by` |
| 3.4 | An approval carries out **exactly what was asked** — the same money, target, kind and value (discount), scope and lines with quantities (cancel), shift, bill and parts with their payout (refund), and for a refund the cancellation asked and no other — and only while the order is as it was when asked (incl. the lines' kitchen stage for a cancel / refund and the tax setting); otherwise the request is STALE and asked again | R-71; POS-3 M-1 lesson; Security review M-1, MINOR-4; DEFAULT | `409 APPROVAL_STALE`; the service builds the document from `action` only | `pos_check_approval_link` (amount), discount guard (target / kind / value), `pos_cancellation_matches` in the deferred cancellation check, refund guard (shift, bill) and deferred refund check (parts, cancellation), cancellation guard (refund's requester / approver / request); request guard (fingerprint both ways); deferred `pos_approval_request_state` (one document) |
| 3.5 | One waiting request per order (incl. a credit request); while it waits: no payment, hand-over, other request or direct action on that order; the day does not close; the requester's shift does not close (refund with cash) | plan acceptance 1, 7; DEFAULT | `409 APPROVAL_PENDING`, `CREDIT_APPROVAL_PENDING`, `DAY_HAS_PENDING_APPROVALS`, `SHIFT_HAS_PENDING_REFUND` | unique `pos_approval_request_one_pending`; `pos_bill_pos5_guard`, hand-over guard, `pos_credit_request_pos5_guard`, `pos_check_approval_link`, `pos_business_day_approvals_guard`, `pos_shift_pos5_guard` |
| 3.6 | A discount is AMOUNT or PERCENT (≤ 100 %), on one ITEM / DEAL line or the whole order (items after cancellations and line discounts, never the delivery charge), **before payment only**; one per line, one per order; the money fixed when given; an order discount only goes down afterwards | R-70, POS-33; DEFAULT | `409 ORDER_ALREADY_PAID`, `DISCOUNT_EXISTS`, `DISCOUNT_TOO_LARGE`, `NOTHING_TO_DISCOUNT`, `LINE_NOT_DISCOUNTABLE`, `DISCOUNT_CHANGED`, `ALREADY_HANDED_OVER` | discount guard + CHECKs (`pos_discount_value`, `pos_discount_money`), unique indexes; `pos_order_discount_total` |
| 3.7 | Discount before tax; the bill = items − cancelled + delivery − discount (+ tax when exclusive) | PKQ-07; DEFAULT | `409 BILL_TOTAL_CHANGED` (POS-3) | `pos_bill_tax`, `pos_bill_total`, `pos_bill_net`; `pos_bill_pos5_guard` (figures = the order's now) |
| 3.8 | A cancellation takes a quantity of an item line, a whole deal with its parts, or the whole order; never more than is left; a discounted line only whole; recorded with its kitchen stage; nothing is deleted | R-37, R-70, R-74, POS-31; DEFAULT | `409 QUANTITY_EXCEEDS_LEFT`, `LINE_HAS_DISCOUNT`, `CANCEL_CHANGED`; `400` | cancellation guards, deferred `pos_cancellation_state` |
| 3.9 | The department screen shows a cancel of an order not Done (struck, quantity reduced, alert) until "Seen"; a ticket whose lines are all cancelled is CANCELLED | POS-31, plan acceptance 3; POS-2 12.3 | `POST /api/kds/tickets/:id/ack-cancel` | re-created line guard and ticket check; `pos_cancellation_line_seen` |
| 3.10 | No cancellation is wastage by itself. Food cancelled after Ready (or after hand-over, when it came back) is kept as a **spare** of its department for another customer; "Use spare" gives it to a new line of the same item and size (marked Ready, linked; POS-6 deducts nothing for it); a spare not used is marked Wasted by a Manager with a reason, or by the day close; only wasted spares are wastage | **PKQ-68, PKQ-69** CONFIRMED; how DEFAULT; R-74, R-86 | `409 SPARE_NOT_OPEN`, `SPARE_NOT_SUITABLE`, `SPARE_TOO_SMALL` | spare and spare-use guards, deferred `pos_cancellation_state` (spare exists) and `pos_spare_use_state`; `pos_business_day_spares_guard` |
| 3.11 | A paid bill never changes; after payment money goes back only by a **refund** document linked to the bill and to each payment part it reverses, by the same method; Σ refunds ≤ bill; a paid order is cancelled only with a refund | PKQ-27, R-46, POS-29, POS-32, plan acceptance 4 | `409 REFUND_EXCEEDS_BILL`, `REFUND_PART_EXCEEDS_PAYMENT`, `REFUNDABLE_CHANGED`, `ORDER_ALREADY_PAID` (cancel) | POS-3 bill guard (unchanged), refund / part guards, deferred `pos_refund_state`, cancellation guard |
| 3.12 | Cash is refunded out of the **refunding cashier's own open shift**, never more than the drawer; credit goes back to the customer's ledger (REVERSAL; an advance if he had paid); card / online recorded with a reference — or, **with an approver's permission**, paid out in cash (PKQ-66: a Cashier asks, an approver acts directly with a reason; never for credit); both methods recorded | task; R-47 (REVERSAL); **PKQ-66** CONFIRMED; DEFAULT | `409 NO_OPEN_SHIFT`, `REFUND_EXCEEDS_DRAWER`; `403` (cash payout of a card part without the approve code) | refund guard (shift), part CHECK `pos_refund_part_by_kind` (payout), `pos_cash_entry_pos5_guard` (drawer), `pos_customer_ledger_reversal_guard`, deferred refund check |
| 3.13 | A refund carries its share of the bill's tax; the refunds' tax never exceeds the bill's | PKQ-07; DEFAULT | — | `pos_refund_tax` in the refund guard |
| 3.14 | An order out with a rider is cancelled only as a whole; its hand-over becomes CANCELLED and leaves his outstanding | plan acceptance 5; POS-4 1.2 hook | `409 ORDER_WITH_RIDER` | cancellation guard, re-created hand-over guard, deferred cancellation check |
| 3.15 | What a rider never brought back (OUT orders, change) is written off only by a Manager / Owner, with a reason, recorded; never a hand-over paid before; before its due time only with an explicit confirmation (recorded); the order stays sold and unpaid; the shortfall shows in the report, the Owners are told, and it becomes the rider's **debt** (3.22) | **POS-4 O-21**, **PKQ-70**; Security review MINOR-5; who / how DEFAULT | `403` without `pos.rider.writeoff`; `409 HANDOVER_NOT_OUT`, `HANDOVER_PAID_BEFORE`, `HANDOVER_NOT_DUE`, `CHANGE_NOT_OUT`, `RIDER_TOTAL_CHANGED` | write-off guards (paid before, due time, actor), deferred `pos_rider_writeoff_state`, `pos_rider_slip_pos5_guard`, re-created POS-4 functions |
| 3.16 | The day closes while orders are cancelled whole or written off with their rider unpaid; not while a request waits; a request is made only while the day is OPEN (the two never pass each other, re-check MINOR B) | R-75; DEFAULT | `409 DAY_HAS_PENDING_APPROVALS`, `409 NO_OPEN_DAY` | re-created `pos_guard_business_day`, `pos_business_day_approvals_guard`; the request guard's day `FOR SHARE` |
| 3.17 | Sales of a day are counted by the **order's** day; cash by the **bill's** (and refund's) day | **POS-4 O-22** decided here (Master) | 9 | — (report SQL) |
| 3.18 | Retried saves happen once (discount, cancellation, refund, write-off) | C.0.5 | `Idempotency-Key` | `pos_action_request` |
| 3.19 | No money on a department screen; the approver's in-app payload carries the figures, titles and bodies never | R-24, R-112; C.0.4 privacy | 10, 11 | KDS shape without prices |
| 3.20 | A bill is refunded only within **7 days**, counted inclusively in business dates (bill day D → last refund day D + 7) **and** from its payment's Karachi date (paid P → refundable until P + 7 by the clock); a business day is opened only for a date ≤ today (Karachi) and ≥ the branch's latest; a carried rider order's 7 days count from the rider's payment (its bill); for everyone, no override | **PKQ-67** CONFIRMED; counting DEFAULT; re-check MINOR C | `409 REFUND_TOO_OLD`; `409 DAY_DATE_BEFORE_LATEST` (clock set back) | refund guard; re-created day guard (insert) |
| 3.21 | A department screen or kitchen account never makes a money decision (request, decision, discount, cancel, refund, write-off, waste, unpaid-bill print, receiving a rider's debt) and never opens a shift | Security review MINOR-3; ADR-0023; re-check nits | STATION guard (routes), `403` | `pos_check_money_actor`; `pos_shift_pos5_open_guard` (+ POS-3's STATION refusal) |
| 3.22 | A write-off is the rider's debt until paid; he pays at any POS in cash into the receiving cashier's shift (numbered, receipt), never more than he owes; the debt payment is that day's cash | **PKQ-70** CONFIRMED; how DEFAULT | `409 DEBT_EXCEEDED`, `DEBT_CHANGED`, `NO_OPEN_SHIFT` | debt-payment guard and deferred check, cash entry RIDER_DEBT |
| 3.23 | A discount, a **cancellation of an unpaid order** or a **delivery-charge decrease** after an unpaid bill was printed is shown as such to the approver ("Unpaid bill printed hh:mm for Rs X"), confirmed by a direct actor (`printed_bill_ack`), and flagged in the report ("after unpaid bill printed"); no forced reprint (O-23 / PKQ-71) | Security review M-3; re-check N-1; DEFAULT (Master) | `409 UNPAID_BILL_PRINTED` (direct discount, direct cancel, charge decrease — until confirmed) | `pos_unpaid_print` (insert-only, total checked); the confirmation is the API's (as M-3) and its audit row records it |

**Permissions are enforced in the API only** (which code may act directly, ask or decide), as in POS-2 … POS-4; the database column above names the role backstop and the money backstops, never a permission check.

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
| `pos.writeoff.alert` | Riders and delivery | Get the "rider written off" notification | `pos.rider.view` | **Owner only** (`OWNER_ONLY_CODES`; MINOR-5 "to Owners"; no seed row: an Owner holds every code) |
| `pos.refund.cash_alert` | POS approvals | Get the "card / JazzCash refunded in cash" notification | `pos.order.view` | **Owner only** (`OWNER_ONLY_CODES`; re-check nit, Master: "to Owners"; no seed row) |

- No new code for spares or the rider's debt [DEFAULT]: "Use spare" uses `kds.ticket.ready`; marking a spare Wasted uses `pos.cancel.approve`; receiving a rider's debt uses `pos.rider.receive` (POS-4); paying a card / JazzCash part out in cash uses `pos.refund.approve` (PKQ-66); printing an unpaid bill keeps the permission of POS-3's `GET /api/pos/orders/:id/bill` (`pos.order.view`).
- Manager starts with every new code except the two Owner-only ones (ADR-0015); Store Keeper, Kitchen and Station with none; a STATION can never hold any (only `kds.*`). An Owner holds every code (ADR-0015). "Seen" on the department screen uses the existing `kds.ticket.ready` (a STATION holds it; a person with it too) [technical].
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
| day-close report, print, CSV | `pos.report.view` (customer names and per-customer rows only with `customer.view`; CSV never carries phone numbers or addresses, MINOR-6) |
| pay a card / JazzCash part back in cash | `pos.refund.approve` (direct, with a reason) or a request approved by its holder (PKQ-66) |
| "Use spare" on the department screen | `kds.ticket.ready` (a STATION: its own department) |
| mark a spare Wasted | `pos.cancel.approve` (with a reason) |
| receive a rider's debt | `pos.rider.receive`, into the caller's own OPEN shift |
| print an unpaid bill (recorded) | `pos.order.view` (as POS-3's unpaid bill) |
| "rider written off" notification | `pos.writeoff.alert` (Owners) |
| "card / JazzCash refunded in cash" notification | `pos.refund.cash_alert` (Owners) |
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
- **After an unpaid bill was printed** (M-3): the customer may hold a printed bill with the higher total, so a discount after it is a known theft path (the customer pays the printed amount, the drawer gets the discounted one). Every unpaid-bill print is recorded (`pos_unpaid_print`, 6.15); a request's facts, the `ApprovalRequest`, the decision dialog and `now` show "Unpaid bill printed hh:mm for Rs X"; a direct giver confirms it (`printed_bill_ack`); report section 3 flags "discount after unpaid bill printed". No forced reprint [DEFAULT (Master); owner question O-23 / PKQ-71]. A cancellation of an unpaid order and a delivery-charge decrease after a print follow the same rule (5.3, re-check N-1).
- **Pay & Send / Send with a discount** [DEFAULT]: a holder of `pos.discount.approve` may add `discount: { kind, value, reason, expected_amount }` (order level only) to `CreateOrderBody`; it is written right after the order insert, before Pay & Send's bill, in the same transaction (as POS-4's `delivery_charge_change`). A Cashier's discount needs the order to exist: Send → ask → pay after the approval.

### 5.3 Cancellations

- **What:** a quantity of an ITEM line (1 … what is left); a DEAL line whole with all its parts (O-7); the **whole order** (everything left; the order is closed: Done if it was not, `payment_state` CANCELLED). Selected lines that cover everything left become a whole cancellation [technical].
- **Value:** ITEM (unit price + add-ons) × quantity; DEAL its line total; a deal part 0. The bill takes Σ values of the cancellations before payment (5.1).
- **Stage** (recorded per line, R-74): **BEFORE_READY** (the line NEW, order not Done: not made), **AFTER_READY** (the line READY, or for a deal one of its parts READY: made), **AFTER_DONE** (the order Done: handed over). **No stage is wastage by itself** (PKQ-68 / PKQ-69).
- **Spares** (PKQ-69): each AFTER_READY ITEM or deal-part line (a deal line itself carries no food) becomes a `pos_spare` of its department (item, size, quantity cancelled) in the same transaction; an AFTER_DONE line too when the food came back (the cancel dialog asks "Did the food come back?", default yes; a rider-out order cancelled whole: "Food came back with the rider?", no spare when it stayed with him). The department screen lists open spares ("Spare: 2 × Chicken Biryani (cancelled #45)"); on a new NEW line of the same item and size, **"Use spare"** marks the line Ready from the spare (one transaction: the Ready, the use with that `ready_seq`, the spare USED when fully used); the line's quantity left must fit in what is left of the spare (a spare of 2 serves one line of 2, or two lines of 1). A Manager marks a spare **Wasted** with a reason ("Went cold"); spares still open at day close are listed in the close dialog and closed as wasted by the close ("Unused at day close"); they never block it. The report values wasted spares at the cancelled line's selling price as "Unused spare (counted as wastage)" (9.2 section 3); a spare of a **deal part** (its cancellation line is valued 0: the deal carries the money) at its size's **menu price current at the report's moment** — the newest `menu_price_history` price at `as_at` (the OPEN day: now; a closed day: its close, so a later price change never moves it) [Master decision, re-check MINOR D].
- **After an unpaid bill was printed** (re-check N-1, the M-3 theft path: the customer pays the printed amount, the drawer gets less): a cancellation of an **unpaid** order (any scope, a rider-out whole cancel included) made when the order has an unpaid-bill print is shown to the approver ("Unpaid bill printed hh:mm for Rs X" in the request's facts, `summary`, `ApprovalRequest.unpaid_bill_printed`, the decision dialog and `now`); a direct canceller confirms it (`printed_bill_ack: true`, else `409 UNPAID_BILL_PRINTED`); the audit CANCELLATION / CANCEL records the print and the confirmation; report section 3 flags "cancelled after unpaid bill printed". The same holds for a **delivery-charge decrease** (PKQ-41, the POS-4 route, 6.16; the cashier changes it directly, so he confirms). A cancellation written with a refund (a paid order) is not this path (the customer paid the bill) and is not flagged [DEFAULT (Master)].
- **A cancel auto-removes a line's discount** (a discounted line is cancelled only whole): `removed_by` = the cancellation's requester, `remove_reason` = "Cancelled with its line (cancellation of order #1043)", an audit DISCOUNT / REMOVE with `via: 'CANCEL'` and the cancellation id, in the cancellation's transaction (nit).
- **Kitchen:** for an order not Done, every cancelled line carries its ticket and needs **"Seen"**: the department screen draws the line struck through (or "2 → 1"), plays the cancel sound, shows a red "CANCELLED" band until "Seen"; a line fully cancelled becomes CANCELLED; a ticket whose lines are all cancelled becomes CANCELLED and stays on the board until "Seen", then leaves; a ticket whose remaining lines are all Ready becomes READY; an order whose remaining tickets are all Ready becomes READY. For a Done order nothing reaches the kitchen.
- **POS-6 hook (R-88 as changed by PKQ-69):** a deduction belongs to (line, `ready_seq`); POS-6 deducts the line's quantity left at Ready **unless a `pos_spare_use` names that (line, `ready_seq`)** (the food was deducted at its first Ready). **No reversal** for any cancellation line: BEFORE_READY was never deducted; AFTER_READY / AFTER_DONE food stays made as the spare. A wasted spare needs nothing further; it shows in the department's count difference (R-86), explained by the spare's record and the report. The rule "AFTER_READY / AFTER_DONE count as wastage" of revision 1 is removed. **No take-back of such a Ready** (revision 3, Master decision from the RCP-1 re-check): POS-2's "take back Ready" (`POST /api/kds/tickets/:id/recall`) of a line is refused with `409 READY_TAKEBACK_SPARE_EXISTS` (`line_ids`) when part of that line was cancelled after Ready into a spare, or when its current Ready came from a spare (a `pos_spare_use` for (line, `ready_seq`)) — otherwise the book drifts (3 made and deducted, 1 cancelled to a spare, a take-back reverses 3, the next Ready deducts 2); the database refuses it too ("A Ready is not taken back once its food became a spare or came from one"). The department screen hides "Take back" on such lines [DEFAULT].
- **Paid orders:** cancelled only through a **refund** (5.4) that names the lines (or the whole order) — the kitchen is told the same way when the order is not Done.
- **Orders with a rider:** OUT → only a whole cancellation (customer refused, rider brought it back); the hand-over becomes CANCELLED, the rider's outstanding drops by its amount; a paid-before order OUT is cancelled through a refund of its bill. The "rider late" alert is resolved (outcome CANCELLED).

### 5.4 Refunds of paid bills

- **Age** (PKQ-67): the bill's business date D must be ≥ the refund's business day − 7, i.e. the last refund day is D + 7, counted in business dates (the OPEN day is the Karachi date it was opened for), inclusive: bill of 1 Nov → refundable on 1 … 8 Nov, refused from 9 Nov (`409 REFUND_TOO_OLD` with `bill_date`, `paid_date` and `last_refund_date`); **and** the payment's Karachi date P must be ≥ today's Karachi date − 7 (re-check MINOR C: business dates alone could be stretched by a day opened for a wrong date; a day is now never opened for a date after today or before the branch's latest, 6.10); for everyone, the Owner included; no override. A **carried rider order** is billed when the rider pays (its bill is in the receiving day, 5.7), so its 7 days count from that payment, not from the day the order was taken [DEFAULT (Master)]. **After midnight the window is one day stricter** (kept on purpose): the payment-date check uses today's Karachi **calendar** date, so while a business day D + 7 is still open after midnight (calendar D + 8), a bill of business date D paid on calendar D is refused although the business-date rule would still allow it; the screen says "Bills older than 7 days are not refunded" with `last_refund_date` = the earlier limit [DEFAULT (Master), re-check note].
- **Document:** REFUND n (per branch, from 1, no gap), in the **OPEN day**, linked to the bill and order; amount 0.01 … what is left of the bill (bill total − earlier refunds); a reason; optionally the lines (or the whole order) that came back (a cancellation written with it, 5.3). A bill refunded in full reads **"REFUNDED"** everywhere ("void" = refunded in full; the bill row is unchanged, PKQ-27).
- **Parts:** one per payment part reversed, never more than that part less its earlier refunds; paid back by **the same method** (`payout_kind` = `method_kind`), or — **PKQ-66** — a CARD / ONLINE part paid out **in cash** (`payout_kind` CASH) with an approver's permission: a Cashier asks (the request's `action.parts` carry the payout), a holder of `pos.refund.approve` acts directly with a reason; never self-approved; a CREDIT part never goes out as cash. The receipt, the refund and the report show both methods ("Card 850 → paid in cash"). The screen proposes the split: credit first, then card / online, then cash, up to each part [DEFAULT]; the cashier may change it within the limits.
- **Cash** (a CASH part, or a card / online part paid out in cash): out of the **refunding cashier's own OPEN shift** (a REFUND cash entry), never more than the drawer (`409 REFUND_EXCEEDS_DRAWER` with the drawer). Direct by a Manager: his own open shift (without one he cannot refund cash: he asks the cashier to request it, or refunds by card / credit); by request: the requester's shift, named in the request (it cannot close while the request waits); the approval writes the money into that shift (the cash leaves that drawer). A bill of an earlier day (within the 7 days) is refunded today: the refund falls in today's shift and report.
- **Credit:** a REVERSAL entry (negative) in the customer's ledger, for the credit part's customer; if he has paid meanwhile, his balance goes below zero = an **advance** (it is his money), also for a customer no longer credit-allowed [DEFAULT, O-4]. The receipt and the customer's ledger show "Refund 12 · bill 1201".
- **Card / online paid back the same way:** outside the system (terminal reversal, JazzCash transfer); recorded with an optional reference ("JazzCash 7788") [DEFAULT]; no reference on a cash payout.
- **Tax share** (PKQ-07): `tax_amount` = the refund's amount × bill tax / bill total, half up to the paisa; the refund that completes the bill takes the rest of the bill's tax (vectors: 500 of 1 305 with tax 180 → 68.97; then 805 → 111.03). Tax collected (report) = Σ bill tax − Σ refund tax.

### 5.5 Rider write-off (POS-4 O-21)

- **Who:** `pos.rider.writeoff` (Owner, Manager), with a reason (3 … 200), in the OPEN day; direct only (no request kind exists). **What:** any of the rider's OUT hand-overs (of any day, carried ones included) that were **not paid before** (nothing is owed on those, MINOR-5) and any of his slips whose change is not back. A hand-over whose due time has not passed is written off only when the approver ticks **"Write off before due time"** (`before_due_confirmed`, recorded).
- **Effect:** each hand-over → WRITTEN_OFF (its "rider late" alert resolved WRITTEN_OFF); its order stays **sold and unpaid** (counted in its own day's sales, `payment_state` WRITTEN_OFF, never paid later: `409 ORDER_WRITTEN_OFF`); the change stays out of the giver's drawer (it already left it, POS-4); the rider's outstanding drops; the **shortfall** = orders written off + change written off, listed in the write-off day's report (section 3) and the rider's history; the Owners get `pos.rider_written_off` (INFO). No cash entry.
- **Debt** (PKQ-70): the shortfall becomes the rider's debt: `pos_rider_debt(rider)` = Σ write-offs − Σ debt payments. He pays at **any POS**: `POST /api/pos/riders/:id/debt-payments` (6.14) by a holder of `pos.rider.receive` into his own open shift — a numbered RIDER_DEBT payment and a RIDER_DEBT cash entry linked to it (not a bare cash in), never more than the debt, `Idempotency-Key`, a printed receipt ("RIDER DEBT 4 · Imran · Rs 200 · owes now Rs 450"). The Riders page shows "Owes from write-off Rs 450"; switching off a rider who owes asks "Imran still owes Rs 450 from write-offs — switch off anyway?" and is allowed. Salary deduction belongs to HR later (note only). A written-off order stays sold-but-unpaid in its own day; a debt payment is cash of the day it is received (5.7).
- **Customer refused, rider returned the food:** not a write-off: a whole **cancellation** of the order (5.3), available on the rider's list to the Cashier (as a request) and to the Manager (directly).
- **Money he brings later** (after a write-off): a debt payment (above), never a POS-3 cash in; the write-off stays (O-5 superseded by PKQ-70).

### 5.6 The cashier's account (POS-3 5.3, POS-4 5.5, extended)

Expected cash = FLOAT + SALE + COLLECTION + CASH_IN − CASH_OUT − RIDER_CHANGE + RIDER_CHANGE_BACK − **REFUND** + **RIDER_DEBT** (the sum of the entries, unchanged rule). `ShiftFigures` also gains `rider_debt_received`; `CashEntry` kind + `RIDER_DEBT` with `debt_payment_number` and the rider's name. `ShiftFigures` gains `cash_refunds` (positive sum) and `refunds_by_method` (`{ method_name, kind, amount, count }[]`, the refunds written in the shift); `CashEntry` kind + `REFUND` with `refund_number`; `ShiftSummary` gains `cash_refund_total` (shown on "Not reviewed" rows beside `cash_out_total`) [DEFAULT].

### 5.7 Which day counts what (POS-4 O-22, decided)

- **Sales** (report section 1, items in section 4) are counted in the **order's** business day (`pos_order.business_day_id`), whenever and wherever it is paid: a carried rider order's sale belongs to the day it was taken; an order written off with its rider stays in its day's sales.
- **Money** (section 2) is counted in the day of the document that moved it: a bill's payments in `pos_bill.business_day_id` (the receiving shift's day: a rider who pays tomorrow is tomorrow's cash), a refund in `pos_refund.business_day_id`, a collection in its shift's day, a write-off in its day, a rider's debt payment in its shift's day (PKQ-70).
- **Refunds** are money: they appear in the refund's day (section 2 by method, section 3 as actions), never subtracted from an earlier day's sales; the report shows "Sales − refunds made today" as a separate line, labelled.
- **Discounts and cancellations before payment** belong to the order (its day); cancellations after payment belong to their refund (its day).

---

## 6. API

### 6.1 Common rules

POS-1 5.1, POS-2 6.1, POS-3 6.1 and POS-4 6.1 apply (JSON, `.strict()`, errors `{ error, message, …details }`, login → permission → read, other branch → 404, decimal-string money, paging `limit` / `cursor` / `X-Next-Cursor`, `server_time` in screen answers, the POS-3 free-text rules: reasons 3 … 200, decision notes 1 … 200). **`Idempotency-Key` is required** on `POST /api/pos/orders/:id/discounts`, `POST /api/pos/orders/:id/cancellations`, `POST /api/pos/bills/:id/refunds`, `POST /api/pos/riders/:id/writeoffs`, `POST /api/pos/riders/:id/debt-payments`; identity (branch, user, key) in `pos_action_request`; hash = SHA-256 of the canonical JSON of `{ route, body }` with routes `DISCOUNT:<order id>`, `CANCEL:<order id>`, `REFUND:<bill id>`, `WRITEOFF:<rider id>`, `DEBT:<rider id>` (the debt payment's retry row is the payment's own `request_key`, like POS-4's rider receipt); same key + hash → the stored result **in its current state** (`201` or `202` as first answered, + `Idempotent-Replay: true`, no write, no event); other hash → `409 IDEMPOTENCY_CONFLICT`; nothing is stored when the request fails. The browser makes a new key whenever the dialog's body changes (POS-3 13.9). Decisions, withdraw, discount removal, "Seen", "Use spare", waste spare and the unpaid-bill print need no key: they are state changes whose repeat answers the state (`ALREADY_DECIDED`, `DISCOUNT_NOT_ACTIVE`, nothing unseen).

### 6.2 Shapes (TypeScript = the contract; the frontend copies them into `src/features/pos/types.ts`)

```ts
type Money = string;
type ApprovalKind = 'DISCOUNT' | 'CANCEL' | 'REFUND';
type ApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | 'STALE';
type PaymentState = 'UNPAID' | 'APPROVAL_PENDING' | 'WITH_RIDER' | 'PAID' | 'CANCELLED' | 'WRITTEN_OFF';   // + CANCELLED, WRITTEN_OFF
type CancelStage = 'BEFORE_READY' | 'AFTER_READY' | 'AFTER_DONE';
type PayKind = 'CASH' | 'CARD' | 'ONLINE' | 'CREDIT';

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
  approval_request: ApprovalRequest | null;   // the PENDING one, else the newest (reduced to { id, request_number, kind, status, requested_by_name, created_at } unless the caller is its requester or holds the kind's approve code — 21.6)
}

interface Discount {
  id: string; line_id: string | null; line_label: string | null;     // "2 × Pizza Large"; null = the order
  kind: 'AMOUNT' | 'PERCENT'; value: Money; base_amount: Money; amount: Money;
  counted_amount: Money;                                             // what counts now (an order discount may have gone down; a removed one "0.00")
  reason: string; requested_by_name: string; approved_by_name: string | null; approval_request_number: number | null;
  status: 'ACTIVE' | 'REMOVED'; removed_by_name: string | null; removed_at: string | null; remove_reason: string | null; created_at: string;
}
interface Cancellation {
  id: string; scope: 'LINES' | 'ORDER'; reason: string; amount: Money; kept_as_spare: number;   // Σ quantities kept as spares (no wastage field: PKQ-69)
  requested_by_name: string; approved_by_name: string | null; approval_request_number: number | null;
  refund_number: number | null; created_at: string;
  lines: { line_id: string; line_no: number; kind: 'ITEM' | 'DEAL' | 'DEAL_PART'; label: string; quantity: number; amount: Money;
           stage: CancelStage; needs_seen: boolean; seen_by_name: string | null; seen_at: string | null; spare_id: string | null }[];
}
interface Spare {   // PKQ-69; also the KDS_SPARE live row (no price)
  id: string; department_id: string; menu_item_id: string; menu_item_size_id: string; item_name: string; size_name: string;
  quantity: number; used: number; status: 'OPEN' | 'USED' | 'WASTED'; order_number: number; token_no: number | null;   // the cancelled order ("cancelled #45")
  created_at: string; closed_by_name: string | null; closed_at: string | null; close_reason: string | null }
interface RefundPartOut { part_no: number; method_name: string; method_kind: PayKind; payout_kind: PayKind; amount: Money; reference: string | null;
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
interface DiscountInput { line_id: string | null; kind: 'AMOUNT' | 'PERCENT'; value: Money; reason: string; expected_amount: Money;
                         printed_bill_ack?: boolean }   // direct only: "I know an unpaid bill was printed" (M-3)
interface CancelInput { scope: 'LINES' | 'ORDER'; lines?: { line_id: string; quantity: number }[];   // LINES: ITEM / DEAL lines, 1 … 50, distinct
                        reason: string; expected_amount: Money;
                        printed_bill_ack?: boolean }   // direct only: "I know an unpaid bill was printed" (re-check N-1)
interface RefundInput { parts: { payment_id: string; amount: Money; payout_kind?: PayKind;   // default the payment's method; CASH for a CARD / ONLINE part = PKQ-66
                                   reference?: string | null }[];   // 1 … 5, distinct payments; no reference on a cash payout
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
  summary: string;                                  // server-made: "10 % on the order", "1 × Pizza Large (Ready), 1 × Combo (in kitchen)" — each line with its stage (MINOR-4), "Cash 300 · Card 200 → cash"; a DISCOUNT or CANCEL request of an order with a print ends "· Unpaid bill printed 21:05 for Rs 2,550" (N-1)
  unpaid_bill_printed: { printed_at: string; total: Money } | null;   // DISCOUNT / CANCEL: the newest unpaid-bill print before the request (M-3, N-1): "Unpaid bill printed 21:05 for Rs 2,550"; REFUND: null
  amount: Money;                                    // the discount, the value cancelled, the refund
  bill_total_before: Money; bill_total_after: Money;   // REFUND: what is left of the bill before / after
  decided_by_name: string | null; decided_at: string | null; decision_note: string | null;
  now?: { stale: boolean; figures: OrderFigures; drawer: Money | null;      // on GET by an approver: fresh figures (7.2); drawer: the request's shift (REFUND with cash)
          lines: { line_id: string; label: string; stage: CancelStage }[];   // each line's stage now (MINOR-4)
          unpaid_bill_printed: { printed_at: string; total: Money } | null };  // the newest print now (M-3)
}

/** POS-2 KdsTicket card (KDS_TICKET live row) + POS-5. */
interface KdsBoard { /* POS-2 fields … */ spares: Spare[] }   // the department's OPEN spares, oldest first (a STATION: its own department)
interface KdsTicket { /* POS-2 fields … */ status: 'NEW' | 'READY' | 'CANCELLED'; cancel_alert: boolean;   // unseen cancellations on this ticket
                      lines: (KdsLine & { cancelled_quantity: number; spare_available: string | null; from_spare: boolean })[] | null }   // spare_available: an OPEN spare of the line's size ("Use spare"); from_spare: made Ready from a spare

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
  orders_total: Money; change_total: Money; total: Money; reason: string; written_by_name: string; created_at: string;
  before_due_confirmed: boolean }
/** PKQ-70. */
interface RiderDebtPayment { id: string; payment_number: number; rider: { id: string; name: string }; amount: Money; note: string | null;
  received_by_name: string; counter_name: string; created_at: string; debt_after: Money }
interface RiderRow { /* POS-4 fields … */ debt: Money }   // "Owes from write-off Rs …" ("0.00" when none)
interface RiderDebtReceipt { kind: 'RIDER_DEBT'; duplicate: boolean; printed_at: string; header: string | null; footer: string | null;
  payment_number: number; rider_name: string; amount: Money; debt_after: Money; received_by_name: string; counter_name: string }

/** POS-4 DayCloseBlockers + one list. */
interface DayCloseBlockers { /* POS-4 … */
  pending_approvals: { count: number;
    requests: ApprovalRequest[] /* an approver: ≤ 50, oldest first, without `now` */
            | PendingApprovalBrief[] /* a Cashier (no approve code): the reduced shape */ };
  open_spares: { count: number; spares: Spare[] } }   // not a blocker: closed as wasted by the close (5.3)
/** The reduced Cashier shape (nit): no amount, action, reason or figures. */
interface PendingApprovalBrief { id: string; request_number: number; kind: ApprovalKind; order_number: number; token_no: number | null;
  requested_by_name: string; created_at: string; own: boolean }   // own: he may withdraw it

/** ShiftFigures / CashEntry / ShiftSummary (POS-3, POS-4) + refunds. */
interface ShiftFigures { /* … */ cash_refunds: Money; rider_debt_received: Money;
  refunds_by_method: { method_name: string; kind: string; payout_kind: PayKind; amount: Money; count: number }[] }
interface CashEntry { /* … kind + 'REFUND' | 'RIDER_DEBT' */ refund_number: number | null; debt_payment_number: number | null; rider_name: string | null }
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

Errors: `404 POS_ORDER_NOT_FOUND`, `404 POS_ORDER_LINE_NOT_FOUND` (`line_id`); `409 ORDER_ALREADY_PAID` (`bill`: "After payment use a refund"); `409 ORDER_CANCELLED`; `409 ALREADY_HANDED_OVER` (`handovers: RiderHandoverBrief[]`); `409 CREDIT_APPROVAL_PENDING` (POS-3 shape); `409 APPROVAL_PENDING` (`approval_request`); `409 LINE_NOT_DISCOUNTABLE` (`line_id`, `why: 'DEAL_PART' | 'CANCELLED'`); `409 DISCOUNT_EXISTS` (`discount: Discount`); `409 NOTHING_TO_DISCOUNT`; `409 DISCOUNT_TOO_LARGE` (`base_amount`); `409 DISCOUNT_CHANGED` (`base_amount`, `amount`, `figures: OrderFigures`); `409 UNPAID_BILL_PRINTED` (direct only, without `printed_bill_ack`: `printed_at`, `total` — the screen shows "Unpaid bill printed 21:05 for Rs 2,550 — the customer may have this bill. Give the discount anyway?" and resends with the flag; a request carries the print in its facts instead, M-3); `400 VALIDATION_ERROR`; `403` with neither code.

#### 6.4.1 `POST /api/pos/discounts/:id/remove`

Permission `pos.discount.request` or `pos.discount.approve`. Body `{ reason: string }`. `200 { order: PosOrder }`. Errors: `404 DISCOUNT_NOT_FOUND`; `409 DISCOUNT_NOT_ACTIVE` (`discount`); `409 ORDER_ALREADY_PAID`; `409 ORDER_CANCELLED` (the order is cancelled whole, 21.5); `409 ALREADY_HANDED_OVER`; `409 CREDIT_APPROVAL_PENDING` (`credit_request`, a POS-3 credit request waits, 21.5); `409 APPROVAL_PENDING`; `400`.

### 6.5 `POST /api/pos/orders/:id/cancellations` — cancel items or the order (`Idempotency-Key`)

Permission `pos.cancel.approve` (direct) or `pos.cancel.request` (request). Body `CancelInput` (LINES: `lines` 1 … 50, distinct, quantity 1 … 999; ORDER: no `lines`). Steps 2.4.

| Answer | When |
|---|---|
| `201 { cancellation: Cancellation, order: PosOrder }` | cancelled directly (the kitchen sees it now) |
| `202 { approval_request: ApprovalRequest, order: PosOrder }` | asked (nothing reaches the kitchen until approved) |
| replay | as 6.4.0 |

Errors: `404 POS_ORDER_NOT_FOUND`, `404 POS_ORDER_LINE_NOT_FOUND` (`line_ids`); `409 ORDER_ALREADY_PAID` (`bill`: "Refund the bill to cancel a paid order"); `409 ORDER_CANCELLED`; `409 ORDER_WITH_RIDER` (scope LINES of an order OUT: `rider_name`, `handover_id`); `409 ORDER_WRITTEN_OFF`; `409 CREDIT_APPROVAL_PENDING`; `409 APPROVAL_PENDING`; `409 QUANTITY_EXCEEDS_LEFT` (`lines: { line_id, left }[]`); `409 LINE_HAS_DISCOUNT` (`line_id`, `discount`); `409 CANCEL_CHANGED` (`amount`, `figures`); `409 UNPAID_BILL_PRINTED` (direct only, without `printed_bill_ack`: `printed_at`, `total` — "Unpaid bill printed 21:05 for Rs 1,050 — the customer may have this bill. Cancel anyway?", resent with the flag; a request carries the print in its facts instead; re-check N-1); `400 VALIDATION_ERROR` (a deal part named, a deal with a quantity other than its own, duplicates, `lines` with ORDER).

### 6.6 `POST /api/pos/bills/:id/refunds` — refund a paid bill (`Idempotency-Key`)

Permission `pos.refund.approve` (direct) or `pos.refund.request` (request); a cash payout needs the refunding cashier's own OPEN shift (direct: the caller's; request: the requester's); a card / online part paid out in cash is direct only for `pos.refund.approve`, otherwise it is asked (PKQ-66). The bill at most 7 business days old (PKQ-67). Body `RefundInput`. Steps 2.4.

| Answer | When |
|---|---|
| `201 { refund: Refund, receipt: RefundReceipt, order: PosOrder }` | refunded directly (print the refund slip) |
| `202 { approval_request: ApprovalRequest, order: PosOrder }` | asked |
| replay | as 6.4.0 |

Errors: `404 POS_BILL_NOT_FOUND`, `404 PAYMENT_PART_NOT_FOUND` (`payment_ids`: not a part of this bill); `409 REFUND_TOO_OLD` (`bill_date`, `paid_date`, `last_refund_date`: "Bills older than 7 days are not refunded (PKQ-67)"); `409 NO_OPEN_SHIFT` (a cash payout without the refunder's open shift); `409 NO_OPEN_DAY`; `409 APPROVAL_PENDING`; `409 REFUND_EXCEEDS_BILL` (`refundable`); `409 REFUND_PART_EXCEEDS_PAYMENT` (`payment_id`, `left`); `409 REFUNDABLE_CHANGED` (`refundable`, `refunds: RefundBrief[]`); `409 REFUND_EXCEEDS_DRAWER` (`expected_cash`); `409 BILL_FULLY_REFUNDED` (`refunds`); with `cancel`: the cancellation's errors of 6.5 (`QUANTITY_EXCEEDS_LEFT`, `ORDER_CANCELLED`, …); `400 VALIDATION_ERROR` (no part, an amount of 0, a reference on a cash or credit payout, a cash payout of a credit part, a payout other than the method or cash, duplicate payments).

`GET /api/pos/refunds/:id` (`pos.order.view`) → `200 { refund, receipt }` (reprint "DUPLICATE", not counted [DEFAULT]); `GET /api/pos/refunds?day_id&limit&cursor` (`pos.order.view`) → `200 RefundBrief[]` newest first. `GET /api/pos/orders/:id/bill` and `GET /api/pos/bills/:id` carry `refunds` and `refunded_total`.

### 6.7 Approval requests

| Method and path | Permission | Body / query | Success | Errors |
|---|---|---|---|---|
| `GET /api/pos/approval-requests?status&kind&limit&cursor` | an approve code (every request of its kinds) or a request code (his own) | default `status=PENDING` | `200 ApprovalRequest[]` (PENDING oldest first, others newest first; without `now`) | — |
| `GET /api/pos/approval-requests/:id` | as above | — | `200 ApprovalRequest` (an approver of its kind gets `now`: the fingerprint compared, the figures now, the drawer) | `404 APPROVAL_REQUEST_NOT_FOUND` |
| `POST /api/pos/approval-requests/:id/decision` | the approve code of its kind | `{ decision: 'APPROVE' \| 'REJECT' \| 'MARK_STALE', note?: string (1 … 200) }` (MARK_STALE: 21.8); P1a headers `X-Notification-Id`, `X-Notification-Channel` | APPROVE `200 { approval_request, order: PosOrder, discount? , cancellation?, refund?, receipt?: RefundReceipt }`; REJECT and MARK_STALE `200 { approval_request, order }` | `403 OWN_APPROVAL_REQUEST`; `409 APPROVAL_NOT_STALE` (MARK_STALE on an order as it was asked; `approval_request`, still PENDING); `409 ALREADY_DECIDED` (`approval_request`: shown as the outcome, P1a "already handled"); `409 APPROVAL_STALE` (`approval_request` now STALE, `figures`; "The order changed; ask the cashier to send it again"); the action's own 409s (e.g. `REFUND_EXCEEDS_DRAWER`, `QUANTITY_EXCEEDS_LEFT`): the request stays PENDING |
| `POST /api/pos/approval-requests/:id/withdraw` | the requester | `{}` | `200 { approval_request, order }` | `409 ALREADY_DECIDED`; `404` (another's) |

The P1a `notification_action` row follows POS-3 6.10 exactly (APPLIED; ALREADY_DONE for `ALREADY_DECIDED`; REFUSED for `APPROVAL_STALE` and the action's 409s), only when the notification is the caller's and names this request.

### 6.8 `POST /api/kds/tickets/:id/ack-cancel` — "Seen"

Permission `kds.ticket.ready` (a STATION: its own department, else `404 KDS_TICKET_NOT_FOUND`; the database backstop has its own message "A department screen marks Seen only the cancellations of its own department", nit). The route is added to `STATION_ALLOWED_ROUTES` (16 item 2). Body `{}`. `200 { ticket: KdsTicket | null }` (null when the ticket is CANCELLED: the card leaves the board). Nothing unseen → `200`, nothing written. The POS-2 board read (`GET /api/kds/board`) also returns CANCELLED tickets with `cancel_alert: true` and NEW / READY tickets with unseen cancellations.

### 6.9 `POST /api/pos/riders/:id/writeoffs` — write off what a rider never brought back (`Idempotency-Key`)

Permission `pos.rider.writeoff`. Body `{ handover_ids: uuid[] (0 … 50), change_slip_ids: uuid[] (0 … 20), reason: string (3 … 200), expected_total: Money, before_due_confirmed?: boolean }`; at least one id. Steps 2.4. `201 { writeoff: RiderWriteoff, rider: RiderRow }` (replay as 6.4.0). Errors: `404 POS_RIDER_NOT_FOUND`, `RIDER_HANDOVER_NOT_FOUND`, `RIDER_SLIP_NOT_FOUND`; `409 NO_OPEN_DAY`; `409 HANDOVER_OTHER_RIDER`; `409 HANDOVER_NOT_OUT` (POS-4 shape); `409 HANDOVER_PAID_BEFORE` (`handover_ids`: nothing is owed on them); `409 HANDOVER_NOT_DUE` (`handovers` with `due_at`: "Not due yet — tick 'Write off before due time' to go on"); `409 CHANGE_NOT_OUT`; `409 RIDER_TOTAL_CHANGED` (`outstanding: RiderOutstanding`); `400`. Reads: `GET /api/pos/rider-writeoffs?day_id&rider_id&limit&cursor` and `GET /api/pos/rider-writeoffs/:id` (`pos.rider.view`). `RiderHandoverBrief.status` gains `CANCELLED` / `WRITTEN_OFF`.

### 6.10 Business day (POS-4 6.10, extended)

`POST /api/pos/days/:id/close` checks, under the day lock, in this order: `409 DAY_HAS_OPEN_ORDERS` → `409 DAY_HAS_RIDERS_OUT` → **`409 DAY_HAS_PENDING_APPROVALS`** (every PENDING request of the branch, any day's) → `409 DAY_HAS_UNPAID_ORDERS` (without orders cancelled whole or written off with their rider) → `409 DAY_HAS_OPEN_SHIFTS`; every answer carries all five lists in `blockers` plus `open_spares` (not a blocker). A Cashier (no approve code) gets the reduced `PendingApprovalBrief` shape — number, kind, order, requester, age, `own`; **no amount, action or reason** (nit) — and "An Owner or Manager must decide them, or the cashier withdraws his own". The close marks the day's open spares WASTED ("Unused at day close") before closing. On success the close also writes `pos.day_closed` (11). `BusinessDay` gains `report_available: boolean` (the caller holds `pos.report.view`).

**Day start (POS-2 `POST /api/pos/days`, changed, re-check MINOR C):** the day is still opened for `(now() AT TIME ZONE 'Asia/Karachi')::date`, which is never after today, so the new insert guard refuses it only when the server clock has been set back behind the branch's latest business date: `startDay` maps that message to `409 DAY_DATE_BEFORE_LATEST` (`latest_date`; "The computer's clock is behind the last business day (13 Dec); fix the date and time") [technical]; the guard's "after today" refusal cannot be reached from the route. A second day for the same date after a close stays allowed (equal dates). Tests that insert a day by SQL use the Karachi date (16 item 6).

### 6.11 Reports

| Method and path | Permission | Success / errors |
|---|---|---|
| `GET /api/pos/reports/day?day_id` | `pos.report.view` | `200 DayReport` (9.1); default day: the OPEN day ("so far"), else the newest closed; `404 BUSINESS_DAY_NOT_FOUND` |
| `GET /api/pos/reports/day.csv?day_id&section=sales\|payments\|shifts\|actions\|items\|outstanding` | `pos.report.view` | `200 text/csv; charset=utf-8` (UTF-8 BOM, comma, CRLF, header row; money as `1234.50`; names as stored, Urdu kept) with `Content-Disposition: attachment; filename="day-2026-12-13-items.csv"` [DEFAULT, PKQ-11 "CSV export optional": built]; `400` unknown section |

**CSV rules (Security review M-2, MINOR-6)** — `report-csv.ts`, one function for every cell:

1. **Text cells** (names, reasons, notes, item and size names, labels, method names, references): if the text **starts with** `=`, `+`, `-`, `@`, TAB (U+0009), CR (U+000D) or the full-width `＝` (U+FF1D), `＋` (U+FF0B), `－` (U+FF0D), `＠` (U+FF20), a single quote `'` is put in front ("=SUM(A1)" → `'=SUM(A1)`), so no spreadsheet runs it as a formula.
2. **Quoting:** a field containing `,`, `"`, CR or LF is wrapped in double quotes and every inner `"` is doubled (RFC 4180); rule 1 is applied first, then rule 2 (`'=1,2` → `"'=1,2"`).
3. **Money and number columns** (amounts, quantities, counts, percent values) are written as plain numbers (`1234.50`, `-300.00`, `2`) — never prefixed, never quoted; a negative amount stays a number. Dates as ISO text (`2026-12-13T21:05:00+05:00`), never starting with a trigger character.
4. **Privacy (MINOR-6):** the same `customer.view` rule as the screen — without it customer names are replaced by "Credit customer" and per-customer rows are left out (totals only); **the CSV never contains a phone number or an address** (not even with `customer.view`); no customer data in the file name.
5. Every section's columns are fixed in `report-csv.ts` (a test lists them); a cell never carries HTML.

### 6.12 Errors (new codes; `docs/reference/ERROR-CODES.md` is generated)

| Status | Code | When |
|---|---|---|
| 403 | `OWN_APPROVAL_REQUEST` | the requester decides his own (3.3) |
| 404 | `DISCOUNT_NOT_FOUND`, `APPROVAL_REQUEST_NOT_FOUND`, `REFUND_NOT_FOUND`, `RIDER_WRITEOFF_NOT_FOUND`, `POS_ORDER_LINE_NOT_FOUND`, `PAYMENT_PART_NOT_FOUND`, `BUSINESS_DAY_NOT_FOUND` | unknown, other branch, not visible |
| 409 | `APPROVAL_PENDING`, `ALREADY_DECIDED` (POS-3 code, reused), `APPROVAL_STALE`, `APPROVAL_NOT_STALE` (21.8) | 6.4 – 6.7 |
| 409 | `DISCOUNT_EXISTS`, `DISCOUNT_NOT_ACTIVE`, `DISCOUNT_TOO_LARGE`, `DISCOUNT_CHANGED`, `NOTHING_TO_DISCOUNT`, `LINE_NOT_DISCOUNTABLE` | 6.4 |
| 409 | `ORDER_CANCELLED`, `ORDER_WRITTEN_OFF`, `QUANTITY_EXCEEDS_LEFT`, `LINE_HAS_DISCOUNT`, `CANCEL_CHANGED` | 6.5 |
| 409 | `REFUND_EXCEEDS_BILL`, `REFUND_PART_EXCEEDS_PAYMENT`, `REFUNDABLE_CHANGED`, `REFUND_EXCEEDS_DRAWER`, `BILL_FULLY_REFUNDED`, `REFUND_TOO_OLD` | 6.6 |
| 409 | `UNPAID_BILL_PRINTED` | 6.4 (M-3), 6.5 and 6.16 (re-check N-1) |
| 409 | `DAY_DATE_BEFORE_LATEST` | 6.10 day start (clock set back; re-check MINOR C) |
| 409 | `READY_TAKEBACK_SPARE_EXISTS` | POS-2 `POST /api/kds/tickets/:id/recall` (`line_ids`): a Ready tied to a spare is not taken back (5.3; revision 3, Master) |
| 409 | `HANDOVER_PAID_BEFORE`, `HANDOVER_NOT_DUE` | 6.9 (MINOR-5) |
| 409 | `SPARE_NOT_OPEN`, `SPARE_NOT_SUITABLE`, `SPARE_TOO_SMALL` | 6.13 |
| 409 | `DEBT_EXCEEDED`, `DEBT_CHANGED` | 6.14 |
| 404 | `SPARE_NOT_FOUND`, `RIDER_DEBT_PAYMENT_NOT_FOUND` | 6.13, 6.14 |
| 409 | `DAY_HAS_PENDING_APPROVALS`, `SHIFT_HAS_PENDING_REFUND` | 6.10, shift close |

Reused: `ORDER_ALREADY_PAID`, `ALREADY_HANDED_OVER`, `ORDER_WITH_RIDER`, `CREDIT_APPROVAL_PENDING`, `NO_OPEN_SHIFT`, `NO_OPEN_DAY`, `HANDOVER_NOT_OUT`, `HANDOVER_OTHER_RIDER`, `CHANGE_NOT_OUT`, `RIDER_TOTAL_CHANGED`, `BILL_TOTAL_CHANGED`, `IDEMPOTENCY_CONFLICT`, `IDEMPOTENCY_KEY_REQUIRED`. Pay later, credit request and hand-over gain `409 APPROVAL_PENDING`, `ORDER_CANCELLED`, `ORDER_WRITTEN_OFF` (Pay & Send creates its order, so none applies); POS-3 shift close gains `409 SHIFT_HAS_PENDING_REFUND` (`approval_requests`).

### 6.13 Spares (PKQ-68 / PKQ-69)

| Method and path | Permission | Body | Success | Errors |
|---|---|---|---|---|
| `GET /api/kds/board` (POS-2, extended) | `kds.ticket.view` | — | the board + `spares: Spare[]` (the department's OPEN spares; a STATION: its own) | — |
| `POST /api/kds/spares/:id/use` — "Use spare" | `kds.ticket.ready` (a STATION: its own department, else `404 SPARE_NOT_FOUND`); added to `STATION_ALLOWED_ROUTES` | `{ line_id: uuid }` (a NEW ITEM / deal-part line of the same size and department, today's order) | `200 { ticket: KdsTicket, spare: Spare }` (the line Ready from the spare) | `404 SPARE_NOT_FOUND`, `POS_ORDER_LINE_NOT_FOUND`; `409 SPARE_NOT_OPEN` (used or wasted meanwhile: the spare as it is); `409 SPARE_NOT_SUITABLE` (`why: 'SIZE' \| 'DEPARTMENT' \| 'DAY' \| 'LINE_NOT_NEW'`); `409 SPARE_TOO_SMALL` (`left`) |
| `POST /api/pos/spares/:id/waste` | `pos.cancel.approve` | `{ reason: string (3 … 200) }` | `200 { spare: Spare }` | `404`; `409 SPARE_NOT_OPEN` |
| `GET /api/pos/spares?day_id&status` | `pos.order.view` | — | `200 Spare[]` | — |

A STATION calling `/api/pos/spares/:id/waste` is refused by the STATION guard (not in the allow-list) and by the database (MINOR-3).

### 6.14 `POST /api/pos/riders/:id/debt-payments` — the rider pays back his debt (`Idempotency-Key`, PKQ-70)

Permission `pos.rider.receive`; into the caller's own OPEN shift (`409 NO_OPEN_SHIFT`). Body `{ amount: Money (0.01 …), expected_debt: Money, note?: string (3 … 200) }`. `201 { payment: RiderDebtPayment, receipt: RiderDebtReceipt, rider: RiderRow }` (replay: the stored payment, `Idempotent-Replay: true`). Errors: `404 POS_RIDER_NOT_FOUND`; `409 DEBT_EXCEEDED` (`debt`); `409 DEBT_CHANGED` (`debt`, `writeoffs`, `payments`); `400`. Reads: `GET /api/pos/riders/:id/debt` (`pos.rider.view`) → `{ debt, writeoffs: RiderWriteoff[], payments: RiderDebtPayment[] }`; `GET /api/pos/rider-debt-payments/:id` → `{ payment, receipt }` (reprint "DUPLICATE"). Switching a rider off (`PATCH /api/pos/riders/:id`, POS-4) with a debt answers `200` with `warning: { debt }`; the screen confirms first.

### 6.15 `POST /api/pos/orders/:id/unpaid-bill/print` — print an unpaid bill (recorded, M-3)

Permission `pos.order.view` (as POS-3's unpaid bill). Body `{}`. Writes the print (`pos_unpaid_print` with the total printed) and the audit ORDER / PRINT_UNPAID, answers `200 { receipt: Receipt }` (kind `UNPAID_BILL`). Errors: `404 POS_ORDER_NOT_FOUND`; `409 ORDER_ALREADY_PAID` (print the receipt instead); `409 ORDER_CANCELLED`; `409 ORDER_WRITTEN_OFF` (written off with its rider, 21.7). **Every unpaid-bill print goes through this route**: the Counter's "Print bill", the order detail and Send's "print bill" option; `GET /api/pos/orders/:id/bill` stays a read for the screen and is never printed by itself. The rider slip of a hand-over prints the hand-over's figures (an order handed over can get no discount, so it is not recorded).

### 6.16 `PUT /api/pos/orders/:id/delivery-charge` — POS-4's route, changed by the POS-5 build (re-check N-1)

PKQ-41's route (POS-4 6.4.1, `pos/persistence/delivery-charge.ts` `changeDeliveryCharge`) keeps its permission, steps and answers, with one addition: `ChargeChangeInput` (`rider-schemas.ts`, `.strict()`) gains `printed_bill_ack?: boolean`. After the existing checks under the order lock, when the new charge is **lower** than the charge now and the order has an unpaid-bill print (`pos_unpaid_print`, newest), a body without `printed_bill_ack: true` → `409 UNPAID_BILL_PRINTED` (`printed_at`, `total`; "Unpaid bill printed 21:05 for Rs 1,000 — the customer may have this bill. Lower the charge anyway?"); with it the change is written and its audit ORDER / DELIVERY_CHARGE carries `unpaid_bill_printed` (`printed_at`, `total`) and `printed_bill_ack: true`. A raise, or a decrease on an order never printed, needs nothing. The charge change in `CreateOrderBody` (the order's creation) cannot follow a print and is unchanged. The database is unchanged (as M-3: the gate is the API's; the report flags it, 9.3 R3_charge_changes). Frontend: POS-4's charge dialog resends with the flag after the confirmation. Tests: 15.2 "N-1".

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

The approver decides in the signed-in app only (notification row, notification page, `/pos/approvals`); a phone push or its Approve button only **opens** `/notifications/<id>?via=push&do=approve`, which reads `GET /api/pos/approval-requests/:id` fresh and shows: the order (number, token / table, counter), the requester, the reason, the request's summary and money, **the bill now** (`now.figures`), the bill after approval, for a refund the requester's drawer (`now.drawer`), the payout of each part ("Card 850 → paid in cash") and the bill's refunds so far, for a cancel / refund each line's stage now (`now.lines`), **"Unpaid bill printed hh:mm for Rs X"** when the order has a print (`unpaid_bill_printed`, M-3; a discount **or a cancel** request, N-1), and `now.stale` ("The order changed since it was asked — it cannot be approved; ask the cashier to send it again"). No P1b token is minted for these events (`push-sender.ts` unchanged).

### 7.3 Stale

Approve compares `pos_order_fingerprint(order, kind ≠ DISCOUNT)` (read after the order lock) with `basis`. Different → the same transaction sets the request STALE (decided by the approver), writes its audit, the resolve event (outcome STALE) and the POS_ORDER row (`pending_approval` null), **commits**, and the route answers `409 APPROVAL_STALE` [technical: the service returns a `stale` result from the unit of work and the route maps it; nothing is thrown before COMMIT]. The requester's screen shows "Not approved: the order changed (Ahmed) — ask again" and offers the dialog with fresh figures. Things that make a request stale: items added or a delivery-charge change while it waits (both allowed, O-10); a change of the POS tax setting; for a CANCEL or REFUND request a kitchen Ready / take-back of one of the order's lines (the stage the approver would see changed, MINOR-4; a DISCOUNT request is not made stale by kitchen progress); a rider hand-over's status changing (e.g. a write-off); a refund or cancellation written meanwhile through another order path. A payment, another request or a direct discount / cancel of that order cannot happen while it waits (3.5).

### 7.4 Who sees what

- Approvers (approve code of the kind): the whole request with its money and reason, in-app (C.0.4 exception, as POS-3 O-10); title and body never carry amounts or the reason (11).
- The requester: his own requests (list, the order detail, the waiting panel).
- Anyone else who sees the order (another cashier, a holder of only the request code): the request reduced to `{ id, request_number, kind, status, requested_by_name, created_at }` — in `PosOrder.approval_request` and in the details of `409 APPROVAL_PENDING` (21.6).
- A refund to a credit customer: the customer's name only to a holder of `customer.view` (POS-3 credit view); otherwise "Credit (udhaar) 850".

---

## 8. Units of work (`backend/src/pos/persistence/`)

`discount-write.ts`, `cancel-write.ts`, `refund-write.ts`, `approval-store.ts`, `rider-writeoff.ts`, `rider-debt.ts`, `spare-write.ts`, `unpaid-print.ts`, `kds-cancel-ack.ts` [technical]. Every route is one transaction (`withTransaction`), checks first, writes in the 2.2 notes' order, `appendPosChanges` **last**:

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
  approve(r); write the documents FROM r.action ONLY (requested_by = r.requested_by, approved_by = caller, approval_request_id = r.id) —
             never from the approver's body: the database refuses any difference (M-1)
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
  with_rider_unpaid: Money;      // carried: in sales, money not yet received (as at as_at)
  written_off: Money;            // in sales, written off with the rider (never a hand-over paid before), as at as_at
}
interface DayReport {
  day: { id: string; business_date: string; status: 'OPEN' | 'CLOSED'; opened_at: string; closed_at: string | null;
         opened_by_name: string; closed_by_name: string | null; as_at: string };          // as_at = closed_at, else now
  sales: { total: SalesRow; by_counter: (SalesRow & { counter_id: string; counter_name: string })[];
           by_cashier: (SalesRow & { user_id: string; name: string })[];               // who took the order (taken_by)
           by_order_type: (SalesRow & { order_type: 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY' })[];
           refunds_today: Money; sales_less_refunds: Money };                          // labelled: refunds of bills up to 7 days old (PKQ-67)
  money: {
    by_method: { method_id: string; method_name: string; kind: 'CASH' | 'CARD' | 'ONLINE' | 'CREDIT';
                 received: Money; refunded: Money; net: Money; parts: number; from_riders: Money }[];   // bills of this day (cash basis)
    refunded_as_cash: { method_name: string; kind: 'CARD' | 'ONLINE'; amount: Money; count: number }[];   // "Card/JazzCash refunded as cash" (PKQ-66)
    rider_debt_received: { rider_id: string; name: string; amount: Money; count: number }[];             // PKQ-70: cash of this day
    collections: { method_name: string; kind: string; amount: Money; count: number }[];
    tax_collected: Money;                                                                // Σ bills' tax − Σ refunds' tax of the day
    shifts: { shift_id: string; counter_name: string; cashier_name: string; status: 'OPEN' | 'CLOSED';
              opening_float: Money; cash_sales: Money; cash_collections: Money; cash_in: Money; cash_out: Money;
              rider_change_out: Money; rider_change_back: Money; rider_debt_received: Money; cash_refunds: Money;
              expected_cash: Money; counted_cash: Money | null; difference: Money | null; close_note: string | null;
              closed_by_name: string | null; reviewed_by_name: string | null; reviewed_at: string | null; review_note: string | null }[];   // review as at as_at (MINOR A)
    cash_total: { expected: Money; counted: Money | null; difference: Money | null };
  };
  actions: {
    discounts: (Discount & { order_number: number; token_no: number | null;
                 unpaid_bill_printed: { printed_at: string; total: Money } | null })[];   // flag "discount after unpaid bill printed" (M-3)
    cancellations: (Cancellation & { order_number: number; token_no: number | null;
                     unpaid_bill_printed: { printed_at: string; total: Money } | null;   // flag "cancelled after unpaid bill printed" (N-1; unpaid orders only)
                     with_rider: { rider_id: string; rider_name: string; amount_due: Money } | null })[];   // "cancelled while out with Imran, slip Rs 1,000" (its hand-over CANCELLED by it)
    delivery_charge_changes: { order_number: number; area_name: string; old_charge: Money; new_charge: Money; reason: string;
                               changed_by_name: string; changed_at: string;
                               unpaid_bill_printed: { printed_at: string; total: Money } | null }[];   // flag on a decrease after a print (N-1)
    refunds: Refund[];
    spares: Spare[];                       // kept, used, wasted; wasted = "Unused spare (counted as wastage)"
    rider_writeoffs: RiderWriteoff[];
    approvals: { request_number: number; kind: ApprovalKind; order_number: number; amount: Money; reason: string; status: ApprovalStatus;
                 requested_by_name: string; decided_by_name: string | null; created_at: string; decided_at: string | null; decision_note: string | null }[];
    totals: { discounts: Money; discounts_after_unpaid_print: number; cancellations_after_unpaid_print: number;
              charge_reductions_after_unpaid_print: number; cancelled_before_payment: Money; unused_spares: Money;   // wastage = unused spares only
              refunds: Money; refunded_as_cash: Money; charge_reductions: Money; written_off: Money };
  };
  items: { lines: { menu_item_id: string; menu_item_size_id: string; kind: 'ITEM' | 'DEAL' | 'DEAL_PART'; item_name: string; size_name: string;
                    sold: number; cancelled: number; net_quantity: number; net_value: Money }[] };   // DEAL_PART: quantities only ("in deals")
  outstanding: {
    riders: { rider_id: string; name: string; orders_out: number; orders_due: Money; change_out: Money; total: Money; debt: Money }[];   // as at as_at; debt = write-offs − debt payments (PKQ-70)
    riders_total: Money;
    credit: { customers_owing: number; outstanding: Money; customers_advance: number; advance: Money;     // as at as_at
              today: { customer_id: string; name: string; charged: Money; collected: Money; reversed: Money }[] };   // customer.view: names; else totals only
  };
  server_time: string;
}
```

### 9.2 What each section counts (definitions for QA)

1. **Sales — by POS, cashier, order type** (PKQ-11 (1)): the day's **orders** (5.7). POS = the order's counter (`pos_order.pos_counter_id`, R-64, POS-4 MINOR-4); cashier = who took the order (`taken_by`) [DEFAULT]; order type. Per group: orders, orders cancelled whole, gross items, cancelled before payment, discounts, delivery charges, tax, **sales total** = Σ bill totals + Σ amounts of unpaid hand-overs (carried or written off); "with rider, unpaid" and "written off" shown inside it. Check: sales total = Σ (gross − cancelled − discounts + delivery + exclusive tax) of the sold orders. Refunds made today (of any day's bills) are shown under it, labelled, with "Sales less refunds".
2. **Payment methods and cash** (PKQ-11 (2)): the **money** of the day (bills with `business_day_id` = the day, incl. a rider's carried orders received today): received, refunded and net per method (Cash, Card, each Online method such as JazzCash, Credit), refunds by the method of the payment reversed, with **"Card/JazzCash refunded as cash"** as its own line (PKQ-66: those refunds left the cash drawer); riders' debt received today (PKQ-70); credit collections per method; tax collected; **every shift** of the day: float, cash sales, collections, cash in / out, rider change out / back, cash refunds, expected, counted, **difference** with its note, closed by, reviewed by, when and the review note (R-51) — **as at `as_at`**: a review made after the day's close does not appear in that day's report (re-check MINOR A). Check: per shift expected = Σ its cash account (POS-3); Σ received by method = Σ payments of the day's bills.
3. **Discounts, cancellations, delivery-charge changes — who, when, why** (PKQ-11 (3)): every discount of the day's orders (target, kind / value, amount, counted amount, reason, requested by, approved by or "direct", removed by and why), **flagged "discount after unpaid bill printed hh:mm for Rs X"** when an unpaid bill of the order was printed before it (M-3); every cancellation of the day's orders and of the day's refunds (lines, stage, value, kept as spare, reason, requested by, approved by, "Seen" by the kitchen **as at `as_at`** (`seen_at <= as_at`, R3_cancellation_lines)), **flagged "cancelled after unpaid bill printed hh:mm for Rs X"** when it cancelled an unpaid order after an unpaid bill of it was printed (re-check N-1), and shown **"cancelled while out with <rider>, slip Rs X"** when it was the whole cancellation of an order out with a rider (its hand-over, `pos_rider_handover.cancellation_id`; re-check note); every **spare** of the day (item, quantity, cancelled order, used / wasted, by, reason) with the wasted ones as **"Unused spare (counted as wastage)"** at the cancelled line's selling price, a deal part's spare at its size's menu price current at `as_at` (Master decision, re-check MINOR D) — the only wastage figure (PKQ-69); every delivery-charge change of the day's orders (PKQ-41: area, old → new, reason, by, when), a **decrease flagged "after unpaid bill printed"** when the order had a print before it (re-check N-1); every refund of the day (bill, parts, reason, by, approved by); every rider write-off of the day (with "before due time" when confirmed); every approval request asked while the day was open, with its outcome (incl. REJECTED, WITHDRAWN, STALE). Totals line.
4. **Item sales and outstanding** (PKQ-11 (4)): per menu item and size of the day's orders: sold, cancelled (before and after payment), net quantity and net value (selling prices, before order discounts [DEFAULT]); deals as one row each and their parts as "in deals" quantities; **riders** as at the close (`as_at`): orders out, amount, change out, total and **debt from write-offs** (PKQ-70), per rider; **credit** as at the close: customers owing and total outstanding, customers with an advance and total advance, and per customer today's credit charged, collected and reversed.

**"As at" (Security review M-4)** = the day's `closed_at`, else now ("so far", the screen says so). **A closed day's report never changes**: every statement of 9.3 reads only what existed at `as_at` — a bill counts when `paid_at <= as_at`; a hand-over's state is OUT unless `settled_at <= as_at` (SETTLED) or `closed_at <= as_at` (CANCELLED / WRITTEN_OFF); cancellations, refunds, write-offs, spares, spare uses, debt payments, delivery-charge changes, discount removals, cash entries, collections and ledger entries count when made by `as_at`; a spare's status, a request's decision, a shift's review and a cancellation line's "Seen" are those of `as_at`; a deal-part spare's price is the menu price of `as_at` (revision 3). **Sales:** `cancelled` = the bill's `cancelled_total`, else the cancellations themselves (Σ lines without a refund, by `as_at`) — never the hand-over's snapshot (an order cancelled whole after hand-over counts its items, M-4 a); `written_off` = Σ `amount_due` of hand-overs WRITTEN_OFF at `as_at` and **not paid before** (M-4 b; the write-off guard refuses paid-before hand-overs anyway); `with_rider_unpaid` likewise for OUT. So when a carried order is received, cancelled or written off tomorrow, or the rider pays his debt tomorrow, tonight's report is unchanged (tested, 2.6); tomorrow's report shows that money (O-22).

### 9.3 Reference SQL (measured, 2.6)

One `REPEATABLE READ READ ONLY` transaction, `$1` = the day id; every statement starts from `t` (the day and its `as_at`, M-4); the **18** statements below are the ones measured (revision 3: ≈ 45 – 56 ms in total for 1 500 orders) and run in the as-at tests of 2.6 — the test harness reads them from this file. The backend may reshape the output, not the counting.

```sql
-- R1_sales
-- R1 sales (order basis, O-22) as at t.at: a bill counts when paid by t.at, a hand-over by its state at t.at,
-- a cancellation when made by t.at. cancelled = the bill's figure, else the cancellations themselves (M-4 a).
WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.id = $1),
o AS (
  SELECT o.id, o.pos_counter_id, o.taken_by, o.order_type, o.items_total, b.id IS NOT NULL AS billed,
         COALESCE(h.paid_before, false) AS paid_before, h.amount_due,
         CASE WHEN h.id IS NULL THEN NULL WHEN h.settled_at <= t.at THEN 'SETTLED' WHEN h.closed_at <= t.at THEN h.status ELSE 'OUT' END AS h_status,
         EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = o.id AND c.scope = 'ORDER' AND c.refund_id IS NULL
                   AND c.created_at <= t.at) AS cancelled_whole,
         COALESCE(b.cancelled_total, cx.amount, 0) AS cancelled,
         COALESCE(b.discount_total, CASE WHEN NOT h.paid_before THEN h.discount_total END, 0) AS discount,
         COALESCE(b.delivery_charge, CASE WHEN NOT h.paid_before THEN h.delivery_charge END, 0) AS delivery,
         COALESCE(b.tax_amount, CASE WHEN NOT h.paid_before THEN h.tax_amount END, 0) AS tax,
         COALESCE(b.total, CASE WHEN NOT h.paid_before THEN h.amount_due END) AS total
  FROM t JOIN pos_order o ON o.business_day_id = t.id
  LEFT JOIN pos_bill b ON b.order_id = o.id AND b.paid_at <= t.at
  LEFT JOIN pos_order_slip h ON h.order_id = o.id AND h.due_at - make_interval(mins => h.return_minutes) <= t.at
  LEFT JOIN LATERAL (SELECT sum(cl.amount) AS amount FROM pos_cancellation c JOIN pos_cancellation_line cl ON cl.cancellation_id = c.id
                     WHERE c.order_id = o.id AND c.refund_id IS NULL AND c.created_at <= t.at) cx ON true)
SELECT pos_counter_id, taken_by, order_type,
       count(*) FILTER (WHERE NOT cancelled_whole AND total IS NOT NULL) AS orders,
       count(*) FILTER (WHERE cancelled_whole) AS orders_cancelled,
       count(*) FILTER (WHERE NOT cancelled_whole AND total IS NULL) AS orders_open,
       sum(items_total) AS gross_items, sum(cancelled) AS cancelled,
       sum(discount) FILTER (WHERE NOT cancelled_whole) AS discounts, sum(delivery) FILTER (WHERE NOT cancelled_whole) AS delivery_charges,
       sum(tax) FILTER (WHERE NOT cancelled_whole) AS tax, sum(total) FILTER (WHERE NOT cancelled_whole) AS sales_total,
       sum(amount_due) FILTER (WHERE h_status = 'WRITTEN_OFF' AND NOT paid_before) AS written_off,
       sum(amount_due) FILTER (WHERE NOT billed AND h_status = 'OUT' AND NOT paid_before) AS with_rider_unpaid,
       sum(amount_due) FILTER (WHERE NOT billed AND h_status = 'DUE' AND NOT cancelled_whole) AS due_unpaid
FROM o GROUP BY GROUPING SETS ((pos_counter_id), (taken_by), (order_type), ())
ORDER BY pos_counter_id NULLS LAST, taken_by NULLS LAST, order_type NULLS LAST;

-- R2_methods
-- R2 money (cash basis) as at t.at: payments of the day's bills; refunds of the day by method and by how paid back
-- ("Card/JazzCash refunded as cash" = payout_kind CASH of a CARD / ONLINE part, PKQ-66); collections; shifts; rider debt received.
WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.id = $1)
SELECT p.method_kind, p.method_id, p.method_name, count(*) AS parts, sum(p.amount) AS amount,
       sum(p.amount) FILTER (WHERE b.rider_settlement_id IS NOT NULL) AS from_riders
FROM t JOIN pos_bill b ON b.business_day_id = t.id AND b.paid_at <= t.at JOIN pos_payment p ON p.bill_id = b.id
GROUP BY p.method_kind, p.method_id, p.method_name ORDER BY p.method_name;

-- R2_refunds
WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.id = $1)
SELECT rp.method_kind, rp.method_name, rp.payout_kind, count(*) AS parts, sum(rp.amount) AS amount,
       (rp.payout_kind = 'CASH' AND rp.method_kind <> 'CASH') AS non_cash_refunded_as_cash
FROM t JOIN pos_refund r ON r.business_day_id = t.id AND r.created_at <= t.at JOIN pos_refund_part rp ON rp.refund_id = r.id
GROUP BY rp.method_kind, rp.method_name, rp.payout_kind ORDER BY rp.method_name, rp.payout_kind;

-- R2_collections
WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.id = $1)
SELECT k.method_kind, k.method_name, count(*) AS collections, sum(k.amount) AS amount
FROM t JOIN pos_shift s ON s.business_day_id = t.id JOIN pos_credit_collection k ON k.shift_id = s.id AND k.created_at <= t.at
GROUP BY k.method_kind, k.method_name ORDER BY k.method_name;

-- R2_shifts
-- Every shift of the day; its review (R-51) as at t.at: a review made after the close does not change the closed day's report.
WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.id = $1)
SELECT s.id, s.pos_counter_id, s.cashier_id, s.status, s.opening_float, s.expected_cash, s.counted_cash, s.cash_difference, s.close_note,
       s.closed_by, s.closed_at,
       CASE WHEN s.reviewed_at <= t.at THEN s.reviewed_by END AS reviewed_by, CASE WHEN s.reviewed_at <= t.at THEN s.reviewed_at END AS reviewed_at,
       CASE WHEN s.reviewed_at <= t.at THEN s.review_note END AS review_note,
       COALESCE(sum(e.amount) FILTER (WHERE e.kind = 'SALE'), 0) AS cash_sales,
       COALESCE(sum(e.amount) FILTER (WHERE e.kind = 'COLLECTION'), 0) AS cash_collections,
       COALESCE(sum(e.amount) FILTER (WHERE e.kind = 'CASH_IN'), 0) AS cash_in,
       COALESCE(-sum(e.amount) FILTER (WHERE e.kind = 'CASH_OUT'), 0) AS cash_out,
       COALESCE(-sum(e.amount) FILTER (WHERE e.kind = 'RIDER_CHANGE'), 0) AS rider_change_out,
       COALESCE(sum(e.amount) FILTER (WHERE e.kind = 'RIDER_CHANGE_BACK'), 0) AS rider_change_back,
       COALESCE(sum(e.amount) FILTER (WHERE e.kind = 'RIDER_DEBT'), 0) AS rider_debt_received,
       COALESCE(-sum(e.amount) FILTER (WHERE e.kind = 'REFUND'), 0) AS cash_refunds,
       COALESCE(sum(e.amount), 0) AS account
FROM t JOIN pos_shift s ON s.business_day_id = t.id LEFT JOIN pos_cash_entry e ON e.shift_id = s.id AND e.created_at <= t.at
GROUP BY s.id, t.at ORDER BY s.opened_at;

-- R2_debt_received
WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.id = $1)
SELECT p.rider_id, count(*) AS payments, sum(p.amount) AS amount
FROM t JOIN pos_shift s ON s.business_day_id = t.id JOIN pos_rider_debt_payment p ON p.shift_id = s.id AND p.created_at <= t.at
GROUP BY p.rider_id ORDER BY p.rider_id;

-- R3_discounts
-- R3 actions as at t.at. A discount given after an unpaid bill of the order was printed is flagged with that print (M-3).
WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.id = $1)
SELECT d.id, d.order_id, d.line_id, d.discount_kind, d.value, d.base_amount, d.amount, d.reason, d.requested_by, d.approved_by,
       d.approval_request_id, d.created_at, o.order_number,
       CASE WHEN d.removed_at <= t.at THEN 'REMOVED' ELSE 'ACTIVE' END AS status,
       CASE WHEN d.removed_at <= t.at THEN d.removed_by END AS removed_by, CASE WHEN d.removed_at <= t.at THEN d.remove_reason END AS remove_reason,
       pr.printed_at AS unpaid_bill_printed_at, pr.printed_total AS unpaid_bill_printed_total
FROM t JOIN pos_order o ON o.business_day_id = t.id JOIN pos_discount d ON d.order_id = o.id AND d.created_at <= t.at
LEFT JOIN LATERAL (SELECT u.printed_at, u.printed_total FROM pos_unpaid_print u
                   WHERE u.order_id = d.order_id AND u.printed_at < d.created_at ORDER BY u.printed_at DESC LIMIT 1) pr ON true
ORDER BY d.created_at;

-- R3_cancellations
-- A cancellation of an unpaid order made after an unpaid bill of it was printed is flagged with that print (re-check N-1, as M-3);
-- a whole cancellation of an order out with a rider names the rider and his slip's amount ("cancelled while out with <rider>, slip Rs X").
WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.id = $1)
SELECT c.id, c.order_id, c.scope, c.reason, c.requested_by, c.approved_by, c.approval_request_id, c.refund_id, c.amount, c.created_at,
       o.order_number,
       (SELECT COALESCE(sum(cl.quantity), 0) FROM pos_cancellation_line cl JOIN pos_spare sp ON sp.cancellation_line_id = cl.id
         WHERE cl.cancellation_id = c.id) AS kept_as_spare,
       pr.printed_at AS unpaid_bill_printed_at, pr.printed_total AS unpaid_bill_printed_total, h.rider_id, h.amount_due
FROM t JOIN pos_cancellation c ON c.created_at <= t.at JOIN pos_order o ON o.id = c.order_id
LEFT JOIN pos_rider_handover h ON h.cancellation_id = c.id
LEFT JOIN LATERAL (SELECT u.printed_at, u.printed_total FROM pos_unpaid_print u
                   WHERE c.refund_id IS NULL AND u.order_id = c.order_id AND u.printed_at < c.created_at ORDER BY u.printed_at DESC LIMIT 1) pr ON true
WHERE o.business_day_id = t.id OR c.refund_id IN (SELECT r.id FROM pos_refund r WHERE r.business_day_id = t.id)
ORDER BY c.created_at;

-- R3_cancellation_lines
-- The lines of those cancellations: stage, spare and "Seen by the kitchen" as at t.at (seen_at <= t.at).
WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.id = $1)
SELECT cl.cancellation_id, cl.id, cl.line_id, l.line_no, l.line_kind, l.item_name, l.size_name, cl.quantity, cl.amount, cl.stage,
       cl.ticket_id IS NOT NULL AS needs_seen,
       CASE WHEN cl.seen_at <= t.at THEN cl.seen_by END AS seen_by, CASE WHEN cl.seen_at <= t.at THEN cl.seen_at END AS seen_at,
       sp.id AS spare_id
FROM t JOIN pos_cancellation c ON c.created_at <= t.at JOIN pos_order o ON o.id = c.order_id
JOIN pos_cancellation_line cl ON cl.cancellation_id = c.id JOIN pos_order_line l ON l.id = cl.line_id
LEFT JOIN pos_spare sp ON sp.cancellation_line_id = cl.id
WHERE o.business_day_id = t.id OR c.refund_id IN (SELECT r.id FROM pos_refund r WHERE r.business_day_id = t.id)
ORDER BY c.created_at, l.line_no;

-- R3_spares
-- Spares of the day (PKQ-68 / PKQ-69): kept, used, and "Unused spare (counted as wastage)" at the cancelled line's price;
-- a deal part's spare (its line is valued 0) at its size's menu price current at t.at (menu price history; Master decision, re-check MINOR D).
WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.id = $1)
SELECT sp.id, sp.department_id, sp.menu_item_id, sp.menu_item_size_id, sp.quantity, cl.cancellation_id,
       CASE WHEN sp.closed_at <= t.at THEN sp.status ELSE 'OPEN' END AS status,
       COALESCE(u.used, 0) AS used,
       CASE WHEN sp.closed_at <= t.at AND sp.status = 'WASTED' THEN sp.quantity - COALESCE(u.used, 0) ELSE 0 END AS wasted_quantity,
       CASE WHEN sp.closed_at <= t.at AND sp.status = 'WASTED'
            THEN round(CASE WHEN l.line_kind = 'DEAL_PART'
                            THEN COALESCE(mp.price, (SELECT z.price FROM menu_item_size z WHERE z.id = sp.menu_item_size_id))
                            ELSE cl.amount / cl.quantity END * (sp.quantity - COALESCE(u.used, 0)), 2) ELSE 0 END AS wasted_value,
       CASE WHEN sp.closed_at <= t.at THEN sp.closed_by END AS closed_by, CASE WHEN sp.closed_at <= t.at THEN sp.close_reason END AS close_reason
FROM t JOIN pos_spare sp ON sp.business_day_id = t.id AND sp.created_at <= t.at
JOIN pos_cancellation_line cl ON cl.id = sp.cancellation_line_id JOIN pos_order_line l ON l.id = cl.line_id
LEFT JOIN LATERAL (SELECT sum(x.quantity) AS used FROM pos_spare_use x WHERE x.spare_id = sp.id AND x.created_at <= t.at) u ON true
LEFT JOIN LATERAL (SELECT ph.new_price AS price FROM menu_price_history ph
                   WHERE l.line_kind = 'DEAL_PART' AND ph.menu_item_size_id = sp.menu_item_size_id AND ph.changed_at <= t.at
                   ORDER BY ph.changed_at DESC, ph.id DESC LIMIT 1) mp ON true
ORDER BY sp.created_at;

-- R3_charge_changes
-- A decrease of the delivery charge made after an unpaid bill of the order was printed is flagged with that print (re-check N-1).
WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.id = $1)
SELECT x.*, o.order_number, pr.printed_at AS unpaid_bill_printed_at, pr.printed_total AS unpaid_bill_printed_total
FROM t JOIN pos_order o ON o.business_day_id = t.id JOIN pos_delivery_charge_change x ON x.order_id = o.id AND x.changed_at <= t.at
LEFT JOIN LATERAL (SELECT u.printed_at, u.printed_total FROM pos_unpaid_print u
                   WHERE x.new_charge < x.old_charge AND u.order_id = x.order_id AND u.printed_at < x.changed_at ORDER BY u.printed_at DESC LIMIT 1) pr ON true
ORDER BY x.changed_at;

-- R3_refunds
WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.id = $1)
SELECT r.* FROM t JOIN pos_refund r ON r.business_day_id = t.id AND r.created_at <= t.at ORDER BY r.created_at;

-- R3_writeoffs
WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.id = $1)
SELECT w.* FROM t JOIN pos_rider_writeoff w ON w.business_day_id = t.id AND w.created_at <= t.at ORDER BY w.created_at;

-- R3_approvals
WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.id = $1)
SELECT a.id, a.request_number, a.kind, a.order_id, a.amount, a.reason, a.requested_by, a.created_at,
       CASE WHEN a.decided_at <= t.at THEN a.status ELSE 'PENDING' END AS status,
       CASE WHEN a.decided_at <= t.at THEN a.decided_by END AS decided_by, CASE WHEN a.decided_at <= t.at THEN a.decided_at END AS decided_at
FROM t JOIN pos_approval_request a ON a.branch_id = t.branch_id AND a.created_at >= t.opened_at AND a.created_at <= t.at
ORDER BY a.created_at;

-- R4_items
-- R4 items of the day's orders (cancellations made by t.at); riders, rider debt and credit as at t.at.
WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.id = $1)
SELECT l.menu_item_id, l.menu_item_size_id, l.line_kind, min(l.item_name) AS item_name, min(l.size_name) AS size_name,
       sum(l.quantity) AS sold, COALESCE(sum(cq.quantity), 0) AS cancelled, sum(l.quantity) - COALESCE(sum(cq.quantity), 0) AS net_quantity,
       sum(CASE WHEN l.line_kind = 'DEAL_PART' THEN 0 ELSE l.line_total END) - COALESCE(sum(cq.amount), 0) AS net_value
FROM t JOIN pos_order o ON o.business_day_id = t.id JOIN pos_order_line l ON l.order_id = o.id
LEFT JOIN LATERAL (SELECT sum(cl.quantity) AS quantity, sum(cl.amount) AS amount FROM pos_cancellation_line cl
                   JOIN pos_cancellation c ON c.id = cl.cancellation_id WHERE cl.line_id = l.id AND c.created_at <= t.at) cq ON true
GROUP BY l.menu_item_id, l.menu_item_size_id, l.line_kind ORDER BY net_value DESC, l.menu_item_size_id, l.line_kind;

-- R4_riders
WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.id = $1)
SELECT r.id, r.name, count(h.id) AS orders_out, COALESCE(sum(h.amount_due), 0) AS orders_due,
  (SELECT COALESCE(sum(s.change_amount), 0) FROM pos_rider_slip s WHERE s.rider_id = r.id AND s.change_amount > 0 AND s.handed_at <= t.at
     AND (s.change_returned_at IS NULL OR s.change_returned_at > t.at)
     AND NOT EXISTS (SELECT 1 FROM pos_rider_writeoff_line wl JOIN pos_rider_writeoff w ON w.id = wl.writeoff_id
                     WHERE wl.slip_id = s.id AND w.created_at <= t.at)) AS change_out,
  (SELECT COALESCE(sum(w.orders_total + w.change_total), 0) FROM pos_rider_writeoff w WHERE w.rider_id = r.id AND w.created_at <= t.at)
  - (SELECT COALESCE(sum(p.amount), 0) FROM pos_rider_debt_payment p WHERE p.rider_id = r.id AND p.created_at <= t.at) AS debt
FROM t JOIN pos_rider r ON r.branch_id = t.branch_id
LEFT JOIN pos_rider_handover h ON h.rider_id = r.id AND h.due_at - make_interval(mins => h.return_minutes) <= t.at
  AND (h.status = 'OUT' OR COALESCE(h.settled_at, h.closed_at) > t.at)
GROUP BY r.id, r.name, t.at ORDER BY r.name;

-- R4_credit
WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.id = $1),
last AS (SELECT DISTINCT ON (l.customer_id) l.customer_id, l.balance_after FROM t JOIN pos_customer_ledger l ON l.branch_id = t.branch_id AND l.created_at <= t.at
         ORDER BY l.customer_id, l.entry_no DESC)
SELECT count(*) FILTER (WHERE balance_after > 0) AS customers_owing, COALESCE(sum(balance_after) FILTER (WHERE balance_after > 0), 0) AS outstanding,
       count(*) FILTER (WHERE balance_after < 0) AS customers_advance, COALESCE(-sum(balance_after) FILTER (WHERE balance_after < 0), 0) AS advance
FROM last;

-- R4_credit_today
WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.id = $1)
SELECT l.customer_id, l.kind, count(*) AS entries, sum(l.amount) AS amount
FROM t JOIN pos_customer_ledger l ON l.branch_id = t.branch_id AND l.created_at >= t.opened_at AND l.created_at <= t.at
WHERE l.kind IN ('CHARGE', 'COLLECTION', 'REVERSAL') GROUP BY l.customer_id, l.kind ORDER BY l.customer_id, l.kind;
```

### 9.4 Screens and print

- **Screen / A4** (`/pos/reports/day`, `@page { size: A4 }` print stylesheet): day picker (business days list, newest first; the OPEN day marked "so far"), four section cards with the tables of 9.2, totals rows, each table sortable on screen; "Print summary (80 mm)", "Print (A4)", "Download CSV" per section. Names of users and counters as now; Urdu item names on their own line (`dir="rtl"`).
- **80 mm summary** (POS-3 10.1 mechanism): header; "DAY REPORT 13 Dec 2026"; opened / closed, by; **Sales**: orders, cancelled, gross, cancelled, discounts, delivery, tax, **SALES** bold; by POS (one line each), by order type; **Money**: per method received / refunded / net; collections; tax collected; **Shifts**: per shift "POS 1 · Ali  exp 5,465 · cnt 5,465 · diff 0" (a difference in bold with its note); **Actions**: counts and totals of discounts, cancellations and charge reductions (and how many of each after an unpaid-bill print), cancellations, unused spares (wastage), refunds (card / JazzCash refunded as cash), charge changes, write-offs; **Outstanding**: riders total and per rider (with debt from write-offs), credit outstanding / advance totals; "Printed 23:58 by Ahmed"; footer. No item list on the summary (A4 / CSV) [DEFAULT].
- **After the close:** the close dialog of a holder of `pos.report.view` offers "Open day report" and "Print summary"; a Cashier sees only "Day closed".

---

## 10. Live data

### 10.1 POS_ORDER (POS-4, extended)

`payment_state` gains `CANCELLED` (a whole cancellation of an unpaid order, or of a paid order through its refund) and `WRITTEN_OFF` (its hand-over written off): `CASE WHEN EXISTS (whole cancellation) THEN 'CANCELLED' WHEN EXISTS (hand-over WRITTEN_OFF) THEN 'WRITTEN_OFF' WHEN o.paid_at IS NOT NULL THEN 'PAID' WHEN EXISTS (pending credit request) THEN 'APPROVAL_PENDING' WHEN EXISTS (hand-over OUT) THEN 'WITH_RIDER' ELSE 'UNPAID' END`. New field `pending_approval: 'DISCOUNT' | 'CANCEL' | 'REFUND' | null` (the PENDING request's kind). `items_total` becomes the items **after cancellations before payment** (= POS-2's value when nothing is cancelled) so the board shows what will be billed before discount [DEFAULT]; `tickets_total` / `tickets_ready` count tickets not CANCELLED. Strict schema `order-live.ts`; `ORDER_ROW_SELECT` gains the joins. Worst case (POS-4 measured 939 bytes for a DELIVERY row) + `"pending_approval": "DISCOUNT"` (≈ 30 bytes) and the longer state ≈ **975 bytes** ≤ 1 024 — the backend re-measures with every text at its maximum (15.2). Every POS-5 transaction that changes an order publishes its row (discount, removal, cancellation, refund, request, decision, write-off). `live-data-events-contract.md` is amended (the field and values).

### 10.2 KDS_TICKET (POS-2, extended)

`status` gains `CANCELLED`; each line gains `cancelled_quantity` (0 when none); the card gains `cancel_alert: boolean` (an unseen cancellation of one of its lines). A cancellation of an order not Done publishes the cards of every ticket it touched; "Seen" publishes the card (or the CANCELLED card's last state with `cancel_alert: false`, after which the screen drops it). No prices, no customer (R-112). Strict schema `kdsTicketLiveFields`; size well under 16 KB.

### 10.3 POS_RIDER (POS-4)

Unchanged shape; published by a whole cancellation of an order OUT and by a write-off (the rider's outstanding changes).

### 10.4 KDS_SPARE (new, PKQ-69)

One row per spare (`entity_key` = the spare id), scoped to its department exactly like KDS_TICKET (`department_id` = the spare's, view permission `kds.ticket.view`; CHECKs `data_change_department_scope`, `data_change_kds_spare_permission` and the trigger `data_change_kds_spare_scope` fail closed), fields = `Spare` (no price). Published by the cancellation that creates it, "Use spare", waste and the day close. `live-data-events-contract.md` is amended (type, scope, fields).

### 10.5 Otherwise no new live type

Approvers' lists re-read on a `notification` event of `pos.*_approval_*` (the P1a stream already delivers them, as POS-3 11); the requester learns the outcome from the POS_ORDER row (`pending_approval` back to null, totals changed) and the resolve event, then reads the order. The report is read on demand.

---

## 11. Notifications (P1a; `notifications/domain/templates.ts`; strict facts schemas in `pos/domain/approval-events.ts`)

| Event | Role / kind | Recipients | Title / body (no amount, no reason) | Link, actions | Resolved by |
|---|---|---|---|---|---|
| `pos.discount_approval_needed` | NEED / ACTION | holders of `pos.discount.approve` (not the requester) | "Discount approval: AR-12" / "Token 23 · Ali at POS 2" | `/pos/approvals?open=<id>`, Approve / Reject (in-app only) | `pos.discount_approval_resolved` |
| `pos.cancel_approval_needed` | NEED / ACTION | `pos.cancel.approve` | "Cancel approval: AR-13" / "Table T4 · Ali at POS 1" | same | `pos.cancel_approval_resolved` |
| `pos.refund_approval_needed` | NEED / ACTION | `pos.refund.approve` | "Refund approval: AR-14" / "Bill 1201 · Ali at POS 2" | same | `pos.refund_approval_resolved` |
| `pos.day_closed` | INFO | `pos.report.view` (not the closer) | "Day closed: 13 Dec" / "Closed by Ahmed · 23:41" | `/pos/reports/day?day=<id>`, no actions | — |
| `pos.rider_written_off` (MINOR-5) | INFO | holders of `pos.writeoff.alert` (Owners; not the writer) | "Rider written off: Imran" / "W-3 by Ahmed · 23:10" | `/pos/riders?writeoff=<id>`, no actions | — |
| `pos.refund_cash_payout` (revision 3, Master) | INFO | holders of `pos.refund.cash_alert` (Owners; not the user who carried it out: the direct refunder or the approver) | "Card refunded in cash: REFUND 12" / "Bill 1201 · Ali at POS 1" (no amount, no reason) | `/pos/reports/day?day=<day id>&refund=<id>` (the refund in report section 3), no actions | — |

- **NEED facts / payload (in-app only, C.0.4 exception like POS-3 O-10):** `request_id`, `request_number`, `kind`, `order_number`, `token_no`, `table_name`, `counter_name`, `requested_by_name`, `bill_number` (refund), `summary`, `amount`, `bill_total_before`, `bill_total_after`, `reason`; the payload allow-list (`PAYLOAD_ALLOW_LIST`) lists exactly these. Dedupe `<type>:<request id>`; collapse one per request.
- **RESOLVE facts:** `request_id`, `request_number`, `outcome: 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | 'STALE'`, `by_name`, `at` (P1a `Resolution`, "Approved by Ahmed · 14:05"). No amount.
- **Lock-screen text** (P1b `lockScreenText`): "Discount approval needed" / "Cancel approval needed" / "Refund approval needed", body "AR-12 at POS 2". **No token** (`push-sender.ts` unchanged); the push opens the app (7.2).
- `pos.day_closed` facts: `day_id`, `business_date`, `closed_by_name`, `closed_at`; entity `POS_BUSINESS_DAY`; written in the close transaction; dedupe `pos.day_closed:<day id>`.
- `pos.rider_written_off` facts (payload allow-list, in-app only): `writeoff_id`, `writeoff_number`, `rider_name`, `written_by_name`, `orders_count`, `total`, `before_due_confirmed`, `reason`; title / body never carry the amount or reason; entity `POS_RIDER_WRITEOFF`; written in the write-off transaction; dedupe `pos.rider_written_off:<write-off id>`; no lock-screen token.
- `pos.refund_cash_payout` (PKQ-66 watch, re-check nit, Master decision): written in the transaction of **every** refund that pays a CARD or ONLINE (JazzCash) part out in cash — direct or approved; entity `POS_REFUND` (the refund id); dedupe `pos.refund_cash_payout:<refund id>`. Facts (payload allow-list, in-app only, like `pos.rider_written_off`): `refund_id`, `refund_number`, `bill_number`, `order_number`, `counter_name`, `refunded_by_name`, `approved_by_name`, `approval_request_number`, `parts: { method_name, amount }[]` (the parts paid out in cash), `cash_paid_out`, `reason`. Title and body never carry the amount or the reason; lock-screen text "Card/JazzCash refunded in cash", body "REFUND 12 at POS 1" (no amount: the existing rule that money is never on the lock screen); no token (`push-sender.ts` unchanged).
- POS-4 `pos.rider_overdue_resolved` facts: `outcome` widens to `'RECEIVED' | 'CANCELLED' | 'WRITTEN_OFF'` (a cancelled or written-off hand-over resolves its "rider late" alert; `counter_name` null for these two).
- Entity types: `POS_APPROVAL_REQUEST`, `POS_BUSINESS_DAY`, `POS_RIDER_WRITEOFF`, `POS_REFUND` (outbox writer `ENTITY_TYPES`; CHECKs 2.2 part 14, widened relative to the current lists).
- The NEED facts of a DISCOUNT **or CANCEL** request include `unpaid_bill_printed` (`printed_at`, `total`) when the order has a print (M-3, re-check N-1), and its `summary` ends "· Unpaid bill printed hh:mm for Rs X"; of a CANCEL / REFUND request the summary names each line's stage (MINOR-4). `unpaid_bill_printed` is in the payload allow-list. Events are written under the order's lock (the request's `entity_seq` in commit order, P1a).

---

## 12. Audit (same transaction as the change)

| Change | Row | Content |
|---|---|---|
| discount given / removed | `pos_money_audit` DISCOUNT / APPLY, REMOVE | order number, target, kind, value, base, amount, reason, requested by, approved by + request number / remove reason |
| cancellation | CANCELLATION / CANCEL | order number, scope, each line (label, quantity, value, stage, ticket, spare id), amount, reason, requested / approved by, refund number, `unpaid_bill_printed` (time, total) and `printed_bill_ack` when after a print (N-1); + POS-2 `pos_order_audit` ORDER / DONE `via: 'CANCEL'` when it closes the order |
| delivery-charge change (POS-4, changed) | ORDER / DELIVERY_CHARGE | POS-4's content + `unpaid_bill_printed` (time, total) and `printed_bill_ack` for a decrease after a print (N-1) |
| refund | REFUND / REFUND | refund and bill numbers, parts (method, amount, reference, customer), tax share, shift, refunded by, approved by + request; with its cancellation (as above) |
| approval request | APPROVAL_REQUEST / REQUEST, APPROVE, REJECT, WITHDRAW, STALE | the action, amount, bill before / after, basis; at APPROVE the document id; at STALE the fingerprint now; decision note |
| rider write-off | RIDER_WRITEOFF / WRITE_OFF | number, rider, hand-overs (order, amount, day), change slips, totals, reason, `before_due_confirmed` |
| rider debt payment | RIDER_DEBT_PAYMENT / RECEIVE | number, rider, amount, shift, debt before / after |
| spare used / wasted | SPARE / USE, WASTE; + `kds_ticket_audit` SPARE_USED (the ticket, line, spare) | spare, item, quantity, the line (use) or the reason (waste; "Unused at day close" by the close) |
| unpaid bill printed | ORDER / PRINT_UNPAID (+ the `pos_unpaid_print` row) | order number, total printed, printed by |
| card / JazzCash paid out in cash | (in the REFUND / REFUND row: each part's `method_kind` and `payout_kind`) + the `pos.refund_cash_payout` notification | — |
| discount removed by a cancel | DISCOUNT / REMOVE with `via: 'CANCEL'` | the cancellation id, the remove reason "Cancelled with its line (cancellation of order #…)" |
| "Seen" on a department screen | `kds_ticket_audit` CANCEL_SEEN | the ticket, the cancellation line ids, the screen (STATION session) or person |
| day closed | POS-2 DAY / DAY_CLOSE (unchanged) + the `pos.day_closed` notification | — |
| decision from a notification | `notification_action` (P1a) | channel (LIVE / CENTRE / PUSH-opened; never a lock-screen token), device, outcome |

Common: actor, role at that time, session, database time. POS-5's report (9) is the first reader of these audits' business facts (it reads the documents, not the audit rows) [technical].

---

## 13. Printing (80 mm; POS-3 10.1 mechanism; DEFAULT design)

- **Bill / receipt / unpaid bill** (POS-3 10.3, POS-4 13.3, extended): lines show the quantity left (fully cancelled lines are not printed); under a discounted line "Discount −100"; under the subtotal "Cancelled items −850" only on the unpaid bill (never on the customer's paid receipt: its subtotal is printed as items − cancelled) [DEFAULT]; "Discount 10 % −125" above the tax line; the tax line on the base after discount; **no reason printed**; a bill refunded in full prints a "REFUNDED" banner on reprints, a partly refunded one "Refunded Rs 300 (Refund 12)".
- **Refund slip** (after every refund, two copies: customer and shop [DEFAULT]): header; **"REFUND 12"**; "Bill 1201 · Order #1043 · Token 23"; date / time, counter, refunded by, approved by; the lines returned (if any); parts ("Cash 300", "Card 200 ref 4321", "Credit (udhaar) 850 — Ali Traders · outstanding now 0"); **"REFUND TOTAL Rs 500"** bold; "Includes GST Rs 68.97" when the bill had tax; reason; "Customer signature ________"; footer; reprint "DUPLICATE".
- **Rider write-off slip** (optional print from the Riders page): "WRITE-OFF 3", rider, orders and change, total, reason, by, "Owes now Rs 1,150".
- **Rider debt receipt** (PKQ-70, two copies: rider and shop): "RIDER DEBT 4", rider, amount, received by, counter, "Owes now Rs 450", reprint "DUPLICATE".
- **Unpaid bill:** printed only through 6.15 (recorded); unchanged layout.
- **Refund slip:** a card / JazzCash part paid out in cash prints "Card 850 — paid in cash".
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

"Cancel items": the lines with what is left, a quantity stepper per item line (0 … left), deals as one tick (with their parts listed), the kitchen state per line ("In kitchen", **"Ready — food made, kept as a spare"** in amber, "Served" with "Did the food come back?" (default yes → spare)); a discounted line only whole (the stepper jumps to all, with "Its discount is removed"); "Cancel order" = everything; value "Rs 850 · New total Rs 1,445"; reason (chips "Customer changed mind", "Wrong item", "Customer left", "Took too long"). **"Cancel now"** / **"Ask for approval"**. When the order has an unpaid-bill print, an amber banner "Unpaid bill printed 21:05 for Rs 1,050 — the customer may have this bill" is shown, and "Cancel now" asks to confirm it (`printed_bill_ack`; `409 UNPAID_BILL_PRINTED` re-opens the confirmation) (re-check N-1). POS-4's delivery-charge dialog does the same for a lower charge (6.16). A paid order shows **"Refund"** instead. An order out with a rider offers only "Cancel order (customer refused)".

### 14.4 Refund dialog (paid bill)

Opened from a paid order, the bill (unpaid list's paid tab, bill search by number) or the receipt reprint. Shows the bill (number, total, parts with what is left of each, refunds so far, "Refundable Rs 765"). Optional "Items returned": the cancel picker (quantities; tells the kitchen when the order is not Done). Amount (default: the value of the returned items with their discount share, or the whole refundable; editable down); the split per payment part (proposed credit → card / online → cash, editable within each part's left; a reference per card / online part); cash shows "From my drawer (Rs 5,465)" and refuses above it; a card / JazzCash part has "Pay back in cash" (PKQ-66: for an approver direct with the reason; for a Cashier it makes the refund a request: "Needs Manager / Owner approval"); a credit part never offers cash; a bill older than 7 business days shows "Bills older than 7 days are not refunded" and no Refund button (PKQ-67); without an open shift the cash part is disabled ("Open your shift to refund cash"); reason. **"Refund"** / **"Ask for approval"** (a cash part names the requester's shift: "Cash will be paid from your drawer when approved; keep your shift open"). Prints the refund slip on success. `REFUNDABLE_CHANGED` re-reads.

### 14.5 Department screen (kitchen)

A line cancelled while the order is not Done: struck through with "CANCELLED" (or "2 → 1" for a partial cancel), the card gets a red band "Cancelled: 1 × Pizza Large" and plays the cancel sound (distinct from the new-order sound) [DEFAULT]; button **"Seen"** (large, ≥ 56 px) → `POST /api/kds/tickets/:id/ack-cancel`; a CANCELLED card stays (grey, red band) until Seen, then leaves; a ticket whose remaining lines are all Ready moves to the Ready column. Works for STATION logins (own department) and people with `kds.ticket.ready`. Offline / retry as POS-2 (the ack is idempotent).

**Spares** (PKQ-69): a "Spares" strip at the top of the board lists the department's open spares ("Spare: 2 × Chicken Biryani (cancelled #45)", age); a NEW line of the same size shows a **"Use spare"** button beside "Ready" (≥ 56 px) → `POST /api/kds/spares/:id/use`; the line goes Ready marked "from spare"; `SPARE_NOT_OPEN` (another screen used it) refreshes the strip. Wasting is not on the department screen (Manager, Counter → Spares).

### 14.6 Waiting and the approver

- **Requester:** the order shows "Waiting for approval: 10 % discount (AR-12)" (board badge from `pending_approval`); the waiting panel: summary, "Withdraw", for a refund with cash "Keep your shift open". On the outcome (live row + resolve notification): APPROVED → the order re-reads, the refund slip prints (refund); REJECTED → "Not approved by Ahmed: <note>"; STALE → "The order changed — ask again" with the dialog pre-filled and fresh figures.
- **Approver:** the notification row's Approve / Reject (POS-3 `ApprovalActions` pattern: Approve opens the decision dialog first), `/pos/approvals`, or the push link: the decision dialog reads the request fresh (7.2) and shows the bill now / after, the reason, each line's stage, for a refund the requester's drawer and each part's payout, and an amber banner **"Unpaid bill printed 21:05 for Rs 2,550"** when there is one (M-3; a discount or cancel request, N-1; the same banner on the direct discount, cancel and charge-decrease confirmations); **Approve** / **Reject** (note); `ALREADY_DECIDED` → "Already approved by Bilal · 14:05" as the outcome; `APPROVAL_STALE` → "The order changed; it cannot be approved" (the request closes); the action's own 409 (e.g. drawer) → the message with "The request stays open".

### 14.7 Riders page (POS-4 14.6, extended)

Per rider with orders or change out, for `pos.rider.writeoff`: **"Write off…"** → a dialog listing his OUT orders not paid before and his change (tick each, totals, "Rs 1,150 will be written off and become Imran's debt"), orders not yet due marked "Not due yet" and the tick **"Write off before due time"** needed for them, reason (required), a second confirmation; the write-off history tab. Every rider row shows **"Owes from write-off Rs …"** when he owes; **"Receive debt"** (`pos.rider.receive`, own open shift) → amount (≤ debt), note, prints the debt receipt; switching off a rider who owes asks for confirmation. For an OUT order: **"Cancel order (customer refused)"** (the cancel dialog, ORDER scope).

### 14.8 Day close dialog, shifts, board

Day close (POS-4 14.8): a fifth list **"Requests waiting"** (AR number, kind, order, requester, age; a Cashier sees no amount, action or reason) with Open (approver) / Withdraw (own); an information list **"Unused spares"** ("will be counted as wastage", not a blocker); after the close, "Open day report" for `pos.report.view`. My shift / Shifts: tile "Cash refunds", entries REFUND with the refund number; the "Not reviewed" rows show cash refunds beside cash out. Board: CANCELLED orders leave the board like Done; WRITTEN_OFF rows show "Written off (Imran)" in the history; badges "Discount waiting", "Cancel waiting", "Refund waiting".

---

## 15. Acceptance tests and speed

### 15.1 Database (done here, 2.6; to become `pos-discounts-db-postgres.test.ts`)

The happy path, the 84 refusals and 59 controls with the 28 value checks, the 12 races, the upgrade case and Down / Up of 2.6, **and the revision-2 scenario** (51 refusals, 98 controls, 40 value checks: PKQ-66 … PKQ-70, the M-1 attacks, MINOR-3 / 4 / 5, M-3, the as-at report of M-4) with races r13 / r14, **and the revision-3 scenario** (15 refusals, 76 controls, 40 value checks: the N-1 report flags, MINOR A … D, the nits, the take-back refusal, the rider on a cancellation) with races r15 / r15b and the MINOR F shared-list cases, as the runtime role with `runtime-grants.sql`; the money vectors of 5.1 / 5.2 / 5.4 against the database functions.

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
| M-1 approval = request | through the API: a request for 10 % approved → exactly 10 %; a Manager's approval body cannot change the target, kind, value, lines, parts or payout (the service ignores it; a forged document is refused by the database: the four attack repros of 2.6 as integration tests) |
| PKQ-66 card → cash | a Cashier's refund with a card part `payout_kind: CASH` → `202` request; approved → REFUND entry in the Cashier's shift, report "Card/JazzCash refunded as cash"; a Manager direct with a reason → `201`; above the drawer → `409 REFUND_EXCEEDS_DRAWER`; a credit part as cash → `400`; the approver = the requester → `403 OWN_APPROVAL_REQUEST` |
| PKQ-67 7 days | business dates D + 7 → `201`, D + 8 → `409 REFUND_TOO_OLD` (`bill_date`, `last_refund_date`), also for the Owner |
| PKQ-68 / 47 spares | cancel before Ready → no spare; after Ready → a spare, KDS_SPARE on the department's stream < 1 s (not on another department's); "Use spare" by the STATION of that department → the line Ready "from spare", spare USED; by another department → `404`; a smaller spare → `409 SPARE_TOO_SMALL`; two screens at once → one `200`, one `409 SPARE_NOT_OPEN`; waste by a Manager with a reason; waste by a STATION → refused by the STATION guard; day close with an open spare → closed, the spare WASTED "Unused at day close", listed in the report as "Unused spare (counted as wastage)" |
| PKQ-70 debt | write-off → `RiderRow.debt`; debt payment (`Idempotency-Key`) → RIDER_DEBT entry in the receiver's shift, receipt, debt lower; replay → same payment; above the debt → `409 DEBT_EXCEEDED`; switching off a rider who owes → `200` with `warning`; next day's report shows the payment as that day's cash, the write-off day's report unchanged |
| M-3 unpaid print | `POST …/unpaid-bill/print` → print row + audit; then a Cashier's discount request carries `unpaid_bill_printed` in its facts, `ApprovalRequest` and `now`; a Manager's direct discount without `printed_bill_ack` → `409 UNPAID_BILL_PRINTED`, with it → `201`; report section 3 flags it |
| N-1 cancel / charge decrease after a print (re-check repro) | Pizza 850 + 2 Drinks → `POST …/unpaid-bill/print` (1 050); the Manager's direct discount 100 with the ack; **the Manager cancels the 2 drinks directly without `printed_bill_ack` → `409 UNPAID_BILL_PRINTED` (`printed_at`, `total` 1 050), nothing written; with it → `201`**, audit CANCELLATION / CANCEL with the print and the ack; paid **750**; the day report's actions list the cancellation **flagged "cancelled after unpaid bill printed … Rs 1,050"** (and the discount), `totals.cancellations_after_unpaid_print` 1. A Cashier's cancel request of a printed order carries `unpaid_bill_printed` in its NEED facts, `summary`, `ApprovalRequest` and `now`; approving it needs no ack. A cancel of an order never printed needs no ack; a refund's cancellation of a printed paid order needs none and is not flagged. Delivery order printed (1 000): `PUT …/delivery-charge` 150 → 50 without the ack → `409 UNPAID_BILL_PRINTED`, with it → `200`, audit with the print and the ack, flagged in the report; a raise back 50 → 150 needs no ack and is not flagged |
| MINOR C 7 days by payment and the day start | a bill paid 8 Karachi days ago (test clock / fixture) → `409 REFUND_TOO_OLD` with `paid_date`, also for the Owner; 7 days → `201`; `POST /api/pos/days` with the server date behind the latest day (fixture day with a later date) → `409 DAY_DATE_BEFORE_LATEST`; the POS-2 day-start tests unchanged; `pos-orders-db-postgres.test.ts` and `pos-station-postgres.test.ts` pass at any hour (Karachi date, 16 item 6) |
| MINOR B request vs day close | `Promise.all` of a day close and a cashier's request (each route) → either the close `409 DAY_HAS_PENDING_APPROVALS` or the request `409 NO_OPEN_DAY`; never a CLOSED day with a PENDING request |
| Take-back of a Ready tied to a spare (Master) | a line of 3 Ready, 1 cancelled after Ready (spare) → recall of the line `409 READY_TAKEBACK_SPARE_EXISTS`; a line made Ready by "Use spare" → recall `409 READY_TAKEBACK_SPARE_EXISTS`; an ordinary Ready → recall `200` (POS-2 test unchanged); a Ready after a take-back then a cancel → the spare as usual |
| Refund cash payout notification | a card part paid out in cash (direct by a Manager; by an approved request) → `pos.refund_cash_payout` to the Owners (not the actor), payload with the allow-listed facts, title / body / lock-screen text without amount or reason; a cash refund of a cash part → none |
| MINOR-2 STATION routes | a STATION may call `POST /api/kds/tickets/:id/ack-cancel` and `POST /api/kds/spares/:id/use` (its department), and is refused (`403 STATION_NOT_ALLOWED`; the audit event written is `STATION_ACCESS_REFUSED`, 21.8) on every other POS-5 route (discounts, cancellations, refunds, approvals, waste, write-off, debt payment, unpaid print, reports) |
| MINOR-5 write-off | a paid-before hand-over → `409 HANDOVER_PAID_BEFORE`; not yet due without the tick → `409 HANDOVER_NOT_DUE`, with it → `201` (`before_due_confirmed` true); `pos.rider_written_off` reaches the Owners only |
| M-2 CSV | for **each** trigger character `=`, `+`, `-`, `@`, TAB, CR, `＝`, `＋`, `－`, `＠` at the start of a reason / name / note → the cell starts with `'`; a field with `,`, `"`, CR or LF quoted with inner quotes doubled; a negative amount (`-300.00`) and other money / number cells unprefixed and unquoted; without `customer.view` no customer name; no phone or address in any section (MINOR-6) |
| 8 report (plan acc. 8, PKQ-11) | for a seeded day: sales by method = the payments; expected cash per shift = its account; counted, difference, closed by, reviewed by per shift; credit bills and collections by customer; every discount / cancellation / refund / charge change with requester, approver, reason; items sold − cancelled = net; sales by POS use the order's counter, cash the bill's shift (a rider bill received at POS 2); a carried order's sale in its own day, its cash in the receiving day (O-22); the report of a closed day unchanged after the rider pays next day — **and after a carried order is cancelled or written off next day, and after the rider pays his debt next day** (M-4 c: every section compared); `403` without `pos.report.view`; CSV of each section (header, BOM, money format) |
| Stale | items added (or a charge change) after a request → Approve answers `409 APPROVAL_STALE`, the request STALE (committed), resolve STALE, the cashier's row back to normal |
| Discounts | AMOUNT above base → `409 DISCOUNT_TOO_LARGE`; 101 % → `400`; a deal part → `409 LINE_NOT_DISCOUNTABLE`; second → `409 DISCOUNT_EXISTS`; `expected_amount` stale → `409 DISCOUNT_CHANGED`; remove (Cashier, reason) → bill up; the 5.1 vectors with tax on through Pay later; Pay & Send with `discount` (Manager) → the bill carries it; a Cashier's Pay & Send with `discount` → `403` |
| Cancellations | more than left → `409 QUANTITY_EXCEEDS_LEFT`; a discounted line partly → `409 LINE_HAS_DISCOUNT`; all lines → becomes ORDER; a paid order → `409 ORDER_ALREADY_PAID` (refund instead); a Done unpaid dine-in → AFTER_DONE, nothing to the kitchen; the order READY when its last NEW line is cancelled |
| Retry | the same key twice on each of the four POST routes → one document / one request, `Idempotent-Replay: true`, no second event; another body → `409 IDEMPOTENCY_CONFLICT` |
| Live rows | for every new route the POS_ORDER row equals `GET /api/pos/orders/:id`'s row; worst cases ≤ 1 024 bytes (POS_ORDER with `pending_approval` and every text at its maximum); KDS_TICKET carries no price |
| Audit | every route writes exactly the rows of 12 in its transaction |
| Branch / permissions | other branch's ids → 404 on every `:id` route; each route `403` without its codes; Cashier seed has the three request codes, Manager all eight (not `pos.writeoff.alert` or `pos.refund.cash_alert`, Owner-only) |
| Upgrade | a POS-4 closed day with bills and a carried hand-over: report, lists and reads work (cancelled / discount 0) |

### 15.3 Frontend (vitest + Testing Library, `fetch` stubbed)

Discount dialog (percent / amount, quick buttons, live total with `discount-math.ts` vectors, reason required, Give / Ask per `start.can`, `DISCOUNT_CHANGED` re-read, Remove, the "Unpaid bill printed" confirmation). The same confirmation in the cancel dialog ("Cancel now" after a print; `409 UNPAID_BILL_PRINTED` re-opens it) and in POS-4's delivery-charge dialog for a lower charge (N-1); the decision dialog's banner for a cancel request. Refund dialog's "Pay back in cash" and the 7-day message; kitchen spares strip and "Use spare"; Riders "Owes from write-off", Receive debt, "Write off before due time"; day close "Unused spares" and the Cashier's reduced request list. Cancel dialog (steppers ≤ left, deal whole, discounted line whole, "Ready — wastage" mark, whole order, paid → Refund, rider → order only). Refund dialog (split proposal, per-part limits, drawer limit, no shift → cash disabled, reference, items returned, slip printed once). Waiting panel (Withdraw; outcomes APPROVED / REJECTED / STALE from the live row and the resolve). Approvals page and decision dialog (fresh read, stale banner, `ALREADY_DECIDED` as outcome, drawer for refunds, notification Approve opens the dialog). Kitchen card (struck line, "2 → 1", red band, Seen, CANCELLED card leaves after Seen, sound once). Riders write-off dialog (ticks, totals, second confirmation). Day close (fifth list). Day report page (sections, totals, print summary snapshot, A4 print, CSV download link, "so far" on the OPEN day, `403` page without the code). Receipt snapshots: bill with line and order discounts and the tax on the discounted base; unpaid bill with "Cancelled items"; refund slip (cash + credit, tax share, DUPLICATE); 80 mm day summary.

### 15.4 Speed (ADR-0021 D-03; QA states the data volume)

| Check | Target |
|---|---|
| Request → approvers' notification on an open stream; decision → the requester's POS_ORDER row | < 1 s p95 (plan acc. 9) |
| Cancellation → KDS_TICKET card on the department stream | < 1 s p95 |
| Discount / cancellation / refund / decision, HTTP localhost (40 runs each) | < 200 ms p95 (database part ≤ 35 ms p95, 2.6) |
| `GET /api/pos/reports/day` for a day with **1 500 orders** (≈ 4 000 lines, 1 300 bills, 150 discounts, 100 cancellations, 30 refunds), 3 such days in the database | **< 1 s** (task); expected < 300 ms p95 (database part ≈ 45 – 56 ms with the 18 as-at statements, 2.6) |
| CSV of the items section of that day | < 1 s |
| `GET /api/pos/approval-requests/:id` with `now` | < 200 ms p95 |

Data: POS-3 / POS-4 volumes (1 500 orders a day, 400 menu items, 30 riders) + the POS-5 volume above.

---

## 16. Parallel build split

All agents work from this file only; a shape change needs the Master. File ownership as POS-4.

**Backend (`feat/pos-5-be`)**
1. Migration `202612200010_pos_discounts_cancels_refunds.sql` = 2.2 verbatim (extract by script); grants 2.3 appended to `scripts/runtime-grants.sql`; `scripts/pre-update-check.sql` gets a **POS-5 block** (while `pos_rider` exists and `pos_discount` does not, an OPEN day prints "A business day is open: close it in POS (Business days) before this update"; the POS-4 block's pattern) [technical]. The block is **conservative and harmless** (nit): it only reads and prints, changes nothing, and asks for the same day close that the POS-3 and POS-4 blocks already ask for; after POS-5 is applied `pos_discount` exists and the block stays silent.
   **Migration order (MINOR-1; text corrected in revision 3, re-check MINOR E):** POS-5 must be applied **before any later-numbered migration**. node-pg-migrate checks the order (a migration file numbered below one already applied is refused), so if any later-numbered migration (PUR-1, RCP-1 or another) lands on main first, the POS-5 file is **renumbered above main's highest migration at merge time** (file name, and the number in the grants comment of 2.3 and in the header of this section) — never run with `--check-order false`, never edit an applied migration. Every shared CHECK list it changes on platform tables (`outbox_event`, `notification`, `notification_action` entity types; `data_change` entity type) is widened **relative to the current definition** (`pg_temp.pos5_set_values` reads `pg_get_constraintdef`, adds POS-5's values, keeps any other), and Down removes **only POS-5's own values**, so a later migration that added values first, or after, keeps them. The POS-owned lists (`pos_money_audit`, `kds_ticket_audit`, `pos_doc_counter`, `pos_cash_entry` kinds, `data_change_department_scope`) are written in full because only POS migrations touch them and POS-5 is the newest POS migration; POS-6 and later extend from this file's lists. Whichever lands first, the SQL text of this file needs no change beyond the renumbering (the shared lists are relative). **Applied at the merge with main 8c8dacc (21.9):** RCP-1 `202612160030` and PUR-1 `202612170010` landed first, so this file is `202612200010_pos_discounts_cancels_refunds.sql` (SQL text unchanged).
2. Identity: codes, requires, catalog groups, Cashier starting codes (4.1); `pos.writeoff.alert` and `pos.refund.cash_alert` in `OWNER_ONLY_CODES`; `APPROVER_CODES` += the three approve codes (approval phone only). **Authorised here (MINOR-2):** add `'POST /api/kds/tickets/:id/ack-cancel'` and `'POST /api/kds/spares/:id/use'` to `STATION_ALLOWED_ROUTES` in `identity/api/station-guard.ts` (nothing else); tests in `tests/unit/station-guard.test.ts` (both allowed for a STATION; every other POS-5 route refused) and the 15.2 row.
3. Platform / notifications: `ENTITY_TYPES` += `POS_APPROVAL_REQUEST`, `POS_BUSINESS_DAY`, `POS_RIDER_WRITEOFF`, `POS_REFUND`; the nine event definitions (with `pos.rider_written_off` and `pos.refund_cash_payout`), payload allow-list (incl. `unpaid_bill_printed` of CANCEL requests), lock-screen texts (11); `pos.rider_overdue_resolved` outcome widened; the live type `KDS_SPARE` in the live-data writer (department scope, `kds.ticket.view`).
4. POS domain: `discount-math` in `bill-math.ts` (`computeBill` with cancelled / discount, `discountAmount`, `refundTax`: same formulas as the database, vectors 5.1 / 5.2 / 5.4), `approval-types.ts`, `approval-schemas.ts`, `approval-events.ts`, `report-types.ts`; `order-live.ts` (POS_ORDER `payment_state` values, `pending_approval`; KDS_TICKET `CANCELLED`, `cancelled_quantity`, `cancel_alert`).
5. POS application / persistence: 8 (`discount-write.ts`, `cancel-write.ts` (spares), `refund-write.ts` (payout, 7 days), `approval-store.ts` (documents from `action` only), `rider-writeoff.ts` (paid before, due time, the Owners' notification), `rider-debt.ts`, `spare-write.ts` (use, waste, day-close waste), `unpaid-print.ts`, `kds-cancel-ack.ts`, `report-sql.ts` with 9.3 **as at**, `report-csv.ts` with the 6.11 CSV rules, `pos5-race.ts`); routes 6.13 – 6.15; routes `api/register-pos-approvals.ts` (discounts, cancellations, refunds, approval requests, reports) and the ack route in the KDS routes; POS-2 / POS-3 / POS-4 files changed additively: `order-sql.ts` / `ORDER_ROW_SELECT` (states, `pending_approval`, `items_total` after cancellations, tickets not CANCELLED, `PosOrder` figures / discounts / cancellations / refunds / request, lines with cancelled / left), KDS board and card SQL (CANCELLED tickets with unseen cancels, `cancelled_quantity`, `cancel_alert`), `bill-write.ts` (`cancelledTotal`, `discountTotal`), `pay-and-send.ts` / `pg-pos-payment-repository.ts` (APPROVAL_PENDING / ORDER_CANCELLED / ORDER_WRITTEN_OFF, the order `discount` of Pay & Send / Send), `credit-request-store.ts` (APPROVAL_PENDING), `receipt-sql.ts` (discount lines, quantities left, refunds), `shift-sql.ts` (REFUND entries, `cash_refunds`, `refunds_by_method`, `cash_refund_total`, `SHIFT_HAS_PENDING_REFUND`), `rider-handover.ts` (snapshot `cancelled_total` / `discount_total`; APPROVAL_PENDING; ORDER_CANCELLED), `rider-receipt.ts` (bill from the snapshot incl. cancelled / discount), **`rider-sql.ts` and every "change not back" query: `AND NOT EXISTS (writeoff line of the slip)`** (outstanding, RidersOut confirm and digest, receive dialog), `pg-pos-order-repository.ts` (day close: pending approvals list, `pos.day_closed`, unpaid without cancelled / written-off; `startDay`: the `DAY_DATE_BEFORE_LATEST` mapping, 6.10). **POS-4 code changed by this slice (re-check N-1):** `delivery-charge.ts` `changeDeliveryCharge` and `rider-schemas.ts` `ChargeChangeInput` (`printed_bill_ack`, the newest print read after the order lock, `409 UNPAID_BILL_PRINTED` for a decrease, the audit fields; 6.16); `cancel-write.ts` reads the newest print the same way (one shared helper `newestUnpaidPrint(client, orderId)` in `unpaid-print.ts`) [technical]. **POS-2 code changed (revision 3, Master):** `pg-pos-order-repository.ts` `markLines('RECALL', …)` checks, after the ticket lock, each line to take back for a spare of its cancellation lines or a spare use of its current `ready_seq` and answers `409 READY_TAKEBACK_SPARE_EXISTS` (`line_ids`); the database message is mapped to the same code as a backstop; the KDS card gains `takeback_allowed: boolean` per line (frontend: no "Take back" button when false).
6. POS-2 … POS-4 tests touched (additive): the board row keys (`pending_approval`), the KDS card keys, the day-close tests (five lists), the permission tests (seeds), the name-key / migration-list tests (one more migration), the POS-3 / POS-4 database tests reading re-created function messages (texts unchanged except the ticket and line guards' new branches). **Revision 3 (MINOR C):** the two tests that insert a business day by SQL with `current_date` — `tests/integration/pos-orders-db-postgres.test.ts` (the second-open-day refusal, which must still read `pos_business_day_one_open`) and `tests/integration/pos-station-postgres.test.ts` (the owner-made ticket set-up) — use `(now() AT TIME ZONE 'Asia/Karachi')::date` instead: on a UTC server between 19:00 and 24:00 `current_date` is the day before Karachi's and the new guard would refuse it as "before the branch's latest business day" (the only such inserts in `backend/`, checked by `grep`; the route itself already uses the Karachi date). The POS-4 delivery-charge tests stay green (no print in them); one new case per 15.2 "N-1".
7. Tests of 15.1 / 15.2; the speed run 15.4; `npm run db:reference`; `typecheck`, `lint`, `test`.

**Frontend-POS (`feat/pos-5-fe`)** — owns every POS and kitchen-screen frontend file
1. `types.ts` (6.2, 9.1), `api.ts`, `messages.ts` (every new code), the unpaid-bill print through 6.15 only, the spares strip and "Use spare" (14.5), Riders debt and receive (14.7), `money.ts` (`computeBill` with cancelled / discount; `discount-math.ts`; refund tax share), the dialogs (14.2 – 14.4), waiting panel and approvals page (14.6), kitchen card (14.5), riders write-off (14.7), day close / shifts / board (14.8), day report page and prints (9.4, 13), nav / routes, `src/test/permissions.ts`, live handling (POS_ORDER `pending_approval`, KDS_TICKET cancel fields), the three approval notification rows (Approve opens the dialog) and `pos.day_closed` (INFO, link).
2. Tests of 15.3; `typecheck`, `lint`, `test`, `build`.

**Stubs until the backend is merged:** `fetch-routes.ts` and typed fixtures; live events with `dispatchLiveData`; notifications with the existing helpers.

**Merge order:** backend → frontend. QA and Security / Review per AGENTS.md; a **Security / Review design check of this contract before build** is recommended (money paths: direct vs request, stale approvals, refunds and the drawer, the write-off, the in-app payload exception), as for POS-3 and POS-4. Running the migration on `erp_local` or the restaurant server needs the owner's approval.

---

## 17. Open points (each with the default used in this contract)

Items marked **Owner** need the owner (a question in Roman Urdu with the recommended answer is given); the rest are technical or follow an approved rule. Revision 2: O-2, O-3, O-6 and O-16 were answered by the owner on 2026-12-13 (PKQ-66 … PKQ-70, section 0); O-5 is superseded; O-23 / PKQ-71 is new (Security review M-3).

| # | Point | Default used | Who |
|---|---|---|---|
| O-1 | Refunds have their own pair of codes (`pos.refund.request` Cashier, `pos.refund.approve` Owner / Manager), so an Owner can take refunds from one Manager without taking cancels; PKQ-10 applies to them as "cancel after payment": a Manager refunds directly, cash included, with a reason | As stated (4.1); consistent with PKQ-10 and PKQ-66 | Master (DEFAULT) |
| O-2 | Card / JazzCash refunded in cash? | **Answered PKQ-66** (2026-12-13): "Haan, Manager ijazat se cash" — with an approver's permission (5.4) | Owner — answered |
| O-3 | How old a bill may be refunded? | **Answered PKQ-67**: "Sirf 7 din tak" — bill day D, last refund day D + 7, inclusive, no override (5.4) | Owner — answered |
| O-4 | A credit refund after the customer paid leaves an advance, also for a customer no longer allowed credit | As stated (5.4) | Master |
| O-5 | Money a rider brings after his write-off | **Superseded by PKQ-70**: a debt payment (5.5), not a cash in | — |
| O-6 | Is cancelled food wastage? | **Answered PKQ-68 and PKQ-69**: not before Ready and not after Ready either — it can be served to another customer; spares (5.3) | Owner — answered |
| O-7 | A deal is cancelled whole (not one of its pizzas) | As stated | Master |
| O-8 | An order discount (percent or amount) is fixed when given and only goes down when lines are cancelled; never on the delivery charge (PKQ-41 changes that) | As stated (5.2) | Master |
| O-9 | Requests never expire; they block the day close and (refund with cash) the requester's shift | As stated; escalation P1c later (POS-35) | Master |
| O-10 | While a request waits: no payment, hand-over or other request on that order; items may be added (the request becomes stale) | As stated (3.5) | Master |
| O-11 | Removing a discount needs no approval (it raises the bill), with a reason | As stated | Master |
| O-12 | "Sales by cashier" = who took the order (`taken_by`); money per shift = who received it | As stated (9.2) | Master |
| O-13 | The report is computed on demand, nothing stored at close; a closed day's whole report is computed **as at** its close from timestamps (M-4), so it never changes | As stated (9.2); the plan's "stored summary" (acc. 7, 9) is not needed for speed (≈ 43 ms) | Master |
| O-14 | Discount reasons and the refund reason are not printed on the customer's receipt | As stated (13) | Master |
| O-15 | A paid order is cancelled only together with a refund (amount ≥ 0.01) | As stated (5.3) | Master |
| O-16 | What happens to a write-off? | **Answered PKQ-70**: "a aorb dono" — recorded and in the report, **and** the rider's debt until paid (5.5) | Owner — answered |
| O-17 | Pay & Send may carry an order discount only for a direct holder (Manager / Owner) | As stated (5.2) | Master |
| O-18 | Refund slips print two copies (customer and shop) | As stated (13) | Master |
| O-19 | The cancel sound on the department screen is a new sound, distinct from the new-order sound | As stated (14.5) | Master |
| O-20 | `pos.report.view` only for Owner / Manager; a Cashier who closes the day does not see it (R-75 DEFAULT) | As stated | Master; the Owner may give it on the matrix |
| O-23 / PKQ-71 | A discount after an unpaid bill was printed (the customer may hold a bill with the higher total): recorded, shown to the approver, confirmed by a direct giver and flagged in the report — **no forced reprint** | As stated (5.2, Security review M-3); the answer applies equally to a cancellation or a delivery-charge decrease after a print (O-29) | **Owner** — asked 2026-12-13 in a question form (worded for a discount, a cancel or a delivery-charge decrease, OWNER-QUESTIONS.md), not answered (he replied about something else): stays OPEN, the DEFAULT is built. Text: "Agar customer ko bina payment wala bill de diya gaya ho aur us ke baad discount, cancel ya delivery charge kam ho, to kya naya bill dobara print karna aur purana wapas lena lazmi ho?" Options: **"Nahi, sirf record aur report mein nishan (Recommended)"** — "Manzoori dene wale ko nazar aaye ke bill pehle print ho chuka tha; din ki report mein alag nishan."; "Haan, naya bill print karna lazmi" — "Discount ke baad system naya bill print karwaye; purana bill wapas liya jaye." |
| O-24 | PKQ-69 details: a spare is per cancelled line and department; "Use spare" only for a NEW line of the same size, the whole line at once; spares of a day close with it (wasted, never carried to the next day); valued at the cancelled line's selling price in the report — a **deal part's** spare (its line is valued 0) at its size's **current menu price**, read as at the report's moment (the newest `menu_price_history` price at `as_at`: now for the OPEN day, the close for a closed day, so a closed report never moves) | As stated (5.3, 9.2, 9.3 R3_spares) | Master (DEFAULT; deal-part valuation = **Master decision**, re-check MINOR D) |
| O-25 | Spare waste needs `pos.cancel.approve`; "Use spare" uses `kds.ticket.ready`; the rider's debt is received with `pos.rider.receive`; no new codes except the Owner-only `pos.writeoff.alert` and `pos.refund.cash_alert` (revision 3, O-28) | As stated (4.1) | Master (DEFAULT) |
| O-26 | PKQ-67 counts business dates (the OPEN day's date), inclusive, **and** the payment's Karachi date (today − 7 at most); a day opens only for a date ≤ today and ≥ the branch's latest; a carried rider order counts from the rider's payment; after midnight in a day still open the calendar check makes the window one day stricter (kept); a refund needs the OPEN day | As stated (5.4; revision 3, re-check MINOR C) | Master (DEFAULT) |
| O-27 | The rider's debt is paid in cash only, at any POS, into the receiver's shift; no partial salary or other method until HR | As stated (5.5) | Master (DEFAULT) |
| O-28 | A card / JazzCash part paid out in cash (PKQ-66) sends the INFO notification `pos.refund_cash_payout` to the Owners (new Owner-only code `pos.refund.cash_alert`), amount in the in-app payload only, never on the lock screen | As stated (11; revision 3) | **Master decision** (re-check nit) |
| O-29 | A cancellation of an unpaid order and a delivery-charge decrease after an unpaid-bill print follow M-3: shown to the approver, confirmed by a direct actor (`printed_bill_ack`), flagged in the report; the confirmation is the API's (no database column), like the discount's; a refund's cancellation is not flagged | As stated (5.3, 6.5, 6.16; re-check N-1) | **Master decision**; the delivery-charge part is owner question **PKQ-80** ("Bill print hone ke baad delivery charge cashier khud kam kar sake ya Manager ki manzoori?", asked 2026-12-13, not answered; DEFAULT in force = PKQ-41 as now: the Cashier may, with a reason and `printed_bill_ack`, flagged in the report) |

---

## 18. Security design review of 2f8f2c0 — how each finding is applied

The review (FAIL, 4 MAJOR) of revision 1 (commit 2f8f2c0). Each finding, what changed, and where it is tested (2.6 revision 2 = the `run2` scenario on `pos5arch_*`).

| Finding | Applied in this revision | Where | Tested |
|---|---|---|---|
| **M-1** an approval could execute a different amount or target than requested | `pos_check_approval_link(order, request, kinds, requested_by, approved_by, amount)` requires the document's money = `r.amount` ("An approval carries out exactly the amount asked"); the discount guard requires `line_id`, `discount_kind`, `value` = `r.action` ("An approved discount is the one asked (target, kind, value)"); the deferred cancellation check requires the scope and the set of (line, quantity) = `r.action` (CANCEL) or `r.action.cancel` (REFUND) via `pos_cancellation_matches`; the refund guard requires `shift_id IS NOT DISTINCT FROM r.shift_id` and the bill; the deferred `pos_check_refund_state` requires the set of (payment, amount, `payout_kind`) = `r.action.parts` and a cancellation exactly when `r.action.cancel` is an object; the cancellation of a refund has `requested_by` = the refund's `refunded_by`, the same approver and request; the write-off has no request kind (direct only), so nothing to match; 3.4 reworded; the service builds documents from `action` only (8). The review's `paid_out_method` is the column `payout_kind` | 2.2 parts 9a, 9b, 9c, 9d; 3.4; 8 | the two repros (10 % request → 100 % discount; REFUND 700 cash → 700 cash + 1 000 card) and six more variants refused, each control accepted |
| **M-2** CSV formula injection | rules 1 – 5 of 6.11: a leading `'` for text starting with `=` `+` `-` `@` TAB CR `＝` `＋` `－` `＠`; RFC 4180 quoting with doubled quotes; money / number columns plain numbers, never prefixed | 6.11 | 15.2 "M-2 CSV": one test per trigger character (backend; no database part) |
| **M-3** discount after an unpaid-bill print (theft path) | every unpaid-bill print is recorded (`pos_unpaid_print` with the total printed, total checked against the bill now; audit ORDER / PRINT_UNPAID) through the new route 6.15; "Unpaid bill printed hh:mm for Rs X" in the request facts, `ApprovalRequest.unpaid_bill_printed`, the decision dialog, `now`, and the direct Manager confirmation (`409 UNPAID_BILL_PRINTED` until `printed_bill_ack`); report section 3 flags "discount after unpaid bill printed"; no forced reprint (DEFAULT, owner question **O-23 / PKQ-71**). A table instead of reading the audit, because the runtime has no SELECT on audit tables | 2.1, 2.2 parts 6c / 9h2 / 13, 5.2, 6.2, 6.4, 6.15, 7.2, 9, 14.6, 17 | wrong total, paid order, screen user refused; print + audit accepted; PRINT_UNPAID on another entity refused; the report flags the discount (850) |
| **M-4 (a)** cancelled from the hand-over snapshot | `cancelled = COALESCE(b.cancelled_total, cx.amount, 0)`; the snapshot is no longer read for it | 9.3 R1_sales | the order cancelled whole after Ready counts its items (3 550) |
| **M-4 (b)** written off counted paid-before hand-overs | `written_off = sum(amount_due) FILTER (WRITTEN_OFF at as_at AND NOT paid_before)`; the write-off line guard refuses a paid-before hand-over ("A hand-over paid before is not written off (nothing is owed)") | 9.3 R1_sales; 2.2 part 9g | paid-before write-off refused; written off 650 |
| **M-4 (c)** a closed day's report could change | every statement reads as at `t.at` (closed_at, else now): bills `paid_at <= at`; hand-over state from `settled_at` / `closed_at <= at`; cancellations, refunds, write-offs, spares, spare uses, debt payments, charge changes, discount removals, cash entries, collections, ledger, decisions `<= at`; spares and rider debt checked against the same rule. Acceptance 8 kept | 9.2 "As at", 9.3 | day 9 Nov snapshot; next day: rider pays a carried order, another written off, debt paid, a carried order cancelled, a 9 Nov bill refunded → all 17 statements unchanged |
| **MINOR-1** migration order and shared CHECKs | stated in 16 item 1; platform CHECKs widened relative to the current definition (`pg_temp.pos5_set_values`), Down removes only POS-5's values | 2.2 part 0, 14, 14b; Down; 16 | Down / Up identical (`cmp`) |
| **MINOR-2** STATION routes | authorised: `POST /api/kds/tickets/:id/ack-cancel` and `POST /api/kds/spares/:id/use` added to `STATION_ALLOWED_ROUTES` | 16 item 2, 6.8, 6.13 | 15.2 "MINOR-2" (backend) |
| **MINOR-3** the 3.2 "Database backstop" column; screen accounts | 3.2 corrected (permission checks API-only, by precedent); `pos_check_money_actor` refuses STATION / KITCHEN users as requester, decider, discount giver / remover, canceller, refunder, write-off writer, spare waster, unpaid-bill printer | 3.2, 3.21, 2.2 part 9a … | six STATION attempts refused |
| **MINOR-4** fingerprint | `pos_order_fingerprint(order, kitchen)` adds the tax setting and, for CANCEL / REFUND requests, `string_agg(line id ‖ status ‖ ready_seq)`; each line's stage in the request summary and in `now.lines` | 2.2 part 9a, 6.2, 7.2, 7.3 | Ready → CANCEL request stale, DISCOUNT request not; tax change → stale |
| **MINOR-5** rider write-off | hand-over lines need `due_at < now()` unless `before_due_confirmed` (recorded); paid-before refused; INFO `pos.rider_written_off` to Owners (`pos.writeoff.alert`, allow-list) | 2.2 part 6 / 9g / 14, 5.5, 6.9, 11, 4.1 | before due without / with the tick; paid-before refused |
| **MINOR-6** CSV / report privacy | the `customer.view` rule applies to the CSV; never a phone number or an address | 6.11 rule 4, 4.2 | 15.2 "M-2 CSV" |
| **MINOR-7** PKQ-10 / PKQ-11 still OPEN in the records | recorded with the exact form text (PKQ-10) and the relayed four options (PKQ-11) in OWNER-QUESTIONS.md, the plan B.10 and the requirements; O-1 stays DEFAULT | 0, 17; the three documents | — (documents) |
| nit: Cashier shape in DayCloseBlockers | `PendingApprovalBrief` without amount, action or reason | 6.2, 6.10 | 15.2 day close |
| nit: STATION "Seen" message | "A department screen marks Seen only the cancellations of its own department" | 2.2 part 9c, 6.8 | refused for the Pizza screen on a Grill cancel |
| nit: discount auto-removed by a cancel | `removed_by` = the cancellation's requester, `remove_reason` "Cancelled with its line (cancellation of order #…)", audit DISCOUNT / REMOVE `via: 'CANCEL'` | 2.2 notes, 5.3, 12 | revision-1 scenario (T1 line discount) |
| nit: rider cash for a write-off | a numbered `pos_rider_debt_payment` with cash-entry kind RIDER_DEBT linked to it (never a bare CASH_IN) | 2.2 part 6b / 9h, 5.5, 6.14 | a bare CASH_IN instead refused; overpay, wrong shift, wrong amount refused |
| nit: pre-update block | stated conservative and harmless | 16 item 1 | — |


---

## 19. Re-check of 5b1b48a — how each finding is applied

The independent re-check of revision 2 (commit 5b1b48a) confirmed every finding of section 18 fixed and FAILED on one new MAJOR (N-1), with six MINOR findings and four nits; the Master decided MINOR D and the nits, and added one point from the RCP-1 re-check (the last row). Revision 3 applies each; PKQ numbers are unchanged. "Tested" = 2.6 revision 3 (`pos5arch3_*`: `run3`, the races, the shared-list / Down / Up / upgrade script and the speed run; the revision-1 and revision-2 scenarios re-run green).

| Finding | Applied in this revision | Where | Tested |
|---|---|---|---|
| **N-1 (MAJOR)** a cancellation of an unpaid order — and a delivery-charge decrease (PKQ-41) — after an unpaid-bill print is the same theft path as M-3 (re-check repro: print 1 050, the Manager cancels 2 drinks directly, paid 750, nothing flagged) | The M-3 mechanism applied to both: `unpaid_bill_printed` in the CANCEL request's NEED facts, `summary` ("· Unpaid bill printed hh:mm for Rs X"), `ApprovalRequest` and `now`; a **direct cancel** of an unpaid order with a print needs `printed_bill_ack: true` (`CancelInput`), else `409 UNPAID_BILL_PRINTED`; a **delivery-charge decrease** after a print likewise — POS-4's `PUT /api/pos/orders/:id/delivery-charge` gains `printed_bill_ack` (the POS-4 code change is part of the POS-5 build, 6.16, 16 item 5); both audits record the print and the ack; **R3_cancellations** and **R3_charge_changes** get a `LATERAL` newest print before the action (`printed_at < created_at` / `changed_at`; unpaid cancellations, i.e. `refund_id IS NULL`; decreases only), shown as "after unpaid bill printed"; report totals count them. The gate stays the API's, like M-3's (Master, O-29) | 0 (PKQ-41), 1.1, 2.1, 2.2 part 6c comment, 2.2 notes, 2.4, 3.23, 5.2, 5.3, 6.2, 6.5, 6.12, 6.16, 7.2, 9.1, 9.2, 9.3, 9.4, 11, 12, 14.3, 14.6, 15.2, 15.3, 16, 17 O-29 | the repro in the database: print 1 050, direct discount 100 and direct cancel of the drinks after it, bill 750 — R3_discounts and **R3_cancellations flag 1 050**; not flagged: a cancel before the first print, unprinted orders, a refund's cancellation; R3_charge_changes flags the decrease after a print only. The 409 / ack: 15.2 "N-1" (API) |
| **MINOR A** R2_shifts showed a review made after the day's close | `CASE WHEN s.reviewed_at <= t.at THEN …` for `reviewed_by`, `reviewed_at` and (new) `review_note`; `GROUP BY s.id, t.at` | 9.1 (`review_note`), 9.2, 9.3 R2_shifts | a day-1 shift reviewed on day 2 reads unreviewed in day 1's report; a same-day review shows; all 18 statements of day 1 unchanged |
| **MINOR B** race r15: a request inserted while the day close runs could leave a PENDING request in a closed day | the request guard's INSERT, after the shift lock, `PERFORM 1 FROM pos_business_day WHERE branch_id = NEW.branch_id AND status = 'OPEN' FOR SHARE`, refusing when none ("An approval request is made only while the business day is OPEN"); every request route takes the day `FOR SHARE` before the order (lock order 2.4); mapped to `409 NO_OPEN_DAY` | 2.1, 2.2 part 9a, 2.2 notes, 2.4, 3.16 | r15 (close holds → the request waits 1.5 s, refused) and r15b (request holds → the close waits, refused "requests waiting"); both reproduce the finding with the revision-2 file; no request without an OPEN day (runtime and owner) |
| **MINOR C** PKQ-67 counted business dates only (a day opened for a wrong date stretched the week; the re-check opened 2 Nov after 9 Nov and refunded a 1 Nov bill) | the refund guard also requires `(b.paid_at AT TIME ZONE 'Asia/Karachi')::date >= (clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date - 7` ("A bill paid more than 7 days ago is not refunded …"); the re-created day guard refuses a new day dated after today's Karachi date or before the branch's latest `business_date` (equal allowed: a second day of the same date after a close). Day start code paths checked: POS-2 `startDay` inserts `(now() AT TIME ZONE 'Asia/Karachi')::date` (never after today; before the latest only with a clock set back → `409 DAY_DATE_BEFORE_LATEST`); the only SQL day inserts in `backend/` are two tests using `current_date`, switched to the Karachi date (16 item 6); POS-3 / POS-4 open no day. A carried rider order is billed at the rider's payment, so its 7 days count from that payment (documented) | 0 (PKQ-67), 2.1, 2.2 parts 9d and 10, 2.4, 3.20, 5.4, 6.6, 6.10, 6.12, 16, 17 O-26 | the attack refused at the day insert; a day for tomorrow refused (also for the owner); a bill of today's business day paid 8 days ago refused (Owner too), 7 days accepted; revision-2's business-date cases still pass |
| **MINOR D** a deal part's spare was valued 0 in "Unused spare (counted as wastage)" | **Master decision:** valued at the size's current menu price — read as at the report's moment (the newest `menu_price_history.new_price` at `t.at`, falling back to `menu_item_size.price`), so the OPEN day shows today's price and a closed day keeps the price of its close | 0 (PKQ-69), 5.3, 9.2, 9.3 R3_spares, 17 O-24 | a wasted pizza part = 850 at the close; after the price changes to 900 the closed day still reads 850 and today's wasted part reads 900 |
| **MINOR E** 16 item 1 named PUR-1 / RCP-1 numbers and said "nothing in this file changes" if they land first | reworded: POS-5 must be applied before any later-numbered migration; if one lands on main first, POS-5 is renumbered above main's highest at merge time (node-pg-migrate checks the order; never `--check-order false`; never edit an applied migration) | 16 item 1 | — (text) |
| **MINOR F** `pos5_set_values` read values with `'([A-Za-z0-9_.]+)'` (a value with `-`, a space or a quote silently dropped) | values parsed with `'((?:[^']\|'')*)'` and un-doubled; the helper raises unless `pg_get_constraintdef` is exactly the re-rendered `CHECK ((col = ANY (ARRAY['A'::text, …])))` of the parsed list ("… is not a plain list of values; refused: …"); Up and Down copies identical | 2.2 part 0 and Down | `FAKE-Y`, `O'X` and `PUR-1 ORDER` kept by Up and by Down (definitions compared in full); three unexpected shapes refused with the migration rolled back |
| **nit (Master)** card / JazzCash paid out in cash | INFO `pos.refund_cash_payout` to the Owners (new Owner-only code `pos.refund.cash_alert`; not the actor), entity `POS_REFUND` (added to the three platform lists), allow-listed facts in-app only, no amount on the lock screen (the existing rule) | 1.2, 2.2 parts 14 and Down, 2.4, 4.1, 4.2, 11, 12, 15.2, 16, 17 O-28 | the three lists carry `POS_REFUND` beside every earlier value; the event itself: 15.2 (API) |
| **nit (Master)** rider-debt receiver | `pos_check_money_actor(NEW.received_by)` first in the debt-payment guard | 2.1, 2.2 part 9h, 3.21 | a STATION and a KITCHEN receiver refused; a cashier accepted |
| **nit (Master)** STATION / KITCHEN opening a shift | `pos_shift_pos5_open_guard` (BEFORE INSERT on POS-3's `pos_shift`, created by this migration, dropped by Down; POS-3's guard already refused a STATION and fires first) | 2.1, 2.2 (after `pos_shift_pos5_guard`) and Down, 3.21 | KITCHEN refused (runtime and owner), STATION refused by POS-3's message; Down / Up identical |
| **nit (Master)** "Seen by the kitchen" in R3 | new statement **R3_cancellation_lines** with `CASE WHEN cl.seen_at <= t.at …` for `seen_by` / `seen_at` (stage, spare and line also there) | 9.2, 9.3 | a "Seen" on day 2 leaves day 1's report unchanged |
| **Master addition (RCP-1 re-check)** a take-back of Ready (READY → NEW) after part of the line became a spare, or of a Ready that came from a spare, lets the stock book drift (3 made, 1 cancelled to a spare, the take-back reverses 3, the next Ready deducts 2) | POS-5's re-created `pos_guard_order_line` refuses READY → NEW when a `pos_spare` exists for a cancellation line of the line, or a `pos_spare_use` names (line, current `ready_seq`) ("A Ready is not taken back once its food became a spare or came from one"); POS-2's recall route answers `409 READY_TAKEBACK_SPARE_EXISTS` (`line_ids`) first; the KDS card's `takeback_allowed` hides the button; Down restores POS-2's text (unchanged) | 2.1, 2.2 (order-line guard), 5.3, 6.12, 15.2, 16 item 5 | both refusals and the allowed control (an ordinary Ready taken back and made Ready again); Down / Up identical |

### 19.1 Re-check of c411950 (PASS WITH NOTES) — applied

| Note | Applied |
|---|---|
| Docs reconciliation after the merge of main (D-1 … D-5) | Plan: one row each for R-73 … R-76 (R-73 = main's + this contract's link; R-74 = the spare wording; R-76 = main's with "department split and date range: later (pos-5-contract.md 1.2)"); one B.10 intro paragraph (with PKQ-71 and PKQ-80 open); the POS-5 "Answered 2026-12-13" table without the "not relayed" PKQ-10 / PKQ-11 rows, pointing to "Answered 2026-12-13, visual direction and order of work"; one pair of struck PKQ-10 / PKQ-11 rows; one D-section row 6; the POS-5 section's stale lines (wastage record, R-88 reversal, negative payments / void, wastage quantities) reworded to spares and refund documents. MODULE-BOUNDARIES: one "Open decisions" bullet. OWNER-QUESTIONS: one intro paragraph; main's PKQ-10 / PKQ-11 rows carry this contract's DEFAULT clauses, the duplicates removed; PKQ-71 reworded (discount, cancellation or delivery-charge decrease) and recorded as asked 2026-12-13, not answered, OPEN with the DEFAULT in force; new open **PKQ-80**. Requirements: the POS-5 section retitled "Owner answers 2026-12-13, POS-5 open points (question form)" without the duplicate rows; the status line names both 2026-12-13 sections; POS-31 records the PKQ-68 / PKQ-69 change |
| D-6 contract §0 | PKQ-10 and PKQ-11 quote the form's options (main's record); the paragraph under the table names where each form is recorded; PKQ-71 / PKQ-80 open |
| Note 2: a cancellation of an order out with a rider | R3_cancellations `LEFT JOIN pos_rider_handover h ON h.cancellation_id = c.id` → `rider_id`, `amount_due`; shown "cancelled while out with <rider>, slip Rs X" (9.1 `with_rider`, 9.2); partial index for the join; re-tested (2.6) |
| Note 3: refund window after midnight | 5.4 and O-26: the payment-date check uses the calendar date, so in a day still open after midnight the window is one day stricter — kept |
| Note 4 | O-25 names `pos.refund.cash_alert`; the header states that POS-4 is on main (06be95f) and main was merged at 93afc9b; 1.2 lists sales by department and date-range reports as later (plan R-76) |

---

## 20. Integration notes and Master-agreed additions

Integration of `feat/pos-5-be` (65fd607) and `feat/pos-5-fe` (250060c) into `feat/pos-5` (main 06be95f already contained). Both branches were cut from 84e3f58; they merged without a conflict (the four docs both touched carried the same text; d277ada's later doc changes kept). Every frontend call was compared with the real answers (route, body, answer keys; a running server, 20.6). The Master agreed four additions to close contract gaps; each is built on both sides and supersedes the text it names.

### 20.1 (a) Payment parts name their id and what was refunded from them

`BillPayment` (every `Bill`: `GET /api/pos/orders/:id/bill`, `GET /api/pos/bills/:id`, the pay / Pay & Send / approve-credit answers, the reprint, the `bill` of `409 ORDER_ALREADY_PAID`) gains **`id: string`** (the `pos_payment` id, the value of `RefundInput.parts[].payment_id`) and **`refunded: Money`** (Σ `pos_refund_part.amount` of that part, `"0.00"` when none; index `pos_refund_part_payment_idx`). The refund dialog shows "Left Rs …" = amount − refunded per part and never proposes more; the dialog's guard "the server did not name its payment parts" is removed. Without `customer.view` only `customer` is left out (MINOR-3 unchanged). Gap reported by the frontend: no 6.2 shape carried a payment part's id.

### 20.2 (b) `PosOrder.unpaid_bill_printed`

`PosOrder` gains **`unpaid_bill_printed: { printed_at: string; total: Money } | null`** — the newest `pos_unpaid_print` of the order (any state; `null` when never printed), so the amber banner "Unpaid bill printed hh:mm for Rs X — the customer may have this bill" shows as soon as the discount or cancel dialog opens (and the confirmation is asked before sending), not only after a print made on the same screen. The dialogs (discount, cancel, POS-4 charge decrease) use the newer of the order's print and the one the screen made. The cancel dialog now also shows the banner and asks the confirmation for an order out with a rider (the server always required the ack there, 5.3 N-1).

**Live row: REST only.** Measured with `jsonbTextBytes` (the database's `octet_length(fields::text)` rule) on the 15.2 worst-case POS_ORDER row (40-character table and counter names, a 60-character customer name in 2-byte Urdu, the longest states, `live_version`): **914 bytes today; 1 012 bytes** with `"unpaid_bill_printed": { "printed_at": <27 chars>, "total": "999999999999.99" }`, i.e. 12 bytes under the 1 024-byte CHECK. Names may legally use 3- and 4-byte characters (emoji, CJK), which already push that worst case past 1 024 without the new field, and a row over the limit makes the whole order transaction fail; so the field is **not** added to POS_ORDER (`order-live.ts` unchanged; `live-data-events-contract.md` unchanged). The order detail re-reads the order on every newer live row (POS-2), so the field arrives with it. Pre-existing risk noted for the Master: the POS_ORDER worst case with 3-byte names exceeds 1 024 bytes (not caused by POS-5).

### 20.3 (c) `CancelInput.food_came_back`

`CancelInput` gains **`food_came_back?: boolean`**, and so does `RefundInput.cancel` (the same cancellation, written with a refund; Master decision at integration: one rule for every cancellation path). Under the order lock (`cancel-write.ts` `planCancellation`):

- **Required** when any cancelled line is at stage **AFTER_DONE** or the order's hand-over is **OUT** with a rider: missing → `400 VALIDATION_ERROR` (path `food_came_back`). **Refused** (`400 VALIDATION_ERROR`) for every other stage.
- `true` → the made food is a spare (5.3, as before: AFTER_DONE lines, and AFTER_READY ones, in the OPEN day); `false` → **no spare** (the food stayed with the customer or the rider). Replaces 5.3's "default yes" and the backend's spare-by-default after Done.
- The normalised spec keeps the answer: a request's `action` carries it, its `summary` ends "· food came back" / "· food did not come back", the approval writes from it (M-1 unchanged; `pos_cancellation_matches` ignores the key).
- **Approval after Done:** marking an order Done (all lines already Ready) does not change the fingerprint (7.3), so a CANCEL (or REFUND with `cancel`) request asked before Done can reach the approver without an answer that is now needed. The approval then answers **`409 CANCEL_CHANGED`** ("The order was handed over since this was asked: reject it and ask again (did the food come back?)", `amount`, `figures`) and the request **stays PENDING** — the approver rejects it and the cashier asks again (the guard allows STALE only on a changed fingerprint, so STALE is not used). An answer present on a request whose stage no longer needs it is ignored at approval.
- Screens: the cancel dialog and the refund dialog's "Items returned" ask **"Did the food come back to the counter?"** — "Yes — keep it as a spare" / "No — it stayed with the customer / rider", nothing preselected, required ("Say whether the food came back.") — only after Done or with a rider out.
- No database change: `pos_spare`'s guard already accepts AFTER_DONE spares and never requires one.

### 20.4 (d) `takeback_allowed` on the kitchen card

The KDS line (`KdsTicket.lines[]`, the KDS_TICKET live row and `GET /api/kds/board` / `GET /api/kds/tickets/:id`) carries **`takeback_allowed: boolean`** = the line is READY **and** no `pos_spare` exists for a cancellation line of it **and** its current Ready did not come from a spare (`pos_spare_use` for (line, `ready_seq`)) — the same test as the recall refusal. The backend already sent it (`order-sql.ts` CARD_SELECT, strict `kdsLine`); the department screen now follows it instead of its own guess (`from_spare` or a Ready line with a cancelled quantity — which was wrong for a line cancelled before Ready and Ready later): a Ready line is tappable back, and the ticket's Undo shown, only when every Ready line has `takeback_allowed`; non-Ready lines never block Undo. A Ready set optimistically by the screen counts as allowed until the server's card replaces it. The server refusal `409 READY_TAKEBACK_SPARE_EXISTS` stays.

### 20.5 Other integration fixes

| Found | Side fixed |
|---|---|
| `RefundPartOut.customer` and `RefundReceipt.credit` are left out without `customer.view`; the frontend typed them as always present | frontend types made optional (the screens already tested for absence) |
| A whole cancellation closes the order (Done, `order_done: true`); the department screen dropped every card of a Done order, so the CANCELLED card vanished at once instead of waiting for "Seen" (5.3, 6.8; the server's board kept it in `open`). Found in the end-to-end walk | frontend (`board-store.ts`): a Done order's card stays while it has an unseen cancellation (`cancel_alert`); its Seen state removes it; tests added |
| `notifications-p1a` migration proof ~11 s of its 15 s default timeout on a loaded machine | that test's timeout raised to 180 s (as on other branches) |

### 20.6 Evidence

Backend: `pos-approvals-postgres.test.ts` covers 20.1 – 20.4 (payment ids and refunded after a refund; the order's print; `food_came_back` missing / true / false / refused before Done, carried by a request, the approval after Done answering `CANCEL_CHANGED` with the request PENDING; `takeback_allowed` true for a plain Ready, false after a cancel into a spare and for a Ready from a spare). Frontend: dialogs, refund parts and kitchen-screen tests updated and added. End-to-end (Playwright, the built app on a fresh database as the runtime role, Owner from `create-owner.ts`): the scenario list and screenshots are in the integration report; a key-by-key check of every POS-5 read and write the walk did not use (refund list / detail / slip, write-off list, rider debt and its receipt, spares list, approval list, withdraw, discount removal, spare waste) found no mismatch.

---

## 21. Build review fixes

Independent QA of the integrated build: FAIL (1 MAJOR); Security / Review: PASS WITH NOTES. Every finding below is fixed on `feat/pos-5` with tests; the Master's decisions are applied as given. No database migration changed (2.2 is unchanged).

### 21.1 F4 (MAJOR, pre-existing on main) — Send and Done deadlock in the live-data writer (platform fix found during POS-5 QA)

**Cause (from the PostgreSQL deadlock reports).** The live writer (`appendPosChanges`, one statement) draws `data_change_cursor` and then bumps `live_version` of the order and its tickets. A row the transaction already wrote (Done updates `pos_order` before publishing; Send inserted it) makes PostgreSQL re-check that row's foreign keys on the bump, at the end of the writer statement — i.e. **after** the cursor row is held — taking `KEY SHARE` on the parents, among them the **business day** (`pos_order_day`). A **dine-in Send** locked the OPEN day `FOR UPDATE` (a takeaway draws its token with an `UPDATE`, which is `FOR NO KEY UPDATE`), and `FOR UPDATE` conflicts with `KEY SHARE`: Done held the cursor and waited for the day; Send held the day and waited for the cursor → `40P01` → 500. The day close also locked the day `FOR UPDATE` before publishing its spares (same cycle with any concurrent writer).

**Fix (one lock order: parents before the cursor, and no lock on a parent that blocks `KEY SHARE`).**

- The dine-in Send (`order-write.ts` `pos2-lock-day`) and the day close (`pg-pos-order-repository.ts` `pos2-lock-day-by-id`) take the day row **`FOR NO KEY UPDATE`**. That still serialises them with every other day writer (token draw, close, start) exactly as before, but no longer blocks another transaction's foreign-key check. The cursor stays the last lock of every POS transaction (2.4 unchanged otherwise).
- **Bounded retry at the transaction runner** (`inventory/persistence/transaction.ts` `withRetriedTransaction`): a transaction PostgreSQL aborts with `40P01` (deadlock) or `40001` (serialization failure) is rolled back whole and run again from its first statement, at most **3 retries** after the first attempt, with a 5 – 25 ms × attempt random pause; any other error, and the last failure, are thrown unchanged. Safe because the abort keeps nothing of the attempt (the record-lock state is cleared too) and the POS write routes are idempotent by `Idempotency-Key` (a replay finds a stored answer only if an attempt committed).
- **Where the retry applies:** every transaction opened in `backend/src/pos/persistence/` (POS-1 menu writes, orders / Send / add items / Ready / take back / Done, payments, Pay & Send, shifts, customers and credit, riders, hand-overs, receipts, write-offs, debt payments, discounts, cancellations, refunds, approvals, spares, unpaid prints, bill settings, day start and close). **Not** inside a shared transaction (imports, the lock-screen Approve): the outer runner owns it — the lock-screen action already retries its whole transaction on `40P01` / `40001` (`notifications/application/push-actions.ts`), and `recordAction` has its own retry. Inventory, identity and notification repositories keep the plain `withTransaction` (no change there).
- Residual known: the POS-4 trigger of `pos_day_riders_carry` (a close with riders out) reads the day `FOR UPDATE` inside the close; a concurrent writer can still meet it, and the retry covers that rare case without a migration change.

**Evidence.** `tests/integration/pos-concurrency-postgres.test.ts`: 6 parallel clients, 100 orders a round (10 % dine-in), Send and Done at once, three rounds per run, asserting 0 failures — before the fix 13 of 100 requests answered 500 in the first round; after it, 6 runs (1 800 orders) with 0 failures and no deadlock in the server log. With only the retry (the old `FOR UPDATE` put back for one run) the test also passed: 39 deadlocks were all retried successfully. `tests/unit/transaction-retry.test.ts`: retried on `40P01` / `40001`, bounded, other errors not retried.

### 21.2 QA F1 (MAJOR) and Security MINOR-4 — live rows never exceed 1 KB, never fail the write

`data_change.fields` is at most 1 024 bytes (CHECK `data_change_fields_check`); a row over it failed the whole action with 500. Both builders now degrade like POS_RIDER (19.2) — measured with `jsonbTextBytes` + 40 bytes for the writer's `live_version` — and never fail for size (`pos/domain/order-live.ts`):

- **KDS_SPARE** (`kdsSpareFields`): over the limit → `close_reason` null; still over → `closed_by_name` null; still over → `item_name` / `size_name` shortened to 40 / 12 characters ("…"), then 12 / 4; every step sets **`names_omitted: true`**. The HTTP answers (`waste`, `use`, the spares list, the day report) keep every text; only the live row is shortened. The department screen keeps the names of a spare it already lists (they never change) and reads the board (spares included) for a new OPEN spare that came shortened (`use-kds-board.ts`). Repro of QA F1 (120-character Urdu item, 40-character Urdu size, a Manager with a 100-character Urdu name, a 200-character Urdu reason): Mark wasted, Use spare and the day close with three long OPEN spares by that Manager all answer 200 (500 before the fix).
- **POS_ORDER** (`posOrderFields`): over the limit → `customer_name`, `table_name` and `counter_name` null with **`names_omitted: true`** (`counter_name` is nullable in the strict schema only together with the flag). The board keeps the names it holds and reads the order (`GET /api/pos/orders/:id`); an order it did not know is listed when that read answers (`use-board.ts`); the order detail already reads the order on every newer row.
- Unit tests (`pos5-live-size.test.ts`) build both rows from the schema maxima (item 120, size 40, display name 100, reason 200, customer 60, table 40, counter 40 characters) in 3-byte and in 4-byte characters and assert ≤ 1 024 bytes with `live_version`; a row that fits is unchanged and has no flag. `live-data-events-contract.md` gains the flag for POS_ORDER and the KDS_SPARE row.

### 21.3 QA F2 = Security MINOR-1 — notification payloads always fit 2 048 bytes

A notification payload over 2 048 bytes (`octet_length(payload::text)`, CHECK on `notification`) was refused by the database, so the worker never delivered the event (approval NEED of a request with many long lines and a long Urdu reason; `pos.refund_cash_payout` the same way). `notifications/domain/templates.ts` now measures the payload as the database does (`payloadBytes`: jsonb text) and fits it (`fitPayload`) by clipping texts **by bytes**, whole characters, ending "…", each only as much as still needed:

- approval NEED (`pos.discount|cancel|refund_approval_needed`): **`summary` first, then `reason`**; only for texts beyond the database's limits (the facts schema allows names of 120 characters) then `requested_by_name`, `counter_name`, `table_name`;
- `pos.refund_cash_payout`: **`reason`**; beyond the database's limits then the names and the parts' method names.

The full summary and reason stay on the request (the approval screen reads them). Unit test `pos5-notification-size.test.ts`: every fact at its schema maximum in 3-byte characters → ≤ 2 048 bytes; with realistic names only the summary (NEED) or only the reason (cash payout) is shortened; a payload that fits is unchanged. Integration: a Cashier's cancel request of 17 lines of a 120-character Urdu item with a 200-character Urdu reason by a 100-character Urdu name reaches every approver (no notification before the fix).

### 21.4 QA F3 — a request too big to store answers 400, not 500

`pos_approval_request.action` (the normalised body) is at most 4 096 bytes (CHECK, jsonb text); a request over it (e.g. a refund of a cash part with 44+ cancelled lines and a long Urdu reason) answered 500. `insertApprovalRequest` now measures the action (the database's jsonb-text rule) **before the insert** (and before the APPROVAL number is drawn) and refuses with **`400 VALIDATION_ERROR`**, one issue `{ path: ["lines"] }` (cancel) or `["cancel", "lines"]` (a refund with a cancellation; `["parts"]` otherwise), message **"Too many items in one request — split it"**; nothing is written. The check is on the action rather than the raw body because normalisation can shrink it (lines covering everything become scope ORDER). A direct action (the caller holds the approve code) stores no action and is not limited. Integration: a Cashier's cancel request of 10 of 20 on 50 lines with a 200-character reason in 3-byte characters → 400 (`lines`), the same with 1 of each line (4 073 bytes) → 202; a Cashier's refund request of a cash part and 49 cancelled lines with a 200-character reason → 400 (`cancel.lines`; 500 before the fix).

### 21.5 Security MINOR-2 — removing a discount follows the order's state

`POST /api/pos/discounts/:id/remove` now refuses, after the order lock and in the same order as giving a discount: paid → `409 ORDER_ALREADY_PAID`; **cancelled whole → `409 ORDER_CANCELLED`**; any hand-over → `409 ALREADY_HANDED_OVER`; **a PENDING POS-3 credit request → `409 CREDIT_APPROVAL_PENDING`** (`credit_request`; removing the discount would change the bill the approver is looking at); a PENDING approval request → `409 APPROVAL_PENDING`. 6.4.1 and the 2.4 row are amended. Integration test in `pos5-review-fixes-postgres.test.ts` (the discount stays ACTIVE).

### 21.6 Security MINOR-3 (Master decision: reduce) — the waiting request outside its requester and approvers

`PosOrder.approval_request` and the `approval_request` in the details of **`409 APPROVAL_PENDING`** (every route that answers it: discount, cancel, refund, pay later, Pay & Send, add items, hand-over, delivery-charge change, unpaid print, decisions) are shown in full only to the **requester** and to holders of the **kind's approve code**; anyone else — another cashier holding only the request code included — gets **`{ id, request_number, kind, status, requested_by_name, created_at }`** (no amount, action, reason, summary or figures). Before, any holder of the kind's request code saw the whole request. Built in `credit-view.ts` (`seesApproval`, `viewApprovalRequest`; `withCreditView` now also narrows APPROVAL_PENDING and wraps the hand-over route); the requester is told from others through a side table kept beside each public request object (`pos5-sql.ts` `requesterOf`), so no user id goes out in an answer. 6.2 and 7.4 are amended. Frontend: `ApprovalRequestRef` gains `requested_by_name` and `created_at`; the waiting panel shows "Asked by Bilal at 14:05" for a reduced request (no Withdraw; Pay stays blocked). Tests: integration (order read by the requester, another Cashier and a Manager; 409 APPROVAL_PENDING on discount and pay later) and the waiting panel.

### 21.7 Security nits applied

- **CSV formula check** (`report-csv.ts` rule 1): the check looks at the **first visible character** — leading LRM, RLM, ZWNJ and ZWJ (U+200E, U+200F, U+200C, U+200D) are skipped, so `"\u200F=SUM(A1)"` is written `'\u200F=SUM(A1)`; a text starting with an invisible mark and a letter is unchanged. Unit test in `pos5-report.test.ts`.
- **Unpaid-bill print** (6.15): refused on an order **written off** with its rider (`409 ORDER_WRITTEN_OFF`), as it already was on one cancelled whole (`409 ORDER_CANCELLED`). Integration assertions in `pos-approvals-postgres.test.ts` (write-off test).
- The other nits of the review stay as notes (no change).

### 21.8 QA MINOR (stale in the UI) and the 15.2 doc nit

- **"Mark stale".** The decision panel already detected a changed order (`now.stale`) but only offered Reject, so the request ended REJECTED, not STALE as 7.3 says. The decision route now takes **`decision: 'MARK_STALE'`** (same permission and own-request rule as APPROVE / REJECT; the locks of a REJECT: order → request): the fingerprint read after the order lock differs from `basis` → the request becomes **STALE** (decided by the approver; audit APPROVAL_REQUEST / STALE with `marked: true`; the resolve event with outcome STALE; the POS_ORDER row) and the route answers `200 { approval_request, order }`; the order is as it was asked (e.g. a Ready taken back) → **`409 APPROVAL_NOT_STALE`** and the request stays PENDING — "Mark stale" never approves. The database guard already refuses STALE on an unchanged fingerprint. The panel shows **"Mark stale"** in place of Approve when the order changed (Reject stays), "Closed: the order changed. The cashier asks again with the new figures." after it, and reads the request again on `APPROVAL_NOT_STALE`. Tests: integration (`pos5-review-fixes-postgres.test.ts`: 409 on an unchanged order, STALE after items were added, ALREADY_DECIDED after, 403 for a Cashier) and `PosApprovals.test.tsx`.
- **15.2 doc nit:** a STATION refused on a POS-5 route answers `403 STATION_NOT_ALLOWED` (the code the guard sends); `STATION_ACCESS_REFUSED` is the name of the audit event it writes, unchanged.

### 21.9 Merge with main 8c8dacc (RCP-1, PUR-1) and the migration renumbered

main (RCP-1 `202612160030`, PUR-1 `202612170010`) was merged into `feat/pos-5` (normal merge, both sides kept, main's first; CURRENT-HANDOFF / HANDOFF-ARCHIVE are main's). Conflicts resolved by keeping both: runtime grants (RCP-1, PUR-1, then POS-5), the permission catalog / requires and its tests (counts: 84 grantable codes, 75 with requirements, 7 Owner-only: data.import, location.deactivate, pos.refund.cash_alert, pos.writeoff.alert, recipe.approve, supplier.deactivate, users.manage), notification templates / allow-list / outcomes / lock-screen texts / action routes, outbox entity types, live topics and visibility (`KDS_SPARE` beside `PURCHASER_PO` / `PURCHASER_PURCHASE`), record-lock types, app / server wiring, the sidebar badge (main's `badgeNoun`; Approvals gets `waiting`), the notification page and row (recipe review and POS approval panels both), frontend fixtures, live topics and the owner-question docs.

The migration is renumbered **`202612180010_pos_discounts_cancels_refunds.sql`** (above main's highest; SQL text unchanged and still identical to 2.2); every reference is updated (2.2 header, 2.3 / runtime-grants comment, 16 item 1, `pre-update-check.sql`, the permission catalog comment, the tests' migration-name lists). Its shared-list helper (`pg_temp.pos5_set_values`) already works relative to the current definition, so RCP-1's `RECIPE_CHANGE`, PUR-1's `PURCHASE_ORDER`, `PURCHASER_PURCHASE`, `PURCHASER_PO` and the `PURCHASER` role stay. POS-5 adds no role list, so PUR-1's rule "every role list with CASHIER allows PURCHASER" still holds. New `pos5-migration-postgres.test.ts`: on a schema with every migration POS-5 is the newest; its Down removes only POS-5's values (outbox / notification / notification_action / data_change lists keep RCP-1's and PUR-1's, the role list is unchanged, PURCHASER keeps its 4 codes, no POS-5 code left); Up → Down → Up gives the same schema fingerprint (functions, constraints, triggers, indexes, columns, role permissions) each time. `docs/reference` regenerated on a fresh database (`db:reference --check` up to date).

### 21.10 Merge with main 9d4cfcf (PUR-2) and the migration renumbered again

main (PUR-2, `202612190010_purchaser_pur2.sql`, numbered above POS-5's `202612180010`) was merged into `feat/pos-5` (normal merge, both sides kept, main's first; CURRENT-HANDOFF / HANDOFF-ARCHIVE are main's). Conflicts resolved by keeping both: runtime grants (PUR-2, then POS-5), the permission requires map and Cashier starting codes (PUR-2's `purchaser.advance.drawer` in catalog order, then the three POS-5 request codes), notification templates and allow-list, outbox entity types (`PURCHASER_ACCOUNT` then the POS-5 types), live topics / visibility / record-lock types (`PURCHASER_ACCOUNT`, `PURCHASER_MATCH`, `KDS_SPARE`), server wiring (PUR-2's purchaser money repository; POS-5's approval repository), the tests' migration-name lists, OWNER-QUESTIONS and the plan (PKQ-15, PKQ-16, PKQ-83 answered; PKQ-66 to PKQ-70 answered; PKQ-02, PKQ-71, PKQ-80 open). Counts: 99 codes, 92 grantable, 81 with requirements, 7 Owner-only.

The migration is renumbered **`202612200010_pos_discounts_cancels_refunds.sql`** (above main's highest; SQL text unchanged and still identical to 2.2); every reference is updated (2.2 header, 2.3 / runtime-grants comment, 16 item 1, `pre-update-check.sql`, the permission catalog comment, the tests' migration-name lists). PUR-2's migration file is not edited (its comment still names the expected number `202612180010`). The shared-list helper `pg_temp.pos5_set_values` works relative to the current definition, so PUR-2's `PURCHASER_ACCOUNT` (outbox / notification / notification_action) and `PURCHASER_ACCOUNT`, `PURCHASER_MATCH` (data_change) stay; the two slices touch different data_change constraints (`data_change_user_scope` PUR-2, `data_change_department_scope` POS-5). `pos5-migration-postgres.test.ts` now also checks PUR-2's values are kept by POS-5's Down (PURCHASER role: 6 codes after Down); `purchaser-pur2-db-postgres.test.ts` applies PUR-2 alone (`up 1`) and, after the "already up" check at the head, rolls later slices back to PUR-2 first so each Down there is of PUR-2 itself.
