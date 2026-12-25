# Mahir 7.4 — Identity follow-ups, part 1: no deadlocks between sign-in changes: contract

Module: Identity. Source: review notes of 7.1 and 7.3 (Project brief of Phase 7, "Follow-ups"); owner 2026-12-24: "do the fixes". Backend only. No table, no migration, no grant, no new permission code, no API or screen change, no change to who may do what. It touches the approver's password check that releases money actions (AGENTS.md gate 4): **two separate reviewers**.

## 1. The faults (both proven by running in the reviews, both rare)

Two requests about the same person at the same instant take row locks in opposite order; PostgreSQL ends one with 40P01 and that request answers 500 `INTERNAL_ERROR`. It rolls back fully; no wrong data.

| # | Pair | Seen |
|---|---|---|
| F-1 | `POST /api/auth/logout` of a person against `revoke-sessions`, `reset-password` (and by reading: edit, single `sessions/:id/revoke`) of the same person | older than 7.1 |
| F-2 | The approver's password check (`AuthService`, source `counter-approval`, e.g. a supplier payment approved at the counter) against `reset-password` or `revoke-sessions` of the person who enters it | since 7.1's lock order: 5 of 160 forced rounds, 0 before |

## 2. What is built

1. First reproduce each pair on real PostgreSQL with a parallel test that fails on today's code (many rounds; assert no 5xx and no 40P01 in the server's errors).
2. Fix by **one lock order**, the one already written in `user-service.ts`: active Owners (`lockActiveOwnerIds`), then `app_user` of the person, then `custom_role`, then `user_session`. A path that inserts an audit row naming a user takes that user's row in this order before it locks anything later in it. Logout learns the person from an unlocked read, locks in order, then checks the session again under the lock.
3. Only where an order cannot be given (state it and why), a bounded retry of the whole transaction on 40P01 / 40001, as `notifications/persistence/pg-notification-repository.ts` does: at most 3 attempts, nothing outside the database done inside the retried work (no password hashing, no event, no audit outside the transaction), every attempt re-reads what it decides on.
4. Search every `transaction(` of `backend/src/identity` for the same shape and list each in the report: in order / fixed / left, with the reason. Other modules are not changed; a pair that needs another module is reported.

## 3. Must not change

Answers, status codes, audit rows (events, details, count: exactly one per action, also after a retry), lockout counting of wrong passwords, session ending rules, timing-safe behaviour of the password checks (same work for unknown user / wrong password), speed of login, refresh and the session check (no new lock on the refresh or session-check path).

## 4. Acceptance criteria

1. F-1 and F-2: 0 failures in at least 200 parallel rounds each, on real PostgreSQL, in tests that fail without the fix.
2. The pairs fixed in 7.1 / 7.3 (edit, Allow / Block, reset, sign out one / all, role write, approval phone) still pass their race tests unchanged.
3. Wrong approver password during a reset of the approver or the caller: still refused, counted once, one audit row.
4. Section 3 proven by the existing identity, approval, POS approval, supplier payment and push tests, unchanged. An existing test may be edited only for a changed call order of a test double; list each.
5. No change in `git diff` outside `backend/src/identity`, `backend/tests`, this contract's record section.

## 5. Not in this part

Part 2 (expired logins are never marked ended): needs a new end reason in the database, so a migration and the Architect; it follows after the migrations now waiting (4.4 C, 4.5, 9.1, 10.1) are numbered. Real phone push test. Per-person limits (after the trial).

## 6. Build record (2026-12-24, Backend Engineer; not yet reviewed)

Test file: `backend/tests/integration/mahir-7.4-identity-lock-order-postgres.test.ts`. Run on PostgreSQL 16.16 (the project targets 17).

**Proven cycles (PostgreSQL deadlock reports of the reproduction).**

- F-1: logout holds the `user_session` row (`FOR UPDATE`), then its `LOGOUT` row in `identity_audit` needs `KEY SHARE` on the person's `app_user` row (foreign key). `revoke-sessions`, `reset-password`, a deactivating edit and `sessions/:id/revoke` hold that `app_user` row `FOR UPDATE` and then wait for the session. A refresh that writes the log (reuse, grace) has the same shape.
- F-2: the approver's password check is **not** in the cycle. The Inventory transaction that saves the payment holds `FOR SHARE` on the caller's `app_user` row (`readActor`, `inventory_actor_role`) and then needs `FOR SHARE` on the approving Owner's row (`inventory_actor_role` in the trigger of `supplier_payment_decision`). `reset-password` / `revoke-sessions` of the caller held every active Owner's row (`lockActiveOwnerIds`, added by 7.1) and then waited for the caller's row. An edit of the caller has had this shape since before 7.1.

**Fix, and where it leaves section 2 point 2.** A new lock order cannot remove F-2: Identity cannot order another module's two locks. So:

1. `lockUser` and `lockActiveOwnerIds` take `FOR NO KEY UPDATE` instead of `FOR UPDATE`: as strong against every other change of the row, but a foreign key that names the user no longer waits (F-1, and every audit row naming a user). Logout, refresh and the password checks are unchanged; no path got a new lock.
2. The active Owners' rows are locked only to change an active Owner (the last-Owner rule). `reset-password`, `revoke-sessions`, `sessions/:id/revoke` and Allow / Block lock the person only; an edit reads the person without a lock, locks the Owners first only for an active Owner, and decides again with the Owners locked if the person became one meanwhile (at most two attempts, one audit row). So a change of a person holds no Owner's row while it waits for that person (F-2).
3. A role write locks the people whose approval phones it may end `FOR SHARE` (was `KEY SHARE`), so a reset of such a person still runs before or after it (7.1's pair; forced test with two phones).

No retry on 40P01 was added. The order is: active Owners (only for an Owner's change), the person, `custom_role`, `user_session`.

**Every identity transaction.**

| Transaction | State | Why |
|---|---|---|
| login / quick login (`openSession`), `changePassword` | in order | person, then sessions |
| wrong password (`recordWrongPassword`), approver check (`verifyApprover`) | in order | the person only; the log row naming the caller no longer waits |
| `logout` | fixed (1) | F-1 |
| `refresh` (reuse, grace), `approvalPhone`, approval phone ended at use | fixed (1) | session, then a log row: same shape as F-1; refresh tested, the other two by reading |
| `resetPassword`, `revokeSessions` | fixed (2) | F-2 |
| `revokeSession`, `setUserOverrides` | fixed (2) | same shape as F-2, by reading; their 7.1 race tests pass |
| `update` | fixed (2) for F-2; one older deadlock left | F-2 shape with an edit of the caller, tested; the last-Owner path: see "Left" |
| `create`, `createOwnerAccount`, custom role create | in order | acting Owner `KEY SHARE`, role, insert |
| built-in role write, custom role edit | changed (3) | people with phones `FOR SHARE`, role, sessions |

**Left.**

- An edit of an active Owner still holds every active Owner's row; a write of another module made by one Owner that then locks a second Owner could cross it. Not reproduced; it needs another module or a database function. Other modules were not changed.
- `update`, last-Owner path (Security review; older than this slice and much rarer than on main): a person is promoted to Owner and demoted in the same instant by two edits while that person edits another Owner. The Owners are locked in one statement and the person in a second (`user-service.ts` 260-265, `pg-identity-repository.ts` 148-152), so the two can cross: 40P01. Measured on the candidate: 2 of 200, 0 of 300 and 4 of 600 rounds; on main: 37 of 600. Suggested correction: lock the Owners and the person in one statement ordered by id, or the bounded retry of section 2 point 3.
- Starting an approval phone against a role write or Allow / Block of the same person can answer 500 with P0001 "A session class change records class_changed_at" (both in the same millisecond). QA: 4 of 1,600 rounds on the candidate, 6 of 200 on main; older than this slice, not a deadlock.

**Note on the tests.** With `LOCK_ORDER_WAVES=4` the test "against deactivate of the caller" can fail on "at least one 201" (too few rounds for one payment to be written first); it is stable at the default 25.
