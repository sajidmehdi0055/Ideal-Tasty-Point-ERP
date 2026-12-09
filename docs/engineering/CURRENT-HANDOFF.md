# Current Handoff — live data events design (ADR-0021 D-02) + ADR-0014 approval-phone session update — fast-forwarded to main 472a480, NOT pushed

Date: 2026-12-09. Branch `docs/live-data-events` (from main 145db6a). Docs only. Authority: owner instruction "speed first" (ADR-0021, Q-045) and owner answer Q-044 (approval-phone session). Merge under AGENTS.md "Standing merge authority" (no governance file; no code, no dependency, no migration).

## What

- `docs/engineering/live-data-events-design.md`: data-change events over the P1a SSE stream (`data_change` table, one row per record, per-branch commit-order sequence, per-record version, send-time filtering by permission / branch / Kitchen scope / `stock.view`, counts never carry quantities); `identity_changed` closes streams within 1 s on end session / logout / revoke-all / password change or reset / lock; slices L1 (transfers, demands, identity events) and L2 (counts, minus stock, ledger) after speed batch 2.
- `docs/decisions/ADR-0014-identity-login-sessions.md`: approval-phone session update (Owner / Manager + push subscription with screen-lock acknowledgement; 12 h idle, 7 days absolute; fallback; Owner can end one session).

## Independent review

Security design review PASS WITH NOTES on 009d330 (5 notes) → fixed in 472a480, re-review **PASS**. No QA run (documents only).

## Next recommended action

1. Speed batch 2 (`perf/batch-2`, in progress) → review → merge; then L1.
2. P1b (phone push, lock-screen approve) per the notifications design and the ADR-0014 update; real phones need P3 HTTPS.

---

## Previous handoff — Phase P1a live notifications (+ notifications design rev 3) — fast-forwarded to main 9bc25aa, NOT pushed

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

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
