# Mahir 11.5: Staff record, build contract

New small module **Staff**. Branch `feat/mahir-11.5-staff`, stacked on 11.3. Owner: PKQ-385 to 389. Design (approved): `docs/design/mahir-11.5/` (names are samples). Written and proved by the Architect: migration `202612310900_staff_record.sql`, its grants, the two codes in `permissions.ts`, `tests/integration/mahir-11.5-db-postgres.test.ts`. **Two reviewers** (it switches off riders and logins: rider money and sessions).

## 1. Owner of the data (boundary record; accepted, short form in MODULE-BOUNDARIES.md)

- **Staff** (`backend/src/staff`: domain, application, persistence, api) owns `staff_member`, `staff_position`, `staff_audit` and `/api/staff*`.
- Not part of Identity: a login is not a person, and Identity would have to call POS, which depends on Identity. Staff depends on Identity, POS and Platform; **none of them knows Staff**.
- Staff never writes `app_user`, `user_session`, `pos_rider` or `pos_waiter`, and holds no rule about them. It uses:
  - **POS** repositories as they are: riders and waiters list, `createRider`, `patchRider`, `createSetup` / `updateSetup('WAITER')`. **One addition, POS-owned:** `patchRider(id, patch, auth, { settledOnly: true })` (section 3).
  - **Identity**: the user list, and the switch-off of `UserService.update` on a given transaction (section 3). No second copy of its rules.
- Accepted database reads (backstop only): the foreign keys to `app_user`, `pos_rider`, `pos_waiter`; `staff_actor_role()` and the guard read `app_user`; the check at COMMIT and the audit names read `pos_rider` and `pos_waiter`.
- `acc_entry_line.staff_id` still names a login (10.1), not a staff record.

## 2. Model (migration 0900)

| Table | Content |
|---|---|
| `staff_position` | per branch: name (unique without case), order, active, `created_by` (NULL = one of the eleven starting names). Renamed, closed, opened |
| `staff_member` | name (100), phone (as a rider's; optional), position, department (text, optional), `joined_on` (optional), `left_on` (NULL = at work), note (300), `user_id`, `rider_id`, `waiter_id` (each unique over all records, also of people who left), `version`, request key and hash |
| `staff_audit` | written by a trigger with the row: CREATE, UPDATE, LEFT, BACK, with the names of position, login, rider, waiter as they were. The runtime role can neither read nor write it |

**Department is a word, not a link.** The design shows Counter, Delivery, Dine-in hall and Main store beside Pizza kitchen. `pos_department` holds only kitchen departments, `stock_location` only places with stock, and neither has a counter or a hall as a department. Nothing is computed from it, so a link would only pretend. The field is a pick list with "Aur likhein": active POS departments, the four words of the design, and the words already used. A word already used in another case is saved in the spelling already there. Empty is shown as "Sab".

**The database refuses** (proved as the runtime role): a writer who is not an active Owner or Manager of the branch; a login linked or taken off by a Manager; a department-screen login; a login, rider, waiter or position of another branch; a second record for one of them; a closed position; a date after today, or left before joined; a changed link of someone who left; marking oneself; a Manager marking an Owner; at COMMIT, "left" with the rider or waiter still on; any delete.

## 3. "Kaam chhor diya" is one transaction

`runInSharedTransaction(pool, work, { liveDataBulk: false })` (as the lock-screen Approve): every POS call on the same pool joins it by itself. Identity opens its own transaction today, so: move the body of `UserService.update` into a function that takes an `IdentityTransaction`; the route calls it as now, Staff calls it with `new PgIdentityTransaction(client, pushDeviceSql)`. The permission check (`users.manage`) stays inside it. Proved in the test with the modules' own code: a refusal at the last step leaves record, login, sessions, waiter and audits untouched.

Order (locks, and the live row last): staff row `FOR UPDATE`, check `version`, write `left_on` → login → waiter → outbox event → rider. The shared transaction does not retry by itself: repeat the whole of it on `isRetryableTransactionError`, up to 3 times. A unique violation aborts it: map it **outside** (POS's own mapping reads in the dead transaction).

| | Owner | Manager |
|---|---|---|
| Rider, waiter | off, by POS with its audit and live row | the same |
| Login | off, all sessions ended (`USER_DEACTIVATED`) | untouched; the Owners are notified; red mark in the list |
| Already off | nothing written, the answer says so | the same, no notice |

**Rider with money or orders out.** The brief calls this an existing rule. **It is not:** since POS-4 the Riders screen switches off a rider who still has orders and cash. PKQ-387 told the owner that he settles first, so the rule is new and POS owns it: with `settledOnly`, after the rider's row lock, `out_orders > 0` or `outstanding > 0` → 409 `RIDER_NOT_SETTLED { rider, out_orders, outstanding, debt }`, also when he is already off. The hand-over takes the same lock, so no order slips in between. The Riders screen stays as it is. Old written-off debt (PKQ-70) does not block; dialog and answer name it.

**Back to work:** `left_on` = NULL, linked rider and waiter on; the login stays off and the dialog says where the Owner opens it (Users). All linked entries come on, also one that was off before he left: the dialog names them.

## 4. Permissions

`staff.view`, `staff.manage` (requires view), both in `OWNER_MANAGER_ONLY_CODES`, both for the Manager at the start; the Owner can take them away. Custom roles get neither by themselves. Add both to the frontend's copy of `OWNER_MANAGER_ONLY_CODES`.

- Login link, on or off: also `users.manage`.
- Linking, making or switching a rider: also `pos.rider.manage`; a waiter: `pos.setup`. The Manager has both; if the Owner took one away, that action answers 403 as a whole and the screen hides the choice. "Left" is no way around.
- Rider figures only with `pos.rider.view`.

## 5. API (branch from the session; another branch's id = 404 `STAFF_NOT_FOUND`)

| Route | Notes |
|---|---|
| `GET /api/staff?state=working\|left\|all&position_id&department&search` | whole list, by name. Per person: fields, `version`, `login { id, role_label, active }`, `rider { id, name, active }`, `waiter { … }`, `still_open: ['LOGIN','RIDER','WAITER']` (left, but on: read from the entries themselves, nothing stored). Never a username |
| `GET /api/staff.csv` | the same list and filters, `staff.view` |
| `GET /api/staff/:id` | + the rider's `out_orders`, `outstanding`, `debt`, for the dialogs |
| `GET /api/staff/choices` | open positions, department words, and **entries in no record**: active riders, active waiters, and for the Owner active logins. Its length is the banner |
| `POST /api/staff` | `Idempotency-Key`; fields, `login_id`, `rider`, `waiter`: `null`, an id, or `"NEW"` |
| `PATCH /api/staff/:id` | changed fields + `version`; `left_on` only on someone who left |
| `POST /api/staff/:id/leave` `{ version, left_on }`, `/back` `{ version }` | `{ staff, done: { login, rider, waiter } }`, each `OFF`, `ON`, `ALREADY`, `OWNER_NOTIFIED` or null. Already so: 200, nothing written |
| `GET`, `POST`, `PATCH /api/staff/positions[/:id]` | name, active; `staff_count` = at work |

`"NEW"` makes the rider (name, phone) or waiter (name) in the same transaction. POS's `DUPLICATE_RIDER_NAME` / waiter code passes through with the existing entry, and the screen offers to link that one.

409: `STAFF_CHANGED` (with the record of now), `STAFF_LINK_TAKEN { staff }`, `STAFF_LOOKS_SAME { staff }`, `STAFF_POSITION_CLOSED`, `DUPLICATE_POSITION_NAME`, `STAFF_SELF`, `STAFF_OWNER_RECORD`, `STAFF_LEFT_LINKS`, `RIDER_NOT_SETTLED`; Identity's codes pass through. 403 `STAFF_LOGIN_OWNER_ONLY`. 400: dates, phone, `STAFF_LOGIN_INVALID`. Every `STAFF_*` message of the database maps to the same code.

Call `staff_seed_positions` before the first read of a branch without positions, never on the copy.

## 6. Notice and activity

- Event `staff.left_login_open`, INFO, for `users.manage` holders, entity type `STAFF` (add it to `ENTITY_TYPES`), key `staff-left:<id>:<version>`. Title "Ali Raza chhor gaya, login band karein"; body "Manager ne likha, {date}"; payload staff id, name, who, date; no phone. Link `/admin/staff?open=<id>`. Add the lock-screen text and the allow-list entry.
- Activity section "Users and logins" (so: the Owner). The view has the rows already. The builder adds the field map (`STAFF` CREATE, UPDATE, LEFT, BACK; `STAFF_POSITION` CREATE, UPDATE), both in `ENTITY_CODES.USERS`, and **in the same commit** both to the list of the test "the field map has exactly the actions …": it reads the table's own checks but does not know `staff_audit` until then. Phone: "Phone badla", never the number.

## 7. Screens

1. **Staff** `/admin/staff` (side menu "Users", shown with `staff.view`; a Manager then sees "Users" with this one entry): list, filters, CSV, banner, red mark "Login khula hai" with "Login band karein" for the Owner (the existing `PATCH /api/users/:id`).
2. **Banner → "Dekhein"**: entries one by one, each with "Naya banda" (form filled in) and "Mojood bande se jorein" (choose the person). The second is not on the board; without it a cashier who is also a waiter becomes two people.
3. **Form**, as designed; the Manager reads the login as text. When the rider's or waiter's own name or phone differs, it stands beside the link: "Riders ki list mein: Babar, 0300-…".
4. **Dialogs** "Kaam chhor diya" (3 forms of the board) and "Wapas kaam par".
5. **Positions** `/admin/staff/positions`; also "Staff" and "Positions" in All settings → Users and security.

Live copy: all of it readable, buttons off as everywhere.

## 8. Edge cases

| Case | Answer |
|---|---|
| Owner or Manager marks himself | refused; another Owner (or, for a Manager, the Owner or another Manager) does it |
| The last Owner | cannot be reached: the one who marks is another active Owner. Two Owners marking each other at once: Identity's lock lets the first through, the second gets its last-Owner code |
| Manager marks another Manager | allowed; the login waits for the Owner |
| Name or phone differs from the rider's, waiter's or login's | the staff record is right about the person; the other entry is right for its own slips and screens. Copied once, when an entry is made or taken in; never silently after that |
| Rider or login switched on again elsewhere after he left | allowed, as today; the red mark comes back |
| Rider or login switched off elsewhere while at work | the list says "band"; he has not left |
| Same person twice | the same phone digits (0092 / +92 = 0), or the same name: 409 `STAFF_LOOKS_SAME` with the people, `confirm_same: true` saves it (two brothers, one phone). If the match has left, the screen offers "Wapas kaam par". One advisory lock per branch around the check and the insert |
| Dates | today or earlier; left ≥ joined. Marking someone for next week is out: it takes effect when pressed, whatever date is typed |
| Two people at once | `version`: the second gets `STAFF_CHANGED`. Pressed twice: `Idempotency-Key`, or "already" |
| Department screens (STATION) | never a person: not offered, refused |
| Kitchen and Owner logins | not in the banner (a kitchen login is often shared); the Owner can link one in the form |
| Login turned into a department screen after linking | the link stays; the dialog shows its role; the Owner takes it off |
| Rider with a planned order (1.11) | does not block; the hand-over asks for another rider, as today |
| Closed position | its people keep it; it cannot be chosen |
| Manager marks him left, then back, before the Owner acts | the notice stays as read history; the list has no mark |

## 9. Tests and acceptance

New tests through the API: each row of section 8; rights of all roles and a custom role; each `done` value; rider with an order out, with change only, with old debt only; hand-over and "left" at the same moment; login off = 401 at once and its phone alerts end; Manager without `pos.rider.manage`; `"NEW"` with a taken name leaves nothing behind; one notice, to Owners only; no phone or username where section 5 and 6 say so; copy read only. Old tests that must pass unchanged: identity, users, riders, waiters, 9.3, 7.x, 11.1 (but for the list above).

1. A cook with no link is added, changed, left and back. 2. Owner marks a cashier: he is out on every device within seconds. 3. Manager marks him: the login works on, the Owner has the notice, the mark goes when the login is off. 4. Babar with 2 orders and Rs 2,645: nothing changes, the answer names both. 5. After settling, one press switches off rider and waiter. 6. Old bills, shifts, slips and reports show his name as before. 7. Each entry is offered until it is in a record, then never again. 8. A Cashier sees nothing of it. 9. Users, Riders and Waiters screens work as before. 10. Screens match the boards.

## 10. Migration proof (PostgreSQL 16)

Fresh; second run a no-op; Up over real rows of 0870 with every activity row equal; Down gives the schema of 0870 again (dump compared) and refuses with a staff row, a changed position, a notification or an extra holder of a code; Up again; backup and restore with equal rows. The staff part is **appended to `activity_log` as it stands**, and the Down cuts off exactly that part, so 0830 (10.4b) may change the view without either losing the other's work. 0830 must be in before 0900 runs on a database that stays.

## 11. Out of scope, open points

Out: salary, attendance, CNIC, address, picture, a second period of work as its own row (the audit keeps the dates), permissions from a position, making a login here, changes to the Riders screen.

Open, with the default taken:

1. New module Staff: the Master accepts the record of section 1.
2. Riders screen still switches off a rider with money out; only "Kaam chhor diya" insists on settling.
3. Old written-off debt does not stop anyone from leaving.
4. Phone and joining date are **optional** (decided by the Master, 2026-12-31): a cleaner may have no phone, and for someone who has been here for years the date is often unknown. Empty is shown as "—". A rider made here still needs a phone by the rider's own rule; the field says so.
5. Manager may take the CSV with phone numbers.

## 12. As built (2026-12-31)

Everything above is built as written, with these points decided while building:

- **Module accepted** by the Master with the defaults of section 11; phone and joining date optional (point 4). `left_on` got its own lower limit (1950), because a missing joining date no longer gives one.
- **Phone in the activity:** the log hides every phone on both sides alike, so a change could not be told. The audit trigger adds `phone_changed: true` to the new row; the field map says "Phone: Badla gaya".
- **Identity:** `UserService.updateIn(tx, …)` is the old body of `update`; `update` runs it in Identity's own transaction as before. When it answers "decided from an overtaken read", Staff runs its whole transaction again with the Owners locked first.
- **Repeats:** besides deadlocks, the transaction is run again after a lost race on a link, a request key or a new rider's or waiter's name; the second run sees the other row and gives the clean 409.
- **Answers added:** 400 `STAFF_DATE_FUTURE` and `STAFF_DATE_ORDER`; 404 `STAFF_POSITION_NOT_FOUND`; 409 `STAFF_LEFT_STILL_ON` (rider or waiter switched on in the same moment). `login`, `rider` and `waiter` carry `name` (the person's name of a login, never the username). `GET /api/staff/:id` gives the rider's own phone with the figures, only with `pos.rider.view`. An entry left out of `done` on a repeated press is null.
- **Request log:** the two routes with a search write their request line without the query (a phone typed into the search would stand in the address); all other staff routes log as everywhere. The CSV also writes `STAFF_EXPORTED`: who, filters, rows, that there was a search but not its text.
- **Choices:** `other_logins` holds the kitchen and Owner logins, for the form only; `entries` (the banner) leaves out what the caller may not link, and is empty without `staff.manage`.
- **"NEW" rider without a phone:** 400 at the field `phone`. Linking an existing rider asks nothing: he has his own phone.
- **Last Owner:** Identity counts the active Owners of all branches; unchanged.
- **After the review (2026-12-31):**
  - A rider with orders or money out is not unlinked or replaced on the record either: the same 409 `RIDER_NOT_SETTLED`, asked of POS with `patchRider(id, {}, …, { settledOnly: true })`.
  - Changing the leaving date follows the rule of left / back: not one's own, and an Owner's only by an Owner (service and database).
  - Database: only the seeding function writes a position without a creator; a change that does not name `updated_by` is refused (`STAFF_ACTOR`), so none is audited under the person before; a note takes no control characters.
  - `state=working`, the first view, also shows on top who left while his login is still open.
  - `closed_positions` in the choices: closed, but somebody has it; for the filter, "Driver (band)".
  - `GET /api/staff/:id` tells `open_shift` (read through POS's shift list, only with a linked login and `pos.shift.manage`). The dialog warns "Is ki shift khuli hai, pehle band karwayein."; it stops nothing.
- **Form** is a page: `/admin/staff/new` (`?from=RIDER:<id>` from the banner) and `/admin/staff/:id`; `/admin/staff?open=<id>` of the notice goes there. The breadcrumb says "Edit staff", the name stands above the form. Dates are shown as on every screen ("01 Mar 2025"). Below 768 px the list is cards.
- **Live copy:** reads equal to the restaurant's (sync-3), no starting positions written there, every change refused, the buttons off.

Still for the Master at the merge: the record of section 1 into MODULE-BOUNDARIES.md.

**Main 48bb4ee8 (fourth joint merge) taken in, 2026-12-31.** 0900 adds its part to main's `activity_log` as it stands (without `PAYMENT_PART`) and the Down gives main's schema back; proved from main's 0820. Bulk deliver and bulk payment (UI Counter 6) use the existing requests: a ticked bill's receipt leaves the other bills and the change on the rider, so he is still refused until all is settled (tested). 125 permission codes, 112 grantable.

**Renumbered, 2027-01-01 (owner):** the migration was 202612310840 until the fifth joint merge; it is 202612310900_staff_record, so that it runs after main's 0830 to 0870. The text did not change. A database that ran it as 0840 must be rebuilt (only test copies of this branch).

**Main 56b27e13 (fifth joint merge) taken in, 2027-01-01.**
- 0900 adds its part to `activity_log` as main leaves it after 0870, and the Down gives main's schema and rows back. No Down goes further than 0870 in our tests: 0850 and 0860 refuse once a chart of accounts or an approved wastage exists.
- "Due" (UI Counter 7): a hand-over that ended as `DUE` is no longer with the rider, so it does not stop him from leaving; his other orders and the change still do. Taking the order out of Due does not give it back to him. No code changed: POS counts only hand-overs that are `OUT`.
- A waiter with open or Due orders may leave, as he may be switched off on the Waiters screen; the orders keep his name.
