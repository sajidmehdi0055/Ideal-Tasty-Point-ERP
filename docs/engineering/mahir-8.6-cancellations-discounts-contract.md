# Mahir 8.6 — Cancellations; Discounts: build contract

Module: POS reports. Screen list: [8-sales-reports.md](../requirements/mahir-parity/8-sales-reports.md), slice 8.6. Design approved by the owner 2026-12-30 (PKQ-355): `docs/design/mahir-8.6/*.dc.html`. Branch `feat/mahir-8.6-cancel-discount`, on main `2350fe05` with `fix/closed-day-discount-as-of-close` (`4aecc3ad`, reviewed) merged in: its discount SQL is needed here. Display only (reads and shows; no migration): one builder, one combined QA + Security reviewer, no Architect. Rules of the 8.1 to 8.5 contracts hold (business days, 31 at most, `pos.report.view`, CSV, Print / PDF, address follows the filters).

## 1. Built

1. `/pos/reports/cancellations` "Cancellations": views Khulasa; Items ki list; Deleted drafts.
2. `/pos/reports/discounts` "Discounts": views Khulasa; Orders ki list.
3. Both in the side menu's "Sale reports", after "Hourly sales" in the design's order; page paths as `side-menu-1-contract.md` says; screen names in English (PKQ-351), sentences as the pages beside them.

## 2. Rules

- **C-1 The day of a cancellation is the day it was made** (owner, PKQ-355): the business day open at `pos_cancellation.created_at` (`opened_at <= created_at`, and before or at `closed_at`), not the order's day. One made while no day is open counts in the next day opened. Until a next day is opened it is in no day: then the page shows one line with its count and Rs, outside the totals (Master's default). A closed day's figures therefore never move.
- **C-2 Late mark** ("din band ke baad"): an unpaid order (no `refund_id`) cancelled after its own business day was closed. No other report shows it; Khulasa has the design's line with orders and Rs. "Paisa wapas" marks a cancellation made with a refund.
- **C-3 Figures.** Rs and quantity: `pos_cancellation_line` (a deal is one line; its parts carry 0 and are not listed or counted as items). Made = `AFTER_READY`, `AFTER_DONE`; not made = `BEFORE_READY` (8.1 D-5). Whole = scope `ORDER`. Orders = distinct orders; an order with both kinds in the range counts once, as whole. "Kul orders mein se" = orders with a cancellation / orders written in the days of the range (with the order type filter; the other filters do not change the divisor).
- **C-4 By person** = `requested_by`; "Kis ne ijazat di" = `approved_by`, or "Khud" when nobody was asked (PKQ-10). **By reason** = the reason text, compared without letter case and repeated spaces, shown in its most used spelling. The tables' order counts can add up to more than the total (an order in two rows); the total is the distinct count and the page says so when they differ.
- **C-5 Minutes** = whole minutes from the order's `created_at` to the cancellation, rounded down.
- **C-6 Deleted drafts** = `pos_order_draft` with status `DISCARDED`, by the day of `ended_at` (C-1's rule); expired or resumed ones are not in it. Items and amount from the stored cart, priced as the Counter prices a held order. "Doosra banda" = deleted by someone else than who held it. Outside every sale and cancel figure. Filters: days, who deleted.
- **D-1 Discount total equals the Sale report's** "Discount" for the same days and order type, for every range, open day included: same orders, same moment (a closed day as at its close). Never a second formula: reuse the day report's as-at discount SQL (`pos5-sql.ts`) and 8.2's order choice. Removed discounts and those of lines or orders cancelled before that moment do not count. If the equality cannot be reached by reuse, stop and report the case.
- **D-2** Day = the order's business day. "Kab diya" = `pos_discount.created_at`. By giver, approver ("Khud" as C-4), reason (C-4), order type, day. "Sale ka hissa" = discount / (sale's items after cancellations, before discount), the Sale report's own "Items".
- **D-3 Free order** ("muft") = its counted discounts equal its items after cancellations, above 0, whatever kind or number of discounts made it. The list has one row per discount: what it is on (whole bill or the item), base, value, counted Rs.
- **P-1** No customer name, phone, address or remark in JSON, CSV or print. An order opens only for a reader who may see it, as in 8.5.

## 3. API

GET only, `pos.report.view`, branch from the AuthContext, parameterized, one REPEATABLE READ READ ONLY transaction each; ids of another branch give an empty report; errors as 8.1 to 8.5, no new code.

- `/api/pos/reports/cancellations?view=summary|items|drafts&from&to&order_type?&scope?=whole|items&made?=yes|no&by?&cursor?` and `.csv`. `drafts` takes only the days, `by` and `cursor`.
- `/api/pos/reports/discounts?view=summary|orders&from&to&order_type?&free?=yes&by?&approved_by?=<user>|self&cursor?` and `.csv`.
- Lists: newest first, pages of 50, opaque `cursor`; the CSV has the whole list. Every answer has the range's business days and the people of the range for the filters (unchanged by the chosen person).

## 4. Not touched

`report-sql.ts`; figures and API of the day report and 8.1 to 8.5; writes of orders, discounts, cancellations, drafts; the permission catalog; error codes; dependencies; the database (no index: if a view misses ADR-0021 and needs one, stop that part and report).

## 5. Acceptance

- AC-1 C-1 / C-2 edges: cancelled in its own open day; after its day closed with the next day open; between two days; with no later day yet; exactly at `closed_at` and `opened_at`; refund of an earlier day's order; a closed day's report byte-identical before and after later events.
- AC-2 C-3 to C-5: part and whole on one order, deal, add-ons, a part quantity, made and not made on one order; every table's Rs and items equal the total; each filter and combinations; the items list adds up to the summary with the same filters.
- AC-3 C-6: discarded by the same and another person, resumed, expired, a deal and add-ons in the cart.
- AC-4 D-1 equality for one day and ranges, by order type and by day, with line and order discounts, percent and amount, removed, cancelled lines and orders, a refund, unpaid orders, a rider's unpaid order cancelled after the close, an open day. D-3: one 100 % discount, two discounts making it free, a cancelled remainder, 0 items left.
- AC-5 P-1; 401, 403; another branch never shows, persons in the filters included; Accountant and a custom role with `pos.report.view`.
- AC-6 31 days pass, 32 refused; bad view, scope, made, by, cursor; an empty range; pages of 50 without a gap or repeat, equal times included.
- AC-7 Screens match the design on test data (screenshots, 1440 and 390 wide), print readable, address follows the filters, both menu entries and paths.
- AC-8 Speed, 31 days, median of 10, every view under 200 ms (ADR-0021).
- AC-9 Old tests that must pass: 8.1 to 8.5, day report, both discount fixes, navigation and side menu.
