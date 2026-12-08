# Inventory Implementation Plan — Approval-Gated Slices

## Status update — 2026-12-08

This plan was written before any code existed; the header and table below are kept as history. Application coding has since been authorized slice by slice. The slices actually built use different numbers from the proposed table:

| Built slice (on main) | Content | Closest row in the proposed table below |
|---|---|---|
| S-01 | Item Master | proposed S-01 |
| S-02 | UOM, Brand, Pack Variant (ADR-0007) | proposed S-02 |
| S-03 | Supplier Master, Purchase Record, Rate Comparison | none |
| S-04 | Stock Locations, Opening Stock, balances (ADR-0008) | proposed S-03 |
| S-05 | direct Goods Receiving (ADR-0009) | receipt part of proposed S-04 |
| S-06 | Purchase Order with optional receipt link (ADR-0010) | none |
| S-07 | two-step Stock Transfer between locations (ADR-0011) | transfer part of proposed S-04 |

No slice has been built yet for: kitchen issue / requisition (rest of proposed S-04), expiry and lots (proposed S-05), physical counts and variance (proposed S-06), archive and controlled duplicate merge (proposed S-07), reorder thresholds (proposed S-08).

Everywhere else in this repository "S-0x" means the built slice in the left column.

## Original plan (2026-09-17)

Date: 2026-09-17. Status: documentation proposal; application coding NOT authorized. Branch: docs/inventory-implementation-readiness. Scope: Inventory & Store readiness only. Source authority: inventory-module.md v0.2, ADR-0001 and explicit owner instructions; criteria in inventory-acceptance-criteria.md; B decisions in inventory-open-decisions.md. Proposed boundary/model require approval and do not choose a stack.

## Entry and release gates

Manager obtained bounded S-01 release scope (B-01 CLOSED, ADR-0002) and mandatory Item Master field rules (B-02 CLOSED, ADR-0003). Additional slice scopes require separate approval. Architecture & Database Agent proposes the technical architecture, module contracts and data integrity design for approval before dependent implementation. No packages, runtime, framework or database are selected or installed in this task. An unresolved decision blocks its affected slice; unrelated future integration questions do not block an otherwise approved master slice.

Each future task brief must specify branch/worktree, exact allowed files, source/AC IDs, prerequisites, actual implementer, QA and a different final reviewer. Components below are conceptual responsibilities, not file paths or a mandated software architecture. Backend/Frontend work is split only after contracts are approved. Existing source requirements remain unchanged.

## Proposed slices

| Slice and scope | Prerequisites / dependencies | Criteria and conceptual components | QA / independent review | Rollback / risk |
|---|---|---|---|---|
| S-01 Item Master and type distinctions | B-01 CLOSED (ADR-0002): scope limited to Item Master create/edit/type/validation/ID. B-02 CLOSED (ADR-0003): five mandatory fields and single Primary Item Type settled. Create/edit permissions settled via INV-11/ADR-0001. Remaining: approved technical architecture and identity/security design. No stock posting | AC-01/02/11/12, PC-09 for included actions; master editor, item record, permission enforcement, audit evidence | QA both Owner/Manager, four type fixtures, approved invalid inputs and denied paths; Security reviewer checks authorization and audit; Architecture checks approved ownership | Revert application changes on isolated branch; preserve any created master/history data. Do not use deletion as rollback. Risk reduced: required fields and type rule now settled (ADR-0003); architecture approval remains blocking. |
| S-02 Brands, units and packs | S-01; B-02 policy including precision/used-conversion edits; B-09 for included maintenance permissions/audit details | AC-03/04/12; brand selection, unit/pack definitions, conversion validation. Issue-side evidence waits for S-04 | QA distinct brands, multiple packs, missing factor, approved rounding boundaries; independent Architecture/Security review of history interpretation | Preserve prior conversion evidence; plan approved correction rather than reinterpret old stock. Risk: historical quantities changed by master edits. |
| S-03 Location identity and opening quantities | S-01/02; B-03 and B-05/09 for approved opening posting; B-10 if value required | AC-05/11, PC-01/09; location view, opening input/reconciliation, balance representation | QA separate locations/freezers, approved initialization/correction and permitted roles; Architecture review stock dimensions and reconciliation | Preserve opening evidence; no reset/import overwrite. Recovery procedure must be approved before real opening data. Risk: incorrect granularity or duplicate opening quantity. |
| S-04 Approved receipts and Store-to-Upper issue | S-03; B-04/05/09; S-05 expiry acceptance must be available before receiving expiry-required items; approved external receipt context if needed | AC-03/04/06/11, PC-01/02/09; receipt/issue workflow and movement evidence, responsibility view. General/kitchen transfer variants only if approved | QA quantities, brand/conversion, at-issue responsibility, no consumption inference, partial/correction cases per approved policy, failed/repeated request handling; independent review of integrity, permissions, cross-module limits | Approved correction/reversal only; no delete of stock history. Risk: duplicate posting, in-transit ambiguity and hidden Purchasing scope. |
| S-05 Expiry and conditional lots | S-01/02 plus approved receipt/location design; B-07/09. Implement receipt validation with S-04; no circular requirement for completed production integration | AC-07/11; PC-06 only if lots approved; expiry settings, receipt validation and stock expiry representation | QA mandatory versus optional expiry, multi-date and expired-stock behavior once approved; lot tests only for approved scope; independent review guards against invented FEFO/shelf-life rules | Preserve received expiry/lot evidence. Policy/data corrections need approved workflow. Risk: treating optional lots as universally mandatory. |
| S-06 Physical counts and variance corrections | S-03/04/05 as included; B-06/09, B-10 for values; Lower closing only with B-01 and approved required input contracts | PC-03/04/05/09, AC-11; count entry, book comparison, authorized adjustment. Lower daily closing may be a separate later task | QA shortage/excess/zero, cutoff/movements/reopen under approved rules, role separation per approved matrix; independent review of original-evidence preservation and no silent overwrite | Preserve original count and posted adjustments; approved compensating correction only. Risk: concurrent movements, disputed count, accidental Production/POS buildout. |
| S-07 Archive and controlled duplicate handling | S-01; B-08/09 and approved all-history visibility contract. Stock-bearing merge also depends on approved stock dimensions/correction rules | AC-08/09/10/11; PC-08 only if detection policy approved; archive control, controlled merge workflow/evidence | QA six separate history classes, Owner/non-Owner archive, preserved references and approved reconciliation, denied merges; independent Security plus Architecture review. No self-approval | Never undo by destructive deletion. Concrete recovery plan must preserve identities/history before a merge is permitted. Risk: inaccessible external history and incompatible brands/units. Archive and merge can be separately handed off when prerequisites differ. |
| S-08 Optional stock thresholds and suggestions | S-03/04; B-11/09 approval; no purchase automation | PC-07/09, AC-12; policy configuration and suggestion view | QA exact approved formula and equality/threshold edges, location scope; independent review confirms no purchase/payment side effect | Disable/revert feature while preserving policy/evidence under approved design. Risk: turning current target lists into an invented formula. |

The sequence is provisional: S-04/S-05 are coordinated; S-07 archive can be planned earlier only when its own prerequisites are met. No slice authorizes its dependencies by implication. Quantity-only versus valued stock remains B-10. Production costing, KDS deduction, purchasing/payment and other future modules are not development slices in this plan.

## Checks and independent review required for every future slice

QA maps approved Given/When/Then criteria to executed unit, integration, regression and acceptance evidence. Run applicable lint/type checks and record exact commands/results. Integration tests use approved contracts and must expose missing dependencies; a stub is not proof of a working external module. Required unavailable checks remain BLOCKED. Assess concurrency/repeat requests and rejected actions where stock/data safety requires it without inventing business outcomes.

Security & Code Review Agent must differ from the implementer. Review permissions, secrets, history/data safety, auditability and cross-module violations. Architecture reviewer checks schemas/migrations/contracts when changed. Findings return to implementer, QA and independent re-review. Manager verifies traceability/documentation/risks; only owner-authorized staging/commit/merge follows. Destructive data operations require separate explicit approval and cannot override the historical hard-delete prohibition.

## This documentation task

Author: root Manager agent. Scope: five readiness documents and CURRENT-HANDOFF maintenance; no source requirement edits, code, DB or dependency changes. QA: source classification and traceability, references, whitespace, protected-file diff and Git scope checks. Independent requirements and architecture reviews must inspect the final candidate; actual findings/evidence are recorded in CURRENT-HANDOFF.md. Automated application tests/lint/type checks are not applicable to this documentation-only package, subject to independent reviewer agreement.

Next action: owner review of the readiness package and approval before staging/committing. Business/architecture answers and explicit coding authorization are separate later gates. Proposed commit: docs: prepare Inventory implementation readiness specification
