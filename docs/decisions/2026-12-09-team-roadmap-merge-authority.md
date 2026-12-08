# Decision — Agent team, roadmap order and Master merge authority (GOV-TEAM-001)

- Date and status: 2026-12-09 — Approved (owner instructions and answers in the Claude chat).
- Module scope: shared engineering governance (documentation and agent configuration only). No application code, database or dependency change.

## Owner instructions and answers (2026-12-09)

1. "Make a plan; make a master agent and sub-agents for coding, UI, backend, QA and whatever else is needed; the master gives everyone work and the others do their own work." Then: "Make an agent for debugging."
2. Question "What should run in the restaurant first?" — answer: **Store (Inventory) first** (recommended option).
3. Question "When QA and Review both pass a task, who decides the merge into main?" — answer: **the Master merges by itself** (recommended option); business rules, data deletion and pushing to GitHub still need the owner.
4. Question "Commit the plan and agent files?" — answer: **create them and commit to main**.

## Decision

- The team is the Master (the main Claude session, called "Manager" in AGENTS.md) plus seven specialist subagents defined in `.claude/agents/`: Requirements Analyst, Architect / Database, Backend Engineer, Frontend / UI Engineer, QA / Testing, Security / Review, Debugger.
- The Master is the main session rather than a subagent, because subagents cannot ask the owner questions.
- The order of work is [ERP-ROADMAP.md](../engineering/ERP-ROADMAP.md): Phase 0 setup, Phase 1 login and roles, Phase 2 Inventory screens (in parallel), Phase 3 real data, backup and installation, Store pilot, Phase 4 Inventory completion, Phase 5 next modules.
- The Master has the standing merge authority written in AGENTS.md ("Standing merge authority"). It replaces, for merges to main only, the earlier rule that every merge needed a separate owner approval.
- Owner questions are kept in [OWNER-QUESTIONS.md](../engineering/OWNER-QUESTIONS.md); a task that needs an answer stops while the Master continues with unblocked work.

## Changed with this decision

AGENTS.md; docs/engineering/AGENT-ROLES.md, MULTI-AGENT-OPERATING-MODEL.md, BRANCHING-AND-REVIEW.md, REVIEW-WORKFLOW.md, TASK-HANDOFF-PROTOCOL.md, DEFINITION-OF-DONE.md, AI-CODING-GUARDRAILS.md (merge wording); README.md; CURRENT-HANDOFF.md; new: `.claude/agents/` (7 files), ERP-ROADMAP.md, OWNER-QUESTIONS.md, this record.

## Not changed

Business rules and their approval; the destructive-data rule (guardrail 7); the dependency rule; independence of review (the implementer never approves its own work); pushing, deployment, branch deletion and real-data operations still need the owner.

## Supersedes

For merges to main only: the "owner approval → controlled merge" step in 00-PROJECT-MASTER.md section 8 and the merge-authorization wording in the files listed above. The 2026-12-08 open items are carried into OWNER-QUESTIONS.md.
