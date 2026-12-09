# Current Handoff — ADR-0018 negative stock on transfers + ADR-0017 import tool and demo data — fast-forwarded to main 9ef3a24, NOT pushed

Date: 2026-12-09. Branch `integ/phase3-adr18` (c47ba10) = `feat/negative-stock` (ADR-0018) + `fix/qa-notes-adr16` (96ab6d0, QA notes on ed1b625) + `feat/data-import` / `feat/data-import-ui` (ADR-0017 D-01/D-02), then `fix/import-sec-r4` (9ef3a24). Authority: owner answer to Q-031 ([ADR-0018](../decisions/ADR-0018-negative-stock-transfers.md)); owner instruction "dummy data" ([ADR-0017](../decisions/ADR-0017-data-import-demo-data-backup.md)). Merge under AGENTS.md "Standing merge authority" (no governance file; no new dependency; two additive migrations, not run on any real database).

## What

- Negative stock on transfers: send and receive-with-excess may take the source below zero (`TRANSFER_EXCESS_OUT`), `409 STOCK_WILL_GO_NEGATIVE` until `confirmNegative`, `409 NO_STOCK_RECORD`, every other movement still non-negative; `stock.negative.view` (Owner, Manager) and the Minus stock screen; negatives in red. Migration `202612090010_inventory_negative_stock_transfers`.
- Import tool (Owner-only `data.import`): CSV templates, preview / commit, row statuses, stale checksum, all-or-nothing, `import_batch` log, `409 IMPORT_BUSY`, 100-column / 20 000-row / 5 MB limits; Data import screen. Migration `202612090004_data_import_batch`. Demo data set and `npm run demo:load -- --owner <user>` (only `*_demo` / `*_test` databases holding nothing but demo data).
- QA notes on ed1b625 fixed: pack pickers hide packs of inactive brands / units, POs of inactive suppliers disabled, adjustment-inactive tests, ADR-0016 wording, backup checksum atomic.

## Verification

Backend unit 21 / 773, integration 13 / 202; frontend 51 / 685; backup script tests 64 / 0; typecheck, lint, build clean.

## Independent review

- QA **PASS WITH NOTES** on c47ba10 (live demo database, import through the UI, a Store day with minus stock, 9 / 9 mutations) and **PASS** on 9ef3a24 (IMPORT_BUSY, column limit, demo guard live). Open: MINOR the 409 STOCK_WILL_GO_NEGATIVE shows balances to callers without `stock.view` (being fixed in Kitchen slice S1); NOTE route `/api/stock/negative-balances` is outside `/api/inventory`; NOTE items import accepts a brand not in Brand Master (same as the Item screen).
- Security **PASS WITH NOTES** on c47ba10 (2 MINOR fixed in 9ef3a24, re-reviewed **PASS**). Open: MINOR demo-load guard checks only the Owner's branch, not units / brands / other branches (test databases only); NOTE no upper limit on excess receive — owner decided none (Q-038), excess now needs `transfer.receive_excess` (Kitchen slice S1).

## Owner setup

`Claude outputs/ITP-upgrade-erp_local.ps1` (backup, migrations, grants, `AUTH_JWT_SECRET`, first Owner) now also applies `202612090004` and `202612090010`; not yet run.

## Next recommended action

1. Kitchen slice S1 (Kitchen login) on `feat/kitchen-s1`, then S2 (approval setting + demand) and S3 (stock count) per docs/engineering/phase4-kitchen-demand-count-design.md and ADR-0019.
2. Follow-up: demo-load guard across branches, units and brands.

---

## Previous handoff — ADR-0016 owner rules + ADR-0017 backup/restore — fast-forwarded to main ed1b625, NOT pushed

Date: 2026-12-09. Branches: `feat/owner-rules-q028-030` (from main 3fd2990; merges `feat/adr16-backend`, `feat/adr16-frontend`, `feat/backup-restore`) and `fix/review-minors-r3` (ed1b625). Authority: owner answers Q-028, Q-029, Q-030 ([ADR-0016](../decisions/ADR-0016-owner-rules-brand-inactive-transfer-receive.md)); owner instruction to continue Phase 3 with dummy data ([ADR-0017](../decisions/ADR-0017-data-import-demo-data-backup.md), only D-03 in this merge). Merge under AGENTS.md "Standing merge authority" (no governance file; no new dependency; no migration).

## What

- Brand names fixed after creation (`409 BRAND_NAME_LOCKED`); inactive item, supplier, brand, pack variant, pack unit and location refused in new purchases, pack variants, POs, receipts, opening stock, adjustments and transfer send (`BRAND_INACTIVE`, `UOM_INACTIVE` new); pickers show active records only; transfer receive form with Sent / Received (pre-filled, editable) / Difference / Reason.
- Item rows read `FOR SHARE` in receipt, PO, stock and transfer writes, so a concurrent deactivation cannot slip in (security review fix).
- Backup / restore-test scripts (bash + PowerShell) and docs/engineering/BACKUP-RESTORE.md; owner-only ACL and junction check on Windows.

## Verification

Backend unit 17 / 682, integration 11 / 169; frontend 47 / 630; backup script tests 58 / 0; typecheck, lint, build clean. PowerShell scripts not executed (no Windows in the workspace).

## Independent review

- Security **PASS WITH NOTES** on f41aa29 (3 MINOR, 2 NOTE), all fixed in ed1b625 and re-reviewed: **PASS**, no deadlock risk from the new shared locks.
- QA **PASS WITH NOTES** on ed1b625 (live API + Chromium, real backup and restore-test, 15 / 15 mutations caught). Open for a follow-up: (1) MINOR pack pickers in Record purchase / Receive goods still list packs whose brand or pack unit is inactive; (2) MINOR "Against a purchase order" lists open POs of an inactive supplier; (3) NOTE no integration test for an adjustment refusing an inactive item/location; (4) NOTE ADR-0016 says "the Owner reactivates" an item, but items have no active toggle yet; (5) NOTE `backup.ps1` leaves a `.dump` without `.sha256` if writing the checksum fails.

## Open owner questions

Q-028 remainder (Generic / No Brand), Q-027, Q-020 to Q-026; kitchen requisition details (being asked).

## Next recommended action

1. Follow-up branch for the QA notes above.
2. Owner runs `Claude outputs/ITP-upgrade-erp_local.ps1` (backup, migrations, grants, first Owner) — approved by the owner, not yet run.
3. Merge the import tool (ADR-0017 D-01/D-02) and negative stock on transfers (ADR-0018) after their reviews.

---

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
