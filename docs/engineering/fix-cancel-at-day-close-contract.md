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
