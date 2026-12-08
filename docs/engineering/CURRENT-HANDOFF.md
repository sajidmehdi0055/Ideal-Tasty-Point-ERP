# Current Handoff — MERGE-004 (AI-REMOVE-001 + UI-REFRESH-001 + GOV-CLAUDE-ONLY-001 fast-forwarded to main, NOT pushed)

Merge: 2026-12-09, owner approval in the Claude chat ("han kr do"). `chore/remove-ai-assistant` (cb3fba5) was brought into the owner's repository from a bundle and main was fast-forwarded d77ac09 → cb3fba5 (no merge commit; tree identical to the reviewed candidate). The owner's uncommitted GOV-CLAUDE-ONLY-001 edits were backed up to `Claude outputs/pre-merge-backup-2026-12-09/` and replaced by the committed versions. After the merge: working tree clean, no AI file left, all worktrees kept. Post-merge checks on the owner's Windows machine (Node 24, Docker PostgreSQL 17, `npm run migrate` + grants on `erp_local`): NOT RUN. Push: not authorized (GitHub is connected to another account).

Work record — Date: 2026-12-09. Branch: `chore/remove-ai-assistant` (from main d77ac09). Tracks: DEV TRACK + PARALLEL TRACK.
Authority: owner decisions in the Claude chat, 2026-12-09: remove the AI Assistant from the UI and all code; merge `feat/ui-refresh-001` first; drop the `ai_audit_log` table. Push and merge to main: NOT authorized yet. Same-provider review limitation applies (project is Claude only).

## What

| Commit | Content |
|---|---|
| 977d9c1 | docs: Claude-only governance and plan corrections (GOV-CLAUDE-ONLY-001, record below) |
| 872fa69 | merge of `feat/ui-refresh-001` (75437fe, incl. its two unpushed commits). Only conflict: this file. Frontend tree identical to 75437fe, backend identical to main |
| 73a8f52 | AI layer removed from backend, frontend and database — [ADR-0013](../decisions/ADR-0013-remove-ai-layer.md) |
| 95f893f | review fixes: table lock in the migration, `/api/ai/*` 404 test, docs, this record |

DB change: migration `202612090001_remove_ai_audit_log` drops `ai_audit_log` and `ai_reject_audit_mutation()`. It locks the table and refuses to run if the table holds rows. NOT run on the owner's `erp_local`; it runs with the next `npm run migrate` there, followed by `scripts/runtime-grants.sql`.

## Verification (cloud workspace, Node v24.23.0, disposable PostgreSQL 16 `erp_test`)

| Check | Backend | Frontend |
|---|---|---|
| typecheck / lint / build | PASS / PASS / PASS | PASS / PASS / PASS |
| unit / vitest | 12 files, 502/502 | 28 files, 353/353 |
| integration (real PostgreSQL) | 8 files, 120/120 | — |

Baseline before the removal (872fa69): backend unit 16 / 587, integration 8 / 122, frontend 33 / 459. The drop equals the deleted AI tests (87 unit, 5 integration, 106 frontend) plus 3 new migration tests and 2 new `/api/ai/*` 404 tests. Not run: the owner's Windows / Docker PostgreSQL 17, and a browser check of the screens.

## Independent review (AI-REMOVE-001-QA)

QA/Testing subagent with no implementation involvement, own clone, own runs, on 73a8f52: **PASS**, 0 BLOCKER / 0 MAJOR / 2 MINOR / 5 NOTE. It re-ran every check and the baseline, confirmed no non-AI test or code was removed, probed the migration with and without `--schema` (fresh, empty, non-empty, manual step, re-run, grants) and caught 6 of 6 mutations.
- MINOR-1 (fixed): a row inserted by a still-running old API could slip in between the emptiness check and the DROP — `LOCK TABLE … ACCESS EXCLUSIVE` added.
- MINOR-2 (fixed): this record was missing.
- NOTEs (all addressed): UI-REFRESH-001 note marks the AI panel as removed; unused `shell-root` test id removed; ADR-0013 states that `migrate:check` does not evaluate the guard and how guardrail 7 is respected; `/api/ai/*` 404 test added.
Focused re-review of the fix commit 95f893f (same QA subagent, own clone, all checks re-run): **PASS**. The diff holds only the claimed items, no test was weakened, the lock closes the race (the migration now fails "not empty" and keeps the row), and every number in this record matched its runs. One remaining NOTE, accepted: no automated test covers the lock itself (removing the `LOCK TABLE` line still passes the three migration tests).

## Open

- `feat/ai-s03-transfer-tools` is obsolete (ADR-0013); branch kept.
- Open owner decisions: docs/decisions/2026-12-08-claude-only-development.md, "Open items".

## Next recommended action

1. On the owner's Windows machine: backend and frontend checks, then `npm run migrate` and `scripts/runtime-grants.sql` on `erp_local`.
2. Push main when the owner reconnects GitHub with the `sajidmehdi0055` account.
3. Owner discussion of the open items in docs/decisions/2026-12-08-claude-only-development.md.

---

## Previous handoff — GOV-CLAUDE-ONLY-001 (Claude-only governance and plan corrections)

Date: 2026-12-08. Committed on 2026-12-09 as 977d9c1 on `chore/remove-ai-assistant` (first written uncommitted in the owner's main working tree). Track: documentation only.
Authority: owner instruction in the Claude chat, 2026-12-08: remove ChatGPT and the other AI tools from the plan and correct its mistakes.

- Decision record with the full list of corrections: [2026-12-08-claude-only-development.md](../decisions/2026-12-08-claude-only-development.md).
- Changed: AGENTS.md, README.md, MULTI-AGENT-OPERATING-MODEL.md, REVIEW-WORKFLOW.md, AGENT-ROLES.md, TASK-HANDOFF-PROTOCOL.md, AI-CODING-GUARDRAILS.md, BRANCHING-AND-REVIEW.md, inventory-implementation-plan.md, inventory-open-decisions.md, docs/architecture/MODULE-BOUNDARIES.md, this file. New: CLAUDE.md, HANDOFF-ARCHIVE.md, the decision record. Untracked 00-PROJECT-MASTER.md updated too (previous version in `Claude outputs/00-PROJECT-MASTER.backup-2026-12-08.md`).
- Handoff records older than MERGE-003 were moved unchanged to HANDOFF-ARCHIVE.md (byte-identical to the previous tail of this file).
- Not changed by this record: history, business rules, application code, branches and worktrees. (The ERP's own AI layer was removed afterwards — AI-REMOVE-001 above.)
- Checks: documentation only — application tests, lint and type checks NOT APPLICABLE (no code, DB or dependency change). Independent review: not done separately for this record; the AI-REMOVE-001 review confirmed the commit is Markdown-only.
- DB changes: none.

---

## Older handoffs

All earlier records (2026-09-16 to 2026-10-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
