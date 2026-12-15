# Current Handoff — POS-6 stock from sales by recipe — fast-forwarded to main cfdae0e

## Project status at a glance (read this first — no need to read old chats)

_Updated by the Master after every merge. Last update: 2026-12-15 (POS-6 merged, cfdae0e)._

**On main (done, pushed to GitHub):**
- Platform: users, login, roles, per-user permissions; notifications (in-app + phone push); data import; demo data; local-server install scripts; nightly backup + restore test; laptop test copy (`deploy/laptop-test`, `Run-Laptop-Test.cmd` on the owner's laptop).
- Inventory: items, units, brands/packs, suppliers, locations, POs, goods receiving, transfers, stock ledger, minus-stock list, kitchen demands, daily counts.
- POS-1 orders · POS-2 department kitchen screens + STATION login · POS-3 bill, payments, Pay & Send, shifts, customer credit · POS-4 delivery areas, riders, hand-over, receipt at any POS, rider-late alert, day close with riders out.
- RCP-1 + PRD-0: recipes per size/add-on with versions and Owner approval (PKQ-26), department → kitchen stock location, Upper Kitchen WIP batch entry and reversal (migration 202612160030).
- PUR-1: Purchaser phone app (assigned POs, purchases with bill photos, back-dated up to 2 days), Manager list, Store Keeper sees the PO's purchaser entries and photos while receiving (migration 202612170010). Check photo folder rights on the server PC (LOCAL-SERVER.md); Store Keeper needs receiving permissions granted by the Owner.
- PUR-2: purchaser cash account (advance, cash purchases, other expenses, settlement, adjustment; append-only, balance = sum), hand advance by Owner/Manager, POS-drawer advance by the cashier from his own open shift (CASH_OUT + ADVANCE together, PKQ-83), matching list ordered / bought / received with review (accept or adjustment with reason, nothing automatic, PKQ-16), receipt form fills from ticked purchaser entries (migration 202612190010).
- Demo staff + POS seed for the laptop test copy (cb7da64, 2026-12-15, owner request): `npm run demo:staff -- --owner <u>` / `test-laptop.ps1 -LoadDemoStaff` (_test/_demo databases only): 30 dummy staff (3 Manager, 8 Cashier, 4 Store Keeper, 6 Kitchen, 3 Purchaser, 6 Station), one hidden test password typed by the owner, must change at first sign-in; 6 departments, 3 counters, 10 tables, 30 menu items, add-ons, 5 delivery areas, 6 riders, 5 credit customers, payment methods, and 200 customers with dummy Karachi addresses in the note (no address field until POS-7). All through module services; no migration. Combined QA + Security PASS WITH NOTES (df98093, help-text MINOR fixed) and re-check PASS on cb7da64 after POS-5 was merged in. Windows run not yet seen.
- Laptop test copy fix (745eb0d, 2026-12-15): ACL set with SetAccessControl (owner's normal PowerShell stopped at step 3 with SeSecurityPrivilege; not reproduced later), and bill photos in `%LOCALAPPDATA%\ITP-ERP-Test\photos` (was photoStorage 'missing'). The owner's test copy runs at http://127.0.0.1:3100. Combined QA + Security PASS (f5cad0a) and PASS WITH NOTES (745eb0d; 8.3 short-name path would log 'unsafe').
- POS-5: discounts (before tax), cancellations with spares (no cancellation is wastage; spares used or wasted), refunds per payment part incl. card/JazzCash paid out in cash with approval, 7-day limit, approvals with STALE / Mark stale, unpaid-bill print gates, rider write-off + debt, day-close report (as-at, CSV) (migration 202612200010). Platform fix: concurrent dine-in Send/Done deadlock fixed + POS transactions retried on deadlock.
- POS-6: stock from sales by recipe (cfdae0e, 2026-12-15): Ready (department screen, Done / hand-over before Ready, rider hand-over) deducts the recipe in force at the department's stock location inside the same transaction; take-back reverses from the stored movements; cancel never reverses (spare); Ready from a spare deducts nothing; deals only through parts; below zero allowed (ADR-0025, Proposed → accepted by the Master at this merge; the file's status line is updated by the next slice); size without recipe or unlinked department sells and is listed (Recipes → "Sold without recipe"); a missing add-on recipe does not stop the size's deduction (P6-13). New: Stock → "Sales usage" report, day-close reminder of department locations not counted today (never blocks), day report department links and item moves. Migration 202612210010 (refuses while a business day or spare is open). Ready of 10 lines p95 ~111 ms.
- Owner dashboard research (docs/research/owner-dashboard-research-2026-12-14.md), PKQ-81/82.
- Governance: combined QA + Security review gate except money changes (AGENTS.md gate 4, decision 2026-12-14).

**Built, in final review / waiting to merge:** nothing.

**Next (one slice per chat, max 2 chats at once):**
1. DASH-1 — Owner dashboard (PKQ-81/82; before the trial). Start from docs/research/owner-dashboard-research-2026-12-14.md (its owner questions D1–D6 go to the owner first).
2. PERF-3 (proposed by the Master, small): stock balance snapshot so the minus list stays fast as sales fill the ledger (POS-6 measured p95 ~2.3–2.7 s at 600 000 movements ≈ 2 months of sales; target 200 ms). Before about one month of live use.
3. Installation on the restaurant server PC (owner approvals first: plain HTTP on LAN, PostgreSQL 17 / Node 24 / Git install) → real data entry (recipes for every menu size, department locations + links, first-day count and transfers, pos-6-contract 8.3) → store trial.
4. After the trial: UX-1 / POS-7 (new POS design and themes, ADR-0024), UX-2, POS-8, CID-1, CRM-1.

**Installation (2026-12-15, thread "Prepare server PC installation"):** owner asked to install on "isi pc" (his laptop DESKTOP-3868K1E: battery, WiFi Public, Docker PostgreSQL on 5432) → Master recommended the laptop test copy, owner picked "Test copy chalao"; the real server install stays for the restaurant PC. Asked in that thread, to be recorded in OWNER-QUESTIONS.md by the next slice branch: PKQ-84 (install PostgreSQL 17 / Node 24 / Git) — owner's words "ok ab isi pc pr install kro" (for that PC); PKQ-85 (plain HTTP on LAN, options "Haan, shartein ke saath" (Recommended) / "Nahi, pehle HTTPS") — **not answered yet**. Owner also asked to open the test copy on his phone over WiFi (needs listening beyond 127.0.0.1 + a firewall rule: asked as a decision).

**Owner items still open:** run `Run-Laptop-Test.cmd`; revoke the old OpenAI key in backend/.env; turn on auto-renew for idealtastypoint.com (expires 2027-02-23); plain-HTTP acceptance before installation; PKQ-02, PKQ-71, PKQ-80 (defaults in force); PKQ-53..56, 58..65 (after trial); O-24 customer data retention. Before using PUR-2 with real data: the Manager records each purchaser's real starting advance / adjustment once (PUR-1 cash purchases are backfilled and give negative balances, contract O-6).

**How a new chat starts:** read AGENTS.md, this section, OWNER-QUESTIONS.md and the slice's plan/contract; work on its own branch; reply to the owner in Roman Urdu; keep agents and test runs to the minimum (token discipline). Tests need Node 24 (`/opt/node24/bin` in the cloud container); under Node 22 some photo tests fail spuriously.

---

Date: 2026-12-15. Branch `feat/pos-6` (contract a2083c0 → P6-13 60f545b → design-review fixes f84d60f; backend `feat/pos-6-be` and frontend `feat/pos-6-fe` built in parallel; integrated 007fd6b; review notes cfdae0e). Authority: owner-approved plan (R-80, R-83..R-89, R-107..R-111; PKQ-17..25, PKQ-31, PKQ-69), owner's go-ahead in the project chat 2026-12-15 ("han kro"). No new owner question (PKQ-86 still free). Merge under AGENTS.md by the Master.

## What

- Migration `202612210010_inventory_stock_from_sales` (`sale_consumption`, `sale_consumption_part`, `sale_movement`; ledger types SALE / SALE_REVERSAL widened relative; audit role list gains STATION; sale-actor check from effective permissions; DB backstops: location = ticket department's link, quantity, every add-on, ready_by = actor, live session, STATION own department; two SECURITY DEFINER read functions). **Upgrade:** close the business day (no open spare), run the migration, re-run `runtime-grants.sql`. Owner approval needed for `erp_local`.
- Inventory contract `stock-from-sales.ts` (batch, ≤ 2 000 inputs, sorted locks, recipe shared lock); POS call sites: Ready, recall, Done / hand-over before Ready, rider hand-over, Use spare.
- APIs: `GET /api/inventory/sales-without-recipe` (`recipe.view`), `GET /api/inventory/sales-usage` (`stock.view` + kitchen scope), `GET /api/pos/days/:id/department-counts` (`pos.day.manage`), day report `stock_links` (screen + CSV actions). No new permission, no new live type; no stock figure to STATION / cashier.
- Master decisions: P6-13 (missing add-on recipe does not stop the size's deduction), P6-3 (line deducts at its ticket's department), contract 17 / 18 / 19 accepted.

## Verification

Node 24, PostgreSQL 16 (disposable). Backend 110 files / 1951 tests pass (+ B-1b after review), typecheck, lint, build; frontend 131 files / 1483 tests, typecheck, lint, build. Migration up / down / up identical schema; Up refused with an open day. Speed p95: Ready 10 lines 111–118 ms, recall ~100 ms, Done ~104 ms; new endpoints ≤ 30 ms; **minus list 2.3–2.7 s at 600 000 movements** (pre-existing aggregate → PERF-3).

## Independent review

- Design: combined QA + Security PASS WITH NOTES (2 MAJOR: batch cap, spares from before POS-6 → fixed in contract 17).
- Build (treated as money: two separate reviewers) on 007fd6b: QA PASS WITH NOTES (add-on deduction untested), Security PASS WITH NOTES (location names without branch filter) → fixed in cfdae0e → combined re-check **PASS** on cfdae0e. Reviewers are Claude agents like the implementers.
- Open notes: NULL session skips liveness check (never NULL in practice); take-back STATION-department check relies on POS-2's trigger; `pos_day_stock_links` STABLE vs clock_timestamp; no test for the location-name branch filter; department link changes during an open day are refused, so the report's "link changes" list is empty in practice.

---

## Previous handoff — POS-5 discounts, cancellations + spares, refunds, approvals, rider write-off, day report — fast-forwarded to main b30ead6

Date: 2026-12-13 to 2026-12-15. Branch `feat/pos-5` (contract rev 1 2f8f2c0 → rev 3 + reconciliation after design reviews; backend + frontend built in parallel; integrated ecc02f1; review fixes edd6065..c1c62bd; main merged c52e3c7, b36e716 (PUR-2), b30ead6). Authority: owner-approved plan; owner answers PKQ-10, PKQ-11, PKQ-66 to PKQ-70; PKQ-71 / PKQ-80 open with DEFAULTs. Merge under AGENTS.md by the Master.

## What

- Migration `202612200010_pos_discounts_cancels_refunds` (renamed twice to stay above main's highest; SQL unchanged). **Upgrade:** close the business day first (`pre-update-check.sql`), run the migration, re-run `runtime-grants.sql`. Owner approval needed for `erp_local`.
- Approvals: Cashier asks, approve-code holders (Owner/Manager) act directly with reason; an approval executes exactly what was asked (DB-checked); one waiting request per order; STALE by fingerprint; Mark stale; never on the lock screen.
- Unpaid-bill prints recorded; discount, cancel or delivery-charge decrease after a print needs confirmation and is flagged in the report.
- Refunds as numbered documents per payment part; card/JazzCash paid out as cash only with approval (Owner notified); never above the drawer; 7 business days and 7 Karachi days.
- Spares: after-Ready cancel → spare; Use spare (no second deduction); unused spares wasted at day close; Ready take-back refused once a spare is involved.
- Rider write-off (due time or explicit tick) creates rider debt; debt paid at any POS.
- Day-close report (four sections, as-at, A4 / 80 mm / CSV with formula prefixing, customer.view privacy).
- Live rows degrade instead of failing when long Urdu names push them over 1024 B; notification payloads clipped by bytes.
- Platform: dine-in Send and day close lock the day FOR NO KEY UPDATE (deadlock fixed); POS write transactions retried up to 3 times on 40P01/40001.

## Verification

Backend 105 files / 1900 tests; frontend 126 files / 1461 tests; db:reference up to date; concurrency test repeated (0 failures in 1,800+ orders). Speed: day report for a 1,500-order day p95 ~204 ms; writes p95 < 40 ms; live < 60 ms.

## Independent review

- Design: FAIL → rev 2 FAIL (new theft path) → rev 3 PASS WITH NOTES + docs reconciliation. Build (money slice, two reviewers): QA FAIL (spare live row, payload, deadlock) and Security PASS WITH NOTES on ecc02f1 → fixes → combined re-check **PASS** on b36e716 (incl. PUR-2 drawer advance interplay: refund vs advance race, shift expected cash, day report counts each advance once) → merged-head check PASS on b30ead6. Reviewers are Claude agents like the implementers.
- Notes: PUR-2's migration/contract comments still name 202612180010 as POS-5's number (history only); `STATION_ACCESS_REFUSED` dead case in frontend messages (harmless).
