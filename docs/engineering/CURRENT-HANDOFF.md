# Current Handoff — POS Counter v2 Part 1 (new Counter layout) — fast-forwarded to main cd3bae7

## Project status at a glance (read this first — no need to read old chats)

_Updated by the Master after every merge. Last update: 2026-12-17 (POS Counter v2 Part 1, cd3bae7)._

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
- Governance: combined QA + Security review gate except money changes (AGENTS.md gate 4, decision 2026-12-14).

**Built, in final review / waiting to merge:** nothing.

**Next (one slice per chat, max 2 chats at once):**
0. POS Counter v2 Parts 2–4 (PKQ-87, before the trial; thread "Redesign cashier POS screen"): Part 2 Hold order (park cart + restore list; needs backend), Part 3 Pay in Bank (bank list set by Owner/Manager + reference; maybe ONLINE payment methods, owner to confirm), Part 4 rider from Order history (hand-over already reused in Part 1; "Rider change" needs backend). Open owner questions for them: waiter on dine-in, cart customer add with address (cashier create right), Customers link removal, "mere cash" figure on the shift chip.
1. DASH-1 — Owner dashboard (PKQ-81/82; before the trial). Start from docs/research/owner-dashboard-research-2026-12-14.md (its owner questions D1–D6 go to the owner first).
2. PERF-3 (proposed by the Master, small): stock balance snapshot so the minus list stays fast as sales fill the ledger (POS-6 measured p95 ~2.3–2.7 s at 600 000 movements ≈ 2 months of sales; target 200 ms). Before about one month of live use.
3. Installation on the restaurant server PC (owner approvals first: plain HTTP on LAN, PostgreSQL 17 / Node 24 / Git install) → real data entry (recipes for every menu size, department locations + links, first-day count and transfers, pos-6-contract 8.3) → store trial.
4. After the trial: UX-1 / POS-7 (new design and themes, ADR-0024; the Counter screen is now done earlier under PKQ-87), UX-2, POS-8, CID-1, CRM-1.

**Installation (2026-12-15, thread "Prepare server PC installation"):** owner asked to install on "isi pc" (his laptop DESKTOP-3868K1E: battery, WiFi Public, Docker PostgreSQL on 5432) → Master recommended the laptop test copy, owner picked "Test copy chalao"; the real server install stays for the restaurant PC. Asked in that thread, to be recorded in OWNER-QUESTIONS.md by the next slice branch: PKQ-84 (install PostgreSQL 17 / Node 24 / Git) — owner's words "ok ab isi pc pr install kro" (for that PC); PKQ-85 (plain HTTP on LAN, options "Haan, shartein ke saath" (Recommended) / "Nahi, pehle HTTPS") — **not answered yet**. Owner also asked to open the test copy on his phone over WiFi (decision card open). 2026-12-16: owner picked "Isi laptop par" for the real install (steps given: PostgreSQL 17.12 on port 5433, install.ps1 -PgPort 5433), then paused it ("trial par hi test kr letay hain"); real install waits until the trial. Owner picked "Test copy poori saaf karo" (-Reset) but then asked for quick login instead; reset not run yet.

**Owner items still open:** run `Run-Laptop-Test.cmd`; revoke the old OpenAI key in backend/.env; turn on auto-renew for idealtastypoint.com (expires 2027-02-23); plain-HTTP acceptance before installation; PKQ-02, PKQ-71, PKQ-80 (defaults in force); PKQ-53..56, 58..65 (after trial); O-24 customer data retention. Running migration 202612220010 (purchaser tables drop) on erp_local or any real-data database needs the owner's separate approval and a backup first.

**How a new chat starts:** read AGENTS.md, this section, OWNER-QUESTIONS.md and the slice's plan/contract; work on its own branch; reply to the owner in Roman Urdu; keep agents and test runs to the minimum (token discipline). Tests need Node 24 (`/opt/node24/bin` in the cloud container); under Node 22 some photo tests fail spuriously.




---

Date: 2026-12-17. Branch `feat/pos-counter-v2-part1` (docs e6167d4 → build 93af22e → review fix bb90a8d → screenshot fixes cd3bae7). Authority: owner PKQ-87 "Abhi, hisson mein" (thread "Redesign cashier POS screen"). Merge under AGENTS.md by the Master.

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

## Previous handoff — Duplicate-code cleanup and rollback-release fix — fast-forwarded to main 9f398bc

Date: 2026-12-15. Branch `fix/cleanup-duplicates` (scan → refactor 7873842 → review note 9f398bc). Authority: owner request in the thread "Remove purchaser module and clean code" ("dobara code ko dekho debug kro aor duplecate code ko theike kro"). Merge under AGENTS.md by the Master.

## What

- Backend: `platform/db/pg-transaction.ts` (`inTransaction`; replaces 4 local BEGIN/ROLLBACK wrappers; a failed ROLLBACK releases the connection as broken — the bug fix; POS day report and selling menu keep the original error), `platform/idempotency/idempotency.ts` (key, canonical hash, `assertSameRequest`; 11 inline conflict checks, same messages and hashes), `platform/text/plain-text.ts` (inventory free-text.ts removed), `platform/validation/schemas.ts`, `platform/pg-errors.ts`; one `money()`; `readShiftSummary` removed, `cashOutInShift` no longer exported.
- Frontend: Karachi today / addDays / calendar-date check / minutesSince / plural / formatDateTime in lib/format.ts; one `fromPaisa`; supplier/brand/pack/PO list APIs owned by their master-data features; getLocalStorage in lib/safe-storage; lib/changed-elsewhere-bar.tsx; 12 dead exports removed; stock `formatQuantity` renamed `formatExactQuantity`. Receiving date check now accepts years 0001–0099 like the server.
- No migration, no new dependency, no API or screen change.

## Verification

Node 24, throwaway PostgreSQL 16. On 7873842: backend unit 1078, integration 733; frontend 1386; typecheck, lint, build; db:reference up to date. On 9f398bc: backend typecheck, lint, build, unit 1079.

## Independent review

- Money paths touched (idempotency in POS payments, shifts, rider money), so two separate reviewers on 7873842: QA PASS WITH NOTES (hash and date equivalence probed, mutation checks), Security PASS WITH NOTES. Note fixed in 9f398bc; combined re-check PASS WITH NOTES. Reviewers are Claude agents like the implementers.
- Later work (not done): move inventory/persistence/transaction.ts and paging to platform (about 40 POS imports); goods receipt keeps its optional Idempotency-Key and JSON.stringify hash (drift); 9 local UNIQUE_VIOLATION constants; `fieldOf` returns null (callers safe); receiving frontend imports purchasing/suppliers/catalog APIs; add a test that an AppError keeps its status through `keepOriginalError`.

