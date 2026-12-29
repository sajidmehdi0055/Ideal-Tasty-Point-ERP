# Live data events contract (ADR-0021 D-02, slices L1 and L2)

Status: L1 on main (migration `202612110010_platform_live_data`); L2 implemented on branch `feat/live-data-l2` (no new migration: L1 already created the columns, tables and grants it uses). **POS-2** (migration `202612130010_pos_orders_kds`, [pos-2-contract.md](pos-2-contract.md) 9) adds the types `POS_ORDER` and `KDS_TICKET`, the department scope and the department-screen (STATION) stream: see "POS-2 additions" below. **POS-3** adds `payment_state` to POS_ORDER; **POS-4** (migration `202612150010_pos_riders_delivery`, [pos-4-contract.md](pos-4-contract.md) 11) adds `rider_id` and the value `WITH_RIDER` to POS_ORDER and the type `POS_RIDER`: see the amendments below.
Design: [live-data-events-design.md](live-data-events-design.md) (sections 3–8, 12, 13, 16 L1). Builds on the P1a stream ([notifications-p1a-contract.md](notifications-p1a-contract.md)) and the batch 2 list rows ([perf-batch-2-contract.md](perf-batch-2-contract.md)).

L1 covers **transfers and kitchen demands**; L2 adds **stock counts** (COUNT), **stock positions** (STOCK_POSITION: balances, minus stock, the ledger) and **imports** (BULK).

## REST: `live_version` (additive)

Every transfer and demand answer now carries `live_version`, a decimal string (a bigint, like other sequence numbers):

- `GET /api/inventory/transfers` rows, `GET /api/inventory/transfers/:id`, and the answers of send, receive and cancel;
- `GET /api/inventory/requisitions` rows, `GET /api/inventory/requisitions/:id`, and the answers of create, decide, send, close lines and cancel;
- (L2) `GET /api/inventory/counts` rows, `GET /api/inventory/counts/:id` and every count answer (start, add lines, entries, submit, send back, finalise, cancel), for counters too (it is not a figure);
- (L2) `GET /api/inventory/stock/balances` and `GET /api/stock/negative-balances` rows: the pair's **highest ledger number** (`ledger_seq`), which is also the version of its STOCK_POSITION.

`GET /api/stock/negative-balances?item_id=…&location_id=…` (L2, additive) answers only that pair's row (empty when it is not below zero): the Minus stock screen reads one row again after a change instead of the list.

It grows on every committed change of the record (drawn from `outbox_entity_seq` under the record's lock) and never goes down. A client keeps per row the highest `live_version` it has shown, whatever brought it (list, own save, refetch, event), and **drops anything not newer**. Compare as integers (`BigInt`), not as strings. Versions are comparable only within one node (`NODE_ID`).

## Stream: `GET /api/notifications/stream`

Same route, auth and behaviour as P1a. Live data is opt-in per stream:

| Request header | Meaning |
|---|---|
| `X-Live-Topics: TRANSFER,REQUISITION,COUNT,STOCK_POSITION,MENU,POS_ORDER,KDS_TICKET,POS_RIDER` | Types the app may show. Unknown names are ignored. The server keeps only the types whose view permission the user holds now: TRANSFER needs `transfer.view`, REQUISITION `requisition.view`, COUNT `count.view`, STOCK_POSITION `stock.view`, MENU `menu.view` (POS-1), POS_ORDER `pos.order.view`, KDS_TICKET `kds.ticket.view` (POS-2), POS_RIDER `pos.rider.view` (POS-4). A department screen (STATION) keeps only KDS_TICKET. |
| `Last-Event-ID: v2:<node>:<notification seq>:<data seq>` | Resume both notifications and data. A v1 id (`v1:<node>:<seq>`) resumes notifications only and starts data from now with a `data_reset`. |

**Without `X-Live-Topics` nothing changes**: no `data` / `data_reset`, `hello` without `data_seq` / `topics`, v1 ids (P1a clients are unchanged).

### Messages added (only for streams with accepted topics)

| Event | `id` | `data` |
|---|---|---|
| `hello` | — | P1a fields plus `data_seq` (the branch's latest data seq) and `topics` (the accepted list; may be empty) |
| `data` | `v2:<node>:<n>:<d>` | `{ "type": "TRANSFER", "id": "…", "version": "1234", "op": "UPSERT", "fields": { …list row… } }` |
| `data_reset` | `v2:<node>:<n>:<d>` | `{ "types": ["TRANSFER"] }`: changes of these types may have been missed; reload the visible page with the current filters (one request, from the first page) |

With topics accepted, `notification` messages also carry v2 ids, so the last id seen always resumes both. `reset` (notifications) has no id: the client keeps its data seq and takes the notification seq from `hello`.

### Fields: exactly the list row (strict schemas)

| Type | `fields` (and nothing else) |
|---|---|
| TRANSFER | `id`, `transfer_number`, `status`, `from_location_id`, `from_location_name`, `to_location_id`, `to_location_name`, `requisition_number`, `line_count`, `created_at`, `updated_at`, `live_version` |
| REQUISITION | `id`, `requisition_number`, `status`, `kitchen_location_id`, `kitchen_location_name`, `needed_by`, `line_count`, `lines_waiting`, `lines_ready`, `created_by`, `created_by_name`, `created_at`, `updated_at`, `live_version` |

| COUNT (L2) | `id`, `count_number`, `location_id`, `location_name`, `scope`, `status`, `round`, `line_count`, `counted_line_count`, `started_by`, `started_by_name`, `created_at`, `updated_at`, `submitted_at`, `finalised_at`, `live_version` |
| STOCK_POSITION (L2, `stock.view` only) | `item_id`, `location_id`, `quantity` (the balance), `ledger_seq`, `live_version` (= `ledger_seq`); the event `id` is `<item_id>:<location_id>` |
| POS_ORDER (POS-2, `pos.order.view` only; [pos-2-contract.md](pos-2-contract.md) 6.2, 9.1) | exactly the POS board row `PosOrderRow`: `id`, `order_number`, `business_day_id`, `token_no`, `order_type`, `table_name`, `customer_name`, `counter_name`, `kitchen_status`, `tickets_total`, `tickets_ready`, `items_total`, **`grand_total`** (PKQ-231, 2026-12-25: the bill's amount, = the order's `figures.bill_total`), `created_at`, `ready_at`, `done_at`, **`payment_state`** (POS-3: `UNPAID` \| `APPROVAL_PENDING` \| `PAID`; POS-4 adds `WITH_RIDER`; see the amendments below), **`rider_id`** (POS-4), `live_version`. Branch scope, no location, no department. ≤ 1 KB (worst case measured 966 bytes; with `payment_state` the POS-2 worst-case test row stays under 1 024 bytes). **≤ 1 KB (POS-5 build review, pos-5-contract.md 21.2):** when the row would exceed 1 KB (long names in 3- or 4-byte characters) it is sent with `customer_name`, `table_name` and `counter_name` null and `names_omitted: true`; the board keeps the names it holds and reads the order. `names_omitted` appears only when true. |
| POS_RIDER (POS-4, `pos.rider.view` only; [pos-4-contract.md](pos-4-contract.md) 6.2, 11.2) | exactly the riders row `RiderRow`: `id`, `name`, `phone`, `note`, `active`, `out_orders`, `orders_due`, `change_out`, `outstanding` (= `orders_due` + `change_out`), `oldest_handed_at`, `next_due_at` (late when it has passed; the screen compares it with the server clock each minute, no write), `live_version`. One row per rider: what he owes now. **No customer, no order, no hand-over detail.** Branch scope, no location, no department. ≤ 1 KB: when the row would exceed 1 KB (a long note in 3- or 4-byte characters) it is sent with `note: null, note_omitted: true` (as KDS_TICKET's `lines_omitted`); the screen keeps the note it holds or reads the rider. `note_omitted` appears only when true. |
| KDS_TICKET (POS-2, `kds.ticket.view` only; pos-2-contract.md 6.2, 9.1) | exactly the department ticket card `KdsTicket`: `id`, `order_id`, `order_number`, `token_no`, `order_type`, `table_name`, `department_id`, `department_name`, `batch_no`, `status`, `order_done`, `sent_at`, `ready_at`, `lines` (each: `id`, `kind`, `item_name`, `item_name_ur`, `size_name`, `size_name_ur`, `quantity`, `deal_name`, `deal_name_ur`, `part_label`, `addons` [`name`, `name_ur`], `instruction`, `status`), `lines_omitted` (only when true), `live_version`. **No money, no customer name, phone or address.** Scoped to ONE department (`data_change.department_id`). Up to 16 KB; a bigger card is sent with `lines: null, lines_omitted: true` and the screen reads that one ticket. |
| KDS_SPARE (POS-5, `kds.ticket.view`, scoped to the spare's department like KDS_TICKET; [pos-5-contract.md](pos-5-contract.md) 10.4) | exactly the `Spare`: `id`, `department_id`, `menu_item_id`, `menu_item_size_id`, `item_name`, `size_name`, `quantity`, `used`, `status`, `order_number`, `token_no`, `created_at`, `closed_by_name`, `closed_at`, `close_reason`, `live_version`. No price. ≤ 1 KB (21.1): when the row would exceed 1 KB it comes with `close_reason` null, then `closed_by_name` null, then the item / size names shortened, and `names_omitted: true`; the department screen keeps the names it holds or reads the board. |
| MENU (POS-1, `menu.view` only; [pos-1-contract.md](pos-1-contract.md) 6) | `menu_version`, `live_version` (both = the branch's menu version). One row per branch: `entity_key` and the event `id` are `MENU`, no location (a Kitchen user never receives it). Written by `appendMenuChange` at the end of every transaction that raised the menu version; an import gives one `data_reset` for `MENU`. Screens read the selling menu (or their visible page) again; no row data. |

**Blind count (design 5.6):** a COUNT change carries **no figure of any kind** (counted, book, difference, balance): `counted_line_count` is how many lines have a value. A counter (`count.view` / `count.enter` without `stock.view`) is never offered STOCK_POSITION as a topic and never receives one; a screen showing a count reads it again through the count API, which hides book figures from counters.

**STOCK_POSITION is the pair's final state after the whole transaction** (design 4.2): every stock movement marks its pair (in `appendStockMovementAudit`, the one call every movement writer makes), the pair lock helper (`lockStockPair`) marks the lock, and the writer reads once, after all movements and under the pair locks, `sum(quantity_delta)` (the same sum as the balances API) and `max(ledger_seq)`. Two movements on one pair in one save (two receipt lines of one item) give one change with the balance after both. A moved pair the transaction did not lock fails the business call (`DATA_CHANGE_RECORD_NOT_LOCKED`; a pair another transaction holds fails at once). Saves without a document of their own (opening stock, adjustments, receipts) get their positions right before COMMIT.

**Imports (BULK, design 4.3):** inside an import's shared transaction nothing is written per row; at its end one `BULK` row per touched type (`entity_key` = the type, `fields {"entity_type": …}`, no location) is drawn once from the counter. A stream turns it into one `data_reset` for that type (Kitchen users, having no location in it, reload on their next open).

No quantities, balances, prices or reasons outside STOCK_POSITION, **with two exceptions: POS_ORDER carries `items_total`** (POS-2) **and `grand_total`** (PKQ-231), the bill's amount the POS board shows, sent only to holders of `pos.order.view`; **POS_RIDER carries what a rider owes** (`orders_due`, `change_out`, `outstanding`; POS-4), sent only to holders of `pos.rider.view`. KDS_TICKET carries no money. The rows equal the list APIs' rows (built from the save's answer, or by `transferRowsByIds` / `requisitionRowsByIds` where no answer is at hand, e.g. the item setting) and validated by strict zod schemas (`src/inventory/domain/live-rows.ts`); an unknown key fails the business call in tests and production. `created_by` is included because the list row has it (the Cancel rule for creators); it is a user id, not personal data beyond what the list already shows.

### Who receives what (send-time filter, `src/platform/live/visibility.ts`)

A change is sent to a stream only when, **at send time**: same branch; the type is among the stream's topics; the user holds the type's view permission in the stream's current access (re-read on every identity change, see below); for a Kitchen user, the change touches their kitchen set (transfer: from or to location; demand: its kitchen; count and position: their location), failing closed when the set is empty. The topics are recomputed from the request's `X-Live-Topics` on every re-check: a lost view permission drops its type at once (sending checks it too); a granted one adds its type without reconnecting, with a `data_reset` for the added types.

### Delivery, catch-up, limits

- **Order:** each branch has a gap-free data seq drawn last in the business transaction under the branch counter's lock (`data_change_cursor`), so seqs become visible in commit order; a stream that has sent up to N never misses a later commit ≤ N.
- **One row per record:** `data_change` keeps the latest change of each record (`(branch, type, key)` primary key). Catch-up from the table therefore gives each changed record **once, at its latest version**. Within one delivery round the hub also sends each record only once (collapse).
- **Catch-up after reconnect:** from the v2 id's data seq, up to `LIVE_CATCH_UP_LIMIT` changes; beyond it, or for another node, a malformed id or a seq ahead of the server: `data_reset` for all topics.
- **Caps per stream:** more than `LIVE_RESET_THRESHOLD` changes of one type in one round, or more than `LIVE_MAX_EVENTS_PER_SECOND` events in a second, put the type on hold for the rest of that one-second window: no more events of it, and **one** `data_reset` for every held type at the end of the window (after all its changes, so the reload covers them). A flood therefore gives at most one reset per stream per second, and the browser debounces the reload (500 ms after the last reset).
- Data events never touch the session and never count as activity.

### `identity_changed`: access changes close streams within 1 second

Identity writes send `NOTIFY identity_changed` in their own transaction (delivered at commit) with `user:<id>`, `role:<ROLE>` or `session:<id>`. Every API process re-checks the matching streams at once (no 60-second wait), for notifications **and** data:

| Change | Payload | Effect |
|---|---|---|
| Owner ends a session; logout | `session:<id>` | that session's streams get `revoked` |
| Revoke all sessions; password change or reset; account lock or deactivation | `user:<id>` | every stream of the user is re-checked; revoked sessions get `revoked`, the others stay |
| Role, Kitchen link, per-user permission (Allow / Block) | `user:<id>` | access, topics and the Kitchen set are re-read; a removed view permission stops that type at once, a granted one adds it (`data_reset` for it) |
| Role permission matrix | `role:<ROLE>` | every stream of that role is re-checked |

## POS-2 additions (`POS_ORDER`, `KDS_TICKET`; pos-2-contract.md 9)

- **Department scope.** `data_change` gains `department_id` (uuid): set exactly for KDS_TICKET rows (CHECK `data_change_department_scope`), a real department of the row's branch (FK `data_change_department` to `pos_department (id, branch_id)`), equal to the ticket's own department (trigger `platform_guard_data_change_department`; the writer takes it from `kds_ticket` in SQL, never from the caller), and never changed for a key. View permissions are fixed per type (CHECKs: KDS_TICKET `kds.ticket.view`, POS_ORDER `pos.order.view`). `LiveChange` and `PgLiveDataSource.changesSince` carry `department_id`.
- **Writer.** `appendPosChanges(client, branch, { orders, tickets })` (`src/platform/outbox/data-change-writer.ts`): one named statement at the end of every order / ticket transaction (create, add items, Ready, take back, Done): refuses records the transaction has not locked or inserted (`LockedRecordType` `POS_ORDER`, `KDS_TICKET`), bumps `live_version` (`FOR UPDATE NOWAIT` backstop), draws the seqs, upserts, `NOTIFY data_change`. Rows are the save's own data, validated by strict schemas (`src/pos/domain/order-live.ts`).
- **Who receives what.** First rule of `canSeeChange`, failing closed: a STATION user receives only KDS_TICKET rows of its own branch and its own department (`posDepartmentId`, read from the database on every request and re-check), and only while it holds `kds.ticket.view`. Other roles: the existing rules (branch + view permission; a Kitchen user, having no location in these rows, never receives POS_ORDER or KDS_TICKET). A BULK row has no department, so a STATION never receives an import's `data_reset`.
- **The STATION stream (security review MINOR 7).** `acceptedTopics` keeps only KDS_TICKET for a STATION. Its stream has **no notifications**: the summary is never read, the notification pump never runs, `hello` carries `last_seq: 0, unread_count: 0, action_count: 0` plus `data_seq` / `topics`, its v2 ids carry notification seq `0`, and a `Last-Event-ID` with another notification seq is not a reason for a `reset`. A STATION stream whose accepted topics are empty is refused at open with `403 STATION_NOT_ALLOWED` (written to the security log as `STATION_ACCESS_REFUSED`, at most one row per session, route and minute); a re-check that empties them closes it with `revoked`. A role or department change revokes the screen's sessions, so its stream gets `revoked`.
- **Per-page topics (security review MINOR 8).** The global stream of the ERP keeps asking only the base list (TRANSFER, REQUISITION, COUNT, STOCK_POSITION, MENU); `/pos` adds POS_ORDER and `/kds` adds KDS_TICKET while open (`useExtraLiveTopics`), and the department-screen app opens its own stream with KDS_TICKET only. So a screen elsewhere never receives order or ticket rows.
- **Size.** The `fields` limit stays 1 KB for every type except KDS_TICKET (16 KB). Memory: `LIVE_RING_SIZE` 2 000 x typical 2 KB ≈ 4 MB per branch and process (worst 32 MB).

## POS-3 amendment (`payment_state`; [pos-3-contract.md](pos-3-contract.md) 11)

- **POS_ORDER gains one field, `payment_state`** (`UNPAID` | `APPROVAL_PENDING` | `PAID`), in the strict schema (`src/pos/domain/order-live.ts`), the row SQL (`ORDER_ROW_SELECT`: paid when `pos_order.paid_at` is set, approval pending while the order has a PENDING `pos_credit_request`, else unpaid) and the row built by `createOrderInTransaction` (`UNPAID`; Pay & Send replaces it before publishing). Still `pos.order.view` only; no amount of the bill, no customer, no credit figure is added. KDS_TICKET is unchanged (no money on department screens).
- **No new live type.** Every transaction that changes the payment state locks the order and publishes its row LAST (`publishOrderRow` / the Pay & Send writer): Pay & Send, pay later, a credit request, Approve, Reject, Withdraw and the cancel of a request by another payment. Shift screens read on open and after their own actions; the approver list re-reads on a `notification` event of `pos.credit_*`.

## POS-4 amendment (`rider_id`, `WITH_RIDER`, `POS_RIDER`; [pos-4-contract.md](pos-4-contract.md) 11)

- **POS_ORDER gains one field and one value.** `rider_id` (uuid or null: the rider of the order's hand-over, OUT or SETTLED; no rider name, the screen takes it from the POS_RIDER rows it holds) and `payment_state` `WITH_RIDER` (unpaid and OUT with a rider): `PAID` when `paid_at` is set, else `APPROVAL_PENDING` while a credit request is PENDING, else `WITH_RIDER` while a hand-over is OUT, else `UNPAID` (`ORDER_ROW_SELECT` joins `pos_rider_handover` by its unique order index; strict schema `src/pos/domain/order-live.ts`). Still `pos.order.view` only; worst case 939 bytes. Every hand-over and rider receipt publishes its orders' rows; a delivery charge change republishes its order's row (version bump only: the row carries no charge, so a POS showing that order's detail reads it again).
- **New type POS_RIDER** (fields above), view permission `pos.rider.view` (CHECK `data_change_pos_rider_permission`; `LIVE_TOPICS` / `TOPIC_PERMISSION` in `src/platform/live/visibility.ts`). Written by `appendPosChanges(client, branch, { orders, tickets, riders })` in every transaction that changes a rider's outstanding or profile (hand-over, rider receipt, rider create / edit), after locking the rider (`LockedRecordType` `POS_RIDER`); rows built by `posRiderFields` (`src/pos/domain/rider-live.ts`, the 1 KB rule above). No location and no department, so a Kitchen user never receives it, and a STATION never does (its stream keeps only KDS_TICKET). Areas, slips and receipts have no live type (read on demand).
- **Per-page topic.** The ERP's base stream does not ask for POS_RIDER; `/pos` and `/pos/riders` add it while open, only for a holder of `pos.rider.view` (`useExtraLiveTopics`). A user without `pos.rider.view` who asks for it anyway gets nothing of it (checked on the real server, pos-4-contract 21).

## Mahir 1.11 amendment (`planned_rider_id`; [mahir-1.11-customer-delivery-contract.md](mahir-1.11-customer-delivery-contract.md))

- **POS_ORDER gains one field.** `planned_rider_id` (uuid or null: the newest row of `pos_order_rider_plan`, read by `pos_order_planned_rider(o.id)` in `ORDER_ROW_SELECT`; no rider name, the screen takes it from the POS_RIDER rows it holds). Still `pos.order.view` only; no money. Setting or clearing the plan (`PUT /api/pos/orders/:id/planned-rider`) and an area / address correction (`PUT /api/pos/orders/:id/delivery`) publish the order's row LAST (`publishOrderRow`); a correction carries no charge in the row (version bump only, as the POS-4 charge change).
- **≤ 1 KB.** With the extra uuid the 4-byte worst case would pass 1 024 bytes after `names_omitted`; the row is then also sent with `order_reference` null (same `names_omitted: true` flag; the board reads the order). The 3-byte worst case keeps `order_reference` (`tests/unit/pos5-live-size.test.ts`).

## Frontend

- `frontend/src/lib/live.ts`: `useLiveRows(type, { onData, onReset })`, `isNewer`, `applyLiveRow`, `LiveRowMemo`, `VersionMemo`, `matchesSearch`. The one stream (`features/notifications/stream.ts`) sends `X-Live-Topics: TRANSFER,REQUISITION,COUNT,STOCK_POSITION` and keeps the v2 cursor.
- Row rules (design 7.3): a newer row replaces the shown one; a row that no longer fits the tab / filter / search leaves; a new row that fits and sorts inside the loaded rows is inserted at its place (newest first); beyond the loaded rows it is ignored ("Load more" brings it); a list answer older than an event already applied keeps the event's row.
- **Transfers** (`/transfers`): rows and tiles patch in place. Tile counts move from the known previous status; a transfer the screen never saw is new when `created_at = updated_at`, otherwise it was in transit (transfers only leave SENT). The open detail (incl. `?open=`) refetches its one transfer 300 ms after a newer event. An open Receive / Cancel form is not changed: a bar "Changed by someone else — reload" reads the one transfer again (a final transfer closes the form with a message). A `409` reads the one transfer again instead of the list.
- **Demands** (`/stock/demands`): rows patch, move between tabs and appear on top; tab counts follow for demands the screen knows and for new ones. A change of a demand the screen never saw (not loaded, not new) leaves the counts until the next page load.
- **Demand detail** (`/stock/demands/:id`): refetches its one demand 300 ms after a newer REQUISITION event; its sent transfers' status patches from TRANSFER events; an open Approve / Send / Close / Cancel form gets the bar instead, and "Reload" shows a fresh form on fresh data.
- **Counts** (`/stock/counts`, L2): rows patch (status, round, lines counted) and a new count comes in at its place; the tiles follow.
- **Count page** (`/stock/counts/:id`, L2): a newer COUNT reads the count again through the count API 300 ms later, unless quantities are being entered (the editable sheet) or a Send back / Finalise / Cancel form is open: then the bar "Changed by someone else — reload" shows, and Reload gives fresh forms on fresh data.
- **Minus stock** (`/stock/negative`, L2): a newer position at or above zero removes the pair's row; below zero, the screen reads that one pair's row (`?item_id&location_id`) and puts it at its place (it brings the names, "below zero since" and the last movement).
- **Stock ledger, Balances** (L2): a newer position patches the row's quantity; a pair not shown yet (inside the location filter) is read on its own (`/stock/balances?item_id&location_id`) and inserted.
- **Stock ledger, Movements** (L2): rows are never pushed in under the reader. A change of a pair inside the item / location filter with a ledger number above the newest row shown counts; a bar "N new changes — Show" reads the newest page head (one request). N counts changed item + location pairs (one save may write several movements on a pair), hence "changes". A `data_reset` shows "New movements — Show".
- `data_reset` reloads the visible page (list) or the record (detail), debounced 500 ms in the browser.

## Settings (`backend/.env`, technical)

| Setting | Default | Meaning |
|---|---|---|
| `LIVE_MAX_EVENTS_PER_SECOND` | 50 | per stream; the excess becomes one `data_reset` at the end of the second |
| `LIVE_RESET_THRESHOLD` | 200 | changes of one type in one round above this → `data_reset` for that type |
| `LIVE_CATCH_UP_LIMIT` | 500 | missed changes after a reconnect above this → `data_reset` |
| `LIVE_RING_SIZE` | 2000 | recent changes kept in memory per branch and process |

## Database (migration `202612110010_platform_live_data`, additive)

- `live_version bigint NOT NULL DEFAULT 0` on `stock_transfer`, `stock_requisition`, `stock_count` (COUNT is written from L2).
- The three header guards get a first block: when `live_version` changes it must grow and **nothing else** may change (`to_jsonb(NEW) - 'live_version'` compared with OLD), so a bump can never alter a final record; any other update follows the existing rules unchanged.
- `data_change_cursor (branch_id, last_seq)`: last_seq only grows; `data_change (branch_id, entity_type, entity_key, seq UNIQUE per branch, location_ids, view_permission, live_version, op, fields, home_node, changed_at)`: branch, type and key fixed, seq and live_version only grow. No DELETE / TRUNCATE on either (triggers, also for the owner).
- Writer (`src/platform/outbox/data-change-writer.ts`): called at the end of the business method, after the business writes; refuses any record this transaction has not locked (`DATA_CHANGE_RECORD_NOT_LOCKED`, a programming error) and locks with `FOR UPDATE NOWAIT` as a backstop; bumps `live_version`, draws the seqs, upserts the rows and `NOTIFY data_change` with the branch id, all in **one** named statement. The list row of a change is built from the save's own answer (same columns and rules as the list SQL, compared by a test for every route), so a save runs no list query.
- Down refuses while any data change or non-zero `live_version` exists; otherwise it restores the previous guards and drops the tables and columns.
- Runtime grants (re-run `scripts/runtime-grants.sql`): `SELECT, INSERT` and column `UPDATE` on `data_change`, `data_change_cursor`; `UPDATE (live_version)` on the three headers. **Without them every transfer and demand change fails** with a permission error.

## Save time (acceptance 6, measured 2026-12-10)

`backend/scripts/perf/time-live-saves.mjs` against the main build (9648e09) and the L1 build, each on its own fresh `_test` database with the demo data, alternating, localhost, HTTP incl. COMMIT. Median of the per-round p95 over 4 rounds × 60 saves (ms):

| Route | main | L1 |
|---|---:|---:|
| Transfer send, 2 lines | 33.8 | 37.8 |
| Transfer receive, 2 lines | 29.0 | 28.9 |
| Transfer cancel | 27.8 | 28.7 |
| Demand create, 3 lines | 28.5 | 28.6 |
| Demand decide | 33.4 | 31.1 |
| Demand send, 3 lines | 53.1 | 52.2 |
| Demand close lines (3 × 150 saves) | 35.6 | 37.2 |
| Demand cancel | 23.7 | 24.5 |

The writer statement alone: about 1.1 ms p50. Commit → open stream: p95 about 11 ms (integration test); a send on one browser shows on the other's Transfers list in about 120 ms, with no list request.

### L2 save time (measured 2026-12-10)

Same method: main (d480c84, L1) against the L2 build, alternating, 4 rounds × 60 saves; median of the per-round p95 (ms). Every route's p95 stays within + 5 ms.

| Route | main | L2 |
|---|---:|---:|
| Transfer send / receive / cancel | 29.5 / 24.7 / 23.9 | 30.7 / 25.7 / 24.1 |
| Demand create / decide / send / close / cancel | 25.5 / 29.2 / 47.6 / 27.6 / 22.2 | 28.2 / 28.7 / 50.5 / 30.9 / 23.1 |
| Stock adjustment | 8.7 | 10.9 |
| Opening stock | 5.8 | 8.1 |
| Goods receipt, 2 lines (3 × 150 saves) | 19.7 | 23.4 |
| Count start / submit / send back / cancel | 14.7 / 14.9 / 15.0 / 12.2 | 17.7 / 15.8 / 16.4 / 13.3 |
| Count save entries, 3 lines (3 × 150 saves) | 13.7 | 16.9 |
| Count finalise, 3 adjusted lines | 25.1 | 28.1 |

The writer with two positions takes about 2.3 ms; the position sum reads the pair's history through `stock_movement_pair_seq_idx` (about 0.5 ms for a pair with 1 500 movements). In the broad run the receipt showed + 5.3 ms; the focused 3 × 150 run gave + 3.7 ms.
