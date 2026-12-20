# Mahir slice 6.4 — Ingredient usage and "Recipe mein kahan": contract

Status: CONTRACT for the build. Date 2026-12-21. Branch `feat/mahir-6.4-ingredient-usage`. Module: Inventory (read-only). Authority: ERP-ROADMAP 4a Phase 6; screen list [6-inventory-reports.md](../requirements/mahir-parity/6-inventory-reports.md) 6.4 ("Estimated consumption", ingredient-wise recipe detail); design https://claude.ai/artifact/MAXHuhgaY6EL1TcRYVyCpd (boards `Main.dc.html` "Ingredient usage", `Recipes.dc.html` "Recipe mein kahan"), built without waiting for an OK by owner instruction **PKQ-170**; day rule PKQ-164.

Display-only (AGENTS.md Lean slice rules): **no migration, no grant change, no new permission, no new dependency, no write, no change to an existing calculation** (PKQ-170). Every table read is already granted to the runtime role (`runtime-grants.sql`: ledger, counts, `sale_*`, `menu_recipe*`, `pos_menu_recipe_target`). Architect contract because it reads recipe and sale data and POS's menu-name view (rule 2). Review: one combined QA + Security reviewer (it shows Rs and stock figures but changes neither); screenshot against the design; full suites on the merge commit.

## 1. Data sources and module boundary

| Need | Source (all Inventory-owned unless said) |
|---|---|
| Kitchen stock movements | `stock_movement` at the chosen location(s); `quantity_delta` signed, base unit; the day is `created_at` (6.2 D-1) |
| Count differences | `stock_count_result.adjustment_movement_id` (an `ADJUSTMENT` written by a finalised count) |
| Which dish took the stock | `sale_movement` (per consumption and item, `SALE` / `SALE_REVERSAL`) → `sale_consumption` (location, quantity, kind) → `sale_consumption_part` (size or add-on, its quantity, the **stored** recipe version) → `menu_recipe_line` of that version (`quantity_base`, `order_types`) |
| Dish and add-on names | `pos_menu_recipe_target` only (RCP-1 read contract, current names, as POS-6 7.1). **No other POS table is read.** |
| Recipes in force | `menu_recipe` + `menu_recipe_version` (`status = 'ACTIVE'`) + `menu_recipe_line`; batch heads by `wip_item_id` (5.3) |
| Rate | `averageAtSql` (6.1 D-2 / 6.2 D-4): average at the range's end, else today's default price, else none |

**Not available without POS tables: the order type of each sale** (Mahir shows it per food item). Inventory may read `pos_order` / `pos_order_line` only as a database backstop (MODULE-BOUNDARIES, POS-6 record); a report read would need a new POS read-contract view = a migration, not allowed here (Q-4). What the report shows instead is the recipe **line's** order-type limit (5.1), e.g. "Pizza · Large (Delivery, Takeaway)", which is recipe data.

## 2. Rules

| # | Rule |
|---|---|
| U-1 | Range = calendar days in Asia/Karachi, at most 366 days, `date_to` not after today (reuse 6.2's parser and `endOfKarachiDay`). |
| U-2 | **Locations:** one `KITCHEN` location, or "Sab kitchens" = every `KITCHEN` location of the branch in the caller's set (`allowedLocationIds`; Kitchen login: its kitchen). Freezers and stores are not kitchens here (Q-6). Another type, an unknown, foreign or out-of-scope id → `404 LOCATION_NOT_FOUND` (6.1 `scope()`). Summed over several kitchens, transfers between them cancel out (6.2 D-3). |
| U-3 | **Columns** (base unit, in the range; every ledger type in exactly one column, so **Bacha / kami = closing − opening of the location(s)**, the 6.2 identity; unit test against `STOCK_MOVEMENT_TYPES`, as 6.2's test): **Kitchen mein aaya** = Σ `RECEIPT`, `TRANSFER_IN`, `TRANSFER_OUT`, `TRANSFER_RETURN`, `TRANSFER_EXCESS_OUT`, `PURCHASE_RETURN`, `PRODUCTION_OUTPUT`, `PRODUCTION_REVERSAL` (signed: goods sent back or onward reduce it; may be minus) [DEFAULT, Q-1]; **Recipe se laga** = −Σ `SALE`, `SALE_REVERSAL`, `PRODUCTION_INPUT`, `PRODUCTION_INPUT_REVERSAL` [production part: DEFAULT, Q-2]; **Zaya** = −Σ `WASTAGE`; **Ginti ka farq** = Σ `ADJUSTMENT`, `OPENING` (signed), API also gives `count_part` = the `ADJUSTMENT`s linked from `stock_count_result` [DEFAULT, Q-3]; **Bacha / kami** = aaya − laga − zaya + ginti. |
| U-4 | **Rows:** stock items with at least one entry in the range at the location(s); filters category (`item_category`), search (name / code), "Sirf kami wale" = Bacha / kami < 0 (design). Order: item name, code. More than 5 000 rows → `400 STOCK_REPORT_TOO_LARGE`. |
| U-5 | **Rs** = round(quantity × rate, 2) per cell (laga, bacha / kami, each dish row), one rate per item (U-1 end); no rate → Rs empty, row counted in `no_rate_rows`. Cards: Σ Rs laga, Σ Rs bacha / kami (rows with a rate). |
| U-6 | **Dish rows** (with "Har ingredient ke neeche dishes bhi dikhao"): from the `SALE` / `SALE_REVERSAL` ledger rows of U-3 (same time and location filter, joined `stock_movement.id = sale_movement.movement_id`), so dish rows add up exactly to the sales part of "Recipe se laga". Each (consumption, item) quantity is split over the consumption's parts whose stored version has a line of that item, **in proportion to** `c.quantity × p.quantity × l.quantity_base`. This equals the recipe quantity exactly whenever no order-type limit dropped a line; otherwise it is a fair split that still adds up [DEFAULT (Master), technical]. Group key: target (size or add-on) + `l.quantity_base` + `l.order_types` (a recipe change in the range gives two rows). Row: name from `pos_menu_recipe_target` (`target_kind`, `item_name`, `size_name`), order-type limit, **bike** = Σ ± `c.quantity × p.quantity` over the parts that got a share (take-back counted minus on its own day), quantity per unit, used, Rs. One extra row "Batch banane mein" carries the production part (Q-2). Deal parts appear as their size (POS-6 R11). |
| U-7 | **Card "Bina recipe biki dishes"** = Σ `quantity` of `sale_consumption` kind `NO_RECIPE` made in the range at the location(s), not taken back (POS-6 7.1 rule). `FROM_SPARE` (no stock moved) and `NO_LOCATION` (no kitchen) are not counted; add-ons without a recipe stay on the existing "Sold without recipe" list (link shown to `recipe.view` holders). |
| U-8 | **Recipe mein kahan:** one stock item; every recipe **in force** (`ACTIVE` version) with a line of it: size, add-on, batch recipe. Row: kind, names (`pos_menu_recipe_target`; batch: the WIP item and its `output_quantity` + output unit), menu active flag, version no, quantity per unit (`quantity_base`; batch: `quantity_stock_base`, waste included), the line's `order_types` (null = Sab; batch: none). **Is arse mein bike** (sizes and add-ons only) = Σ `c.quantity × p.quantity` of consumptions made in the range (U-1), not taken back, at the caller's locations, whose stored part of that target has a version containing the item (so it counts the sales that took this item). Filter department (`t.department_id`; batch rows only under "Sab"). Order: kind (size, add-on, batch), item name, size order. |
| U-9 | **Who:** Ingredient usage: `stock.view` + `item.cost.view` (as 6.1 / 6.2). Recipe mein kahan: `recipe.view` (recipe content, as the Recipe screens) [DEFAULT, Q-5]; sold counts limited to the caller's location set. Other branch: nothing. |

## 3. API (GET only; strict query schemas; 400 / 401 / 403 / 404 as 6.2)

1. `GET /api/inventory/reports/ingredient-usage?date_from&date_to&location_id&category_id&search&only_short&with_dishes` → `{ date_from, date_to, location_id | null, rows[], totals: { used_value, balance_value, rows, no_rate_rows }, no_recipe_dishes }`. Row: `item_id, item_code, item_name, category_name, base_uom, came_in, used, used_production, wasted, count_diff, count_part, balance, unit_cost, cost_source, used_value, balance_value, dishes?[]`; dish: `target_kind ('SIZE' | 'ADDON' | 'PRODUCTION'), target_id | null, item_name, size_name, order_types | null, sold, per_unit, used, used_value`. Quantities text, 6 decimals; Rs text, 2 decimals. One statement (one snapshot), so dishes and cards belong to the rows.
2. `GET /api/inventory/reports/ingredient-usage/export.csv` — same filters; one line per ingredient, and with `with_dishes=true` one line per dish row under it (column "Dish"). Platform CSV cell rules.
3. `GET /api/inventory/reports/ingredient-where-used?item_id&date_from&date_to&department_id` → `{ item: { id, code, name, base_uom }, rows[] }`; unknown or other-branch item → `404 ITEM_NOT_FOUND` (existing code). `/export.csv` the same.

No new error code; `docs/reference/ERROR-CODES.md` is regenerated only if its generator lists the new source files of existing codes. DATABASE.md unchanged.

## 4. Code (reuse, no copy)

- `pg-stock-report-repository.ts`: new `ingredientUsage()` beside `stockReport()`, reusing `scope()`, `averageAtSql()`, `IN_RANGE` and one shared ledger-type → column map (the U-3 map is a regrouping of 6.2's types; the unit test checks both cover every type).
- `recipe-sql.ts`: new exported `recipesUsingItem(db, branchId, itemId, …)` built from the existing `TARGET_COLUMNS`, `targetsOf()` / `headColumn()` and the `ACTIVE` join used by `listRecipes` (no second target query).
- Range parsing, `endOfKarachiDay`, `STOCK_REPORT_MAX_ROWS`, `tooLarge`, CSV helpers and the reports page shell (`shared.tsx`, Print / PDF) reused from 6.1 / 6.2.
- Frontend: `features/stock/reports/IngredientUsagePage.tsx`, `WhereUsedPage.tsx`, tabs enabled on the Stock reports page; routes `/stock/reports/ingredient-usage`, `/stock/reports/where-used`.

## 5. Not touched

POS code and tables, `pg-stock-from-sales.ts` and the POS-6 reports (Sales usage, Sold without recipe), recipe write paths and approvals, 6.1 / 6.2 answers (refactors only by extraction, their tests unchanged and green), permissions, migrations, `runtime-grants.sql`, costing.

## 6. Speed (ADR-0021; QA states the volume)

Indexes used (all existing): `stock_movement_location_item_idx (location_id, item_id, created_at)`; `sale_movement` PK; `sale_consumption` PK and `sale_consumption_branch_time_idx`; `sale_consumption_part` PK `(consumption_id, part_no)`; `menu_recipe_line_item_unique (version_id, item_id)` and `menu_recipe_line_item_idx (item_id)`; `item_cost_history` as 6.1. Measure on test PostgreSQL with one year at POS-6's estimate (≈ 3.5 M `SALE` rows, 0.9 M consumptions, 3 kitchens) plus 1 M other ledger rows: 1 day, 31 days and 366 days, all kitchens, with and without dishes, and Recipe mein kahan for 366 days. Budget [DEFAULT (Master), technical]: report ≤ 1 s, with dishes ≤ 3 s, where-used ≤ 1 s for 31 days. If with-dishes for 366 days misses its budget, dishes are allowed for at most 92 days (a validation error on `with_dishes`, raised like the range check, as a `400`; the screen says why) rather than adding an index (that would be a migration).

## 7. Acceptance tests

Backend integration (test PostgreSQL only, never `erp_local`): each column from its ledger types; identity Bacha / kami = closing − opening (equal to the 6.2 report for the same location and range); transfers between two kitchens cancel under "Sab kitchens"; count part vs manual adjustment; calendar-day borders (entry at 23:59 / 00:00 Karachi); dish rows: size only, size + add-on sharing an item (split), order-type-limited box line (only the fitting sales counted), recipe changed mid-range (two rows), take-back in range and of a sale before the range, deal part; dish rows add up to the sales part; production sub-row; no-recipe card excludes spare / no-location / reversed; Rs per cell and totals, default-price and no-rate rows; filters and "Sirf kami wale"; Kitchen login sees only its kitchen, freezer / store / other-branch id → 404; each permission missing → 403; strict queries, range limits, 5 000 rows; CSV equals JSON. Where-used: menu, add-on and batch rows, only ACTIVE versions, order types, sold counts per stored version, department filter, `recipe.view` only. Unit: column map covers every ledger type once; schema parsing. Frontend: both screens, filters, dish toggle, cards, errors keep filters. Screenshot against both design boards. All existing backend and frontend suites, typecheck, lint, build.

## 8. Owner questions (DEFAULT applies until answered; the Master numbers them in OWNER-QUESTIONS.md)

| # | Question | Recommended DEFAULT |
|---|---|---|
| Q-1 | "Kitchen mein aaya": only transfers in and goods received there (design text), or net of what the kitchen sent back / onward, purchase returns and batches made there? | Net (U-3). With only "in", a kitchen that sends 10 kg back to the store shows 10 kg "bacha" that is not there; net makes Bacha / kami equal to the real change in the kitchen's stock. |
| Q-2 | Ingredients used to make a batch **at a kitchen** (production): in "Recipe se laga" or apart? | In "Recipe se laga", as one dish row "Batch banane mein" (the batch recipe is a recipe). |
| Q-3 | "Ginti ka farq": only count differences, or also hand-entered adjustments and opening entries? | One column with all of them (so the sum still checks), the count part shown under it in grey. |
| Q-4 | Mahir shows the order type of each food item sold (dine-in, delivery …). That needs a new POS read view (a migration), not allowed tonight. Needed later? | Not now: the recipe line's order-type limit is shown; a later small slice can add the POS view if wanted. |
| Q-5 | Who may open "Recipe mein kahan"? | Whoever may see recipes (`recipe.view`: Owner, Manager), as the Recipe screen. |
| Q-6 | Is a kitchen's freezer part of that kitchen in this report? | No: kitchen locations only; goods moved to the freezer count as sent out (net "aaya"). |
