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
