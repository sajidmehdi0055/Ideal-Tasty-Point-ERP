# Decision — Claude-only development and plan corrections (GOV-CLAUDE-ONLY-001)

- Date and status: 2026-12-08 — Approved (owner instruction).
- Module scope: shared engineering governance (documentation only). No application code, database or dependency change.
- Source: explicit owner instructions in the Claude chat, 2026-12-08 and 2026-12-09 — remove ChatGPT and the other AI tools from development (not from the ERP's own AI Assistant) and correct the plan's mistakes.

## Decision

Claude is the only AI used to plan, build, test and review this project. Codex, Google Antigravity, ChatGPT and any other AI tool have no role in development. The pause of Codex and Google Antigravity (owner instruction 2026-09-25, GOV-MANAGER-SUBAGENT-001) becomes permanent, and the earlier three-tool priority order is withdrawn.

The ERP's own AI Assistant (ADR-0012) was a product feature and was not part of this decision. Update 2026-12-09: the owner then decided to remove it as well — see [ADR-0013](ADR-0013-remove-ai-layer.md).

## Consequences

- The Manager, every specialist and every reviewer is a Claude agent.
- Independence is unchanged: the implementer never approves its own work; a separate Claude QA/Testing or Security & Code Review subagent with no involvement in the implementation runs the checks. This is a same-provider review, not an external one, and every completion report says so.
- Owner coordination, requirements discussion and planning (previously ChatGPT) are done by the Claude Manager, in Roman Urdu by default.

## Corrections made with this decision

| File | Correction |
|---|---|
| AGENTS.md | Claude-only rule; the stale line "Current authorization is documentation/setup only … Do not choose a technology stack" now states slice-by-slice coding authorization and the approved stack (ADR-0004). |
| docs/engineering/MULTI-AGENT-OPERATING-MODEL.md, REVIEW-WORKFLOW.md, AGENT-ROLES.md | "Paused" external tools replaced by the Claude-only platform. |
| CLAUDE.md (new) | Imports AGENTS.md so every Claude session loads the rules. |
| docs/engineering/CURRENT-HANDOFF.md, HANDOFF-ARCHIVE.md (new), TASK-HANDOFF-PROTOCOL.md | Records older than MERGE-003 moved unchanged to the archive (CURRENT-HANDOFF.md had grown to about 195 KB and every new session is told to read it); rule added to keep it short. |
| docs/engineering/inventory-implementation-plan.md | Status update: maps the proposed slices to the slices actually built (the numbers differ) and marks the "coding NOT authorized" header as history. |
| docs/engineering/inventory-open-decisions.md | "No coding currently authorized" marked as historical. |
| docs/engineering/AI-CODING-GUARDRAILS.md | "Current phase authorizes no installation" replaced by a pointer to the dependency rules. |
| docs/engineering/BRANCHING-AND-REVIEW.md | "Unborn repository bootstrap" marked historical. |
| docs/architecture/MODULE-BOUNDARIES.md | Status note: only Inventory is built, its boundary proposal is still a draft, and a boundary must be approved before a second module starts. |
| README.md | Stock transfers no longer listed as missing; merged frontend screens and missing screens listed; archive link. |
| 00-PROJECT-MASTER.md (untracked) | Claude-only section; S-02 to S-07 status, closed gaps and priority list corrected. Previous version kept in `Claude outputs/`. |

## Not changed

- History. Earlier reviews by Codex stay recorded as they happened in HANDOFF-ARCHIVE.md, ADR-0007, 2026-10-03-erp-review-fixes.md and the implementation notes. The ChatGPT conversation stays as the source reference of docs/requirements/inventory-module.md.
- Git branches and worktrees, including the old `codex/*` and `cursor/*` branches. Branch deletion needs separate owner approval.
- Business rules, permissions and approval gates.

## Open items for the owner (not decided here)

Update 2026-12-09: these items are now tracked in [OWNER-QUESTIONS.md](../engineering/OWNER-QUESTIONS.md) (item 1: Q-002; item 2: Q-004; item 3: Q-015 and Q-016; item 4: Q-025; item 5: Q-026; item 6 is resolved).

1. Old `codex/*` and `cursor/*` branches and their stale worktree entries: delete or keep. `codex/docs-roman-urdu-figma-brief` is not merged to main.
2. Figma as mandatory UI source of truth: keep or make optional.
3. Roles: only Owner and Manager exist; Store Keeper and kitchen roles and the permission matrix are open (B-09).
4. Approval of the Inventory module boundary, and boundaries for the next module.
5. Order of the modules after Inventory; no requirements exist yet outside Inventory.
6. Unmerged work: `feat/ui-refresh-001` (last two commits not pushed) and `feat/ai-s03-transfer-tools`. Update 2026-12-09: `feat/ui-refresh-001` is merged on `chore/remove-ai-assistant`, and `feat/ai-s03-transfer-tools` is obsolete (ADR-0013).

## Supersedes

The "paused" wording of GOV-MANAGER-SUBAGENT-001 (2026-09-25) in AGENTS.md, MULTI-AGENT-OPERATING-MODEL.md and REVIEW-WORKFLOW.md. Its independence rules are kept.
