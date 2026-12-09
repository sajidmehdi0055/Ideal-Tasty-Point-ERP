# Inventory & Store

Status: **built** (S-01 … S-07, ADR-0016, ADR-0018, Kitchen login S1); kitchen demand (S2) and stock count (S3) next. Current state: top of [CURRENT-HANDOFF.md](../../engineering/CURRENT-HANDOFF.md). This folder only links; the documents below are the sources.

## Requirements

- [inventory-module.md](../../requirements/inventory-module.md): requirements, sources, integration boundaries, open decisions
- [inventory-acceptance-criteria.md](../../requirements/inventory-acceptance-criteria.md)
- [inventory-open-decisions.md](../../engineering/inventory-open-decisions.md): decisions still with the owner (B-07, B-08, B-10, B-11, …)

## Design and boundary

- [inventory-module-boundary.md](../../architecture/inventory-module-boundary.md), [MODULE-BOUNDARIES.md](../../architecture/MODULE-BOUNDARIES.md)
- [inventory-data-model-draft.md](../../architecture/inventory-data-model-draft.md); the real schema: [DATABASE.md](../../reference/DATABASE.md)
- [inventory-implementation-plan.md](../../engineering/inventory-implementation-plan.md)
- [phase4-kitchen-demand-count-design.md](../../engineering/phase4-kitchen-demand-count-design.md) (Kitchen S1–S3)
- Screens: [ui-stock-001-stock-screens-design.md](../../engineering/ui-stock-001-stock-screens-design.md)

## Decisions

ADR-0001 (archive and history), ADR-0002 (S-01 scope), ADR-0003 (item mandatory fields), ADR-0006 (item code), ADR-0007 (units, brands, pack variants), ADR-0008 (locations, opening stock), ADR-0009 (goods receiving), ADR-0010 (purchase orders), ADR-0011 (transfers), ADR-0016 (brand name lock, inactive masters, transfer receive), ADR-0017 (import, demo data), ADR-0018 (negative stock on transfers), ADR-0019 (kitchen demand and stock count). All in [docs/decisions/](../../decisions/README.md).

## Slice records

`docs/engineering/inventory-s01-implementation.md` … `inventory-s07-implementation.md`, `inv-item-list-001-implementation.md`, `ui-stock-002/003-implementation.md`.

## API and reference

Inventory API: [backend/README.md](../../../backend/README.md) ("API contract" and the slice sections); import: [import-contract.md](../../engineering/import-contract.md); permissions: [PERMISSIONS.md](../../reference/PERMISSIONS.md); error codes: [ERROR-CODES.md](../../reference/ERROR-CODES.md).
