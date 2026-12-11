# Current Handoff — POS-1 menu, departments, POS counters, tables (setup) — fast-forwarded to main 5d2483b, NOT pushed at merge time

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

## Previous handoff — POS / Kitchen screen / Purchaser plan approved, owner answers recorded, ADR-0023, answers of 2026-12-11 — fast-forwarded to main 1dbea34, NOT pushed

Date: 2026-12-10 / 2026-12-11. Branches `docs/pos-answers-2` (main 9378761) and `docs/pos-answers-3` (main 1dbea34: PKQ-05, 12 to 14, 27 to 31; ADR-0023 update: station screens never log out on their own) (docs only). Authority: owner approval "Paln k mtabiq Kam shoro kr do agr Kuch pochna Howa to poch lena" and his form answers of 2026-12-10 (PKQ-01, 03, 04, 18 to 25, WiFi), quoted exactly in the plan B.10. Merge under AGENTS.md by the Master.

## What

- [pos-kds-purchaser-plan.md](pos-kds-purchaser-plan.md) v0.2 approved: slices POS-1..5, RCP-1 (menu recipes for all items), PRD-0 (Upper Kitchen batch entry), POS-6 (stock from sales on department Ready, per-department stock locations), PUR-1/2 (Purchaser sees stock and prices of his assigned POs).
- [ADR-0023](../decisions/ADR-0023-department-screen-login-and-session.md): `STATION` role for department screens, all-day session; ADR-0005 / ADR-0014 narrowed for that role only. ADR-0020 D-05 and ADR-0022 updates. MODULE-BOUNDARIES: POS and Purchaser approved, Inventory partly.

## Independent review

- Docs review: PASS WITH NOTES on e635616 → fixed f6a81a8 → FAIL (owner words vs recommendation) → fixed 5aebf0d → PASS WITH NOTES → notes fixed by the Master in 9378761. Answers 2026-12-11: PASS WITH NOTES on 21660a5 → notes fixed in 1dbea34.

## In progress / next

1. POS-1 built on `feat/pos-1`; QA and Security PASS WITH NOTES on 056abb5; review fixes in progress. POS-2 contract on `feat/pos-2` (818c817), revision for owner answers and the Security design review in progress.
2. Open owner questions: PKQ-02 (menu export file), PKQ-06 to PKQ-11 (per slice), PKQ-15, PKQ-16 (PUR-2), PKQ-26 (recipe change approval, before RCP-1). PKQ-05 (Pay & Send, R-43), PKQ-12 to PKQ-14 (Purchaser: WiFi until VPS, shop, bill photo; R-101 to R-103) and PKQ-27 to PKQ-31 (new order after a paid bill, Cashier may close the day, department screens never log out by themselves — ADR-0023 update, ticket header, handover without Ready) answered 2026-12-11 (plan B.10).
3. Owner: acceptance of the plain-HTTP risk before installation (customers get no WiFi, 2026-12-10), and of the station-login risk (PKQ-29; explained 2026-12-10, blocks the POS-2 merge).
4. Deliver main to the owner's computer when the desktop app is connected (last delivered: 2ad6769).

---

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
