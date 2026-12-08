# ADR-0013: Remove the AI layer (AI-REMOVE-001)

Date: 2026-12-09
Status: **APPROVED — owner decisions 2026-12-09** (Claude chat: remove the AI Assistant from the UI and from all code; merge the visual refresh first; drop the AI audit table).
Scope: Cross-cutting. Removes the optional AI layer of ADR-0012 from backend, frontend and database. No Inventory business rule, API contract or table is changed.
Supersedes: [ADR-0012](ADR-0012-ai-s01-foundation.md).

## Owner decisions (2026-12-09)

1. The ERP has no AI Assistant: remove it from the UI and from the code.
2. `feat/ui-refresh-001` (Direction A visual refresh) is merged before the removal, so the removal is done once on the new shell.
3. The `ai_audit_log` table is dropped as well (a destructive database change, approved for this table only).

## What was removed

| Area | Removed |
|---|---|
| Backend | `backend/src/ai/` (gateway, providers, tools, audit, config, routes), the `ai` option of `buildApp`, AI wiring in `server.ts`, `/api/ai/status` and `/api/ai/chat`, every `AI_*` setting in `.env.example`, the `ai_audit_log` grant in `scripts/runtime-grants.sql` |
| Backend tests | 5 unit files, 1 integration file, `tests/helpers/ai-fakes.ts` |
| Frontend | `frontend/src/features/ai-assistant/`, the "Ask AI" header button, the panel and its provider in `App.tsx` / `AppShell.tsx`, `lib/use-resizable-width.ts` (used only by the panel), 16 icons used only by the panel |
| Database | `ai_audit_log` and `ai_reject_audit_mutation()` — migration `202612090001_remove_ai_audit_log` |

The old migration `202609270004_ai_s01_audit_log` stays in `backend/migrations/`: databases that already ran it need it in the list, and a new database creates the table and drops it again in the same run.

## Database change, impact and recovery

- Operation: `DROP TABLE ai_audit_log; DROP FUNCTION ai_reject_audit_mutation();`
- Data affected: AI audit rows only (who asked the AI, which tool ran). The table never stored message text or answers (ADR-0012 D-07). The AI layer was OFF by default, so the table is expected to be empty.
- Guard: the migration locks the table, then stops with `ai_audit_log is not empty` if it holds any row, and changes nothing. `npm run migrate:check` is a dry run and does not evaluate this guard: it exits 0 even when the table is not empty.
- Guardrail 7 of AGENTS.md says audit records are never hard-deleted. Owner decision 3 above is the explicit exception for this one table; the guard and the export step below make sure no row is destroyed without a kept copy.
- If the table is not empty: with an owner/admin connection, export the rows (for example `\copy (SELECT * FROM ai_audit_log) TO 'ai_audit_log_export.csv' CSV HEADER`), keep the file, run `DROP TABLE ai_audit_log;` by hand, then run `npm run migrate` again.
- Recovery: there is no rollback (the down migration refuses). A future AI feature needs a new decision record and a new migration.
- After migrating, re-run `scripts/runtime-grants.sql` for the runtime role.
- The migration has NOT been run on the owner's `erp_local` database. It runs the next time `npm run migrate` is executed there.

## Consequences

- `feat/ai-s03-transfer-tools` (read-only AI tools for stock transfers) is obsolete and must not be merged. The branch is kept; deleting it needs owner approval.
- `AI_*` lines left in a local `.env` are ignored and can be deleted.
- Browser storage keys written by the panel (`itp-erp:ai-*`) are no longer read; they are harmless leftovers.
- AI_ARCHITECTURE.md, ai-s01-implementation.md, ui-ai-001-ai-assistant-design.md and ui-ai-002-implementation.md are kept as history and marked withdrawn.

## Verification

Recorded in docs/engineering/CURRENT-HANDOFF.md (AI-REMOVE-001).
