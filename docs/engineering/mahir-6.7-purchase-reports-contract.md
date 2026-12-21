# Mahir slice 6.7 — Purchase reports: contract

Status: CONTRACT for the build. Date 2026-12-21. Branch `feat/mahir-6.7-purchase-reports`. Module: Inventory (purchasing is inside Inventory; read-only). Authority: ERP-ROADMAP 4a Phase 6; screen list [6-inventory-reports.md](../requirements/mahir-parity/6-inventory-reports.md) section 6.7; design https://claude.ai/artifact/BvoXkNde89xNa6xWD36NG5; owner night instruction **PKQ-170** (design per Mahir without waiting for his OK; merge and push after review), day rule PKQ-164.

Small display-only slice (AGENTS.md Lean slice rules): no migration, no new permission, no write, no change to an existing calculation, reads only Inventory's own tables, so no Architect. One builder, one combined QA + Security reviewer, screenshot against the design, full suites on the merge commit. Reuses the 6.1 / 6.2 report code (scope, CSV, print, tabs, period select, 5 000-row limit).

## 1. Rules

| # | Rule |
|---|---|
| D-1 | Range = calendar days `date_from` … `date_to` (PKQ-164), at most 366 days, `date_to` not after today (same schema rules as 6.2). A receipt counts on its `goods_receipt.receipt_date`, a return on its `purchase_return.return_date`. |
| D-2 | Bought = every goods receipt line in the range, billed or not: quantity = `base_quantity` (base unit), Rs = `pack_quantity × rate` (the bill line amount, before the bill's discount, tax and charges). Returned = purchase return lines in the range: quantity = `base_quantity`, Rs = `goods_amount` (before discount and tax, so it stands against bought Rs). Net Rs = bought − returned. Amounts are summed exactly and rounded to paisa at the end. |
| D-3 | Item wise, per item: bought, returned, Rs bought, Rs returned, net Rs, average rate = Rs bought ÷ bought (per base unit; none when nothing bought), lowest and highest rate per base unit (`rate ÷ conversion_factor`), number of receipts, number of suppliers. Cards: Rs bought, Rs returned, net, number of receipts (bills). |
| D-4 | Supplier wise: one row per supplier (Rs bought, Rs returned, net), and under it one row per item (bought, average rate, Rs bought, Rs returned). |
| D-5 | Date wise, one row per day that has a receipt or a return: receipts, items Rs (D-2), and from the purchase bills of those receipts discount, tax, charges and bill total; returns Rs = `return_value` (after discount and tax) on its own day; net = bill total − returns. Receipts with no bill (before slice 4.2) count in items Rs and show no bill figures; their number is returned as `unbilled_receipts`. Amounts paid and owed are not shown: that is the Supplier ledger (4.4), so 6.7 does not touch money owed. |
| D-6 | Filters: supplier, location (receiving location), category, item search. A return follows its own location and supplier. |
| D-7 | Who: `receipt.view` and `purchase.view` (as the Purchase bills list). Other branch: nothing (location's branch for receipts, `purchase_return.branch_id` for returns). A Kitchen login sees only its allowed locations (6.1 scope helper). More than 5 000 rows → `400 STOCK_REPORT_TOO_LARGE` (reuse). |

Not in 6.7: payments and balances (4.4), purchase orders and demands, landed cost, the purchase unit of each item (base unit only, as 6.2).

## 2. API

`GET /api/inventory/reports/purchases?view=ITEM|SUPPLIER|DATE&date_from&date_to&supplier_id&location_id&category_id&search` → `{ date_from, date_to, view, rows[], totals }` (strict query, unknown keys refused); `/purchases/export.csv` with the same query (time-free; numbers as in JSON).

## 3. Screen

`/stock/reports/purchases`, tab "Purchase reports" on the Stock reports page (shown with `receipt.view` + `purchase.view`), Item wise / Supplier wise / Date wise buttons, filters, cards, totals row, CSV, Print / PDF.

## Builder notes (2026-12-21)

- **Date wise with a category or item filter.** D-5 takes discount, tax, charges and bill total from the bills, which are per bill, not per item. When a bill's lines are only partly inside the filter, the Date wise row uses that bill's stored shares of the matching lines (`purchase_bill_line.discount_share`, `tax_share`, `charges_share`, slice 4.2) and bill total = their items Rs − discount + tax + charges. With no category or item filter (or when every line of the bill matches) the bill's own figures are used. The screen note says so. Closest safe reading; no new rule.
- **Rounding.** Every Rs figure (each row, each supplier, each day, each total) is the exact numeric sum of its lines rounded once (D-2), so a Kul row may differ by a few paisa from the sum of the rounded rows; the screen note says so (as 6.2). Net = the shown (rounded) bought − returned, so each row adds up.
- **Counts.** Item wise "receipts" and "suppliers" count the receipts in the range; an item with only a return in the range shows 0. The cards also give the number of returns. Date wise returns `unbilled_receipts` per day and in the totals.
- **Supplier wise row limit.** The 5 000-row limit counts the item lines under the suppliers. The CSV of Supplier wise has one line per supplier and item (the supplier's name on each line).
- **Cards** are shown on Item wise only, as in the design.
- **Differences from the design (house report layout, review of f6b3702).** The page uses the layout the 6.2 and 6.4 reports share, not a layout of its own: a Period select (ready periods, "Custom…" for two days) instead of one date field; the location filter reads "All locations" (the shared location filter); days in the Date wise table and the print show the full date ("18 Dec 2026"); the item cell also shows the item code; the tabs on top list every stock report the user may open (also Average cost history, Ingredient usage, Recipe mein kahan), not only the design's five.
- **No menu path without item.cost.view.** The tab and the page need `receipt.view` + `purchase.view` (D-7), but the "Stock reports" menu item and the All reports page need `item.cost.view` (unchanged; no permission change in 6.7). A user with the purchase permissions only can open `/stock/reports/purchases` by its address, not from the menu. Whether the menu item should also show for them is a later decision.

## 4. Tests

Each view's numbers from a known set of receipts, bills and returns (including a receipt with no bill and a return in a later range); D-2 rounding; average, lowest and highest rate; filters; day borders (receipt date, not entry time); strict query and range limits; permissions (each of the two missing), other branch, Kitchen scope; CSV equals JSON. Frontend: each view renders, totals, empty state, permission hides the tab.
