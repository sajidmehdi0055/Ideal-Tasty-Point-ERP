# ADR-0028: Two servers, one writer (restaurant server + VPS)

Date: 2026-12-26
Status: **Direction APPROVED (owner)**; the technical details are the Master's proposal. Becomes part of main after independent review and the owner's merge.
Source: owner in the Claude chat "Sync", 2026-12-25 / 26, Asia/Karachi: the brief of eight parts (2026-12-25); "ye plan theek hai, mujhe pasand aaya" (00:09, translated from Hindi script) to "all writing on the restaurant computer, the VPS only a copy and the door from outside"; the VPS answer below (00:18).
Builds on: ADR-0020 D-02 (local + hosted server), ADR-0021 (speed), ADR-0022 (local server first). Full plan and stages: Project doc `claude/TWO-SERVER-SYNC-PLAN.md`. Proof: [sync-0-proof.md](../engineering/sync-0-proof.md).

## D-01 One writer

- Every business record is written **only on the restaurant server**. The VPS holds a live, read-only copy. This narrows ADR-0020 D-02: for now the home of every record is the restaurant.
- A decision made from outside is passed on to the restaurant server, which decides. The first to arrive counts; the second person gets the existing "already decided" answer with who and when.
- **Accepted by the owner:** while the restaurant's internet is down, a person outside can only look ("last update: n minutes ago"), not change anything. Inside the restaurant everything goes on.
- Rejected: writing on both sides (conflicts in bill numbers, stock and money over 200 tables); VPS only (the restaurant stops without internet).
- Online orders (later) wait in an inbox on the VPS; the restaurant server turns them into orders.

## D-02 How the copy is made

- PostgreSQL logical replication, restaurant to VPS. Not a physical standby: Windows to Linux.
- Migrations insert rows themselves, so they are **never run on a live copy**. A new or rebuilt copy: empty schema from the same migrations, their rows emptied, then a full copy. After every release: restaurant first, then a fresh full copy on the VPS; the old copy stays visible until the counts agree.
- Every table is declared either "copied" or "of this server only" (sessions, push deliveries, live cursors). A check fails for a table that is in neither list. This binds every module that adds a table.
- Sequences are not copied. A restore from the VPS copy sets them, and moves document numbers forward by an owner-only, audited step (today's counter guard refuses a jump).
- Times: `timestamptz`, stamped by the restaurant server; shown in Asia/Karachi.

## D-03 Notifications

The restaurant server sends each phone push itself when it has internet (one sender per notification, notifications design 7.4). The VPS only raises the alarm that the restaurant server is missing.

## D-04 The VPS

- Owner, 2026-12-26 00:18: the friend's VPS is used with **dummy data only** while testing; when testing is complete he buys his own VPS, and real data goes only there.
- Whoever has root on a VPS, or the hosting account behind it, can read the data without the database password.

## Not decided here

Deploying without a separate owner yes per server (AGENTS.md change), retention days (Q-022), HTTPS inside the restaurant (PKQ-85), which PC is the spare, what may be done from outside. Each goes to the owner before its stage.
