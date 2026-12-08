# Module Boundaries Framework

Status: Unfilled framework. No actual boundaries or interfaces are approved here. Update 2026-12-08: Inventory is the only module built so far; what was built is recorded in ADR-0002, ADR-0006 to ADR-0011 and the S-01 to S-07 implementation notes, and its boundary proposal (inventory-module-boundary.md) is still a DRAFT. Under the enforcement rule below, a boundary must be approved before work on a second module starts.

Inventory, Purchasing, Production, POS, Accounts, HR, and other names from discussion are candidate labels only. This document assigns none of their entities, responsibilities, data, services, or business rules. Fill actual boundaries only from approved architecture and traceable decisions.

## Boundary record template

- Module name and status:
- Approved architecture/decision references:
- Requirement IDs and purpose:
- Owned responsibilities and business rules:
- Owned data and authority for changes:
- Explicit exclusions:
- Public interfaces/events/APIs and versioned contract references:
- Permitted dependencies and consumers:
- Validation, permissions, transaction/error semantics:
- Historical record and audit obligations:
- Contract, integration, and regression tests:
- Independent reviewer and approval evidence:
- Open decisions:

## Contract record template

- Contract owner and consumers:
- Approved purpose and requirement references:
- Inputs/outputs, error behavior, and compatibility:
- Authorization and validation responsibilities:
- Retry/duplicate handling and consistency requirements where relevant:
- Test evidence and change approval:

## Enforcement

Every task names its module scope and exclusions. No opportunistic cross-module refactors or changes. Do not duplicate business rules across modules. Do not directly access or mutate another module's internals; use approved contracts. A missing or ambiguous boundary is a blocker, not permission to invent one. Escalate to the Manager and obtain an approved decision before dependent work resumes.
