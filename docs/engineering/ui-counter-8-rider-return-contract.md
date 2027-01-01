# UI Counter 8: the rider's return without the payment ("Rider wapas")

Authority: owner PKQ-379 (2027-01-01), PKQ-336. Module: POS only. Rider records: two reviewers. Migration `202612310950_pos_rider_return.sql`.
No new permission, dependency, table or view. DEFAULT = decided by the architect, open to change. Files without a folder: `backend/src/pos/persistence/`.

## 1. Rules
| # | Rule | Source |
|---|---|---|
| R-1 | "Rider wapas" writes only when he came back and who pressed. Drawer, bill, what he owes, hand-over status, day close: unchanged | owner |
| R-2 | One press marks every hand-over he has OUT without a return, of any day, with one time | owner |
| R-3 | A new hand-over to a rider who is out writes that return itself, in the same transaction, before the new rows | owner |
| R-4 | Shown return = `COALESCE(returned_at, settled_at)` | owner |
| R-5 | Late (state, badge, count, alert) ends at the return | owner |
| R-6 | `pos.delivery.handover`. Once, no undo. Needs no open day, shift or active rider (as "Delivered") | owner; DEFAULT |
| R-7 | "Delivered" ends at the return, as it ends today at the receipt. Its time is the moment of the press: pressed after the return it would be later than the return and spoil the delivery times of report 8.5 | DEFAULT |

**Three states, never mixed:** *away* = OUT and `returned_at IS NULL`; *back* = OUT with a return, still owes; *closed* = every other status. Only "late" and "out now" ask for *away*. Everything about money keeps asking for OUT.

## 2. Data (proved draft)
- `pos_rider_handover.returned_at`, `returned_by`. Not on the slip (an order of a slip can end alone), not a table (one return per hand-over, no undo).
- CHECK `pos_rider_handover_returned`: both or none; not before he left; not before `delivered_at` (this is also the database's stop for R-7).
- `pos_guard_handover_returned()`: only OUT, once, nothing else of the row with it. Time = `statement_timestamp()`: one UPDATE statement gives all rows one time. `clock_timestamp()` gave three times for three rows. Never before he left or before "Delivered" (`GREATEST`): a server clock set back would otherwise stop the press and every new hand-over to him with a 500.
- Triggers split as in 0850; the big guard's text is untouched: `_guard` (INSERT), `_update_guard` (UPDATE, return unchanged), `_return_guard` (return changed), `_starts_out` (INSERT with a return: refused). Receipt, Due, cancellation and write-off work on a returned row and keep its time.
- Grant, one line at the end of `runtime-grants.sql` (SELECT is on the whole table already; `returned_at` is never granted):
  `GRANT UPDATE (returned_by) ON pos_rider_handover TO :"runtime_role";`

## 3. Write path: one function, `rider-return.ts`
`writeRiderReturn(client, auth, rider: { id, name }, slipId: string | null)`, for a caller that holds the rider's lock:
1. `UPDATE pos_rider_handover SET returned_by = $user WHERE rider_id = $rider AND branch_id = $branch AND status = 'OUT' AND returned_by IS NULL RETURNING …`. A statement of its own, after the lock. No row: return, write nothing.
2. Per row `RIDER_OVERDUE_RESOLVED`, new outcome `RETURNED`, through `resolveRiderLate`. A later receipt, Due, cancellation or write-off uses the same dedupe key and adds nothing (`ON CONFLICT DO NOTHING`), so those four files stay.
3. One audit row (section 6).

- **Press:** rider `FOR UPDATE` + `markRecordLocked`, compare (section 4), write, then his POS_RIDER row last.
- **Hand-over (`rider-handover.ts`):** call it just before step (10), before the slip and its rows exist; else the new orders are marked too. His live row is published there already.
- **Live rows:** POS_RIDER only. DeliveryOrders and Dispatcher already re-read on it, and POS_ORDER has no field that changes; so no order is locked, and the hand-over does not lock his older orders.
- **Lock order** (pos-4 2.4) holds: rider, then hand-over rows. Every writer of a hand-over row takes the rider first (receipt, Delivered, write-off; cancellation and Due by `lockRiderAndOrder`), so the second of two waits and then reads the new state. No deadlock is possible on these rows.

## 4. API
`POST /api/pos/riders/:id/return`, body strict `{ handover_ids: uuid[] }` (1 to 200, unique): the orders the window showed. 200 `{ rider: RiderRow }`.
- No hand-over *away*: 200, nothing written (repeat press, second person, all received meanwhile).
- All *away* ones are in the list: mark them (listed ones that ended meanwhile are ignored).
- One *away* is not in the list (he left again with a new order): 409 `RIDER_OUT_CHANGED` `{ handovers: RiderHandoverBrief[] }`, nothing written; the window reads again and asks again.

So no Idempotency-Key: a late retry cannot mark a newer trip. 403 without the permission; 404 `POS_RIDER_NOT_FOUND` (also another branch); 400 body.
`POST /riders/:id/handovers`: body and codes unchanged; the answer's `rider` shows the new state (no extra field). `POST /rider-handovers/:id/delivered` on a returned one: the existing 409 `HANDOVER_NOT_OUT` (without the check in `rider-delivered.ts` the CHECK answers 500: seen).

Shapes: `RiderHandover` + `returned_at`, `returned_by_name`. `RiderRow` and `posRiderLiveFields` + `away_orders` (int), `away_since` (earliest `handed_at` of the away ones), `returned_at` (latest return of his OUT ones; null while `away_orders > 0` or when none is OUT). `next_due_at` becomes the earliest due time of the **away** ones, so every late badge ends without a change on its screen.

## 5. Readers
| Place | Change |
|---|---|
| `rider-sql.ts` RIDER_ROW_SELECT | the fields above, with FILTER in the same lateral. `out_orders`, `orders_due`, `outstanding`, `oldest_handed_at` **stay** |
| `rider-sql.ts` HANDOVER_SELECT | + `returned_at`, `returned_by_name` |
| `pg-pos-rider-repository.ts` handovers `late=true` | + `returned_at IS NULL` |
| `rider-dispatcher-sql.ts` | `back_at` = R-4. Late seconds: R-4, else now while OUT, minus `due_at`. Round trip: R-4 minus `handed_at`. State out = OUT without `back_at`. WHERE stays (a carried, back, unpaid order is still listed) |
| `order-list-sql.ts` | `step_entered` also with `returned_at`; `back_at` = R-4; the average takes every hand-over with a known return instead of SETTLED |
| `order-service.ts` | ENTERED / NOT_ENTERED now tell of a return: without `pos.rider.view` null in the counts and refused as filter, as DELIVERED is |
| `rider-hub-store.ts` performance | `on_time` and the average by R-4; still counts SETTLED only (settled = on time + late). "Returned" there is a cancelled order: stays |
| `order-history-sql.ts`, `order-history.ts` | kind `RIDER_RETURNED` after RIDER_DELIVERED, by `returned_by`; without `pos.rider.view` the event is left out (its time is what the list hides) |
| `dashboard-read-contract.ts` readRiders | `away_since` instead of `oldest_handed_at` ("min se bahar" is of the present trip), `returned_at`; list and totals stay (he owes). `with_rider` (`dashboard-store.ts`) stays: orders whose money is out |
| `rider-events.ts`, notifications `format.ts`, `types.ts` | outcome `RETURNED`, "Rider back" |

**Stay, because they are money or state:** `order-sql.ts` (WITH_RIDER), `pos5-sql.ts`, `pos5-common.ts`, `pay-and-send.ts`, `bill-settings-store.ts` (tax lock), `readRidersOut`, `pos_riders_out_digest`, day-close blockers and carry, `report-sql.ts` R1 / R4, `sales-report-store.ts`, `pos_order_slip`, `pos_accounts_day_read`, `pos_order_fingerprint` (a waiting approval does not go stale), write-off (still asks `due_at`), receipt. `order-times-store.ts` (8.5) never read `settled_at`: no change.

Frontend: `rider-math.ts` `isOut` **stays** (= he owes; it opens Receive and Write off). `use-riders.ts` outCount = `away_orders > 0`. RidersPanel / RidersPage badge: late, Out (away), "Wapas 14:32" (`returned_at`), else for change only "Change baqi"; `HandoverDialog` text and warning by `away_orders`, `away_since`, `outstanding`. RidersPage expand, ReceiveDialog and `hub-math.ts` (lateNow, lateMinutes, out, tripsOf): a returned order is neither out nor late; `averageRound` by `back_at`, not SETTLED. `dashboard/Money.tsx` riderState: "Wapas 14:32" instead of "min se bahar". `OrderDetail.tsx` and the Riders page's Hand-overs tab: "wapas 14:32" instead of out / due. `delivery-times.tsx` stays (it reads `back_at`).
`DeliveryOrders.tsx`: R.E.T = `back_at` if known (also for DUE), else the button while OUT and allowed; R.T.T the same; "Delivered" (single, bulk, Dispatcher) only without `back_at`. **Order paid before he left:** it stays OUT until its Rs 0 receipt and the day close lists it, so after the return the cell keeps today's "Rider enter" under the time. Dispatcher: today's order button "Wapas" opens the receipt; call it "Paisay lo" ("Rider enter" when the order was paid before he left), or two buttons say "wapas". `trail-text.ts`: RIDER_RECEIVED reads "Rider wapas aaya" today; now "Rider se paise liye", and RIDER_RETURNED takes the old words.

The window reads `GET /riders/:id/outstanding`, lists the hand-overs without `returned_at` and sends their ids; "Us ke paas rahenge" = `rider.outstanding` (with a line for older bills and change when they are in it).

## 6. Audit and activity
`pos_money_audit`: entity `RIDER`, id = rider, action `UPDATE` (both in the CHECK lists: no constraint is touched), before null, after `{ returned_at, slip_id | null, orders: [{ handover_id, order_id, order_number }] }`; `slip_id` = written by that hand-over. Do not use the key `name`: the map would print it as a changed name (seen).
`activity_log` shows it as it is (ORDERS, CHANGE; seen), so the view is not re-created. `map-orders.ts` `RIDER UPDATE`: with `after.returned_at` the text "ne rider X ki wapsi likhi", order by `onlyOrder(x, 'orders')`, field `date('returned_at', 'Kab')`. `access.ts`: RIDER needs `pos.rider.view` already.

## 7. Migration facts
- **Order:** node-pg-migrate refuses a number below one that has run. The Master's register (2027-01-01 17:17) moved this slice from 0920 to 0950, because 0900 (staff) and 0930 (follow-up calls) already wait on her branch. Whatever lands after it takes a higher number (CRM-6 holds 0910).
- **No overlap allowed:** another branch must not touch the `pos_rider_handover_*guard` triggers or re-create `pos_guard_rider_handover`. 0900 (staff) and 0930 (view) do not; 0910 was not read.
- **Down** refuses once a return is written; else it puts the schema back exactly.
- **Lock:** ACCESS EXCLUSIVE on hand-overs, no table rewrite; CHECK and foreign key read the table once (0.2 s on a copy with 1,000,000 rows).
- **Live copy:** the table is copied whole and its triggers do not fire there; a fresh full copy after the release, as after every migration.
- Deploy: migration, grants, API and screens together. Add 0950 to the pinned lists (`item`, `uom-brand-pack`, `pos5-migration`, `pos6-db` tests) and run `npm run db:reference`.

## 8. Tests
Integration `ui-counter-8-rider-return-postgres.test.ts`: `one press, one time, all days`; `money, digest and day close are the same before and after`; `repeat press writes nothing`; `a new order since the window: 409, nothing written`; `new hand-over writes the return, not on its own rows`; `no return for a rider who is not out`; `delivered before yes, after 409`; `receipt, Due, cancel, write-off after the return keep its time`; `without a press the return is settled_at`; `late ends in row, list, Dispatcher, alert; one resolve event only`; `late alert not yet sent is never sent`; `two presses / press and receipt / press and Due / press and hand-over at once`; `403, 404 other branch, runtime role cannot write returned_at`; `counts and filter without pos.rider.view`; `history, audit, activity text`; `carried order, closed day`. Migration: Down / Up identical, Down refused with data, grants. Unit: live row at most 1 KB, rider-math, hub-math, delivery times, trail text. Screens: the two approved pictures, and back but unpaid (no late, not counted out, Receive still there).
Mutations that must fail: `clock_timestamp()` in the guard; `OLD.status <> 'OUT'` or `OLD.returned_by IS NOT NULL` out of it; the hand-over's call moved after its inserts; the list comparison out; `returned_by IS NULL` out of the UPDATE; the away filter out of `next_due_at`; the away filter put into `out_orders` or `orders_due`; `settled_at` alone in any reader of section 5; the returned check out of `rider-delivered.ts`; the resolve event out.

## 9. Known effects
Two slips given one after the other to a rider who has not left yet: by R-3 the second writes the return of the first (a round trip of a minute, no late alert for it). Giving both orders on one slip avoids it. Put to the owner; until he answers, R-3 as written.
