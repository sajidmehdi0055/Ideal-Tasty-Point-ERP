# Current Handoff — ADR-0019 slice S3 stock count — fast-forwarded to main f6ba1f7, NOT pushed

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

## Previous handoff — plan v2 (ADR-0020), START-HERE, module folders, POS requirements draft, generated reference docs — fast-forwarded to main a299024, NOT pushed

Date: 2026-12-09. Branch `integ/docs-ref` = `chore/start-here-dbref` (375d3a1) + `docs/pos-requirements` + `docs/plan-v2`, then fixes 29bee06, c042484, a299024. Authority: owner decisions Q-039 to Q-043 and POS answers PQ-01 to PQ-04 ([ADR-0020](../decisions/ADR-0020-plan-v2-platform-modules-purchaser-app.md)); owner request for a "read this first" structure and per-module folders (2026-12-09). Merge under AGENTS.md "Standing merge authority" (no governance file changed — AGENTS.md / CLAUDE.md untouched; no new dependency; no migration).

## What

- Plan v2: hosted server + restaurant local server with sync, installable web apps, notifications right after kitchen demand, module order (POS + Waiter + Kitchen screen first, then Purchaser app, Delivery / Rider, Customer app + Website, Recovery app, then Production / Accounts / HR / CRM), Purchaser app rules; ERP-ROADMAP Phase P and Phase 5 rewritten.
- `START-HERE.md` (read first) and `docs/modules/<module>/` stubs for ten modules.
- `docs/requirements/pos-waiter-kitchen-module.md`: POS-01..61, double-counting risks, owner interview guide PQ-01..35 (PQ-01..04 answered), four-slice proposal.
- `npm run db:reference` generates `docs/reference/DATABASE.md`, `PERMISSIONS.md`, `ERROR-CODES.md` (`--check` for drift; only `_test` / `_demo` databases; READ ONLY transaction).
- demo-load guard covers every branch, units and brands.

## Verification

Backend unit 24 / 797, integration 15 / 227; frontend 52 / 703; generator deterministic and `--check` catches drift; 155 relative links resolve.

## Independent review

- Security **PASS WITH NOTES** on 8488b03 (MINOR: read-only could be switched off via the connection string) → fixed in 29bee06, re-checked **PASS**.
- QA **PASS WITH NOTES** on 29bee06 and c042484 (doc wording: POS rows and ADR-0020 now mark only owner-stated points as confirmed). The last QA note (answers table vs POS-10) was a one-line wording fix applied by the Master in a299024, not re-reviewed.

## Next recommended action

1. Kitchen demand S2 (in progress), stock count S3 (in progress), notifications design P1 (in progress).
2. Owner runs `Claude outputs/ITP-upgrade-erp_local.ps1` when ready.
3. Remaining POS interview questions (PQ-05 onwards) in small batches.

---

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
