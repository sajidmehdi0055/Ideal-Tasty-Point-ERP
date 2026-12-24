# Mahir 7.3 — Devices and logins of all users: contract

Module: Identity. Source: [7-user-rights.md](../requirements/mahir-parity/7-user-rights.md) (design board 5 `Devices.dc.html`, owner OK 2026-12-22; PKQ-178 Q-4: no login limit, the Owner sees all logins and can sign anyone out). Built on 7.2. Reads existing data and calls the two existing sign-out routes: no table, no migration, no new write, no new permission code, no change to who may end a login. One builder, one combined QA + Security reviewer.

## 1. API

`GET /api/users/sessions`, needs `users.manage` (403 otherwise, 401 without a session). It must not be taken for `/api/users/:id`.

```
{ sessions: [ SessionView + { user: {id, display_name, role, custom_role: {id, name} | null}, current: boolean } ] }
```

- The rows and the `SessionView` fields are exactly those of `GET /api/users/:id/sessions`, for every user (share the query's conditions and `toSessionView`; one query for all). Same reach as `GET /api/users`. Never a token, a hash or an IP address.
- `current` is true only for the login that makes the request.
- Order: people by `display_name`, then `id`; within a person the current login first, then last used, newest first.

Sign out uses what exists: one login = `POST /api/users/:id/sessions/:sessionId/revoke`; everywhere = `POST /api/users/:id/revoke-sessions`. Both unchanged.

## 2. Screen `/admin/devices`

Title "Devices and logins", under Administration in the side menu after Roles & permissions, `users.manage`.

- Table as in the design: Person (name, role name), Device (name or browser, badge Approval phone / Department screen), Signed in, Last used, Notifications (On / Off), Actions. An expired login that still receives alerts keeps the badge of the user dialog.
- Filters: search a person, role (built-in and custom), kind of device (All, Approval phones, Department screens). "n logins, m people" counts what is shown.
- Actions: "Sign out" (this login) and "Sign out everywhere" (all logins of the person), each with a confirm that names the person and the device; everywhere also says how many logins end, read again when the dialog opens. A Department screen's confirm says it must be signed in again on the spot; a cashier's says an open shift stays open.
- The current login shows "This device" and no "Sign out". On the Owner's own other logins only "Sign out" is offered, not "Sign out everywhere" (it would end the login he is using).
- After a sign-out the list is read again. A login that ended meanwhile (404) is not an error. A refresh button; no automatic refresh.
- Loading, empty and error states as on the other Administration screens. At 768 px without page overflow.

## 3. Reuse, no duplicates

`browserOf`, `sessionEndText` and the badges of `DevicesDialog` (share them, the dialog keeps working as it is), `endUserSession`, `revokeUserSessions`, DataTable, role names.

## 4. Not touched

How logins are made, end or are limited; the two sign-out routes and their lock order; the dialog's behaviour; rights; governance files. Known follow-ups stay follow-ups (rare deadlocks of logout and of an approver's password against a sign-out).

## 5. Acceptance criteria

1. For a mixed set (all roles, a custom role, approval phone, Department screen, expired with and without alerts, revoked, a switched-off user) the rows of each person equal `GET /api/users/:id/sessions`. Real PostgreSQL.
2. Manager, Cashier and a Department screen get 403; no token, hash or IP in the answer; `/api/users/:id` still works.
3. `current` is right for two logins of the same Owner.
4. The number of queries does not grow with users or logins.
5. Sign out ends that login only, everywhere ends all of that person; both show in the list and in the security log as today.
6. No way on this screen to end the current login.
7. Filters, counts, confirms, 404 and error cases have component tests; light and dark, 1366 px and 768 px; picture against the design.
8. Existing identity, users, station, approval-phone and 7.1 / 7.2 tests stay green unchanged, except lists of menu items or routes.
