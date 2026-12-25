# Fix: a later cancellation must not change a closed day's discounts (day report, section 3)

Status: built (build record in section 11), waiting for QA and Security / Review, separately (money). Branch `fix/closed-day-discount-as-of-close`, stacked on `fix/day-report-refund-discount` (21ad510b), which must reach main first or together. Module: POS reports. Touches a money report: two separate reviewers (QA, Security / Review).

## 1. Source

PKQ-232 (owner, 2026-12-25 23:56). Seen first in [fix-day-report-refund-discount-contract.md](fix-day-report-refund-discount-contract.md) section 11.

## 2. The defect, with proof

Reproduced through the API on a throw-away database (`tests/integration/helpers/sales-days.ts`, more orders at the end of day 2). All orders go out with a rider unpaid, day 2 closes, and each is cancelled whole on day 3.

| Order | Section 3 of day 2 at the close | After the cancellation (now) | Right |
|---|---|---|---|
| 600, order discount 10 % | 60.00 | **0.00** | 60.00 |
| 2 700, 10 % of the order and 240 off a line | 246.00 + 240.00 | **0.00 + 0.00** | 246.00 + 240.00 |
| 2 000, 10 %; one burger (850) cancelled before the close | 115.00 | **0.00** | 115.00 |
| Deal 2 150 (10 % off) + 300, and 100 off the order; asked by the Cashier, approved by the Manager | 215.00 + 100.00 | **0.00 + 0.00** | 215.00 + 100.00 |
| Whole day: section 3 / section 1 / Z-report | 1 156.00 / 1 156.00 / 1 156.00 | **180.00** / 1 156.00 / 1 156.00 | 1 156.00 three times |

Only `actions.discounts[].counted_amount`, `actions.totals.discounts` and the same rows of the CSV section `actions` move.

**Cause.** `R3_discounts` reads which discounts there are, and their status, as at the close. What each one *counts* is not in that statement: `report-store.ts` (`assemble`, section 3) takes it from `readDiscounts`, the order screen's read, which counts the cancellations of **now**. The whole cancellation of day 3 makes the order's base 0, or its line fully cancelled, so the discount counts 0. The discount rows stay ACTIVE: after a hand-over a discount row never changes.

## 3. The rule (existing, no new rule)

- POS-5 contract 9.2 "As at": the moment is the day's `closed_at`, else now. **A closed day's report never changes**; cancellations and discount removals count when made by that moment.
- POS-5 9.3: every statement takes that moment from the same line, `COALESCE(d.closed_at, clock_timestamp()) AS at`. Sections 1 and 2 follow it: a cancellation counts when `c.created_at <= t.at` and it has no refund; a bill when `paid_at <= t.at`; else the hand-over's own stored discount.
- POS-5 5.7: a discount belongs to its **order's day**, once. It stays in the closed day and never appears in the day of the cancellation.
- POS-5 5.2 (how a discount counts) and the refund rule of the previous fix are unchanged.

So: `counted_amount` in the day report is formula 5.2 with the cancellations before payment made by `t.at`, and the discounts active at `t.at`.

## 4. What can happen after the close

Run through the API on day 3. After each event the following were compared for the two closed days: day report, its CSV sections, Z-report, registers, pack, Sale report (day, order type, shift, cashier), Bill wise, Item and Category sale, the CSVs of these, and the dashboard's week trend.

| Event after the close | Possible? | Closed day moves today? |
|---|---|---|
| Whole cancellation of an unpaid order out with a rider, direct or by an approved request (this is also the "rider brought it back unpaid" case) | yes | **section 3 discounts and its CSV: this fix**; nothing else |
| Part cancellation while out | refused `ORDER_WITH_RIDER` | no |
| Discount given or removed (a change is a removal and a new one) | refused `ALREADY_HANDED_OVER` | no |
| Items added / payment at the counter | refused `ORDER_DONE` / `ORDER_WITH_RIDER` | no |
| Area correction, delivery-charge change | refused `ALREADY_HANDED_OVER` | no |
| Rider marks "delivered"; rider pays | yes | no |
| Write-off; rider pays his debt | yes | no |
| Cancellation after a write-off | refused `ORDER_WRITTEN_OFF` | no |
| Refund with the whole order cancelled: paid before the close, or paid by the rider after it | yes | no (previous fix) |
| Shift of the closed day reviewed | yes | day report no; **register report yes** (section 10, F-2) |
| Rider renamed | yes | only the name shown (POS-5 9.4: names as now) |

An unpaid order can be carried over a close only with a hand-over OUT or WRITTEN_OFF (`pos_guard_business_day`), so no other unpaid order exists in a closed day.

## 5. The change

**Backend only, a read. No migration**, no grant, no table, no stored figure. Past days come right by themselves.

1. `backend/src/pos/persistence/pos5-sql.ts`: one builder makes the text of `DISCOUNT_SELECT` for two moments, so formula 5.2 stays written once in the backend. Only four fragments differ:

   | Fragment | Now (`readDiscounts`, `readDiscount`; same meaning as today) | Day report (new `readDiscountsAsAt(db, orderId, dayId)`) |
   |---|---|---|
   | moment | none | `t AS (SELECT COALESCE(x.closed_at, clock_timestamp()) AS at FROM pos_business_day x WHERE x.id = $2)` |
   | discount active | `d.status = 'ACTIVE'` | `d.created_at <= t.at AND (d.removed_at IS NULL OR d.removed_at > t.at)` |
   | cancelled of a line | `pos_line_cancelled_before_payment(l.id)` | the same sum, also `c.created_at <= t.at` |
   | cancelled of the order | `pos_order_cancelled_total(o.id)` | the same sum, also `c.created_at <= t.at` |

   The active test is used twice (sum of the line discounts, and the row's own `counted_amount`), the line's cancelled quantity twice too. The statement gets its own prepared name.
2. `backend/src/pos/persistence/report-store.ts`: section 3 calls `readDiscountsAsAt(client, orderId, dayId)`; rename `discountsNow`.

Take the moment in SQL from the day row. Do not pass `closed_at` through a JavaScript `Date`: it cuts microseconds, and an event just before the close would be lost. Comments of both places keep "change together with `pos_order_discount_total`" (202612310700).

**API:** no route, shape, permission or error code changes; only the wrong values.

**Why no database function:** nothing in the database needs a discount as at a moment; a function with a moment would be a second copy there too, and a migration.

## 6. Readers

| Reader | Effect |
|---|---|
| Day report section 3 and its CSV section `actions`, A4 and 80 mm print of the page | corrected for closed days; an open day unchanged (`t.at` = now) |
| Order screen, cancel and discount dialogs, bill, receipt, unpaid bill | keep "now": the order screen of an order cancelled later still shows 0.00 |
| Z-report, registers, pack, Sale report, Bill wise, Item and Category sale, dashboard | do not read `counted_amount`; identical |
| `report-sql.ts` (compared word for word with POS-5 9.3; Sale report and dashboard are derived from it) | not changed |

## 7. Not touched

Migrations, `docs/reference`, guards, `pos_order_discount_total`, `pos_line_cancelled_before_payment`, `report-sql.ts`, the other reports, frontend, permissions.

## 8. Acceptance criteria

1. **The failing case first** (red on 21ad510b): 600 with 10 %, out unpaid, day closed, cancelled whole the next day: row and total stay 60.00.
2. The other rows of section 2, one by one: each keeps its figures. After each, the whole `GET /api/pos/reports/day` answer (without `server_time`) and all CSV sections of the closed day equal those before.
3. Every event of section 4: the refusals with their code, the others with the closed day unchanged.
4. No double: the cancelled order's discount is in no row and no total of the day it was cancelled in.
5. Open day unchanged: a part cancellation before payment lowers a percent order discount at once (340 → 255 → 85); a whole cancellation counts 0.00; a removed discount is REMOVED, 0.00. A whole cancellation of an order out **on its own day, before the close**, counts 0.00 at the close and stays so.
6. When every order of the closed day is paid, out, written off or cancelled whole: section 3 total = section 1 discounts = Z-report = Sale report, before and after every event. The dashboard shows a discount amount only for the day on its screen (it is the Z-report's figure): equal there while that day is open; its trend (sales only) does not move.
7. The order screen of the cancelled order answers as before the fix (0.00).
8. Demo data (a copy): day reports of open and closed days identical before and after the fix, except discounts of an order cancelled after its day's close.
9. Speed: a day of 450 orders with 900 discounts is not slower than before (section 9).

## 9. Checks run by the architect (PostgreSQL 16, 2026-12-26)

The change of section 5 was tried on the branch and **taken back; it is not committed**. With it:

- every event of section 4: the closed days' day report, CSV, Z-report, Sale report and the rest identical before and after, except F-2 and the rider's name; 1 156.00 / 1 156.00 / 1 156.00 at the end;
- 43 of the demo copy's days (the open day, 42 closed): day report identical with and without the change, also with 900 discounts written past the guards on one closed day (450 orders). That day's report, median of 15: 420 ms before, 232 ms with the change; a day without discounts 38 / 37 ms;
- typecheck, lint of `src/pos/persistence`; 8 test files, 127 tests pass (previous fix, approvals, POS-5 review fixes, 8.1, 8.2, dashboard, two unit files).

Not run: the full suites, frontend, the pages on screen. The demo data has no order with a discount that was cancelled after its close.

**Old tests that must pass:** full backend and frontend suites at the end (Lean rule 5); while building: `fix-refund-discount`, `pos-approvals`, `pos5-review-fixes`, `pos5-migration`, `pos-riders*`, `pos-payments*`, `mahir-2-order-lists`, `mahir-3.3a`, `mahir-8.1`, `mahir-8.2`, `mahir-8.3`, `dash-1-dashboard`, unit `pos5-report`, `mahir-8.2-sales-lists`, `dash-1-dashboard`, `mahir-1.10-top-bar`.

## 10. Open for the owner, and findings outside this fix

The fix itself waits for nothing.

- **F-1, open for the owner (existing gap).** An unpaid order of a closed day cancelled whole the next day has its cancellation in **no** day report: not in its own day (closed), and not in the day of the cancellation, because `R3_cancellations` lists the open day's orders and the open day's refunds only. POS-5 5.7 gives such a cancellation to the order's day and 9.2 forbids changing that day, so the documents do not settle where it shows. The Z-report and Sale report have a row "cancelled later" for a range that holds both days. Recommendation: show it in section 3 of the day it was cancelled, labelled as an order of an earlier day, outside that day's sales and discount totals. Needs his answer and its own slice (`report-sql.ts` and POS-5 9.3 change).
- **F-2, for the Master (not a money figure).** The 8.1 register report shows a shift's reviewer and note as of now, so a review after the close appears in a closed day there, while the day report leaves it out (POS-5 MINOR A). The 8.1 contract does not say which is meant. Recommendation: leave it; it shows the shift's review state.
- **F-3, known older limit, outside this fix (Security review).** A cancellation stamped before `closed_at` but committed just after the close still moves sections 1 and 3 of the closed day, together. The window is as long as that one transaction. It belongs to the locking between cancel and day close: a separate task.

## 11. Build record (2026-12-26, one builder)

**Changed.** `pos5-sql.ts`: `discountSelect(moment)` makes formula 5.2 for "now" (`readDiscounts`, `readDiscount`, same meaning as before) and for the day's close (new `readDiscountsAsAt`, own prepared name). `report-store.ts`: section 3 reads `readDiscountsAsAt`. New test `backend/tests/integration/fix-closed-day-discount-postgres.test.ts` (15 tests). Nothing else.

**Red, then green.** Before the change 10 of 15 tests fail on section 3 only: 600 with 10 %: 60.00 → 0.00; 246.00 + 240.00, 115.00 and 215.00 + 100.00 → 0.00; at the end section 3 435.00 against 1 456.00 in section 1, Z-report and Sale report. With it: 15 of 15. The test's day has more orders than section 2 (total 1 456.00, not 1 156.00). It also checks the moment to the microsecond.

**Added after the Security review:** an order of 1 450 whose line discount of 500 was removed before 100 % was given on the order counts 1 450.00 (the test day's total is now 2 906.00). With `DISCOUNTS_AS_AT.active` made to ignore `removed_at` the test fails: that order counts 950.00, so the day's section 3 is 2 406.00 against 2 906.00 in section 1 (caught in the set-up, right before the close).

**Demo data** (own copy, 358 days, dropped after): old and new backend side by side. At the close, 975 answers (every day's report and its `actions` CSV; the other reports for 13 days; orders, bills, dashboard): 0 different. After three next-day cancellations and one rider payment, 978 answers: 2 different, the closed day's report and its `actions` CSV (four discount rows, total 1 972.50 → 2 757.50, the figure at the close). With the new backend the closed days' reports are the same before and after those events.

**Speed.** 450 orders, 900 discounts, median of 15: 424 to 437 ms before, 246 to 265 ms after, same answer; the day without discounts 56 / 59 ms.

**Checks.** Typecheck, lint, build: pass. Unit: 1 728 tests pass. Integration (PostgreSQL 16): POS-3 / 4 / 5 / 6, both fix files, 8.1, 8.2, 8.3, dashboard, order lists, 3.3a, db-reference: 22 files, 304 tests pass. `db:reference -- --check`: current. Not run: the full integration suite, frontend, the pages on screen.
