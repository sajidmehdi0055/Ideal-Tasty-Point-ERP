# Sync stage 0: proof that the live copy works on our database

Date: 2026-12-26. Branch `feat/sync-0-proof`, from main 9d7c30fd. Decision: [ADR-0028](../decisions/ADR-0028-two-servers-one-writer.md).
Test: `backend/tests/integration/sync-0-proof-postgres.test.ts`. It adds no application code, migration or dependency, and is skipped unless `SYNC_PROOF_REPLICA_URL` is set.

## What ran

Two separate PostgreSQL 17.12 servers on one Linux machine, all 80 migrations (207 tables). The real API made the orders, payments and shift closings, with three cashiers at the same time. Dummy data. During the busy part the connection was cut every 0.7 seconds, and the copy's server was killed (`kill -9`) twice.

| Question | Result |
|---|---|
| Is the first copy complete? | 207 tables equal (row count and checksum), 4.1 s |
| How fast does a paid order arrive? | p95 5 ms after the API's answer, **without internet in between** |
| 600 orders while the line drops 14 times and the copy crashes twice | every table equal; nothing lost, nothing twice |
| Does the copy ever show half a bill? | No, in 177 looks during the work |
| Internet off for 600 orders and 3 shift closings, then on | equal by itself in 1.9 s; 1 230 bills, total 1 728 900.00 on both |
| Change log kept while offline | about 16 KB per order in this run |

## Limits found (the later stages must handle them)

1. Running the migrations on both sides stops the copy (duplicate keys): 25 migration files insert rows.
2. A new table is not copied until the subscription is refreshed, and nothing reports it (seen on PostgreSQL 16 with a publication for all tables).
3. Sequences are not copied.
4. Ordinary triggers and `NOTIFY` do not fire on the copy; an `ENABLE REPLICA TRIGGER` does (seen on PostgreSQL 16). The live stream on the VPS needs one.
5. The no-delete guards also hold on the copy. A repair there needs a replication session.

## Not proven yet

Windows to Linux; a real internet line and the tunnel; killing the **restaurant** server in the middle of work; stock, purchasing, accounts and rider work during the copy; months of data; the application reading from the copy.

## Run it again

```
TEST_DATABASE_URL=<superuser, restaurant server, wal_level=logical>
SYNC_PROOF_REPLICA_URL=<superuser, second server, empty database>
SYNC_PROOF_ORDERS=600
npx vitest run tests/integration/sync-0-proof-postgres.test.ts
```

Test databases only. The test removes its own schema, publication and subscription at the end.
