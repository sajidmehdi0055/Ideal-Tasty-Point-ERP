# 2026-12-14 — Combined QA + Security review gate (token discipline)

Status: Accepted (owner decision); extended 2026-12-20 by [2026-12-20-lean-agent-rules.md](2026-12-20-lean-agent-rules.md) (two reviewers also for changes to stock quantity or value)

## Context

On 2026-12-14 the owner saw that a third of his weekly usage was spent, largely on parallel build and review agents. Each slice had two separate first reviews (QA, Security / Review) and further re-checks. The Master proposed combining the gates except for money-related changes. The owner approved: "hn theik ha badal do" (2026-12-14, 00:15 Asia/Karachi), in reply to the question whether AGENTS.md should require two separate reviews only for money-related work and one combined review for the rest.

## Decision

- AGENTS.md "Standing merge authority", gate 4, now allows one independent agent (never an implementer) to cover gates 3 (QA) and 4 (Security / Review) together in one combined review.
- Exception: a change that touches money — payments, bills, refunds, discounts, cancellations, shifts and cash, customer credit, rider money, day close, or the permissions and approvals that control them — keeps two separate reviewers.
- Re-checks after fixes, and the re-check of a new head after main was merged in, may always be one combined agent limited to what changed.
- Documentation-only changes: one independent reviewer, as before.
- Unchanged: the reviewer is independent of the implementers; all required checks must run; no BLOCKER or MAJOR may be open; fast-forward merge only.

## Consequences

- About half the review cost for non-money slices (for example recipes, purchaser screens, installation scripts).
- Slightly higher chance that one reviewer misses something; mitigated by keeping two reviewers for money and by the store trial.
- The reviewers remain the same provider (Claude) as the implementers; completion reports keep saying so.
