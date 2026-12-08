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
- The order of work is [ERP-ROADMAP.md](../engineering/ERP-ROADMAP.md): Phase 0 setup, Phase 1 login and roles, Phase 2 Inventory screens (in parallel), Phase 3 real data, backup and installation, Store pilot, Phase 4 Inventory completion, Phase 5 next modules. Slice contents and durations are the Master's proposals.
- The owner said the Master gives everyone work and development starts once the plan is made ("... aor develping shoro krtya han. lekin pehlay paln bnao"). The Master reads this, together with answer 4, as authorization to start the slices listed in the roadmap without a separate approval per slice; the Master tells the owner when a slice starts. Work outside the roadmap still needs owner approval. This interpretation was reported to the owner on 2026-12-09 so it can be corrected.
- The Master has the standing merge authority written in AGENTS.md ("Standing merge authority"). It replaces, for merges to main only, the earlier rule that every merge needed a separate owner approval.
- Owner questions are kept in [OWNER-QUESTIONS.md](../engineering/OWNER-QUESTIONS.md); a task that needs an answer stops while the Master continues with unblocked work.

## Changed with this decision

AGENTS.md; docs/architecture/ARCHITECTURE.md; docs/engineering/AGENT-ROLES.md, MULTI-AGENT-OPERATING-MODEL.md, BRANCHING-AND-REVIEW.md, REVIEW-WORKFLOW.md, TASK-HANDOFF-PROTOCOL.md, DEFINITION-OF-DONE.md, AI-CODING-GUARDRAILS.md (merge wording); README.md; CURRENT-HANDOFF.md; new: `.claude/agents/` (7 files), ERP-ROADMAP.md, OWNER-QUESTIONS.md, this record.

## Not changed

Business rules and their approval; the destructive-data rule (guardrail 7); the dependency rule; independence of review (the implementer never approves its own work); pushing, deployment, branch deletion and real-data operations still need the owner.

## Supersedes

For merges to main: the "owner approval → controlled merge" step in the owner's project master file (section 8) and the merge-authorization wording in the files listed above. For starting work: the rule "each slice needs its own approved scope and owner authorization" (AGENTS.md, ARCHITECTURE.md), now replaced by the roadmap authorization above. The 2026-12-08 open items are carried into OWNER-QUESTIONS.md (Q-002, Q-004, Q-015, Q-016, Q-025, Q-026).
