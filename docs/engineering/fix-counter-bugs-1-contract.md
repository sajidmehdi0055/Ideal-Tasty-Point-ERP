# Counter defects, part 1: money figures (bug list 1, 2, 3, 9)

Authority: owner, chat "UI Counter", 2026-12-31 12:36 (PKQ-376); bug list of the chat "Bugs" on main 20735f78.
Module: POS. No migration, route, permission or dependency; no write route changed. Reviewers: QA and Security separately. The Master merges.

## 1. What changes
| No. | Defect | Fix |
|---|---|---|
| 1 | "Drawer mein cash" and Register Detail stay at the old amount after a paid-at-once sale or a refund | The Register bar reads the shift again after every save of this Counter (`Board.savedCount`), a credit collection on Due orders, and a live order row (a refund a Manager approved elsewhere; 600 ms debounce). Register Detail reads its figures itself when it opens; a failed read shows no figures and nothing to print |
| 2 | "Paisay lo" on Due orders took the money of an unpaid order as an advance; the order stayed due | Each due opens its own existing window: credit bills and the opening balance the credit collection, an unpaid order its bill payment, an order out with a rider the rider's return. One due opens at once, several are listed to pick from. `GET /api/pos/due-orders?group=customer` rows carry `credit_due` and `unpaid_orders` for it |
| 3 | An unpaid delivery order cancelled whole kept its delivery charge as "Grand total" | It owes nothing: delivery charge and total 0 in `readOrderFigures` and its SQL twin `ORDER_MONEY_FROM` (lists, summary, CSV, customer page, order screen, live row) and in the unpaid bill (`receipt-sql.ts`), as the approval's "Bill after Rs 0" |
| 9 | A cancelled order was offered to a rider | Left out of `GET /api/pos/orders/handover-candidates` (Dispatcher, rider hub, Rider aur area, hand-over window); on the screens one rule, `riderCanTake` (paid or unpaid only), for the hand-over window's list, the order screen, the board, Rider aur area and the lists |

## 2. Rules kept
- No business rule changes: an advance is still possible on purpose (the collection window says so); every payment keeps its own permission, shift and amount checks on the server.
- "Paisay lo" shows only when at least one due can be taken by this user: credit `customer.credit.collect`; an order `pos.payment.take` with an open shift; with a rider `pos.rider.view` (the return itself checks `pos.rider.receive`). An order waiting for an approval is listed but cannot be taken. Orders without a customer can be paid from their row too.
- A paid bill and an order out with a rider keep their stored figures. A paid order's bill is never made 0 by this fix.

## 3. Must not
Change what a bill, receipt, day report or Z-report counts; take an unpaid order as a collection; show a figure the server did not send.

## 4. Done when
Typecheck, lint, builds; backend unit; integration `orders-list-amount`, `mahir-2-part-b`, `mahir-2-order-lists`, rider and order-type tests; the frontend suite; a click-through on a test copy; QA PASS and Security PASS on the exact commit. Full integration suite: the Master at the merge.

## 5. Review record
Round 1 on a17e17b9: Security PASS WITH NOTES; QA FAIL: the order screen still offered a cancelled order to a rider. Fixed after it, with the minors: an old drawer read could overwrite a newer save; the "Paisay lo" list could reopen by itself; the unpaid bill of a cancelled order kept its delivery charge; missing tests of the Counter's wiring.
Left: after `feat/ui-counter-5-delivery-table` is merged, "Paisay lo" of an order out with a rider should open his return with only this bill ticked (`onlyOrderId`); today all his bills are ticked, as from the Riders tab. Every signed-in read of the Counter also extends the idle time of the login (older than this change).
