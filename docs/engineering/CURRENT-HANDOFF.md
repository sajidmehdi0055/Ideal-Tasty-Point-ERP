# Current Handoff — POS-3 bill, payments, Pay & Send, shifts, customer credit — fast-forwarded to main 30053c6

Date: 2026-12-11 to 2026-12-12. Branch `feat/pos-3` (contract c63c959 → revision 2 cda4850 after the Security design review; ADR-0014 update with the owner's approval of approval phones for credit approvers; backend and frontend built in parallel; integrated d7822f8; review fixes c8ef6b8..30053c6). Authority: owner-approved plan v0.2 and owner answers PKQ-05, 06, 07, 08, 27, 32 to 38. Merge under AGENTS.md by the Master.

## What

- Migrations `202612140005_pos_name_key_spaces` and `202612140010_pos_bills_payments_shifts`. **Upgrade:** close the business day first (the pre-check warns), run the migrations, re-run `runtime-grants.sql`. Owner approval needed for `erp_local`.
- Pay & Send (one button: payment + kitchen), pay later, split payments (cash, card, online such as JazzCash, credit), change due, paid bill never changes, receipts / token slip / collection receipt / shift report at 80 mm.
- Shifts: float, cash in / out with reason, cashier closes own shift seeing the figures, a difference needs a reason (also in the database), Manager review (not the cashier or the closer). Day close lists every blocker.
- Customer credit: credit-allowed customers with a limit (Owner / Manager), opening balance once, over-limit approval by notification (no lock-screen approve for money), stale approval refused, collections at the POS, advance when a customer pays more. Tax setting built and off.

## Verification

Backend 73 files / 1573 tests; frontend 98 files / 1155 tests; db:reference up to date. Speed (1500 orders, 2000 customers): Pay → paid panel p95 134 ms; Pay → ticket on screen 155 ms; approve → paid on cashier 54 ms; Pay & Send API p95 12.8 ms.

## Independent review

- Security design review PASS WITH NOTES (twice). QA PASS WITH NOTES and Security PASS WITH NOTES on d7822f8 → fixes → combined re-check **PASS** on 30053c6.
- Notes for later: focus after paying lands on the page body (accessibility); Billing page length count vs server for emoji at the limit; POS-setup item "Switch off" has no confirm.

## In progress / next

1. POS-4 (rider hand-over, outstanding, payment at any POS): plan and owner questions next.
2. Open owner questions: see OWNER-QUESTIONS.md; owner acceptance of plain HTTP (before installation).
3. Push main to GitHub after each merge (owner allowed, 2026-12-10).

---

## Previous handoff — POS-2 orders, department tickets, kitchen screens, STATION login — fast-forwarded to main 5d4ba6b

Date: 2026-12-11 / 2026-12-12. Branch `feat/pos-2` (contract 818c817 → 386c15a after the Security design review; backend, POS screen and kitchen screen built in parallel; integrated 79d652d; review fixes 47b7dd7..381c74c; main merged 5d4ba6b, docs only). Authority: owner-approved plan v0.2, ADR-0023 (+ updates 2026-12-11; station-login risk accepted by the owner 2026-12-11). Merge under AGENTS.md by the Master.

## What

- Migrations `202612130005_pos_name_key_function`, `202612130010_pos_orders_kds`, `202612130020_pos_name_key_unique`. Roles CASHIER and STATION; session class STATION_SCREEN (no automatic logout). **Upgrade:** run the migrations and re-run `runtime-grants.sql`; `update.ps1` runs `backend/scripts/pre-update-check.sql` first (look-alike names). Owner approval needed for `erp_local`.
- POS counter (`/pos`): cart, sizes / add-ons / deals, takeaway / dine-in (table, no token) / delivery, Send with Idempotency-Key, order board, hand-over with confirmation, business day start / close (Cashier allowed). Kitchen screens: STATION app per department, `/kds` for Owner / Manager; live KDS_TICKET / POS_ORDER.
- No payment yet (POS-3).

## Verification

Backend 68 files / 1501 tests; frontend 92 files / 1083 tests; db:reference up to date. Speed (real app, 1500 orders, 200+ open tickets): send → ticket on screen p95 50 ms; create p95 37 ms; Ready p95 32 ms; POS_ORDER live p95 46 ms.

## Independent review

- Security design review of the contract: PASS WITH NOTES (twice). QA PASS WITH NOTES and Security PASS WITH NOTES on 79d652d → fixes → combined re-check **PASS WITH NOTES** on 381c74c.
- Open MINOR follow-ups (POS-3 build): other format / space characters (NBSP, double space, U+FFF9, U+3000) still make look-alike names; existing names with U+2800 not detected by the key; emoji with U+FE0F refused in order instructions (strip instead) and the error text shows a double full stop and the code; a look-alike added during the update backup window can stop update.ps1 (document recovery in LOCAL-SERVER.md); Users "Last login" cut off at 1366.

## In progress / next

1. POS-3 (bill, payments, Pay & Send, shifts, customer credit): contract c63c959 on `feat/pos-3`; Security design review PASS WITH NOTES (M-1 stale approval, M-2 no lock-screen money approval); owner answers on its open points recorded next.
2. Open owner questions: see OWNER-QUESTIONS.md; owner acceptance of plain HTTP (before installation).
3. Push main to GitHub after each merge (owner allowed, 2026-12-10).

---

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
