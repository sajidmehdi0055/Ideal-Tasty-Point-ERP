# Correction: one average rate everywhere, and the Item Master list (bugs 5, 6, 22): contract

Status: CONTRACT for the build. Date 2026-12-31. Branch `fix/stock-cost-and-item-list` (from main 20735f78). Module: Inventory. Authority: **PKQ-313**, **PKQ-314** (owner, 2026-12-31); PKQ-119, PKQ-185; rules F-4 to F-7 of [6.5](mahir-6.5-food-cost-contract.md) (called F-n below); D-n are those of [4.1](mahir-4.1-prices-levels-contract.md). Changes stock cost: two separate reviewers (QA, Security). DEFAULT marks a choice the owner has not made (section 9).

**No new permission, dependency, grant, table or column. One migration. No stored amount changes.**

## 1. The rate rule (PKQ-313)

| Item | Rate per base unit |
|---|---|
| Normal item | `item_cost.avg_cost`, source `AVERAGE`; else `item_master.default_price`, source `DEFAULT`; else no rate |
| Batch (WIP) item | unit cost of its batch recipe in force, nested, every ingredient by this same rule, waste % and extra cost included, source `BATCH_RECIPE`; if that gives no figure, its own average or default price (F-5); else no rate |

This is the existing setting `AVERAGE` of `readLineRates`; no second rule is written.

- **`'PURCHASE'` as a setting is dead.** Remove `RATE_LATERAL`, the `'PURCHASE'` member of `RateSetting` and the branches for it. `RateSetting = 'AVERAGE' | 'NEWEST'`; the default is `AVERAGE`. **`NEWEST` stays, unchanged, for the food cost report.**
- `'PURCHASE'` as a **source** stays: `NEWEST` returns it, and old stored lines have it.
- `batchLineRate` / `BatchCostSource`: every remaining setting gives a WIP item its own fallback, so `purchase_rate` and `wip_fallback` become one field (`own_rate`). Rule: WIP = batch unit, else own rate; any other item = own rate.

### Every caller

| Place | Change |
|---|---|
| Recipe and batch recipe detail, versions, review, save answer (`recipe-sql.ts` `readLines`) | Take rates from `readLineRates` (AVERAGE) instead of its own SQL and cost arithmetic. **A WIP line of a menu recipe now has a cost** (it was "no price"); without this the screen could not equal the report |
| `GET /api/inventory/recipe-rates` (`readRates`), live cost of both editors | Same function; WIP items now get a rate |
| Production plan, draft estimate | New rate through the default; no other change |
| Production finalize | Same; stores the source |
| Production take-back (also the "correct" path = take back + new) | **No change.** The database copies rate, source and cost of the original line. It must not read a rate |
| Wastage preview, waiting entry (list, detail, CSV), approval | New rate; approval stores the source. A waiting entry's estimate moves to the new rate at once, as an estimate should |
| Wastage list, detail, CSV, summary card of approved entries | **No change:** they read stored amounts |
| Food cost report | No change in any answer |

Checked, no reader of these costs: accounts (10.x), dashboard, day report, POS, stock reports 6.1 to 6.7 (they price movements at the average themselves). The accounts rule P10 is not built; when it is, it reads `wastage_line.cost` as stored.

**Batch items and the Stock value report:** that report prices a batch item at its own average / default price, never at its batch recipe. So for batch items this rule equals the Food cost report, not the Stock value report (Q-3).

## 2. Precision

- Rate: text with 6 decimals (average and default price as stored, `numeric(18,6)`; batch unit cost fixed to 6). Never round a rate to paisa before multiplying.
- Line cost = `round(quantity × rate, 2)`, half away from zero, in integers: the existing `lineCostCents`. `readLines` uses it too, in place of its float arithmetic. Totals are sums of the rounded lines, as in F-7.
- Quantity: `quantity_stock_base` (waste included) for recipe lines, `quantity_base` for wastage and production. As today.
- The browser editor must use the 6-decimal rate for its live cost (`lineCostPaisa` uses the 2-decimal one today, so 0.5 kg × 130.333333 could differ from the saved figure). Rounding to 2 decimals is for showing only.
- The batch screen shows a unit cost from its rounded lines in 2 decimals. Where that item is used, the 6-decimal unit cost counts. Up to a paisa per unit apart by sight; not a fault.

## 3. Migration `202612310860_inventory_average_rate_source`

Written and tested on this branch. It widens two CHECKs, `wastage_line_rate_source_check` and `production_batch_line_rate_source_check`, from (`PURCHASE`, `BATCH_RECIPE`) to also `AVERAGE`, `DEFAULT`. Nothing else: triggers do not name the sources; the cost is still stamped as round(quantity × rate, 2); grants unchanged.

- **Old rows:** not read into anything, not rewritten; they keep `PURCHASE` with rate and cost.
- **Down:** exact while no line has a new source. Afterwards it **refuses**, because turning `AVERAGE` into `PURCHASE` would falsify history.
- **Recovery:** a forward fix. On the restaurant server `update.ps1 -Rollback` refuses after a migration; going back is a full restore with the owner's approval. On the VPS (`itp-erp`) `deploy` refuses a version that lacks a migration the database has, and after a database change `rollback` needs `--restore-data`, which takes the data back to that moment: what was entered since leaves the ERP. Impact of the Up: a short exclusive lock on the two tables while the CHECK reads them.
- **VPS live copy:** rebuild it right after the restaurant server is updated. The old copy's CHECK refuses the new sources, so the first new line with `AVERAGE` or `DEFAULT` stops the replication (from the code and PostgreSQL's behaviour, not run).
- **Order:** the migration must be in before the new program starts; otherwise the first approval or finalize fails (visibly, nothing saved).
- **Number:** the migration tool refuses a lower number after a higher one. 0760 to 0850 are held by other chats (0830 = 10.4b) and must merge before 0860, or this one is renumbered (Master, at merge).

**Mixed history on screen.** Detail of an approved wastage and of a finalized production: under a line's Rs, small muted text by `rate_source`: `PURCHASE` "purana: aakhri khareed ka rate"; `DEFAULT` "default price"; `BATCH_RECIPE` "batch recipe"; `AVERAGE` nothing. A line without a rate stays "no rate". Lists, sums and the CSV do not separate old from new.

**Tests run** (PostgreSQL 16, database `erp_cost_test`; the project uses 17): new `average-rate-source-postgres.test.ts`: upgrade from 0755 with old rows (row text, `ctid` and `xmin` equal before and after), re-run a no-op, Down exact, Up again, both new values stored, another value refused, Down refused per table and per value with nothing lost. With it the four migration-list tests, restore-safe functions, wastage-db and production-db: 8 files, 78 tests passed. Shipped grants applied to a fresh database.

## 4. Who sees amounts

**DEFAULT: every gate stays as it is.** Costs on the recipe, production and wastage screens keep `purchase.view`; the item list, Stock value and Food cost keep `item.cost.view`.

- **By the starting rights nobody sees something new.** Owner and Manager hold both codes. The Accountant has `purchase.view` but none of `recipe.view`, `production.batch.view`, `wastage.view`, so these screens answer 403.
- **It does matter for rights the Owner ticked himself:** a person with `purchase.view` and one of those three codes, but without `item.cost.view`, now sees an average or default price per item where he saw the last purchase rate.
- Asking for `item.cost.view` too would close that, but takes the amounts away from those people, which nobody decided. Hence the DEFAULT (Q-1).
- Unchanged: without `purchase.view` the cost keys, `rate` and `rate_source` included, are absent, not null.

## 5. API

**Recipes** (`LineCost`, `RecipeRate`):
- added `rate: string | null` (6 decimals, for calculating); `rate_per_base` stays (2 decimals, for showing);
- `rate_source`: `'AVERAGE' | 'DEFAULT' | 'BATCH_RECIPE' | null`, now also in `RecipeRate`;
- **removed `rate_date`:** an average has no purchase date.

**Wastage and production:** same keys; `rate_source` may be `PURCHASE`, `BATCH_RECIPE`, `AVERAGE`, `DEFAULT` or null.

**Item list and item** (`levels=true`, `ItemLevels`), all `numeric` text with 6 decimals:

| Key | Meaning | Needs |
|---|---|---|
| `store_stock` | as today: STORE and freezers under a STORE; `status` and `suggested_qty` stay on it (PKQ-314) | `stock.view` |
| `kitchen_stock` new | every KITCHEN and every freezer under a KITCHEN | `stock.view` |
| `in_transit` new | sent, not yet received, between any two places (`inventory_item_in_transit`) | `stock.view` |
| `branch_stock` | as today; always = the three above added | `stock.view` |
| `unit_cost` new | average, else default price, else null | `item.cost.view` |
| `avg_cost`, `cost_source`, `stock_value` | as today | `item.cost.view` |

- The three parts are computed in `itemLevelsCtes` in the same scan. Every location is a store, a kitchen or a freezer under one, so nothing falls between.
- **Security:** `visibleLevels` must delete `unit_cost` with the other cost keys.
- `X-Item-Value-Summary.items_without_price` counts items with `unit_cost` null and **active** (with the filter `active=false`: the inactive ones). Today it counts hidden inactive items too, so tile and list could still disagree. `total_stock_value` unchanged.

## 6. Screens

### 6.1 Item Master list

- **"No price" has one meaning: `unit_cost` is null.** Tile, filter and column use it. An item with only a default price shows that price with "default price" under it. The helper is shared, so the item form shows the same.
- **Store stock** and **Kitchen stock** carry the unit ("12.5 kg"). If goods are on the way, Kitchen stock has a second line "+ 3 kg on the way", so the figures in sight explain the value: store + kitchen + on the way = the quantity valued. Hover on Stock value: "15.5 kg × Rs 130". If that sum is below zero the value is "—", hover "stock is below zero".
- **Edit always in view:** `ColumnDef` gets an optional `pin: 'right'` (sticky, solid background, a line on its left; the header too). Only this table uses it now; other tables look exactly as before. It holds at every width, for stored column widths and on the phone.
- **Columns, with a mouse and at least 1024 px** (minimum widths, padding included):

| Item | Store stock | Kitchen stock | Avg cost | Stock value | Stock status | Edit (pinned) | Sum |
|---|---|---|---|---|---|---|---|
| 190, takes spare room | 118 | 134 | 128 | 118 | 126 | 72 | **886** |

  Room with the side menu open: about 943 px at 1280, 1029 px at 1366. No heading or amount is cut. If a heading measures wider in the browser, widen that column; the sum must stay under 940.
- **In the Columns menu, off at first (DEFAULT, Q-4):** Category, Primary type, Base unit, Last price, Min–max, Reorder, Status, Brand, Kitchen approval. An inactive item shows the badge "Inactive" beside its name, so its status is never outside the view. A person's stored choices keep working; the column id `stock` stays for Store stock.
- **Touch or under 1024 px** there is no Columns menu, so nothing is switched off there (only Brand and Kitchen approval, as today). The table scrolls inside its card with Edit pinned, the page itself never sideways; Item is at most 160 px wide under 640 px.
- Permissions as today: without `item.cost.view` no Avg cost, Stock value, tile or No price filter; without `stock.view` the list as today.

### 6.2 Texts

| Where | New text |
|---|---|
| Batch cost card | Rate = aaj ka average rate (average na ho to default price). "Stock se kam hoga" = Qty + Waste %. |
| Wastage list footer | * Rs = average rate (average na ho to default price), manzoori ke waqt ka. Purani entries aakhri khareed ke rate par hain. |
| Food cost page | Drop the sentence that the recipe screen shows the last purchase rate |
| Recipe editor line | "Rs 130 / kg → Rs 65"; no date; "(default)" or "(batch)" by source |

## 7. Old tests and documents

**Tests that change because the rule changed, and only these:**

| File | What |
|---|---|
| `recipes-postgres` | test 8 (rate, date, source, WIP line) |
| `batch-recipes-postgres` | "cost preview": source, `rate_date`, the menu WIP line |
| `wastage-postgres` | helper `priced()`, and the lines that expect `PURCHASE` |
| `production-postgres` | helper `item(rate)`, and the lines that expect `PURCHASE` |
| unit `mahir-5.3-batch-recipe`, `mahir-6.5-food-cost` | only the `batchLineRate` / `batchUnitCosts` cases (merged field, WIP fallback) |
| unit and integration `mahir-4.1-prices-levels` | key lists (three new keys) |
| frontend `RecipeEditor`, `BatchRecipe`, recipe and wastage fixtures | rate, no date, new note |
| frontend `PricesLevels`, `ItemListPage` | headings, default columns, default price shown |

- These fixtures insert `purchase_record` directly, which starts no average. They get their average by a real goods receipt or their price by `default_price`; **the expected rupees stay the same** where the rate is the same number.
- A test that rolls the schema back below 0860 after an approval or a finalize with a rate now meets this Down's refusal. It removes those test rows first, as `removeClosingRowsForDownTest` does; the refusal is not weakened.
- Every other test must pass unchanged, above all the 6.1, 6.2 and 6.5 reports, item levels, reorder, 6.9 low stock and the speed tests.

**Documents with a "replaced by PKQ-313" note** (added with this contract): RCP-1 5.5, 5.3 decision 5, 5.4 decision 5, 5.5 decision 6, 6.5 section 5, 10.1 P10, screen list 5. 4.1 F-1 gets the PKQ-314 note. The builder updates comments in the code that name the old rule and regenerates nothing else (`DATABASE.md` is done).

## 8. Acceptance criteria

1. Tomato, no purchase, default price 130; 2 kg wastage approved → line rate 130.000000, source `DEFAULT`, cost and total **Rs 260.00**; stock down by 2 kg as before.
2. Bought 10 @ 100, then 10 @ 150 → average 125: preview, waiting entry and approval of 1 kg say 125.00, not 150.00; source `AVERAGE`.
3. An item with neither: "no rate", total not shown, never 0.
4. After 2, a further receipt changes the average; the approved entry still says 125.00, a waiting one shows the new rate.
5. For the same size, the recipe screen's total equals the Food cost report's `recipe_cost`; for a recipe with order-type lines, the screen's figure for that order type does. Cases: average, default, batch, nested batch with waste and extra cost, batch without a usable recipe, a rate with 6 decimals. Live figure in the editor = saved figure.
6. Item that is not a batch item: the wastage preview of its whole stock shows the same rupees as its Stock value.
7. A production made before the update and taken back after it: the reversal repeats rate, `PURCHASE` and cost exactly. One finalized after it repeats `AVERAGE` / `DEFAULT`.
8. Migration: every old row of both tables identical before and after; Down as in section 3.
9. Item list: an item with 10 in the store, 2 in a store freezer, 3 in a kitchen, 1 in that kitchen's freezer, 4 on the way, average 130 → Store 12, Kitchen 4, "+ 4 on the way", value 2,600.00. Status still from 12.
10. "No price": tile = number of rows under the filter; an item with only a default price is in neither and shows the price.
11. Screenshots at 1366 × 768 and 1280 × 720 with the side menu open, and 390 px: no cut heading or amount, Edit in view in every row, also after scrolling sideways and with widened columns.
12. No `unit_cost` for a caller without `item.cost.view` (list, item, live refresh); no cost key without `purchase.view` on recipe, rates, production, wastage and CSV; other branch as before.
13. No use of the `PURCHASE` setting or `RATE_LATERAL` is left.

**Not touched:** how the average is made; stock movements and quantities; POS; permissions; answers of the food cost, stock value and other reports; reorder rules; old stored amounts.

## 9. Open points (the DEFAULT applies; none stops the build)

| # | Question | DEFAULT and reason |
|---|---|---|
| Q-1 | May a person with `purchase.view` but without `item.cost.view` see the average on recipe, production and wastage screens? | Yes, gates unchanged: nobody has this by the starting rights, and the other way takes amounts away from people |
| Q-2 | An item whose only purchases since 4.1 were typed on the Purchases screen, without goods receiving, has no average (D-2) and may have no default price. It had a cost until now | "No rate", exactly as the Stock value report says today; remedy: type a default price. PKQ-313's card told the owner of the gain (default price), not of this loss |
| Q-3 | Stock value report for batch items: own average / default price, or the batch recipe as everywhere else? | Leave the report as it is; changing it changes the stock value |
| Q-4 | Which columns of the item list are off at first on a computer? | The nine of 6.1: only so do all shown ones fit at 1280 px |

## 10. Build record (2026-12-31)

Built as written; the migration is unchanged. Differences and choices:

- **Actions column 96 px, not 72:** the Edit button and the heading "Actions" need it. Sum 910; measured 958 px of room at 1280 with the side menu open.
- **"No rate" says why** (Master): under the lines of wastage, production, recipe and batch screens "Rate nahi: receiving ya default price chahiye …"; a stored line says there was none at that time.
- `defaultHidden: 'with-menu'` is new on `ColumnDef`: starts hidden only where there is a Columns menu, so nothing is off on touch.
- The "Inactive" badge stands beside the name while the Status column is off.
- `kitchen_stock` = every location that is not a store location, so the three parts always add up to `branch_stock`.
- **Old tests changed beyond section 7, same rule:** `mahir-6.5-food-cost-postgres` ("the recipe screen keeps the last purchase rate" now expects the report's rates), `production-db-postgres` (its cheese gets a default price). Type-only fixture keys: `ItemLevelsLive`, `KitchenLevels`, `ReceivingCost`.
- `batch-recipes-postgres` needs no new price: the Up of 4.1 in that file starts the average from the purchase.
- New: `average-rate-everywhere-postgres.test.ts` (criteria 1 to 7, 9, 10, 12).

Main 48bb4ee8 (fourth joint merge) merged in on 2026-12-31; the migration stays `202612310860`. 0830, 0840 and 0850 of other chats are not on main yet: they land before this one, or one side renumbers (Master, at merge).
