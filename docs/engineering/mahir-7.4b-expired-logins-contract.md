# Mahir 7.4 part 2 — Expired logins are marked ended: contract

Module: Identity. Source: follow-up of 7.3; [7.4 part 1](mahir-7.4-identity-lock-order-contract.md) section 5. Built on part 1, merged only after it. No new screen, route, permission, grant, dependency or timer. Who may do what, how long a login lasts and when it is refused do not change.

## 1. What is built

**When:** at a successful login (password or quick login), in the existing `openSession` transaction, after `lockUser` and before `insertSession`, for **that person's** logins only. Not on a failed login, refresh, session check or list.

**Which rows:** `revoked_at IS NULL` AND (`idle_expires_at <= now` OR `absolute_expires_at <= now`) AND no active push subscription bound to the login. `now` is the login's own clock value (the same test the list uses). Set `revoked_at = now`, `revoked_reason = 'EXPIRED'`; nothing else changes, so the expiry times stay as the record of when it ran out.

- An expired login that still receives alerts stays open (it is listed today and the Owner can end it). It is marked at a later login once its device is off.
- Devices are read through the existing port (`devices.devicesOf`); no identity SQL on `push_subscription`. No device is disabled. Keep `DEVICE_REASON` free of a meaningless `EXPIRED` entry (narrow its key type).
- No `identity_audit` row: nobody did anything, and the session row is the history. Existing audit rows stay exactly as they are.
- No `identityChanged` call: nothing anyone can see or use changes, and no new lock is taken.
- Department screen logins never expire (`infinity`), so they are never matched.

**Lock order:** person (`app_user`, already held), then their `user_session` rows, which is part 1's order. The log rows written by logout / refresh do not wait on that person lock (`FOR NO KEY UPDATE`). No new cycle. A refresh or session check racing the mark is safe: both refuse or skip an expired or ended row.

## 2. Migration `202612310670_identity_session_expired_reason` (number final at merge)

- Up: replace `user_session_revoked_reason_check` with the nine current reasons (see 202612130010) plus `'EXPIRED'`. Re-check the list against main at merge, so no other branch's reason is dropped.
- Down: refuse, changing nothing, if any row has `revoked_reason = 'EXPIRED'`; else restore the nine-value check. Lock `user_session` before the check.
- No data statement, no new column or index (`user_session_user_idx` serves the query), no change to the guard trigger or `runtime-grants.sql` (`revoked_at`, `revoked_reason` are already updatable).
- Code: add `'EXPIRED'` to `RevokeReason`; one repository method (and its in-memory test double).

## 3. Old rows on first run

**No backfill.** Old expired rows are marked at that person's next login by the same rule. This avoids a bulk rewrite of history and a second copy of the rule in SQL. A person who never logs in again keeps a few unmarked rows: hidden from the screens as today, and they no longer grow. A backfill would be a separate owner-approved data change.

## 4. What changes on screen

Nothing. "Devices and logins" and the Devices dialog already hide the rows that get marked, and keep showing expired logins with alerts. Only differences, not visible on screen:

- `sessions_revoked` in the log of a later sign-out-all, reset or deactivate no longer counts long-expired logins.
- "Sign out" of a marked login (stale list or direct call) answers 404, which the screen already does not treat as an error.

## 5. Acceptance criteria (real PostgreSQL)

1. After a login, each of the person's idle-expired and absolute-expired logins without an active device has `EXPIRED`; live ones, expired ones with alerts, already ended ones (reason unchanged) and other people's are untouched. A lapsed approval phone without a device is covered; a Department screen login is not marked.
2. Turn the device off, log in again: that login is now `EXPIRED`.
3. Both lists (`/api/users/sessions`, `/api/users/:id/sessions`) return the same rows before and after the person logs in, apart from the new login.
4. The new login itself succeeds as before: same answer, same audit rows. A wrong password marks nothing. A failure of the login transaction leaves nothing marked.
5. A marked login's refresh and access token are refused with the same answer as before; no reuse alarm, no row added. No row is deleted.
6. Parallel rounds (two logins of one person; login against logout, refresh, sign-out-all of the same person): no 40P01, no 5xx.
7. Migration on a disposable database: fresh run; re-run is a no-op; upgrade from the previous migration with expired rows present leaves them unchanged; down works without `EXPIRED` rows and refuses with one; runtime role can mark.

## 6. Must pass unchanged, and review

Existing identity, quick-login, users API, 7.1 (with upgrade), 7.2, 7.3, 7.4 part 1, push P1b, POS station and approvals, 1.8 discount popup tests; then the full backend and frontend suites. Allowed edits: the in-memory repository double, and lists of migrations or revoke reasons; list each.

**Review:** one combined QA + Security reviewer is enough (AGENTS.md gate 4): no money, stock, permission or approval control changes; the password checks and the refusal rules are untouched. If the build touches `verifyApprover`, a refusal check or approval-phone rules, use two.

## 7. Question for the owner (not blocking)

Should an expired login also appear as a line in the security log? **Safe default: no.**
