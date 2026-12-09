# Current Handoff — ADR-0019 slice S2 kitchen demand and approval setting — fast-forwarded to main 0f52b50, NOT pushed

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

## Previous handoff — ADR-0019 slice S3 stock count — fast-forwarded to main f6ba1f7, NOT pushed

Date: 2026-12-09. Branch `feat/kitchen-s3-count` (from main 1f3bc44, merged with main a41d326; reference docs regenerated). Authority: owner answers Q-035, Q-036 (OQ-6 blind count, OQ-7 cut-off, OQ-8 block, OQ-9 recount, OQ-10 ALL / SELECTED) in [ADR-0019](../decisions/ADR-0019-kitchen-demand-and-stock-count.md); design docs/engineering/phase4-kitchen-demand-count-design.md revision 2. Merge under AGENTS.md "Standing merge authority" (no governance file; no new dependency; additive migration `202612090040_inventory_stock_count`, not run on any real database).

## What

- Stock count per location (whole location or chosen items): Store Keeper starts, counts (no book quantity anywhere for callers without `stock.view`), submits; Manager / Owner reviews book at count, book now, movements since count and difference, sends chosen lines back for recount, finalises → one ADJUSTMENT per difference with reason "Stock count CNT-…" (reserved; manual use refused).
- Cut-off by a ledger sequence number drawn after the item+location lock; `book_at_count` set only by trigger; finalise blocked by pending transfers into the location (`PENDING_TRANSFERS_TO_LOCATION`) and by adjustments that would lower a minus balance (`COUNT_ADJUSTMENT_NEGATIVE`).
- Permissions `count.view`, `count.enter`, `count.finalise`; Store Keeper seeded with view / enter plus `item.view`, `location.view` (OQ-5). Contract: docs/engineering/stock-count-contract.md.
- **Upgrade:** re-run `runtime-grants.sql` after the migration (new ledger sequence grant), or every stock movement fails.

## Verification

Backend unit 25 / 817, integration 16 / 249; frontend 53 / 728; backup script tests 64 / 0; reference docs up to date.

## Independent review

- Security **PASS WITH NOTES** on f6ba1f7 (blind count, finalise integrity, reserved reason, scoping, seeds, Down verified). Notes: counter sees which lines were sent back (inherent); API role can call `nextval` on the ledger sequence (gaps only); Store Keepers get `item.view` / `location.view` on upgrade (owner-approved).
- QA **PASS WITH NOTES** on f6ba1f7 (live demo database, 5 / 5 mutations). Notes for a follow-up: a counter who also holds `transfer.send` could probe the book quantity through the minus warning; review table column titles cut at 1024 px; `LOCATION_HAS_OPEN_COUNT` covered only by automated tests.

## Next recommended action

1. Kitchen demand S2 (in progress) — merge after S3 (conflicts expected in permissions, grants and migration-list tests).
2. Notifications design P1 (in progress).
3. Follow-up: minus-warning probe during an open count; 1024 px review titles.

---

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
