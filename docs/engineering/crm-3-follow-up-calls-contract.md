# CRM-3 — Follow-up calls: build contract

Module: POS (customers). Branch `feat/crm-3-follow-up-calls`, on CRM-2 ([contract](crm-2-customer-lists-contract.md)). Sources: PKQ-342, 344, 347, 349, 366 (OWNER-QUESTIONS), [CRM-1](crm-1-customer-page-contract.md), [9.1](mahir-9.1-complaints-reviews-contract.md), ADR-0015, ADR-0026. Design (owner OK 2026-12-30 14:18): [Calls](../design/crm/Crm3Calls.dc.html), [Make](../design/crm/Crm3Make.dc.html), [Customer](../design/crm/Crm3Customer.dc.html), [Phone](../design/crm/Crm3Phone.dc.html).

**OWNER** = decided by the owner. **DEFAULT** = this chat's choice, the owner may change it.

**Review:** one combined QA + Security reviewer is enough: no payment, bill, credit, stock, or right over them changes. Condition: `pos_customer` is written only by a statement of its own that names `no_contact_via`, `no_contact_by`, `updated_by`; `insertCustomer`, `updateCustomer` and `setBlacklist` stay as they are. If the diff touches one of them, two reviewers.

## 1. Built / not touched

Built: the calls with their answers; the screen "Follow-up calls"; ticks, "Call banayein" and "Aakhri call" on Customer lists; "Call banayein", "Rabta" and the tab "Calls" on the customer's page; two rights.

Not touched: the Counter, the kitchen, orders, bills, credit, blacklist, the lists' rules, `/pos/customers`, the complaint form and its routes. No message is sent, no call makes itself, no notification or badge. Special days are CRM-4 (the kind "Salgirah ya khaas din" exists already), reports CRM-5.

## 2. Rules

**Rights**
- **R-1 OWNER (PKQ-366)** Owner and Manager see every call, make them, and alone remove "do not contact". A Cashier sees and answers only the calls given to him.
- **R-2 DEFAULT, two codes**, in the group "Customers and credit" after `customer.export`:

| Code | Label | Requires | Starts with |
|---|---|---|---|
| `crm.followup.view` | See and answer the follow-up calls given to me | `customer.view` | Manager, Cashier |
| `crm.followup.manage` | See all follow-up calls, make, change and cancel them, and set or remove "do not contact" | `crm.followup.view` | Manager |

  `crm.followup.manage` is in `OWNER_MANAGER_ONLY_CODES` (as `supplier.price.manage`), so R-1 cannot be loosened by a tick. Custom roles get neither by themselves; an Owner ticks them. STATION never.
- **R-3 DEFAULT** Without `manage` one sees: open calls whose person he is now, and answers he wrote himself. Any other call is 404 for him. He gets no "Aakhri call", ticks or button. The mark "Rabta na karein" on the customer's page is shown to everybody with `customer.view`.

**Making**
- **R-4 OWNER** By hand, from ticked customers of a list or from a customer's page: kind (`WIN_BACK` Wapas bulana, `THANK_YOU` Shukriya, `SPECIAL_DAY` Salgirah ya khaas din, `OTHER` Doosri), person, day, optional subject (1 to 200, one line).
- **R-5 OWNER** At most one open call per customer; none for a customer marked "do not contact". **DEFAULT** none for a switched-off customer; a blacklisted one may be called, his mark is shown.
- **R-6 DEFAULT, person:** an active user of the branch with `crm.followup.view` in his effective rights (so also the Owner). Starts on the caller himself.
- **R-7 DEFAULT, day:** a calendar day in Asia/Karachi, today to 365 days ahead. Late = the day is before today.
- **R-8 DEFAULT, several at once:** 1 to 100 customers, **all or nothing**. If one of them meanwhile got a call or the mark, or was switched off, nothing is made and the answer names them; the screen takes their ticks away, says so, and one presses again.

**Answering**
- **R-9 OWNER** Six answers: `WILL_ORDER` Baat hui, order karega; `NOT_NOW` Baat hui, abhi nahi; `NO_ANSWER` Phone nahi uthaya; `WRONG_NUMBER` Number ghalat ya band; `COMPLAINED` Shikayat ki; `NO_CONTACT` Rabta na karne ko kaha. Optional note (1 to 500). A written answer is never changed or deleted. "No answer" needs a new day and keeps the call open; every other answer closes it. A closed call never opens again: make a new one.
- **R-10 DEFAULT** The new day of "no answer" may be today (later the same day). It stays with the same person.
- **R-11 DEFAULT** Owner and Manager may answer anybody's call. The answer is counted for who wrote it (CRM-5); the step also keeps whose call it was.
- **R-12 OWNER** `COMPLAINED` then opens the present complaint form with name and phone filled in. **DEFAULT** The answer is saved first; without `complaint.manage` the screen only says that a complaint can be written by someone with that right. The two are not linked in the data.
- **R-13 OWNER** `NO_CONTACT` sets the mark, in the same transaction; **DEFAULT** also when a Cashier answers.

**Changing**
- **R-14 DEFAULT** With `manage`, an open call gets another person and / or another day (no reason needed, the step names who did it), or is cancelled with a reason (1 to 500). Customer, kind and subject do not change.
- **R-15 DEFAULT** If the person is switched off or loses the right, the call stays open, late or not, and is marked on the screen; `manage` gives it to someone else, or answers it. Nothing moves by itself. A customer switched off later keeps his open call until someone answers or cancels it.

**Do not contact**
- **R-16 OWNER** Setting it closes the open call too (step `STOPPED`). Only Owner and Manager remove it. **DEFAULT** They also set it on the customer's page, without a reason. Removing opens no old call.
- **R-17** It stops follow-up calls only. Orders, the rider's or the Counter's phone call about an order, and credit are as before.

**Record:** the steps are the audit of a call (as 9.1). The mark is audited in `pos_money_audit` CUSTOMER / UPDATE with `no_contact_via` and `no_contact_by` before and after.

## 3. Database

`202612310760_pos_follow_up_call.sql` (additive) with its grants in `runtime-grants.sql`:

- `pos_customer.no_contact_via` (`CALL`, `PAGE`), `no_contact_by`, `no_contact_at`: all three or none; the time is stamped.
- `pos_follow_up_call`: customer, kind, subject, `assigned_to`, `due_date` (date), `status` OPEN / DONE / CANCELLED, `version`, request key and hash. Unique `(branch_id, customer_id) WHERE status = 'OPEN'`.
- `pos_follow_up_event`: insert-only, `event_no` = the version, `action` MADE / CHANGED / ANSWERED / CANCELLED / STOPPED, `answer`, `note`, and status, person and day after the step.
- `role_permission`: the three rows of R-2.

The database repeats R-1, R-5, R-7, R-9, R-13 and R-16: guards on both tables and on the mark; at COMMIT a call has its step, `NO_CONTACT` has its mark, a marked customer has no open call. No DELETE or TRUNCATE for anyone.

CRM-5 needs nothing more: answers by kind of answer and by person are `ANSWERED` rows by `created_at`; "orders within 7 days" joins the call's customer.

Locks: the customers first (`FOR UPDATE`, by id), then the call. An answer `NO_CONTACT` therefore reads the call's customer (it never changes), locks him, then the call. Other answers and changes lock the call only.

Down refuses while a call, a mark, or a personal / custom-role setting of the two codes exists (recovery: restore a backup).

**Proven on throw-away databases (PostgreSQL 16):** fresh run of 87 migrations; second run and `migrate:check` find nothing to do; Down gives exactly the schema of 202612310740 and Up again the same schema; grants applied twice; as the runtime role the good flows and the refusals behind that list (second open call, no step, Cashier makes / cancels / removes the mark, another Cashier's call, another branch's person and customer, switched-off customer, yesterday, reopening, UPDATE and DELETE); two makers at once: one wins; mark and make at once: the call waits and is refused; a switched-off person's call can be moved and answered; Down with data refused, nothing changed.

**Speed**, 20,000 customers, 400,000 orders, 60,000 calls, 180,000 steps, 2,014 open: open call and last answer for the 50 customers of a page **1.3 ms** on top of CRM-2's page (about 0.2 s); a page of open calls with their tries 0.3 ms; the numbers of the three cards about 1 ms; a page of answers 0.7 ms; 90 days by answer and person 39 ms. Read them **for the page's ids only**: for all 20,000 it takes 0.66 s.

## 4. API

Branch from the AuthContext, strict queries and bodies, 400 `VALIDATION_ERROR`, 403 without the right. Another branch's, an unknown, or (R-3) somebody else's call: 404 `FOLLOW_UP_CALL_NOT_FOUND`.

| Route | Needs | Does |
|---|---|---|
| `GET /api/pos/follow-up-calls?view=DUE\|LATER&person&customer_id&limit&cursor` | view | open calls, by day then id; `DUE` = today and late; no `view` = all |
| `GET /api/pos/follow-up-calls/summary?person` | view | `{ due_today, overdue, later, done_today }` |
| `GET /api/pos/follow-up-calls/history?person&customer_id&from&to&limit&cursor` | view | `ANSWERED` steps, newest first; with `customer_id` and `manage` also `CANCELLED` and `STOPPED`; `person` = who wrote it; `from` and `to` both or neither |
| `GET /api/pos/follow-up-calls/staff` | manage | `{ items: [{ id, name }] }` of R-6 |
| `GET /api/pos/follow-up-calls/:id` | view | the call with all its steps |
| `POST /api/pos/follow-up-calls` + `Idempotency-Key` | manage | `{ customer_ids, kind, assigned_to, due_date, subject? }` → 201 `{ calls: [{ id, customer_id }] }` |
| `POST /api/pos/follow-up-calls/:id/answer` | view | `{ expected_version, answer, note?, next_date? }`; `next_date` with `NO_ANSWER` and only then |
| `POST /api/pos/follow-up-calls/:id/change` | manage | `{ expected_version, assigned_to?, due_date? }`, at least one; same values: nothing written |
| `POST /api/pos/follow-up-calls/:id/cancel` | manage | `{ expected_version, reason }` |
| `PUT /api/pos/customers/:id/no-contact` | manage | `{ no_contact: boolean }` → the mark or null, and `stopped_call`; same value: nothing written |

- Without `manage` the server always limits to the caller (R-3); `person` with another id: 403.
- An open call: `{ id, version, kind, subject, due_date, overdue, tries, last_try_at, assigned_to: { id, name, available? }, created_by_name, created_at, customer: { id, name, phone, active, blacklisted, preference, level, first_order_at, last_order_at } }`. `tries` = steps with `NO_ANSWER`. `available: false` = R-15, only with `manage`. Level and orders from `readLevelsOf` / `readOrderFigures` for the page's customers, without spend.
- A history row: `{ id, call_id, at, action, kind, subject, answer, note, by_name, next_date, customer: { id, name, phone } }`; `next_date` with `NO_ANSWER`.
- Answer, change and cancel return the call with its steps.

| Error | When |
|---|---|
| 400 `FOLLOW_UP_DATE_INVALID` | R-7, by the server's Karachi day |
| 400 `FOLLOW_UP_PERSON_INVALID` | R-6; only a **new** person is checked |
| 404 `CUSTOMER_NOT_FOUND` | one of `customer_ids` is not in the branch |
| 409 `CUSTOMERS_NOT_CALLABLE` | R-8, `{ customers: [{ id, name, reason: OPEN_CALL \| NO_CONTACT \| INACTIVE }] }`, all of them; also when the unique index decides a race |
| 409 `FOLLOW_UP_CALL_CHANGED` | another version, with `current`; so of two answers at once one is written, and a repeated answer shows the first |
| 409 `FOLLOW_UP_CALL_CLOSED` | the right version, but the call is closed |

**Idempotency of making:** key and hash on every call of the request; the advisory lock and `assertSameRequest` of 9.1. The stored calls are looked up before person and day are checked; a repeat gives the same calls, another body 409 `IDEMPOTENCY_CONFLICT`.

Present routes, additions only:
- `GET /api/pos/customers` with `list` **and** `figures`, with `manage`: a row has `follow_up: { open: boolean, no_contact: boolean, last: { at, answer } | null }`. Without the right, or without `list`, the key is absent. Not in the CSV.
- `GET /api/pos/customers/:id`: `no_contact: { at, by_name, via } | null`; with `manage` also `open_call: { id, due_date } | null`. Read by a statement of its own, **not** in `CUSTOMER_SELECT` or `PROFILE_COLUMNS` (the Counter reads them, and tests on older schemas use them).
- `GET /api/pos/customers/:id/summary`: `calls: { count } | null` = the rows this caller sees in the tab.

## 5. Screens

**Follow-up calls** `/pos/follow-up-calls` (`pay/FollowUpCallsPage.tsx`; menu Customers, after Customer lists, `crm.followup.view`, hidden as Customers is). "Meri calls" (start) · "Sab ki calls" · one person, the last two with `manage`. A second choice, as the design: "Aaj ki aur pichli baqi" · "Aage ki" · "Ho chuki"; three cards; under the first one "Aaj ho chuki". Status: Baqi, "Koshish 2" (tries + 1), late in red, R-15's warning. "Jawab likhein" opens the dialog with the six answers; the day only for "Phone nahi uthaya"; the sentence of the phone design for "Rabta na karne ko kaha"; "Likha hua jawab baad mein badla nahi jata." "Dekhein" opens the call with its steps; there `manage` finds "Badlein" and "Cancel karein". Name opens the customer's page. On the lists the tick stands before the name, "Sab chunein" above the table.

**Phone** (below 768px): a card per call, the number is a `tel:` link, "Jawab likhein"; the dialog as a sheet. A Cashier reads "Yahan sirf aap ke zimme ki calls dikhti hain."

**Customer lists**, with `manage`: ticks, "N customers chune hue", "Chunao khatam", "Call banayein" (dialog of the design with "Customer ko koi message nahi jata. Call sirf haath se banti hai."), column "Aakhri call": "20 Dec · Baat hui, abhi nahi", "Koi nahi", "Call pehle se baqi hai", "Rabta na karein". The last two and a switched-off customer have no tick. Ticks stay over more pages and a search, and go when another list is opened or the calls are made. At 100 no more ticks.

**Customer's page:** "Call banayein" with `manage`, off with the reason beside it when R-5 forbids it (`open_call`, `no_contact`, `active`). Left card "Rabta": "Call kar sakte hain", or in red "Rabta na karein" with day, name and "call par kaha" / "page par lagaya"; "Badlein" with `manage` asks once more and says that the open call closes. Tab "Calls (n)" with `view`: the open call first, then the history.

## 6. Files

Backend: `domain/follow-up-calls.ts` (new: codes, schemas, answers), `application/follow-up-service.ts`, `persistence/pg-follow-up-repository.ts`, `api/register-pos-follow-up.ts` (new, in the way of the four 9.1 files; `PermissionHolders` is reused), `app.ts`, `server.ts`; `identity/domain/permissions.ts` (requires, catalog, `OWNER_MANAGER_ONLY_CODES`, `CASHIER_STARTING_CODES`); `domain/customer-page.ts`, `domain/pay-types.ts`, `persistence/customer-page-store.ts`, `persistence/customer-store.ts` (`listCustomers`, `customerDetail` only), `application/customer-service.ts`; `backend/README.md`; ADR-0015 (one update, as 9.1).

Frontend: the new page, `pay/FollowUpDialogs.tsx` (make, answer, call), `pay/CustomerListsPage.tsx`, `pay/CustomerPage.tsx`, `features/pos/api.ts`, `types.ts`; `App.tsx`, `routes.ts` (line 279 for the preload), `nav-items.ts`, `breadcrumbs.ts`; `features/permissions/types.ts` line 21 (Owner-and-Manager codes).

Complaint form: `<Link to="/pos/complaints/new" state={{ contact: { name, phone } }}>` as on the customer's page; no change there.

**Present tests with a list to extend**

| File | Line | What |
|---|---|---|
| `backend/tests/integration/item-postgres.test.ts` | 153 | migration, after 0740 |
| `backend/tests/integration/uom-brand-pack-postgres.test.ts` | 595 | the same |
| `backend/tests/integration/pos5-migration-postgres.test.ts` | 52 | migration, at the front |
| `backend/tests/integration/pos6-db-postgres.test.ts` | 329 | the same |
| `backend/tests/integration/mahir-9.4-groups-levels-postgres.test.ts` | 656 | `person()` also without `no_contact_via`, `no_contact_by`, `no_contact_at` |
| `backend/tests/integration/mahir-7.1-upgrade-postgres.test.ts` | 23 | `LATER_CODES`: both codes |
| `backend/tests/integration/permissions-postgres.test.ts` | 201 | Manager list: both codes after `customer.credit.collect` |
| `backend/tests/integration/pos-station-postgres.test.ts` | 272 | Cashier list: `crm.followup.view` after `customer.credit.collect` |
| `backend/tests/unit/permissions.test.ts` | 48, 84, 102, 121, 187, 251, 451 | `ADR_ORDER`; `POS_CODES`; 107 → 109; Cashier list; the migration in the Manager and Cashier seed files; 92 → 94; a new test as the 9.1 one, with the manager-only rule |
| `backend/tests/unit/custom-roles.test.ts` | 115 | `closed`: `crm.followup.manage` |
| `backend/tests/integration/crm-1-customer-page-postgres.test.ts` | 60, 213 | the summary compared whole gains `calls` |
| `frontend/src/test/permissions.ts` | 74, 207, 285 | requires, catalog, Cashier list |
| `frontend/src/lib/auth-types.test.ts` | 60 to 62 | 115 → 117, and the name of the test |
| `frontend/src/features/pos/__tests__/PosReceipts.test.tsx` | 180, 185 | menu Customers: "Follow-up calls" after "Customer lists" |

`docs/reference/DATABASE.md` is regenerated; after the code `npm run db:reference -- --no-db`. **When main brings other migrations into this branch**, extend the four migration lists in number order and generate DATABASE.md again from a fresh database.

## 7. Acceptance

- AC-1 Make for one and for several; each field at its limits; 0, 100, 101 customers, one named twice (400); today, yesterday, 365 and 366 days, at Karachi midnight.
- AC-2 All or nothing: one customer with an open call, marked, switched off, of another branch: no call for anybody, all blocked ones named.
- AC-3 Repeat with the same key: the same calls, also after the person was switched off; another body 409; two equal requests at once make one set; two different ones for one customer: one wins, the other 409 `CUSTOMERS_NOT_CALLABLE`.
- AC-4 Each of the six answers: open or closed, steps, note, day; `next_date` missing or given wrongly 400. After any closing answer a new call is possible, except after `NO_CONTACT`.
- AC-5 Two people answer at once: one step, the other 409 with `current`. Closed: 409.
- AC-6 `NO_CONTACT` by a Cashier: mark, closed call and audit together or not at all; making at the same moment never leaves an open call with a mark.
- AC-7 Mark on the page: closes the open call (`STOPPED`), same value writes nothing; removing: Manager yes, Cashier 403; audit before / after; the customer's credit fields, blacklist and texts are as before.
- AC-8 Rights by API: a Cashier's list, numbers, history, tab and count hold only his; another's call 404 on read and answer, 403 on make, change, cancel, staff, mark and `person`; no `follow_up` and no `open_call` for him; a role other than Manager cannot be given `crm.followup.manage`; STATION nothing.
- AC-9 Person switched off, blocked or of another branch: not in the staff list, 400 when chosen; his open call shows `available: false`, can be moved, answered and cancelled.
- AC-10 Another branch sees and changes nothing: calls, history, numbers, mark.
- AC-11 Lists: the four texts of "Aakhri call"; the last answer over several calls; CRM-2's answers without the right, without `list`, and the CSV are as before.
- AC-12 Pages of both lists without gap or double when many calls have the same day.
- AC-13 Migration: fresh, no-op, Down / Up, refusal with a call, with a mark, with an override; a changed step and a reopened call refused in the database.
- AC-14 Screens against the four designs (screenshots, desktop and phone); `COMPLAINED` opens the form filled in; the old menu entries stay.
- AC-15 Nothing of this at the Counter or in the kitchen: their answers carry no new key.

Old tests that must pass: integration 1.2, 1.11, 7.1 (both), 9.1, 9.4, crm-1, crm-2, permissions, pos-station, pos-payments, db-reference and the four with migration lists; unit permissions, custom-roles, 9.1, 9.4, reference-docs; frontend PosCustomers, PosCustomerBook, PosReceipts, Crm1*, Crm2*, Mahir91*, Mahir94*, Mahir111*, permissions screens, auth-types, nav-items, AppShell, Sidebar, HomeRedirect. The full suites once at the end.

## 8. Review record

2026-12-30, independent combined QA + Security review of e3c30e35: PASS WITH NOTES, no BLOCKER or MAJOR. Review condition met. Fixed: a Cashier could open a closed call that was once his and read a colleague's answer (now only a call his own answer closed, R-3); on a Manager's phone the two choices ran over the edge; the count on the tab and its rows differed for a Manager who became a Cashier; ticks came back after another list; one test that failed by chance; the finished calls on a phone are cards.

Known, left as it is: when a Manager closes a call while its Cashier is answering it, the Cashier's refused answer (409) shows him that call as it is now (section 4). The day edges at Karachi midnight are proven by the reviewer's probe, not by a test of ours.

The reviewer comes from the same provider as the implementer. The full suites run on the head that becomes main.
