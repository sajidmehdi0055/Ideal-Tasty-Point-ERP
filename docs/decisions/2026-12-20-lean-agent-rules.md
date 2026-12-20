# 2026-12-20 — Lean slice rules (fewer agents, short contracts, full tests once)

Status: Accepted (owner decision, PKQ-154)

## Context

The owner's usage is limited and he asked for fewer tokens. In the Master chat on 2026-12-20 (22:27 Asia/Karachi) he wrote:

> "Agents ka qaida update karo (meri manzoori hai): reports jaise chhote, sirf dikhane wale hisson mein ek builder aur ek combined reviewer kaafi hai; Architect sirf migration par, Requirements agent sirf jab main kahun; contracts chhote rakho; poore tests ek dafa aakhir mein; QA bani hui screen ki tasveer manzoor design se milaye. Paise wale hisson par do reviewer wala qaida waisa hi rahe."

One minute later he added three conditions:

> "Teen shartein bhi likho: (1) stock ki miqdar ya qeemat badalne wale hisse do reviewer se guzren; (2) nayi table, migration ya doosre module ka data parhne par Architect lazmi; (3) poore tests main ko branch mein milane ke baad, merge se theek pehle chalen."

## Decision

The rules are in AGENTS.md, "Lean slice rules". The process documents and `.claude/agents/` files follow them.

Set by the owner: one builder and one combined reviewer for small display-only slices; Architect required with a new table, a migration or reading another module's data, and not used otherwise; Requirements agent only on his request; short contracts; full tests at the end, right before the merge, after main was brought into the branch; the built screen's picture compared with the approved design; two reviewers for money unchanged, and now also for changes to stock quantity or stock value.

Set by the Master to make the rules workable (DEFAULT, the owner may change them):

- "Display-only" means only reading and showing existing data: no new table or migration, no write, no changed calculation, no permission change except an owner-approved permission to view the screen. A report that shows Rs or stock figures counts as display-only; in doubt, two reviewers.
- The independent reviewer runs the full tests, not the builder. If the commit changes after that run, or main moves again, they run again before the merge.
- If no screenshot can be taken, the check is BLOCKED.

## Consequences

- Fewer agents and test runs per slice. A break outside the changed part is found at the review instead of during the build.
- A display-only report that reads another module's data has an Architect step as well.
- Unchanged: the money part of gate 4 (two separate reviewers), the reviewer's independence, no open BLOCKER or MAJOR, fast-forward merge only.
- Extends [2026-12-14-combined-review-gate.md](2026-12-14-combined-review-gate.md); its exception for money now also covers stock quantity and stock value.
