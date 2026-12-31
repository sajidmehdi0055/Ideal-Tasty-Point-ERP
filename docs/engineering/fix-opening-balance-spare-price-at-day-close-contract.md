# Fix: a customer's opening balance and a menu price written while the business day closes must not change the closed day

Module: POS (customers, menu prices, day close). Owner's instruction 2026-12-31 01:58, PKQ-359. Branch `fix/opening-balance-spare-price-at-day-close`, from main `20735f78`. Money: one builder, two separate reviewers (QA, Security). The sister of [fix-cancel-at-day-close-contract.md](fix-cancel-at-day-close-contract.md), whose table proved both gaps.

**Defect.** Both writes are stamped before their commit and do not lock the business day, so one stamped before `closed_at` and committed after it changes a day that is already closed:
1. Customer opening balance (`openingBalance`, `customer-store.ts`): the closed day's credit outstanding (`R4_credit`).
2. The menu price of a size that stands in a deal part kept as a spare (`menu_price_history.changed_at`): the closed day's value of the wasted spare (`R3_spares`). **Every** path that writes `menu_price_history` or a size's price counts (item form, price page, bulk change, import, undo, any other).

**Wanted.** Each of these writes and the day close of the same branch are in one clear order: the write commits first and the close counts it, or its stamp lies after `closed_at` and the closed day never sees it. From its close on a closed day answers the same.

**Rules.** The smallest change; reuse `shareOpenDayIfAny`. The day is locked before the customer, the menu version or any other row the close, an order or a payment also locks (POS-5 2.4), and before the stamp is taken; a stamp by transaction start (`now()`) would not be enough, check which it is. With no day open both work as today. No change to figures, API, permissions, error codes or `report-sql.ts`. No migration expected; if one is needed, stop and report. A long price write (bulk, import) must not hold up orders at the counter noticeably more than today: measure it; if it would, stop and report the choice.

**Not in this slice:** shift review, kitchen "Seen", blacklist decision, stock links (no figures); a whole new day started and closed within one write (known limit of the sister fix).

**Acceptance.**
- AC-1 A test that holds each write open across a close fails on the old code and passes on the new; the closed day's report and CSV are byte-identical from the close on. For prices: every write path.
- AC-2 The other way round: the close holds, the write comes; it finishes with a stamp after `closed_at`; nothing hangs.
- AC-3 Many of both, with orders, payments, collections and cancellations, and a close in the middle, repeated: no deadlock, no failed request that is not today's answer, no changed day.
- AC-4 No open day: both work as before.
- AC-5 Old tests: POS-1 (menu, prices, import, undo), POS-3, POS-5, POS-6, day report, dashboard, the cancel and discount fixes, accounts entries from the counter (10.3), CRM customer pages.

## Build record (2026-12-31, one builder)

**Cause.** `pos_customer_ledger.created_at` and `menu_price_history.changed_at` are stamped by the insert trigger with `clock_timestamp()`, before the commit (not by transaction start); neither write was in one order with the close.

**Fix.**
- Opening balance: `shareOpenDayIfAny`, before the customer.
- Menu prices: a lock of their own, advisory, `pos-prices:<branch>` (`price-close-lock.ts`). Price writes share it before the menu version (`menuWrite` with `prices`); the day close takes it alone before the day. `closeDay` is the only writer of `closed_at` in the code and the scripts.
- No migration; no API, permission, error code or `report-sql.ts` change.

**The choice** (Master, technical). Sharing the day row in price writes was tried and dropped: an order create needs that row alone, so any order waited for a whole save (2.1 s for a bulk change, 4.5 s for an import of 1 000 names and prices).
With the lock of its own no order touches it; one rule holds for all ten paths.

**The ten paths** that write `menu_price_history` (one writer, `appendPriceHistory`): price page, undo of a price, bulk change, import (these four can change a closed day); new item, new size, deal parts, new add-on group, new add-on, price group prices (these cannot; same rule). A bulk change or import without a price takes no lock.

**Lock order.** POS-5 2.4 (opening balance, menu price write, day close), POS-1 2.2, POS-3. The close asks for the price lock while it holds nothing, so no cycle can pass through it. PostgreSQL queues later price writes behind a waiting close, so steady price writes cannot hold it off. The lock ends with the transaction: saved, unchanged, refused or retried.

**What changes for a user.** A close asked during a price write waits for that write (an import of 1 000 rows: about 5 s), also when the close is then refused; there is no time limit on the wait, as for the day row today. A price write asked during a close waits for the close.

**Red / green** (`fix-opening-balance-spare-price-at-day-close-postgres.test.ts`, 49 tests): old code 36 failed, 13 passed; new code 49 passed. The 13 are guards that main also meets: AC-3, AC-4, the ten orders of another item, and no lock left behind.
- AC-3, 40 rounds with price page, bulk change and import: 0 deadlocks, 0 changed days; 231 price and opening writes overlapped the close that succeeded. The only refusal was today's `409 IMPORT_PREVIEW_STALE` (another menu write since the preview).
- An order of another item is saved while a price write of each path is still open.
- The gate, wait and deadlock helpers of the sister test moved to `helpers/day-close-race.ts`; its tests are unchanged.

**Measured** (ms; two runs each; three cashiers, 1 000 sizes, 5 saves, orders of an item not in the save):

| | Main | New |
|---|---|---|
| Longest order wait, price page 500 | 156 / 166 | 156 / 163 |
| … bulk, 500 names and 500 prices | 98 / 99 | 108 / 111 |
| … import, 200 names and prices | 75 / 82 | 84 / 92 |
| … import, 1 000 names and prices | 132 / 93 | 169 / 149 |
| Day close without price writes, p50 (p95), 180 closes of an empty day | 4.1 (7.2) / 4.3 (7.0) | 3.9 (6.5) / 3.7 (6.1) |

An order of an item that is in the save waits for the save, as on main.

**Known limit.** For the opening balance as in the sister fix: a whole new day started and closed within one write. Not for prices: their lock does not need an open day.

**Checks** (Node 24.24, PostgreSQL 16): typecheck, lint, build; unit 114 files / 1855 passed; the AC-5 files with this one, 56 files / 795 passed, 0 failed or skipped; `db:reference --check` up to date. After that run only the test gates changed (they now open after a failed test); both files that use them were run again, 65 passed.

**Not run:** the full integration suite, the frontend suite, `migrate:check`.
