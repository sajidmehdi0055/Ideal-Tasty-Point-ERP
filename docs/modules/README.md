# Module folders

One folder per ERP module, so every module's working notes are in one place. Status: **convention adopted with this folder; most folders are stubs** that fill up when the module's requirements interview or slices start. Module order: [ADR-0020](../decisions/ADR-0020-plan-v2-platform-modules-purchaser-app.md) D-04 and [ERP-ROADMAP.md](../engineering/ERP-ROADMAP.md).

## What goes where

Approved sources of truth stay where AGENTS.md puts them: requirements in [docs/requirements/](../requirements/), design in [docs/architecture/](../architecture/), dated decisions in [docs/decisions/](../decisions/README.md), owner questions in [OWNER-QUESTIONS.md](../engineering/OWNER-QUESTIONS.md). A module folder **links** to them and holds the module's working notes; it never copies an approved rule (copies drift).

```text
docs/modules/<module>/
  README.md        what the module is, status, links to its requirements, ADRs, design docs, contracts
  PLAN.md          the module's slices and their order (proposal until the roadmap / owner approves it)
  DECISIONS.md     index of the ADRs and owner answers that apply to this module (links, one line each)
  QUESTIONS.md     index of this module's questions in OWNER-QUESTIONS.md (Q-numbers, links; the questions themselves live there)
  sessions/
    YYYY-MM-DD-<topic>.md   notes of one module discussion chat or working session: what was discussed,
                            what the owner said (quoted, with date), what is still open; summaries go to the Master
```

Rules:

- Create PLAN.md, DECISIONS.md, QUESTIONS.md and `sessions/` only when there is something to put in them.
- A session note is a record, not a decision. Anything the owner decides becomes an ADR (or an ADR update) in docs/decisions/ through the Master.
- Folder names are lower-case with hyphens. A new module gets a folder only when it enters the roadmap.

## Folders

| Folder | Module | Roadmap |
|---|---|---|
| [inventory](inventory/README.md) | Inventory & Store (incl. kitchen demand and stock count) | Built / Phase 4 |
| [pos-waiter-kitchen](pos-waiter-kitchen/README.md) | POS + Waiter app + Kitchen screen | Module 1 |
| [purchaser-app](purchaser-app/README.md) | Purchaser app | Module 2 |
| [delivery-rider](delivery-rider/README.md) | Delivery + Rider app | Module 3 |
| [customer-website](customer-website/README.md) | Customer app + Website | Module 4 |
| [recovery](recovery/README.md) | Recovery app (credit customers) | Module 5 |
| [production-recipes](production-recipes/README.md) | Production / recipes | Module 6 |
| [accounts](accounts/README.md) | Accounts | Module 6 |
| [hr](hr/README.md) | HR | Module 6 |
| [crm](crm/README.md) | CRM | Module 6 |
