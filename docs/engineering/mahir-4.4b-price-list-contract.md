# Mahir parity slice 4.4 Part B — Supplier price list and rate comparison

Status: contract for build. Rules: PKQ-160 in [OWNER-QUESTIONS.md](OWNER-QUESTIONS.md); outline in [4.4 Part A contract](mahir-4.4-supplier-ledger-contract.md) 9 (patterns, idempotency, CSV, error mapping as there). Pictures: `docs/design/mahir-4.4/PriceList.dc.html`, `Comparison.dc.html`, `Accountant.dc.html` (pictures win on layout).
Module: Inventory (purchasing) + Identity (two codes). Touches purchase rates shown at PO and receiving, not money or stock: one combined QA + Security reviewer is enough (Lean rule 1 does not apply: new table); the Master may still choose two.

## 1. Scope
**Built:** agreed rate per supplier + pack (the pack fixes item and brand) with a start date; change from a new date, stop, history; price list screen with CSV; agreed rate prefill + info note in the PO dialog and the receiving (bill) dialog; rate comparison extended (date range, agreed rate, min / max / last purchase, cheapest first, CSV).
**Not touched:** saved bills, POs, purchase records, item cost, 4.1 levels (last / min / max of item lists), the INV-18 "pichli rate se" badge, who may create POs or receive. The agreed rate is never stored on a PO or bill; nothing blocks a save.

## 2. Decisions (DEFAULT = Architect, not asked; owner may change)
| # | Rule | Status |
|---|---|---|
| D-1 | Key = branch + supplier + pack. Versions are insert-only; the rate in force on day D = the version with the latest start date ≤ D (same start date: the higher version wins = correction). rate NULL = "stopped" from that date | PKQ-160 + DEFAULT |
| D-2 | Start date today (Asia/Karachi) or later, at most 366 days ahead; no back-dating, so no past day's answer ever changes | brief DEFAULT + DEFAULT (366) |
| D-3 | Stop needs a rate in force on its date; it also cancels a future rate of the same date. First version cannot be a stop | DEFAULT |
| D-4 | New rate refused for an inactive supplier, item or pack (409); stop always allowed | DEFAULT (as Part A D-6) |
| D-5 | "Last bill rate" of a price-list row = newest purchase record of that supplier + pack dated within the row's own period (start ≤ date < end). Before the first bill: "Bill nahi aaya". Difference = last bill rate − agreed rate, per pack | DEFAULT (board "Bill nahi aaya") |
| D-6 | Prefill only fills an empty rate field, never overwrites one (typed or prefilled); date = today | DEFAULT |
| D-7 | Without `supplier.price.view` a user gets no agreed rate anywhere: no prefill, no note, no column; the dialogs behave exactly as today (incl. the last-rate prefill of reorder / demand). A Store Keeper granted receiving therefore sees only what he sees today | DEFAULT (no leak) |
| D-8 | Comparison: dates filter only `supplier_breakdown`; header stats (last 3) unchanged because receiving uses `current_rate`. Agreed rate column = in force today | DEFAULT |

## 3. Data — `backend/migrations/202612310400_inventory_supplier_price_list.sql` (built, proven)
Table `supplier_price` (insert-only; `rate numeric(18,6)` per pack, NULL = stop; `version_no`; `start_date`; `note`; request key / hash). View `supplier_price_period` (`replaced`, `end_date` exclusive) is the **only** source of "which rate when": in force on D ⇔ `NOT replaced AND start_date <= D AND (end_date IS NULL OR D < end_date)`; `rate IS NULL` there = none. List, lookup, comparison and the guard read only it. No rate arithmetic in TypeScript; differences come from SQL.
The application inserts `id, branch_id, supplier_id, pack_variant_id, version_no (= expected_version + 1), rate, start_date, note, created_by, request_key, request_hash`. Stamped by the guard: `item_id`, `created_role`, `created_at`. Audit `supplier_price_audit` (PRICE_SET / PRICE_CHANGE / PRICE_STOP, before = previous version) is written by the database; the app writes none. Guard prefixes: `SUPPLIER_PRICE_OWNER_MANAGER_ONLY`, `PACK_VARIANT_NOT_FOUND`, `SUPPLIER_PRICE_DATE_IN_PAST`, `SUPPLIER_PRICE_DATE_TOO_FAR`, `SUPPLIER_PRICE_CHANGED`, `SUPPLIER_INACTIVE`, `PACK_INACTIVE`, `SUPPLIER_PRICE_NOT_IN_FORCE` (service checks first, maps the prefix, never returns raw text). READ COMMITTED only (Part A lock function). Down refuses once any rate or override of the new codes exists. Deploy: stop API, backup, migrate, re-run `runtime-grants.sql`, start.

## 4. API — `/api/inventory` (branch from session; other branch = 404 / absent; rates as decimal strings, 6 places as stored, screens show 2; dates `YYYY-MM-DD`; strict bodies)
Shapes:
- `Pack { id, brand: { id, name }, uom_name, conversion_factor }`; `Who { name, role, at }`
- `PriceRow { id, supplier: { id, name, active }, item: { id, code, name }, pack: Pack, version_no, current_version, kind: 'RATE'|'STOP', rate: string|null, start_date, end_date: date|null (exclusive), state: 'IN_FORCE'|'UPCOMING'|'OLD'|'REPLACED', upcoming: { rate: string|null, start_date }|null (TODAY view only), last_bill: { rate, date }|null, difference: string|null (signed, bill − agreed; null without bill or for STOP), note, created: Who }`
- `PriceHistory { supplier, item, pack, current_version, in_force_today: { rate, start_date }|null, versions: PriceRow[] (newest version first) }`

| Route | Permission | Request → answer; errors |
|---|---|---|
| `GET /supplier-prices` | `supplier.price.view` | `?view=TODAY (default)\|ALL\|DIFFERENT &item_id &supplier_id` → `{ today, rows: PriceRow[] }`. TODAY: per key the version in force today if it has a rate, else its next UPCOMING rate; keys with neither hidden. ALL: every version. DIFFERENT: TODAY rows with `difference` ≠ 0. Order item name, pack, supplier name, start date desc. 400 `SUPPLIER_PRICE_LIST_TOO_LARGE` (> 5000, `max_rows`) |
| `GET /supplier-prices/export.csv` | same | same query; columns of the board + state |
| `GET /supplier-prices/history` | same | `?supplier_id&pack_variant_id` → `PriceHistory` (`current_version` 0, `versions: []` when none); 404 `SUPPLIER_NOT_FOUND`, `PACK_VARIANT_NOT_FOUND` |
| `GET /supplier-prices/in-force` | same | `?supplier_id &pack_variant_id=a,b (1–100) &date? (default today)` → `{ date, rates: [{ pack_variant_id, rate, start_date }] }` only packs with a rate; unknown / other-branch packs simply absent; 400 on bad ids |
| `POST /supplier-prices` | `supplier.price.manage` + `Idempotency-Key` | `{ supplier_id, pack_variant_id, rate: string (positiveDecimalSchema)\|null (= stop), start_date, expected_version (0 = first), note? (1–500) }` → 201 `PriceHistory`. 400 `INVALID_SUPPLIER_PRICE` (`reason`: `DATE_IN_PAST`, `DATE_TOO_FAR`); 404 `SUPPLIER_NOT_FOUND`, `PACK_VARIANT_NOT_FOUND`; 409 `SUPPLIER_INACTIVE`, `PACK_INACTIVE`, `SUPPLIER_PRICE_CHANGED` (`current_version`), `SUPPLIER_PRICE_NOT_IN_FORCE`; idempotency 400 / 409 and replay as Part A 5 |
| `GET /purchases/rate-comparison` (changed) | `purchase.view` | + `&date_from &date_to` (optional; 400 `INVALID_DATE_RANGE` if from > to). `supplier_breakdown[]` + `min_rate, max_rate, last_purchase_date` and, **only with `supplier.price.view`**, key `agreed_rate: string\|null`; with that code suppliers with an agreed rate today and no purchase in range are added (`purchase_count` 0, rates and date null, so `latest_rate`/`average_rate` become `string\|null`). Order `latest_rate` asc nulls last, then name. Still one breakdown query |
| `GET /purchases/rate-comparison/export.csv` (new) | `purchase.view` | same query, same repository call, `csvFile` |

## 5. Screens
- `/price-list` (sidebar under Purchasing after Supplier payments, `supplier.price.view`): filters item, supplier, "Aaj ke rate / Purane rate bhi / Sirf jahan bill ka rate alag hai" (TODAY / ALL / DIFFERENT); columns Item, Supplier, Pack, Tay rate, Kab se, Aakhri bill, Farq chip ("40 zyada" / "100 kam" / "Barabar" / "Bill nahi aaya"); CSV. With `.manage`: "Naya rate" dialog (supplier, item, pack, rate, from date default today, note), row "Rate badlein" (prefilled key, `expected_version = current_version`), "Band karein" (date), history.
- PO dialog and receiving dialog (direct and against PO), only with `supplier.price.view` and a supplier chosen: one `in-force` call per supplier + pack set (debounced as the rate lookup); empty rate fields get the agreed rate. Rate typed ≠ agreed → info note (never an error, save unchanged): receiving "Rate alag hai. Tay rate X hai, bill mein Y. N <pack unit> par Rs Z zyada|kam." PO: "… yahan Y. …". Z = |amount(N, Y) − amount(N, X)| with the existing exact `lineAmount` helper; without a quantity only the first two sentences.
- Rate comparison (existing view on Purchases & Rates): Kab se / Kab tak, columns Supplier, Tay rate (only with the code), Aakhri rate, Kam se kam, Zyada se zyada, Average, Kitni dafa, Aakhri khareed; chip "Sab se sasta" on the first row with a last rate; CSV.

## 6. Permissions (group "Price list")
| Code | Requires | Owner | Manager | Accountant | Cashier | Store Keeper |
|---|---|---|---|---|---|---|
| `supplier.price.view` see price list, agreed rate in PO / receiving / comparison | `purchase.view` | ✔ | ✔ | ✔ | – | – |
| `supplier.price.manage` set, change, stop a rate | `supplier.price.view` | ✔ | ✔ | never | never | never |
`.manage` joins `OWNER_MANAGER_ONLY_CODES` (as `purchase.return`; on / off for the Manager in Roles & permissions as the board says; the DB column check repeats it). `.view` is an ordinary on / off code. Kitchen, Station: nothing.

## 7. Acceptance
1. Manager / Owner set, change (new date), correct (same date), stop; old versions stay; stale `expected_version` 409; parallel same version: one wins (proven in DB). Accountant / Cashier 403; each write one audit row; retry = one record.
2. In force on a day follows D-1 for every endpoint (list, in-force, comparison, guard) — one view.
3. Price list TODAY / ALL / DIFFERENT and last bill / difference per D-5; CSV equals the screen.
4. PO and receiving: prefill only into empty fields; note text and Z exact; never blocks; without the view code no `in-force` call is made and the screens equal today's (tests on both).
5. Comparison: dates filter the breakdown, agreed column and extra suppliers only with the code, cheapest first; receiving's last-rate badge unchanged.
6. Other branch: 404 / absent everywhere (pack, history, in-force, comparison).
**Old tests that legitimately change:** `tests/unit/permissions.test.ts` (catalog, seeds of MANAGER / ACCOUNTANT, Owner-Manager-only set), role matrix / catalog-count tests; newest-migration lists in `tests/integration/item-postgres.test.ts`, `pos5-migration-postgres.test.ts`, `pos6-db-postgres.test.ts`; rate-comparison tests that assert breakdown order by name or its exact keys; frontend RateComparisonView / PurchasesPage, sidebar snapshots, PO and Receive dialog tests that count API calls; generated reference docs. Everything else must pass unchanged.

## 8. Who writes what
- **Architect / Master only:** the migration, `backend/scripts/runtime-grants.sql`, this contract.
- **Backend:** `backend/**` else. New `inventory/domain/supplier-price.ts`, `application/supplier-price-{service,repository}.ts`, `persistence/pg-supplier-price-repository.ts`, `api/supplier-price-routes.ts`; changed purchase-record domain / repository / service / routes, `identity/domain/permissions.ts`, `docs/reference/*`, `backend/README.md` (upgrade note).
- **Frontend:** `frontend/**`. New `features/purchasing/price-list/` (page, dialog, api, shared `AgreedRateNote` used by the PO and Receive dialogs); changed RateComparisonView, PurchaseOrderFormDialog, ReceiveGoodsDialog, nav. Codes against section 4, mocks it until the backend is ready.

## 9. Build and review record

Built on Part A (28a685b2): contract and migration 23b8fbb1, backend d36ff89f, frontend fc81325d; origin/main (6.1) merged 6e17f29d; review fixes 5b866fd7. One combined QA + Security reviewer (no money or stock change, contract header): PASS WITH NOTES on 6e17f29d (2 MINOR screen findings, fixed), re-check PASS WITH NOTES on 5b866fd7. Full suites on 5b866fd7: backend 186 files / 2831 tests (typecheck, lint, build passed on 6e17f29d, backend unchanged since), frontend typecheck, lint, 177 files / 2132 tests, build. Accepted notes: CSV keeps the stored 6-decimal rate; the design's demo panel "Receiving par yeh nazar aayega" is the note in the dialogs, not a panel; at 1024 some headers are cut. Defaults to show the owner: no back-dated rates (first rates start on the day they are typed), 366 days ahead at most, Store Keeper sees no agreed rate.
