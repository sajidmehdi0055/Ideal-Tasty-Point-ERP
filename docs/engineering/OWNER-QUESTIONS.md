# Owner Questions

The Master keeps this list. Every business decision the work needs is recorded here before it is asked, so a stopped task can resume once it is answered. The Master asks the owner in Roman Urdu, a few questions at a time, with a recommendation. Answers are recorded in docs/decisions/ and the question moves to "Answered".

A recommendation is the Master's proposal, not an approved rule.

## Open

### Q-001 — GitHub account
- Blocks: pushing main to GitHub (Phase 0); running the team in a Claude Code project.
- Question: Claude's GitHub connection uses a different GitHub account, but the ERP repository belongs to `sajidmehdi0055`. Reconnect GitHub in Claude (claude.ai/customize/connectors) with `sajidmehdi0055` and give the Claude GitHub App access to `Ideal-Tasty-Point-ERP`?
- Also: the repository is public; make it private?
- Recommendation: reconnect with `sajidmehdi0055`, then make the repository private.

### Q-002 — Old branches and worktree folders
- Blocks: nothing; housekeeping.
- Question: delete branches already merged into main, the obsolete `feat/ai-s03-transfer-tools`, the old `codex/*` and `cursor/*` branches, and the stale worktree folders in Documents?
- Note: `codex/docs-roman-urdu-figma-brief` is not merged (two documents only).
- Recommendation: delete all merged and obsolete branches and folders; keep `codex/docs-roman-urdu-figma-brief` until its two documents are checked.

### Q-003 — Claude Code permission rules branch
- Status: not asked yet. The Master first reviews `chore/claude-code-permission-guardrails` against the new merge authority and then asks.

### Q-004 — Figma for new screens
- Blocks: Phase 2B to 2F.
- Question: must every new screen first be designed and approved in Figma, or may screens be built directly from the existing design system and approved from screenshots or the live screen?
- Recommendation: Figma optional. Build from the design system; the owner approves from screenshots. Use Figma only for a new kind of screen (for example the POS order screen).

### Q-010 — Password rules
- Blocks: Phase 1A.
- Question: minimum password length and any other rules?
- Options: (a) at least 8 characters, nothing else; (b) at least 10 with letters and numbers; (c) other.
- Recommendation: (a), plus a block on very common passwords.

### Q-011 — Failed logins
- Blocks: Phase 1A.
- Question: after how many wrong passwords is an account locked, and how is it unlocked?
- Options: (a) 5 tries, locked 15 minutes, then automatic; (b) 5 tries, locked until an Owner unlocks; (c) other.
- Recommendation: (a) for staff; Owners can also unlock at once.

### Q-012 — Forgotten password
- Blocks: Phase 1A.
- Question: how does a user who forgot the password get back in?
- Options: (a) an Owner (or Manager) sets a temporary password, which must be changed at next login; (b) code by email; (c) code by SMS.
- Recommendation: (a). It needs no email or SMS service.

### Q-013 — Staying logged in
- Blocks: Phase 1A.
- Question: how long does a login last, and is there an automatic logout after inactivity on shared computers?
- Recommendation: logout after 30 minutes without activity on store and kitchen computers; one working day at most for any login.

### Q-014 — Two-step login for Owners
- Blocks: nothing if postponed.
- Question: add two-step login (an authenticator app code) for the three Owners now, or later?
- Recommendation: later, after the Store pilot.

### Q-015 — Roles in the first release
- Blocks: Phase 1B.
- Question: which roles are needed for the Store go-live?
- Recommendation: Owner (three people, equal), Manager, Store Keeper. Kitchen, cashier, rider and other roles come with their modules.

### Q-016 — Who may do what in Inventory
- Blocks: Phase 1B (open decision B-09).
- Already decided: Owners and Managers create and edit items, and only an Owner may deactivate / archive an item (ADR-0001; archive is not built yet, Phase 4D). In the current code only an Owner may deactivate a supplier or a stock location; every other Inventory action, viewing included, is open to Owner and Manager only, so a Store Keeper can do nothing yet.
- Mismatch to settle at the same time: ADR-0008 D-01 says changing the active status of a unit (UOM) or a brand is Owner-only, but the code lets a Manager do it (pack variants too). Which is right?
- Question: what may a Store Keeper do?
- Proposal to confirm or change (based on current practice INV-01: the Store Keeper receives goods and manages stock in and out):

| Action | Owner | Manager | Store Keeper (proposal) |
|---|---|---|---|
| View items, stock, movements, suppliers, rates | yes | yes | yes |
| Receive goods (direct or against a PO) | yes | yes | yes |
| Send and receive stock transfers | yes | yes | yes |
| Cancel a transfer before receipt | yes | yes | no |
| Create / edit purchase orders | yes | yes | no |
| Stock adjustment, opening stock | yes | yes | no |
| Create / edit items, units, brands, pack variants, suppliers, locations | yes | yes | no |

### Q-020 — Where the ERP runs
- Blocks: Phase 3D.
- Question: for go-live, should the ERP run on one computer inside the restaurant (works without internet, needs a backup routine) or on a rented cloud server (needs internet, reachable from anywhere)?
- Recommendation: decide after Phase 2; the Master will prepare a short comparison with costs.

### Q-021 — Data from Candela
- Blocks: Phase 3A.
- Question: can items, units, brands and suppliers be exported from Candela (and Mahir) to Excel or CSV? Who can do the export?

### Q-022 — Backups
- Blocks: Phase 3C.
- Question: how often to back up, how long to keep backups, and where to keep a copy outside the restaurant (for example a USB drive taken home, or Google Drive)?

### Q-023 — Candela during the pilot
- Blocks: go-live planning.
- Question: keep Candela running in parallel during the Store pilot, or switch the store to the ERP from day one?

### Q-024 — The `restaurant-cash-control` repository
- Blocks: Phase 5 planning only.
- Question: is this (delivery counter, live board, rider app) a separate system that keeps running, or should it later become part of the ERP?

### Q-025 — Inventory module boundary
- Blocks: Phase 5 (a second module must not start before boundaries are approved, docs/architecture/MODULE-BOUNDARIES.md).
- Question: approve the Inventory module boundary (draft: docs/architecture/inventory-module-boundary.md, to be updated by the Architect to match what S-01 to S-07 built)?
- Recommendation: the Architect updates the draft during Phase 4; the owner approves it before Phase 5.

### Q-026 — Next module after Inventory
- Blocks: Phase 5.
- Question: after the Store pilot, which module comes next: POS, Kitchen display, Production, Accounts, HR, Delivery or CRM?
- Recommendation: ask after the pilot, together with Q-024.

## Answered

| ID | Decision | Date | Record |
|---|---|---|---|
| — | Development uses Claude only | 2026-12-08 | [2026-12-08-claude-only-development.md](../decisions/2026-12-08-claude-only-development.md) |
| — | AI Assistant removed from the ERP; `ai_audit_log` dropped | 2026-12-09 | [ADR-0013](../decisions/ADR-0013-remove-ai-layer.md) |
| — | Store (Inventory) first; Master merges after QA and review pass; team and roadmap files committed | 2026-12-09 | [2026-12-09-team-roadmap-merge-authority.md](../decisions/2026-12-09-team-roadmap-merge-authority.md) |
