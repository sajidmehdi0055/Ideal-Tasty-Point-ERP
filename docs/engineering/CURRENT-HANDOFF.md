# Current Handoff — Duplicate-code cleanup and rollback-release fix — fast-forwarded to main 9f398bc

## Project status at a glance (read this first — no need to read old chats)

_Updated by the Master after every merge. Last update: 2026-12-16 (test-copy quick login, fe6f0a7)._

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
- Owner dashboard research (docs/research/owner-dashboard-research-2026-12-14.md), PKQ-81/82.
- Governance: combined QA + Security review gate except money changes (AGENTS.md gate 4, decision 2026-12-14).

**Built, in final review / waiting to merge:** nothing.

**Next (one slice per chat, max 2 chats at once):**
1. DASH-1 — Owner dashboard (PKQ-81/82; before the trial). Start from docs/research/owner-dashboard-research-2026-12-14.md (its owner questions D1–D6 go to the owner first).
2. PERF-3 (proposed by the Master, small): stock balance snapshot so the minus list stays fast as sales fill the ledger (POS-6 measured p95 ~2.3–2.7 s at 600 000 movements ≈ 2 months of sales; target 200 ms). Before about one month of live use.
3. Installation on the restaurant server PC (owner approvals first: plain HTTP on LAN, PostgreSQL 17 / Node 24 / Git install) → real data entry (recipes for every menu size, department locations + links, first-day count and transfers, pos-6-contract 8.3) → store trial.
4. After the trial: UX-1 / POS-7 (new POS design and themes, ADR-0024), UX-2, POS-8, CID-1, CRM-1.

**Installation (2026-12-15, thread "Prepare server PC installation"):** owner asked to install on "isi pc" (his laptop DESKTOP-3868K1E: battery, WiFi Public, Docker PostgreSQL on 5432) → Master recommended the laptop test copy, owner picked "Test copy chalao"; the real server install stays for the restaurant PC. Asked in that thread, to be recorded in OWNER-QUESTIONS.md by the next slice branch: PKQ-84 (install PostgreSQL 17 / Node 24 / Git) — owner's words "ok ab isi pc pr install kro" (for that PC); PKQ-85 (plain HTTP on LAN, options "Haan, shartein ke saath" (Recommended) / "Nahi, pehle HTTPS") — **not answered yet**. Owner also asked to open the test copy on his phone over WiFi (decision card open). 2026-12-16: owner picked "Isi laptop par" for the real install (steps given: PostgreSQL 17.12 on port 5433, install.ps1 -PgPort 5433), then paused it ("trial par hi test kr letay hain"); real install waits until the trial. Owner picked "Test copy poori saaf karo" (-Reset) but then asked for quick login instead; reset not run yet.

**Owner items still open:** run `Run-Laptop-Test.cmd`; revoke the old OpenAI key in backend/.env; turn on auto-renew for idealtastypoint.com (expires 2027-02-23); plain-HTTP acceptance before installation; PKQ-02, PKQ-71, PKQ-80 (defaults in force); PKQ-53..56, 58..65 (after trial); O-24 customer data retention. Running migration 202612220010 (purchaser tables drop) on erp_local or any real-data database needs the owner's separate approval and a backup first.

**How a new chat starts:** read AGENTS.md, this section, OWNER-QUESTIONS.md and the slice's plan/contract; work on its own branch; reply to the owner in Roman Urdu; keep agents and test runs to the minimum (token discipline). Tests need Node 24 (`/opt/node24/bin` in the cloud container); under Node 22 some photo tests fail spuriously.



---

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

---

## Previous handoff — Purchaser module (PUR-1, PUR-2) removed with its tables — fast-forwarded to main 92e136f

Date: 2026-12-15. Branch `feat/remove-purchaser` (removal 3fc8ae6; review notes ef8f786; main f768542 merged 92e136f with our migration renumbered 202612210010 → 202612220010 after POS-6). Authority: owner request in the thread "Remove purchaser module and clean code" and decision card PKQ-86 "Sab kuch, tables bhi delete" (2026-12-15 20:17 UTC). Merge under AGENTS.md by the Master.

## What

- Backend: src/purchaser/**, POS drawer-cash-out contract and "pur-adv-" key guard, Inventory purchaser reads, PO assign route/filters, goods-receipt purchaser links, purchaser live types / notifications / permission codes (15 + po.assign), photo config and health detail removed. PURCHASER is a retired role: no permissions even if granted, not assignable (400), not editable (409). Demo staff 27.
- Frontend: purchaser app and ERP screens, POS "Purchaser advance", PO assignment, receiving purchaser panel removed; Urdu item name kept (moved to features/items/urdu.tsx).
- Deploy: purchaser photo folder, ACL, backup mirror and restore-photos.ps1 removed; no files deleted on PCs.
- Migration `202612220010_remove_purchaser`: drops all 11 purchaser_* tables, their functions/triggers, inventory_po_line_received/details, purchase_order assigned_* and live_version, data_change.user_id (PURCHASER_* live rows deleted with the no-delete trigger off for that one statement, back on after), purchaser grants/overrides. Shared value lists not narrowed; pos_cash_entry, PO audit, outbox, notifications kept. Down recreates the objects empty. **Upgrade:** backup first, run the migration, re-run runtime-grants.sql. Owner approval needed for erp_local.

## Verification

Node 24, throwaway PostgreSQL 16. On 92e136f: backend unit 45 files / 1072, integration 53 files / 733; frontend 122 files / 1386; typecheck, lint, build; db:reference up to date; check-powershell OK. Migration probe on main's schema with real PUR-1/PUR-2 rows: pos_cash_entry unchanged (11 rows, CASH_OUT −26 500), CHECK lists unchanged.

## Independent review

- Money change, two separate reviewers on 3fc8ae6: QA PASS WITH NOTES, Security PASS WITH NOTES (minors fixed in ef8f786). Combined re-check of 92e136f after main merged: **PASS**. Reviewers are Claude agents like the implementers.
- Notes: frontend sales-usage/range.tsx has a local addDays copy (shared date helper later); `cashOutInShift` export only used in its file; check-powershell #10 has nothing left to check; Up also removes any non-purchaser grants that were on PURCHASER and Down does not bring them back.
