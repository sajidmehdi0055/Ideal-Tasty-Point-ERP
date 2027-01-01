# Mahir 11.1: Activity and Order trail, build contract

Module: a new read-only composer `activity`. Screens: [11-staff-settings.md](../requirements/mahir-parity/11-staff-settings.md) (last section). Design (approved, build as drawn; its names and figures are samples): `docs/design/mahir-11.1/`. Decision: PKQ-274. Branch `feat/mahir-11.1-activity`. One builder, backend and frontend. Written and proved by the Architect: migration `202612310790_activity_log_read.sql` and its block in `runtime-grants.sql`.

## 1. Built, not touched

**Built:** page Activity (list, sections with counts, filters, details, CSV), page Order trail (one order by order or bill number), five GET endpoints, one permission.

**Not touched:** every write; every audit table's rows, columns, triggers and grants; the `appendXAudit` callers; the "Menu changes" page and its undo; `GET /api/pos/orders/:id/history` (its answer stays); governance files; CURRENT-HANDOFF. Not in this slice: Excel / PDF, source filter (web, POS, KDS), Customer Order Audit (phase 10), a name for each computer.

## 2. Read path

The runtime role may INSERT into most audit tables but not SELECT. That stays. It gets EXECUTE on three functions and nothing else:

| Function | Returns |
|---|---|
| `activity_log_page(branch, from, to, sections, hidden, kinds, important, actor_id, ids, before_at, before_id, limit)` | one page, newest first |
| `activity_log_counts(branch, from, to, sections, hidden, kinds, actor_id)` | per section: total, important |
| `activity_order_events(branch, order_id)` | bill reprints, taken-back Ready and the Ready before it, of one order |

- **Why not SELECT grants or a granted view:** either would give any SQL running as the app's login all branches, all time, every raw `before / after`, and usernames people typed. The functions force one branch, at most 31 days, 1 to 501 rows, at least one section (else SQLSTATE 22023).
- The functions read the view `activity_log`, which has no grant. The view is the **only** place that decides section, kind, "Khaas kaam" and which rows are repeats. TypeScript never decides these again.
- `SECURITY DEFINER`, owner = migration owner, `REVOKE ... FROM PUBLIC`, `search_path` = the migrated schema, then `pg_temp` last. A hard-coded `public.` is not used, because tests and deployments may migrate into another schema. The view binds its tables when created. Proved: TEMP tables named `activity_log` and `app_user` change nothing (PKQ-209).
- The branch always comes from the AuthContext, never from the request.

## 3. Sources

Actor column is `actor_id` and branch column `branch_id` unless noted. "Setup" = plain CREATE / UPDATE rows.

| Section | Source | Left out (reason) |
|---|---|---|
| ORDERS "Orders and bills" | `pos_order_audit` ORDER, SETTING | DONE (one per order; in the trail) |
| | `pos_money_audit` BILL, DISCOUNT, CANCELLATION, REFUND, APPROVAL_REQUEST, ORDER, RIDER*, DELIVERY_AREA, SPARE, PAYMENT_METHOD, EXPENSE_HEAD | APPROVAL_REQUEST APPROVE (the discount / cancel / refund / blacklist row carries the approver); STALE, RIDER_PLAN (technical); CANCELLATION written with a refund; DISCOUNT REMOVE caused by a cancel; DELIVERY_CHARGE that belongs to a correction |
| SHIFTS "Shift and day close" | `pos_order_audit` DAY; `pos_money_audit` SHIFT | BUSINESS_DAY CLOSE_RIDERS_OUT (same action as DAY_CLOSE) |
| MENU "Menu" | `menu_audit` | CUSTOMER_GROUP / LEVEL go to CUSTOMERS; rows of an import except IMPORT and PRICES; a BULK_EDIT of prices only (its PRICES row) |
| STOCK "Stock" | `stock_adjustment` (waiting) and `stock_adjustment_decision` (they have no audit table; actors `created_by`, `decided_by`) | the adjuster's own immediate decision is one row |
| | `stock_movement_audit` OPENING, and ADJUSTMENT without a document (before 4.6) | all other types: second row of a sale, receipt, transfer, count, batch, wastage, return |
| | `stock_count_audit` START, SUBMIT, SEND_BACK, FINALISE, CANCEL | ADD_LINES, SAVE, SET_REASONS (steps of one count) |
| | `stock_transfer_audit`, `stock_requisition_audit`, `wastage_audit`, `production_audit`, `menu_recipe_audit` | requisition SEND, TRANSFER_CANCELLED (the transfer's row); wastage APPROVE by the recorder |
| | setup: `inventory_audit`, `uom_audit`, `brand_audit`, `pack_variant_audit`, `item_category_audit`, `recipe_group_audit`, `stock_location_audit`, `inventory_setting_audit`, `stock_adjustment_reason_audit`, `stock_count_setup_audit` | SEED rows (no person) |
| PURCHASES "Purchases" | `purchase_order_audit`, `goods_receipt_audit`, `purchase_record_audit`, `purchase_return_audit`, `purchase_demand_audit`, `repeat_order_audit`, `supplier_audit`, `supplier_price_audit`, `supplier_ledger_audit` | PO RECEIPT and purchase records of a receipt (the receipt's row); a payment / reversal approval by its own writer; PAYMENT_PART of 10.4a (a second row of the payment's own row; left out by the view of 0820) |
| CUSTOMERS "Customers" | `pos_money_audit` CUSTOMER, CUSTOMER_ADDRESS, COLLECTION, CREDIT_REQUEST; `pos_booking_event`, `pos_complaint_event`, `pos_follow_up_event` (PKQ-390, 0930) (actor `created_by`, no role column); customer groups and levels | of a follow-up call: which answer, the new day that comes with "no answer", note, reason, subject, kind |
| ACCOUNTING "Accounting" | `acc_audit` with a person | rows without a person: the automatic entries of 10.3 (AUTO). Links of heads and payment methods (LINK_CREATE, LINK_UPDATE) and the opening balances are work of a person and are shown; nothing of Accounting is Khaas kaam |
| USERS "Users and logins" | `identity_audit` (actor `actor_user_id`, else the person concerned; branch: section 6) | REFRESH_GRACE_USED, STATION_ACCESS_REFUSED (technical); APPROVER_VERIFIED (the approved action's row names the approver); SESSIONS_REVOKED by a station's new login |

Not sources: `menu_price_history`, `item_cost_history`, `pos_delivery_charge_change`, `supplier_cheque_event` (each repeats an audit row above); `kds_ticket_audit` (kitchen taps, thousands a day; taken-back Ready is in the trail); `role_permission_change` (marker; the PERMISSIONS_CHANGED row has the detail); `user_session_refresh_history` (token hashes); `outbox_event`, `data_change*` (technical); `food_cost_target`, `import_batch` (own screens show who and when). `ai_audit_log` and the Purchaser tables no longer exist.

**Joint merge 2026-12-31 (10.4a, CRM-3, CRM-4, 11.3 together):** `pos_follow_up_event` (CRM-3, 0760) was not a source then; since 0930 it is (below). `SUPPLIER_LEDGER PAYMENT_PART` (10.4a, 0770) is left out by the view as 0820 makes it. **Not built, open:** since 10.4a the method and bank of a new supplier payment stand in its parts, so its Activity row no longer shows "Kaise" and "Bank".

**After the merge (owner 2026-12-31, migration `202612310870_activity_hide_customer_days`):**

- *Cheques.* The event of a 10.4a cheque names only its part (`payment_part_id`); an older one its payment or bill. The sentence is read through `supplier_payment_leg`: "ne supplier payment SP-000012 ka cheque CHQ-7001 (Rs 2,000) clear likha", "ne purchase GR-000007 ka cheque CHQ-8002 (Rs 300) bounce likha". A purchase of before 10.4a has no cheque number. The number on a cheque to a supplier is shown here (whoever sees the section has `supplier.payment.view`, whose page shows it); every other payment reference stays unsent, and no search finds any.
- *Guard.* `present.ts` puts "(naam nahi mila)" where a sentence or place would say "null" or "undefined"; a unit test runs every entry of the map over rows that lack everything.
- *Customer.* `birthday` (one line "Salgirah" with `date_of_birth`) and `special_days` ("Khaas din") are hidden values; the audit holds them, `activity_hide()` hides both keys since 0870. "Rabta na karein" is Nahi / Haan from `no_contact_via`; it has no reason of its own (the note of a call stays with the call).

**Follow-up calls (owner 2027-01-01, PKQ-390, migration `202612310930_activity_follow_up_calls`):** one row per step: "ne follow-up call banayi aur Bilal ko di", "ne follow-up call Sana ko di", "ne follow-up call ki tareekh badli", "ne follow-up call ka jawab likha", "ne follow-up call cancel ki", "ne follow-up call band ki, customer se rabta na karein" (his page marked "Rabta na karein"). Where: the customer's name, as a complaint; details: person and day, old → new. The view part itself carries only person and day, and nothing for an answer: a new day comes only with "no answer" and would name it. Found by the customer's name. The part is appended to the view as it stands (as 11.5 does), and its Down refuses unless it is the last part. One index, `pos_follow_up_event_activity_idx`: with 100,000 steps a page takes 12 ms instead of 28.

**Rule for later slices:** a new audit table or action is added to the view by that slice's migration (`CREATE OR REPLACE VIEW`), or listed as left out. A test compares every table named `*_audit`, `*_event`, `*_change`, `*_history` with a fixed list and fails on an unknown one. Checked at the merge of main 20735f78 (migrations 0710 to 0755).

## 4. Khaas kaam, kinds

**Khaas kaam** (`important`), exactly:

| What | Source: action (condition) |
|---|---|
| Order cancellation | `pos_money_audit` CANCELLATION: CANCEL (without a refund; else the refund is the row) |
| Refund | `pos_money_audit` REFUND: REFUND |
| Discount given | `pos_money_audit` DISCOUNT: APPLY |
| Price change | `menu_audit` PRICES: PRICE_CHANGE (base, add-on, deal, price group, bulk, import, undo); `menu_audit` ITEM: DEAL_PRICE (below); `supplier_price_audit`: PRICE_CHANGE |
| Stock adjustment | `stock_adjustment_decision`: APPROVED; `stock_movement_audit`: ADJUSTMENT without a document; `stock_count_audit`: FINALISE when it moved stock |
| Permission / role | `identity_audit`: PERMISSIONS_CHANGED; USER_UPDATED when `after` has `role` or `custom_role_id` |
| Wrong or locked login | `identity_audit`: LOGIN_FAILED, ACCOUNT_LOCKED |
| Day close | `pos_order_audit` DAY: DAY_CLOSE |
| Rider brought less than his slip (Mahir 11.3) | `pos_money_audit` RIDER_RECEIPT: RECEIVE when a line has `received` below `amount` (paid at the digital rate) |

**DEAL_PRICE:** saving a deal's parts writes no PRICES row, but its ITEM UPDATE row holds every part and choice before and after. `activity_deal_extras()` compares the extra prices by what a choice sells (the size), not by row id: paired by row id, else by part name and size, else by size. When one differs, the view gives the row the action DEAL_PRICE: one row, important, "Drink: Pepsi · Extra: Rs 0 → Rs 75". So a part sent without its id counts, and so does a choice that was taken out at Rs 40 and is put back at Rs 90 later (compared with the last extra it had in this deal). A choice that only comes or goes, or comes back at the same extra, is an ordinary row; its extra, when it has one, stands in the details ("Rs 40 → Nikal diya"). Nothing more is written.

DEFAULT (Master may change): not in it are rider write-off, credit approval, supplier payment approval, delivery charge change, blacklist, reopening an accounts month, purchase order cancel. Adding one is one line in the view.

**Kinds** (filter "Kya kiya"): `CREATE` Naya banaya, `CHANGE` Badla, `CANCEL` Cancel ya wapsi, `DECIDE` Manzoor ya radd, `LOGIN` Login. `OTHER` (unpaid print, reprint; tag "Print") appears only under "Sab kaam". As drawn, a discount with an approver and the day close are DECIDE.

## 5. What may leave the server

1. The database never returns `username_attempted`, session ids or any `identity_audit.details` key that is not named in the view. `activity_hide()` replaces phones, email, birth date, birthday and special days (0870), NTN, a customer's allergy and preference, addresses, bank account number, payment reference, file path / hash and request keys at the top level of `before / after` with `"(hidden)"`.
2. The API sends **only** fields of a field map: `activity/domain/field-map.ts`, keyed by `entity_type` + `action`, each entry `{ key, label, kind }`, kind = `rs | qty | text | yes_no | date_time | name(<entity>) | hidden`. A key not in the map is dropped. An action not in the map gives a general sentence and no fields. Nested lists (order lines, payment parts, PO lines, price arrays) are read through their own small maps, at most 20 fields, then "aur N". N counts what is left out of the list: lines, not fields. A stock adjustment line has two fields (stock, reason), so 25 items show 10 and "aur 15"; a count with 25 differences shows 20 and "aur 5". Names inside one text: ten, then "aur N". Raw jsonb, `lines[].reference` and `parts[].reference` are never sent.
3. `hidden` sends "Badla gaya" without a value (also when it was added or removed): phone, address, email, birthday, special days, allergy, preference, account number, supplier contact; also `default_price` of an item and every cost of a recipe, batch or wastage. So the Stock section has no cost figure and needs no cost permission.
4. A stock count shows number, place, type and number of lines; the differences only on FINALISE (blind count, ADR-0019).
5. Customer name is shown; phone never, not even the last digits.
6. `ip` is sent only on USERS rows, as "IP 192.168.1.5". It is the address the server saw; behind a tunnel or proxy it may be the same for everybody. The drawing's "Counter 2 ka computer" is not recorded anywhere, so the IP stands there.
7. An unknown username shows as "Na-maloom naam se login ki koshish"; the typed text is never shown.

## 6. Permission and branch

New code **`activity.view`**, group "Administration", label "See the activity log (who did what) and the order trail", `requires: []`, grantable (not `owner_only`). Owner has it by rule. Added to `MANAGER_NOT_STARTING_CODES` (backend and `frontend/src/test/permissions.ts`); no role is seeded. The Down refuses while a person, role or custom role holds it.

Rule: `activity.view` opens the screen; each section also needs the person's own view permission. A section he may not see is not in the counts, not in "Sab" or "Khaas kaam", and asking for it is 403.

| Section | Also needs |
|---|---|
| ORDERS | `pos.order.view` |
| SHIFTS | `pos.shift.manage` |
| MENU | `menu.view`, and one of `menu.manage`, `menu.price`, `pos.setup` (nothing of the section is open without) |
| STOCK | `stock.view` |
| PURCHASES | `purchase.view` and `supplier.payment.view` |
| CUSTOMERS | `customer.view` |
| ACCOUNTING | `accounts.ledger.view` |
| USERS | `users.manage` (Owner only, so nobody else ever sees logins) |

**Inside a section** a person sees only what the module's own screen shows him (the guards of its GET routes). The list is `backend/src/activity/domain/access.ts`; the service turns the missing codes into `hidden` (`SECTION:ENTITY` or `SECTION:ENTITY:ACTION`), and both functions leave those rows out, so list, counts, "Khaas kaam", search and CSV always agree. One missing code never hides more than it guards.

| Section | Rows | Also need |
|---|---|---|
| ORDERS | riders, slips, receipts, write-offs, debt; "delivered" (names the rider) | `pos.rider.view` |
| | approval requests (asked, refused, taken back; they show amount and reason) | **all four** approve codes together, because a row can be of any kind and one missing code hides them all: `pos.discount.approve`, `pos.cancel.approve`, `pos.refund.approve`, `customer.credit.manage` |
| | POS settings / expense heads | `pos.setup` / `pos.bill.setup` |
| SHIFTS | day start and close | `pos.day.manage` or `pos.report.view` |
| MENU | items, sizes, categories, add-ons, variants, departments, price groups, bulk edit, import | `menu.manage` or `menu.price` (as "Menu changes") |
| | price changes, also DEAL_PRICE | `menu.price` |
| | counters, halls, tables, waiters, ready notes | `pos.setup` |
| STOCK | adjustments and their reasons | `stock.adjust` or `stock.adjust.request` |
| | counts, daily list, count reasons / FINALISE (differences; blind count) | `count.view` / `count.finalise` |
| | transfers, kitchen demands, wastage, production | `transfer.view`, `requisition.view`, `wastage.view`, `production.batch.view` |
| | recipes and recipe groups | `recipe.view` |
| | items and categories, units, brands, packs, places | `item.view`, `uom.view`, `brand.view`, `pack_variant.view`, `location.view` |
| | stock setting | `production.batch.view` or `item.edit` |
| PURCHASES | orders and repeating orders, receipts and returns, demands, suppliers | `po.view`, `receipt.view`, `purchase.demand.view`, `supplier.view` |
| | agreed rates / a supplier's old balance | `supplier.price.view` / `supplier.balance.view` |
| CUSTOMERS | bookings, complaints, credit requests, levels | `booking.view`, `complaint.view`, `pos.credit.approve`, `pos.setup` |
| | follow-up calls | `crm.followup.view` **and** `crm.followup.manage`: with the first alone a person opens only the calls given to him, which the log cannot tell apart, so it shows him none |

"Kis ne" is only the names of the branch and needs no more. The order trail keeps the hiding rules of the order's history. A new entity needs an entry in `access.ts` (unit test).

Roles KITCHEN and STATION: always 403 (their own screens are limited to one kitchen, this one is not). No section left: 403.

**Branch:** rows of the caller's branch only. A login row takes the actor's branch, else the person's. With neither (unknown username) it is shown only while all users belong to one branch; with a second branch such rows are shown to nobody. This must be decided again before branch two opens.

## 7. API

All GET, `Cache-Control: no-store`, strict zod query (unknown key 400), branch from the session. Errors: 400 `VALIDATION_ERROR`, 401, 403 `FORBIDDEN`.

**`/api/activity`** query: `from`, `to` (instants, both or neither, at most 31 days: reuse `checkRange`; default today 00:00 to 24:00 Asia/Karachi, the calendar day as drawn), `section` (one code; `important`, the default; or `all`), `kind`, `person` (uuid), `search` (`searchParam`), `limit` (default 50, max 100), `cursor`. Answer: JSON array with `sendPage` (header `X-Next-Cursor`).

```
{ id, at, section, kind, important, who: { id, name, role } | null, text, where, ip?,
  order_number?, changes: [{ label, kind, before, after }], more_changes }
```

`text` is the Roman Urdu sentence without the name ("ne order #1042 se 1 × Zinger Burger cancel kiya"), built on the server by pure functions so the screen and the CSV agree. Opening a row makes no request.

- **Cursor** = (`occurred_at` as microsecond text, `id`), the existing `cursorParam(z.tuple([timestampText, z.uuid()]))`. One order across all tables; ids are random uuids. New rows arrive above, so a page never shifts.
- **Search:** the typed text is first turned into record ids by the modules' read contracts (order, bill, PO, transfer and other numbers exactly; names of menu items, stock items, customers, suppliers, people by part), at most 50 ids, newest first; then rows about those ids. A kind of record the person may not see (`SEARCH_CODES` in `access.ts`, for example customers without `customer.view`) takes none of the 50 places, so it can neither be searched nor push out a visible one. Typed text never reaches an audit row, so search cannot be used to test a hidden phone. No id: empty list. Name search: at most 7 days, else 400 "Naam se talash 7 din tak"; a number: 31 days. Mahir 11.3: a bill also by its number with the mark (`ITP-41`, `itp41`, `K2-41`), in the whole range; such a text is a name when no document has it.

**`/api/activity/counts`** query: `from`, `to`, `kind`, `person`. `{ important, all, sections: [{ section, count }] }`, allowed sections only, zero included. A separate request after the list; the page hides the numbers while a search is typed.

**`/api/activity/people`**: `[{ id, name, active }]` of the branch, for "Kis ne" (`GET /api/users` needs `users.manage`).

**`/api/activity/export.csv`**: the list's filters without `limit` / `cursor`. Shared `csvFile`, `text()`, `num()`, `karachiDateTime`, `sendCsv` (formula guard inside). Reads batches of 501, at most `CSV_EXPORT_MAX_ROWS` (5,000), else 400 `ACTIVITY_EXPORT_TOO_LARGE` with `max_rows`. Columns: Time, Who, Role, Section, Kind, What, Where, Details ("label: before → after; ..."), IP (only with `users.manage`).

## 8. Order trail

`GET /api/activity/order-trail?number=1042` (digits, 1 to 15). Needs `activity.view` **and** `pos.order.view`.

- Order numbers are unique per branch and never restart (`pos_order_number_unique`); bill numbers likewise (`pos_bill_number_unique`). They are two series, so 1042 may be one order and another order's bill. The order wins; `bill_match: { order_number }` then offers "Bill #1042 order #1038 ka hai". Neither: 404 `POS_ORDER_NOT_FOUND`. Tokens restart daily and are not searched. A lookup is needed because `GET /api/pos/orders` accepts only 31 days.
- Answer: `{ matched_by: ORDER|BILL, bill_match?, order: { id, order_number, token_no, order_type, table_name, total, payment_state }, events, server_time }`. `order` from the existing order read; `events` = the existing history (`OrderService.orderHistory`, same hiding rules, not copied) plus three kinds from `activity_order_events`: `BILL_REPRINTED` (copy number), `READY_TAKEN_BACK` and `READY_BEFORE_TAKE_BACK` (department, batch, lines), sorted by time.
- **Ready taken back:** the history has only the Ready that stands now. Every tap is recorded in `kds_ticket_audit`, so a Ready of which a line was taken back later is shown with its own time, before "Tayyar wapas liya". The Ready that stands comes from the history alone, so none is shown twice.

| Drawn | Status |
|---|---|
| Order made, kitchen ready (who, department, minutes since the batch), cancel with approver and reason, unpaid bill print, payment with parts | in the history already |
| "Bill dobara print kiya", with time and person | was only a count; now from `activity_order_events` |
| Cancel "Rs 1,800 se Rs 1,150" | only the value of the cancelled items is recorded: "Cancel ki raqam: Rs 650". Never "Bill: … kam": with a discount or tax the bill goes down by another amount. A refund that also cancelled names the items ("1 × Mango") |
| First print of a **paid** bill; the counter of a print | not recorded: not shown |
| Shuru se aakhir tak | last event minus first event |

## 9. Drawing against data (Activity)

Zinger "2 → 1": the row has the cancelled quantity: "1 × Zinger Burger cancel". Price change: one row per save; labels Qeemat or the price group's name. Permission change: the catalog's labels, Nahi / Haan. Day close "4 shift, Rs 150 cash kam": sums of that day's closed shifts, from the POS read contract. Stock "42 kg → 40.5 kg": from `balance_after` and the quantity; old adjustments without a document show only the change.

## 10. Speed

PostgreSQL 16, 2 cores, 1.22 million audit rows over 91 days (stock movements 546,000; orders 300,000; money 196,000; kitchen 137,000), called as the runtime role, warm, database time only:

| Call | 1 day | 7 days | 31 days |
|---|---|---|---|
| Khaas kaam, first page (51 rows) | 4 ms | 6 ms | 6 ms |
| Sab, first page | 5 ms | 5 ms | 4 ms |
| One section (Stock) / one person | 7 / 8 ms | 7 / 8 ms | 7 / 9 ms |
| Counts | 5 ms | 21 ms | 81 ms (129,000 rows) |
| Person with no row (reads all) | 3 ms | 15 ms | 59 ms |
| Search, no match: 1 id / 50 ids | 14 / 26 ms | 90 / 168 ms | 380 / 722 ms |

Deep page 30 days back: 5 ms. A batch of 501: 9 ms. The first call of a new connection adds about 15 ms (planning), 20 to 110 ms in all without search. The function reads back in steps of 2, 8, 32 ... hours, so a page does not read the whole range.

**Indexes:** none on `pos_order_audit`, `pos_money_audit`, `menu_audit` or `identity_audit`; their existing time indexes serve, so order and payment saves cost the same. Ten on slow-growing tables: no gain at 91 days, but with three years of rows the Stock + Purchases page takes 8 to 13 ms instead of 280 to 390 ms. One partial index on `stock_movement_audit` (only OPENING / ADJUSTMENT rows enter; page 34 to 48 ms without it): 100,000 sale rows insert in 1.24 to 1.31 s with it and 1.27 to 1.36 s without, no measurable cost. `CREATE INDEX` blocks writes to these tables while it runs (0.4 s for the whole migration on the data above): run it with the shop closed, as every migration.

QA measures the endpoints: p95 of 50 calls under 200 ms for list, counts at 1 and 7 days, and the trail. No polling; the first page is fetched again when the window regains focus.

## 11. Code

- `backend/src/activity/{api,application,domain,persistence}`: `persistence` holds only the three function calls. Names and search ids come from one read contract per module, `application/activity-read-contract.ts` in `pos`, `inventory`, `accounts` and `identity`: `namesOf(client, branchId, idsByEntity)` and `idsFor(client, branchId, term)`, one statement per entity type per page, branch-safe; a record of another branch or a missing one gives "(naam nahi mila)". One `READ ONLY` transaction per request. Register in `app.ts`. Add a record to MODULE-BOUNDARIES.md ("Activity, composer": reads every module's audit tables through the view; writes nothing).
- `identity/domain/permissions.ts`: the code and `MANAGER_NOT_STARTING_CODES`.
- `frontend/src/features/activity`: `ActivityPage` at `/admin/activity`, `OrderTrailPage` at `/admin/activity/order-trail?number=`. Nav entry "Activity" in "Users", after "Devices and logins", `permissions: ['activity.view']`, `hiddenForKitchen`, `hiddenForRoles: ['STATION']`, `notLanding: true`. Breadcrumbs `Users › Activity` and `Users › Activity › Order trail`. An order number in a row links to the trail (only with `pos.order.view`). Phone (390 px): sections as a horizontal strip, details below the opened row.

## 12. Old tests

Full backend and frontend suites. Expected values may change only in: migration lists (`item-postgres`, `uom-brand-pack-postgres`, `pos5-migration-postgres`, `pos6-db-postgres`, `mahir-8.5-upgrade-postgres` and any like them), permission catalog and seeds (`permissions.test.ts`, `permissions-postgres`, frontend `auth-types.test.ts` with its count of codes, `test/permissions.ts`), navigation tests. Regenerate `docs/reference` (`npm run db:reference`) and add the code to the ADR-0015 table. No other assertion is weakened.

## 13. Acceptance

1. Owner sees both pages; every other role by default: no entry, 403 on all five endpoints. Given `activity.view`, a Manager sees every section his codes allow and never USERS; blocking one view code removes that section from list, counts and CSV.
2. Each row of section 4 appears in Khaas kaam from a **real action through the API**, once; the left-out rows of section 3 do not appear (approved discount, refund with cancellation, receipt on a PO, own adjustment, own supplier payment).
3. Another branch's rows, names, orders and bills never appear (list, counts, people, CSV, trail, search).
4. Security: as the runtime role, SELECT on the view and on each audit table that is INSERT-only today is refused, UPDATE / DELETE refused; TEMP shadow test; a password typed as username, a phone, an address, a session id and an account number, each written through the API, are found nowhere in the JSON or CSV; searching the phone finds nothing.
5. Field map test: every entity / action the application writes has an entry; an unknown one gives no fields.
6. Paging through a day returns every row once, also with equal times; counts equal the rows paged.
7. CSV: formula guard, 5,000 limit, same text as the screen.
8. Trail: order with two batches, taken-back Ready, cancel with approver, discount, unpaid print, reprint, refund, delivery; number that is both an order and a bill; unknown number; another branch's number.
9. Migration: fresh, re-run no-op, upgrade from 202612310755, a `pg_dump -Fc` with real rows restored by `pg_restore` into an empty database, the same answers on the live copy (ADR-0028), Down refused while the code is held, Down / Up.
10. Section 10 speeds; screenshots at 1440 and 390 px against the design.

**Review:** one combined QA + Security reviewer. The slice has a migration but writes nothing, moves no money or stock and changes no calculation.
