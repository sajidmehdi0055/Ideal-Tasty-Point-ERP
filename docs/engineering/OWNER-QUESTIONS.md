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

### Q-011 — Failed logins
- Blocks: Phase 1A.
- Question: after how many wrong passwords is an account locked, and how is it unlocked?
- Options: (a) 5 tries, locked 15 minutes, then automatic; (b) 5 tries, locked until an Owner unlocks; (c) other.
- Recommendation: (a) for staff; Owners can also unlock at once.

### Q-013 — Staying logged in
- Blocks: Phase 1A.
- Question: how long does a login last, and is there an automatic logout after inactivity on shared computers?
- Recommendation: logout after 30 minutes without activity on store and kitchen computers; one working day at most for any login.

### Q-014 — Two-step login for Owners
- Blocks: nothing if postponed.
- Question: add two-step login (an authenticator app code) for the three Owners now, or later?
- Recommendation: later, after the Store pilot.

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

### Q-027 — Owner-only actions in the permission matrix
- Blocks: nothing (defaults keep today's rule).
- Question: deactivating a supplier and deactivating a stock location are Owner-only by earlier decisions, so the permission matrix keeps them locked. Should the Owners be able to give these two to a Manager or Store Keeper too?
- Recommendation: keep them Owner-only for now.

### Q-028 (remainder) — Deactivating "Generic / No Brand"
- Question: brand names can no longer be changed (answered). May "Generic / No Brand" still be deactivated?
- Recommendation: no, keep it always active, because items without a brand use it.

## Answered

| ID | Decision | Date | Record |
|---|---|---|---|
| Q-048 | Run the ERP now on one restaurant PC as server (10 PCs, one becomes server; UPS present); move to an online VPS when complete; Hostinger website hosting kept for the website | 2026-12-10 | [ADR-0022](../decisions/ADR-0022-local-server-first.md) |
| Q-047 | A transfer from a demand line is cancelled after the line's remainder was closed: "4 kg dobara khula ho" — the cancelled quantity is open again (send or close it again with a reason); the closed remainder stays closed | 2026-12-09 | ADR-0019 (update 4) |
| Q-046 | Opening stock, a plus adjustment or a stock-count gain of an approval item at a kitchen or kitchen freezer: "Sirf Owner/Manager" (other roles refused even with the permissions) | 2026-12-09 | ADR-0019 (update 3) |
| Q-044 | Notifications (P1): six first events; approvals to every authorised person at once; escalation built but off by default; short lock-screen text; approve directly from the lock screen (approver's own login on that phone, phone lock as Owner policy, audited "from notification"); WhatsApp / SMS after the pilot; 30-minute logout kept except approval phones (12 h idle, 7 days max, Owner can end) | 2026-12-09 | docs/engineering/phase-p1-notifications-design.md §15 |
| Q-043 | Recovery app collects from credit customers; rider cash is collected at the POS counter | 2026-12-09 | ADR-0020 (update) |
| Q-042 | Notifications right after kitchen demand, before the store pilot | 2026-12-09 | ADR-0020 (update) |
| Q-041 | Phone apps start as installable web apps | 2026-12-09 | ADR-0020 (update) |
| Q-040 | Local server in the restaurant + hosted server with two-way sync | 2026-12-09 | ADR-0020 (update) |
| Q-039 | Plan v2: hosted server with offline work, fastest notifications with approvals, POS + Waiter + Kitchen screen first, Purchaser app (assigned POs, no stock, last two prices by permission, rate / qty / shop / bill photo, advance cash), built after POS / Waiter | 2026-12-09 | [ADR-0020](../decisions/ADR-0020-plan-v2-platform-modules-purchaser-app.md) |
| Q-038 | No upper limit on receiving more than was sent on a transfer (permission, reason, confirmation, audit) | 2026-12-09 | ADR-0019 (update 2) |
| Q-037 | Approval items cannot be received from a supplier directly at a kitchen; received at a store, then demand | 2026-12-09 | ADR-0019 (update 2) |
| Q-036 | Kitchen demand and count details OQ-1 to OQ-11 (kitchen freezers count as kitchen, blind count, partial counts, approvals final, Store Keeper starting permissions, etc.) — all as recommended | 2026-12-09 | ADR-0019 (update) |
| Q-032 | Kitchen demand: items carry a yes/no "needs approval" setting; approval items go to a kitchen only through an approved demand, others can be sent directly | 2026-12-09 | [ADR-0019](../decisions/ADR-0019-kitchen-demand-and-stock-count.md) |
| Q-033 | Demands are created by a new Kitchen login; Manager or Owner approves | 2026-12-09 | ADR-0019 |
| Q-034 | Store sends what is available; the rest of a demand stays open | 2026-12-09 | ADR-0019 |
| Q-035 | Stock count: Store Keeper counts, Manager / Owner finalises the difference | 2026-12-09 | ADR-0019 |
| Q-031 | Stock may go below zero on transfer send and when more is received than sent; warning before saving; minus list for Owner/Manager | 2026-12-09 | [ADR-0018](../decisions/ADR-0018-negative-stock-transfers.md) |
| Q-028 | Brand names can never be changed after creation (all brands) | 2026-12-09 | [ADR-0016](../decisions/ADR-0016-owner-rules-brand-inactive-transfer-receive.md) |
| Q-029 | Inactive items and suppliers (and other inactive masters) cannot be chosen in new records | 2026-12-09 | ADR-0016 |
| Q-030 | Transfer receive: received quantity filled in automatically, plus a field the Store Keeper changes; reason when different | 2026-12-09 | ADR-0016 |
| Q-004 | Figma optional: build screens from the design system; owner approves from screenshots or the live screen | 2026-12-09 | [ADR-0014](../decisions/ADR-0014-identity-login-sessions.md) |
| Q-010 | Minimum password length 8 (owner's example); a setting | 2026-12-09 | ADR-0014 |
| Q-012 | Owner sets a temporary password, changed at next login; the Owner types it (not stored in code) | 2026-12-09 | ADR-0014 |
| Q-015 | Roles: Owner, Manager, Store Keeper | 2026-12-09 | ADR-0014 |
| Q-016 | The Owners assign permissions themselves → Phase 1B builds an Owner-editable permission matrix. The ADR-0008 vs code mismatch on UOM / Brand deactivation is settled by that matrix | 2026-12-09 | ADR-0014 |
| — | Development uses Claude only | 2026-12-08 | [2026-12-08-claude-only-development.md](../decisions/2026-12-08-claude-only-development.md) |
| — | AI Assistant removed from the ERP; `ai_audit_log` dropped | 2026-12-09 | [ADR-0013](../decisions/ADR-0013-remove-ai-layer.md) |
| — | Store (Inventory) first; Master merges after QA and review pass; team and roadmap files committed | 2026-12-09 | [2026-12-09-team-roadmap-merge-authority.md](../decisions/2026-12-09-team-roadmap-merge-authority.md) |
