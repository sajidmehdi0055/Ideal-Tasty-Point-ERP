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
