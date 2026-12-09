# Current Handoff — INV-UI-PHASE2 (Inventory screens 2A–2F) — fast-forwarded to main ccb452f, NOT pushed

Date: 2026-12-09. Branch: `feat/inv-ui-phase2` (from main 1882122), built from three parallel branches (`feat/inv-ui-2a`, `-2c`, `-2e`) plus `feat/inv-ui-phase2-backend`; merge conflicts in App routes, shell tests, nav items and icons resolved by the Master. Authority: roadmap Phase 2; owner answer Q-004 (no Figma). Merge under AGENTS.md "Standing merge authority" (no governance file; no new dependency; no migration).

## What

- Catalog Settings: Brands and Pack variants tabs. Purchasing: Suppliers, Purchases & Rate comparison, Purchase Orders (create, edit before first receipt, cancel, close). Stock: Goods Receiving (direct and against a PO, `Idempotency-Key` per form), Stock Transfers (send, receive with shortage reason, cancel). Every screen, button and sidebar entry by ADR-0015 permission.
- Backend: `purchase.view`, `po.view`, `receipt.view` now require `pack_variant.view` (ADR-0015 update); supplier contact null / blank clears it.

## Verification

Backend unit 16 / 672, integration 10 / 146; frontend 47 / 617; typecheck, lint, build clean (baseline 1882122: 16 / 665, 10 / 145, 37 / 512). Frontend bundle 739 kB (code splitting later).

## Independent review

- QA **PASS** on ccb452f: full Store day in Chromium against a real backend (setup, purchases, rate comparison, PO edit, partial + excess receipt against PO, direct receipt, transfer with shortage, cancel; balances and movements checked by hand); Store Keeper with only receipt / transfer-receive permissions (UI hidden, 18 other API actions 403); retry safety (double click and dropped response → one receipt); error paths; 1024 px and Dark; 12 mutations caught. 2 MINOR (Transfers table column widths at 1024 px; missing full stop in the PO reason dialog), 1 NOTE (saved roles need re-saving after the requires change).
- Security **PASS** on ccb452f: no XSS sinks, ids encoded, Idempotency-Key from `crypto.randomUUID`, no dependency change; 2 NOTE (caller headers can override client headers in `api-client.ts`; requires change can only reduce access).
- Follow-up `fix/phase2-review-minors` (446361e, fast-forwarded to main): both MINORs and the header-merge NOTE fixed; Q-028 to Q-030 added to OWNER-QUESTIONS.md. QA + code review (one reviewer for a small frontend change): **PASS** (frontend 47 / 618, 1024 px layout checked in Chromium, Idempotency-Key and header override checked live, 3 of 3 mutations caught).

## Contract gaps reported by the screen agents (backend follow-ups, not built)

List answers carry only ids (pack variants, purchases, PO lines, receipts, transfers), so screens load items / brands / units / suppliers separately; `GET /purchases` and `GET /receipts` have no filters or paging; line errors carry the line only in the message text.

## Open owner questions

Q-027; new from Phase 2: protect "Generic / No Brand"; block inactive items / suppliers in new records; empty "Received" fields on transfer receive.

## Next recommended action

1. Owner approval to run the identity migrations on `erp_local`, then Phase 3 (data import, backup, installation).

---

## Previous handoff — IDENTITY-1B (Owner-editable permission matrix) — fast-forwarded to main f13f105; on the owner's computer since 2026-12-09, NOT pushed

Date: 2026-12-09. Branch: `feat/identity-1b` (from main 6c2afc6). Authority: roadmap Phase 1B; owner answer to Q-016 ("the Owners assign permissions themselves") — [ADR-0015](../decisions/ADR-0015-permission-matrix.md). Merge under AGENTS.md "Standing merge authority" (no governance file changed; no new dependency; additive migration not run on any real database).

## What

- Permission catalog (29 codes, 3 Owner-only) with required permissions; Owner always all; Manager starts with every grantable code (unchanged behaviour); Store Keeper starts with none.
- Backend: every Inventory service method checks its code; `/api/permissions`, `/api/users/:id/permissions`; effective = (role ∪ Allow) − Block, closed under requirements; fail closed without a permission set; retired codes removed on save; role change clears personal overrides; all changes in `identity_audit` (`PERMISSIONS_CHANGED`). Migration `202612090003_identity_permissions` (also widens Inventory audit `actor_role` checks to `STORE_KEEPER`).
- Frontend: Administration → Roles & permissions; Users → Permissions dialog; every button, page and sidebar entry by permission; home = first allowed screen; data router.
- Open owner question Q-027 (make the two Owner-only deactivations grantable?).

## Verification (cloud workspace, Node 24.23, PostgreSQL 16)

Backend unit 16 files / 665, integration 10 / 145; frontend 37 / 512; typecheck, lint, build clean (baseline 6c2afc6: 15 / 622, 9 / 137, 32 / 441). Browser run against the real backend: Owner grants Store Keeper "Balances and movements" (requirements ticked automatically, saved, persists), Store Keeper sees only Items, Locations, Ledger without action buttons; per-user Block of "List and open items" removes the Ledger too; audit rows correct.

## Independent review

QA and Security on 8367d2b: both **PASS** (QA: ~120 live checks, 46-route sweep for every grantable code, browser, 21 mutations; Security: no BLOCKER/MAJOR, 2 MINOR + 3 NOTE). Fixed: fail closed without permissions; retired codes deleted and audited; overrides cleared on role change; first-allowed home screen. Final: QA **PASS** and Security **PASS** on f13f105.

## Owner setup (not run)

Upgrading `erp_local` (owner approval needed): stop API → `npm run migrate` → re-run `scripts/runtime-grants.sql` → start API. backend/README.md "Permissions (ADR-0015)".

## Next recommended action

1. Phase 2 Inventory screens (2A–2F), several in parallel; each checks its ADR-0015 permission codes.
2. Owner: answer Q-027 when convenient; approve running the migrations on `erp_local` to start using login and permissions.

---

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
