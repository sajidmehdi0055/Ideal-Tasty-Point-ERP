# Mahir 8.1 — Z-report, registers, daily pack: build contract

Module: POS reports. Screen list: [8-sales-reports.md](../requirements/mahir-parity/8-sales-reports.md). Design approved by the owner 2026-12-22 (PKQ-179): `docs/design/mahir-8.1/*.dc.html`. Branch `feat/mahir-8.1-z-report`. Display-only slice (AGENTS.md lean rules): one builder, one combined QA + Security reviewer.

## 1. Built

1. `/pos/reports/z` Z-report: screen, 80 mm slip, A4 / PDF, CSV.
2. `/pos/reports/registers` Registers: list of shifts, Print / PDF, CSV. A row opens the existing shift view if one exists for a past shift; otherwise no link.
3. `/pos/reports/pack` Daily pack, Print / PDF, CSV.
4. Navigation: these three beside "Day report". Labels and layout as in the design.

## 2. Rules

- **D-1 Day** = the business day (`pos_business_day`), PKQ-179. A range is the business days whose `business_date` lies in it. An open day counts "so far"; a closed day is as at its close.
- **D-2 One source of figures.** The day report's statements (`report-sql.ts`, `report-store.ts`) are reused unchanged and summed over the days. A range equals the sum of its day reports, to the paisa. No second formula for sales, methods or shift cash.
- **D-3 Shift or cashier chosen** (Master's default, confirmed by the owner 2026-12-22: "1 han theik ha"): the figures are the bills paid in the chosen shifts; "cashier" is the cashier of the shift. Orders unpaid or with a rider belong to no shift and are left out; whole-order cancellations before payment belong to no shift and are left out. The page says so in one line. With all shifts chosen, D-2 holds.
- **D-4 Payment table** adds up to total sale: each method, credit, "with rider, not received yet", and on an open day "not paid yet". Refunds are shown apart and never subtracted from sales.
- **D-5 Cancelled:** by order (whole / part) and by line stage: not made = `BEFORE_READY`; made = `AFTER_READY`, `AFTER_DONE`. Total equals the day report's cancelled figure in the sales.
- **D-6 Department** = `pos_order_line.department_id`, stored at the sale (a later move of the item changes nothing). Net of cancellations, before order discounts and delivery; the total equals "Items" of the order type table. Deals are one row; deal parts have quantity 0 value and are not listed.
- **D-7 Pack:** the day, the same weekday a week before, the same date a month before (no such date, or no business day that date: "—", never 0). Change % = (a − b) / b, one decimal; b missing or 0: "—", except 0 against 0: "0%". Month to date: per day = total ÷ business days held so far this month. Last year: same dates, only when every compared day period holds data; else the empty text of the design.
- **D-8 Money** is exact (integer paisa / NUMERIC); no floats. Percentages are rounded for display only.
- **D-9 Limit:** range at most 31 days (owner 2026-12-22: 31 at most, the rest later); measured with a realistic load (31 days × 450 orders) and reported against ADR-0021.

## 3. API (GET only, `pos.report.view`, branch from the AuthContext)

`/api/pos/reports/z?from&to&shift_id?&cashier_id?`, `/api/pos/reports/registers?from&to&status?&counter_id?&cashier_id?&only_difference?`, `/api/pos/reports/pack?date`, and `.csv` of each through `platform/text/csv.ts`. Every query is parameterized and branch-filtered; ids of another branch answer as not found. READ ONLY transactions.

## 4. Not touched

Day report figures, API and print; shifts, bills, payments, orders; permissions; migrations (none; if one seems needed, stop and report); governance files; CURRENT-HANDOFF.

## 5. Acceptance

- AC-1 Z-report over several days equals the sum of the day reports (sales, methods, refunds, shift cash).
- AC-2 The sums of D-4, D-5, D-6 hold, with discounts, delivery, part cancellations, deals, credit, a split payment, a refund, a rider unpaid.
- AC-3 The three shifts chosen one by one add up to all shifts, less what D-3 leaves out.
- AC-4 Registers: totals equal the rows; expected = opening + cash sale + recovered + other in − refund − expense − handover − other out ± rider cash; every part that the shift has is shown or named, so that the row adds up.
- AC-5 Pack: D-7 cases, including 31 March, a missing day and no last year.
- AC-6 403 without the permission; another branch's day, shift, counter and cashier never show.
- AC-7 Screens match the design on test data (screenshot); the slip fits 80 mm; phone width usable.
- AC-8 All old tests pass, day report snapshot unchanged.

## 6. Record

- Built 2026-12-22 (e780115, 73c9169, 49a7ebd). Combined review on f3bb7ce: PASS WITH NOTES, 3 MINOR, all fixed after it: the note of a chosen shift names card / bank refunds; tax inside the prices is not added again on the slip; "Aaj" reads the days list, which main opened to `pos.report.view` in 4.4 (PKQ-165), so the Accountant gets the right day.
- D-4 as built: "not paid yet" is a note outside the total, because the day report's sale leaves unpaid orders out. Extra rows only when present: written off, cancelled later, earlier days' orders.
- Speed (31 days, about 14,000 orders): registers, pack and a one-day Z-report are under 200 ms; the 31-day Z-report took 148 to 370 ms. This is a miss against ADR-0021 for the longest range only; cause: the day report's statements run once per day (D-2).
