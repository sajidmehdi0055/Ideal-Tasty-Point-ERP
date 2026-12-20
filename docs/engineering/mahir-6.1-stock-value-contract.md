# Mahir slice 6.1 — Stock reports page, Stock value, Average cost history: contract

Status: CONTRACT for the build. Date 2026-12-20. Branch `feat/mahir-6.1-stock-value`. Module: Inventory (read-only). Authority: ERP-ROADMAP 4a Phase 6; screen list [6-inventory-reports.md](../requirements/mahir-parity/6-inventory-reports.md); design https://claude.ai/artifact/NBZV2RhyzRr79LJqYwYE4w; owner answers **PKQ-164** (design OK; no selling price and no profit columns; a day is the calendar day, 12 to 12).

No migration, no new permission, no new dependency, no write of any kind. Small display-only slice (AGENTS.md Lean slice rules): one builder, one combined QA + Security reviewer, screenshot against the design, full suites on the merge commit.

## 1. Rules

| # | Rule |
|---|---|
| D-1 | **Line** = one item at one location that has at least one ledger movement up to the chosen moment. Inactive items and locations are included (their stock still exists). Quantity = Σ `quantity_delta`. |
| D-2 | **Rate** (per base unit) = the weighted average, else the item's default price, else none (4.1 D-13). It is one rate per item for the branch, not per location. |
| D-3 | **Value** = round(quantity × rate, 2). None for a minus quantity or without a rate. The total is the sum of the lines shown, so it can be checked by adding them. It can differ from the Item Master's stock value: there a minus at one place is taken off the item's other stock (4.1 D-13 works on the branch total); here it is left out and its amount is shown apart (`minus_value`). Rounding is per line (a difference of some paisa). |
| D-4 | **In transit** = goods of transfers not yet received or cancelled, one line per item and route. Not shown when a location is chosen (they are at no location) nor to a Kitchen login. |
| D-5 | **As of a day** (`as_of`): everything entered before the next midnight, Asia/Karachi (PKQ-164). Ledger entries count on the day they were entered (`created_at`), as everywhere in the ledger. The average is the last `item_cost_history` row before that moment. The default price has no history: today's default price is used and the rate is marked "Default price". A future day is refused. |
| D-6 | **All-time columns**, up to the chosen moment: sold = −Σ (SALE, SALE_REVERSAL); transferred = −Σ (TRANSFER_OUT, TRANSFER_RETURN, TRANSFER_EXCESS_OUT), the net quantity sent from there; adjusted = Σ ADJUSTMENT (count differences included, signed); wasted = −Σ WASTAGE. |
| D-7 | **Who:** Stock value needs `stock.view` and `item.cost.view`; Average cost history needs `item.cost.view` (Owner and Manager today). A Kitchen login that is given them sees only its kitchen set (ADR-0019). GR number only with `purchase.view` (4.2 5.2). |
| D-8 | Batch (WIP) items have no average from receipts; without a default price they read "Rate nahi". Valuing them from the batch recipe is not part of 6.1. |

## 2. API (GET only; strict query schemas; 400 / 401 / 403 as everywhere)

1. `/api/inventory/reports/stock-value?search&location_id&category_id&unit&status&as_of` → `{ as_of, lines[], summary }`. `status`: `IN_STOCK`, `OUT`, `MINUS`, `IN_TRANSIT`, `NO_RATE` (any line without a rate). Line: item id / code / name, category, base unit, location id / name (`null` in transit, with `from_location_name` and `to_location_name`), status, quantity, unit_cost, cost_source `AVERAGE | DEFAULT | null`, value, sold, transferred, adjusted, wasted (`null` in transit). Summary over all lines shown: total_value, lines, valued_lines, out_lines, minus_lines, minus_value, no_rate_lines, by_location[] (largest first; in transit as one entry). Order: item name, code, location name, in transit last. More than 5 000 lines → `400 STOCK_REPORT_TOO_LARGE` (never a cut total).
2. `/api/inventory/reports/stock-value/export.csv` — the same filters, the same lines.
3. `/api/inventory/reports/cost-history?search&location_id&source&user_id&date_from&date_to&limit&cursor` → newest first, keyset paging (`X-Next-Cursor`). Row: time, item, source `START | RECEIPT | PURCHASE_RETURN`, receipt id and date, gr_number, return_number, supplier, location, stock_before, avg_before, quantity, unit_rate, avg_after, user. `date_from` / `date_to` are calendar days.
4. `/api/inventory/reports/cost-history/export.csv` — the same filters, times in Karachi time; more than 5 000 rows → `400 STOCK_REPORT_TOO_LARGE`.
5. `/api/inventory/reports/cost-history/users` → the users who appear in the history (filter list).

Unknown location, or one outside the caller's set → `404 LOCATION_NOT_FOUND`.

Reuse: the per-item history (4.1 5.3) and the list share one SELECT. The per-item answer gains `return_number`, and a purchase return now names its supplier; the Item page shows it as "Return", no longer as "Receipt".

## 3. Screens (design; `frontend/src/features/stock/reports/`)

1. **Stock reports** `/stock/reports` (sidebar "Stock reports", `item.cost.view`): the reports in three groups; the two of 6.1 open, the others read "Baad mein". A report the user may not open is not listed.
2. **Stock value** `/stock/reports/value`: filters, total and value per location, table, totals row; the all-time columns switch on and off; CSV; Print / PDF.
3. **Average cost history** `/stock/reports/cost-history`: filters with period list, table with load more, document link opens the receiving (needs `receipt.view`); CSV; Print / PDF of the loaded rows.

Both keep the filters on an error and offer Retry. Not live: the page shows when it was read and has "Dobara load".

## 4. Done when

Tests of section 5, all existing backend and frontend tests, typecheck, lint and build pass; speed measured with a year of ledger rows (ADR-0021); reviewer PASS on the exact commit.

Speed measured 2026-12-20 with 1 million ledger rows and 24 000 history rows (PostgreSQL 16, test machine): Stock value 0.4–0.6 s, a past day 0.3–0.5 s (the Item Master list: 0.5–0.6 s), cost history 0.05 s.

## 5. Test list

Values and rounding; default and missing rate; minus, zero, in transit; equality with the Item Master when nothing is minus; as of a past day (stock, average, transfer that was then on the way, entry after midnight); all-time columns per movement type; every filter; summary follows filters; permissions (each code missing), other branch, Kitchen set; CSV equals JSON, formula guard; history order, paging, day borders, return row, GR number hidden without `purchase.view`; strict queries; too many lines.
