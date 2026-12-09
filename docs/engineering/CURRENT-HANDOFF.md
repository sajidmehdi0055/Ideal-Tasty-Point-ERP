# Current Handoff — speed batch 2 + P1a notification deadlock fix — fast-forwarded to main b30f0a8, NOT pushed

Date: 2026-12-10. Branch `perf/batch-2` (from main 145db6a, merged with main 3af96ca). Authority: owner instruction "speed first" (ADR-0021, Q-045). Merge under AGENTS.md "Standing merge authority" (no governance file; no new dependency; additive migration `202612100020_perf_batch2_indexes_demand_progress` — four indexes and a per-line rewrite of the demand progress view, verified row-for-row; not run on any real database).

## What

- Receipts, transfers, demands: server filters, search, paging, display fields, summary headers (`X-…-Summary`, all non-ASCII escaped so Urdu names work); backward compatible without the new parameters; `waiting_approval=true` / `can_send=true` return only open demands.
- Route code splitting (first screen ≈ 133 KB gzip, was 242 KB), vendor chunk, hover preload; stale-chunk handling after a deploy (one reload, then "The app was updated — Reload").
- Session master-data cache with ETag (cleared on logout / failed refresh; Item Master drops its copy on 401 / 403); row updates after transfer send / receive / cancel, receipts, Item Master; memoised balance table.
- **P1a fix (MAJOR, was on main):** notification lock order cursor → notification → action insert everywhere (deadlock with the worker lost "from notification" audit rows); action recording retried on 40P01 / 40001; stress test 100 / 100 deadlocks before, 0 after.
- P1b / P1c migration numbers moved to 202612100030 / 0040 / 0050 in the design and ADR-0014.
- Measured (4× slowed CPU): Transfers open 6.3 s → 0.79 s, Receiving 1.75 s → 0.77 s, saves 154–243 ms, endpoints p95 ≤ 152 ms on a bulk DB. Known gap: click-to-screen 327–484 ms on the slowed CPU (audit §7).

## Verification

Backend unit 890, integration 358; frontend 834; backup tests 64 / 0; reference docs up to date; upgrade from main 3af96ca with 150 demands (Q-047 closures and reopens) — demand view identical before / after; Down / Up verified.

## Independent review

- Security PASS WITH NOTES on d11c40a (Urdu header 500, Item Master cache, migration number) → fixed, **PASS** on 21503b1 and b30f0a8.
- QA PASS WITH NOTES on d11c40a (MAJOR deadlock in P1a on main, stale chunks, flaky test, double read, test gaps) → fixed, **PASS** on b30f0a8 (240 parallel approvals: 0 deadlocks, 0 lost rows; real redeploy; Urdu supplier).

## Next recommended action

1. Live data events slice L1 (transfers, demands, identity_changed closes streams within 1 s) per docs/engineering/live-data-events-design.md.
2. P1b (phone push, lock-screen approve, approval-phone session migration 202612100030) — real phones need P3 HTTPS.
3. Owner runs `Claude outputs/ITP-upgrade-erp_local.ps1` when ready.

---

## Previous handoff — live data events design (ADR-0021 D-02) + ADR-0014 approval-phone session update — fast-forwarded to main 472a480, NOT pushed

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

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
