# Current Handoff — RCP-1 + PRD-0 recipes, department stock locations, Upper Kitchen batches — fast-forwarded to main 369a132

## Project status at a glance (read this first — no need to read old chats)

_Updated by the Master after every merge. Last update: 2026-12-14 (RCP-1 merged; owner dashboard research added)._

**On main (done, pushed to GitHub):**
- Platform: users, login, roles, per-user permissions; notifications (in-app + phone push); data import; demo data; local-server install scripts; nightly backup + restore test; laptop test copy (`deploy/laptop-test`, `Run-Laptop-Test.cmd` on the owner's laptop).
- Inventory: items, units, brands/packs, suppliers, locations, POs, goods receiving, transfers, stock ledger, minus-stock list, kitchen demands, daily counts.
- POS-1 orders · POS-2 department kitchen screens + STATION login · POS-3 bill, payments, Pay & Send, shifts, customer credit · POS-4 delivery areas, riders, hand-over, receipt at any POS, rider-late alert, day close with riders out.
- RCP-1 + PRD-0: recipes per size/add-on with versions and Owner approval (PKQ-26), department → kitchen stock location, Upper Kitchen WIP batch entry and reversal (migration 202612160030).
- Governance: combined QA + Security review gate except money changes (AGENTS.md gate 4, decision 2026-12-14).

**Built, in final review / waiting to merge (merge order matters for migrations):**
1. PUR-1 — Purchaser phone app, bill photos, Store Keeper receive. Branch `feat/pur-1` (head 622bb34). Migration 202612170010. Next to land: merge main → combined re-check of what changed → fast-forward.
2. POS-5 — discounts, cancellations + spares, refunds, approvals, rider write-off + debt, day-close report. Branch `feat/pos-5`. Build-review fixes in progress (incl. a platform deadlock fix for concurrent dine-in Send/Done found by QA, also present on main). Its migration 202612160010 is now BELOW main's highest → rename it above main's highest at merge time (e.g. 202612180010) and re-run its tests. Money slice: two separate reviewers.

**Next (one slice per chat, max 2 chats at once):**
1. POS-6 — stock deducted at Ready by recipe from the department's location (needs POS-5 on main; RCP-1 is on main). Plan: pos-kds-purchaser-plan.md Part C; interface in rcp-1-prd-0-contract.md §9; spare rules in pos-5-contract.md.
2. PUR-2 — Purchaser next part (needs PUR-1 on main; owner questions PKQ-15, PKQ-16 open — use recommended defaults if unanswered).
3. DASH-1 — Owner dashboard (owner PKQ-81/82: today's sales live, cash and riders, approvals and alerts, day/week/month charts; after POS-6, before the trial). Start from docs/research/owner-dashboard-research-2026-12-14.md (its owner questions D1–D6 go to the owner first).
4. Installation on the restaurant server PC (owner approvals first: plain HTTP on LAN, PostgreSQL 17 / Node 24 / Git install) → real data entry → store trial.
5. After the trial: UX-1 / POS-7 (new POS design and themes, ADR-0024), UX-2, POS-8, CID-1, CRM-1.

**Owner items still open:** run `Run-Laptop-Test.cmd`; revoke the old OpenAI key in backend/.env; turn on auto-renew for idealtastypoint.com (expires 2027-02-23); plain-HTTP acceptance before installation; PKQ-15, PKQ-16, PKQ-71, PKQ-80 (defaults in force); PKQ-53..56, 58..65 (after trial); O-24 customer data retention.

**How a new chat starts:** read AGENTS.md, this section, OWNER-QUESTIONS.md and the slice's plan/contract; work on its own branch; reply to the owner in Roman Urdu; keep agents and test runs to the minimum (token discipline).

---

Date: 2026-12-13 to 2026-12-14. Branch `feat/rcp-1` (contract rev 1 7616c98 → rev 3b 1d75580 after design reviews; backend and frontend built in parallel; integrated 05d1813; review fixes 8cfadae..8c25477; main 46f78dc merged 369a132). Authority: owner-approved plan; owner answers PKQ-26, PKQ-72 to PKQ-76 (2026-12-13). Merge under AGENTS.md by the Master.

## What

- Migration `202612160030_inventory_recipes_production`. **Upgrade:** run the migration and re-run `runtime-grants.sql`. Owner approval needed for `erp_local`.
- Recipes per menu size / add-on (deals have none), lines in base unit or pack (stored base quantity and factor), versions that never change; first version by Owner/Manager direct, every later non-Owner change waits for an Owner's in-app approval with fresh figures (recipe.approve Owner-only); "copy from another size"; cost only with purchase.view; My changes for proposers.
- POS department → one KITCHEN stock location (no change while a business day is open; location.view needed to link); base-unit change refused for an item in a recipe.
- Upper Kitchen batch entry for WIP items (phone), Idempotency-Key, reversal same day by Kitchen, later Owner/Manager; Owner/Manager batches and approval items reversible only by Owner/Manager; transfer to department prefilled. Kitchen seeded with production.batch.view only (Owner grants Record batches).
- POS-6 write interface specified (§9), not built. Also fixed: VAPID private key padded to 32 bytes (main bug).

## Verification

Backend 83 files / 1689 tests; frontend 108 files / 1279 tests; db:reference up to date; races file 5/5 repeated. Speed at contract volume: all p95 < 75 ms API; save on screen 134–257 ms.

## Independent review

- Design reviews of the contract (FAIL → rev 2 → PASS WITH NOTES → rev 3/3b PASS WITH NOTES). Build: Security PASS WITH NOTES, QA PASS WITH NOTES on 05d1813 → fixes → combined QA + Security re-check **PASS** on 8c25477; merged-head check of 369a132 PASS (docs-only main changes). Reviewers are Claude agents like the implementers.
- Notes: untouched pack line above 100 000 base would be refused (unrealistic); an old 31-byte VAPID key must be regenerated with `npm run push:keys`. Docs still to update per contract §16 (MODULE-BOUNDARIES RP-3, ADR-0019 Q-046 extension, ADR-0018 note, P1a contract) — small docs follow-up.

---

## Previous handoff — POS-4 riders and delivery (areas, charges, hand-over, receipt at any POS, rider late alert, day close with riders out) — fast-forwarded to main ee78d94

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
