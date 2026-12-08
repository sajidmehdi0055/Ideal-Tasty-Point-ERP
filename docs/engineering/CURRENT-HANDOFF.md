# Current Handoff — GOV-TEAM-001 (agent team, roadmap, owner-question log, Master merge authority) — fast-forwarded to main 0df1c57, NOT pushed

Merge: 2026-12-09, main b33ee1a → 0df1c57 by fast-forward (tree identical to the reviewed commit). Basis: the owner's explicit answer "create the files and commit to main" — this change touches governance files, so the standing merge authority alone would not cover it. Branch `docs/team-and-roadmap` kept.

Date: 2026-12-09. Branch: `docs/team-and-roadmap` (from main b33ee1a). Track: documentation and agent configuration only.
Authority: owner instructions and answers in the Claude chat, 2026-12-09 — [decision record](../decisions/2026-12-09-team-roadmap-merge-authority.md): Store first; the Master merges after QA and review pass; create the team and plan files and commit them to main.

- New: `.claude/agents/` with seven subagents (requirements-analyst, architect-database, backend-engineer, frontend-engineer, qa-tester, security-reviewer, debugger); [ERP-ROADMAP.md](ERP-ROADMAP.md); [OWNER-QUESTIONS.md](OWNER-QUESTIONS.md); the decision record.
- AGENTS.md: Master = Manager (main session); owner questions are logged and only the affected task stops; new section "Standing merge authority". Matching merge wording in AGENT-ROLES, MULTI-AGENT-OPERATING-MODEL, BRANCHING-AND-REVIEW, REVIEW-WORKFLOW, TASK-HANDOFF-PROTOCOL, DEFINITION-OF-DONE, AI-CODING-GUARDRAILS; README structure.
- Checks: documentation only — application tests, lint and type checks NOT APPLICABLE (no code, DB or dependency change). Agent files' YAML headers parsed and checked (name, description, tools, color).
- DB changes: none. Independent review: see "Independent review (GOV-TEAM-001-REVIEW)" below.

## Independent review (GOV-TEAM-001-REVIEW)

Documentation and governance reviewer (subagent, no part in writing the change; covers both gates for a documentation change), own clone, on d71c701: **FAIL**, 3 MAJOR / 7 MINOR / 5 NOTE. Fixed in the next commit:
- MAJOR: merge loophole (a `--no-ff` merge result was never tested) → fast-forward only; QA re-runs when main moved; re-review after conflict resolution.
- MAJOR: the Master could widen its own authority → governance and agent-configuration changes need owner approval; "documentation-only" defined.
- MAJOR: per-slice owner authorization was dropped silently → now recorded as an explicit interpretation of the owner's "start developing" instruction, reported to the owner; ARCHITECTURE.md aligned.
- MINOR: approval overstated (roadmap details are proposals); Slice 2A needs Q-004; missing Q-025 / Q-026; empty review pointer; where the post-merge record is committed; owner approval for `npm run migrate` on `erp_local`; frontend agent's Figma pointer.
- NOTEs: Q-016 now flags the ADR-0008 vs code mismatch on UOM / Brand deactivation; previous record's sub-headings demoted; archive header; GitHub account name removed from Q-001; D-10 added to Slice 3A.
Focused re-review of 458b542: **PASS**, no BLOCKER / MAJOR; 3 MINOR left (Review re-check wording in AGENTS.md, owner approval for `erp_local` in this record, which parts of Slice 1A wait for answers) — fixed in 0df1c57. Final check of 0df1c57 (same reviewer): **PASS**; its last MINOR (this line was written before that check) is closed by this post-merge record, and its NOTE is accepted: this branch still edited the handoff files itself, because the rule forbidding that was introduced by this same change. Reviewer note: this change touches governance files, so the standing merge authority does not cover it; its merge rests on the owner's explicit answer 4 ("create the files and commit to main").

## Next recommended action

1. Phase 0 (ERP-ROADMAP.md): post-merge checks on the owner's Windows machine, and `npm run migrate` + grants on `erp_local` (needs owner approval: it drops `ai_audit_log`); GitHub reconnect and push (Q-001); branch cleanup (Q-002); review of `chore/claude-code-permission-guardrails` (Q-003).
2. Ask the owner the Phase 1 and Phase 2 questions (Q-004, Q-010 to Q-016). Slice 1A can start before the answers (lengths and times as settings); the password-reset method waits for Q-012 and two-step login for Q-014.

---

## Previous handoff — MERGE-004 (AI-REMOVE-001 + UI-REFRESH-001 + GOV-CLAUDE-ONLY-001 fast-forwarded to main, NOT pushed)

Merge: 2026-12-09, owner approval in the Claude chat ("han kr do"). `chore/remove-ai-assistant` (cb3fba5) was brought into the owner's repository from a bundle and main was fast-forwarded d77ac09 → cb3fba5 (no merge commit; tree identical to the reviewed candidate). The owner's uncommitted GOV-CLAUDE-ONLY-001 edits were backed up to `Claude outputs/pre-merge-backup-2026-12-09/` and replaced by the committed versions. After the merge: working tree clean, no AI file left, all worktrees kept. Post-merge checks on the owner's Windows machine (Node 24, Docker PostgreSQL 17, `npm run migrate` + grants on `erp_local`): NOT RUN. Push: not authorized (GitHub is connected to another account).

Work record — Date: 2026-12-09. Branch: `chore/remove-ai-assistant` (from main d77ac09). Tracks: DEV TRACK + PARALLEL TRACK.
Authority: owner decisions in the Claude chat, 2026-12-09: remove the AI Assistant from the UI and all code; merge `feat/ui-refresh-001` first; drop the `ai_audit_log` table. Push and merge to main: NOT authorized yet. Same-provider review limitation applies (project is Claude only).

### What

| Commit | Content |
|---|---|
| 977d9c1 | docs: Claude-only governance and plan corrections (GOV-CLAUDE-ONLY-001, record below) |
| 872fa69 | merge of `feat/ui-refresh-001` (75437fe, incl. its two unpushed commits). Only conflict: this file. Frontend tree identical to 75437fe, backend identical to main |
| 73a8f52 | AI layer removed from backend, frontend and database — [ADR-0013](../decisions/ADR-0013-remove-ai-layer.md) |
| 95f893f | review fixes: table lock in the migration, `/api/ai/*` 404 test, docs, this record |

DB change: migration `202612090001_remove_ai_audit_log` drops `ai_audit_log` and `ai_reject_audit_mutation()`. It locks the table and refuses to run if the table holds rows. NOT run on the owner's `erp_local`; it runs with the next `npm run migrate` there, followed by `scripts/runtime-grants.sql`.

### Verification (cloud workspace, Node v24.23.0, disposable PostgreSQL 16 `erp_test`)

| Check | Backend | Frontend |
|---|---|---|
| typecheck / lint / build | PASS / PASS / PASS | PASS / PASS / PASS |
| unit / vitest | 12 files, 502/502 | 28 files, 353/353 |
| integration (real PostgreSQL) | 8 files, 120/120 | — |

Baseline before the removal (872fa69): backend unit 16 / 587, integration 8 / 122, frontend 33 / 459. The drop equals the deleted AI tests (87 unit, 5 integration, 106 frontend) plus 3 new migration tests and 2 new `/api/ai/*` 404 tests. Not run: the owner's Windows / Docker PostgreSQL 17, and a browser check of the screens.

### Independent review (AI-REMOVE-001-QA)

QA/Testing subagent with no implementation involvement, own clone, own runs, on 73a8f52: **PASS**, 0 BLOCKER / 0 MAJOR / 2 MINOR / 5 NOTE. It re-ran every check and the baseline, confirmed no non-AI test or code was removed, probed the migration with and without `--schema` (fresh, empty, non-empty, manual step, re-run, grants) and caught 6 of 6 mutations.
- MINOR-1 (fixed): a row inserted by a still-running old API could slip in between the emptiness check and the DROP — `LOCK TABLE … ACCESS EXCLUSIVE` added.
- MINOR-2 (fixed): this record was missing.
- NOTEs (all addressed): UI-REFRESH-001 note marks the AI panel as removed; unused `shell-root` test id removed; ADR-0013 states that `migrate:check` does not evaluate the guard and how guardrail 7 is respected; `/api/ai/*` 404 test added.
Focused re-review of the fix commit 95f893f (same QA subagent, own clone, all checks re-run): **PASS**. The diff holds only the claimed items, no test was weakened, the lock closes the race (the migration now fails "not empty" and keeps the row), and every number in this record matched its runs. One remaining NOTE, accepted: no automated test covers the lock itself (removing the `LOCK TABLE` line still passes the three migration tests).

### Open

- `feat/ai-s03-transfer-tools` is obsolete (ADR-0013); branch kept.
- Open owner decisions: docs/decisions/2026-12-08-claude-only-development.md, "Open items".

### Next recommended action

1. On the owner's Windows machine: backend and frontend checks, then `npm run migrate` and `scripts/runtime-grants.sql` on `erp_local`.
2. Push main when the owner reconnects GitHub with the `sajidmehdi0055` account.
3. Owner discussion of the open items in docs/decisions/2026-12-08-claude-only-development.md.

---

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
