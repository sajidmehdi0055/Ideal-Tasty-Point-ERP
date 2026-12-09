# Current Handoff — ADR-0021 speed first + speed batch 1 — fast-forwarded to main d61c48f, NOT pushed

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

## Previous handoff — ADR-0019 slice S2 kitchen demand and approval setting — fast-forwarded to main 0f52b50, NOT pushed

Date: 2026-12-09. Branch `feat/kitchen-s2` (from 574e142, merged with main 2edabfa; the first builder was stopped unexpectedly and a second engineer finished it). Authority: owner answers Q-032 to Q-038, Q-046, Q-047 ([ADR-0019](../decisions/ADR-0019-kitchen-demand-and-stock-count.md) and its update sections); design docs/engineering/phase4-kitchen-demand-count-design.md rev 2. Merge under AGENTS.md "Standing merge authority" (no governance file; no new dependency; additive migration `202612090050_inventory_kitchen_demand`, not run on any real database).

## What

- Item setting "needs approval before sending to a kitchen"; Kitchen users create demands (`REQ-…`) for their kitchen; approval lines wait for Manager / Owner (final), others are ready; Store Keeper sends from the demand (cap = approved − sent − closed), closes remainders with a reason (several closures per line); a cancelled transfer reopens its quantity (Q-047); derived status checked at commit.
- Approval items reach a kitchen or its freezers only through an approved demand: direct transfers, kitchen→kitchen, supplier receipts at a kitchen (Q-037) and excess receipts refused; kitchen ↔ own freezer is internal.
- Q-046: opening, positive adjustment and count-finalise gains of an approval item at a kitchen only by Owner / Manager (`403 APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY`); ledger backstops (RECEIPT must link to a goods-receipt line; approval-item RECEIPT at a kitchen refused; Owner / Manager audit row required at commit for kitchen gains). A forged role with the runtime credential is out of scope.
- Blind-count probe closed: during an open count, callers without `stock.view` get the minus warning for any quantity.
- S1 notes: Kitchen transfer list by source or destination; `import_batch` accepts KITCHEN; matrix pre-ticks `transfer.receive_excess` with `transfer.receive` (Manager, Store Keeper); minus warning without numbers names the items. Store Keeper now starts with demand, transfer send and count permissions (OQ-5).
- **Upgrade:** re-run `runtime-grants.sql` after the migration.

## Verification

Backend unit 26 / 849, integration 17 / 296; frontend 55 / 763; backup script tests 64 / 0; reference docs up to date; upgrade from main 2edabfa with demo data, Down and Up verified.

## Independent review

- QA: FAIL on 84dd827 (migration order) → fixed; PASS WITH NOTES on 7126ff0 (Q-047 needed an owner answer) → fixed; **PASS** on 0f52b50 (live repro, receipts, opening, imports, counts, DB backstops, mutations).
- Security: PASS WITH NOTES on 84dd827 and 7126ff0 (two MINORs: ledger-level backstops, receive locking) → fixed; **PASS** on 0f52b50. Open notes: the S2 seed re-adds some Store Keeper / Kitchen permissions if an Owner had removed them (only matters for an edited live database); a database that ran the branch's old migration 0030 cannot upgrade (none exists outside test databases); a counter can still probe a quantity before starting a count (accepted, ADR-0018 update 2).

## Next recommended action

1. Speed batch 1 (`perf/batch-1`, in progress) → review → merge; then speed slices for transfers, receipts and demands.
2. Notifications P1: design ready (`feat/notifications-design`, owner answers in §15) → security design review → build P1a.
3. Owner runs `Claude outputs/ITP-upgrade-erp_local.ps1` when ready (now includes 0040 and 0050).

---

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
