# Mahir 9.1 — Customer complaints and reviews: build contract

Module: POS. Branch `feat/mahir-9.1-complaints-reviews`. Sources: [screen list](../requirements/mahir-parity/9-customers-tables-riders.md) 9.1; PKQ-193; ADR-0026 (branch), ADR-0015 (permissions). Design: artifact "Phase 9: customers, tables, riders design", boards Main, NayiShikayat, Reviews; the builder copies these three `.dc.html` files to `docs/design/mahir-9.1/`.
Review: not money and not stock, so one combined QA + Security reviewer (gates 3 and 4).

**OWNER** = decided by the owner. **DEFAULT** = the Master's / Architect's choice, the owner may change it.

## 1. Built / not touched

Built: complaints list, detail, new complaint; reviews list and new review; CSV of both; one migration; four permission codes.

Not touched: orders, bills, payments, shifts, credit, refunds, discounts, approvals, menu, stock, existing customer rows. These screens only **read** orders and customers. The one existing table changed is `pos_doc_counter` (one more allowed `doc_kind`).

Left out: own complaint categories (the 8 are a fixed list; own ones need a table and a screen not in the design, a later additive slice); live topic, notification to the assigned person, files, automatic assignment, automatic due time, complaint reports, reviews typed by customers themselves.

## 2. Rules

- **R-1 OWNER** Cashier, Manager and Owner may each see, write, work on, close and reopen complaints; staff type in reviews after a phone call.
- **R-2 DEFAULT** A complaint may have no order. Only category, priority, received via and subject are required.
- **R-3** Money: nothing here writes money. The detail shows the design's sentence: refund or discount is done on the order, by the existing approvals.
- **R-4 DEFAULT Status moves:**

| From | To |
|---|---|
| OPEN | IN_PROGRESS, RESOLVED, CANCELLED |
| IN_PROGRESS | RESOLVED, CANCELLED |
| RESOLVED | CLOSED, IN_PROGRESS (reopen) |
| CLOSED, CANCELLED | IN_PROGRESS (reopen) |

  Cancelling and reopening need a note; other steps may have one. In CLOSED and CANCELLED the only step is reopening. In RESOLVED notes are allowed, but assigned, due and priority do not change.
- **R-5 Overdue** = `due_at < now` and status OPEN or IN_PROGRESS. Computed in SQL, never stored. The row shows "Waqt guzar gaya" in place of its status; in the counters it is counted both there and under its own status.
- **R-6 History:** every step is one row with person, time, note and the state after it. Never changed or deleted. Subject, description, category, contact, order and items do not change after saving; a correction is a note (DEFAULT).
- **R-7 Contact** is a snapshot: the screen fills name and phone from the order and staff may change them. `customer_id` is set by the server only, never read from the body: the order's customer, else the customer with exactly this phone (`phoneOwner`), else null.
- **R-8 Review:** food, delivery, staff 1 to 5, each optional, at least one given; and an order, a name or a phone. DEFAULT: a saved review is not edited or deleted, and an order may have more than one.
- **R-9 Low review DEFAULT** = any given rating below 3. It offers "Shikayat banayein"; one complaint at most per review. Average = mean of all ratings given in the period, one decimal; no rating: "—".
- **R-10 Dates** are calendar days in Asia/Karachi on `created_at`.
- **R-11 Assigned person DEFAULT:** any active user of the branch whose effective permissions hold `complaint.manage`; may be left empty. Losing the right later does not change old complaints.

## 3. Database: `202612310600_pos_complaints_reviews.sql`

All tables: `id uuid PRIMARY KEY`, `branch_id` as ADR-0026 D-01, links by composite FK `(x_id, branch_id)` with `ON DELETE RESTRICT`, `created_by` to `app_user`, `created_at` stamped by the guard, triggers `*_no_delete` and `*_no_truncate` with `pos_reject_mutation()`. Text is trimmed; empty is NULL; no control characters, so the screen turns line breaks of a description or note into spaces.

**`pos_review`** (insert-only: also an immutable-update trigger)
`order_id?`, `customer_id?`, `contact_name?` (1–60), `contact_phone?` (CHECK of `pos_customer.phone`), `food?`, `delivery?`, `staff?` (smallint 1–5), `remark?` (1–500), `request_key`, `request_hash`. CHECKs: a rating is given; order, name or phone is given. `UNIQUE (id, branch_id)`; `UNIQUE (branch_id, created_by, request_key)`.

**`pos_complaint`**
- Fixed: `complaint_number bigint` with `UNIQUE (branch_id, complaint_number)`; `order_id?`, `customer_id?`, `review_id?` (unique where not null); `contact_name?`, `contact_phone?` as above;
  `category` IN (`WRONG_ITEM`, `FOOD_QUALITY`, `LATE_DELIVERY`, `STAFF_BEHAVIOUR`, `BILLING`, `HYGIENE`, `PACKING`, `OTHER`);
  `received_via` IN (`PHONE`, `IN_PERSON`, `WHATSAPP`, `RIDER`); `subject` (3–120), `description?` (1–1000), `request_key`, `request_hash` (unique as above).
- Changing: `status` (five values, default OPEN), `priority` IN (`LOW`, `MEDIUM`, `HIGH`, `CRITICAL`), `assigned_to?` to `app_user`, `due_at?`, `version integer` (starts at 1), `updated_at`.

**`pos_complaint_line`** (insert-only): `complaint_id`, `order_id`, `order_line_id`, `UNIQUE (complaint_id, order_line_id)`. The guard checks that the line belongs to `order_id` and that this is the complaint's order, and allows it only in the transaction that made the complaint (`created_tx xid8` on `pos_complaint`). Names and quantities are read from the order line, not copied.

**`pos_complaint_event`** (insert-only): `complaint_id`, `event_no`, `UNIQUE (complaint_id, event_no)`, `note?` (1–1000), and the state after the step: `status`, `priority`, `assigned_to?`, `due_at?`. What changed is read by comparing with the event before.

**Guards**
1. Complaint INSERT: status OPEN, version 1; if `review_id` is set, `order_id` equals the review's.
2. Complaint UPDATE: only the changing columns; `version = OLD.version + 1`; status moves of R-4.
3. Assigned person, when set or changed: an active user of this branch, not STATION. (The permission of R-11 is checked by the service.)
4. Event INSERT: `event_no` = the complaint's version and the same state; note present where R-4 needs it; the writer is an active user of the branch.
5. Deferred constraint trigger on complaint INSERT / UPDATE: at COMMIT its event with `event_no = version` exists. So no change can happen without history.

**Number:** `drawDocNumber` with the new kind `COMPLAINT`; it takes the branch counter row's lock, so it is race-safe and without gaps. `pos_doc_counter_doc_kind_check` is widened **relative** to the current list with the `set_values` helper of `202612310230` (another branch may add a kind). Shown as `SH-` + at least 4 digits, by one backend function (`complaint_no` in answers and CSV).

**Indexes:** complaint `(branch_id, created_at DESC, id DESC)`, `(branch_id, due_at)` where status is OPEN or IN_PROGRESS; review `(branch_id, created_at DESC, id DESC)`; one for each FK: `order_id`, `customer_id`, `assigned_to`, `order_line_id`.

**Grants** (runtime-grants.sql): SELECT on the four tables; column INSERT without the stamped columns; UPDATE only `(status, priority, assigned_to, due_at, version)` on `pos_complaint`. No other UPDATE, no DELETE, no TRUNCATE.

**Down:** locks the tables, refuses if any complaint or review exists, or if the new codes are in `user_permission_override` or `custom_role_permission`; else removes the seeds, the counter kind, the tables and functions. With data, recovery is by restoring a backup.

**Order:** `0420` / `0430` (chat 4) and `0500` (chat 10) are lower. If any of them reaches main later than this one, that later slice takes a higher number; if one is already on main, nothing changes here. `--check-order false` is never used. No existing row is changed. `erp_local` needs the owner's approval.

## 4. Permissions

New group "Complaints and reviews", after "Customers and credit":

| Code | Label | Requires |
|---|---|---|
| `complaint.view` | See customer complaints, with CSV | `pos.order.view`, `customer.view` |
| `complaint.manage` | Write, assign, work on, close and reopen complaints | `complaint.view` |
| `review.view` | See customer reviews, with CSV | `pos.order.view`, `customer.view` |
| `review.manage` | Write customer reviews | `review.view` |

None is Owner-only. The migration seeds all four for MANAGER and CASHIER (`ON CONFLICT DO NOTHING`), so existing databases get them; the Owner always has every code. **Custom roles do not get them by themselves** (ADR-0015, 7.1): the Owner ticks them; the merge report tells him.

Update together: `identity/domain/permissions.ts` (REQUIRES, catalog, `CASHIER_STARTING_CODES`); `frontend/src/test/permissions.ts`; `backend/tests/unit/permissions.test.ts` (Cashier list, Manager and Cashier seed files); the ADR-0015 matrix; `npm run db:reference` (DATABASE, PERMISSIONS, ERROR-CODES); the migration lists in `item-`, `uom-brand-pack-`, `pos5-migration-` and `pos6-db-postgres.test.ts` (the last two also have `LIMIT 35`); `mahir-7.1-upgrade` if it steps down from the newest; upgrade note in `backend/README.md`.

## 5. API

Branch and person come from the AuthContext. Another branch's id answers 404, or 400 when it is inside a body. Bodies are strict. Lists use `sendPage` and `x-next-cursor` (default 100, at most 500), newest first. Every query is parameterized. A STATION never gets these codes.

| Route | Needs | Answer |
|---|---|---|
| GET `/api/pos/complaints` | complaint.view | page of rows |
| GET `/api/pos/complaints/summary` | complaint.view | `{ open, in_progress, overdue, resolved, closed, cancelled }` |
| GET `/api/pos/complaints/export.csv` | complaint.view | `complaints.csv` |
| GET `/api/pos/complaints/staff` | complaint.view | `{ items: [{ id, name }] }` (R-11) |
| GET `/api/pos/complaints/:id` | complaint.view | detail |
| POST `/api/pos/complaints` | complaint.manage, Idempotency-Key | 201 detail |
| POST `/api/pos/complaints/:id/steps` | complaint.manage | 200 detail |
| GET `/api/pos/reviews` | review.view | page of rows |
| GET `/api/pos/reviews/summary` | review.view | `{ average, count, low, complaints }` |
| GET `/api/pos/reviews/export.csv` | review.view | `reviews.csv` |
| POST `/api/pos/reviews` | review.manage, Idempotency-Key | 201 row |

- **Complaint filters:** `status` (list, plus `OVERDUE`), `category`, `priority`, `assigned_to` (uuid or `none`), `from` / `to` (dates, both or neither; none = all), `search` (complaint number with or without `SH-`, order number, part of name, phone digits). The summary ignores `status` and follows the other filters. **Review filters:** `from` / `to`.
- **Complaint row:** `id, complaint_no, created_at, order: { id, order_number } | null, contact_name, contact_phone, category, subject, priority, status, overdue, assigned_to: { id, name } | null, due_at, version`.
- **Detail** = row + `description, received_via, created_by_name, review_id`, `order` with `order_type, created_at`, `lines: [{ order_line_id, item_name, size_name, quantity }]`, `events: [{ event_no, at, by_name, note, status, priority, assigned_to_name, due_at }]` (oldest first).
- **POST complaint:** `{ order_id?, review_id?, contact_name?, contact_phone?, category, priority, received_via, subject, description?, order_line_ids?: [] (at most 60, no repeats, only with an order), assigned_to?, due_at? }`. With `review_id`, also `review.view`; `order_id` is not sent (400), the server takes the review's.
- **POST step:** `{ expected_version, status?, note?, priority?, assigned_to? (null clears), due_at? (null clears) }`, with at least a note or a real change. The service locks the row FOR UPDATE and compares the version (as `supplier_price`); another version → 409 with `current` = the detail. The version also stops a repeated click, so no Idempotency-Key here.
- **Review row:** `id, created_at, order, contact_name, contact_phone, food, delivery, staff, remark, low, created_by_name, complaint: { id, complaint_no } | null`. The caller without `complaint.view` gets `complaint: null` and `complaint_made: true`.
- **POST review:** `{ order_id?, contact_name?, contact_phone?, food?, delivery?, staff?, remark? }`.

| Status | Code |
|---|---|
| 400 | `VALIDATION_ERROR`, `COMPLAINT_NOTE_REQUIRED`, `COMPLAINT_NOTHING_TO_SAVE`, `COMPLAINT_ORDER_INVALID` (order or line not found, or a line of another order), `COMPLAINT_ASSIGNEE_INVALID`, `REVIEW_ORDER_INVALID`, `COMPLAINT_EXPORT_TOO_LARGE`, `REVIEW_EXPORT_TOO_LARGE`, the existing Idempotency-Key codes |
| 404 | `COMPLAINT_NOT_FOUND`, `REVIEW_NOT_FOUND` |
| 409 | `COMPLAINT_CHANGED`, `COMPLAINT_STATUS_INVALID` (move not in R-4, or a finished complaint), `REVIEW_ALREADY_COMPLAINT` (with the complaint's id and number), `IDEMPOTENCY_CONFLICT` |

**Backend files:** `pos/domain/feedback-schemas.ts`, `pos/domain/feedback-csv.ts`, `pos/application/feedback-service.ts` (with its repository interface), `pos/persistence/pg-pos-feedback-repository.ts`, `pos/api/register-pos-feedback.ts`; wired in `app.ts` and `server.ts`.

**Reuse, do not copy:** `drawDocNumber` (`money-audit.ts`), `phoneOwner` (`customer-store.ts`), `ts` (`sql-time.ts`), `paging.ts`, `sendPage`, `withRetriedTransaction` / `readerFor`, `idempotency.ts`, `csvFile` and `CSV_EXPORT_MAX_ROWS` (`platform/text/csv.ts`), `noRefused`, `optionalNote`, `requiredNote`. The people of R-11 come from Identity's `listUsersWithPermission`, passed in as a port; POS never reads `role_permission`. No row goes to `pos_money_audit`: the event table is the history.

## 6. Screens

Labels exactly as in the design (Roman Urdu), as "Din ka pack" and Z-report already are.

| Route | Menu (POS, after Customers) | Needs |
|---|---|---|
| `/pos/complaints` (`?id=` opens one) | Shikayatein | complaint.view |
| `/pos/complaints/new` (`?review=`) | — | complaint.manage |
| `/pos/reviews` | Reviews | review.view |

- New folder `frontend/src/features/pos/feedback/`: `index.ts`, `api.ts`, `types.ts`, `labels.ts`, `ComplaintsPage.tsx`, `ComplaintDetail.tsx`, `NewComplaintPage.tsx`, `ReviewsPage.tsx`, `ReviewDialog.tsx`, `OrderPicker.tsx`. Also `routes.ts`, `App.tsx`, `nav-items.ts` (`hiddenForKitchen`, `hiddenForRoles: ['STATION']`), `breadcrumbs.ts`, and error texts in `messages.ts`.
- Design system: Card, Button, Input, Select, SearchField, SummaryTiles, Table, StatusBadge, Modal, FormField, Checkbox, LoadMore, Empty / Error / Loading / NoAccess states, Toast; `useCsvDownload`. Status is always text as well as colour.
- **Order search** without a new API: `listOrderRows` over the last 31 days (the API's limit); letters or 7 or more digits → `customer`; a shorter number → `bill_no` and `order_no`, merged. The field says that only the last 31 days are searched. Choosing an order loads `getOrder` for name, phone and items. "Order dekhein" opens the existing read-only `ItemHistoryDialog`.
- **Beside the design (DEFAULT, not differences):** priority and date filters (they are in the screen list); "Kaam shuru", "Band karein", "Mansookh" and "Dobara kholein" where R-4 allows them; a small "Badlein" for assigned, due and priority.
- Phone width: list first, detail as its own view. The list is read again after each save and by a "Dobara dekhein" button. On `COMPLAINT_CHANGED` the typed note stays, the new state is shown, and the person saves again.
- Reviews: Aaj / Yeh hafta / Yeh mahina with `periodDays` of `stock/reports/periods.ts` (week starts Monday); starts on the month.

## 7. Acceptance

- AC-1 Cashier, Manager and Owner do every action of R-1; without the code 403 and no menu entry; a STATION never.
- AC-2 A complaint is saved without an order and with one; items only of that order; the customer is linked as R-7.
- AC-3 Twenty complaints saved at once get twenty different numbers in a row; two branches both start at SH-0001.
- AC-4 Every move of R-4 works, every other is 409; missing notes are 400.
- AC-5 Two people save on the same version: one 200, one 409 with the current state, one new event only.
- AC-6 Overdue follows R-5 at the exact time and is in no column; counters equal the filtered lists.
- AC-7 As the runtime role: history, lines and reviews refuse UPDATE and DELETE; a header change without its event fails at COMMIT; changing a fixed column fails.
- AC-8 Review rules R-8 and R-9; the average is right with missing ratings; two complaints at once from one review: one 201, one 409.
- AC-9 The same Idempotency-Key and body gives the first answer again; another body 409.
- AC-10 Nothing of another branch shows in lists, counters, detail, CSV, staff, order, item or assigned person.
- AC-11 CSV equals the filtered list, is guarded against formulas, and is refused above 5,000 rows.
- AC-12 Migration on a throw-away database: fresh, second run no-op, upgrade from main's newest with data, grants apply, Down on empty then Up again gives the same schema, Down with data refused. Existing Manager and Cashier have the codes; custom roles are unchanged.
- AC-13 Rows of orders, bills, payments, shifts, approvals and customers are the same before and after all of this.
- AC-14 Screens match the three boards on test data (screenshots) and are usable at phone width and by keyboard.

New tests: `mahir-9.1-feedback-postgres.test.ts`, a unit test of schemas, moves and CSV, and `Mahir91Feedback.test.tsx`. Existing tests that must pass while building: permissions (unit and Postgres), reference docs, 7.1, 7.2, the migration lists of section 4, 1.11, order lists, `Sidebar.test.tsx`, `pos2-navigation.test.tsx`. The full suites run once at the end, on the merge commit.

## 8. Open questions

None that blocks. To tell the owner at handover: the 8 categories are fixed for now, a saved review cannot be corrected, and custom roles need the new ticks.

## 9. Build notes

Backend:

- The number check `pos_check_doc_counter_used()` had to learn the kind `COMPLAINT` too (its last branch would have looked in rider debts). The migration adds it to the function's current text and refuses if the shape is unknown; Down takes it out again. A later slice that adds a document kind must keep it.
- An unknown or foreign `review_id` in the body answers 404 `REVIEW_NOT_FOUND` (the table of section 5), not 400.
- `average` is a number or `null`. `complaint_made` is in every review row, true or false.
- A `status` equal to the present one is not a move of R-4: 409 `COMPLAINT_STATUS_INVALID`. Leave `status` out to write only a note.
- While reopening, person, due time and priority may change in the same step; while closing a resolved complaint they may not.
- `status`, `category` and `priority` filters take one value or a comma list; CSV files hold the columns of the list rows with codes, not labels.
- A repeated POST with the same key returns the complaint as it is now (as the price list does), with `idempotent-replay: true`.

## 10. Review record (2026-12-24)

One independent combined QA + Security reviewer (same AI provider as the builders): **PASS WITH NOTES on aa2f1cf5**, main 2535c3dd contained; no BLOCKER or MAJOR open.

- Backend: typecheck, lint, build; unit 1612/1612. Frontend: typecheck, lint, build, 2277/2277. `migrate:check`, up, rerun, down, up pass.
- **Integration had no clean full run.** Full run on 0f7b1d7c: 1364 passed, 9 failed in 4 files. One was a stale list, corrected in aa2f1cf5. Eight were 15 s timeouts and what followed from them; run alone the files pass, except one Down test of `stock-count-postgres.test.ts` that also times out on origin/main and passes with a 60 s limit. The full suites run again on the merge commit (Lean rule 5).
- MINOR (older, outside this slice): the Down tests in `stock-count-postgres.test.ts` sit at the 15 s limit.
- NOTES, accepted: chosen period is blue, not black; the last reviews column has a heading; the detail also shows status and due time; at 390 px the review figures stack above the list; "Order dekhein" opens the existing English dialog.
- Not checked: Kitchen role through the live API, keyboard-only use, dark mode, real phones.
