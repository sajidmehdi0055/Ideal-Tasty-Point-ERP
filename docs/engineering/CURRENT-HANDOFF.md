# Current Handoff — live data events slice L2 (counts, minus stock, ledger) — fast-forwarded to main 1b87cef, NOT pushed

Date: 2026-12-10. Branch `feat/live-data-l2` (from main d480c84). Authority: ADR-0021 D-02 (Q-045); design docs/engineering/live-data-events-design.md. Merge under AGENTS.md "Standing merge authority" (no governance file; no new dependency; no migration).

## What

- STOCK_POSITION per changed item + location on every stock-moving route (opening, adjustment, receipt, transfers, demand send, count finalise): final balance after the whole save, version = highest ledger number, only to `stock.view` holders; pair locks through one helper, writer refuses unlocked pairs.
- COUNT changes carry the list row only (no figures); imports send one BULK reset per type.
- Screens: counts list in place, count page re-read or "Changed by someone else"; minus list rows appear / disappear live (single-pair read via `?item_id&location_id`); ledger balances in place; Movements "N new … — Show" bar.
- RolesPermissionsPage test 2.0 s → 0.44 s; an L1 Demands render race fixed.

## Verification

Backend unit 907, integration 389; frontend 863; backup tests 64 / 0; reference docs up to date; a database at main d480c84 works unchanged.

## Independent review

- Security **PASS WITH NOTES** on 1b87cef: blind count holds through events, catch-up, BULK and the single-pair read. Note: each position sums the pair's whole history inside the save (cost grows with history; the B3 balance table in the performance audit would bound it — needs Architecture review and owner approval).
- QA **PASS WITH NOTES** on 1b87cef (counter's stream through a full count incl. send-back: 7 COUNT events, no figures; all 17 write routes within +5 ms p95; stream p95 17 ms). Notes: the Movements bar counts changed pairs, not movements (wording); the history-sum cost above.

## Next recommended action

1. Small follow-up: Movements bar wording ("N changes").
2. P1b (phone push, lock-screen approve, approval-phone session, Owner end session calling `revokeSession`) — real phones need P3 HTTPS.
3. Hosting (P3) decision and the restaurant local server design (P4).
4. Deliver main to the owner's computer when the desktop app is connected again (last delivered: 9648e09).

---

## Previous handoff — live data events slice L1 (transfers, demands, identity_changed) — fast-forwarded to main a2ea4d7, NOT pushed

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

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
