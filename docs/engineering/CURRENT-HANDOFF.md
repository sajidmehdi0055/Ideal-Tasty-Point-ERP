# Current Handoff — POS-2 orders, department tickets, kitchen screens, STATION login — fast-forwarded to main 5d4ba6b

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

## Previous handoff — POS-1 menu, departments, POS counters, tables (setup) — fast-forwarded to main 5d2483b, NOT pushed at merge time

Date: 2026-12-11. Branch `feat/pos-1` (contract d672208, backend + frontend built in parallel, merged 056abb5, review fixes 20d5c30..9b0b0cc). Authority: owner-approved plan v0.2 (POS-1). Merge under AGENTS.md by the Master.

## What

- Migration `202612120010_pos_menu_setup.sql` (14 tables, guards, append-only audit and price history, menu version); permissions `menu.view`, `menu.manage`, `menu.price`, `pos.setup`. **Upgrade:** run the migration and re-run `runtime-grants.sql` (owner approval needed for `erp_local`).
- API `/api/pos/menu` (whole selling menu, ETag / 304, in-memory copy per version) and setup routes; live `MENU` event.
- Screens `/pos-setup/*`: Menu, item / deal forms, Add-ons, Prices (with history), Departments, Counters, Tables, Preview. Menu import (POS-1b) not built: waits for the owner's export file (PKQ-02).

## Verification

Backend 60 files / 1396 tests; frontend 82 files / 979 tests; db:reference up to date. Speed: GET /api/pos/menu p95 38-45 ms built, 15 ms from memory, 3.5 ms 304 (400 items / 1000 sizes); live update 0.26-0.33 s.

## Independent review

- QA PASS WITH NOTES and Security PASS WITH NOTES on 056abb5 → fixed → combined QA + Security re-check **PASS WITH NOTES** on 5d2483b.
- Open MINOR follow-ups (next POS slice): ZWNJ/ZWJ/LRM/RLM at name ends make look-alike duplicates (strip at ends, ignore in the uniqueness key); refuse U+2028/2029, U+2060-2064 and Hangul fillers; give the menu speed test its own longer timeout (flaky under load); friendlier wording for the refused-character message.

## In progress / next

1. POS-2 (orders, kitchen screens, STATION login): contract on `feat/pos-2` (Security design review PASS WITH NOTES); backend building; POS screen and kitchen screen built, waiting for the backend.
2. Open owner questions: see OWNER-QUESTIONS.md; owner acceptance of plain HTTP (before installation). The station-login risk was accepted 2026-12-11 ("Haan, qubool hai"; ADR-0023 update (2)); the POS-2 merge still needs QA and Security / Review on its final commit.
   - Answered 2026-12-11 on `docs/pos-answers-4` (docs only): at 13:55 PKQ-06 (cashier closes his own shift seeing the figures, R-51), PKQ-07 (no tax now, later, R-45), PKQ-08 (credit only to allowed customers within their limit, R-47) and the station-login risk; at about 14:10 PKQ-32 (over-limit credit with Owner / Manager approval by notification), PKQ-33 (Owner and Manager set credit and limits), PKQ-34 (credit collection at the POS; old balances entered once before the trial).
3. GitHub: the owner allowed pushes on 2026-12-10; push main after each merge.

---

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
