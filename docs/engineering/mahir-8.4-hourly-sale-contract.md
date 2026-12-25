# Mahir 8.4 — Sale by hour and trends: build contract

Module: POS reports. Screen list: [8-sales-reports.md](../requirements/mahir-parity/8-sales-reports.md), slice 8.4. Design approved by the owner 2026-12-25 (PKQ-227): `docs/design/mahir-8.4/*.dc.html`. Branch `feat/mahir-8.4-hourly-sales`, on top of 8.3 (`e8d286e6`). Display-only slice (AGENTS.md lean rules): one builder, one combined QA + Security reviewer. No Architect: no table, no migration, only POS's own data. Rules of the [8.1](mahir-8.1-z-report-contract.md), [8.2](mahir-8.2-sale-report-contract.md) and [8.3](mahir-8.3-item-sale-contract.md) contracts hold.

## 1. Built

`/pos/reports/hours` "Ghante ke hisaab se", one page, five views: order type; against a usual day; category; item; each day its own column. CSV and Print / PDF; navigation beside the other sales reports; `pos.report.view`. A category opens the item view filtered to it. The item view looks like the category view (not drawn).

## 2. Rules

- **H-1 Hour** = the clock hour, Asia/Karachi, in which the order was written (`pos_order.created_at`; PKQ-227, Q-1), whenever it was paid. All of an order's money and lines stand in that hour, also lines added later. The page says so.
- **H-2 Day** = the business day: orders after midnight belong to the day whose account was open. Rows start at the earliest hour of an order written on its own day's date and run on past midnight; empty hours in between are shown as 0, empty hours at the end are not. An order at an hour before that start stands after midnight.
- **H-3 Sale and orders** = the Sale report's (8.2 S-1), split by hour, never a second formula: for every range and order type filter the hours add up to the Sale report's orders and sale, and each day column to that day. Average = sale / orders.
- **H-4 Category and item views** = Item sale's Rs and quantity (8.3 I-1 to I-4, I-7), split by hour: today's category with its note, deals as one row, add-ons as their own rows, add-on quantities outside every total. Choice Rs or quantity. Filters order type, department, category.
- **H-5 Usual day** (PKQ-227, Q-2) = the average of the same weekday in the four weeks before the chosen day, only business days that were held; the page says how many days and which dates. None held: "—" everywhere, no 0 and no percentage. This view takes one day; the order type filter holds for both sides. An hour missing on one of those days counts as 0. Difference % = (now - usual) / usual; usual 0: "—". "Ab tak" = running total to that hour, now and usual. A day still open: "Ab tak" stops at the current hour, later hours show the usual only, and the page says to read "Ab tak farq", not the total.
- **H-6 Cards:** sale, orders, average; busiest and quietest hour by sale (quietest among the hours with an order); the four hours in a row with the highest sale and their share. Equal: the earlier hour. Fewer than four hours with orders: the four-hour card shows "—".
- **H-7** At most 31 business days; the usual-day view one day. Colour depth of a cell follows its share of the table's highest cell; the figure always stands in the cell. Charts have the table under them; columns in one colour, the usual day in grey with a legend.

## 3. API (GET only, `pos.report.view`, branch from the AuthContext)

`/api/pos/reports/hours?view=order_type|usual|category|item|day&from&to&order_type?&department_id?&category_id?&measure?=amount|quantity` and `.csv`. For `usual`, `from` = `to`. Parameterized, branch-filtered, one REPEATABLE READ READ ONLY transaction. Ids of another branch give an empty report.

## 4. Not touched

`report-sql.ts`; figures, API and print of the day report and of 8.1 to 8.3; orders, bills, menu; permissions; dependencies (charts are plain elements, no library); migrations. Reuse 8.1 to 8.3's shared SQL parts, filters, print and CSV parts, `sendCsv`, `useCsvDownload`. Also here, small, from the 8.3 review: a print block of one day shows its date once; Item sale and Category pages say that "Orders" includes orders not yet paid. Speed over 31 days, and of the usual-day view, is measured against ADR-0021 (200 ms); if it needs an index or a table: stop that part and report.

## 5. Acceptance

- AC-1 H-3 and H-4 equalities for one day and ranges, with discount, delivery, cancellations, deals, add-ons, an unpaid order, a rider unpaid, with and without filters.
- AC-2 Hour edges: 59 minutes 59 seconds, midnight, after midnight, an order written in one hour and paid in another, a line added in a later hour, a UTC server clock.
- AC-3 H-5: four, two and no earlier days, a closed week, an hour missing on some days, usual 0, an open day.
- AC-4 401, 403; another branch never shows; Accountant and a custom role can use the page.
- AC-5 Limits, bad ids, an empty range, H-6 ties.
- AC-6 Screens match the design on test data (screenshot), phone width usable, print readable, address follows the filters.
- AC-7 All old tests pass.

## 6. Record


- Built 2026-12-25. The sale comes from the Sale report's statement with only its grouping changed (`HOUR_SALES_CHANGES`; a unit test undoes the changes to the letter); category and item come from Item sale's own entries. The hour and the business date are worked out in SQL in Asia/Karachi (`written-hour.ts`). No migration, permission, error code or dependency.
- Builder's defaults (the owner may change them): only orders and items that are in the figures make a row, so an order cancelled whole starts no hour; when every order was written after midnight the rows start at the earliest of them. On an open day the cards Sale and Orders compare "is waqt tak", and the best / worst hour leaves the running hour out. Usual orders and percentages show one decimal, as in the daily pack (the design draws whole numbers); usual money shows whole rupees. The usual view opens on the last day of the range on screen. The item view lists items by the chosen measure with their category under the name, add-ons last.
- On a phone the sale (or total) column stands right after the hour or name. Print has no charts and no cell colours (the shared print style takes backgrounds away); hours and days are split into tables of ten.
- From the 8.3 review: a print table of one day names it once; Item sale and Category say that orders include the ones not paid yet.
- Combined review on fa543503 (2026-12-25): PASS WITH NOTES, 3 MINOR. Fixed after it: on an open day the cards name the end of the running hour ("aam din 11 AM tak") and the page and CSV say that this hour counts whole on the usual side; the chart's figure stands above both columns; the CSV says that unpaid orders are left out. Open: a day whose account stays open into the next morning puts those orders into its first rows (totals stay right); the quietest hour of an open day can be the one just begun.
- Speed (31 days x 450 orders, median of 10): order type 177 ms, each day 160, category 281, item 302, item with an order type filter 226; usual day 22, one day 5 to 11. Category and item over 31 days miss the 200 ms of ADR-0021; reading the lines is most of it (Item sale itself: 206 ms in the same run). Going under it needs stored figures or an index: not done, Architect.
