# Current Handoff — GOV-CLAUDE-ONLY-001 (Claude-only governance — edited in the working tree, NOT committed, NOT independently reviewed)

Date: 2026-12-08. Branch: main working tree (uncommitted; no branch created, nothing staged). Track: documentation only.
Authority: owner instruction in the Claude chat, 2026-12-08: remove ChatGPT and the other AI tools from the plan and correct its mistakes.

- Decision record with the full list of corrections: [2026-12-08-claude-only-development.md](../decisions/2026-12-08-claude-only-development.md).
- Changed: AGENTS.md, README.md, MULTI-AGENT-OPERATING-MODEL.md, REVIEW-WORKFLOW.md, AGENT-ROLES.md, TASK-HANDOFF-PROTOCOL.md, AI-CODING-GUARDRAILS.md, BRANCHING-AND-REVIEW.md, inventory-implementation-plan.md, inventory-open-decisions.md, docs/architecture/MODULE-BOUNDARIES.md, this file. New: CLAUDE.md, HANDOFF-ARCHIVE.md, the decision record. Untracked 00-PROJECT-MASTER.md updated too (previous version in `Claude outputs/00-PROJECT-MASTER.backup-2026-12-08.md`).
- Handoff records older than MERGE-003 were moved unchanged to HANDOFF-ARCHIVE.md (byte-identical to the previous tail of this file).
- Not changed: history, business rules, the ERP's own AI layer (ADR-0012), application code, branches and worktrees.
- Checks: documentation only — application tests, lint and type checks NOT APPLICABLE (no code, DB or dependency change). Independent review: NOT DONE.
- DB changes: none.

## Next recommended action

1. Owner decision: move these edits to a docs branch, independent review, then commit.
2. Owner discussion of the open items in the decision record, one at a time.

---

## Previous handoff — MERGE-003 (UI-STOCK-003 Opening stock dialog merged to main, c82d4ad)

Date: 2026-10-07. Branch: main. Track: PARALLEL TRACK (frontend + docs only).
Authority: owner approval 2026-10-07 (Option 1): merge UI-STOCK-003 with `--no-ff`, push main for this merge only, no branch/worktree deletion, UI-REFRESH-001 not started. Same-provider review limitation applies (Codex/Antigravity paused, GOV-MANAGER-SUBAGENT-001).

- Pre-merge: feature review UI-STOCK-003-REVIEW-001 **PASS** (on 0ece37c + focused re-review of db70d0f). Branch already contained main bd121ce (merge 666d1d5); its conflict resolution plus docs commit 602ff99 got a separate focused review UI-STOCK-003-MERGE-REVIEW (QA/Testing subagent, own clone `Ideal-Tasty-Point-ERP-qa-ui-stock-003-merge`): **PASS**, 0 BLOCKER / 0 MAJOR / 0 MINOR, 2 NOTEs (demo script lives in untracked `Claude outputs/`; "no AuthContext → 401" claim not verified). QA run on 602ff99: npm ci OK, typecheck/lint/build exit 0, vitest 22 files / 263 tests, no `itp-erp:dev-identity` in dist, no backend/dependency diff vs bd121ce.
- Merge: `git merge --no-ff feat/ui-stock-003-opening-stock` → **c82d4ad** (parents bd121ce, 602ff99; tree identical to 602ff99). Pushed: origin/main bd121ce → c82d4ad.
- Post-merge on main (owner Windows, Node v24.18.1, `frontend/`): `npm ci` OK · typecheck PASS · lint PASS · vitest **22 files / 263 tests** PASS · build OK · `itp-erp:dev-identity` in dist: none. Backend unchanged by this merge (not re-run).
- DB changes: none. Branch `feat/ui-stock-003-opening-stock` and its worktree are kept.

## Next recommended action

1. UI-REFRESH-001 (Direction A visual refresh, frontend only) in a new chat, from main c82d4ad.

---

## Older handoffs

All earlier records (2026-09-16 to 2026-10-06) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
