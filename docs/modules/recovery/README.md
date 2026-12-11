# Recovery app

Status: **planned** (module 5 in ADR-0020 D-04). Requirements interview not started; nothing here is approved yet. Folder convention: [docs/modules/README.md](../README.md).

## Known so far

- Collects money from credit (udhaar) customers ([ADR-0020](../../decisions/ADR-0020-plan-v2-platform-modules-purchaser-app.md), answer to Q-043). Not rider cash (that is the POS counter).
- Credit goes only to customers who are allowed credit, within each one's limit; above it only with an Owner's or Manager's approval (owner, PKQ-08 and PKQ-32, 2026-12-11). Until this module exists, the POS keeps the credit customers, limits and credit accounts (DEFAULT, Master; [plan](../../engineering/pos-kds-purchaser-plan.md) R-47, [MODULE-BOUNDARIES.md](../../architecture/MODULE-BOUNDARIES.md)); this module takes them over later. Until then collection is taken at the POS, and each customer's old balance is entered once before the trial (owner, PKQ-34, 2026-12-11).

## Next step

Requirements interview (module discussion chat or the Requirements Analyst), then the module boundary in [MODULE-BOUNDARIES.md](../../architecture/MODULE-BOUNDARIES.md), then slices in [ERP-ROADMAP.md](../../engineering/ERP-ROADMAP.md) Phase 5.
