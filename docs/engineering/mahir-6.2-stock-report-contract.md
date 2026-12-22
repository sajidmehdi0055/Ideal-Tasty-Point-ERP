# Mahir slice 6.2 — Stock report: contract

Status: CONTRACT for the build. Date 2026-12-21. Branch `feat/mahir-6.2-stock-report`. Module: Inventory (read-only). Authority: ERP-ROADMAP 4a Phase 6; screen list [6-inventory-reports.md](../requirements/mahir-parity/6-inventory-reports.md) section 6.2; design https://claude.ai/artifact/UpDGA7nWte43UepVrUPET3; owner OK **PKQ-169** ("ok next", 2026-12-21), day rule PKQ-164.

Small display-only slice (AGENTS.md Lean slice rules): no migration, no new permission, no write, no change to an existing calculation. One builder, one combined QA + Security reviewer, screenshot against the design, full suites on the merge commit. Reuses the 6.1 report code (average at a moment, goods on the way, scope, CSV, print).

## 1. Rules

| # | Rule |
|---|---|
| D-1 | Range = calendar days `date_from` … `date_to` in Asia/Karachi (PKQ-164), at most 366 days, `date_to` not after today. Ledger entries count on the day they were entered. |
| D-2 | Columns (base unit): opening = Σ before the range; in the range: purchase = RECEIPT; production = PRODUCTION_OUTPUT + PRODUCTION_REVERSAL; transfer in = TRANSFER_IN; adjust in = ADJUSTMENT and OPENING entries above zero (count differences are ADJUSTMENT); purchase return, transfer out (TRANSFER_OUT, TRANSFER_RETURN, TRANSFER_EXCESS_OUT), production used (PRODUCTION_INPUT + _REVERSAL), sold (SALE + SALE_REVERSAL), wasted, adjust out are shown as positive amounts out; closing = Σ up to the range's end. Every ledger type is in exactly one column, so opening + in − out = closing (unit test). |
| D-3 | Views: per item (the chosen location, or all locations summed) or per item and location. Summed over several locations, transfers between them cancel out (design): the transfer columns show only the net, so goods still on the way show as transfer out. "Sirf closing" is the same answer with fewer columns. Raaste mein = goods sent from the row's location(s) still on the way at the end. |
| D-4 | Rs = round(quantity × rate, 2) per cell, the rate being the average at the range's end, else today's default price, else none (6.1 D-2, D-5); one rate per row; each cell is rounded on its own, so in Rs opening + in − out may differ from closing by a few paisa. Totals = Σ of the rows that have a rate; the rows without one are counted. |
| D-5 | Rows: items with an entry in the range; with "include idle" also items whose opening or closing is not zero. Filters: location, category, item type, search. |
| D-6 | Who: `stock.view` and `item.cost.view` (as Stock value); Kitchen login: its kitchen set; other branch: nothing. More than 5 000 rows → `400 STOCK_REPORT_TOO_LARGE`. |

Not in 6.2: physical closing and variance (6.6), purchase unit display (items have several packs; base unit only, design), Mahir's "is special" and "food category".

## 2. API

`GET /api/inventory/reports/stock-report?date_from&date_to&view&location_id&category_id&item_type&search&include_idle` → `{ date_from, date_to, view, rows[], totals }`; `/export.csv` with the same filters.

## 3. Screen

`/stock/reports/stock-report`, tab "Stock report", enabled on the Stock reports page: filters, Report (Item wise / Location wise / Sirf closing), Dikhao (Miqdar / Rs), grouped columns, Rs totals row, CSV, Print / PDF.

## 4. Tests

Each column from its ledger types; identity opening + in − out = closing; Rs per cell and totals; branch and per-location views; goods on the way; calendar-day borders; idle rows; filters; strict query and range limits; permissions, other branch, Kitchen scope; CSV equals JSON.
