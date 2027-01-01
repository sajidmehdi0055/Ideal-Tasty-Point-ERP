# CRM-6 — Counter and kitchen: build contract

Module: POS (customers, orders, kitchen screen). Branch `feat/crm-6-counter-kitchen`, on CRM-5. Sources: PKQ-340, PKQ-341, PKQ-347, PKQ-369 (OWNER-QUESTIONS). Design (owner OK 2026-12-31 19:20): [Dine-in](../design/crm/Crm6DineIn.dc.html), [Later](../design/crm/Crm6Later.dc.html), [Pasand](../design/crm/Crm6Pasand.dc.html), [Likhna](../design/crm/Crm6Likhna.dc.html), [Kitchen](../design/crm/Crm6Kitchen.dc.html), [Slip](../design/crm/Crm6Slip.dc.html). Earlier contracts it builds on: [1.2 customer](mahir-1.2-customer-address-contract.md), [1.4 waiter](mahir-1.4-waiter-covers-contract.md), [1.5 remarks](mahir-1.5-remarks-contract.md), [2.1 kitchen cards](mahir-2.1-kds-cards-contract.md), [CRM-2](crm-2-customer-lists-contract.md).

**OWNER** = decided by the owner. **DEFAULT** = the Architect's choice, the owner may change it. **OPEN** = not built until answered (section 8).

**Review (Architect's advice to the Master):** two separate reviewers. No amount, bill, payment or credit rule changes (section 3 "Money"), but `pos_guard_order()`, which also holds "a paid order stays paid" and "the total changes only with a batch", is re-created, "Add items" is edited, and a Cashier gets a new write on the customer record. In doubt it counts as touching money (AGENTS.md gate 4). Reaches main only on the owner's separate yes (PKQ-347).

## 1. Built / not touched

Built: an optional saved customer on a dine-in order, also set, changed or removed after sending; the allergy kept on every order and shown to the kitchen (card, live row, slip) and on the Counter's order detail; allergy, preference and "last time he said" in the Counter cart; allergy and preference in the Counter's new-customer form; a Cashier's route for those two texts.

Not touched: bill totals, tax, discounts, payments, credit (limit, approval, ledger), refunds, shifts, riders, stock, the customer's other fields and their right (`customer.credit.manage`), customer lists, reports and levels (they read `pos_order.customer_id` as before), `order-list-sql.ts`, the receipt and the rider slip, permission codes (none new).

## 2. Rules

- **R-1 OWNER** A dine-in order may name a saved customer, never has to. **DEFAULT** it then keeps his name and phone as a takeaway order with a picked customer does (`customer_name`, `customer_phone`, copied by the server); a dine-in order never has a name or phone without a customer (design C: at Send the Counter asks "Naya customer" or "Khali karein"). A blacklisted customer may be chosen, with his mark, as on takeaway.
- **R-2 OWNER** On a sent dine-in order the customer is set, changed or removed with "Add items", also without a new item, until the bill is paid or the order is Done; who, when, before and after are recorded. Never on another order type. Old dine-in orders get no customer. **DEFAULT** also refused while a credit approval of the order waits, as adding items is.
- **R-3 OWNER** The order keeps the customer's allergy of the moment it was sent. Adding items to an order with a customer, or changing a dine-in order's customer, takes the allergy of that moment (no customer: none). A later change of the record changes no order by itself. Written by the database only (section 3); no request carries it.
- **R-4 OWNER** The kept allergy is on every department's kitchen card of the order (Classic, Compact, Recent), on the live row, on the kitchen slip and on the Counter's order detail. Not on the bill, not on the rider slip. The kitchen still gets no phone, address, price or preference.
- **R-5 OWNER** Counter cart, any type, with a picked customer: allergy (red), "Hamesha ki pasand", and "Pichli dafa kaha tha": the newest of his last 3 orders that had a kitchen remark or an item instruction. "Lagayein" adds the text to this order's kitchen remark; nothing goes by itself. **DEFAULT** the text is the remark, then `item: instruction` per line, joined by ", "; an order cancelled whole counts; when the remark would pass 140 characters nothing is added and the Counter says so (no silent cut).
- **R-6 OWNER** The Counter's "Naya customer" form takes allergy and preference (limits of CRM-2 R-1).
- **R-7 OWNER (PKQ-369)** A Cashier writes only the allergy and the preference of an existing customer, from the Counter; who and when is recorded. Everything else stays with `customer.credit.manage`. **DEFAULT** right = `COUNTER_CUSTOMER_ADD` (`pos.order.create` and `customer.view`, PKQ-102); a switched-off customer is refused.
- **R-8 OWNER** A dine-in order with a customer counts for his page, lists, reports and levels like his other orders. Checked: `customer-figures-sql.ts` and the CRM-1 to CRM-5 reads select by `o.customer_id` only; the one order-type condition is the filter the user picks in "Top customers" (`crm-reports-sql.ts`). Nothing to change.
- **R-9 OWNER (PKQ-370)** A dine-in bill prints the customer's name, no number (as a takeaway bill).
- **R-10 OWNER (PKQ-371)** On a small screen "Pichli dafa" and "Hamesha ki pasand" are one line ("Pasand: …") that opens when pressed. **DEFAULT** small = lower than 900 px; another customer starts closed; the allergy and a read error never fold.
- **R-11 OWNER (PKQ-372)** A held dine-in order's title has the table and the customer's name: "T4 · Ali Khan · Dine-in · 16:30".
- **R-12 OWNER (PKQ-373)** When another customer is picked in a new order's cart, the texts "Lagayein" added for the earlier one leave the kitchen remark; the cashier's own words stay. **DEFAULT** also when the customer is removed; a text he wrote on to is his own; a held order keeps the mark in the same browser tab only.

## 3. Database

`202612310880_pos_order_customer_allergy.sql` (additive or widening; written and proven, see below) with one grant in `runtime-grants.sql`.

- `pos_order.customer_allergy` text, null, checks of `pos_customer.allergy`; only with a customer. **No grant:** `pos_guard_order_customer()` writes it at INSERT (whatever the statement says), at a new batch and at a change of customer; any other statement that changes it is refused.
- `pos_order_customer_type` dropped. `pos_order_type_fields`, dine-in line: no address; name and phone exactly when `customer_id` is set.
- `pos_guard_order_customer()` on UPDATE: another customer only for `DINE_IN`, not paid, not Done (`ORDER_CUSTOMER_FIXED`); the customer is active and of the order's branch (`CUSTOMER_INACTIVE`, the id in DETAIL); the guard itself copies name, phone and allergy, or clears the three. So the runtime role gets only `UPDATE (customer_id)`, and no lock on the customer is needed. Other types: "An order keeps its customer", as before. The trigger now fires on `customer_id, last_batch_no, customer_allergy`.
- `pos_guard_order()`: the text of 202612310340 with one change: name and phone may differ when a dine-in order's customer changes in the same statement. Paid, Done, batch and total rules are letter for letter the same.
- `pos_order_audit`: action `SET_CUSTOMER` for ORDER. The view `activity_log` shows it as a change without being touched.

Down refuses while a dine-in order names a customer, an order keeps an allergy or a `SET_CUSTOMER` row exists (recovery: restore a backup); else it restores both functions, the trigger and the checks exactly. No index. The live copy publishes the whole schema and the backup is a full dump: nothing to change there.

**Money.** No money column, bill, payment, ledger or credit object is touched. A credit part still names its own customer in the pay request (`bill-write.ts`), with limit, approval and blacklist rules unchanged; the order's customer gives no credit, and the pay dialog treats a dine-in order's customer exactly as a takeaway order's. Setting a customer never changes `items_total`, the batch, the kitchen state or `paid_at` (tested).

**Proven on throw-away databases (PostgreSQL 16, Node 22):** upgrade from 0820, second run and `migrate:check` nothing to do; Down gives exactly the schema of 0820 (`pg_dump -s` equal) and Up again the first schema; fresh run of 98 migrations; grants applied twice (`customer_id` UPDATE, `customer_allergy` SELECT only). As the runtime role, `tests/integration/crm-6-db-postgres.test.ts` (9 tests): the allergy at insert; no write of it, of name or phone; record changed later, then items added; dine-in set, changed, removed with total, batch and state unchanged; name without a customer; other branch, unknown, switched off; paid, Done, other types; the audit action; Down refused with data.

## 4. API

403 before 400 everywhere. No request takes `customer_allergy` (strict: 400).

- `POST /api/pos/orders`, `POST /api/pos/orders/pay-and-send`: `customer_id` allowed for `DINE_IN` (optional); `customer_name` / `customer_phone` stay a 400 there. 404 `CUSTOMER_NOT_FOUND` (also another branch's), 409 `CUSTOMER_INACTIVE`, through the present `readCustomerForOrder`. The INSERT is unchanged but for `RETURNING customer_allergy`. Without `customer_id` nothing differs from today.
- `POST /api/pos/orders/:id/lines`: `customer_id?: uuid | null` beside `waiter_id` and `covers` (absent = unchanged, null = removed), in `dineInChange`: on another type 409 `NOT_A_DINE_IN_ORDER`; then 404 / 409 as above (plain read; the guard's `CUSTOMER_INACTIVE` mapped like the waiter race). The audit `ADD_LINES` has `customer_id` before / after when it changed and `allergy` before / after when the kept allergy changed.
- **New** `PUT /api/pos/orders/:id/customer`, `pos.order.create`, body `{ customer_id: uuid | null }` (strict). No Idempotency-Key: the same customer again writes nothing and answers the order. One transaction through the same lock and checks as "Add items", in this order: 404 `POS_ORDER_NOT_FOUND`, 409 `ORDER_PAID`, `CREDIT_APPROVAL_PENDING`, `ORDER_DONE`, `NOT_A_DINE_IN_ORDER`, 404 `CUSTOMER_NOT_FOUND`, 409 `CUSTOMER_INACTIVE`. Writes `UPDATE pos_order SET customer_id`, the audit ORDER / `SET_CUSTOMER` `{ customer_id, allergy }` before / after, and answers 200 with the order (credit view as "Add items"). No batch, no line, no ticket is made. "Add items" keeps `lines` min 1: a batch without lines fails `pos_check_order_state`.
- Both ways publish the `POS_ORDER` row and, when the customer or the kept allergy changed, every ticket of the order that is not CANCELLED (as a changed waiter: `lockOrderTickets`, order before tickets).
- Order detail (`PosOrder`, not the board row or any list): `customer_allergy: string | null`.
- Kitchen: `KdsTicket.customer_allergy: string | null` from `CARD_SELECT`: board, one ticket, Recent, and the live row `KDS_TICKET` (`kdsTicketLiveFields`, max 100). `POS_ORDER` live fields unchanged.
- `GET /api/pos/customers/:id/history`: each of `last_orders` gains `kitchen_remark: string | null`.
- `CounterCustomer` gains `allergy`, `preference` (in `COUNTER_CUSTOMER_SELECT`, **not** `PROFILE_COLUMNS`): lookup, Counter add, blacklist answers.
- `POST /api/pos/customers/counter`: `allergy?`, `preference?` (`crmTexts` in `counterCustomerSchema`; `insertCustomer` already writes them).
- **New** `PATCH /api/pos/customers/:id/allergy-preference`, `COUNTER_CUSTOMER_ADD`, body `{ allergy?: string | null, preference?: string | null }`, strict, at least one (`crmTexts`); any other key 400. 404 `CUSTOMER_NOT_FOUND`, 409 `CUSTOMER_INACTIVE`. Through `updateCustomer` with only these keys (its lock, its one statement, its audit CUSTOMER / UPDATE with the changed keys; same values write nothing); answers the `CounterCustomer`, never a credit field. No open order changes (R-3).

New error codes: none. Audit keys named `allergy` are hidden by `activity_hide` already; add `ORDER SET_CUSTOMER` and the customer on `ORDER ADD_LINES` to `activity/domain/map-orders.ts`.

## 5. Screens

As the six boards; words from them. Counter cart (`CartPanel.tsx`, `PosPage.tsx`: small, additive; another chat works there): dine-in shows the Customer box and sends `customer_id`; the strip with ALLERGY, "Pichli dafa kaha tha (date)", "Hamesha ki pasand", "Lagayein" / "Lag gaya", "Badlein", "+ Allergy ya pasand likhein"; held orders keep the customer on dine-in too. "Add items" on a dine-in order: the Customer box; with no new line the button is "Save" and calls the PUT. Dialog B of Likhna for the PATCH; the form of `CustomerQuickAdd.tsx` gets the two fields. Kitchen `TicketCard.tsx`: the red band above remarks and items, white on a late (red) card. `KitchenSlip.tsx`: "ALLERGY:" above the remarks. `OrderDetail.tsx`: the box with "Order bhejte waqt yeh likhi thi". `Receipts.tsx`, `RiderSlip.tsx`: untouched.

## 6. Files

Backend: `domain/order-schemas.ts`, `order-types.ts`, `order-live.ts`, `pay-schemas.ts`, `pay-types.ts`; `persistence/order-write.ts` (create: the dine-in customer, RETURNING; `dineInChange`; the new transaction body), `order-sql.ts` (`ORDER_DETAIL_SELECT`, `CARD_SELECT`), `pg-pos-order-repository.ts`, `customer-store.ts` (`updateCustomer`: an option "active only"), `customer-address-store.ts`; `application/order-service.ts`, `order-repository.ts`, `customer-service.ts`, `payment-repository.ts`; `api/register-pos-orders.ts`, `register-pos-payments.ts`; `activity/domain/map-orders.ts`; `backend/README.md` (upgrade note: run the grants again). Frontend: the files of section 5, `features/pos/api.ts`, `types.ts`, `order/drafts.ts`, `order/CustomerHistory.tsx`, `kitchen-screen/types.ts`.

**Present tests** (done by the Architect: the four migration lists, `mahir-1.11-migration` whole-row comparison, `mahir-1.2` runtime-role check of `customer_id`, `helpers/customer-label-schema.ts` adds `pos_order.customer_allergy`, `DATABASE.md`). For the builders:

| File | What |
|---|---|
| `backend/tests/integration/mahir-1.2-customer-address-postgres.test.ts` line 197 | a dine-in order with `customer_id` is no longer 400 |
| `backend/tests/unit/mahir-1.2-customer-address.test.ts` | the same rule in the schema |
| `backend/tests/integration/mahir-11.1-activity-postgres.test.ts` "the field map has exactly the actions…" | passes once `ORDER SET_CUSTOMER` is in the map (fails until then) |
| any test that steps below 0880 and then calls an order or kitchen route | wrap in `withCustomerLabels`, as below 0740 |
| tests that list every key of an order, a kitchen card, a history order or a Counter customer | the new keys |

`ERROR-CODES.md` only if a code is added after all. **When main brings other migrations** (0850 is on its way), extend the four lists in number order and generate `DATABASE.md` again from a fresh database.

## 7. Acceptance

- AC-1 A dine-in order without `customer_id`: request, answer (but for `customer_allergy: null`), card, live rows, audit and bill as today.
- AC-2 Dine-in with a customer, Send and Pay & Send: name, phone and allergy on the order; another branch's or unknown customer 404, switched off 409; `customer_name` / `customer_phone` on dine-in 400.
- AC-3 `customer_allergy` in any request body 400; as the runtime role no statement writes it.
- AC-4 PUT and "Add items": set, change, remove; the same again writes no audit row; paid 409 `ORDER_PAID`; Done 409 `ORDER_DONE`; waiting credit approval 409; takeaway, delivery, car service 409 `NOT_A_DINE_IN_ORDER`; another branch's order 404; a user without `pos.order.create` 403 before a wrong body's 400.
- AC-5 Audit: who, when, `customer_id` and `allergy` before / after, for both ways; shown in the activity log with the allergy hidden.
- AC-6 The record's allergy changed later: order, card and slip unchanged; after "Add items" the new allergy is on the order and on **all** its open cards (old batches too); customer removed: allergy gone from them.
- AC-7 The live row `KDS_TICKET` carries `customer_allergy` after create, PUT and "Add items"; every department of the order; no phone, address, price or preference in it (`expectNoCustomerOrMoney`); a STATION user reads it on the board and on Recent.
- AC-8 The bill (paid and unpaid print) and the rider slip carry no allergy; a dine-in bill shows the name (R-9).
- AC-9 PATCH allergy-preference: a Cashier writes each alone and both, clears with null; name, phone, credit, active, blacklist or an unknown key 400 and nothing written; without `customer.view` or `pos.order.create` 403; switched off 409; another branch 404; audit row with the Cashier; the answer has no credit field; `PATCH /api/pos/customers/:id` by a Cashier still 403.
- AC-10 Counter add with allergy and preference; lookup and history answers carry the new keys; limits 100 / 200, a control character 400.
- AC-11 Money: totals, tax, bill and shift figures of a dine-in order are equal with and without a customer; a dine-in customer who is allowed credit opens no credit request and no ledger row by himself; a credit part on that bill follows today's rules.
- AC-12 R-8: a paid dine-in order with a customer counts in his page, the lists, Top customers and his level; removed before paying it counts for nobody.
- AC-13 Migration: fresh, no-op, Down / Up, Down refused with data (`crm-6-db-postgres.test.ts`).
- AC-14 Screens against the six boards (screenshots); "Lagayein" appends and never cuts; the typed number without a customer asks at Send.

Old tests that must pass: integration pos-orders, pos-orders-db, pos-payments, pos-payments-db, mahir-1.2, 1.4, 1.5 (both), 1.6, 1.7, 1.11 (both), 2.1 / KDS, 9.4, 11.1, 11.3-db, crm-1 to crm-5, permissions, db-reference, sync and the four with migration lists; unit 1.2, order schemas, order-live, permissions, reference-docs; frontend PosCounter*, PosCustomerBook, PosCustomers, PosReceipts, Mahir111*, Mahir18*, Crm1*, Crm2*, the kitchen-screen tests. The full suites once at the end.

## 8. Open

- **Q-1** answered: R-9.
- **Q-2 (Master)** The change of a dine-in order's customer is in the audit and the activity log, not in the order's "Item history" (`order-history.ts`); the waiter's change is not there either. Add an event only if wanted.

## 9. Review record

Reviewers are Claude agents that did not build the slice (same provider as the builders).

- **2c6fd549** — QA: PASS WITH NOTES (backend typecheck, lint, build, unit 1966; 38 named integration files, 516 tests; frontend typecheck, lint, build, 1461 tests; 104 own probes on a running server; 10 of 10 mutations killed; screenshots against the six boards). BLOCKED: the two sync files skip without a second PostgreSQL. Security: **FAIL**, one MAJOR: `pos_guard_order_customer()` had no pinned `search_path`, so a TEMP table named `pos_customer` (arbitrary SQL as the runtime role, not reachable through the API) could forge the name, phone and allergy copied to an order.
- **Fix:** the Up pins the function to `<schema>, pg_temp` (as `pos_guard_bill`); the Down re-creates it without the setting; test "a TEMP table named pos_customer does not stand in front of the record" in `crm-6-db-postgres.test.ts`.
- **acedc82d** — independent re-check of the fix (one combined Claude agent, limited to the change): **PASS**. Forgery probes for all three reads of the function refused with the pin and accepted without it; Down equals the 0820 schema, Up again the first Up; the three crm-6 / reference files 33 passed; the new test fails without the pin. Notes for a later hardening slice (not this one): `pos_guard_order()` and the other `pos_guard_order_*` functions are still unpinned (they read `pos_business_day`, `pos_credit_request` by name; not reachable through the API); the committed TEMP-table test covers the customer change, the probe covered insert and new batch too. After this commit only this record changed.
- **a3d791ba** (R-9 to R-11, frontend only) — one independent combined Claude reviewer, limited to the change: **PASS WITH NOTES** (typecheck, lint, build; 170 test files, 2523 passed and 6 failed: date labels after the turn of the year in Accounts, CounterEntries and SupplierLedger, failing on 2ea8dc6e too, not CRM-6; own browser at three sizes: a dine-in cart at 1366x768 shows 3 lines folded, 1 before). Its MINOR (no test for "another customer starts closed" and "a read error never folds") is closed by one test in `Crm6CounterCare.test.tsx` after that commit; no product code changed since. Its note (a "Lagayein" text stays for the next customer) is fixed by R-12.
- **9dffa73e, 8013f888** (R-12, frontend only) — one independent combined Claude reviewer: **PASS WITH NOTES** on both (typecheck, lint, build; POS, kitchen and app 1468 passed on 8013f888; own browser run to the server and the kitchen card). MINORs, each fixed with a test: a name typed over a gone customer, and "Khali karein", kept the earlier customer's text; ":" and "." before a text cut the cashier's own words. Note, not fixed: the mark of a held order (customer id and the added texts) stays in the browser tab after sign-out, until the tab closes.
- **c5872631** — the same reviewer, limited to the last fix: **PASS** (POS, kitchen and app 1470 passed; "Khali karein" in the browser; both mutations killed). After it only this record. By the owner's word main 8a0ad900 is not merged in; that, and a new migration number from the Master (0880 and 0910 no longer fit), come when he says yes to CRM-6.
- Was open at 2c6fd549, closed by R-10: at 1366x768 a dine-in cart with allergy, last time and preference together leaves room for one cart line and hides the FIRST / LAST / ORDERS row (the area scrolls). Notes: the last-time date shows the year; after Save in "Add items" the hint still reads "Order bhejte waqt yeh likhi thi"; the kitchen band is `role="alert"` on every card; allergy text is kept in `pos_order_audit` before / after (hidden on read).
- Full suites not run: the Master runs them at the merge (lean rule 5). Node 22 here, engines ask 24.
