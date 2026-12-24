# Mahir 9.2 — Halls, tables, floor now, bookings: build contract

Module: POS. Branch `feat/mahir-9.2-halls-bookings`. Sources: screen list `docs/requirements/mahir-parity/9-customers-tables-riders.md` 9.2 (arrives with 9.1); PKQ-235 (waiter's halls), PKQ-236 (who books, 15 minutes); PKQ-105 (waiters, covers); ADR-0015, ADR-0026. Design: [docs/design/mahir-9.2](../design/mahir-9.2/) TableSetup, Floor, Reservations, NayiBooking.
"No floor plan, no guests" of PKQ-46 is superseded by the parity decision of 2026-12-17.

**Review:** no money and no stock, so one combined QA + Security reviewer (gate 4). If the build changes anything in order create, bill, payment or shift code, the slice stops and needs two.

**OWNER** = decided by the owner. **DEFAULT** = the Master's / Architect's choice, the owner may change it.

## 1. Built / not touched

Built: halls; hall and seats on a table; many tables at once; waiter's halls; "Hall abhi"; bookings (day list, new, change, steps); one migration; two permission codes.

Not touched: `pos_order` and order create, bills, payments, shifts, kitchen, day close, drafts, customer rows. This slice only **reads** orders and customers. The Counter changes in two places only: the waiter is preselected, and it can open with table and guests filled in.

Left out: any money (advance), splitting / merging tables, pre-ordered food, slip, timeline, referrer, messages to the guest, a drawn floor map.

## 2. Rules: halls and tables

- **H-1** A hall has name, order, active. Never deleted. Existing tables stay as they are: hall and seats NULL ("Hall nahi", "—"); nothing is filled in for them.
- **H-2 DEFAULT** Seats 1 to 99, optional. A hall with active tables cannot be switched off (`HALL_HAS_TABLES`); a table with a holding booking cannot be switched off (`TABLE_HAS_BOOKINGS`).
- **H-3** Many tables: prefix, from, to, hall, seats; at most 100; names "Table 17" (prefix, space, number); order continues after the hall's last. All or nothing: if a name exists, nothing is saved and the names are listed.
- **H-4** Move / set seats for up to 200 chosen tables in one save.
- **H-5 OWNER** A waiter has none, one or more halls. On a **new** dine-in order, choosing a table fills in the waiter; the cashier can change or clear him. DEFAULT: only when exactly one active waiter has that hall, and never over a waiter the cashier chose himself. "Add items" and resumed held orders keep their own waiter.

## 3. Rules: floor now

One state per active table, worked out at every read, never stored. The first that fits:

| State | When |
|---|---|
| `ORDER` "Order chal raha hai" | a dine-in order of the OPEN business day on this table, not cancelled, and kitchen not DONE or not paid (same rule as `stillOpen` of the Dine-in list). Guests = sum of covers, minutes = from the oldest order |
| `SEATED` "Mehman baithay hain" | a seated booking on it (4), no order yet |
| `HELD` "Booking 8:00 PM" | a booking holds it and starts within **60 minutes (DEFAULT)** |
| `FREE` "Khali" | else |

- **F-1 DEFAULT** Walk-in on a HELD or SEATED table: the floor warns with the booking's time and name, "Phir bhi order kholein" goes on. Never blocked. The Counter's own table list does not warn.
- **F-2** The next booking of today is also shown on an ORDER table, so staff see it coming.
- **F-3** Tap on FREE opens the Counter with the table; on ORDER shows order number, minutes, guests and a link to the Counter.

## 4. Rules: bookings

- **B-1 OWNER** Cashier, Manager and Owner write, change and cancel.
- **B-2** Fields: day, time, stay (1, 1.5, 2, 3 hours; starts at 1.5), guests 1 to 500, name (1–60), phone, kind (`REGULAR` Aam, `HI_TEA`, `BUFFET`, `EVENT`), request (up to 500, optional), tables (0 to 20). DEFAULT: name and phone required; start in the future and at most 365 days ahead. Fewer seats than guests, or unknown seats: a warning only.
- **B-3** Without tables it is WAITING ("Intezar") and holds nothing; with tables it is BOOKED ("Pakki"). "Intezar mein rakhein" saves without tables.
- **B-4** `customer_id` is set by the server only: the customer with exactly this phone (`phoneOwner`), else null. No customer is created.
- **B-5 Stored moves:**

| From | To |
|---|---|
| WAITING | BOOKED (tables given), SEATED (tables given), CANCELLED, NO_SHOW |
| BOOKED | WAITING (tables taken off), SEATED, CANCELLED, NO_SHOW |
| SEATED | DONE; BOOKED (tapped by mistake, note needed) |
| NO_SHOW | SEATED (late guest, same limits as B-7) |
| DONE, CANCELLED | — |

  NO_SHOW only from the start time on. Cancelling needs a note (DEFAULT).
- **B-6 OWNER, release after 15 minutes.** A BOOKED booking holds its tables while `now < starts_at + 15 min`. After that it is **LAPSED**: a computed state, shown as "Nahi aaye" with "Aa gaye" still offered, and counted in that tile. No background job:
  - *Computed on every read:* LAPSED (also for WAITING, for display). Floor and free tables ignore the holds of a lapsed booking at once.
  - *Stored only when needed:* a save that wants such a table first releases it in the same transaction: `held = false`, `released_at`, version + 1, one history row "Table chhoot gayi" with the person whose save it was. So the constraint of section 5 never blocks a table that is free by the rule.
  - *Late guest:* "Aa gaye" takes the tables again. If somebody has them, `BOOKING_TABLE_TAKEN`; other tables may be given in the same step.
- **B-7 Seating.** DEFAULT: at the earliest 2 hours before the start, at the latest before the planned end. Coming early moves the hold's beginning to now. If an order is running on a table the answer is `BOOKING_TABLE_BUSY`; the screen asks and sends `allow_busy: true`.
- **B-8 Seated and the order.** Nothing is written on the order and no order id on the booking. "Mehman aa gaye, bithayein" saves SEATED, then opens the Counter with the first table and the guests as covers (when 1 to 99). A dine-in order cannot carry a customer (`pos_order_type_fields`), so name and request show as a notice in the Counter and are not saved in the order.
- **B-9 Done.** "Ho gayi" stores DONE and frees the tables for new bookings at once. If nobody presses it, SEATED is shown as DONE (computed) once the planned end has passed and no order is running on its tables. DEFAULT: paying does not end the booking early, because guests who pay first are still eating. An order running past the planned end shows as ORDER on the floor; it does not move the next booking.
- **B-10** Fields change in WAITING and BOOKED. A lapsed booking needs a new future time (which holds its tables again). In SEATED only the tables change. In the final states nothing.
- **B-11** Times are absolute (`timestamptz`), entered and shown in Asia/Karachi. A stay may pass midnight; a booking belongs to the calendar day on which it **starts**, also at 00:30 (DEFAULT). The form shows weekday and date. The business day plays no part.

## 5. Database: `202612310610_pos_halls_bookings.sql`

Form of tables, composite FKs, texts, `*_no_delete` / `*_no_truncate` triggers, `request_key` / `request_hash` and the event pattern: as `202612310600` (9.1), whose contract section 3 is the model. Additive; no existing row is rewritten.

- **`pos_hall`**: exactly like `pos_waiter` (name 1–40, `sort_order`, `active`, name-key unique index, `pos_guard_master_update`).
- **`pos_table`** + `hall_id uuid NULL` (composite FK to `pos_hall`), `seats smallint NULL CHECK (seats BETWEEN 1 AND 99)`. Index `(branch_id, hall_id, sort_order)`. A trigger refuses the switch-off of H-2 (rule in the database, also under concurrency); another refuses it for a hall. A table joins only an active hall.
- **`pos_waiter_hall`**: `waiter_id`, `hall_id`, `active`, `UNIQUE (waiter_id, hall_id)`; switched, not deleted.
- **`menu_audit`**: entity `HALL`, in both checks (type list; no menu version, as TABLE). Widen **relative** to the present text and refuse an unknown shape, as `202612310600` does. Tables and waiters are audited with hall, seats and halls in before / after.
- **`pos_booking`**: `status` (six stored values), `starts_at`, `stay_minutes` (30–720), `ends_at` (= start + stay, set by the guard), `guests`, `guest_name`, `guest_phone` (CHECK of `pos_customer.phone`), `customer_id?`, `kind`, `request?`, `seated_at?`, `released_at?`, `version`, `created_by`, `created_at`, `updated_at`, request key.
- **`pos_booking_table`**: `booking_id`, `pos_table_id`, `position`, `chosen`, `held`, `hold_from`, `hold_until`; `UNIQUE (booking_id, pos_table_id)`; CHECK `held` only with `chosen`, `hold_from < hold_until`. A table taken off stays as a row with `chosen = false`.
- **`pos_booking_event`** (insert-only): `booking_id`, `event_no` = version, `action` (`CREATED`, `CHANGED`, `BOOKED`, `WAITING`, `SEATED`, `DONE`, `CANCELLED`, `NO_SHOW`, `RELEASED`), `note?`, `after_data jsonb` (the whole state with table names), `created_by`, `created_at`.

**No double booking:**

```sql
CREATE TYPE pos_table_moment AS (pos_table_id uuid, at timestamptz);
CREATE TYPE pos_table_hold AS RANGE (subtype = pos_table_moment);
-- on pos_booking_table
CONSTRAINT pos_booking_table_no_double EXCLUDE USING gist (
  pos_table_hold(ROW(pos_table_id, hold_from)::pos_table_moment,
                 ROW(pos_table_id, hold_until)::pos_table_moment) WITH &&) WHERE (held)
```

Moments sort by table, then time, so ranges overlap only for the same table at overlapping times; 8:00–9:30 and 9:30–11:00 fit together. **No extension:** `btree_gist` would do the same, but it is installed once per database in one schema, and our integration tests (and any second schema) each migrate their own schema; it would also be one more thing for install and restore. Tried by the Architect on a throw-away PostgreSQL 16.16, as a runtime role: overlap, adjacency, midnight, release and re-hold right; 40 inserts at once gave 1 saved and 39 × `23P01`; dump and restore clean; 30,000 holds, one insert 3 ms. **PostgreSQL 17 (`backend/compose.yaml`, store PC) was not available: the builder or QA runs it there before the merge**, else BLOCKED.

**Save order** (all booking writes, `withRetriedTransaction`): advisory lock for bookings of the branch → booking row FOR UPDATE → release lapsed holders of the wanted tables → set `held = false` on tables given up → hold the wanted ones → header → events. `23P01` becomes `BOOKING_TABLE_TAKEN`. The lock only gives clean answers and no deadlocks; the constraint is what guarantees the rule. Reads take no lock.

**Guards:** moves of B-5 and `version = OLD.version + 1`; times of B-2 and B-7 by `clock_timestamp()`; `held` goes true only for an active table (read FOR SHARE) of a BOOKED or SEATED booking; `RELEASED` only when really lapsed. Deferred at COMMIT: the event of the present version exists; BOOKED (not released) and SEATED hold exactly their chosen tables, at least one; all other states hold none.

**Indexes:** `pos_booking (branch_id, starts_at, id)`; `(customer_id)` where not null; `pos_booking_table (pos_table_id, hold_until)` where `held`; `pos_waiter_hall (hall_id)`. The floor uses the present indexes `pos_order_open_idx` and `pos_order_unpaid_idx`; no new one on `pos_order`.

**Grants:** SELECT on the new tables. INSERT by columns without the stamped ones. UPDATE: `pos_hall (name, sort_order, active)`; `pos_table (hall_id, seats)` added, INSERT too; `pos_waiter_hall (active)`; `pos_booking` only its changing columns, never `branch_id`, `created_*` or request key; `pos_booking_table (position, chosen, held, hold_from, hold_until)`. Events: INSERT only. No DELETE, no TRUNCATE.

**Down:** locks the tables; refuses if a hall, booking, waiter's hall, a table with hall or seats, a `HALL` audit row, or an override / custom role with the new codes exists; else removes everything, types last. With data, recovery is by restoring a backup.

**Number at the merge:** `0500` (10.1) and `0600` (9.1) must reach main **before** this one; if either is still outside when this slice merges, that later one takes a new number above `0610`, because a lower number than the newest applied is refused by the order check (`--check-order false` is never used). `erp_local` needs the owner's approval.

## 6. Permissions

New group "Tables and bookings", after "POS orders":

| Code | Label | Requires |
|---|---|---|
| `booking.view` | See the hall now and the bookings | `pos.order.view` |
| `booking.manage` | Write, change, seat and cancel bookings | `booking.view` |

Seeded for MANAGER and CASHIER (`ON CONFLICT DO NOTHING`); the Owner has all; STATION never. Halls, tables and waiter's halls use the present `pos.setup`. **Custom roles do not get the new codes by themselves:** the merge report tells the owner to tick them.

Update together: `identity/domain/permissions.ts` (REQUIRES, catalog, `CASHIER_STARTING_CODES`); `frontend/src/test/permissions.ts`; `backend/tests/unit/permissions.test.ts`; ADR-0015 matrix; `npm run db:reference` (DATABASE, PERMISSIONS, ERROR-CODES); the migration lists in `item-`, `uom-brand-pack-`, `pos5-migration-` and `pos6-db-postgres.test.ts`; `mahir-7.1-upgrade` if it steps down from the newest; upgrade note in `backend/README.md`. 9.1 edits the same lists: at the merge keep both.

## 7. API

Branch and person from the AuthContext; bodies strict; another branch's id is 404, inside a body 400 (`BOOKING_TABLE_INVALID`, `HALL_INVALID`). Pages by `sendPage`.

| Route | Needs | Notes |
|---|---|---|
| GET, POST `/api/pos/halls`, PATCH `/:id` | pos.setup | new `SetupKind` `HALL` in `SetupStore`; row + `active_table_count` |
| GET, POST `/api/pos/tables`, PATCH `/:id` | pos.setup | present routes; row + `hall_id, hall_name, seats`; filter `hall_id` (uuid or `none`); both fields optional in bodies |
| POST `/api/pos/tables/bulk` | pos.setup | `{ prefix, from, to, hall_id?, seats? }` → 201 `{ items }` |
| PATCH `/api/pos/tables/bulk` | pos.setup | `{ ids, hall_id?, seats? }` (null clears) → `{ items }`; one audit row per changed table |
| GET `/api/pos/waiters`, PATCH `/:id` | pos.setup | row + `halls: [{ id, name }]`; body may carry `hall_ids` (the full list) |
| GET `/api/pos/start` | as now | each table + `default_waiter_id` (H-5) or null; nothing else changes |
| GET `/api/pos/floor` | booking.view | `{ server_time, counts: { free, tables, order, held, upcoming }, halls, tables }`; table: `id, name, hall_id, seats, state, order: { id, order_number, guests, since } \| null, booking \| null` |
| GET `/api/pos/bookings` | booking.view | `from`, `to` (dates, at most 62 days), `state`; by start time |
| GET `/api/pos/bookings/summary` | booking.view | same dates → `{ guests, bookings, next_at, missed }` |
| GET `/api/pos/bookings/free-tables` | booking.view | `date, time, stay_minutes, booking_id?` → tables with `FREE`, `BOOKED` (cannot be chosen) or `BUSY` (order running, start within 60 minutes: choosable, warned) |
| GET `/api/pos/bookings/:id` | booking.view | row + history |
| POST `/api/pos/bookings` | booking.manage, Idempotency-Key | `{ date, time, stay_minutes, guests, guest_name, guest_phone, kind, request?, table_ids }` → 201 |
| PATCH `/api/pos/bookings/:id` | booking.manage | `expected_version` + changed fields (B-10) |
| POST `/api/pos/bookings/:id/steps` | booking.manage | `{ expected_version, status, note?, table_ids?, allow_busy? }` |

- **Booking row:** `id, state, status, starts_at, ends_at, stay_minutes, guests, guest_name, guest_phone, customer_id, kind, request, tables: [{ id, name, seats }], version, created_at`. `state` = the status, or LAPSED (B-6), or DONE (B-9). The server makes `starts_at` from `date` and `time` in Asia/Karachi.
- **Summary:** `guests` and `bookings` without cancelled, no-show and lapsed; `next_at` = first WAITING or BOOKED not lapsed; `missed` = NO_SHOW + LAPSED + CANCELLED.

| Status | Code |
|---|---|
| 400 | `VALIDATION_ERROR`, `BOOKING_TIME_INVALID`, `BOOKING_NOTE_REQUIRED`, `BOOKING_TABLES_REQUIRED`, `BOOKING_TABLE_INVALID` (unknown or switched off), `HALL_INVALID`, the Idempotency-Key codes |
| 404 | `POS_HALL_NOT_FOUND`, `BOOKING_NOT_FOUND` |
| 409 | `DUPLICATE_HALL_NAME`, `DUPLICATE_TABLE_NAME` (bulk: `names`), `HALL_HAS_TABLES`, `TABLE_HAS_BOOKINGS`, `BOOKING_CHANGED` (with `current`), `BOOKING_STATUS_INVALID`, `BOOKING_TABLE_TAKEN` (tables and times), `BOOKING_TABLE_BUSY`, `BOOKING_TOO_EARLY`, `BOOKING_OVER`, `IDEMPOTENCY_CONFLICT` |

**Backend files:** `pos/domain/booking-schemas.ts`, `pos/application/booking-service.ts` (with repository interface), `pos/persistence/pg-pos-booking-repository.ts`, `pos/persistence/floor-sql.ts`, `pos/api/register-pos-bookings.ts`; extended: `domain/schemas.ts`, `setup-store.ts`, `menu-audit.ts`, `pos-errors.ts`, `register-pos.ts`, the start lists in `pg-pos-order-repository.ts`; wired in `app.ts`, `server.ts`.
**Reuse:** `setupWrite`, `appendMenuAudit`, `sameName`, `mapDuplicates`, `phoneOwner`, `ts`, `nameText`, `freeText`, `optionalNote` / `requiredNote`, `idSchema`, `idempotency.ts`, `fieldOf` / `mapRaisedPrefix` (`platform/pg-errors.ts`), `karachiToday`, `withRetriedTransaction`, `readerFor`, `paging.ts`, `sendPage`.

## 8. Screens

Labels as in the boards (Roman Urdu).

| Route | Menu (POS) | Needs |
|---|---|---|
| `/pos-setup/tables` (present page, extended) | POS setup › Tables | pos.setup |
| `/pos/floor` | Hall abhi (after Counter) | booking.view |
| `/pos/bookings` | Bookings (after Hall abhi) | booking.view |
| `/pos/bookings/new`, `/pos/bookings/:id` (change) | — | booking.manage |

- **Setup:** no second screen. `PosTablesPage` in `PlacesPages.tsx` gets halls card, waiter's halls card, hall filter, columns Hall and Kursiyan, tick boxes for H-4; the new parts live in `setup/HallsTables.tsx`. The other lists on that page stay as they are.
- **New folder** `frontend/src/features/pos/bookings/`: `index.ts`, `api.ts`, `types.ts`, `labels.ts`, `FloorPage.tsx`, `BookingsPage.tsx`, `BookingFormPage.tsx`, `TablePicker.tsx`. Also `routes.ts`, `App.tsx`, `nav-items.ts` (`hiddenForKitchen`, `hiddenForRoles: ['STATION']`), `breadcrumbs.ts`, `messages.ts`.
- **Counter:** `navigate('/pos', { state: { dineIn: { tableId, guests, note } } })`, read once by `PosPage` and cleared; never in the URL (it holds a name). If the Counter then already has an order (one that survived the navigation, or an open Counter), it is **not** touched: a notice says so. Leaving the Counter with an unsent cart loses that cart, as before this slice; a held order stays. Waiter choice in the table's `onChange`. Without `pos.order.create`, seating is saved and the Counter is not opened.
- **Form:** phone first; with `customer.view` the present `/api/pos/customers/lookup` fills the name and the line "Pehle 12 orders"; without it the line is absent. Tables are read again when day, time or stay changes; a taken table on save keeps the form and marks it.
- **Reuse:** Card, Button, Input, Select, SearchField, SummaryTiles, Table, StatusBadge, Modal, FormField, Checkbox, state components, Toast; `NameFormDialog`, `ConfirmSwitchOffDialog`, `OnOffBadge`, `PosSetupScreen`, `usePagedList`, `ChangedElsewhereBar`; from `lib/format` `formatTime`, `formatDate`, `karachiToday`, `addDays`, `minutesSince`. State is always text as well as colour.
- **Live refresh DEFAULT:** no new live topic. Floor and Bookings read again every 30 seconds while visible (time itself changes the states), on return to the window, after each save, and the floor also on `POS_ORDER` rows (`useLiveRows`, `LIVE_REFETCH_DEBOUNCE_MS`). Another person's booking appears within 30 seconds; the database refuses a double one at any time.
- **Beside the boards (DEFAULT, not differences):** Ho gayi, Mansookh, "Wapas" (B-5); note and order number in the table panel; the SEATED state.

## 9. Acceptance

- AC-1 Cashier, Manager, Owner do every booking action; without the code 403 and no menu entry; STATION never; setup only with `pos.setup`.
- AC-2 After the upgrade, old tables have no hall and no seats and work at the Counter as before; `pos_order` rows and order create are unchanged.
- AC-3 Bulk add saves all or none; bulk change and waiter's halls are audited; H-2 refusals hold when booking and switch-off run at once.
- AC-4 Waiter preselection: one waiter fills in, two or none leave it empty, the cashier's own choice stays, "Add items" is unaffected.
- AC-5 Each floor state of section 3 is right at its exact limits (59 / 60 / 61 minutes; 14:59 / 15:00), also for paid-first, cancelled and closed-day orders.
- AC-6 Twenty bookings at once on one table and time: one 201, nineteen `BOOKING_TABLE_TAKEN`, no 500. Two bookings with the same two tables in opposite order: no deadlock error. Back-to-back times fit.
- AC-7 After 15 minutes with **no** write the table is free on floor and free-tables; a new booking takes it and leaves one RELEASED row; the late guest (after the screen has read the new version) gets `BOOKING_TABLE_TAKEN`, or his table when nobody took it. New booking and late guest at once: exactly one wins.
- AC-8 Every move of B-5 works, every other is 409; early and over limits; NO_SHOW → SEATED.
- AC-9 11:00 PM + 3 hours: shown under its start day, blocks 00:30 of the next day on that table.
- AC-10 Two people save the same version: one 200, one 409 with `current`, one event. Same Idempotency-Key: first answer again; other body 409.
- AC-11 As the runtime role: history refuses UPDATE and DELETE; a change without its event, or a BOOKED booking without its hold, fails at COMMIT.
- AC-12 "Bithayein" opens the Counter with table, waiter and covers; an order the Counter still has at that moment (held, or unsent and kept) stays; an unsent cart is lost on leaving the Counter, as before this slice. The order request has no new field.
- AC-13 Nothing of another branch in any list, floor, picker or body id. Name and phone never in a URL or log.
- AC-14 Migration on a throw-away database, **PostgreSQL 16 and 17**: fresh, second run no-op, upgrade with data, grants, Down on empty then Up gives the same schema, Down with data refused, dump and restore.
- AC-15 Orders, bills, payments, shifts and customers rows are the same before and after.
- AC-16 Screens match the four boards on test data (screenshots); usable at phone width and by keyboard.

New tests: `mahir-9.2-bookings-postgres.test.ts`, `mahir-9.2-bookings.test.ts` (unit), `Mahir92HallsBookings.test.tsx`. Time cannot be moved through the API: tests put a booking in the past as the schema owner with triggers off, never by loosening a guard. Old tests while building: permissions (unit, Postgres), reference docs, 7.1, 7.2, the migration lists, 1.4 (Postgres, upgrade, unit), 1.6, 1.7, 3.5, `PlacesPages`, `PosWaiterCovers`, `PosCounter`, `PosHoldDrafts`, `PosOrderLists`, `Sidebar`, `pos2-navigation`. Full suites once, on the merge commit.

## 10. Open questions

None that blocks. To tell the owner at handover: a table shows as held 60 minutes before; a walk-in there is warned, not stopped; the guest's name is not printed on the dine-in order; custom roles need the new ticks.

## 11. Build notes

Backend details that section 7 left open (nothing here changes a rule):

- **Answers.** POST, PATCH, steps, `GET /:id` and `current` of `BOOKING_CHANGED` all give the booking row + `history: [{ event_no, at, by_name, action, note, after }]` (`after` = the state after the step). A repeated Idempotency-Key answers 201 with `idempotent-replay: true` and the booking as it is now.
- **PATCH** takes `date`, `time`, `stay_minutes`, `guests`, `guest_name`, `guest_phone`, `kind`, `request`, `table_ids`. `table_ids` on a WAITING booking makes it BOOKED; `[]` on a BOOKED one makes it WAITING. Nothing changed: 200, same version. A lapsed booking without a new start: `BOOKING_TIME_INVALID`.
- **Steps:** `table_ids` only with BOOKED or SEATED; without it the chosen tables stay. NO_SHOW before the start is `BOOKING_TOO_EARLY`.
- **List:** `from` and `to` are required; `state` is a comma list of the six statuses and `LAPSED`; `limit`, `cursor` as everywhere.
- **Floor:** `halls: [{ id, name }]` (active, in order). `booking` is a booking row: the seated one on SEATED, the holding one on HELD, the next one of today (or within 60 minutes) on ORDER, null on FREE. `order.guests` is null when no order of the table has covers. `counts.upcoming` = bookings of today, WAITING or BOOKED, not lapsed. SEATED tables are in `counts.tables` only.
- **Free tables:** `{ tables: [{ id, name, hall_id, hall_name, seats, state, booking }] }`; `booking: { starts_at, ends_at } | null` = the first one in the way, only on `BOOKED`. The running order of a seated booking does not make its own tables `BUSY`.
- **Error details:** `BOOKING_TABLE_TAKEN`: `tables: [{ id, name, starts_at, ends_at }]`; `BOOKING_TABLE_BUSY`: `tables: [{ id, name }]`; `BOOKING_TABLE_INVALID`: `table_ids`; `BOOKING_STATUS_INVALID`: `state`; `HALL_HAS_TABLES`: `tables` (names); `TABLE_HAS_BOOKINGS`: `bookings: [{ id, starts_at }]`; bulk `DUPLICATE_TABLE_NAME`: `names`.
- **Setup:** a table goes, or is switched on again, only in an active hall (`HALL_INVALID`). An unknown id in the bulk change is 400 `BOOKING_TABLE_INVALID`; switched-off tables may be changed there.
- **Save order** in the database: the header is written before the tables, because the guard of a hold reads the status. `released_at` is kept only while BOOKED. `after_data` is written by the database; at COMMIT it must equal the state (table names aside: a table may be renamed in between).
- **Order of tables** everywhere (floor, free tables, Counter, setup list and its pages): the hall's order, the hall's name, tables without a hall last, then the table's order, name, id (`TABLE_ORDER` in `floor-sql.ts`). Without halls it is the order of before.
- **Known point, unsent cart:** going from the Counter to Hall abhi or Bookings loses a cart that is neither sent nor held, as leaving the Counter always did. "Hold order" keeps it. Not changed in this slice.
- **Phone in a URL (Master's decision):** AC-13 holds for the new routes. The booking form uses the present `/api/pos/customers/lookup?q=`, exactly as the Counter does today; changing that shared read is not part of this slice.

## 12. Review record (2026-12-25)

One independent combined QA + Security reviewer (same AI provider as the builders). 6112113d: **FAIL** (tables ignored the hall order when all halls are shown) → fixed; 7e5ec195: **FAIL** (one new test was unsteady) → fixed; **fb4654e3: PASS**, no BLOCKER or MAJOR open. Order create, bill, payment and shift behaviour unchanged.

- Typecheck, lint, build of both parts; backend unit 1632/1632 and frontend 2290/2292 on 6112113d (the 2 passed alone); after the fixes: 9.2 integration 33/33 repeatedly on PostgreSQL 16 (on 17.12 32/33, the one failure being that unsteady test, corrected afterwards; not run again on 17), frontend `features/pos` 879/879, setup and order-list integration files, migration up / down.
- 62 POS, identity and migration integration files on 6112113d: 699 passed, 4 failed under load and passed alone. **The full integration suite was not run:** by the owner's word (2026-12-25 00:46) the Master runs the full suites at the merge.
- Known, not new: leaving the Counter loses an unsent cart (as before this slice).
- Not checked: Kitchen role through the live API, keyboard-only use, dark mode.
