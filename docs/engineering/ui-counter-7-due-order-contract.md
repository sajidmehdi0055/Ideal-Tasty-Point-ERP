# UI Counter 7: the "Due" button (taala)

Authority: owner PKQ-336 (b), PKQ-338, PKQ-378 (2026-12-31). Module: POS; one read function pair of Accounts (10.3). Touches money: two reviewers.
Migration `202612310850_pos_due_orders.sql`, grants at the end of `runtime-grants.sql`. No new permission, no new dependency. DEFAULT = taken by the chat, told to the owner (PKQ-378), open to change. Branch `feat/ui-counter-7-due-button`: UI Counter 6 (with 5) + `fix/counter-bugs-1` + `fix/counter-bugs-2`, all from main 20735f78; merging this one head brings all of them.
Paths below without a folder are `backend/src/pos/persistence/`; migrations by their number.

## 1. Rules
| # | Rule | Source |
|---|---|---|
| D-1 | "Due" puts an unpaid order into Due orders. Who: `pos.payment.take`, the permission of `POST /orders/:id/payments` (`payment-service.ts` payLater). No open shift needed | owner |
| D-2 | A name is required: the order's own (it stands), else a typed one; phone optional. The order row cannot take it later (`pos_guard_order`, 0340:301), and a dine-in order may hold no name, so the Due row keeps it. A typed name does not link or create a customer | owner; DEFAULT |
| D-3 | Every type but Market Delivery. Also while the kitchen still works; the day waits for Done as today | owner |
| D-4 | Out with a rider (today's order or one carried over): Due ends the hand-over; from then the customer owes it | owner |
| D-5 | The day closes over Due orders; any other unpaid order blocks it as today | PKQ-378 |
| D-6 | Paid by the existing route, any day, into the paying cashier's open shift | owner |
| D-7 | "Due se nikalein" only while the order's own day is open; the bill does not go back to the rider | DEFAULT |
| D-8 | The amount is fixed while in Due, as on a rider's slip: no items, discount, charge or area change, part cancellation or hand-over. Take it out first (own day open); an order that was out with a rider keeps the amount of his slip also then (its hand-over stays, ended), as every order handed over | DEFAULT |
| D-9 | Whole cancellation as today, also in a closed day | owner |
| D-10 | The sale counts in the **order's** day, the money in the day it is paid: the rule for riders' orders (PKQ-43, pos-5 5.7) | DEFAULT |

## 2. Data
- `pos_order_due`: one row per press (who, when, name, phone, the bill of that moment) and its end (`removed_by`, `removed_at`); at most one open row per order. A table, not columns on `pos_order`: a Done order's row accepts nothing but its payment (0340:357), and columns would lose the history. The runtime role writes only name, phone and who; amounts and times are the guard's. Never deleted.
- `pos_order_is_due(order)` is the one test: open row, unpaid, not cancelled whole. Payment and cancellation end Due by themselves; nothing is updated then.
- Hand-over end state `DUE` (`closed_at` set), written by the insert into `pos_order_due`. Rejected: CANCELLED needs a cancellation, WRITTEN_OFF makes it the rider's debt (`pos_rider_debt`, 202612200010:481), SETTLED needs a bill, and staying OUT keeps him owing.
- `pos_order_slip` (view): what an order owes on a fixed paper, hand-over or Due, at most one row per order (paid out of Due and then out with a rider: the hand-over alone, else the sale would count twice). Reports and Accounts read it where they read `pos_rider_handover` for money.
- Money audit: `DUE_ORDER` / `CREATE` and `UPDATE` (entity id = the Due row; after: order id, number, name, amount).
- System account `DUE_ORDERS`. CUSTOMERS cannot serve: its lines must name a customer (0500:504), and it is compared with the customer ledger every day (`accounts/domain/counter.ts` customers check).

### Merging with feat/mahir-11.3 (0820)
0820 re-creates `pos_guard_bill`, `pos_guard_rider_handover`, `pos_guard_bill_rider`, `pos_guard_setting_riders`, `pos_order_fingerprint`, `pos_accounts_day_read`, `acc_counter_day_lines` and adds `pos_guard_method_tax_group`. 0850 re-creates none: it patches the text that is in the database, and stops if a place is not found exactly. Proved in the order 0760, 0770, 0790, 0800, 0820, 0850. **A database that already has 0850 must not get 0820 afterwards**: 0820 would wipe the patches of four functions. If 0850 merges first, 11.3 must be renumbered after it and re-create those functions from the patched text. 10.4, 11.1 and CRM-3/4/5 re-create nothing used here; `activity_log` (11.1) shows DUE_ORDER by itself, its screen needs a label.
With 11.3, a Due order paid at the digital rate has another total; its `EARLIER_TAX` lines cover that, because they read the view too.

Taken in with main 48bb4ee8 (4th joint merge, PKQ-378 confirmed by the owner on 2026-12-31): the row of `pos_order_due` keeps the cash total; the digital total of a Due order is worked out live and cannot move, because the tax setting is locked (both rates and which payment carries which). The day reports' `TAX_DIFFERENCE` and `slip_tax_difference` read `pos_order_slip`, so they hold for a Due order as for a rider's. Activity (11.1) says "Due mein dala / Due se nikala"; it does not name the rider the order left or the customer. Test: "two tax rates" in the integration file.

## 3. What each action does
| Action | Own day open | Own day closed |
|---|---|---|
| Pay | works unchanged | API and DB refuse today (`pay-and-send.ts` ORDER_DAY_CLOSED; `pos_guard_bill`). DB opened for Due; the API check needs `&& !due` |
| Credit over the limit, with approval | works | `pos_guard_credit_request` opened for Due |
| Whole cancel | works | works today: `cancelOrder` takes the open day only if there is one, and neither guard asks the order's day. A cashier's request needs some open day |
| Part cancel, discount, charge, area, items, hand-over | 409 ORDER_IS_DUE | same |
| Refund | after payment, unchanged | unchanged |
| Take out of Due | works | 409 ORDER_DAY_CLOSED |
| Tax setting change | refused while any Due order waits, as for riders | same |

## 4. What must learn "Due" in code
| Place | Change |
|---|---|
| `pay-and-send.ts` payLater | closed day allowed when Due |
| `pg-pos-order-repository.ts` readDayBlockers | `unpaid_orders` without Due; new `due_orders: { count, amount }`, information only |
| `order-sql.ts` ORDER_ROW_SELECT / FROM, toOrderRow; `order-write.ts` 311, 410; `order-live.ts` | `in_due_since`; `customer_name` = the order's, else the Due row's. One LEFT JOIN on the open row; null once paid or cancelled |
| `pos5-common.ts` lockOrder; `discount-write.ts`, `cancel-write.ts` (LINES), `delivery-charge.ts`, `order-write.ts` addLines, `rider-handover.ts` | one shared `orderIsDue()` refusal, 409 ORDER_IS_DUE |
| `bill-settings-store.ts` 62-72 | count Due orders too: 409 TAX_LOCKED_DUE_ORDERS `{ count }` (else the guard answers 500) |
| `floor-sql.ts` 37 `running` and `card-parts.tsx` stillOpen | a Done Due order frees its table |
| `order-list-sql.ts` 42 `step_entered` | SETTLED or DUE (nothing left to receive from the rider) |
| `order-list-sql.ts` readUnpaidDues, `due-orders-sql.ts` | already lists every unpaid order of any day. Add `in_due_since`, `due_by_name`, the day and phone (the customer's, else the Due row's) to `open` |
| `order-history-sql.ts` 120 | today every closed hand-over that is not written off reads "hand-over cancelled": limit it to CANCELLED / WRITTEN_OFF; add DUE_MARKED and DUE_REMOVED |
| `report-sql.ts` R1_sales (and its text in pos-5-contract 9.3) | join `pos_order_slip` for `pos_rider_handover`; + `due_unpaid` = Σ amount_due not billed, h_status DUE, not cancelled whole |
| `sales-report-store.ts` unpaidSql | same join; DUE and closed_at ≤ fin.at: CANCELLED_LATER if cancelled whole by fin.at, else new kind `DUE` |
| `sales-report.ts`, `sales-list-store.ts` UNPAID_KEY, `dashboard-read-contract.ts`, `report-store.ts`, `report-csv.ts` and their screens | the kind `DUE` / figure `due_unpaid` |
| `rider-types.ts`, `rider-events.ts` | status and outcome `DUE` |
| `accounts/domain/chart.ts`, `opening.ts` | key and seed 1240 `DUE_ORDERS` (hand_allowed false); PosPart and opening row (shown when not 0); in NOT_TYPED |
| `money-audit.ts` | entity `DUE_ORDER` |

No change: rider totals, riders-out digest and carry, R4_riders, dispatcher, overdue alert (all ask OUT or `closed_at`); change money stays out and comes back by its slip alone (`rider-schemas.ts` 81); rider performance and average count SETTLED only (DEFAULT: a Due delivery has no return time); "Delivered" can no longer be marked, as after a receipt; KDS; customer spend (paid bills); unpaid count of the Counter (still holds today's Due orders).

## 5. Reports and books: proof
Without section 4, a Due order without a rider is **never** a sale: R1 counts a bill or a hand-over at the close, and the later bill belongs to an order of another day (Z: EARLIER_ORDERS). Its payment day could not be posted either: C3 credits only through a hand-over. Walk on real PostgreSQL, tax 10 %, 330 each: X paid; A, D Due; B rider then Due; C, E with the rider at the close.
| | Before | With 0850 |
|---|---|---|
| Day 1 sale (R1) | 1,320 | 1,980 = 330 cash + 990 Due + 660 rider |
| Day 1 entry | | balanced; DUE_ORDERS 990, RIDER_CASH 660 + 100 change |
| Day 2: C to Due, A and B paid, D cancelled | | sale 0; cash 660; balanced; C16 rider to Due 330, C3 −660, C4 −330 |
| Left | | DUE_ORDERS 330 (C), RIDER_CASH 430 |

Nothing is counted twice, and day 1's lines read the same after day 2. Drawer variance: only real payments enter a shift. Sync: every table is copied (ADR-0028); the new account means a fresh full copy after the release, as after every migration. Backup: no change.

## 6. Races
Lock order as pos-5 2.4: open day FOR SHARE (`shareOpenDayIfAny`), rider (`lockRiderOfOutOrder`), order, hand-over, setting.
- Due / pay / cancel: one order lock; the second gets ORDER_ALREADY_PAID, ORDER_CANCELLED, or pays a Due order.
- Due / rider receipt: rider then order on both sides. The receipt gets 409 HANDOVER_NOT_OUT and nothing of it is saved; the screen reads the rider again. Its text says "already received": say "received or put in Due".
- Take out / day close: the day lock; never an unpaid order that is not Due in a closed day.
- No Idempotency-Key: the state answers a repeat. Pressed again on a Due order, or taken out again: 200, nothing written.
- A write that locks its orders itself asks `assertNotDue` after the lock, in its own statement (an order put in Due while it waited: 409, not 500). An order that went with a rider between the two locks of Due or of a cancellation starts again (`lockRiderAndOrder`).

## 7. API
`POST /api/pos/orders/:id/due`, body `{ customer_name?: customerNameField, customer_phone?: phoneText }` strict. 200 `{ order: PosOrderRow }`.
404 POS_ORDER_NOT_FOUND; 400 CUSTOMER_NAME_REQUIRED path (order without a name); 409 ORDER_ALREADY_PAID, ORDER_CANCELLED, ORDER_WRITTEN_OFF, APPROVAL_PENDING, CREDIT_APPROVAL_PENDING, MARKET_DELIVERY_NOT_DUE, NOTHING_DUE (amount 0: pay it as today).
Writes: the row; if a rider had it, RIDER_OVERDUE_RESOLVED (outcome DUE) and his live row; audit; the order's live row last.
`POST /api/pos/orders/:id/due/remove`, body `{}`. 200 `{ order }`; 404; 409 ORDER_DAY_CLOSED, ORDER_ALREADY_PAID, ORDER_CANCELLED.
`PosOrderRow.in_due_since: string | null` (one time only: a live row has 1 KB; who it was stands in the history and in Due orders; not `due_at`, which is the rider slip's time on a delivery row); `payment_state` stays UNPAID. The Due tab "Orders" shows the unpaid orders with `in_due_since` set (name, phone, order time, `due_by_name`, `business_day_id` in the customer rows' `unpaid_orders`), from `GET /api/pos/due-orders`; its permissions stay `customer.view` + `pos.order.view`.

## 8. Tests
Integration: who may press (403 without `pos.payment.take`; other branch 404); names (own, typed, missing); every refusal of 7; rider's order today and carried over; receipt with a Due order in it; each action of 3 in both days; close with Due / with plain unpaid / with Due not Done; pay in a later day and shift; undo and Due again; two sessions for each race of 6; day report, Z, Sale report, dashboard and accounts checks over the walk of 5 with 0 differences; floor; history. Migration: fresh, repeat, Down / Up identical, Down refused with data, existing chart, grants. Unit: due rows, live row, report text, chart seed.
`pos5-migration-postgres.test.ts` pins the list of migrations: add 0850 (63 names after main 48bb4ee8).
Mutations that must fail a test: `NOT pos_order_is_due` out of the day guard or the bill guard; the day lock out of the removal; `h.closed_at <= t.at` out of the day facts; the view back to `pos_rider_handover` in R1; WRITTEN_OFF for DUE in history; the API's Due exception made for every order.

## 9. Screens
`lists/DueDialog.tsx` (the window: amount, the order's own name or a typed one, phone, the rider's note), opened by the lock button of a Delivery row (the last one) and by "Due" in the order's payment block (every other type). `lists/DueOrders.tsx` opens on the new tab "Orders" (rows with `in_due_since`, newest first, from the customer rows it already reads; no new read). "Paisay lo" = the window each due already had. "Due se nikalein" only for an order of the open day. Everywhere else: badge "Due", no Edit / Add items / part cancel / discount / charge / hand-over button; the server refuses them anyway. The day-close window names the Due orders that stay; reports and the dashboard have a "Due orders" line.
Deploy: API, migration 0850 and screens together, then `runtime-grants.sql`; the live copy (Sync) needs a fresh full copy.

## 10. Left open
- Inherent to the owner's rule, told to him: a cashier who took cash can press Due (trace: audit, history, "Due kis ne kiya", the reports' Due line); Due has no credit limit; a rider's bill leaves him without a Manager.
- A name typed in the Due window is not found by the order search (it is in Due orders).
- The Counter's number on "Unpaid" can stay one too high after a rider's order of an earlier day is put in Due, until the next read. A planned rider can still be set on a Due order; it is not handed over.
- No daily accounts check compares account 1240 with the Due list; the tests do.
