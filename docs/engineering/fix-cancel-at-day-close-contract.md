# Fix: a cancellation written while the business day closes must not change the closed day

Module: POS (cancellations, day close). Owner's instruction 2026-12-30 14:12, PKQ-356. Branch `fix/cancel-at-day-close`, from main with `fix/closed-day-discount-as-of-close` (`4aecc3ad`, not on main yet) merged in. Money: one builder, two separate reviewers (QA, Security).

**Defect** (proved twice, [fix-closed-day-discount-contract.md](fix-closed-day-discount-contract.md) section 10, F-3): `openDayId` in `cancel-write.ts` reads the open day without a lock. A cancellation stamped (`created_at`) before `closed_at` but committed after the close changes the closed day's sales, cancelled and discount figures: the report was one thing at the close and another a second later. Only cancellations that make no spare are open to it (the spare guard already locks the day).

**Wanted.** Every cancellation (direct, by approval, with a refund) and the day close of the same branch are in one clear order: either the cancellation commits first and the close counts it, or its `created_at` lies after `closed_at` and the closed day never sees it. A closed day answers the same from its close on.

**Rules.** The smallest change: lock the day as other POS writes already do (reuse that helper and its place in the lock order; no new order that can deadlock with the close, payments, refunds, rider writes or the approver's password check). A cancellation while no day is open works as today. Two cancellations at once must not wait for each other. No migration expected; if one is needed, stop and report. No change to figures, API, permissions, error codes or `report-sql.ts`.

**Also check, report, do not fix:** whether the other writes the day report reads by moment (discount given / removed, delivery charge change, approval decision, spare closed, rider debt, credit) have the same gap.

**Acceptance.**
- AC-1 A test that holds a cancellation open across a day close fails on the old code and passes on the new, for: a line, the whole order out with a rider, by approval, with a refund; the closed day's report and CSV are byte-identical from the close on.
- AC-2 The other way round: the close holds, the cancellation comes; it finishes after the close with a later `created_at`, or gets today's answer for a closed day; nothing hangs.
- AC-3 Many cancellations, payments and hand-overs with a close in the middle, repeated: no deadlock, no wrong day.
- AC-4 No open day: cancelling an earlier day's unpaid order works as before.
- AC-5 Old tests: POS-3 to POS-6, both discount fixes, day report, dashboard, approvals.

## Build record (2026-12-30, one builder)

**Cause.** `cancelOrder` (direct) and `decideApproval` (kind CANCEL) read the OPEN day without a lock. `created_at` is stamped at the insert, before the commit; the close, holding the day alone, could stamp `closed_at` and commit in between. In the red test the closed day's sales went from Rs 540 to Rs 0 after its close.

**Fix.** `shareOpenDayIfAny` (`pos5-common.ts`): the statement of `shareOpenDay`, but null instead of `409 NO_OPEN_DAY` when no day is open. Both paths call it before their first row lock; `openDayId` is gone. Requests and refunds already used `shareOpenDay` and are unchanged. It looks a second time when it finds nothing: a statement that waited for a close cannot see a day started meanwhile.

**Why the two orders cannot disagree.** `closed_at` is stamped by the `BEFORE UPDATE` guard of the day row, and `created_at` by the insert guard of the cancellation, both with `clock_timestamp()`, each while its transaction holds the day (`FOR NO KEY UPDATE` and `FOR SHARE`, which exclude each other). So a cancellation that has the day first is stamped and committed before the close can read or stamp; one that comes second is stamped after `closed_at`. This relies on the server clock not being set back.

**Lock order.** Unchanged (POS-5 2.4): shift → **day `FOR SHARE`** → rider → order → tickets → hand-over → … For a cancellation the day step now applies to every mode, not only to a request (POS-5 2.4 row "Cancellation" (2b), row "Decision APPROVE" (3)). The old code took the day last, inside the spare guard. PostgreSQL reported one real deadlock from that (cancellation with a spare, order create, hand-over) when AC-3 ran on the old code; the automatic retry hides it from users. `FOR SHARE` does not conflict with itself, so two cancellations do not wait for each other over the day. A cancellation does wait for a close, or an order create, that already has the day; one that is only queued behind another cancellation is passed (measured by the Security reviewer), so steadily overlapping cancellations could delay a close, each for one short transaction.

**What changes for a user.**
- A close asked while a cancellation is being written waits for it, then counts it. Before, it was refused at once for a line or an approval (order still open, request still waiting).
- A cancellation with food that came back, arriving during the close, is now saved without a spare, as for a day already closed. Before, it got `409 NO_OPEN_DAY`.

**Red / green** (`fix-cancel-at-day-close-postgres.test.ts`, 12 tests): old code 8 failed, 4 passed; new code 12 passed.
- AC-1: only the whole order out with a rider could change a closed day. For a line and for an approval the old close was refused, so the figures could not move; those two tests are red because the close did not wait. The refund was already right and is green on both.
- AC-2: a cancellation arriving during the close was stamped before `closed_at` on the old code; now after it. A refund gets `409 NO_OPEN_DAY` on both.
- AC-3 on the new code: 40 rounds with 480 cancellations around the close, 34 of them overlapping the close that succeeded: 0 deadlocks, 0 failed requests, 0 changed days. The default is 6 rounds (`CANCEL_CLOSE_ROUNDS`). The load test first had too little overlap with the close; the test was corrected, not the code.

**The other writes** (each held open across a close with a throwaway test, not committed, unless marked "by code"). Not fixed here.

| Write | Same gap? | Proof or reason |
|---|---|---|
| Discount given / removed; delivery charge change | No | the order is unpaid and not handed over, so the close is refused: `DAY_HAS_UNPAID_ORDERS` |
| Approval decision (discount, cancel, refund) | No | the close is refused: `DAY_HAS_PENDING_APPROVALS` (tried with a rejected discount) |
| Spare wasted | No | the close waits for the spare's row lock; the closed day stayed the same |
| Spare used | No | by code: its order is not Done, `DAY_HAS_OPEN_ORDERS` |
| Rider debt received; credit collected | No | need an open shift: `DAY_HAS_OPEN_SHIFTS` |
| Rider write-off, hand-over, refund | No | by code: they already hold the day `FOR SHARE` |
| **Customer opening balance** | **Yes, money** | the closed day changed: credit outstanding (`R4_credit`) |
| **Menu price of a deal part kept as a spare** | **Yes, money** | the closed day changed: value of the wasted spare (`R3_spares`) |
| **Shift review** | **Yes, not a figure** | the closed day changed: reviewer and note |
| **Kitchen "Seen" of a cancellation** | **Yes, not a figure** | the closed day changed: seen by / at |
| **Blacklist decision** | **Yes, not a figure** | the closed day changed: status of the request; a blacklist request does not block the close |
| Department stock link, item's department | Probably, not a figure | by code only: `pos_day_stock_links` reads `menu_audit` by moment and the writes do not lock the day |

**Known limit.** With no day open there is no row to lock. If a whole new day were started and closed while one cancellation is still being written, that new day's riders section could change after its close. Closing this needs a lock in the day start too.

**Checks** (Node 24.24, PostgreSQL 16): typecheck, lint, build; unit 107 files / 1775 passed; the AC-5 files, 25 with this one: 307 passed, 2 failed at first. The two were the AC-3 test (too little overlap, corrected as above) and `pos5-migration` (another run held the migration lock); each passed when run again. `db:reference --check` up to date. No migration, permission, dependency, API or error code change; `report-sql.ts` untouched.

**Not run:** the full integration suite, the frontend suite, `migrate:check`.

**After the two reviews (2026-12-30).** Four lock-order tests (direct and by approval, stopped at the rider and at the order) assert that the cancellation already holds the day; with the day locked after the order all four fail. The file now has 16 tests, all passing.
When served food came back and no spare was kept, the message under "Order cancelled" now says so: no business day was open. It gives no advice to write wastage by hand: Done already took the recipe out of stock, a second entry would take it twice (screen text only, from the cancellation's own answer; a served line that came back has no other reason for no spare). It stays 5 seconds, like every success message.
