# 2026-12-20 — Lean slice rules (fewer agents, short contracts, full tests once)

Status: Accepted (owner decision, PKQ-154)

## Context

The owner's usage is limited and he asked for fewer tokens. In the Master chat on 2026-12-20 (22:27 Asia/Karachi) he wrote:

> "Agents ka qaida update karo (meri manzoori hai): reports jaise chhote, sirf dikhane wale hisson mein ek builder aur ek combined reviewer kaafi hai; Architect sirf migration par, Requirements agent sirf jab main kahun; contracts chhote rakho; poore tests ek dafa aakhir mein; QA bani hui screen ki tasveer manzoor design se milaye. Paise wale hisson par do reviewer wala qaida waisa hi rahe."

## Decision

The rules are in AGENTS.md, "Lean slice rules". The process documents and `.claude/agents/` files follow them.

Set by the owner: one builder and one combined reviewer for small display-only slices; Architect only with a migration; Requirements agent only on his request; short contracts; full tests once at the end; the built screen's picture compared with the approved design; two reviewers for money unchanged.

Set by the Master to make the rules workable (DEFAULT, the owner may change them):

- "Display-only" means only reading and showing existing data: no migration, no write, no changed calculation, no permission change except an owner-approved permission to view the screen. A report that shows Rs figures counts as display-only; in doubt, the money rule applies.
- The independent reviewer runs the full tests, not the builder. They run again after a fix only if it touches a migration, money or shared code.
- If no screenshot can be taken, the check is BLOCKED.

## Consequences

- Fewer agents and test runs per slice. A break outside the changed part is found at the review instead of during the build.
- Unchanged: gate 4 of "Standing merge authority" (money: two separate reviewers), the reviewer's independence, no open BLOCKER or MAJOR, fast-forward merge only.
- Extends [2026-12-14-combined-review-gate.md](2026-12-14-combined-review-gate.md); replaces nothing in it.
