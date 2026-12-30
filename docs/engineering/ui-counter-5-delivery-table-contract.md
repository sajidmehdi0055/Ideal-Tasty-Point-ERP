# UI Counter 5: the Delivery orders table

Authority: owner, chat "UI Counter", 2026-12-30: 18:47 (the Delivery tab like Mahir's Delivery orders, "taqreeban 100%"), 19:03 (PKQ-335: the chat may change more than the look; no doubled code, no unnecessary code, security stays right), 19:13 to 19:28 (PKQ-336: meanings and rules), design board "Delivery orders: nayi list" in https://claude.ai/artifact/4BEukU63g8r364fkWX4Z8V, "OK" 19:34 (PKQ-337). Design copies: `docs/design/ui-counter-1/delivery-orders.dc.html`, `delivery-bulk-payment.dc.html` (the next slice).
Module: POS. No migration, no new permission, no new dependency, no new write route. Reviewers: QA and Security separately (payment is opened from the rows). The Master merges.

## 1. Scope
In: the Counter's Delivery tab as a table (replaces the cards of Mahir 2.7, `lists/DeliveryList.tsx`, removed): filters, status chips with counts, search, columns, print, CSV, the rider chosen and handed over on the row, the times, five row buttons.
Not in, next slices: tick boxes and Bulk print / deliver / payment; the "Due order" (lock) button (who may press it and what it stores is asked first); a rider's return without the payment, and the automatic return when he is given a new order (needs a stored return time: Architect, migration); Mahir's kitchen status "Pending" (our kitchen has no "started" step to tell it from Processing).

## 2. Allowed files
Backend: `pos/domain/order-schemas.ts`, `order-types.ts`, `pos/persistence/order-list-sql.ts`, `pg-pos-order-repository.ts`, `pos/application/order-service.ts`, `order-repository.ts`, `pos/api/register-pos-orders.ts`, one new integration test.
Frontend: `pos/lists/` (`DeliveryOrders.tsx`, `delivery-times.tsx`, `use-order-list.ts`, `OrderListPrint.tsx` new; `DoneOrders.tsx`, `Dispatcher.tsx`, `order-actions.tsx` give up or share code), `pos/riders/ReceiveDialog.tsx` (`onlyOrderId`), `pos/order/PosPage.tsx` (the tab), `pos/api.ts`, `types.ts`, three icons, tests.

## 3. Server (reads only)
- `GET /api/pos/orders?view=delivery`: the `view=full` row plus `customer_phone`, `delivery_address`, `kitchen_step`, `planned_rider_name`, `rider_phone`, `handover_id`, `slip_id`, `handover_status`, `handed_at`, `due_at`, `delivered_at`, `back_at` (the receipt's `settled_at`, as on the Dispatcher), `target_minutes` (the hand-over's return minutes, before it the area's), `rider_avg_minutes` and `rider_orders` (the rider's, or the planned rider's, settled hand-overs of the order's business day, out to back). `board` and `full` rows are unchanged.
- New filters of the order lists (list, summary, CSV): `find` (token, order or bill number, customer name, phone, address; `#1043` and `B-409` as the rows print them), `assigned_rider_id` (hand-over's rider, else the planned one), `date_of` (ORDER default, RIDER_OUT, DELIVERED, PAID: what `from` / `to` mean), `kitchen_step`, `delivery_step`.
- `GET /api/pos/orders/delivery-counts` (same filters): the number of orders at each step; the two step filters are ignored so the chips always show the whole filtered list.
- Kitchen step: SERVED = `kitchen_status` DONE; READY; ITEM_UPDATE = a ticket of a later batch still NEW; PARTIAL = some tickets Ready; PROCESSING = none. Delivery steps: AWAITING_RIDER (no hand-over, no planned rider), RIDER_ASSIGNED (planned), NOT_HANDED_OVER / HANDED_OVER, NOT_DELIVERED / DELIVERED, NOT_ENTERED / ENTERED (settled), PAID. One SQL definition serves rows, filter and counts.
- Permission: `pos.order.view`, as the list. Without `pos.rider.view`: no rider name, phone, plan name, hand-over (id, slip, status), times or average; and `date_of` RIDER_OUT / DELIVERED and `delivery_step` DELIVERED / NOT_DELIVERED answer 403 on the list, summary, counts and CSV (a filter would give the hidden times away), those two counts are null and the screen does not offer them. Without `customer.view`: no phone and no address (the Dispatcher's rule). Branch from the session.

## 4. Screen
- Opens on today, from the open business day's first date when that is earlier (an order of 23:50 stays in the list after midnight); left open, the range moves on at midnight by the server's clock unless the user chose dates. Cancelled and written-off orders are not listed.
- Times (owner's meanings): O.T order; I.H.T order to rider out; R.O.T rider out; D.T delivered; S.O.S order to delivered; A.D.T the area's target and a clock from rider out (before it from the order) to delivered: green, yellow from 75 % of the target, red from the target; R.E.T rider back; R.T.T out to back; R.A.T the rider's average; G.T total. A running time ends at Delivered, else at the rider's return, else at Done for a paid order that never went out with a rider.
- Rider: the select saves the existing plan ("Rider tay", `PUT …/planned-rider`); Handover opens the existing hand-over dialog with him preselected.
- Row buttons are the existing actions with their existing rules: cancel (opens the order, its cancel asks the reason and approval), view, edit (before payment), print (bill; the rider slip while out unpaid), payment (the payment window; for an order out with a rider the receive dialog with **only this bill ticked**: his other bills and the change stay on him, PKQ-336). An order paid before the rider left has nothing to collect: its return is entered with "Rider enter" in R.E.T (the same dialog). A button that is not possible is shown faded and cannot be pressed.

## 5. Must not
Change any amount, payment, receipt, approval, cancel or permission rule; show a rider or customer field to somebody who could not see it; change what the Done orders, Dispatcher or receive dialog do when opened as before.

## 6. Done when
Typecheck, lint, builds; backend unit and the new integration test; the frontend suite; screenshots at 1740 and 1366 px, light and dark, compared with the design; QA PASS and Security PASS on the exact commit. Full integration suite: the Master at the merge.

## 7. Review record
Round 1 on 5d5da620: Security PASS WITH NOTES (hidden times recoverable through filters; the rider-out filter's cost), QA FAIL (the range stood still at midnight) with minors (clock start, a second copy of the kitchen's ticker, search of printed numbers, rows after Load more, unending clock, planned rider's average). All fixed in the next commit; the shared ticker is `lib/ticker.ts`. Kept as notes: at 1366 px the last columns need a sideways scroll; the CSV holds the Done-orders columns, not the times; typed search text is in the request log, as the existing customer filter's.
