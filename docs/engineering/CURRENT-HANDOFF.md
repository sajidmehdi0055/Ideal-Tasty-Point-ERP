# Current Handoff — POS-4 riders and delivery (areas, charges, hand-over, receipt at any POS, rider late alert, day close with riders out) — fast-forwarded to main ee78d94

## Project status at a glance (read this first — no need to read old chats)

_Updated by the Master after every merge. Last update: 2026-12-14._

**On main (done, pushed to GitHub):**
- Platform: users, login, roles, per-user permissions; notifications (in-app + phone push); data import; demo data; local-server install scripts; nightly backup + restore test; laptop test copy (`deploy/laptop-test`, `Run-Laptop-Test.cmd` on the owner's laptop).
- Inventory: items, units, brands/packs, suppliers, locations, POs, goods receiving, transfers, stock ledger, minus-stock list, kitchen demands, daily counts.
- POS-1 orders · POS-2 department kitchen screens + STATION login · POS-3 bill, payments, Pay & Send, shifts, customer credit · POS-4 delivery areas, riders, hand-over, receipt at any POS, rider-late alert, day close with riders out.
- Governance: combined QA + Security review gate except money changes (AGENTS.md gate 4, decision 2026-12-14).

**Built, in final review / waiting to merge (merge order matters for migrations):**
1. POS-5 — discounts, cancellations + spares, refunds, approvals, rider write-off + debt, day-close report. Branch `feat/pos-5`. Migration 202612160010.
2. RCP-1 + PRD-0 — recipes with Owner approval, department stock locations, Upper Kitchen batches. Branch `feat/rcp-1`. Migration 202612160030.
3. PUR-1 — Purchaser phone app, bill photos, Store Keeper receive. Branch `feat/pur-1`. Migration 202612170010.
Each lands by: merge main into the branch → combined re-check of what changed → fast-forward → handoff → push.

**Next (one slice per chat, max 2 chats at once):**
1. POS-6 — stock deducted at Ready by recipe from the department's location (needs POS-5 + RCP-1 on main). Plan: pos-kds-purchaser-plan.md Part C; interface in rcp-1-prd-0-contract.md §9; spare rules in pos-5-contract.md.
2. PUR-2 — Purchaser next part (needs PUR-1 on main; owner questions PKQ-15, PKQ-16 open — use recommended defaults if unanswered).
3. Installation on the restaurant server PC (owner approvals first: plain HTTP on LAN, PostgreSQL 17 / Node 24 / Git install) → real data entry → store trial.
4. After the trial: UX-1 / POS-7 (new POS design and themes, ADR-0024), UX-2, POS-8, CID-1, CRM-1.

**Owner items still open:** run `Run-Laptop-Test.cmd`; revoke the old OpenAI key in backend/.env; turn on auto-renew for idealtastypoint.com (expires 2027-02-23); plain-HTTP acceptance before installation; PKQ-15, PKQ-16, PKQ-71, PKQ-80 (defaults in force); PKQ-53..56, 58..65 (after trial); O-24 customer data retention.

**How a new chat starts:** read AGENTS.md, this section, OWNER-QUESTIONS.md and the slice's plan/contract; work on its own branch; reply to the owner in Roman Urdu; keep agents and test runs to the minimum (token discipline).

---

Date: 2026-12-12 to 2026-12-13. Branch `feat/pos-4` (contract rev 2 after the Security design review; backend and frontend built in parallel; integrated 7497004; review fixes c683f95..064e254; main df6d496 merged in 0c6a128; ee78d94). Authority: owner-approved plan, owner answers PKQ-09, PKQ-39 to PKQ-43. Merge under AGENTS.md by the Master.

## What

- Migration `202612150010_pos_riders_delivery` (constraint trigger `pos_day_riders_carry_closed`). **Upgrade:** close the business day first (`pre-update-check.sql` now warns for POS-4), run the migration, re-run `runtime-grants.sql`. Owner approval needed for `erp_local`.
- Delivery areas (charge, return time per area; Owner/Manager), riders list, delivery charge in the cart and on the bill, charge decrease with reason (PKQ-41), hand-over of several orders with change from the drawer, rider slip + customer copies in one print, receipt at any POS (money lands in the receiving cashier's shift), "rider late" alert to Manager/Owner by outbox `notBefore`, Manager/Owner day close with riders out (carry, two-step confirmation, stale check), tax locked while riders are out, hand-over candidates read, "Collect Rs …" on rider rows.
- Bug fix (POS-3): Cash and Credit methods are always created when missing (no migration).

## Verification

Backend 77 files / 1628 tests; frontend 101 files / 1237 tests; build; db:reference up to date. Speed (2,000 hand-overs, 3,260 bills): receipt of 10 orders p95 134 ms API; other POS updated 63–254 ms in the UI; all targets met.

## Independent review

- QA PASS WITH NOTES and Security PASS WITH NOTES on 7497004 → fixes → combined QA + Security re-check **PASS** on ee78d94 (upgrade path from main's schema, end-to-end in the built app, screenshots in outputs/recheck-pos4).
- Notes for later (Nits): bill/409 body still show the rider's name without `pos.rider.view` (documented in contract 6.4); hand-over candidates oldest first with limit 50 (newest first may suit better); two background reads ignore errors silently.

## In progress / next

1. POS-5 contract revision 3 (re-check found one more theft path: cancel / charge decrease after an unpaid-bill print); RCP-1 + PRD-0 contract rev 2 in re-check; PUR-1 contract rev 3 done, build started (feat/pur-1-be, feat/pur-1-fe). Migration order: POS-4 → POS-5 202612160010 → RCP-1 202612160030 → PUR-1 202612170010.
2. Owner items: plain-HTTP acceptance before installation; PKQ-15/16; PKQ-71 (reprint after discount); revoke the old API key in backend/.env; domain auto-renew (expires 2027-02-23); first Windows run of the laptop test script.
3. Backlog: changing an item's base unit when it already has stock movements (Inventory gap, RCP-1 RP-19).

---

## Previous handoff — Laptop test copy (deploy/laptop-test) — fast-forwarded to main b4ea2eb

Date: 2026-12-13. Branch `feat/laptop-test` (fac97e7, fff4118 → review fixes ba5e42f → re-check notes b4ea2eb). Authority: owner "ok ham fihal isi laptop pr test kren gay" (2026-12-13). Merge under AGENTS.md by the Master. Main also carries docs 1847397 (POS screen v2 plan); POS-4 is not merged yet.

## What

- `deploy/laptop-test/test-laptop.ps1` + README: runs a separate TEST copy on the owner's laptop — database `itp_test` (roles itp_test_owner / itp_test_app) in his existing Docker PostgreSQL, API on http://127.0.0.1:3100 (127.0.0.1, not localhost, so the sign-in cookie does not clash with the dev copy). Never reads `backend/.env`, never touches `erp_local` (hard guards Assert-TestDatabaseName, Assert-SafeSql, Assert-TestUrl), secrets random and kept in git-ignored `.local/` with user-only ACL, SQL via docker exec stdin. Git: fetch + merge --ff-only on a clean main only. No docker compose call (compose reads backend/.env).
- Switches `-Reset` (typed "DELETE TEST"; drops itp_test and the setup stamp only), `-NoStart`, `-Port`, `-LoadDemo`, `-SkipUpdate`, `-CleanInstall`. Owner login offered while none exists; demo data offered on a new DB or unfinished setup (default No on an existing DB).
- `check-powershell.mjs` rule 9 guards the script statically (no erp_local, no npm run migrate, no destructive Git/Docker, only the stamp may be deleted).

## Verification

Static check OK (10 files). Review PASS WITH NOTES (role/DB SQL on PG16 with CRLF, dotenv isolation with a decoy backend/.env, node-pg-migrate as NOSUPERUSER owner, runtime grants) → fixes → re-check PASS; mutation tests of the static guards. **Not run on real Windows PowerShell 5.1** (ACL code, native argument quoting, Ctrl+C, docker stdin): first run on the owner's laptop is the real test.

## In progress / next

1. POS-4: QA PASS WITH NOTES + Security PASS WITH NOTES; fixes + merge of main running, then combined re-check, merge, push.
2. POS-5 contract 2f8f2c0 + owner answers O-2/O-3/O-6/O-16 (2026-12-13) being applied; Security design review running. PUR-1 contract revision and RCP-1 + PRD-0 contract running.
3. Owner items: plain-HTTP acceptance before installation; PKQ-26, PKQ-15/16; revoke the old API key in backend/.env; domain auto-renew (expires 2027-02-23).
