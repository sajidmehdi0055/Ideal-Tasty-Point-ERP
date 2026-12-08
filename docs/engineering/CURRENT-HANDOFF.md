# Current Handoff — IDENTITY-1A (login, sessions, user management) — fast-forwarded to main 614b6fd in the cloud workspace; NOT yet on the owner's computer, NOT pushed

Date: 2026-12-09. Branch: `feat/identity-1a` (from main d715bac). Tracks: DEV + PARALLEL (backend and frontend in parallel worktrees).
Authority: roadmap Phase 1A (ERP-ROADMAP.md) and owner answers 2026-12-09 recorded in [ADR-0014](../decisions/ADR-0014-identity-login-sessions.md). Merge under AGENTS.md "Standing merge authority" (no governance file changed; no new dependency; additive migration not run on any real database).

## What

- Backend `backend/src/identity/`: users, scrypt passwords, HS256 access token, rotating refresh cookie with full history, 30 s grace for parallel tabs, lockout (login and change-password), must-change-password gate, Owner-only user management, append-only security log `identity_audit`, real AuthContext provider in `server.ts`, `npm run user:create-owner`. Migration `202612090002_identity_users_sessions` (additive).
- Frontend: Login, forced and voluntary change password, user menu, Administration → Users (Owner only), 401 → refresh → retry with Web Locks, dev identity removed. Inventory permission rule unchanged (Owner / Manager; Store Keeper gets no access until 1B).
- Contract: [identity-1a-contract.md](identity-1a-contract.md).

## Verification (cloud workspace, Node 24.23, PostgreSQL 16)

| Check | Backend | Frontend |
|---|---|---|
| typecheck / lint / build | PASS | PASS |
| tests | unit 15 files / 622; integration 9 / 137 | 32 files / 441 |

Baseline d715bac: backend unit 12 / 502, integration 8 / 120; frontend 28 / 353. End-to-end on a throwaway database with the real backend and the Vite frontend in Chromium: first Owner created through the real CLI (password not echoed), wrong-password message, login, reload keeps the session, add user, logout, Store Keeper forced password change, Store Keeper no-access screens, three tabs opened at once stay signed in.

## Independent review

- QA (own clone, live server, Playwright, mutations) on f942906: FAIL, 2 MAJOR (refresh theft detection covered one rotation only; parallel tabs over plain HTTP logged users out). Security on f942906: FAIL, 1 MAJOR (wrong current password on change-password not counted toward lockout) + 6 MINOR.
- All fixed (full refresh history, 30 s grace, change-password lockout, NUL usernames, audit grant without `occurred_at`, actor role/branch in the log, no stored invalid usernames, `CANNOT_RESET_SELF`, secret checked in bytes, Secure-cookie warning). Security found two more MINOR edges in the grace window around password changes; both fixed.
- Final: QA **PASS** on 614b6fd (all checks + live probes); Security **PASS** on 614b6fd. Deferred NOTEs in ADR-0014: Owner re-authentication before resetting another Owner, `__Host-` cookie prefix and mandatory Secure (with Q-020), per-IP rate limiting / `trustProxy`, retention of the refresh history.

## Owner setup (not run)

`erp_local` was not touched. To use login there (owner approval needed for the migration): stop the API → `npm run migrate` → re-run `scripts/runtime-grants.sql` → add `AUTH_JWT_SECRET` to `backend/.env` → `npm run user:create-owner` → start the API. Details: backend/README.md "Login and users (ADR-0014)".

## Next recommended action

1. Bring main 614b6fd onto the owner's computer (fast-forward from the bundle) when it is online.
2. Phase 1B: Owner-editable permission matrix (ADR-0014, Q-016 answer).
3. Phase 2 screens can start in parallel (Q-004 answered: no Figma).

---

## Previous handoff — GOV-TEAM-001 (agent team, roadmap, owner-question log, Master merge authority) — fast-forwarded to main 0df1c57, NOT pushed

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

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
