# Current Handoff — plan v2 (ADR-0020), START-HERE, module folders, POS requirements draft, generated reference docs — fast-forwarded to main a299024, NOT pushed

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

## Previous handoff — ADR-0019 slice S1 Kitchen login (+ ADR-0018 update) — fast-forwarded to main 574e142, NOT pushed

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

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
