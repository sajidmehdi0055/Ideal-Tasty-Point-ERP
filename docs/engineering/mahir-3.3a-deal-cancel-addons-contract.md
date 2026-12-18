# Mahir 3.3a: a cancelled deal takes its parts' add-ons off the bill

Status: implemented on branch `feat/mahir-3-menu` (awaiting independent QA and Security / Review; money-related, so two separate reviewers).

## Source

- Owner decision **PKQ-115** (confirmed): "han sab kuch he wapis ho ga". When a DEAL line is cancelled, the money of the add-ons on its parts (e.g. extra cheese on the deal's pizza) also comes off the bill, like the deal price and the parts' choice extras.
- This supersedes the sentence "the parts' add-ons keep today's rule" in [mahir-3.2-deal-wizard-contract.md](mahir-3.2-deal-wizard-contract.md) (D-6) and in migration `202612310010_deal_option_extra.sql` (section 4). Those records are left as they were (history).

## The rule (one rule, the same in TypeScript and SQL)

- **Value of a cancelled line**: a DEAL line = its line total (deal price × quantity); an ITEM or DEAL_PART line = (`unit_price` + `addons_unit_total`) × quantity. A deal part's `unit_price` is its choice option's extra (Mahir 3.2); its `addons_unit_total` the add-ons chosen on it.
- **Value of a deal** = its line total + Σ of its parts' values = the deal's line total + its parts' line totals. It is
  1. what a cancellation of the deal takes off the bill (direct, asked for approval, inside a refund, or as part of a whole-order cancellation), and
  2. the base of a discount on the deal line (only while the deal is not cancelled; 0 after).
- An ITEM line was already valued with its own add-ons; unchanged.

Example: deal 2000, its pizza with extra cheese 150, its drink 2 × 7up at +50: deal value = 2000 + 150 + 100 = 2250. Order with a mango (300): cancel the deal → cancelled 2250, bill 300.

## Places changed

| Place | Change |
|---|---|
| `backend/src/pos/persistence/pos5-sql.ts` | New `cancelLineValue(line, quantity)`; `dealValue()` = deal line total + Σ parts' `cancelLineValue` (now with add-ons). |
| `backend/src/pos/persistence/cancel-write.ts` | Each planned cancellation line uses `cancelLineValue` (a deal part now (extra + add-ons) × quantity). |
| `backend/src/pos/persistence/discount-write.ts` | Unchanged code; its deal base comes from `dealValue()`. |
| `backend/migrations/202612310060_deal_cancel_addons.sql` | `pos_guard_discount()`: deal base adds Σ (`unit_price` + `addons_unit_total`) × quantity of the parts. `pos_guard_cancellation_line()`: amount = DEAL line total, else (`unit_price` + `addons_unit_total`) × quantity. Down restores both bodies exactly as in `202612310010` Up. No table, column, constraint, grant or row change. |
| `frontend/src/features/pos/approvals/discount-math.ts` | New `dealValuePaisa(lines, deal)`; `lineValueLeftPaisa(line, lines)` and `cancelValuePaisa` use it for a DEAL (they used the deal line total only, so a deal with extras or add-ons was refused with `CANCEL_CHANGED` / shown with a wrong base). |
| `frontend/src/features/pos/approvals/CancelDialog.tsx`, `DiscountDialog.tsx` | Show the deal's value from `dealValuePaisa` / `lineValueLeftPaisa(line, order.lines)`. |

Unaffected and checked: receipts (a cancelled deal is left out whole), the day report (R1 cancelled = the bill's figure or the cancellations' sum; R4 shows deal parts as "quantities only", net value 0), refunds (the cancellation inside a refund is planned by the same code).

## Old orders

No backfill. Cancellations and discounts recorded before this migration keep their amounts; history is never rewritten. A cancel approval request asked before the migration for a deal with add-ons on its parts now differs from the server's amount and is refused as changed (`CANCEL_CHANGED`); the cashier asks again.

## Tests

- `backend/tests/unit/mahir-3.3a-deal-cancel-addons.test.ts` (3): `cancelLineValue`, `dealValue` = sum of the cancelled lines, bill after.
- `backend/tests/unit/mahir-3.2-deal-extra.test.ts`: the deal value vector now includes the parts' add-ons (owner decision).
- `backend/tests/integration/mahir-3.3a-deal-cancel-addons-postgres.test.ts` (9): order lines, direct cancel (2250, old 2100 refused), asked-for-approval cancel, whole-order cancel, discount base 2250, refund's cancellation 2250, day report sum, database guards refuse the old values (cancellation line, discount base), migration Down / Up on a fresh schema.
- `frontend/src/features/pos/__tests__/Mahir33aDealCancelAddons.test.ts` (3): the browser preview uses the same deal value.
- Migration lists updated: `item-postgres`, `uom-brand-pack-postgres`, `pos5-migration-postgres`, `pos6-db-postgres`.
