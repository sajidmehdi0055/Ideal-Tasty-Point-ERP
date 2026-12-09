# POS + Waiter app + Kitchen screen

Status: **planned** (module 1 in ADR-0020 D-04). Requirements interview not started; nothing here is approved yet. Folder convention: [docs/modules/README.md](../README.md).

## Known so far

- Order: first module after Inventory and the platform pieces ([ADR-0020](../../decisions/ADR-0020-plan-v2-platform-modules-purchaser-app.md) D-04).
- Roadmap note: orders core; a sale reduces stock by recipe without double counting (design with the owner).
- Rider cash is collected at the POS / counter (ADR-0020, answer to Q-043).
- Apps start as installable web apps (Q-041) and use the local restaurant server when offline (Q-040).

## Next step

Requirements interview (module discussion chat or the Requirements Analyst), then the module boundary in [MODULE-BOUNDARIES.md](../../architecture/MODULE-BOUNDARIES.md), then slices in [ERP-ROADMAP.md](../../engineering/ERP-ROADMAP.md) Phase 5.
