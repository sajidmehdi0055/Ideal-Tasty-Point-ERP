# Current Handoff — live data events slice L1 (transfers, demands, identity_changed) — fast-forwarded to main a2ea4d7, NOT pushed

Date: 2026-12-10. Branch `feat/live-data-l1` (from main 9648e09). Authority: owner instruction "speed first" (ADR-0021 D-02, Q-045); design docs/engineering/live-data-events-design.md (security design review PASS). Merge under AGENTS.md "Standing merge authority" (no governance file; no new dependency; additive migration `202612110010_platform_live_data`, not run on any real database).

## What

- `data_change` writer in the business transaction (one row per record, per-branch commit-order sequence, `live_version` with guard first-blocks, caller-held-lock assertion with NOWAIT backstop); send-time filter `canSeeChange` (branch, permission, Kitchen scope by source or destination, fail closed); catch-up with v2 ids; rate caps (one `data_reset` per type per 1 s window, browser reload debounced 500 ms); topics recomputed on re-check.
- Transfers, Demands and demand detail patch rows in place, drop stale versions, re-read one record when needed; open forms show "Changed by someone else — reload"; 409 on Receive / Cancel re-reads one transfer.
- `identity_changed` closes data and notification streams within 1 s on logout, revoke-all, password change / reset, deactivation, lockout, role / permission changes. Owner "end one session" comes with P1b and must call `revokeSession`.
- Contract: docs/engineering/live-data-events-contract.md. **Upgrade:** re-run `runtime-grants.sql`.
- Measured: commit → stream p95 11–40 ms; other user's list updated in 14–122 ms with no list request; write cost within the +5 ms p95 budget (noise-level differences).

## Verification

Backend unit 903, integration 379; frontend 855; backup tests 64 / 0; reference docs up to date; upgrade from main 9648e09 with demo data, Down / Up verified.

## Independent review

- Security PASS WITH NOTES on 32b6f49 (mid-stream grant, scratch files) → fixed, **PASS** on a2ea4d7.
- QA PASS WITH NOTES on 32b6f49 + f569ca1 (reset storm under the rate cap, v1 id reset, shutdown-test port flake) → fixed, **PASS** on a2ea4d7. Open notes: a burst end can trigger 1–2 extra list reads; RolesPermissionsPage test is slow under load (fix: scope lookups per row, per-test timeout).

## Next recommended action

1. Live data slice L2 (counts, minus stock, ledger) per the design.
2. P1b (phone push, lock-screen approve, approval-phone session, Owner end session) — real phones need P3 HTTPS.
3. Fix the slow RolesPermissionsPage test.
4. Owner runs `Claude outputs/ITP-upgrade-erp_local.ps1` when ready (needs the latest bundle on the owner's computer).

---

## Previous handoff — speed batch 2 + P1a notification deadlock fix — fast-forwarded to main b30f0a8, NOT pushed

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

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
