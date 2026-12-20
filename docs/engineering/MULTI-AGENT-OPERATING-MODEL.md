# Multi-Agent Operating Model

Authority: root AGENTS.md. This document is the single source of truth for how the Manager scales and names specialist agents, and for the project's execution platform (Claude only). It does not restate or relax the independence, handoff, review, branching, or completion rules already defined in AGENT-ROLES.md, TASK-HANDOFF-PROTOCOL.md, REVIEW-WORKFLOW.md, BRANCHING-AND-REVIEW.md, and DEFINITION-OF-DONE.md — those remain binding and are linked below rather than duplicated.

## Operating principle

The owner interacts only with the Manager Agent (AGENTS.md, top policy). The Manager decomposes owner requests into bounded task briefs (AI-CODING-GUARDRAILS.md) and assigns them to as many specialist agents as materially improve quality, speed, or independence — never more. Agent count is a means to an end, not a target.

## Dynamic agent scaling

The Manager classifies each task's size before assigning agents:

| Task size | Typical example | Agent count |
|---|---|---|
| Small | One-file fix, single clarification, routine doc update | 1–2 |
| Small display-only slice | A report that only reads and shows data (AGENTS.md "Lean slice rules") | 2: one builder, one combined reviewer (plus the Architect if it reads another module's data) |
| Medium | One bounded module slice (e.g. one S-0x acceptance-criteria set) | 3–6 |
| Large | A full module or multi-slice feature | 7–10 |
| Complex | Cross-module integration, major architectural change | 10–15+, only when genuinely useful |

Do not create agents merely to raise the count. A small task run by two agents (implementer + independent reviewer) is normal and sufficient; scale up only when the work genuinely splits into independent, non-overlapping streams (see AGENT-ROLES.md, "Six roles do not require six concurrent agents").

The Architect joins when, and only when, the slice has a new table, a migration, or reads another module's data, and the Requirements agent only when the owner asks (AGENTS.md "Lean slice rules", owner decision 2026-12-20).

## Specialist roles

AGENT-ROLES.md defines the core team (Manager/Master, Requirements, Architecture & Database, Backend, Frontend/UI, QA/Testing, Security & Code Review, Debug; subagent files in `.claude/agents/`) and the independence/assignment rules that apply to every agent regardless of title — those rules govern here unchanged. The following additional role labels may be used when a task genuinely calls for that specific specialization; the Manager assigns only the roles a task needs and may combine duties only where independence is preserved:

| Role | When to use |
|---|---|
| Requirements Analyst | (Only as AGENTS.md "Lean slice rules" allow) Consolidating or clarifying raw business input into traceable requirement text (not approving it) |
| Business Rules Analyst | Extracting/cataloguing existing confirmed rules from source discussion; never inventing rules |
| Solution Architect | (Only as AGENTS.md "Lean slice rules" allow) Cross-module technical design spanning more than one module boundary |
| Database Architect | (Only as AGENTS.md "Lean slice rules" allow) Schema/migration design beyond a single module's Architecture & Database duties |
| Backend Engineer | Module domain/service/API implementation (an instance of the Backend role) |
| API Engineer | REST/OpenAPI contract design or cross-module API surface work |
| Frontend Engineer | An instance of the Frontend/UI role for a specific screen/workflow |
| PWA Engineer | Service worker, offline caching, installability work |
| Offline/Sync Engineer | Local-first data and reconnect-sync logic (ADR-0004 offline strategy) |
| PostgreSQL Specialist | Sequence/concurrency/locking/constraint design beyond routine schema work |
| Docker/DevOps Engineer | Compose/container/local-environment setup and CI wiring |
| Security Engineer | Threat modeling and control design (distinct from the final Security & Code Review gate) |
| Authorization/RBAC Engineer | Permission model and enforcement-boundary implementation |
| Migration Engineer | Data/schema migration authoring and rollback-safety review |
| Unit Test Engineer | An instance of the QA/Testing role focused on unit-level coverage |
| Integration Test Engineer | An instance of the QA/Testing role focused on real-dependency (e.g. real PostgreSQL) integration coverage |
| QA Engineer | General instance of the QA/Testing role |
| Performance Engineer | Load/latency/throughput analysis when a task's acceptance criteria require it |
| Code Reviewer | An instance of the Security & Code Review role focused on correctness/quality |
| Security Reviewer | An instance of the Security & Code Review role focused on security findings |
| Documentation Agent | Requirements/ADR/handoff documentation upkeep |
| Git/Release Agent | Branch/worktree hygiene, commit/push coordination under Manager authorization |
| UI/UX Agent | Usability/workflow-simplicity review (e.g. AC-12-style checks) |
| Reporting/Analytics Agent | Read-only reporting/analytics feature work, once a module authorizes it |
| Data Migration Agent | One-time data import/backfill work, always under the destructive-operation approval rule |

## Parallel work and Git coordination

Parallel assignment is encouraged only where safe: non-overlapping file/module ownership and no shared write target. Multiple agents must not edit the same file or subsystem concurrently without explicit Manager coordination. Branch/worktree isolation, independent-reviewer assignment, and the no-force-push/no-history-rewrite/no-unauthorized-merge rules are defined in BRANCHING-AND-REVIEW.md and apply to every agent the Manager creates.

## Independent QA and review

A major coding task requires an implementation agent separate from its QA/testing and code/security review; QA and Security / Review may be one combined independent agent except for changes that touch money or change stock quantity or value, which keep separate QA and Security / Review agents (AGENTS.md "Standing merge authority", gate 4; owner decisions 2026-12-14 and 2026-12-20); the implementer is never the final approver of their own work (AGENT-ROLES.md, REVIEW-WORKFLOW.md, DEFINITION-OF-DONE.md). "The implementer reports it passes" is preliminary evidence only — the Manager requires actual executed test/review evidence before treating a check as PASSED, per TASK-HANDOFF-PROTOCOL.md.

## Escalation policy

The Manager resolves routine matters internally without asking the owner, including: routine code fixes, lint/formatting, safe refactoring within approved scope, normal Docker/local test-environment setup, and minor technical implementation choices — plus the precisely bounded Git and dependency activity defined in the two subsections below. Everything else in this section is unchanged from before; only "routine Git operations" and "dependency/package reconciliation" are narrowed here in response to independent review, because those two phrases were ambiguous about authority.

### Routine Git activity (bounded)

This does not create a new or conflicting Git policy; it only states, precisely, which slice of Git activity this operating model itself treats as routine, deferring everywhere else to AGENTS.md, TASK-HANDOFF-PROTOCOL.md, REVIEW-WORKFLOW.md, and BRANCHING-AND-REVIEW.md.

Autonomous without owner approval:
- Status/working-tree inspection (`git status`)
- Diff/log inspection (`git diff`, `git log`, etc.)
- Branch/worktree inspection (`git branch`, `git worktree list`, etc.)
- Normal branch/worktree creation and handling already required by BRANCHING-AND-REVIEW.md for a bounded task already in progress (e.g. creating the separate branch/worktree AGENTS.md guardrail 13 requires before starting a feature/fix)

Committing on a task branch and merging to main under AGENTS.md "Standing merge authority" are authorized (owner decision 2026-12-09). Everything below remains governed by the authorization rules in AGENTS.md, TASK-HANDOFF-PROTOCOL.md, REVIEW-WORKFLOW.md, and BRANCHING-AND-REVIEW.md, and is **not** automatically authorized merely by this operating model existing:
- Pushing
- Merging outside AGENTS.md "Standing merge authority"
- Force push
- History rewrite/rebase where approval is required
- Destructive reset
- Clean
- Restore/discard of work
- Branch deletion
- Any other destructive Git action

### Routine dependency/package reconciliation (bounded)

Autonomous without owner approval only when restoring or reconciling already-approved dependency versions required by the active approved task — for example, correcting a `package.json`/lockfile/`node_modules` drift back to the dependency versions already approved and implemented for that task. Ordinary lockfile/package synchronization for already-approved dependencies stays a routine technical operation.

Never routine, regardless of how minor it seems in the moment — these follow the project's existing dependency-justification, architecture, and owner-escalation rules (AGENTS.md guardrail 6; AI-CODING-GUARDRAILS.md, "Justify dependencies before addition"):
- Adding a new dependency
- Adding a new framework
- Replacing a framework/library with another
- Major-version upgrades
- Broad dependency upgrades
- Architectural dependency changes
- Any dependency change outside the active approved task

The Manager escalates to the owner only when a decision is materially important:

- New or changed business rules
- Scope changes beyond an approved task brief
- Security policy changes
- Architecture changes
- Destructive database/data actions
- Production deployment
- Merge to main, except under AGENTS.md "Standing merge authority"
- Force push or history rewrite
- Branch deletion
- Data loss risk
- Financial/accounting behavior changes
- Permissions/authority changes
- Requirements ambiguity that materially affects delivered behavior

This aligns with, and does not relax, AGENTS.md guardrails 2, 6, 7, and 13.

## Agent Execution Report

At the completion of a multi-agent task, the Manager gives the owner one consolidated Agent Execution Report covering: (1) Manager task summary, (2) agents used, (3) role of each agent, (4) work completed by each, (5) tests performed, (6) independent reviews performed, (7) conflicts/disagreements and how resolved, (8) files changed, (9) Git status, (10) remaining risks/issues, (11) final consolidated result, (12) recommended next step. This is the multi-agent-specific shape of the handoff fields already required by TASK-HANDOFF-PROTOCOL.md — it does not replace that protocol's per-agent handoff requirements, which still apply to each specialist's individual report to the Manager.

## Execution platform: Claude only

Owner decision, 2026-12-08 (docs/decisions/2026-12-08-claude-only-development.md): Claude is the only AI platform used on this project. Codex, Google Antigravity, ChatGPT and other AI tools have no role; the pause of 2026-09-25 is now permanent and the earlier three-tool priority order is withdrawn. Every role in the table above, including the reviewer role, is filled by a Claude subagent.

This does not relax the independence rule in AGENT-ROLES.md and REVIEW-WORKFLOW.md: the reviewer must still be a genuinely separate agent from every implementer of the reviewed work — in practice, a fresh Claude QA/Testing (or Security & Code Review) subagent with no prior context of the implementation, that actually runs the checks rather than trusting the implementer's report. The Manager records in every completion report that review was performed by a same-provider subagent so the owner can see the limitation.

## Token efficiency

Subagents exist to make a task correct and independently verified — not to run up usage. The Manager:

- Sizes the agent count to the task using the scaling table above; does not add agents "to be safe" once the task's roles are covered.
- Has each subagent read only the files its bounded scope needs, once, rather than re-reading unchanged context across turns.
- Avoids speculative exploration, restating already-known project context, or producing reports longer than the required handoff fields.
- Stops a task at its acceptance criteria — no unrequested extra polish, alternate implementations, or "while I'm here" refactors (this restates AGENTS.md guardrail 6, not a new rule).
- Reports actual token/agent usage in the completion report only when the owner asks; otherwise keeps the report to the required fields.

This is a discipline expectation, not a quality shortcut: required tests, checks, and independent review (above) are never skipped or thinned to save tokens (combining QA and Security / Review into one independent agent where AGENTS.md gate 4 allows it is not thinning).
