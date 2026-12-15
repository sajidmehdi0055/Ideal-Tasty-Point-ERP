# ADR-0025: Sale movements may take a stock balance below zero (R-89)

Date: 2026-12-15
Status: **Proposed** (Architect, POS-6 contract revision 1). The Master accepts it when POS-6 merges. It rests on plan rule R-89 (DEFAULT, Master: "A sale is never refused for missing stock: the department location may go below zero and appears on the minus list (ADR-0018 idea, extended to sales by a new ADR in POS-6's design)"). The owner has not answered PQ-32 (general negative stock); this ADR does not answer it.
Extends: [ADR-0018](ADR-0018-negative-stock-transfers.md) D-01 ("everywhere else the rule stays"). The transfer cases are unchanged.

## Why

A sale reduces stock when the department presses Ready (R-80, R-85, PKQ-20), or when the cashier confirms a hand-over before Ready (R-39, PKQ-31). The food is already made and handed over at that moment, so refusing the Ready because the book balance is too low would stop the kitchen and would not undo anything. A book balance below the real quantity is common in the first weeks: recipes are new (R-84), transfers to the departments may be entered late, and the WIP items of the Upper Kitchen arrive by transfer (R-110, R-111). The difference becomes visible on the minus list and is corrected by the daily blind count (R-86, R-108).

## D-01 Where a balance may go below zero (adds to ADR-0018 D-01)

- **`SALE`** (a new ledger type, negative, written only by Inventory's stock-from-sales contract for a Ready line; docs/engineering/pos-6-contract.md): allowed even when the department location's balance is lower than the recipe quantity, and when it is already below zero. A sale is **never** refused or delayed for missing stock.
- **`SALE_REVERSAL`** (positive, the take-back of a Ready) is a positive movement and is always allowed, as every positive movement (ADR-0018 D-01).
- A `SALE` needs **no earlier ledger entry** for the item at that location (unlike `TRANSFER_OUT`, ADR-0018 D-01, last point): a department may sell an item before its first transfer arrives. Consequence: opening stock can no longer be entered for that item and location afterwards (ADR-0008 D-03, opening stays the first entry); stock reaches a department location by transfer (R-107), and a count corrects it (an adjustment is allowed once any entry exists).
- **Everywhere else the rule stays** (ADR-0018 D-01): opening stock, negative adjustments (incl. a count's), `PRODUCTION_REVERSAL` and every other outgoing movement may not take a balance below zero.
- The final guard stays in the database ledger trigger, which permits a negative result only for `TRANSFER_OUT`, `TRANSFER_EXCESS_OUT` and `SALE`.

## D-02 No warning, no confirmation, no notification per sale

- ADR-0018 D-02's warning before saving does **not** apply: nobody is asked at Ready, and the Ready answer carries no stock figure (a department screen never sees stock, ADR-0023, C.0.4).
- `stock.went_negative` is **not** raised by a `SALE` [DEFAULT, Master]: a department without its first transfer would raise one per item per Ready. The minus list is the place to see it.

## D-03 Minus list

Unchanged: `GET /api/stock/negative-balances` (`stock.negative.view`, Owner and Manager by default) lists department locations like any other location; a `SALE` shows as the last movement. Department locations are counted blind every day at day close (R-108), and the Manager or Owner finalises the difference.

## Not in this ADR

Negative stock for any other movement type; refusing or warning on a sale at zero (POS-8, R-141, asks the owner again); valuation or costing of negative stock.

## Impact and recovery

No existing row changes. The migration `202612210010_inventory_stock_from_sales` replaces one phrase of the ledger trigger function and restores it on Down; Down is refused once any sale movement exists (stock history is never deleted).
