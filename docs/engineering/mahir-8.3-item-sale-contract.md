# Mahir 8.3 — Item sale, Category and department: build contract

Module: POS reports. Screen list: [8-sales-reports.md](../requirements/mahir-parity/8-sales-reports.md), slice 8.3. Design approved by the owner 2026-12-25 (PKQ-226): `docs/design/mahir-8.3/*.dc.html`; his add-on answer came after the drawing, so I-4 adds rows the pictures do not show. Branch `feat/mahir-8.3-item-sales`, on top of 8.2 (`3617de21`). Display-only slice (AGENTS.md lean rules): one builder, one combined QA + Security reviewer. No Architect: no table, no migration, and the menu and the orders are both POS's own data (MODULE-BOUNDARIES). Rules D-1 to D-8 of the [8.1 contract](mahir-8.1-z-report-contract.md) hold.

## 1. Built

1. `/pos/reports/items` Item sale. One choice of view: item and size; item only; by order type; by day. Rows stand under their category with a category subtotal.
2. `/pos/reports/categories` Category and department. Views: category; department; by day (departments or categories). A category or department opens Item sale filtered to it, same range.
3. CSV and Print / PDF on both; navigation beside the 8.1 / 8.2 reports; `pos.report.view`.
4. Left from 8.2: on Sale report the address follows every filter the reader changes (reload and Back show the range on screen), with a committed test for it and for the grouping button.

## 2. Rules

- **I-1 Figures.** Rs = D-6 of 8.1: line values net of cancellations made before payment, before order discounts and delivery. For every range and filter the total equals 8.1's department table and "Items" of the Sale report. The order set and the cancellation rule are 8.1's own SQL parts, shared, not copied.
- **I-2 Category is today's** category of the item (PKQ-226, Q-1); nothing is stored at the sale. Both pages say it on the screen, in the print and in the CSV: "Category aaj ke menu ke mutabiq hai. Item ki category badli ho to us ki purani sale bhi nayi category mein dikhti hai." Department is the one stored at the sale (D-6). Item and size names: one row per menu item / size id, with the menu's name of today.
- **I-3 Deals** are one row with the deal's price and its parts' extra amounts, in the deal's own category, department "Deals". Parts are not listed and add no quantity.
- **I-4 Add-ons are their own rows** (PKQ-226, Q-2). One row per add-on inside the category of the item (or deal) it was sold with, after that category's items, marked "Add-on": quantity = net quantity of the lines that carry it, Rs = its stored price x that quantity. The item's Rs is the line's net value less its add-ons, so nothing is counted twice and category, department and grand totals stay those of I-1 to the paisa, also for old cancellations stored with other amounts. An add-on's department is its item's. Add-on quantities show in their own rows but are **not** added to any subtotal, total, share or "Kitna bika" (an extra cheese is not a dish; the quantities stay equal to the Z-report's); the page says so. This is the Master's default, told to the owner. "Most sold" and "earned most" look at items and deals, not add-ons.
- **I-5 Orders** of a row = different orders with a net quantity above zero in it. Rows add up to more than the total; the page says so. Per order = Rs / orders.
- **I-6 Filters:** range of business days, at most 31; order type; department; category; item name (part of the name, any case; also finds an add-on by its own name, then without its item). Every figure, card and share follows the filters.
- **I-7** Price column = Rs / quantity (average). A share against a total of 0 is "—". Rows with quantity 0 and Rs 0 are left out.

## 3. API (GET only, `pos.report.view`, branch from the AuthContext)

`/api/pos/reports/items?view=size|item|order_type|day&from&to&order_type?&department_id?&category_id?&name?` and `/api/pos/reports/categories?view=category|department|day&group?=department|category&from&to&order_type?&department_id?`, and `.csv` of each. `department_id=deals` means the deals. Parameterized, branch-filtered, one REPEATABLE READ READ ONLY transaction. The name is a literal: `%` and `_` are escaped. An id of another branch gives an empty report, never its name.

## 4. Not touched

Figures, API and print of the day report, 8.1 and 8.2 (except point 1.4); orders, bills, menu; permissions; dependencies; migrations. Reuse main's shared helpers (`sendCsv`, money, `useCsvDownload`) and 8.1 / 8.2's report parts. Speed over 31 days is measured against ADR-0021; if it needs an index, table or migration: stop that part and report.

## 5. Acceptance

- AC-1 Totals equal the Z-report's department table (each department, quantity and Rs) and the Sale report's items, for one day and a range, with every filter that both have; all views of one range give the same total.
- AC-2 I-4: an item with two add-ons, an add-on on a deal part, part and whole cancellations, a zero-price add-on, the same add-on in two categories; item rows + add-on rows = I-1.
- AC-3 I-2: moving an item to another category moves its old sales; its department rows do not change; the note is on both pages, print and CSV.
- AC-4 403 without the permission, 401 signed out; another branch's data, ids and names never show; Accountant and a custom role can use both.
- AC-5 31-day limit, bad ids, an empty range, an open day, `%` in the name.
- AC-6 Screens match the design on test data (screenshot), phone width usable, print readable.
- AC-7 All old tests pass.

## 6. Record

