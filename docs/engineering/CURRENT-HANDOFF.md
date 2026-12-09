# Current Handoff — ADR-0019 slice S1 Kitchen login (+ ADR-0018 update) — fast-forwarded to main 574e142, NOT pushed

Date: 2026-12-09. Branch `feat/kitchen-s1` (from c47ba10, merged with main 2aa20d7 and `feat/kitchen-demand-design`). Authority: owner answers Q-032 to Q-038 ([ADR-0019](../decisions/ADR-0019-kitchen-demand-and-stock-count.md) with two update sections); design docs/engineering/phase4-kitchen-demand-count-design.md (revision 2, security design review PASS WITH NOTES, findings folded in). Merge under AGENTS.md "Standing merge authority" (no governance file; no new dependency; additive migration `202612090020_identity_kitchen_role`, not run on any real database).

## What

- Role **Kitchen**: every role check (users, security log, permission matrix, 11 inventory audit tables); `app_user.kitchen_location_id` (required for Kitchen, an active KITCHEN location of the branch; kitchen cannot be deactivated while linked; reactivation re-checks). Kitchen starting permissions: item / location / transfer view, transfer receive.
- Kitchen scoping: a Kitchen user reaches only transfers to their kitchen and its freezers (others 404), stock views limited to that set; fail closed without a link. Sidebar shows only Stock Transfers for Kitchen.
- ADR-0018 update: `transfer.receive_excess` (Owner, Manager, Store Keeper where it holds `transfer.receive`; not Kitchen) and `403 EXCESS_NOT_ALLOWED`; `409 STOCK_WILL_GO_NEGATIVE` hides balances from callers without `stock.view`.
- Design and decision docs for kitchen demand and stock count (S2, S3 not built yet).

## Verification

Backend unit 22 / 787, integration 14 / 217; frontend 52 / 703; backup script tests 64 / 0; typecheck, lint, build clean.

## Independent review

- Security **PASS WITH NOTES** on 574e142 (Kitchen IDOR, fail-closed, audit roles, migration Down, seeding verified on PostgreSQL). Notes, all assigned to S2: transfer scope by destination only (design says source or destination); `import_batch.actor_role` lacks KITCHEN; non-location screens stay branch-wide if granted to Kitchen (as designed).
- QA **PASS WITH NOTES** on 574e142 (live demo database, 8 / 8 mutations). Notes: granting `transfer.receive` later on the matrix does not add `transfer.receive_excess`; an Owner can grant `transfer.receive_excess` to Kitchen; the warning without numbers names only the location, not the items.

## Next recommended action

1. Slice S2 (approval setting + kitchen demand) on `feat/kitchen-s2`, including the notes above; then S3 (stock count).
2. Owner runs `Claude outputs/ITP-upgrade-erp_local.ps1` when ready (now also needs the Kitchen migration; script to be refreshed).
3. Module discussion chats (owner, 2026-12-09): one chat per future module for requirements only; summaries come back to this Master chat.

---

## Previous handoff — ADR-0018 negative stock on transfers + ADR-0017 import tool and demo data — fast-forwarded to main 9ef3a24, NOT pushed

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

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
