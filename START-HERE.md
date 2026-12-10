# Start here

The first file every new chat or agent reads. It is a map, not the rules: the full rules are in [AGENTS.md](AGENTS.md).

## 1. What this project is

**Ideal Tasty Point ERP**: one connected ERP for the Ideal Tasty Point restaurant (Pakistan): store and inventory, purchasing, kitchen, sales (POS, waiters, online), delivery, accounts and staff.

- **The owner** decides every business rule. He talks only to the **Master** (the main Claude session, the Manager Agent), in **Roman Urdu** and plain business language. Specialist agents never talk to him.
- Stack (approved, ADR-0004): TypeScript on Node 24, Fastify, Zod, PostgreSQL with plain SQL migrations (node-pg-migrate), Vitest; React web frontend in `frontend/`. Development is Claude only (no other AI tools).
- One backend, one database, many apps (ADR-0020 D-01); hosted server plus a local server in the restaurant with two-way sync (ADR-0020 D-02).
- **Speed first (ADR-0021, owner):** fastest data and notifications; screens never reload whole — only what changed updates; one request per screen view with display fields, server paging, cached master data, code splitting, indexes; measured targets in ADR-0021 D-03.

## 2. The rules in one screen

Full text: [AGENTS.md](AGENTS.md). In short:

1. **The Master merges.** Work happens on a task branch (worktree); you commit only on your branch. Merge to main is fast-forward only, by the Master, after independent QA and Security / Review PASS.
2. **Never push** to GitHub without owner approval.
3. **Never touch `erp_local`** (or any database with real data) without owner approval: no migrations, imports or test runs there. Tests use your own `*_test` database.
4. **Nothing is deleted.** No hard delete of stock, accounting or audit records; masters are deactivated, not deleted. Destructive data changes need explicit owner approval.
5. **Never invent a business rule** (permissions, thresholds, quantities, costing, approvals). Unclear? Stop that part and record the question in [OWNER-QUESTIONS.md](docs/engineering/OWNER-QUESTIONS.md); the Master asks the owner.
6. **No new dependency, no secrets in commits, no edits to governance files** (AGENTS.md, CLAUDE.md, `.claude/`, the process documents in docs/engineering/) without owner approval.
7. **Never self-certify.** Run the real checks and report actual results; an independent agent reviews. Unavailable check = BLOCKED, never PASS.
8. Task branches do not edit `CURRENT-HANDOFF.md` / `HANDOFF-ARCHIVE.md`; the Master records each merge there.

## 3. Where everything lives

| What | Where |
|---|---|
| Rules, merge authority | [AGENTS.md](AGENTS.md) (CLAUDE.md only imports it) |
| **Current status** (read the top section) | [docs/engineering/CURRENT-HANDOFF.md](docs/engineering/CURRENT-HANDOFF.md); older: [HANDOFF-ARCHIVE.md](docs/engineering/HANDOFF-ARCHIVE.md) |
| Order of work, phases, slices | [docs/engineering/ERP-ROADMAP.md](docs/engineering/ERP-ROADMAP.md) |
| Owner decisions (dated, with reasons) | [docs/decisions/](docs/decisions/README.md) (ADR-0001 … ADR-0020) |
| Open and answered owner questions | [docs/engineering/OWNER-QUESTIONS.md](docs/engineering/OWNER-QUESTIONS.md) |
| Requirements | [docs/requirements/](docs/requirements/) (inventory-module.md, inventory-acceptance-criteria.md) |
| Architecture, module boundaries | [docs/architecture/](docs/architecture/ARCHITECTURE.md), [MODULE-BOUNDARIES.md](docs/architecture/MODULE-BOUNDARIES.md) |
| Design docs per slice | `docs/engineering/*-design.md`, `*-implementation.md` (e.g. [phase4-kitchen-demand-count-design.md](docs/engineering/phase4-kitchen-demand-count-design.md)) |
| API contracts | [identity-1a-contract.md](docs/engineering/identity-1a-contract.md), [identity-1b-contract.md](docs/engineering/identity-1b-contract.md), [import-contract.md](docs/engineering/import-contract.md); Inventory API in [backend/README.md](backend/README.md) |
| **Generated reference** (never edit by hand) | [docs/reference/DATABASE.md](docs/reference/DATABASE.md) (every table, column, key, index, trigger), [PERMISSIONS.md](docs/reference/PERMISSIONS.md), [ERROR-CODES.md](docs/reference/ERROR-CODES.md); regenerate with `npm run db:reference` |
| Backend setup, migrations, tests, upgrade steps | [backend/README.md](backend/README.md) |
| Per-module notes (plan, decisions, questions, session notes) | [docs/modules/](docs/modules/README.md) |
| Team roles and process | [AGENT-ROLES.md](docs/engineering/AGENT-ROLES.md), [DEFINITION-OF-DONE.md](docs/engineering/DEFINITION-OF-DONE.md), [BRANCHING-AND-REVIEW.md](docs/engineering/BRANCHING-AND-REVIEW.md), [MULTI-AGENT-OPERATING-MODEL.md](docs/engineering/MULTI-AGENT-OPERATING-MODEL.md); subagents in `.claude/agents/` |
| Backup and restore | [docs/engineering/BACKUP-RESTORE.md](docs/engineering/BACKUP-RESTORE.md) |
| Local server on the restaurant's Windows PC (ADR-0022) | [docs/engineering/LOCAL-SERVER.md](docs/engineering/LOCAL-SERVER.md); scripts in `deploy/local-server/` |

Code: `backend/` (API, `migrations/`, `src/<module>/{api,application,domain,persistence}`, `tests/unit`, `tests/integration`), `frontend/` (web app).

## 4. Module map

Order of modules: [ADR-0020](docs/decisions/ADR-0020-plan-v2-platform-modules-purchaser-app.md) D-04; phases and slices: [ERP-ROADMAP.md](docs/engineering/ERP-ROADMAP.md). The status here is a summary; CURRENT-HANDOFF.md is authoritative.

| Module | Status | Main references |
|---|---|---|
| Inventory & Store: items, units, brands, pack variants, suppliers, purchase records, POs, goods receiving, locations, opening stock, transfers, minus stock | **Built** | ADR-0001 … ADR-0011, ADR-0016, ADR-0018; [docs/modules/inventory](docs/modules/inventory/README.md) |
| Login, users, permission matrix (Phase 1A, 1B) | **Built** | ADR-0014, ADR-0015 |
| Data import tool, demo data, backup scripts (Phase 3A, 3C) | **Built** | ADR-0017 |
| Kitchen (Phase 4A): Kitchen login S1 | **Built** | ADR-0019 |
| Kitchen demand + approval setting (S2), stock count (S3) | **In progress / next** | ADR-0019, phase4-kitchen-demand-count-design.md |
| Platform: notifications (P1), apps structure (P2), hosting (P3), offline + sync (P4) | Planned (P1 right after S2) | ADR-0020 D-01 … D-03 |
| Other Inventory items: expiry and lots, archive / merge, reorder levels, valuation | Planned (Phase 4B, 4D–4F) | inventory-open-decisions.md |
| POS + Waiter app + Kitchen screen | Planned, module 1 | [docs/modules/pos-waiter-kitchen](docs/modules/pos-waiter-kitchen/README.md) |
| Purchaser app | Planned, module 2 | ADR-0020 D-05; [docs/modules/purchaser-app](docs/modules/purchaser-app/README.md) |
| Delivery + Rider app | Planned, module 3 | Q-024; [docs/modules/delivery-rider](docs/modules/delivery-rider/README.md) |
| Customer app + Website | Planned, module 4 | [docs/modules/customer-website](docs/modules/customer-website/README.md) |
| Recovery app (credit customers) | Planned, module 5 | Q-043; [docs/modules/recovery](docs/modules/recovery/README.md) |
| Production / recipes, Accounts, HR, CRM | Planned, module 6 | [production-recipes](docs/modules/production-recipes/README.md), [accounts](docs/modules/accounts/README.md), [hr](docs/modules/hr/README.md), [crm](docs/modules/crm/README.md) |

## 5. How to continue work

1. Read this file.
2. Read the **top section** of [CURRENT-HANDOFF.md](docs/engineering/CURRENT-HANDOFF.md): what was merged last, open review notes, the next recommended action.
3. Find your task in [ERP-ROADMAP.md](docs/engineering/ERP-ROADMAP.md) and read **its ADR and design doc** (and the module folder in docs/modules/, if it has notes). Check [OWNER-QUESTIONS.md](docs/engineering/OWNER-QUESTIONS.md) for anything still open that affects it.
4. Read the relevant contract, [backend/README.md](backend/README.md) section and the generated reference ([DATABASE.md](docs/reference/DATABASE.md), [PERMISSIONS.md](docs/reference/PERMISSIONS.md), [ERROR-CODES.md](docs/reference/ERROR-CODES.md)) instead of guessing the schema.
5. **Only then code**, on your own branch / worktree, with your own `*_test` database.
6. Before reporting: typecheck, lint, build, unit and integration tests (backend and, if touched, frontend) all actually run; regenerate `docs/reference/` if you changed a migration, permission or error code; commit on your branch; report files, decisions, checks and results to the Master.
