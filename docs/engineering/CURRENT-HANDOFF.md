# Current Handoff — Phase P1a live notifications (+ notifications design rev 3) — fast-forwarded to main 9bc25aa, NOT pushed

Date: 2026-12-09. Branch `feat/notifications-p1a` (from `feat/notifications-design` 21f188d = main d61ad34 + design rev 3; merged with main f045661). Authority: owner decisions Q-042, Q-044 ([ADR-0020](../decisions/ADR-0020-plan-v2-platform-modules-purchaser-app.md), design docs/engineering/phase-p1-notifications-design.md §15 / §15.1); ADR-0021 latency target. Merge under AGENTS.md "Standing merge authority" (no governance file; no new dependency; additive migration `202612100010_platform_notifications`, not run on any real database).

## What

- Transactional outbox for the six first events (demand line needs approval, demand ready to send, stock first below zero, excess receipt, transfer arriving at a kitchen, count submitted); worker in the API process (SKIP LOCKED, own node, partial index); recipients from permissions + Kitchen scope + branch at send time, actor excluded; no balances or count figures in any payload.
- SSE stream over fetch with Bearer (no session touch on open, permission re-check every 60 s, catch-up from last id limited to the caller's rows, never compressed); bell with counts (also loaded by a normal request), notification centre, in-app Approve / Reject through the normal API; S2 `ALREADY_DECIDED` body lists who decided.
- Hooks: Q-047 transfer cancel; the "needs approval" switch locks affected demands first (one query, 1 s lock waits, `ITEM_BUSY` after three tries).
- Ordered shutdown on SIGTERM / SIGINT (streams, worker, listener, pool; 10 s hard exit).
- Contract: docs/engineering/notifications-p1a-contract.md. **Upgrade:** re-run `runtime-grants.sql`; signal the server process itself, not an `npx` wrapper.
- Measured: save → open stream 10–110 ms (target < 1 s); switch with 50 open demands 108–167 ms.

## Verification

Backend unit 883, integration 349 (incl. server shutdown); frontend 808; backup tests 64 / 0; reference docs up to date; upgrade from main f045661 with demo data, Down / Up verified.

## Independent review

- Security: design rev 3 **PASS**; P1a PASS WITH NOTES on 2ed51ab (stream open touched the session; double auth lookup) → fixed, **PASS** on 41f3253 and 9bc25aa (shutdown cannot half-commit).
- QA: PASS WITH NOTES on 2ed51ab (switch slow with many demands, bell empty without stream, worker index) → fixed; FAIL on 41f3253 (API hung on SIGTERM) → fixed, **PASS** on 9bc25aa (16 live shutdown runs, no lost or duplicate notifications).

## Next recommended action

1. Record the ADR-0014 update (approval-phone session, design §16), then P1b (phone push, lock-screen approve) — real phones need P3 HTTPS.
2. Speed batch 2 (transfers, receipts, demands, code splitting, live data-change events over this stream).
3. Owner runs `Claude outputs/ITP-upgrade-erp_local.ps1` when ready.

---

## Previous handoff — ADR-0021 speed first + speed batch 1 — fast-forwarded to main d61c48f, NOT pushed

Date: 2026-12-09. Branch `perf/batch-1` (from `docs/speed-principles` = main 2edabfa + ADR-0021 + performance audit; merged with main d61ad34). Authority: owner instruction "speed first" ([ADR-0021](../decisions/ADR-0021-speed-first.md), Q-045). Merge under AGENTS.md "Standing merge authority" (no governance file; no new dependency; additive migration `202612090060_perf_list_indexes` — indexes only, not run on any real database).

## What

- ADR-0021 rules and targets; docs/engineering/performance-audit-2026-12.md (before / after numbers); contract docs/engineering/perf-batch-1-contract.md.
- Stock Ledger movements paged by `ledger_seq` cursor (`X-Next-Cursor`, server filters, Load more); balances and minus-stock queries rewritten; six indexes.
- Purchases, POs, pack variants: display fields, optional paging and server search (no `limit` = full list as before).
- Row-level updates after saves (purchases, pack variants, brands, units, suppliers, locations, ledger balances with `balance_after` from the save transaction); Load more de-duplicates.
- ETag / 304 on master lists (`private, no-cache`); gzip / brotli with node:zlib for bodies ≥ 1 KB, never `text/event-stream` or `/api/auth/`.
- Measured: movements 13.2 MB / 87 s on a slowed phone → 5.3 KB / 0.7 s; every endpoint p95 < 200 ms at 50k–100k ledger rows; saves p95 ≤ 128 ms.
- **Deploy backend and frontend together** (movements now page by default).

## Verification

Backend unit 863, integration 308; frontend 776; backup tests 64 / 0; reference docs up to date; upgrade from main d61ad34 with demo data, Down / Up verified; 21 endpoints backward compatible (old and new API on one database).

## Independent review

- QA **PASS WITH NOTES** on bbf699d (duplicate row on Load more, balance after save, search tests, sort) → fixed in d61c48f, re-checked **PASS**.
- Security **PASS WITH NOTES** on bbf699d (forged cursor 500, pack-variant cursor branch, no compression on auth) → fixed, re-checked **PASS** (`balance_after` only with `stock.view`).

## Next recommended action

1. Notifications P1a (`feat/notifications-p1a`, in progress) — merge main first.
2. Speed batch 2 (transfers, receipts, demands, code splitting, frontend master-data cache) — now unblocked.
3. Record the ADR-0014 update for approval-phone sessions (design §16) before P1b.

---

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
