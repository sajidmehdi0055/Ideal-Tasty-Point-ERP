# Mahir 8.2 — Sale report and Bill wise: build contract

Module: POS reports. Screen list: [8-sales-reports.md](../requirements/mahir-parity/8-sales-reports.md), slice 8.2. Design approved by the owner 2026-12-24 (PKQ-225): `docs/design/mahir-8.2/*.dc.html`. Branch `feat/mahir-8.2-sales-lists`. Display-only slice (AGENTS.md lean rules): one builder, one combined QA + Security reviewer. Rules D-1 to D-8 of the [8.1 contract](mahir-8.1-z-report-contract.md) hold here too.

## 1. Built

1. `/pos/reports/sales` Sale report, grouped by one choice: day, month, order type, shift, cashier. Two tables: the figures, and the same groups by order type (Rs). For the choice "order type" only the first table.
2. `/pos/reports/bills` Bill wise: filters, pages of 50, a total of all pages. A bill opens the existing bill view where the reader may see it; otherwise no link.
3. CSV and Print / PDF on both; navigation beside the 8.1 reports, `pos.report.view`.
4. A day opens Bill wise on that day; a month opens the days of that month.

## 2. Rules

- **S-1 Figures.** Orders, items (net of cancellations), discount, delivery, tax, sale, average: the day report's sales statement (`R1_sales`), never a second formula. If it must run over many days at once, its text is derived from that one constant, not copied. "Not received" = money with riders at the end of the range, as in the Z-report.
- **S-2 Money columns:** cash; card / online / bank together; credit; the rest of the payment table of 8.1 D-4 as "Baqi", plus its extra rows (written off, cancelled later, earlier days' orders) when present, named, so that every line adds up to its sale. For days and months each line stands for its own day or month; a line may show earlier days' orders separately.
- **S-3 Shift and cashier:** the bills paid in that shift (8.1 D-3), and one line for what belongs to no shift. The total equals the total by day.
- **S-4 Month** = the business days whose date lies in it; at most 12 months (PKQ-225). Daily average = sale ÷ business days held. All other choices: at most 31 days.
- **S-5 Order type filter** applies to every column, payments included.
- **S-6 Bill wise** = paid bills whose bill belongs to the business days of the range: number, paid time, order token, type, cashier of the shift, how paid (a split names each part), items, discount, delivery, tax, total. Filters: range, order type, method, cashier, bill or order number. No customer name, phone or address anywhere, CSV included.
- **S-7 Equalities:** Bill wise's total = the sum of the bills; by day it differs from the sale only by "Baqi" and the named extra rows.

## 3. API (GET only, `pos.report.view`, branch from the AuthContext)

`/api/pos/reports/sales?by=day|month|order_type|shift|cashier&from&to&order_type?` (months as `YYYY-MM`), `/api/pos/reports/bills?from&to&order_type?&method?&cashier_id?&number?&cursor?`, and `.csv` of each (bills: the existing export row limit, with a clear error above it). Parameterized, branch-filtered, READ ONLY.

## 4. Not touched

Figures, API and print of the day report and of 8.1; orders, bills, payments; permissions; dependencies; migrations. Speed is measured with 12 months x 450 orders a day against ADR-0021. If the target cannot be met without a new table, index or migration: stop that part, report the numbers and the proposal (it needs the Architect).

## 5. Acceptance

- AC-1 By day equals each day report; by month equals the sum of its days; order type, shift and cashier totals equal the total by day (S-3, S-7), with discounts, delivery, part and whole cancellations, deals, credit, split payment, a refund, a rider paid on a later day, a write-off, tax.
- AC-2 Every line adds up (S-2), also with the order type filter.
- AC-3 Bill wise: filters, paging without gaps or doubles, total of all pages, no customer data.
- AC-4 403 without the permission; another branch's data or ids never show; Accountant and a custom role with the permission can use both pages.
- AC-5 Limits of S-4 with clear errors; month edges, a month without days, an open day.
- AC-6 Screens match the design on test data (screenshot), phone width usable, print readable.
- AC-7 All old tests pass; day report and 8.1 snapshots unchanged.

## 6. Record

- Built 2026-12-24. The month table shows "Baqi" (not in the design) when there is money in it, so that the line adds up (S-2). By day and month a line's "Baqi" is at the end of its own day or month and the total's at the end of the range (S-1), so that column need not add up downwards; the page says so. A dine-in bill without a token shows its order number. Print of Bill wise is the page shown; CSV holds all bills up to the export limit.
- Bill wise has its own read, not the Done orders list's: that one goes by the order's day and reads customer fields. Paging, cursor and export limit are the shared ones.
- Speed (12 months, 160,710 orders; median of 10 calls): 12 months about 0.9 s, a miss against ADR-0021 (200 ms); 31 days about 180 to 275 ms, a near miss; one day and Bill wise under 100 ms. Getting 12 months under the target needs stored figures per closed day (a new table: Architect).
- Combined review on ed4a8a10 (2026-12-24): PASS WITH NOTES, 5 MINOR. Fixed after it: Bill wise names tax that is inside the prices; the page says that print covers the page shown and CSV at most 5,000 bills, and the too-large message is in Roman Urdu; Back from a month's days returns to "Mahina". Open: speed (reviewer: 12 months 1.3 s, 31 days 0.25 to 0.28 s against 0.2 s of ADR-0021; a stored-figures table would need the Architect and the owner's yes). CSV times are UTC as in the Done orders export.
- Re-check on 111cc3bf (main 601117ae merged in): PASS WITH NOTES. Backend unit 1611/1611, integration 1385/1386, frontend 2264/2264. The one failure, `kitchen-s2-postgres.test.ts` (15 s timeout), fails alone on main 601117ae too on that machine and passes with a longer timeout: not from 8.2. After it: a grouping button keeps the other address parameters; main 1793aa5a (6.7) merged in with typecheck, lint and the report and menu tests only. **The full suites must run on the merge commit before main is fast-forwarded.** Known: Back to "Mahina" shows the default six months; no committed test of Back (memory router).
- Health check 2026-12-24, row 8 (8.1 code, done here as the Master's plan says): Registers totals give `null` for counted and difference when no shift among the rows is closed, as the Z-report does; `/api/pos/reports/pack` without a date answers an empty pack for a branch that has no business day yet (was 404). Owner answers are PKQ-225 (chat 8's block).
