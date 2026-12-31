# Fix: a lost database connection ended the whole API

Owner's order of 2026-12-30: own branch (`fix/lost-database-connection`), two separate reviewers. Shared engineering scope; no business rule, migration, screen or dependency.

## Defect

`pg` reports a lost connection (database restart, `pg_terminate_backend`) as an `'error'` event. An `'error'` event nobody listens to ends the Node process, POS included. Nobody listened:

- in `server.ts`, for connections idle in the pool;
- in `inTransaction`, `withTransaction` and the two transactions of the push sender, while a connection was in use;
- in the notification worker and the LISTEN connection, only between `connect` and the listener attached after `await`: the server's last message can come in the same packet as "ready".

The push sender also gave a connection back as healthy when its ROLLBACK had failed.

## Fix

- `platform/db/held-client.ts`, `holdClient(pool, onLost?)`: takes a connection, listens from the callback of `connect` until it is given back, and gives a lost one back with its error, so the pool drops it. All five places in `backend/src` that take a connection use it; no other `connect()` of a pool is left there.
- `server.ts`: the pool has an `'error'` listener. It logs `DATABASE_CONNECTION_LOST` with the error code only.
- `PgChannelListener`: a loss right after the last LISTEN is seen; a connection opened while the listener is being stopped is given back; no listener stays on a connection given back.

Unchanged: the caller still gets the error; a lost connection is not a reason to run the work again (only 40P01 and 40001 are). When the answer to COMMIT is lost, the caller gets an error although the work may be saved; a POS write repeated with the same Idempotency-Key finds the stored answer.

`inTransaction` keeps its signature. It also accepts a wrapper whose `connect` only answers with a promise, because `postDay` of Mahir 10.3 passes one. After both are on main, that wrapper can go: `inTransaction(this.pool, ...)` is enough.

## Tests

- `tests/unit/lost-connection.test.ts`: a small server speaking the PostgreSQL protocol loses the connection at an exact moment (same packet as "ready", in and right after BEGIN, a statement, ROLLBACK, COMMIT, LISTEN), for every runner, both workers and the listener; no listener is left after 200 transactions.
- `tests/integration/lost-connection-postgres.test.ts`: 300 connections ended at random per runner, nothing half written, no success without its rows; the built `server.ts` survives the loss of all its connections, 10 s of repeated losses under load, and two restarts (fast, immediate) of a PostgreSQL cluster of the test's own, after which requests, listener, event worker and push worker work again.
- The restart test needs `initdb` and `pg_ctl` (`PG_BIN_DIR`, default `/usr/lib/postgresql/16/bin`). Without them it is reported as skipped, which is not a pass.
- Four older unit tests and `dash-1-dashboard-postgres.test.ts`: their stand-in client got `on` and `off`; no assertion changed. The server start of `server-shutdown-postgres.test.ts` moved to `helpers/spawned-server.ts`.

## Not covered

- A connection that dies silently (cable pulled, no packet): the statement waits for the operating system's timeout, as before. There is no connect or statement timeout in the pool.
- After a long outage the LISTEN connection comes back within 30 s (its existing back-off); polling covers the gap.
- An API started while the database is down is not changed.
- Command-line scripts (`backend/scripts`) have no pool listener: a loss while idle ends the script with an error, which is visible and correct for them.
- Found, not changed (same on main, no database loss needed): SIGTERM while requests are in flight, whose clients then keep the connection open without a new request, waits the full 10 s and exits with code 1 instead of 0.
