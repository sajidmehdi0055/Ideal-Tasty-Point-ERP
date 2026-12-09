# Current Handoff — ADR-0016 owner rules + ADR-0017 backup/restore — fast-forwarded to main ed1b625, NOT pushed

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

## Previous handoff — INV-UI-PHASE2 (Inventory screens 2A–2F) — fast-forwarded to main ccb452f, NOT pushed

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

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
