# ERP Roadmap and Team Plan

Date: 2026-12-09 (plan v2: [ADR-0020](../decisions/ADR-0020-plan-v2-platform-modules-purchaser-app.md)). Status: the owner approved (Claude chat, 2026-12-09) **Store (Inventory) first**, the phase order below, the start of development, and the Master's merge rule. The split into slices, their contents and durations are the Master's proposals and may change. Decision record: [2026-12-09-team-roadmap-merge-authority.md](../decisions/2026-12-09-team-roadmap-merge-authority.md).

This roadmap fixes the order of work. It does not approve business rules: every phase lists the owner decisions it needs, and those are asked through [OWNER-QUESTIONS.md](OWNER-QUESTIONS.md).

## 1. First goal

The Store Keeper runs the daily store work in the ERP: receiving goods, moving stock between stores, freezers and kitchens, and seeing correct balances, with each person logged in under their own account. POS and the other modules follow after that.

## 2. Team

| Agent | Defined in | Role |
|---|---|---|
| Master (Manager) | AGENTS.md (the main Claude session) | Talks to the owner in Roman Urdu, plans, writes task briefs, assigns agents, merges, reports |
| Requirements Analyst | `.claude/agents/requirements-analyst.md` | Scope and acceptance criteria; drafts owner questions |
| Architect / Database | `.claude/agents/architect-database.md` | Schema, migrations, grants, contracts, ADR drafts |
| Backend Engineer | `.claude/agents/backend-engineer.md` | API, services, permissions, backend tests |
| Frontend / UI Engineer | `.claude/agents/frontend-engineer.md` | Screens from the design system, frontend tests |
| QA / Testing | `.claude/agents/qa-tester.md` | Independent verification in its own clone; runs every check |
| Security / Review | `.claude/agents/security-reviewer.md` | Independent final review before merge |
| Debugger | `.claude/agents/debugger.md` | Reproduces bugs, proves the cause with a failing test, smallest fix |

The Master is the main session, not a subagent, because only the main session can ask the owner questions. Roles and independence rules: [AGENT-ROLES.md](AGENT-ROLES.md).

## 3. How one task runs

1. **Brief.** The Master writes the task brief (TASK-HANDOFF-PROTOCOL.md): objective, branch, allowed files, acceptance criteria, implementer, QA, reviewer. Unclear business behaviour goes to the owner through OWNER-QUESTIONS.md; the Requirements Analyst is used only when the owner asks.
2. **Design.** If the slice has a new table, a migration, or reads another module's data, the Architect goes first; otherwise the Master writes the (short) contract.
3. **Build.** Backend and Frontend work in parallel on separate branches or worktrees when their files do not overlap; each commits on its own branch. A small display-only slice has one builder for both.
4. **Verify.** QA runs the checks in its own clone and compares each new or changed screen with the approved design; Security/Review reviews the exact commit. One combined reviewer may do both except for changes to money or to stock quantity / value (AGENTS.md gate 4). None has worked on it.
5. **Fix loop.** Findings go back to the implementer (or the Debugger); QA and Review re-check the fix.
6. **Merge.** When both pass, the Master brings the latest main into the branch, the reviewer runs the full suites on that commit, and the Master merges to main under AGENTS.md "Standing merge authority", records it in CURRENT-HANDOFF.md and reports to the owner in a few lines.

**Owner questions.** A task that needs an owner decision stops at that point; the Master records the question in OWNER-QUESTIONS.md and moves on to work that is not blocked. When the owner answers, the Master records the decision in docs/decisions/ and the stopped task resumes from where it stopped. The Master collects questions and asks them together, in plain Roman Urdu, with a recommendation.

**Where the team runs.** In a chat session the Master works while the owner's message is being handled; it does as much unblocked work as possible in one go and asks the collected questions at the end. Once GitHub is connected for the `sajidmehdi0055` account, the same team can run in a Claude Code project, where threads keep running when the owner's computer is off.

## 4. Phases

### Phase 0 — Setup

| Task | Owner input |
|---|---|
| Team files, this roadmap, OWNER-QUESTIONS.md (done 2026-12-09) | — |
| Post-merge checks on the owner's Windows machine; `npm run migrate` and runtime grants on `erp_local` (drops `ai_audit_log`, ADR-0013) | Owner approval to run on `erp_local`; run on the owner's computer |
| Push main to GitHub | Reconnect GitHub with the `sajidmehdi0055` account (Q-001) |
| Clean up old branches and stale worktree folders | Q-002 |
| Review the unmerged branch `chore/claude-code-permission-guardrails` (290-line `.claude/settings.json` of permission ask-rules) against the new merge authority, then propose keep / change / drop | Q-003 (after the review) |

### Phase 1 — Login and roles (DEV TRACK)

Approved baseline: ADR-0004 (JWT with refresh tokens, RBAC) and ADR-0005 (individual accounts, no shared logins, branch-scoped access, lockout, password reset, optional 2FA for Owners, audit, separate security log).

| Slice | Content | Owner input |
|---|---|---|
| 1A Users and login (ADR-0014) — **done, on main 2026-12-09** | User table, strong password hashing, login / logout, access and refresh tokens, session revoke, failed-login lockout, Owner password reset, user management for Owners, a real AuthContext provider, login and change-password screens, user menu; dev identity switch removed | Q-010, Q-012 answered (ADR-0014); lockout (Q-011) and session times (Q-013) are settings with defaults; two-step login waits for Q-014 |
| 1B Roles and permissions (ADR-0015) | Owner-editable permission matrix (which role may do which action) and per-user overrides (ADR-0005), applied to every existing Inventory action; screen for Owners | Answered: the Owners assign permissions themselves (ADR-0014) |
| 1C Real users in records | Audit and movement records show the real user; closes Stock Ledger gap G-2 (no user on movements) where the data exists | — |

Done when: every staff member logs in with an individual account; every API call uses the real identity; roles are enforced in the backend; QA and Review pass.

### Phase 2 — Inventory screens (PARALLEL TRACK, can run alongside Phase 1)

The backend for all of these is already on main (S-02 to S-07). Screens use the dev identity until Phase 1 is merged.

| Slice | Screen | Backend | Owner input |
|---|---|---|---|
| 2A | Catalog Settings: Brands and Pack variants tabs | S-02 | Owner approval from screenshots (Q-004 answered) |
| 2B | Suppliers | S-03 | Owner approval from screenshots (Q-004 answered: no Figma) |
| 2C | Purchases and Rate comparison | S-03 | Owner approval from screenshots |
| 2D | Purchase Orders (create, edit before first receipt, cancel, close) | S-06 | Owner approval from screenshots |
| 2E | Goods Receiving (direct and against a PO); sends an `Idempotency-Key` so a retry cannot create a duplicate receipt | S-05, S-06 | Owner approval from screenshots |
| 2F | Stock Transfers (send, receive with variance, cancel) | S-07 | Owner approval from screenshots |

Done when: a Store Keeper can do every existing Inventory action from the screens; the owner approved each screen from screenshots or the live screen.

### Phase 3 — Real data, backup and installation

| Slice | Content | Owner input |
|---|---|---|
| 3A Import tools | Preview → column mapping → validation → duplicate check (including Urdu / English duplicates, INV-09) → error report → backup → import → audit, for items, units, brands, pack variants and suppliers; mapping of Candela / Mahir data (open decision D-10) | Q-021 (Candela export files) |
| 3B Opening stock | Opening quantities per location, entered once (ADR-0008) | Physical count on the go-live day |
| 3C Backup and restore | Scheduled PostgreSQL backup, restore procedure, restore test, retention | Q-022 |
| 3D Installation | Running the ERP where staff can use it | Q-020 |

### Go-live: Store pilot

Store Keeper and Managers use the ERP for daily store work for a trial period (proposal: one to two weeks; the owner decides). Problems go to the Debugger; feedback becomes small slices. Whether Candela keeps running in parallel during the pilot is Q-023.

### Phase 4 — Inventory completion

Each needs owner decisions already registered in [inventory-open-decisions.md](inventory-open-decisions.md):

| Slice | Content | Open decisions |
|---|---|---|
| 4A | Kitchen login (S1, **done**), approval setting + kitchen demand (S2, in progress) — ADR-0019 | Answered (Q-032 to Q-038) |
| 4B | Expiry and lots | B-07 |
| 4C | Stock count, blind, Manager / Owner finalises (S3) — ADR-0019 | Answered (Q-035, Q-036) |
| 4D | Item archive and controlled duplicate merge | B-08 |
| 4E | Minimum / reorder levels and suggestions | B-11 |
| 4F | Stock valuation and costing | B-10 (costing method is an owner financial decision) |

### Phase P — Platform (before the store pilot unless marked)

Owner decisions: [ADR-0020](../decisions/ADR-0020-plan-v2-platform-modules-purchaser-app.md) D-01 to D-03.

| Slice | Content | Owner input |
|---|---|---|
| P1 Notifications | Live in-app notifications with Approve / Reject, phone push, notification centre; proposed: escalation and first events (demand approval, minus stock, excess receipt), confirmed with the P1 design | Next after ADR-0019 S2 (Q-042) |
| P2 Apps structure | One repository: `backend/`, `apps/erp-web`, `apps/*`, `shared/`; installable web apps for phones | Installable web apps (Q-041) |
| P3 Hosting | Cloud server, HTTPS, off-site backup, monitoring | Q-020 (hosted: answered), Q-022 |
| P4 Offline work | Local server in the restaurant + two-way sync, one home per record, online ordering pauses offline — design first, then in steps | Local server + hosted, sync (Q-040) |

### Phase 5 — Next modules (order: ADR-0020 D-04)

For each module, in this order: requirements interview (module discussion chat; the Requirements Analyst only when the owner asks); module boundary approved in docs/architecture/MODULE-BOUNDARIES.md (the Inventory boundary first, Q-025); then slices as above.

| Order | Module | Notes |
|---|---|---|
| 1 | POS + Waiter app + Kitchen screen | Orders core; sale reduces stock by recipe without double counting (design with the owner) |
| 2 | Purchaser app | ADR-0020 D-05: assigned POs only, no stock (changed 2026-12-10: sees stock and prices of his PO items, ADR-0020 update), last two prices (permission), records rate / quantity / shop / bill photo, advance cash account |
| 3 | Delivery + Rider app | Q-024 (`restaurant-cash-control`) |
| 4 | Customer app + Website | Separate customer login and narrow API; needs P3 / P4 |
| 5 | Recovery app | Collects from credit customers (Q-043); rider cash is collected at the POS counter |
| 6 | Production / recipes, Accounts, HR, CRM | Production links Upper Kitchen preparation to Inventory (INV-02, INV-21, INV-34) |

## 4a. Mahir A-to-Z parity (owner decision 2026-12-17)

Record: [2026-12-17-mahir-a-to-z-parity.md](../decisions/2026-12-17-mahir-a-to-z-parity.md); answers PKQ-88 to PKQ-101. Full plan with the slice tables: Claude Doc "Mahir A to Z: mukammal plan" (https://claude.ai/artifact/AHB38JXBbtA28H62rpcVDX). From 2026-12-17 this section sets the order of work. It supersedes the order in [pos-kds-purchaser-plan.md](pos-kds-purchaser-plan.md) Part C (R-08a); the phases in section 4 above stay as history and for work already done.

**Each slice, 8 steps:** (1) Claude lists the Mahir screen: every field, button and rule (docs/requirements/mahir-parity/); (2) design artifact; (3) owner reviews and decides; (4) short contract: what is built, what is not touched, which old tests must pass; (5) build on its own branch; (6) independent review, with the built screen compared with the approved design (two reviewers for money and for changes to stock quantity or value), then latest main into the branch and all old + new tests right before the merge (AGENTS.md "Lean slice rules"); (7) fast-forward merge, handoff, push of main (owner's standing permission in the project instructions); (8) owner tries it on the test copy. A problem in step 6 or 8 stops the next slice. Features only: never Mahir's code, name, logo, help text or images. No duplicate code: reuse or extend what exists (owner, 2026-12-17). Parallel chats: no fixed limit (PKQ-106, 2026-12-18, replaces "at most two", PKQ-101); only slices that do not collide on files or duplicate code run together.

| Phase | Scope | Size | Status |
|---|---|---|---|
| 0 Preparation | Decision record, owner answers, this section, Mahir screen inventory, governance text for owner approval, test baseline | Small | In progress (docs only) |
| 1 POS and Counter (11 slices) | 1.1 Counter layout (design artifact; images / categories; Urdu names) · 1.2 Customer record and address book · 1.3 Order types incl. Market Delivery (PKQ-98) and Car Service with a setting (PKQ-99); reference / token / car no · 1.4 Waiter and covers · 1.5 Remarks (ready Urdu notes; kitchen and bill remarks) · 1.6 Draft / Hold and Draft list · 1.7 Place Order, Place & Print, Quick Order · 1.8 Discount popup with manager password (PKQ-91) · 1.9 Pay in Bank and banks list · 1.10 Top bar: Add Expense, Expense List, Cash Handover, Register Detail · 1.11 Blacklist customer, delivery addresses, assign rider & area | Large | Next |
| 2 Order lists and KDS (8 slices) | 2.1 KDS new card design · 2.2 Cancelled and type-wise lists · 2.3 Done Orders filters, Excel / PDF, columns · 2.4 Done Orders actions (Edit, Mark unpaid, KOT again, Item History) · 2.5 Due Orders · 2.6 Dine In List · 2.7 Delivery List · 2.8 Dispatcher | Large | Done 2026-12-18 (2.1 at 7c230ca; 2.2–2.8 at 4301352 / af4ddee; Mark unpaid not built, PKQ-132) |
| 3 Menu | Variants and categories; deal wizard; add-ons studio; food timing; menu changes and undo; bulk edit, price groups; export / import; QR menu | Medium | Planned |
| 4 Ingredients, purchase, stock | Price and average cost; reorder levels; purchase (discount, tax, payment, document); purchase demand; PO and return; supplier payment, price list, standing orders; issuance and department status; adjustment reasons; closing inventory and reconciliation | Large | Planned |
| 5 Recipe, production, wastage | Order-type recipe lines (packing); recipe groups, copy, scale, import; batch waste % and unit cost; production types; wastage; expiry labels. Owner recipe approval kept (PKQ-89); stock reduced on Ready (PKQ-100) | Large | Planned |
| — Store trial | After Phases 1, 2, 4 and 5 (PKQ-88) and the first owner dashboard DASH-1 (PKQ-82); installation on the server PC needs owner approval | — | — |
| 6 Inventory reports | Stock with value; daily movement and variance; food cost & margin; usage; low stock | Medium | Planned |
| 7 User rights | About 450 rights; roles screen; map old roles; who can do what; devices and sessions | Medium | Started 2026-12-22, before the trial (PKQ-177) |
| 8 Sales reports | Z-report and registers; date / invoice / order type / cashier / shift; item / category / department; hourly; rider and kitchen timing; cancelled, discount; menu engineering | Large | Started 2026-12-22 (PKQ-177) |
| 9 Customers, discounts, tables, riders | Groups, loyalty, wallet, membership; offers, vouchers; complaints, reviews; floors, split / merge, reservations; rider hub | Large | Planned |
| 10 Expenses and accounting | Full accounting (PKQ-95 DEFAULT): COA, 9 voucher types, cash / bank book, ledger, trial balance, P&L, balance sheet, PDC, fiscal year close | Largest | Planned |
| 11 Staff and settings | Employees; tax, invoice scheme, printers; POS settings; FBR on / off (PKQ-96); WhatsApp (PKQ-97, ask again); audit screens | Medium | Planned |
| 12 Dashboard, apps, AI | Owner dashboard (its first version, DASH-1, comes before the store trial: PKQ-82); rider, waiter, owner, customer apps (last, PKQ-94); AI assistant (needs a new decision: AI was removed by ADR-0013) | Large | Planned |
| 13 CRM | Owner 2026-12-30 ("make CRM part of the plan", paraphrased); the number says nothing about the order, it runs beside the other phases. Customer page · automatic lists, allergy and preference · follow-up calls · special days · reports · Counter and kitchen part (only after the trial week or on his separate yes, PKQ-347). Answers PKQ-340 to 349, 365 on | Medium | Started 2026-12-30 (CRM-1, CRM-2) |

**Mapping of the old Part C slices:** UX-1 and POS-7 → Phase 1 (1.1 to 1.8) and Phase 2.1 · UX-2 → each phase's screens · POS-8 (stock count on buttons) → Phase 3 / 4 · CID-1 (caller ID) → Phase 1.2 area, needs its own owner approval · CRM-1 → Phase 9 · POS-6 (stock from sales) → done earlier; extended in Phase 5 · PUR-1 / PUR-2 → removed with the Purchaser module (PKQ-86); purchase screens come in Phase 4 · Installation → before the trial.

**Branch (PKQ-93):** new tables carry a branch from Phase 1 on; this needs an ADR in slice 1.2 before the first such table.

## 5. Not planned yet

Note 2026-12-17: the Mahir parity phases (section 4a) now plan the branch in the database (PKQ-93; branch screens still later) and a QR menu (Phase 3); the other items below stay unplanned.

Branch switching in the UI, barcode / QR, Figma-to-code synchronisation for every screen, CTI / call integration. They enter the roadmap only by owner decision.

Note 2026-12-20: the Mahir screen audit ([mahir-screen-audit-2026-12-20.md](../requirements/mahir-parity/mahir-screen-audit-2026-12-20.md), section 11) found ten Mahir features with no place in the phases of section 4a: direct ingredient sale, catch weight items, supplier category, sub areas, approval chains, third-party settlements and integrations, menu search, help assistant, the two "how it flows" charts and the what's-new list. Not planned; each needs an owner decision (PKQ-153).
