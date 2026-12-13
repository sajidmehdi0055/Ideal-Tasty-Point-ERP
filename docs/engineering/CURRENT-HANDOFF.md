# Current Handoff — PUR-1 Purchaser app, bill photos, Store Keeper receive — fast-forwarded to main c1de6af

## Project status at a glance (read this first — no need to read old chats)

_Updated by the Master after every merge. Last update: 2026-12-14 (PUR-1 merged)._

**On main (done, pushed to GitHub):**
- Platform: users, login, roles, per-user permissions; notifications (in-app + phone push); data import; demo data; local-server install scripts; nightly backup + restore test; laptop test copy (`deploy/laptop-test`, `Run-Laptop-Test.cmd` on the owner's laptop).
- Inventory: items, units, brands/packs, suppliers, locations, POs, goods receiving, transfers, stock ledger, minus-stock list, kitchen demands, daily counts.
- POS-1 orders · POS-2 department kitchen screens + STATION login · POS-3 bill, payments, Pay & Send, shifts, customer credit · POS-4 delivery areas, riders, hand-over, receipt at any POS, rider-late alert, day close with riders out.
- RCP-1 + PRD-0: recipes per size/add-on with versions and Owner approval (PKQ-26), department → kitchen stock location, Upper Kitchen WIP batch entry and reversal (migration 202612160030).
- PUR-1: Purchaser phone app (assigned POs with stock and prices, purchases with bill photos, metadata stripped, back-dated up to 2 days), Manager list and links, Store Keeper sees the chosen PO's purchaser entries unticked and its photos while receiving, item Urdu names (migration 202612170010). On the server PC check the photo folder rights (LOCAL-SERVER.md). Store Keeper needs receiving permissions granted by the Owner (not in its defaults).
- Owner dashboard research (docs/research/owner-dashboard-research-2026-12-14.md), PKQ-81/82.
- Governance: combined QA + Security review gate except money changes (AGENTS.md gate 4, decision 2026-12-14).

**Built, in final review / waiting to merge:**
1. POS-5 — discounts, cancellations + spares, refunds, approvals, rider write-off + debt, day-close report. Branch `feat/pos-5`. Build-review fixes in progress (live-row size degrade, notification payload by bytes, plus a platform deadlock fix for concurrent dine-in Send/Done found by QA — also present on main). Its migration 202612160010 is BELOW main's highest (202612170010) → rename it above (e.g. 202612180010) when it lands and re-run its tests. Money slice: two separate reviewers.

**Next (one slice per chat, max 2 chats at once):**
1. POS-6 — stock deducted at Ready by recipe from the department's location (needs POS-5 on main; RCP-1 is on main). Plan: pos-kds-purchaser-plan.md Part C; interface in rcp-1-prd-0-contract.md §9; spare rules in pos-5-contract.md.
2. PUR-2 — Purchaser next part (PUR-1 is on main — can start now; owner questions PKQ-15, PKQ-16 open — use recommended defaults if unanswered).
3. DASH-1 — Owner dashboard (owner PKQ-81/82: today's sales live, cash and riders, approvals and alerts, day/week/month charts; after POS-6, before the trial). Start from docs/research/owner-dashboard-research-2026-12-14.md (its owner questions D1–D6 go to the owner first).
4. Installation on the restaurant server PC (owner approvals first: plain HTTP on LAN, PostgreSQL 17 / Node 24 / Git install) → real data entry → store trial.
5. After the trial: UX-1 / POS-7 (new POS design and themes, ADR-0024), UX-2, POS-8, CID-1, CRM-1.

**Owner items still open:** run `Run-Laptop-Test.cmd`; revoke the old OpenAI key in backend/.env; turn on auto-renew for idealtastypoint.com (expires 2027-02-23); plain-HTTP acceptance before installation; PKQ-15, PKQ-16, PKQ-71, PKQ-80 (defaults in force); PKQ-53..56, 58..65 (after trial); O-24 customer data retention.

**How a new chat starts:** read AGENTS.md, this section, OWNER-QUESTIONS.md and the slice's plan/contract; work on its own branch; reply to the owner in Roman Urdu; keep agents and test runs to the minimum (token discipline).

---

Date: 2026-12-12 to 2026-12-14. Branch `feat/pur-1` (contract 734701a → rev 3 + addendum 123d75e after design reviews; backend and frontend built in parallel; integrated 46ab804; review fixes 5035224..3ccaa24 and c945e0d..622bb34; main f0e55fb and ac57991 merged 468610e / c1de6af). Authority: owner-approved plan, ADR-0020 D-05 (+ update), owner answers PKQ-77 to PKQ-79. Merge under AGENTS.md by the Master.

## What

- Migration `202612170010_purchaser_pur1` (role PURCHASER, 7 codes, item_master.name_ur, purchaser purchases/lines/photos, receipt link; role lists widened). **Upgrade:** run the migration and re-run `runtime-grants.sql`. Owner approval needed for `erp_local`.
- Purchaser phone screens (English with item Urdu names): My orders, PO with stock and last prices, record purchase (shop from list or typed, bill number or "Bill nahi mila" with reason, up to 4 photos, back-dated up to 2 days with both dates), drafts, My purchases. Manager: Purchaser purchases list, tiles, link to receipt, cancel. PO assign / reassign (live), PO date locked once a purchase is submitted.
- Bill photos: client downscale, server metadata stripping (JPEG/PNG/WebP, no EXIF/GPS/XMP/thumbnails), SHA-256 on serve, limits (1 upload per user, 2 server-wide, 60 s deadlines, hourly/daily caps, 8 per purchase, disk floor), serving cap 4/user 8 server-wide; folder rights + junction-safe backup/restore scripts (Windows parts statically checked only).
- Store Keeper receive: the chosen PO's purchaser entries unticked by default, its bill photos while the PO is open (404 after RECEIVED/cancel), receipt linked in the same transaction.

## Verification

Backend 93 files / 1812 tests; frontend 115 files / 1344 tests; db:reference up to date; PowerShell static check 13 files. Speed at contract volume (quiet machine): GET /orders p95 27 ms, order with stock 65 ms, save purchase 50 ms, live < 0.5 s.

## Independent review

- Design: Security review PASS WITH NOTES → rev 2 re-check PASS WITH NOTES → rev 3. Build: QA PASS WITH NOTES; Security FAIL (upload slot leak) → fixes → combined re-check PASS WITH NOTES (serving slots held by a non-reading client) → fix → combined re-check of the merged head **PASS** on c1de6af. Reviewers are Claude agents like the implementers.
- Notes: Store Keeper role does not include receiving permissions by default (Owner grants them); full-path robocopy calls not caught by the static check (none exist); a near-5 MiB photo needs ~85 KB/s within the 60 s deadline. Verify NTFS rights on the server PC before the trial (LOCAL-SERVER.md).

---

## Previous handoff — RCP-1 + PRD-0 recipes, department stock locations, Upper Kitchen batches — fast-forwarded to main 369a132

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
