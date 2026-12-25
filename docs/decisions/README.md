# Decision Records

Record business and architecture decisions with source evidence. A proposal is not approval. Explicit user instructions and approved requirements remain sources of truth alongside approved decisions; report unresolved conflicts to the Manager without silently changing requirements.

Use ADR-0001-short-title.md and subsequent unique numbers for new records. Inventory question IDs D-01 through D-11 track discussion questions, not ADRs; resolved portions link to approved records.

## Index

| Record | Title | Date |
|---|---|---|
| [ADR-0001](ADR-0001-product-archive-and-history.md) | Product archiving and history preservation | 2026-09-16 |
| [ADR-0002](ADR-0002-s01-scope-definition.md) | S-01 scope definition | 2026-09-17 |
| [ADR-0003](ADR-0003-item-master-mandatory-fields.md) | Item master mandatory fields and primary type rule | 2026-09-17 |
| [ADR-0004](ADR-0004-technical-architecture-proposal.md) | Technical architecture | 2026-09-17 |
| [ADR-0005](ADR-0005-identity-security-baseline.md) | Identity and security baseline (narrowed by ADR-0023) | 2026-09-17 |
| [ADR-0006](ADR-0006-item-code-uniqueness-and-auth-boundary.md) | Item code uniqueness, format, S-01 authorization boundary | 2026-09-17 |
| [ADR-0007](ADR-0007-s02-uom-brand-pack-variant-schema.md) | S-02 UOM / brand / pack variant schema | 2026-09-18 |
| [ADR-0008](ADR-0008-s04-stock-locations-opening-stock.md) | S-04 stock locations and opening stock | 2026-09-26 |
| [ADR-0009](ADR-0009-s05-goods-receiving.md) | S-05 goods receiving | 2026-09-27 |
| [ADR-0010](ADR-0010-s06-purchase-order.md) | S-06 purchase order | 2026-09-27 |
| [ADR-0011](ADR-0011-s07-stock-transfer.md) | S-07 stock transfer | 2026-09-27 |
| [ADR-0012](ADR-0012-ai-s01-foundation.md) | AI foundation (superseded by ADR-0013) | 2026-09-27 |
| [ADR-0013](ADR-0013-remove-ai-layer.md) | Remove the AI layer | 2026-12-09 |
| [ADR-0014](ADR-0014-identity-login-sessions.md) | Users, login, sessions (updated by ADR-0023; POS-3 update 2026-12-11: credit approvers get approval phones) | 2026-12-09 |
| [ADR-0015](ADR-0015-permission-matrix.md) | Owner-editable permission matrix | 2026-12-09 |
| [ADR-0016](ADR-0016-owner-rules-brand-inactive-transfer-receive.md) | Brand names fixed, inactive masters, transfer receive form | 2026-12-09 |
| [ADR-0017](ADR-0017-data-import-demo-data-backup.md) | Data import tool, demo data, backup and restore | 2026-12-09 |
| [ADR-0018](ADR-0018-negative-stock-transfers.md) | Negative stock on transfers | 2026-12-09 |
| [ADR-0019](ADR-0019-kitchen-demand-and-stock-count.md) | Kitchen demand, Kitchen login, stock count | 2026-12-09 |
| [ADR-0020](ADR-0020-plan-v2-platform-modules-purchaser-app.md) | Plan v2: hosting, notifications, module order, Purchaser app (update 2026-12-10) | 2026-12-09 |
| [ADR-0021](ADR-0021-speed-first.md) | Speed first | 2026-12-09 |
| [ADR-0022](ADR-0022-local-server-first.md) | Local server first (update 2026-12-10) | 2026-12-10 |
| [ADR-0023](ADR-0023-department-screen-login-and-session.md) | Department screen login and all-day session | 2026-12-10 |
| [ADR-0024](ADR-0024-pos-screen-v2-and-themes.md) | POS screen v2 and themes (Proposed; after the trial, update 2026-12-13) | 2026-12-12 |
| [ADR-0025](ADR-0025-sale-movements-below-zero.md) | Sale movements may take a stock balance below zero (Proposed; POS-6) | 2026-12-15 |
| [ADR-0026](ADR-0026-branch-on-new-tables.md) | Every new table carries the branch (PKQ-93; Proposed, accepted when slice 1.2 merges) | 2026-12-17 |
| [ADR-0027](ADR-0027-accounts-module-ledger.md) | Accounts module with a double-entry ledger (PKQ-192; Proposed, accepted when slice 10.1 merges) | 2026-12-24 |
| [ADR-0028](ADR-0028-two-servers-one-writer.md) | Two servers, one writer: restaurant server + VPS copy (direction approved; details proposed) | 2026-12-26 |
| [2026-10-03](2026-10-03-erp-review-fixes.md) | ERP review fixes | 2026-10-03 |
| [2026-12-08](2026-12-08-claude-only-development.md) | Claude-only development | 2026-12-08 |
| [2026-12-09](2026-12-09-team-roadmap-merge-authority.md) | Team, roadmap and merge authority | 2026-12-09 |
| [2026-12-14](2026-12-14-combined-review-gate.md) | Combined QA + Security review gate, except money changes | 2026-12-14 |
| [2026-12-15](2026-12-15-remove-purchaser-module.md) | Purchaser module (PUR-1, PUR-2) removed, tables dropped (PKQ-86) | 2026-12-15 |
| [2026-12-17](2026-12-17-mahir-a-to-z-parity.md) | Mahir RMS A-to-Z feature parity; parity phases replace the Part C order (PKQ-88 to PKQ-101) | 2026-12-17 |
| [2026-12-20](2026-12-20-lean-agent-rules.md) | Lean slice rules: fewer agents, short contracts, full tests once, screen compared with design (PKQ-154) | 2026-12-20 |

## Record template

- ID and title:
- Date and status: Proposed / Approved / Rejected / Superseded
- Module scope:
- Requirement IDs and exact source references:
- Context and unresolved question:
- Options and consequences:
- Decision and rationale:
- Business approval evidence (user instruction/turn reference), when required:
- Technical review and authorized decision evidence:
- Affected contracts/data, migration and recovery implications:
- Validation and documentation actions:
- Supersedes / superseded by:

Never invent approval or resolve a business conflict on the user's behalf. Preserve prior approved records; a changed decision gets a new record with reciprocal supersession references. Proposed records do not authorize implementation. Do not store secrets or sensitive production data here.

## Consistency observations - 2026-09-16

The previously reported INV-11 / D-06 deletion compatibility issue is resolved by the explicit user-approved rule recorded in ADR-0001-product-archive-and-history.md. Inventory requirements now reflect that rule. Merge authority/process details and unrelated brand permissions are not inferred.

Other existing open items, including D-03 transfer/production posting, remain unresolved. These engineering documents do not approve them or assign module boundaries.
