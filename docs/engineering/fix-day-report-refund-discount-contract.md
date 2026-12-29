# Fix: a refund must not change what a discount counts (day report, section 3)

Status: migration, backend and frontend built on branch `fix/day-report-refund-discount` (from main 9d7c30fd; build record in section 12). Waiting for QA and Security / Review, separately (money).

## 1. Source

- Owner order, 2026-12-25 20:30: "day report ki discount wali ghalti theek karo ... Migration, Architect aur do reviewer."
- Found by the reviewer of the 9.5 design (`mahir-9.5-discount-voucher-wallet-contract.md` section 16 on `feat/mahir-9.5-money-design`).

## 2. The defect, with proof

Reproduced through the API on a throw-away database (`itpfix_test`, the three days of `tests/integration/helpers/sales-days.ts` plus one order):

Order: 2 pizzas 2 400 + mango 300 = 2 700. Order discount 10 % (270), then a line discount of 240 on the pizzas, so the order discount counts 246 (10 % of 2 460). Bill discount **486**, bill total 2 568.24 (tax 16 % on top). The day is closed. Next day the two pizzas are refunded (refund with the line taken back).

| Figure | Before the refund | After the refund (main today) | Right |
|---|---|---|---|
| Day report, section 3: total discounts (`actions.totals.discounts`) | 486.00 | **270.00** | 486.00 |
| Its rows (`counted_amount`): pizza line / order | 240.00 / 246.00 | **0.00 / 270.00** | 240.00 / 246.00 |
| Order screen, the same rows (`GET /api/pos/orders/:id` `discounts`) | 240.00 / 246.00 | **0.00 / 270.00** | 240.00 / 246.00 |
| Bill and reprint, discount lines (`GET /api/pos/bills/:id` `discounts`) | 10 % 246.00 + Pizza 240.00 | **only "Discount 10 %" 270.00** (under a total of 486.00) | as before |
| `pos_order_discount_total(order)` | 486.00 | **270.00** | 486.00 |
| `pos_bill.discount_total`; day report section 1 (`sales.total.discounts`); Z-report `total.discounts`; sale | 486.00; 2 800.24 | unchanged | unchanged |

Both discount rows stay `ACTIVE` (a paid order's discount is never removed), yet the line's discount counts 0 and the order discount goes **up** from 246 to 270.

**Cause (two places, the same wrong question).** A line discount counts while its line is "not fully cancelled", asked as `l.quantity > pos_line_cancelled_quantity(l.id)`. That function counts every cancellation, also the one written with a refund (`pos_cancellation.refund_id`). It is asked

1. in the database function `pos_order_discount_total` (migration 202612200010), and
2. in the backend's own statement `DISCOUNT_SELECT` (`backend/src/pos/persistence/pos5-sql.ts`, twice), which gives `counted_amount`.

The day report, the order screen and the bill's discount lines read **2**, not 1. Proved: with the migration alone the report still shows 270.00; with the migration and `DISCOUNT_SELECT` asking the new function it shows 486.00 (rows 240.00 / 246.00, the bill's two discount lines back). So the cause stated in 9.5 section 16 is right but not complete: a migration alone does not correct the report, and the bill's discount lines were wrong too.

## 3. The rule restored (no new rule)

- POS-5 contract 5.2 and 5.4: a discount is given **before payment only**; after payment there is only a refund, and the bill never changes (PKQ-27).
- POS-5 contract 5.1 and 5.3: the bill takes the cancellations made before payment; a cancellation written with a refund belongs to the refund (`pos_order_cancelled_total`: `refund_id IS NULL`).
- POS-5 contract 9.2 (Security review M-4): **a closed day's report never changes.**
- 5.2: an order discount "only goes down", never up.

So what a discount counts is decided by the cancellations before payment only; for a paid order Σ `counted_amount` = its bill's `discount_total`, before and after any refund. The refund itself is shown where it is today (section 3 refunds, "Sales less refunds").

## 4. Changes

**Database** (migration `202612310700_pos_discount_counts_before_payment.sql`; the number is final only at merge):

- new function `pos_line_cancelled_before_payment(line)`: Σ quantity of the line's cancellation lines whose cancellation has no refund;
- `pos_order_discount_total` re-created: it asks the new function instead of `pos_line_cancelled_quantity`. Nothing else in its text changes.
- No table, column, constraint, index, trigger, row or grant changes (the runtime role runs the new function like the old one: checked). Nothing is back-filled. Down restores the old function text and drops the new function; it changes no row, so it refuses nothing (roll the backend back first).

**Backend** (to build): `DISCOUNT_SELECT` in `pos5-sql.ts` asks `pos_line_cancelled_before_payment(l.id)` in its two places. `report-sql.ts` is not changed. No route, request or response shape changes; no new error code.

**Frontend** (to build): `refundProposal` in `frontend/src/features/pos/approvals/discount-math.ts` takes the order discount's share as `counted_amount` / base, where the base subtracts the line discounts of lines with `left_quantity > 0`. After a first refund of a discounted line that base (2 700) no longer fits the corrected `counted_amount` (246): a second refund of the mango would be proposed with a discount share of 27.33 instead of 30.00. The base must subtract the line discounts that count (`counted_amount` above 0). It is a proposal only (the server's limit is the bill less its refunds), but it must stay right. Read from the code, not run.

**Past days** come right by themselves: every figure above is computed when it is read. No stored figure holds the wrong number: `pos_bill.discount_total` and `pos_rider_handover.discount_total` are written while the order is unpaid (no refund exists yet; a paid-before hand-over stores 0), the day close stores no report, and the 10.1 ledger posts nothing from POS discounts.

## 5. Readers checked

"Before payment" = must not count a refund's cancellation. "All" = must count it, stays on `pos_line_cancelled_quantity`, **unchanged**.

| Reader | Needs | Effect of the fix |
|---|---|---|
| `pos_order_discount_total` (function) | before payment | corrected for paid orders with a refunded line; identical for every unpaid order |
| its callers `pos_guard_bill_pos5`, `pos_guard_rider_handover` (not paid before), `pos_guard_unpaid_print`; `readOrderMoney` (pay, credit request, hand-over, unpaid bill); `order-list-sql.ts` (source NOW) | run only for an unpaid order: no refund exists | identical |
| `readOrderFigures` | uses the bill once paid | identical |
| `DISCOUNT_SELECT` → `readDiscounts`: order screen, bill / receipt discount lines, day report section 3 and its CSV, cancel and discount dialogs | before payment | corrected (section 2); identical for unpaid orders |
| `pos_guard_discount` (bases), `readBillState` / `billTotalOf` / `orderDiscountTotal` (a request's "bill after") | unpaid only | not changed, identical |
| `pos_guard_cancellation_line`, `pos_check_cancellation_state`, `pos_guard_order_line`, `pos_guard_spare_use` (what is left of a line, also for a refund's cancellation) | all | not changed |
| `inventory_validate_sale_consumption` (stock from sales) | all | not changed |
| `order-sql.ts` (`cancelled_quantity`, `left_quantity`, KDS lines, spare), `order-write.ts`, `spare-write.ts` | all | not changed |
| Day report R1 (sales), R3 statements, R4 items; Z-report, Sale report (8.2 S-1), Item sale, dashboard amounts | bill figures or the cancellation rows themselves; none calls either function | identical |
| Dashboard count of discounts ("dafa") | `R3_discounts` status | identical |

## 6. Not touched

`pos_line_cancelled_quantity`, every guard and trigger, every table and row, `report-sql.ts`, the sales reports, the Z-report, the dashboard, stock, the kitchen screens, permissions, grants.

## 7. Acceptance criteria

1. **The failing case first:** the case of section 2 (order discount, then a line discount, paid, day closed, the whole discounted line refunded the next day): day report section 3 total 486.00 and rows 240.00 / 246.00, the order's `discounts` the same, the bill's discount lines the same two lines, before and after the refund. The test fails on main 9d7c30fd.
2. For every paid order `pos_order_discount_total(order)` = `pos_bill.discount_total` = Σ `counted_amount` of its discounts, before and after: a refund of money only; of part of a line without a discount; of a whole line; of a whole line with a line discount beside an order discount; of a deal line with a discount (with its parts); of the whole order.
3. Cancellation **before** payment is unchanged: a discounted line cancelled whole has its discount REMOVED and counts 0.00; a part cancellation lowers a percent order discount (POS-5 2.6 vector: 340 → 255 → 85).
4. A closed day: every statement of the day report and the whole `GET /api/pos/reports/day` answer are the same before and after a next-day refund, except the refund's own rows in the refunding day.
5. Equalities, before and after each refund: day report `sales.total.discounts` = Z-report `total.discounts` = Sale report discount = dashboard discount amount = Σ `discount_total` of the day's bills and unpaid hand-overs; and now also day report `actions.totals.discounts` of ACTIVE discounts of paid orders = Σ their bills' `discount_total`.
6. Every other reader: on the demo data and on the three test days, the answers of the order list, order detail (lines, `cancelled_quantity`, `left_quantity`, figures), KDS board, stock from sales, Z-report, Sale report, Item sale and dashboard are identical before and after the migration; only the discount rows of orders with a refunded line differ.
7. The second refund of the order of section 2 (the mango) is proposed with the order discount's share 30.00 (frontend unit test).
8. Migration: fresh run, second run does nothing, upgrade from 202612310650, Down then Up gives the same schema, the runtime role (shipped `runtime-grants.sql`) runs both functions; `docs/reference` is current.

## 8. Old tests that must pass

Full backend and frontend suites at the end (Lean rule 5). Of what changed: `pos5-migration`, `pos5-review-fixes`, `pos6-db`, `pos-approvals`, `pos-payments*`, `pos-riders*`, `mahir-2-order-lists` (figures agreement), `mahir-3.3a-deal-cancel-addons`, `mahir-8.1-sales-reports`, `mahir-8.2-sales-lists`, `mahir-8.3-item-sales`, `dash-1-dashboard`, `item-postgres`, `uom-brand-pack` (migration lists), `db-reference`, `tests/unit/reference-docs`, the test that compares `report-sql.ts` with the contract, frontend `discount-math` tests.

## 9. Checks run by the architect (2026-12-25, PostgreSQL 16, databases `itpfix_test`, `itpfixmig_test`)

- Repro before the fix: 486.00 → 270.00 (section 2). With the migration only: function 486.00, report still 270.00. With the migration and `DISCOUNT_SELECT` changed (tried, then reverted; not committed): 486.00 everywhere; 0 paid orders where the function differs from the bill.
- Migration: upgrade from 0650, `migrate:check` (one pending, then none), second run "No migrations to run", Down (80 applied, old text back, new function gone) and Up: schema dump identical to the first Up.
- `npm run db:reference` and `-- --check`: current. Typecheck and lint: pass. 22 test files, 248 tests of the list in section 8 (without 8.3, pos-payments API and frontend): pass. The full suites were not run (QA, at the end).

## 10. Open for the owner

Nothing: the rule is the recorded one (section 3).

## 11. Seen, outside this fix (for the Master)

- `counted_amount` in the day report is the figure of **now**, not "as at" the close (`report-store.ts` reads `readDiscounts`). For a paid order that is the same after this fix. For an order of a closed day that was still unpaid at the close (out with a rider) and is cancelled or paid later, the row may still move. Not reproduced here; it needs its own look.

## 12. Build record (2026-12-25, one builder)

**Changed.** `backend/src/pos/persistence/pos5-sql.ts`: `DISCOUNT_SELECT` asks `pos_line_cancelled_before_payment(l.id)` in its two places (nothing else). `frontend/src/features/pos/approvals/discount-math.ts`: the refund proposal is `returnedItemsRefund` (section 4 calls it `refundProposal`); its base now subtracts the line discounts that count (new `countedLineDiscountsPaisa`); `lineDiscountsPaisa` and the two previews of unpaid orders are not changed. Tests: new `backend/tests/integration/fix-refund-discount-postgres.test.ts` (11 tests), one test added to `frontend/src/features/pos/__tests__/pos5-units.test.ts`; `tests/integration/helpers/sales-days.ts` takes optional orders at the end of day 2 and returns `post` (the 8.1, 8.2 and 8.3 tests pass unchanged). Not touched: `report-sql.ts`, `pos_line_cancelled_quantity` and its readers, the migration, routes, permissions, error codes, dependencies.

**Red, then green.** With the migration applied and the old `DISCOUNT_SELECT`: 6 of 11 backend tests fail, each on `counted_amount` (section 2 after the refund: order rows 270.00 / 0.00 and one bill line 270.00 instead of 246.00 / 240.00 and two lines; the deal 100.00 instead of 315.00; the whole order 64.00 instead of 124.00; day report section 3 of paid orders 1 261.00 against bills of 1 752.00), while the function already reads 486.00. With the change: 11 of 11. Frontend: the second refund was proposed 316.30 (share 27.33); now 313.20 (share 30.00). The test uses a first refund lowered by the cashier to 2 000.00: when the first refund is the full proposal the cap "at most the refundable" already gave 313.20.

**Criteria covered by the new backend test.** 1 (section 2, two refunds in a row, closed day: the whole day report answer and its six CSV sections equal before and after), 2 (money only; part of a line without a discount; a whole line without a discount; a deal with an add-on and a line discount; the whole order; and every bill of the database), 3 (340 → 255 → 85; a discounted line cancelled whole: REMOVED, 0.00), 4, 5 (day report = Z-report = Sale report = dashboard = stored bills and unpaid hand-overs; section 3 of paid orders = their bills), all on real PostgreSQL through the API with the runtime role.

**Nothing else moved (criterion 6), on a copy of the demo data** (`itpfixdemo_test`, 160 710 orders; seven discounted orders added through the API on the open day, five of them refunded: money only, part of a line, a discounted line whole, the whole order, two refunds in a row; one cancelled before payment). 1 224 answers were read with main 9d7c30fd before the migration and again with this branch after it: 11 sampled days (day report and its CSV sections, Z-report, Sale report by day / order type / shift / cashier, Bill wise, Item and Category sale, registers, pack, order lists and their summary and CSV, stock used by sales), 127 bills, 249 orders (view, bill, history), 52 refunds, the dashboard and its trend, the kitchen board, spares, due orders, unpaid orders. Identical: 1 213. Different: 11, all discount lines of the three orders with a refunded discounted line (their order view, bill and receipt; section 3 of the open day and its CSV: total 1 869.50 → 2 127.50). With the migration alone and main's backend: 0 different. In the database: only the two functions of the migration differ; `pos_order_discount_total` differs for those three orders only (now their bill's 110.00, 390.00, 423.00); `pos_line_cancelled_quantity` of every cancelled line is the same; no row changed besides the migration row and the login of the check.

**Checks run.** Backend and frontend typecheck and lint: pass. Both builds: pass. Migrations on a new database, then `migrate:check`: nothing pending. `db:reference -- --check`: current. Backend unit tests: 102 files, 1 728 tests pass. Integration (PostgreSQL 16): 26 files, 358 tests pass (this fix, pos5 migration and review fixes, pos6, pos3 review fixes, pos-approvals, pos-payments, pos-riders, 1.8 discount, 2 order lists, 3.3a, 8.1, 8.2, 8.3, 9.3, dashboard, item and uom-brand-pack migration lists, db-reference). Frontend `src/features/pos` and `src/app`: 67 files, 1 037 tests pass. The full integration suite was not run (the Master, at the merge).

**Limits.** On the demo copy the refunds were made on the open day (a closed day with a next-day refund is in the integration test) and no deal was refunded there (the integration test does). The demo data has no order counters and 11 281 bills whose discount was loaded without discount rows; the counters were set on the copy only. Six sampled demo bills answer HTTP 500 before and after alike (demo rows; outside this fix, for the Master).
