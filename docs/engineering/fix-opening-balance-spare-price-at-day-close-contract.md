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

**Status: not complete.** The opening balance and eight of the ten price paths are fixed. The bulk change and the import are stopped at a choice (below), as the rules above ask; until then their gap is open.

**Cause.** `pos_customer_ledger.created_at` and `menu_price_history.changed_at` are stamped by the insert trigger with `clock_timestamp()`, before the commit; neither write locked the day. Transaction start (`now()`) is not used.

**Fix.** `shareOpenDayIfAny` as the first statement of `openingBalance`, and of `menuWrite` when the caller says `prices: true`, before the menu version. No migration; no API, permission, error code or `report-sql.ts` change.

**Every path that writes `menu_price_history`** (one writer, `appendPriceHistory`; a size's price is written only with it):

| Path | Can change a closed day | State |
|---|---|---|
| Price page; undo of a price | Yes, the spare's value | Fixed |
| New item; new size; deal parts (extra amount); new add-on group; new add-on; price group prices | No (not a price an old spare is valued at) | Same lock, by the contract's rule |
| **Bulk change; import (`menu_prices`, `menu_sizes`)** | **Yes, the spare's value** | **Open** |

**Lock order.** POS-5 2.4 has two new rows (opening balance, menu price write); POS-1 2.2 and the POS-3 row name the day. The menu version now comes after the day; no order, payment or close locks it.

**The choice.** An order create needs the day alone, so it waits for the whole price write. Longest wait of an order (three cashiers, 1 000 sizes, 5 to 12 saves each; ms):

| Save | Order | Today | Day shared | Own lock |
|---|---|---|---|---|
| Price page, 500 prices (its limit) | no item of the save | 166 / 195 | 292 / 271 | not measured |
| Import, 1 000 prices only | no item of the save | 302 / 300 | 377 / 349 | not measured |
| Import, 5 000 prices only | no item of the save | 653 | 1 342 | not measured |
| Bulk, 500 names and 500 prices | no item of the save | 200 | **2 067** | 265 |
| Import, 200 names and prices | no item of the save | 163 | **972** | 195 |
| Import, 1 000 names and prices | no item of the save | 328 | **4 528** | 259 |
| Import, 1 000 names and prices | an item of the save | 3 575 | not comparable: refused orders (price changed) are not counted | 4 173 |

Today one order that names an item of the save already waits for it with the day in its hands, and stops every order behind it (last row). With the day shared this happens on every such save.
- **A. Share the day in these two as well:** `prices` in `bulk-store.ts` and `menu-import-store.ts`. The counter stands still for the length of the save.
- **B. A lock of its own (recommended):** price writes take an advisory lock shared, the close takes it alone before the day. Orders never touch it; only the close waits. It adds one statement to the close and one step to the lock order, for all price paths or for these two.

Both were run on the test file with all ten paths: A 36 of 36 (AC-3 with 40 rounds); B every AC-1, AC-2, AC-3 (20 rounds) and AC-4 test, and only the ten tests that assert the day lock itself failed, as they must. Neither is committed.

**Red / green** (`fix-opening-balance-spare-price-at-day-close-postgres.test.ts`). Old code, all ten paths: 34 failed, 2 passed (AC-4, AC-3). For the opening balance and the four paths marked Yes the closed day's report changed; the other six are red because the close did not wait. AC-3 is green on the old code too: it guards against deadlocks, the held tests prove the gap. Committed code: 30 passed, 4 skipped (bulk change and import in AC-1 and AC-2, waiting for the choice).
- AC-3, 40 rounds: 0 deadlocks, 0 failed requests, 0 changed days; 295 price and opening writes overlapped the close that succeeded.
- The gate, wait and deadlock helpers of the sister test moved to `helpers/day-close-race.ts`; its tests are unchanged.

**Known limit.** As in the sister fix: a whole new day started and closed within one write.

**Checks** (Node 24.24, PostgreSQL 16): typecheck, lint, build; unit 114 files / 1855 passed; the AC-5 files with this one, 56 files: 776 passed, 4 skipped, 0 failed (in five groups; two larger groups first ran into the time limit of the command, without a result). `db:reference --check` up to date.

**Not run:** the full integration suite, the frontend suite, `migrate:check`.
