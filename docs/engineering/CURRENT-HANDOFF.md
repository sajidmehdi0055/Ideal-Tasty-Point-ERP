# Current Handoff — Mahir A-to-Z parity, Phase 0 docs — fast-forwarded to main a5310ae

## Project status at a glance (read this first — no need to read old chats)

_Updated by the Master after every merge. Last update: 2026-12-17 (AGENTS.md Mahir parity bullet, 2eb03fe)._

**On main (done, pushed to GitHub):**
- Platform: users, login, roles, per-user permissions; notifications (in-app + phone push); data import; demo data; local-server install scripts; nightly backup + restore test; laptop test copy (`deploy/laptop-test`, `Run-Laptop-Test.cmd` on the owner's laptop).
- Inventory: items, units, brands/packs, suppliers, locations, POs, goods receiving, transfers, stock ledger, minus-stock list, kitchen demands, daily counts.
- POS-1 orders · POS-2 department kitchen screens + STATION login · POS-3 bill, payments, Pay & Send, shifts, customer credit · POS-4 delivery areas, riders, hand-over, receipt at any POS, rider-late alert, day close with riders out.
- RCP-1 + PRD-0: recipes per size/add-on with versions and Owner approval (PKQ-26), department → kitchen stock location, Upper Kitchen WIP batch entry and reversal (migration 202612160030).
- **Purchaser module removed** (92e136f, 2026-12-15, owner PKQ-86 "Sab kuch, tables bhi delete"): PUR-1 and PUR-2 code, screens, permissions, live types, notifications and bill-photo folders are gone; migration 202612220010_remove_purchaser drops every purchaser_* table and the PO assignment columns. Kept: item Urdu name, PURCHASER as a retired role (signs in, no screens, cannot be given), POS cash history. Cashier gives purchaser cash with normal Cash out; Store Keeper receives as before PUR-1. Old photo folders on a PC (data\purchaser-photos) can be deleted by hand. Decision: docs/decisions/2026-12-15-remove-purchaser-module.md.
- TEST COPY quick login (fe6f0a7, 2026-12-16, owner request "sab k buttons ... password khatam kr do, yeh sirf test copy ma"): login page shows one button per active user; on only with TEST_QUICK_LOGIN=on + HOST loopback + NODE_ID=laptop-test + database *_test/*_demo, otherwise the server refuses to start; routes exist only then and answer only to a loopback Host header (DNS rebinding); quick sessions skip must_change_password (in memory only). Real install: install.ps1 SAFETY STOP and run-api.ps1 refuse if erp.env carries the flag. Review: combined QA + Security PASS WITH NOTES (31787ae) → fixes → re-check PASS WITH NOTES (fe6f0a7; notes: route-level 403 tested only via the helper; PowerShell guards checked statically only). Pre-existing integration failures on main (kitchen-s2, permissions, pos-name-key; 5 tests) seen in the cloud container, not caused by this change — to be looked at.
- Demo staff + POS seed for the laptop test copy (cb7da64, 2026-12-15, owner request): `npm run demo:staff -- --owner <u>` / `test-laptop.ps1 -LoadDemoStaff` (_test/_demo databases only): 30 dummy staff, now 27 after the purchaser removal (3 Manager, 8 Cashier, 4 Store Keeper, 6 Kitchen, 6 Station), one hidden test password typed by the owner, must change at first sign-in; 6 departments, 3 counters, 10 tables, 30 menu items, add-ons, 5 delivery areas, 6 riders, 5 credit customers, payment methods, and 200 customers with dummy Karachi addresses in the note (no address field until POS-7). All through module services; no migration. Combined QA + Security PASS WITH NOTES (df98093, help-text MINOR fixed) and re-check PASS on cb7da64 after POS-5 was merged in. Windows run not yet seen.
- Laptop test copy fix (745eb0d, 2026-12-15): ACL set with SetAccessControl (owner's normal PowerShell stopped at step 3 with SeSecurityPrivilege; not reproduced later), and bill photos in `%LOCALAPPDATA%\ITP-ERP-Test\photos` (was photoStorage 'missing'). The owner's test copy runs at http://127.0.0.1:3100. Combined QA + Security PASS (f5cad0a) and PASS WITH NOTES (745eb0d; 8.3 short-name path would log 'unsafe').
- POS-5: discounts (before tax), cancellations with spares (no cancellation is wastage; spares used or wasted), refunds per payment part incl. card/JazzCash paid out in cash with approval, 7-day limit, approvals with STALE / Mark stale, unpaid-bill print gates, rider write-off + debt, day-close report (as-at, CSV) (migration 202612200010). Platform fix: concurrent dine-in Send/Done deadlock fixed + POS transactions retried on deadlock.
- POS-6: stock from sales by recipe (cfdae0e, 2026-12-15): Ready (department screen, Done / hand-over before Ready, rider hand-over) deducts the recipe in force at the department's stock location inside the same transaction; take-back reverses from the stored movements; cancel never reverses (spare); Ready from a spare deducts nothing; deals only through parts; below zero allowed (ADR-0025, Proposed → accepted by the Master at this merge; the file's status line is updated by the next slice); size without recipe or unlinked department sells and is listed (Recipes → "Sold without recipe"); a missing add-on recipe does not stop the size's deduction (P6-13). New: Stock → "Sales usage" report, day-close reminder of department locations not counted today (never blocks), day report department links and item moves. Migration 202612210010 (refuses while a business day or spare is open). Ready of 10 lines p95 ~111 ms.
- Code cleanup (9f398bc, 2026-12-15, owner request "dobara code ko dekho debug kro aor duplecate code ko theike kro"): shared helpers moved to backend platform/ (db/pg-transaction, idempotency, text/plain-text, validation/schemas, pg-errors) and frontend lib/ (dates, plural, safe-storage, changed-elsewhere bar, master-data API owners); dead exports removed; Inventory no longer imports POS internals. Bug fixed: a connection whose ROLLBACK failed was returned to the pool (now destroyed). No API, DB or screen change.
- **POS Counter v2 Part 1** (cd3bae7, 2026-12-17, owner PKQ-87 "Abhi, hisson mein": the Counter screen design he approved, docs/design/pos-counter-v2-design.dc.html, is built now, before the trial, in parts): Counter tabs in the header (New order · Orders · Order history · Riders), bottom status bar (day, shift, Close day, Business days), 4-column menu, one-row cart lines, table / area dropdowns, small action buttons in one row, Orders board as a table with pill filters and resizable columns, new Order history (All / Delivery / Takeaway; View, Bill print, Kitchen slip, Receive bill, "Rider chunein" → existing hand-over), Riders as cards. Frontend only; no API, DB, permission or money-rule change. Brief: docs/engineering/pos-counter-v2-part1-contract.md.
- Owner dashboard research (docs/research/owner-dashboard-research-2026-12-14.md), PKQ-81/82.
- **Mahir A-to-Z parity decided** (a5310ae, 2026-12-17, docs only): every Mahir RMS feature is built; differing features change to Mahir style except where kept (recipe approval, refund rules, stock on Ready). Record docs/decisions/2026-12-17-mahir-a-to-z-parity.md; answers PKQ-88..101; phases 0–12 and slice lists in ERP-ROADMAP section 4a; screen inventory docs/requirements/mahir-parity/README.md; plan Claude Doc https://claude.ai/artifact/AHB38JXBbtA28H62rpcVDX. Part C order of pos-kds-purchaser-plan and PKQ-57 superseded. Owner: no duplicate code; no coding until told; one chat at a time, max 2.
- Governance: combined QA + Security review gate except money changes (AGENTS.md gate 4, decision 2026-12-14).

**Built, in final review / waiting to merge:** nothing.

**Next (one chat at a time, max 2; order = ERP-ROADMAP section 4a):**
0. Phase 0 rest: AGENTS.md parity bullet merged (2eb03fe, owner approved 2026-12-17 "Haan, dono daal do"; reviewer PASS); owner pastes the new project-instructions text himself (given in thread "Redesign cashier POS screen"); test baseline (may run at the start of slice 1.1). Owner said "abhi coding ni krna": start Phase 1 only when he says so.
1. Phase 1 POS and Counter, slices 1.1–1.11 (1.1 = Counter v2 layout, continues PKQ-87 Parts 2–4: Hold → 1.6, Pay in Bank → 1.9, discount → 1.8). Each slice: Mahir screen list → design artifact → owner OK → contract → build.
2. Phase 2 order lists and KDS → Phase 4 stock/purchase → Phase 5 recipe/production/wastage → installation and store trial (PKQ-88) → Phases 3, 6–12.
3. Carried over, to be placed in the phases: DASH-1 (→ Phase 12 / earlier if owner asks), PERF-3 stock snapshot (before one month of live use).

**Installation (2026-12-15, thread "Prepare server PC installation"):** owner asked to install on "isi pc" (his laptop DESKTOP-3868K1E: battery, WiFi Public, Docker PostgreSQL on 5432) → Master recommended the laptop test copy, owner picked "Test copy chalao"; the real server install stays for the restaurant PC. Asked in that thread, to be recorded in OWNER-QUESTIONS.md by the next slice branch: PKQ-84 (install PostgreSQL 17 / Node 24 / Git) — owner's words "ok ab isi pc pr install kro" (for that PC); PKQ-85 (plain HTTP on LAN, options "Haan, shartein ke saath" (Recommended) / "Nahi, pehle HTTPS") — **not answered yet**. Owner also asked to open the test copy on his phone over WiFi (decision card open). 2026-12-16: owner picked "Isi laptop par" for the real install (steps given: PostgreSQL 17.12 on port 5433, install.ps1 -PgPort 5433), then paused it ("trial par hi test kr letay hain"); real install waits until the trial. Owner picked "Test copy poori saaf karo" (-Reset) but then asked for quick login instead; reset not run yet.

**Owner items still open:** run `Run-Laptop-Test.cmd`; revoke the old OpenAI key in backend/.env; turn on auto-renew for idealtastypoint.com (expires 2027-02-23); plain-HTTP acceptance before installation; PKQ-02, PKQ-71, PKQ-80 (defaults in force); PKQ-53..56, 58..65 (after trial); O-24 customer data retention. Running migration 202612220010 (purchaser tables drop) on erp_local or any real-data database needs the owner's separate approval and a backup first.

**How a new chat starts:** read AGENTS.md, this section, OWNER-QUESTIONS.md and the slice's plan/contract; work on its own branch; reply to the owner in Roman Urdu; keep agents and test runs to the minimum (token discipline). Tests need Node 24 (`/opt/node24/bin` in the cloud container); under Node 22 some photo tests fail spuriously.




---

Date: 2026-12-17. Branch `feat/pos-counter-v2-part1` (docs e6167d4 → build 93af22e → review fix bb90a8d → screenshot fixes cd3bae7). Authority: owner PKQ-87 "Abhi, hisson mein" (thread "Redesign cashier POS screen"). Merge under AGENTS.md by the Master.


## What

- Decision record docs/decisions/2026-12-17-mahir-a-to-z-parity.md (owner's words, answers, effect on PKQ-57, PKQ-10, R-08a, ADR-0024, PKQ-86) + index row.
- OWNER-QUESTIONS.md: PKQ-88..101 (CONFIRMED / DEFAULT (Master) / open PKQ-97 WhatsApp); superseded notes on PKQ-57, PKQ-10, two blocks lines.
- ERP-ROADMAP.md section 4a (8 steps per slice, phases 0–12, Part C mapping, branch ADR note); section 5 cross-reference.
- pos-kds-purchaser-plan.md: Part C order and R-08a marked superseded (nothing deleted). ADR-0024 update note.
- docs/requirements/mahir-parity/README.md: 22-module inventory (8 new, 11 extend, 3 change).

## Verification

Docs only; code checks NOT APPLICABLE (no code changed). Links checked by the reviewer.

## Independent review

Combined QA + Security reviewer (Claude, same provider): FAIL on 8dc481b (1 MAJOR push wording, 4 MINOR) → fixed in d68a22f → PASS with 1 MINOR → fixed in a5310ae → PASS.

## Notes / later

- Governance files (AGENTS.md, project instructions) are NOT changed; proposed text waits for owner approval.
- AGENTS.md says every push needs owner approval; the project instructions give a standing push permission after merges. Proposed to align in the AGENTS.md change.

## Previous handoff — POS Counter v2 Part 1 (new Counter layout) — fast-forwarded to main cd3bae7

## What

- Frontend only: app/shell Header + AppShell (header slot via context + createPortal), pos/order PosPage, SellPanel, CartPanel, OrderBoard, new OrderHistory, shared (orderHandle no longer shows "Table Table 3"), riders/RidersPanel; tests PosCounterV2 (new), PosCounter, PosRiders, PosPay updated for moved layout.
- Docs: PKQ-87 in OWNER-QUESTIONS.md, plan update line, brief pos-counter-v2-part1-contract.md, design copy docs/design/pos-counter-v2-design.dc.html.
- No API, DB, migration, permission, dependency or money-rule change.

## Verification

Node 24. On cd3bae7: frontend typecheck, lint, vitest 124 files / 1403, build. Master's own check: app run on a throwaway PostgreSQL 16 with demo data, screenshots at 1440×900 and 1366×768, dark and light; found "Table Table 3" and a floating status bar, both fixed in cd3bae7.

## Independent review

Money screen, so two separate reviewers on 93af22e: QA PASS WITH NOTES (mutation checks), Security PASS WITH NOTES. MINOR fixed in bb90a8d (no "Rider chunein" on cancelled / written-off), combined re-check PASS WITH NOTES; screenshot fixes cd3bae7 combined re-check PASS WITH NOTES. Reviewers are Claude agents like the implementers.

## Notes / later

- Between 1024 and 1279 px the cart sits below the menu (side by side from 1280 px).
- "Rider chunein" also shows on in-kitchen / Done delivery orders (the hand-over dialog's existing rule); old orders without an area get the server's 409.
- Shift chip shows no "mere cash" yet (no live figure for an open shift).
- The Orders "In kitchen" tab shows no row actions (as before).
- Other places still build "Table X" themselves (KitchenSlip line 2, Receipts, CreditDecision, kitchen-screen ticketTitle): one shared label helper later.
- `handoverCandidates` itself does not exclude CANCELLED / WRITTEN_OFF (server refuses).

---
