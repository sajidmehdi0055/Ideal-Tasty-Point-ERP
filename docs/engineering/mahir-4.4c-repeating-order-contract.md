# Mahir parity slice 4.4 Part C — Repeating order ("kacha order")

Status: contract for build. Rule: PKQ-161 in [OWNER-QUESTIONS.md](OWNER-QUESTIONS.md) (software makes a draft on the order's days, Owner / Manager confirm, nothing goes to the supplier); day = Asia/Karachi calendar day (PKQ-164). Outline: [4.4 Part A contract](mahir-4.4-supplier-ledger-contract.md) 9; patterns, idempotency and error mapping as Part A 5 and [Part B](mahir-4.4b-price-list-contract.md) 3–4. Picture: `docs/design/mahir-4.4/Repeat.dc.html` (wins on layout).
Module: Inventory (purchasing). No permission code is added (Phase 7 owns permissions). Creates a PO only when a person confirms, through the existing PO create path; no payment, bill, balance, stock quantity or stock value changes: one combined QA + Security reviewer is enough (Lean rule 1 does not apply: new tables); the Master may still choose two.

## 1. Scope
**Built:** repeating order per supplier (weekdays + lines: pack, quantity, optional rate); create, change (new version), stop, history; the day's draft made by the software; "Kache order" list with "Dekhein aur confirm karein" (normal PO dialog, prefilled) and "Is dafa nahi"; open-draft count banner on the Purchase Orders page.
**Not touched:** PO table, statuses, numbering, editing, receiving, bills, payments, price list, rate comparison, Reorder / demand, notifications module, permissions catalog and seeds. Nothing is sent to a supplier.

## 2. Decisions (DEFAULT = Architect, not asked; owner may change)
| # | Rule | Status |
|---|---|---|
| D-1 | Draft is made **on demand**, no daemon / timer / dependency: every read of the repeating-order list, a draft, or the open-draft count (also the PO page banner) first calls `inventory_make_repeat_drafts(branch)`. Exactly one draft per order and business day (unique key, race-proven). "Bana" shows the time it was made (first read that day) | DEFAULT |
| D-2 | Missed days (nobody opened the screens, server off): **no back-fill**; only today's draft is ever made | brief DEFAULT |
| D-3 | Only **today's** open draft is confirmed or skipped. An undecided draft of an earlier day, or of an order stopped today, is `LAPSED` (history only) | DEFAULT |
| D-4 | Draft line rate = agreed rate in force on the draft's day (Part B `supplier_price_period`) else the rate typed in the repeating order, else empty; shown with a chip "Price list" / "Repeating order". Without `supplier.price.view` the agreed rate is never sent (Part B D-7): rate = typed rate | brief + DEFAULT |
| D-5 | Inactive: supplier inactive → no draft that day, order row shows "Supplier band hai"; item or pack inactive → line greyed with reason, not prefilled; no active line at all → no draft, row shows "Koi item chalu nahi". Create / change refuse an inactive supplier, item or pack (409); stop is always allowed | DEFAULT (as Part B D-4) |
| D-6 | One running order per supplier; supplier fixed; stop is final (to restart, make a new one) | DEFAULT (picture: "Repeating order: <supplier>") |
| D-7 | A draft keeps the version it was made from; a change applies from the next draft | DEFAULT |
| D-8 | Confirm = existing `POST /purchase-orders` + `repeat_draft_id`, same transaction; lines, quantities, rates editable as in any PO; supplier must be the draft's; not together with `demand_line_ids`. Double confirm → one PO (DB key), the other 409 with the PO id | brief + DEFAULT |
| D-9 | No push / bell notification in Part C (module never reads Inventory tables; drafts are made on read, so a push needs a delayed-event chain = not cheap). The open-count banner replaces it | DEFAULT, OPEN Q |

## 3. Data — `backend/migrations/202612310410_inventory_repeating_order.sql` (built, proven) + `runtime-grants.sql` block
Insert-only tables: `repeat_order` (identity), `repeat_order_version` (`version_no`, `stopped`, `days_mask` smallint: bit isodow−1, Pir = 1 … Itwar = 64, 0 only for a stop, `reason` only on stop, request key / hash), `repeat_order_line` (`line_no` 1–100, `pack_variant_id` unique per version, `quantity numeric(18,6) > 0`, `rate numeric(18,6)` NULL or > 0), `repeat_order_draft` (unique `repeat_order_id + business_date`), `repeat_order_draft_decision` (PK `draft_id`; `CONFIRMED` + unique `purchase_order_id`, or `SKIPPED` + optional `reason`). Views: `repeat_order_current` (newest version), `repeat_order_draft_line` (rate / `rate_source` AGREED|TYPED|NONE / `agreed_rate` / `typed_rate` / `skip_reason` ITEM_INACTIVE|PACK_INACTIVE), `repeat_order_draft_state` (`state` OPEN|CONFIRMED|SKIPPED|LAPSED). Functions: `inventory_repeat_order_block(order, date)` → NULL or `STOPPED|NOT_DUE|SUPPLIER_INACTIVE|NO_ACTIVE_LINE|NOT_FOUND` (one source for guard, maker and API); `inventory_make_repeat_drafts(branch)` → drafts made.
App inserts: order `id, branch_id, supplier_id, created_by`; version `id, repeat_order_id, branch_id, version_no (= expected + 1), stopped, days_mask, reason, created_by, request_key, request_hash`; lines `id, version_id, branch_id, line_no, pack_variant_id, quantity, rate` (same transaction as the version); decision `draft_id, branch_id, decision, purchase_order_id, reason, created_by` (CONFIRMED only in the PO's own transaction). Stamped by guards: created_at, created_role, item_id, brand_id, draft version_id / business_date. Audit `repeat_order_audit` (REPEAT_CREATE / CHANGE / STOP with lines, before = previous version; DRAFT_CONFIRM / SKIP) is written by the database. Guard prefixes: `SUPPLIER_NOT_FOUND`, `SUPPLIER_INACTIVE`, `REPEAT_ORDER_EXISTS`, `REPEAT_ORDER_NOT_FOUND`, `REPEAT_ORDER_CHANGED`, `REPEAT_ORDER_STOPPED`, `PACK_VARIANT_NOT_FOUND`, `PACK_INACTIVE`, `REPEAT_DRAFT_NOT_POSSIBLE`, `REPEAT_DRAFT_NOT_FOUND`, `REPEAT_DRAFT_DECIDED`, `REPEAT_DRAFT_NOT_OPEN`, `REPEAT_DRAFT_SUPPLIER_MISMATCH`, `ACTOR_INVALID` (service checks first, maps the prefix, never returns raw text). READ COMMITTED only. Down refuses once any row exists. Deploy: stop API, backup, migrate, re-run `runtime-grants.sql`, start.

## 4. API — `/api/inventory` (branch from session; other branch = 404 / absent; quantities and rates decimal strings; `days` = ISO weekdays `[1..7]`, 1 = Pir … 7 = Itwar, sorted, unique, ≥ 1; strict bodies; writes need `Idempotency-Key` as Part A 5 except confirm)
Shapes: `Pack`, `Who` as Part B. `RLine { line_no, item: { id, code, name }, pack: Pack, quantity, rate|null }`. `Today { state: 'NOT_DUE'|'OPEN'|'CONFIRMED'|'SKIPPED'|'LAPSED'|'BLOCKED', block_reason: 'SUPPLIER_INACTIVE'|'NO_ACTIVE_LINE'|null, draft_id|null }`. `ROrder { id, supplier: { id, name, active }, version_no, stopped, stop_reason, days, lines: RLine[], estimate (Σ quantity × rate of lines with a rate; SQL), today: Today, created: Who, changed: Who }`. `DLine = RLine + { rate_source: 'AGREED'|'TYPED'|'NONE', skip_reason|null }`. `Draft { id, repeat_order_id, supplier, business_date, made_at, state, item_count (usable), estimate, decision: { decision, reason, purchase_order: { id, po_number }|null, by: Who }|null, lines: DLine[] }` (list rows omit `lines`).

| Route | Permission | Request → answer; errors |
|---|---|---|
| `GET /repeating-orders` | `po.view` | `?status=RUNNING (default)\|STOPPED\|ALL` → `{ today, drafts: Draft[] (today's, OPEN first, no lines), orders: ROrder[] (supplier name order) }` |
| `GET /repeating-orders/open-count` | `po.view` | → `{ today, open }` (banner) |
| `GET /repeating-orders/:id` | `po.view` | → `ROrder + { versions: [{ version_no, stopped, days, reason, lines, created: Who }] (newest first) }`; 404 `REPEAT_ORDER_NOT_FOUND` |
| `POST /repeating-orders` | `po.manage` | `{ supplier_id, days, lines: [{ pack_variant_id, quantity, rate? }] 1–100, packs unique }` → 201 `ROrder`. 404 `SUPPLIER_NOT_FOUND`, `PACK_VARIANT_NOT_FOUND`; 409 `REPEAT_ORDER_EXISTS` (`repeat_order_id`), `SUPPLIER_INACTIVE`, `PACK_INACTIVE` (`line_no`) |
| `PUT /repeating-orders/:id` | `po.manage` | `{ expected_version, days, lines }` → 200 `ROrder`; 404; 409 `REPEAT_ORDER_CHANGED` (`current_version`), `REPEAT_ORDER_STOPPED`, `SUPPLIER_INACTIVE`, `PACK_INACTIVE` |
| `POST /repeating-orders/:id/stop` | `po.manage` | `{ expected_version, reason? (1–500) }` → 200 `ROrder`; 409 `REPEAT_ORDER_CHANGED`, `REPEAT_ORDER_STOPPED` |
| `GET /repeating-orders/drafts/:draftId` | `po.view` | → `Draft` with lines; 404 `REPEAT_DRAFT_NOT_FOUND` |
| `POST /repeating-orders/drafts/:draftId/skip` | `po.manage` | `{ reason? (1–500) }` → 200 `Draft`; same user + same body again → 200 same; else 409 `REPEAT_DRAFT_DECIDED` (`decision`, `purchase_order_id`), `REPEAT_DRAFT_NOT_OPEN` |
| `POST /purchase-orders` (changed) | `po.manage` (as today) | + optional `repeat_draft_id`; 400 `INVALID_PURCHASE_ORDER` if with `demand_line_ids`; 404 `REPEAT_DRAFT_NOT_FOUND`; 409 `REPEAT_DRAFT_DECIDED` (`purchase_order_id`), `REPEAT_DRAFT_NOT_OPEN`; 400 `REPEAT_DRAFT_SUPPLIER_MISMATCH`. Answer = the normal PO view; on error no PO is saved |

## 5. Screens
- `/repeating-orders` (sidebar under Purchasing after Purchase Orders, `po.view`): as the picture — note, "Naya repeating order" (`po.manage`), banner "Aaj N kache order bane hain", drafts table (Supplier, Bana, Items, Andazan Rs, buttons), orders list; editor with day chips Pir … Itwar, lines Item / Pack / Miqdar / Rate (Rs) / Rs, Kul, "Band karein", "Save karein", history. Without `po.manage` the buttons are hidden.
- "Dekhein aur confirm karein" opens the existing `PurchaseOrderFormDialog` prefilled from `GET drafts/:id`: supplier locked, order date today, usable lines with quantity and rate (rate chip per D-4), skipped lines listed above with their reason; save sends `repeat_draft_id`. On 409 DECIDED open that PO.
- Purchase Orders page: banner with `open-count` (> 0) linking to `/repeating-orders`.

## 6. Permissions (no new code)
`po.view` (Owner; Manager seeded in `202612090003`): see page, drafts, history, banner (the read makes today's drafts). `po.manage` (Owner; Manager seeded): create, change, stop, skip, confirm. Agreed rate only with `supplier.price.view`. Phase 7 may move these screens to their own codes later.

## 7. Acceptance
1. Owner / Manager create, change, stop; stale version 409; one running order per supplier; old versions stay; each write one audit row; retry with the same key = one record. Without `po.manage` 403; without `po.view` 403.
2. On a chosen weekday the first read makes the draft; parallel reads make one; other days, stopped, inactive supplier, no active line: none (reason shown). No back-fill (test with a fixed clock or DB date).
3. Draft lines: agreed rate wins on its day, else typed, chip correct; no agreed rate leaks without `supplier.price.view`; inactive item / pack greyed and not prefilled.
4. Confirm creates a normal PO (edited quantities kept) and the decision in one transaction; double confirm one PO; mismatched supplier / lapsed / skipped draft refused and no PO saved. Skip works once.
5. Other branch: 404 / absent everywhere; the maker never touches another branch.
6. Picture check against `Repeat.dc.html` (Lean rule 6).
**Old tests that legitimately change:** newest-migration lists in `tests/integration/item-postgres.test.ts`, `pos5-migration-postgres.test.ts`, `pos6-db-postgres.test.ts`; PO create schema tests asserting the exact allowed keys; sidebar / nav snapshots; PurchaseOrderFormDialog / PurchaseOrdersPage tests that count API calls; generated `docs/reference/*`. Everything else must pass unchanged.

## 8. Who writes what
- **Architect / Master only:** the migration, `backend/scripts/runtime-grants.sql`, this contract.
- **Backend:** `backend/**` else. New `inventory/domain/repeat-order.ts`, `application/repeat-order-{service,repository}.ts`, `persistence/pg-repeat-order-repository.ts`, `api/repeat-order-routes.ts`; changed PO domain schema, PO service / pg repository create (decision insert in the same transaction), app wiring, `docs/reference/*`, `backend/README.md` (upgrade note).
- **Frontend:** `frontend/**`. New `features/purchasing/repeating-orders/` (page, editor, api); changed `PurchaseOrderFormDialog` (prefill + `repeat_draft_id`), Purchase Orders page banner, nav. Codes against section 4, mocks it until the backend is ready.

## 9. Build and review record

On main ad68d2f4: contract and migration e26a8f44, frontend 7b85195a, backend 58bfdd0d. One combined QA + Security reviewer (creates a PO only on confirm; no money or stock change): FAIL on 58bfdd0d (BLOCKER null estimate crashed the screen; MAJOR a migration list missing in uom-brand-pack test; MINOR the draft maker could fail a read at midnight or after a switch-off), fixed in 9955a127, 3fe0dcf5, 1764b32b; re-check PASS on 1764b32b. Full suites on 1764b32b: backend typecheck, lint, build, 192 files / 2869 tests; frontend typecheck, lint, build, 179 files / 2158 tests. Accepted layout notes: the editor is a dialog, "Bana" shows date and time, decided drafts stay in the list with chips; no per-line Rs in the editor (API gives the order total only). No permission code added (Phase 7). Upgrade: re-run `runtime-grants.sql` after the migration.
