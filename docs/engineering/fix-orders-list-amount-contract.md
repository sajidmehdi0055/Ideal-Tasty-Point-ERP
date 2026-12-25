# Fix: the Counter's Orders list shows the bill's amount; Item sale and Category open on today

Module: POS. Source: owner, 2026-12-25 21:15 (PKQ-231). Branch `fix/orders-list-amount-and-report-day`, from main `9d7c30fd`. Display only (AGENTS.md lean rules): no table, migration, write, permission or change to a calculation; one builder, one combined QA + Security reviewer.

## 1. The two points

1. **Orders list.** `OrderBoard.tsx` shows `items_total`: the items less cancellations, without discount, tax and delivery charge. It shows the order's money as the bill has it: the bill's total when paid; the hand-over's amount while a rider is out with it unpaid; else what the bill would be now.
2. **Item sale** and **Category aur department** open on "Aaj" instead of "Kal". A link that names its days keeps them. Nothing else opens differently.

## 2. How

- The board row (`PosOrderRow`, the POS_ORDER live fields) gains `grand_total`. It is the existing `grand_n` of the Done orders list (`order-list-sql.ts`): that SQL part is shared, not written a second time, and must equal `readOrderFigures`. `items_total` stays as it is for its other readers.
- The list, a live update, a save's own answer and a page reload show the same amount. Every change of the amount (discount given, changed or removed, cancellation, area correction, items added, payment, hand-over) must reach the open list; an event that does not today is reported, not worked around in silence.
- "Collect Rs ..." of an order with a rider stays as it is. An order cancelled whole shows what the bill figures give (0.00).
- Unfinished orders at day close (`DayDialogs.tsx`) and the customer's history show `items_total` too: not changed here, told to the owner.

## 3. Acceptance

- AC-1 Orders list = order screen = Done orders list = bill, to the paisa: line discount, order discount, both, delivery charge, tax added and tax inside, part and whole cancellation, add-ons, deals, paid, on credit, out with a rider unpaid and paid before, refunded after payment.
- AC-2 The live list follows each change of section 2 without a reload.
- AC-3 Speed of the board with a full day's open and done orders, before and after, measured against ADR-0021 (200 ms).
- AC-4 Item sale and Category open on today's business day, also after midnight with the day still open; a link with days, Back and reload keep the days.
- AC-5 Branch isolation and permissions of the board as before; no other figure or screen changes; old tests pass.

## 4. Record

- Built 2026-12-25. The money joins moved from `order-list-sql.ts` to `order-sql.ts` (`ORDER_MONEY_FROM`, `ORDER_GRAND`), part of the board row's own FROM; the order lists use the same joins and take `grand_total` from the row. `OFFSET 0` makes the planner run each money function once per order. Every reader of the row (board, Unpaid, day close, hand-over candidates, saves, live events) has the field; only `OrderBoard.tsx` shows it.
- Tests: `orders-list-amount-postgres.test.ts` checks, after each change, the board, lists, order screen and that change's own live event against amounts worked out by hand.
- **No live event: a changed tax setting.** It changes what every unpaid order's bill would be, but `PUT /api/pos/bill-settings` publishes no POS_ORDER row, so an open list keeps the old amounts until it is read again (page reload, or that order's next change). Not worked around. The order screen reads the new amount.
- Live row size: up to 32 bytes more. At the largest numbers the columns hold, a 30-character reference in 3-byte letters is now left out of the event and read with the order (the existing `names_omitted` way).
- Speed (API, 30 calls, p50 / p95 ms, before -> after): 200 open of 510 orders: `pos/start` 10 / 14 -> 36 / 48, Unpaid 10 / 13 -> 62 / 92. 1,000 open orders: `pos/start` 29 / 36 -> 116 / 160, Unpaid 19 / 21 -> 120 / 123. Done orders list 13 / 15 -> 11 / 15, its totals 77 / 86 -> 34 / 55. No index added.
