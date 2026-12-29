# Phase 6 — Inventory reports: Mahir screen list

Source: read-only review of Mahir RMS on 2026-12-20 (two passes; the second opened the result tables of the five reports marked ✔). Features only, our own words; no Mahir code, text, picture or data. Roadmap: [ERP-ROADMAP](../../engineering/ERP-ROADMAP.md) section 4a, Phase 6.

Status: screen list (step 1) and design of slice 6.1 (step 2, Design artifact "Phase 6.1: Stock value aur average cost history design", https://claude.ai/artifact/NBZV2RhyzRr79LJqYwYE4w). **Design approved by the owner on 2026-12-20 (PKQ-164); build contract [mahir-6.1-stock-value-contract.md](../../engineering/mahir-6.1-stock-value-contract.md).** This file replaces the draft of the same name on the unmerged branch `feat/mahir-6-inventory-reports`.

Phase 6 is read-only: no report changes stock, cost or a bill.

## Slices (Master proposal, order of work)

| Slice | Reports | Review |
|---|---|---|
| 6.1 | Stock reports page (list of reports), Stock value, Average cost history | Combined |
| 6.2 | Stock report: opening, in, out, closing | Combined |
| 6.3 | Daily stock movement with a day-end stock snapshot (PERF-3) | Combined; Architect first |
| 6.4 | Ingredient usage, Estimated consumption, ingredient-wise recipe detail | Combined |
| 6.5 | Food cost and margin | Two reviewers |
| 6.6 | Daily variance (with or after 4.7; agree with chat 4) | Combined |
| 6.7 | Purchase reports; product-wise sums of the document lists | Combined |
| 6.8 | Demand forecasting (after the store trial) | Combined |

Not in Phase 6: Stock need to be issued, Department issuance status (4.5). Low stock and Purchase demand sheet: Reorder list done in 4.1 / 4.3, the rest in 6.9 below.

## 6.1 Stock value (Mahir "Stock Report For Value" ✔)

| Mahir element | Ours in 6.1 |
|---|---|
| Filters: location, category, unit, as of a day end (default now) | Same, plus item search |
| Stock status: all, in stock, out of stock, negative, not tracked | In stock, out, minus, no rate. "Not tracked" does not exist here: every item is tracked |
| Option: all-time units sold, transferred, adjusted | Same, plus wasted (own ledger type here) |
| Cards: stock lines (out / negative), value at cost, value at selling price, potential profit | Value at cost, with the lines left out of it; value per location. Selling price and profit: see Q-1 |
| Columns: Sr., SKU, product, location, base unit, status, current stock, stock rate, selling price, value at purchase price, value at selling price, potential profit, sold, transferred, adjusted, manufacturing stock | Item (code, category), location, status, stock with unit, rate with its source, value, sold, transferred, adjusted, wasted. "Manufacturing stock": batch items are ordinary stock items here, so they are rows of their own |
| Search in the table; totals follow it | Item filter; totals follow all filters |
| Excel, CSV, PDF, print, column choice | CSV (opens in Excel), Print / PDF (PKQ-130 pattern, no new dependency). Column choice: only the all-time columns switch on and off |

Rules proposed:

- **V-1** Rate = the weighted average (PKQ-119), else the default price, else "no rate": the rule of 4.1 D-13 on the Item Master. (Corrected while writing the contract: the two totals differ when an item is minus at one place, see the contract D-3.) The average is one per item for the branch, not per location.
- **V-2** Minus stock and lines without a rate have no value; the page says how many were left out.
- **V-3** Goods in transit are a line of their own ("Raaste mein"), because 4.1 counts them in the branch stock.
- **V-4** "As of" a day: quantities from the ledger up to that day's end, and the average in force at that moment (`item_cost_history`).
- **V-5** Who: `stock.view` with `item.cost.view` (today Owner and Manager). No new permission.

## 6.1 Average cost history (Mahir ✔)

| Mahir element | Ours in 6.1 |
|---|---|
| Filters: product, user, location, department, date range with ready periods (today … last fiscal year) | Item, user, location (departments are stock locations here), period; plus kind (receiving / return) |
| Columns: ID, product, previous average, previous quantity, new average, added quantity, unit cost, location, user, notes, created, updated, action | Item and time, kind, document (opens it) with supplier, previous stock, previous average, quantity in / out, this rate, new average, change %, location and user |
| Notes, updated at, action | No such thing here: a history row is never edited. Mahir held no records in the review, so what its "action" does was not seen |
| — | CSV, Print / PDF |

The per-item history on the Item page (4.1) stays; both use one query.

## Points the 6.1 contract must settle

1. Reuse of the 4.1 cost rule; per-location values are rounded per line.
2. Goods in transit as of a past day: `inventory_item_in_transit` gives only the present.
3. The default price has no dated history: for a past day it is today's default price, and the page must say so.
4. Batch (WIP) items have no average from receipts; without a default price they read "no rate". Valuing them from the batch recipe would change the 4.1 value as well, so it is not part of 6.1.
5. What a "day end" is: Q-2, answered.
6. Speed with a year of ledger rows (ADR-0021).

## 6.2 Stock report (Mahir "Stock Report" ✔)

Design https://claude.ai/artifact/UpDGA7nWte43UepVrUPET3, approved 2026-12-21 (PKQ-169); contract [mahir-6.2-stock-report-contract.md](../../engineering/mahir-6.2-stock-report-contract.md).

| Mahir | Ours in 6.2 |
|---|---|
| Location, department | Location (departments are kitchen locations here) |
| Category, product, made in production | Category, item search, item type |
| Unit type main / purchase | Base unit only (items have several packs) |
| Zero stock, hide zero stock "having no activity" | Items without entries are hidden unless "include idle" |
| Report type default / department wise / current stock only / with amount only | Item wise / Location wise / Sirf closing; Miqdar or Rs |
| Price method actual cost / default purchase price | Rs at the average at the end of the range, else default price |
| Opening, +variation, purchase / production, transferred in, total, purchase return, transferred / production out, departments status, sold, wastage, −variance, closing, in transit | Opening; in: purchase, production, transfer, adjust / count; out: return, transfer, production used, sold, wasted, adjust / count; closing; on the way |
| Physical closing, variance, variance methods, "is special", food category | Not in 6.2: variance with 6.6; the others' meaning not known |

## 6.4 Ingredient usage and "Recipe mein kahan" (Mahir "Estimated consumption" ✔, ingredient-wise recipe detail ✔)

Design https://claude.ai/artifact/MAXHuhgaY6EL1TcRYVyCpd (boards "Ingredient usage", "Recipe mein kahan"), built without waiting for an OK by owner instruction PKQ-170; contract [mahir-6.4-ingredient-usage-contract.md](../../engineering/mahir-6.4-ingredient-usage-contract.md) (rules U-1..U-9; open owner questions PKQ-171..176 run on their DEFAULTs).

**Mahir screens:** *Ingredient usage / Estimated consumption*: per ingredient the issued quantity, what the recipes of the food sold needed, the difference, the same in amounts; each ingredient expands to the food items that took it (department, category, order type, recipe quantity per unit, number sold, used). *Ingredient-wise recipe detail*: one ingredient, every recipe it is in, with its quantity.

| Mahir | Ours in 6.4 |
|---|---|
| Location / department | One kitchen, or "Sab kitchens" (kitchens only, not freezers or stores, Q-6); a Kitchen login sees its kitchen only |
| Issued quantity | "Kitchen mein aaya": net of what the kitchen sent back or onward, purchase returns and batches made there (Q-1) |
| Recipe need | "Recipe se laga": what Ready took by recipe, take-backs minus on their day, plus ingredients used to make batches at the kitchen (one row "Batch banane mein", Q-2) |
| Difference | "Zaya", "Ginti ka farq" (counts, hand adjustments, opening; the count part shown apart, Q-3) and "Bacha / kami" = aaya − laga − zaya ± ginti = the real change of the kitchen's stock |
| Amounts | Rs per cell at the average at the end of the range, else default price; cards Σ Rs laga, Σ Rs bacha / kami; card "Bina recipe biki dishes" |
| Expand per food item (order type, per unit, sold, used) | "Har ingredient ke neeche dishes bhi dikhao": size or add-on, the recipe line's order-type limit (not the sale's order type, Q-4), sold, per unit, used, Rs; a recipe change in the range gives two rows; deal parts as their size; at most 31 days (speed) |
| Ingredient-wise recipe detail | "Recipe mein kahan": every recipe in force with the ingredient (sizes, add-ons, batch recipes), quantity per unit, order types, version, units sold in the range; department filter; `recipe.view` (Q-5) |
| Filters category, ingredient, "only short" | Category, search, "Sirf kami wale" |
| Excel, print | CSV (one line per ingredient and per dish row), Print / PDF |

**Not in 6.4:** the order type of each sale (needs a POS read view = a migration, Q-4); department and food category columns per food item; variance against a physical closing (6.6); food cost and margin (6.5).

## 6.5 Food cost and margin (Mahir food cost / recipe cost reports)

Design https://claude.ai/artifact/Kg38reuZN9uTpuJ4atDv7X (boards "Food cost", "Target"); contract [mahir-6.5-food-cost-contract.md](../../engineering/mahir-6.5-food-cost-contract.md) (rules F-1..F-12; owner answers PKQ-182..185 and PKQ-210; open questions PKQ-211..214 run on their DEFAULTs).

| Mahir | Ours in 6.5 |
|---|---|
| Food items with price, recipe cost, cost %, profit | One row per food item and size on the menu: price, recipe cost, food cost %, target %, margin, "Aakhri khareed par", state (Theek, Target se upar, Recipe / Rate / Price / Target nahi) |
| Price by order type | Dine-in, switch to Delivery or Takeaway; price groups apply; no app commission taken off (PKQ-184). A recipe line limited to other order types is left out |
| Ingredient rate: newest, lowest, highest or average purchase | Today's weighted average, else default price; the newest purchase rate beside it (PKQ-185). A batch item: its batch recipe, nested |
| Target | One target % per department, typed on its own screen by an Owner or a Manager (PKQ-183, PKQ-210); empty = no colour; who and when is kept |
| Ingredients of each item | "Har item ke neeche ingredients dikhao" (needs `recipe.view`) |
| Filters | Price, department, category, "Dikhao", food item (name or code) |
| Totals | Cards: average food cost (plain average), above target, without a recipe (and without a rate) |
| Excel, print | CSV with the same figures, Print / PDF |

**Not in 6.5:** actual food cost from sales and variance, menu engineering (8.7), deals and add-ons (PKQ-211), target per dish, a screen for the history of targets. Who sees it: `item.cost.view` (PKQ-182), never a Kitchen login.

## 6.7 Purchase reports (Mahir purchase reports ✔)

Design https://claude.ai/artifact/BvoXkNde89xNa6xWD36NG5 (PKQ-170: built per Mahir without waiting for the owner's OK); contract [mahir-6.7-purchase-reports-contract.md](../../engineering/mahir-6.7-purchase-reports-contract.md).

| Mahir | Ours in 6.7 |
|---|---|
| Item wise purchase report (product-wise sums of the purchase documents) | Item wise: bought, returned, Rs bought, Rs returned, net Rs, average, lowest and highest rate per base unit, number of bills and suppliers; cards |
| Supplier wise purchase report | Supplier wise: each supplier (Rs bought, returned, net) and under it its items |
| Date wise purchase report | Date wise: per calendar day bills, items Rs, discount, tax, charges, bill total, returns Rs, net |
| Filters (as in the 6.7 design) | Date range (calendar days, PKQ-164), supplier, receiving location, category, item search |
| Paid and balance per supplier | Not in 6.7: Supplier ledger (4.4) |
| Purchase orders, demands | Not in 6.7: their own lists (4.3) |
| Unit type main / purchase | Base unit only, as 6.2 |

## 6.3 Daily stock movement (Mahir "Daily Stock Movement" ✔) and the day-end stock snapshot (PERF-3)

Design https://claude.ai/artifact/TtD2pepUyqP8hCe7EjU1Yq (`Main.dc.html` "Ek item, har din", `Day.dc.html` "Ek din, sab items"; not yet seen by the owner, PKQ-170); contract [mahir-6.3-daily-movement-contract.md](../../engineering/mahir-6.3-daily-movement-contract.md). Open questions PKQ-186..189 are built with their DEFAULTs; the slice is not merged until the owner decides (PKQ-170).

| Mahir | Ours in 6.3 |
|---|---|
| One product, every day of a range: opening, in, out, closing | "Ek item, har din": one item, one location or all, up to 366 days; per day, week (from Monday, PKQ-187) or month, cut at the range ends |
| Closing in amount per day | Closing Rs at the average at each day's end, else default price; "Rate nahi" without either |
| One day, every product | "Ek din, sab items": items with an entry that day or a non-zero opening or closing (PKQ-188); category and search; Kul Rs of the rows with a rate |
| Columns | The 6.2 columns; on screen a column that is zero in every row is hidden and Ginti / adjust is one signed column; the CSV keeps every column, adjust in and out apart (PKQ-186) |
| Day closed / open | "Band" (a day before today) / "Aaj (khula)" (today); calendar day in Karachi (PKQ-164) |
| Speed with years of entries | The closing of every closed day is kept (derived, rebuilt from the ledger, checked against it on every read); today always from the ledger |

Not in 6.3: goods on the way per day, purchase-unit display, physical closing and variance (6.6). Using the snapshot to speed up 6.1, 6.2, the minus list and the stock levels is a later slice (PERF-3b).

## Slice 6.6 Daily variance (design approved by the owner 2026-12-25 20:44, "han theik ha")

Design https://claude.ai/artifact/Mp6eVrAekG2BJrqb135g2K (boards "Daily variance", "Ek item, kai din"); answers PKQ-310..312. Read only: no stock, cost or count changes. Mahir's result table was described from its screen on 2026-12-20; there is no picture of it on the laptop.

| Mahir | Ours in 6.6 |
|---|---|
| One day, or up to 31 days | One day for all items; one item over up to 31 days, one row per count, sums below |
| Opening from last count or system opening | The last posted count of the item at that place; the calculation runs from count to count, not midnight to midnight |
| Used by the count against ideal by recipe | Hona chahiye tha = last count + in - out - waste - recipe need; difference = counted - that. "Asal mein laga" on the item page |
| Variance %, money | % of the recipe need; Rs as stored when the count was posted (4.7 D-8), an unposted count as an estimate |
| Not counted: take system stock, or show | "Nahi gina", outside the totals (PKQ-312) |
| Show only (all, difference, short, extra, not counted) | The same choices |
| Department, category, product; Excel, print | Place, kind of count, category, item; CSV, Print / PDF |
| Minimum variance % | Not now (PKQ-310) |

To settle in the contract: reuse 4.7's posted differences (`closing-day-read.ts`), never a second calculation; the movement groups of 6.4; an item's first count (no earlier count); old counts from before 4.7; movements between counting and posting.

## Result columns of the later reports (read ✔, for their own slices)

- **Stock report (6.2):** category, SKU, product, unit; then quantity and amount for: opening, plus-variation, purchase / production, transferred in, total stock, purchase return, transferred / production out, departments (issued, returned, remaining), sold, wastage, minus-variance, net variance, store closing (with rate); quantity only for in transit (in and out), physical closing and variance. Excel, print.
- **Demand forecasting (6.8):** SKU, product, unit, sold in the period, average per day, closing stock, days the stock lasts, expected need for the chosen days, required stock (or surplus), status.
- **Estimated consumption (6.4):** per ingredient: issued quantity, recipe need, difference, and the same three in amounts; under it per food item: department, category, order type, recipe quantity per unit, number sold, ingredient used.

The other reports' filters are in the Project doc `claude/PHASE-6-INVENTORY-REPORTS-BRIEF.md` and are copied here when their slice starts.

## Owner questions

| No. | Question | Recommended | Answer |
|---|---|---|---|
| Q-1 | Mahir shows selling price and possible profit per stock item. Our raw items have no selling price. Leave these columns out? | Leave out; profit per dish comes in Food cost (6.5) | Leave out (PKQ-164) |
| Q-2 | What is a "day" in the stock reports? | The restaurant's day, from day start to day close | The calendar day, 12 to 12 (PKQ-164); may become a setting later |

Asked later, with their slices: who sees food cost and margin, target food cost %, which price comes first (6.5); variance limit (6.6).

## 6.9 Low stock and Purchase demand sheet

Status: screen list and design (https://claude.ai/artifact/QTbQ5n4c3NGWf6YDW26Kyk), design as changed by his answers PKQ-215..218 approved by the owner 2026-12-25 10:01 ("ok"). Contract next. Read in Mahir on 2026-12-25 (look only; both screens held no rows, so columns only).

| Mahir | Filters | Columns | Ours |
|---|---|---|---|
| Low stock | Location, department, level kind (product / location and department); Excel, print, column choice | Ingredient, location, department, alert, reorder, max quantity, stock in hand | New report "Low stock": stores (one level on their total) and each kitchen with its own levels (PKQ-216); also counts items that have no level |
| Purchase demand sheet | Location, department, level kind, supplier, visible columns, unit display; print; tick rows | Code, name, unit, stock, min, max, two calculated order quantities, last purchase rate, date, quantity and supplier; two signature lines | New sheet on the Reorder list's own figures (4.1): stock, reorder, max, on order (shown, not taken off, PKQ-215), quantity to buy in unit and packs, by supplier; no rate or Rs (PKQ-217); signature lines Store Keeper and Owner (PKQ-218); "Demand banao" uses the 4.3 demand |

Already there and reused, not rebuilt: Reorder list with Make PO / Make demand, levels on the item (4.1), purchase demands (4.3). New: levels per kitchen (a migration, so the Architect). For the contract: who sees and sets kitchen levels with existing permissions, whether a kitchen's low item gives a notification, and whether it leads to a kitchen demand on the store.
