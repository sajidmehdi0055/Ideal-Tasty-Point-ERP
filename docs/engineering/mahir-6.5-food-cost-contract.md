# Mahir slice 6.5 — Food cost and margin: contract

Status: CONTRACT for the build. Date 2026-12-24. Branch `feat/mahir-6.5-food-cost` (contains main 5cf95f11). Module: Inventory, with two new POS-owned read views. Authority: ERP-ROADMAP 4a Phase 6; screen list [6-inventory-reports.md](../requirements/mahir-parity/6-inventory-reports.md) 6.5; design https://claude.ai/artifact/Kg38reuZN9uTpuJ4atDv7X (boards `Main.dc.html`, `Targets.dc.html`; sample figures only); owner answers **PKQ-182 … PKQ-185** and **PKQ-210** (CONFIRMED). The report reads only; the one write is the target %. Review: two separate reviewers (QA, Security); full suites once, on the final commit. DEFAULT marks a choice the owner has not made.

## 1. What is built

1. Report **Food cost**: every food item and size with its price, recipe cost, food cost %, target, margin, and the recipe cost at the newest purchase rate; ingredient rows; three cards; CSV; print.
2. Screen **Target food cost %** per department.
3. One migration: table `food_cost_target`, views `pos_menu_price_read` and `pos_department_read`.

**No new permission, no change to anyone's rights, no new dependency, no change to an existing calculation or answer.**

## 2. Ownership

- **Prices are POS's.** Inventory reads them only through the new POS-owned view `pos_menu_price_read` (as `pos_menu_recipe_target`, `pos_spare_wastage_read`, `pos_bank_account_read`). It applies POS's own price rule `pos_group_price()` (3.6b), so Inventory never repeats it. Names come from `pos_menu_recipe_target`. That view is not widened: it serves `recipe.view` screens, which must not start carrying prices.
- **Departments are POS's; the target is Inventory's.** It is a costing rule that only this report uses. A column on `pos_department` was rejected: each change would raise the menu version, make every Counter reload its menu, and put a cost figure in a POS record. `pos_department_read` gives the department list (it includes departments without food items, such as BBQ on the design).
- Inventory names no other POS table for this slice. The builder adds both read contracts to MODULE-BOUNDARIES.md.

## 3. Migration `202612310630_inventory_food_cost_target`

Number set by the owner 2026-12-25 ("6.5 ka migration number 202612310630 rakho"): it was 0460 until then, which chat 4 had also taken; the prototype and the first review ran under 0460. 0430, 0440 and 0450 are reserved by other branches. The Master fixes the final number at merge: it must be higher than every migration already applied anywhere, because the migration tool refuses a lower number that arrives later.

```sql
-- Up Migration
CREATE TABLE food_cost_target (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  department_id uuid NOT NULL,
  target_pct numeric(4,1) CONSTRAINT food_cost_target_range CHECK (target_pct > 0 AND target_pct <= 100),
  actor_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  actor_role text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT food_cost_target_department FOREIGN KEY (department_id, branch_id)
    REFERENCES pos_department (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX food_cost_target_current_idx ON food_cost_target (department_id, id DESC);

CREATE FUNCTION inventory_validate_food_cost_target() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_pct numeric(4,1);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('food_cost_target:' || NEW.department_id, 0));
  NEW.actor_role := inventory_actor_role(NEW.actor_id, NEW.branch_id);
  IF NEW.actor_role NOT IN ('OWNER', 'MANAGER') THEN
    RAISE EXCEPTION 'FOOD_COST_TARGET_OWNER_MANAGER_ONLY: only an Owner or a Manager sets a target food cost';
  END IF;
  NEW.created_at := clock_timestamp();
  SELECT target_pct INTO current_pct FROM food_cost_target
   WHERE department_id = NEW.department_id ORDER BY id DESC LIMIT 1;
  IF NEW.target_pct IS NOT DISTINCT FROM current_pct THEN
    RAISE EXCEPTION 'FOOD_COST_TARGET_UNCHANGED: the department already has this target';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER food_cost_target_validate BEFORE INSERT ON food_cost_target
FOR EACH ROW EXECUTE FUNCTION inventory_validate_food_cost_target();
CREATE TRIGGER food_cost_target_immutable BEFORE UPDATE OR DELETE ON food_cost_target
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER food_cost_target_no_truncate BEFORE TRUNCATE ON food_cost_target
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

CREATE VIEW pos_menu_price_read AS
  SELECT s.id AS menu_item_size_id, s.branch_id, i.category_id, t.order_type,
         COALESCE(pos_group_price(s.id, t.order_type), s.price)::numeric(14,2) AS price,
         (i.active AND s.active AND c.active AND d.active) AS on_menu
  FROM menu_item_size s
  JOIN menu_item i ON i.id = s.menu_item_id
  JOIN menu_category c ON c.id = i.category_id
  JOIN pos_department d ON d.id = i.department_id
  CROSS JOIN (VALUES ('DINE_IN'), ('TAKEAWAY'), ('DELIVERY'), ('MARKET_DELIVERY'), ('CAR_SERVICE')) AS t(order_type)
  WHERE s.item_kind = 'ITEM';
CREATE VIEW pos_department_read AS
  SELECT id, branch_id, name, sort_order, active FROM pos_department;

-- Down Migration
LOCK TABLE food_cost_target IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM food_cost_target) THEN
    RAISE EXCEPTION 'Rollback of slice 6.5 refused: food cost targets were entered and are never deleted';
  END IF;
END $$;
DROP VIEW pos_department_read;
DROP VIEW pos_menu_price_read;
DROP TABLE food_cost_target;
DROP FUNCTION inventory_validate_food_cost_target();
```

```sql
-- runtime-grants.sql (stamped, no grant: id, actor_role, created_at; no UPDATE, DELETE or TRUNCATE)
GRANT SELECT ON pos_menu_price_read, pos_department_read, food_cost_target TO :"runtime_role";
GRANT INSERT (branch_id, department_id, target_pct, actor_id) ON food_cost_target TO :"runtime_role";
```

- **One insert-only table is both the setting and its history** (as `menu_recipe_group_assignment`, 5.2). Current target = the newest row (highest id) of the department; NULL = emptied; no row = never set. Each row says who, in which role and when, so there is no separate audit table.
- One decimal place, because the screen shows the food cost % with one decimal and the two are compared as shown (F-9).
- **Impact and recovery:** additive; no existing row is read or changed; nothing is seeded, so no department has a colour until a target is typed. Down works while no target exists and refuses afterwards (guardrail 7); then recovery is a forward fix or a restore of the backup taken before the update.

**Run while writing this contract** (PostgreSQL 16 in a throwaway cluster, removed afterwards; never `erp_local`): results in section 10.

## 4. Who may do what

| Action | Rule |
|---|---|
| See the report and its CSV; see targets | `item.cost.view` (PKQ-182). No `stock.view`: no stock figure is shown |
| Newest purchase rate and its column | also `purchase.view`, the existing rule for purchase rates (4.1 D-9). Without it the keys are absent from the answer and the column is not drawn |
| Ingredient rows | also `recipe.view`, the existing rule for recipe content. Without it `with_ingredients=true` answers 403 and the toggle is hidden |
| **Change a target** | **Owner and Manager (PKQ-210)**: `item.cost.view` **and** login role `OWNER` or `MANAGER` |

**No existing permission fits "change a target" by itself.** Owner and Manager both hold `item.cost.view`, but the Owner can tick it for any role, and it is a "see" permission. `menu.price` and `menu.manage` can also be ticked for any role and mean something else. The only two codes that can never leave Owner and Manager are `purchase.return` and `supplier.price.manage` (`OWNER_MANAGER_ONLY_CODES`); using either would tie the target to an unrelated right. Closest option, used here: the existing view code plus a role check, as wastage approval and production take-back already do. The database repeats it (section 3). The permission catalog stays as it is.

What 7.1 custom roles do with it: a custom role's login role is its base.

- Base Manager with `item.cost.view` ticked: sees the report and may change targets, as with the other Owner / Manager rules.
- Base Manager without `item.cost.view`, or a Manager whose `item.cost.view` is blocked: neither sees nor changes.
- Any other base (or a Store Keeper, Cashier, Accountant) with `item.cost.view` ticked: sees only; the change answers 403.
- "Who can do what" (7.2) shows `item.cost.view` as today; it cannot show the role part. The builder leaves its label unchanged.

**Kitchen logins:** 403 on every route here, also with `item.cost.view` ticked: the report covers the whole menu of the branch and cannot be narrowed to one kitchen's stock locations. Department screens hold only `kds.*` codes, so 403. **Branch:** every read filters `branch_id` from the session; another branch's department is 404.

## 5. Calculation

| # | Rule |
|---|---|
| F-1 | **Rows:** one per size of kind ITEM with `on_menu` true (item, size, category and department all switched on). "Not available today" does not remove a row. Deals and add-ons are not rows (PKQ-211). |
| F-2 | **Price** = `pos_menu_price_read.price` for the chosen type: Dine-in (default), Delivery, Takeaway (PKQ-184). The price group's price counts, else the normal price. No commission taken off. The view also has Market Delivery and Car Service; the screen does not offer them, as the owner named three. Tax: PKQ-213. |
| F-3 | **Recipe** = the version in force (`ACTIVE`). Waiting and replaced versions do not count. Only lines whose `order_types` is null or contains the chosen type (5.1), so a delivery box costs nothing at Dine-in. |
| F-4 | **Today's rate** of a normal ingredient = its weighted average, else its default price, else none (4.1 D-13, 6.1 D-2). |
| F-5 | **Batch (WIP) item:** unit cost of its batch recipe in force, nested, with every ingredient at F-4 rates, waste % and extra cost included (the 5.3 rule, `batchUnitCosts`). If that gives no figure (no batch recipe, or one of its ingredients has no rate): the item's F-4 rate, marked as such (PKQ-212). The batch recipe comes first because production does not feed the average (4.1 D-2), so an average of a WIP item would be stale. |
| F-6 | **Newest purchase rate** = `last_buy` of 4.1 D-5 (`item-cost.ts`): newest by purchase date, then entry time; rate ÷ the pack factor **stored on the receipt line**, else the pack's current factor; 6 decimals. It is the bill rate before discount and charges, as "Last price" on the Item page. Batch items: F-5 with these rates. An ingredient never purchased uses its F-4 rate, marked (PKQ-214). |
| F-7 | **Line cost** = round(`quantity_stock_base` × rate, 2); **recipe cost** = sum of its lines. One line without a rate → no recipe cost ("n cheezon ka rate nahi"), never a part total (5.3). Same for the newest-purchase total. |
| F-8 | A recipe marked "uses no stock", or with no line for the chosen type, costs 0.00: a known cost, 0.0 %, counted in the average. |
| F-9 | **Food cost %** = round(cost ÷ price × 100, 1). **Margin** = price − cost (may be minus). **Above target** when the % **as shown** is greater than the target; equal is not above. |
| F-10 | **State**, first match: `NO_RECIPE` "Recipe nahi" · `NO_RATE` "Rate nahi" · `NO_PRICE` "Price nahi" (price 0.00: no %, margin still shown) · `NO_TARGET` (no colour, PKQ-183) · `ABOVE` "Target se upar" · `OK` "Theek". |
| F-11 | **Cards:** *Ausat food cost* = plain average of the shown % over rows that have one, 1 decimal (so it can be checked by hand), "–" if none; *Target se upar* = `ABOVE` rows; *Recipe nahi* = `NO_RECIPE` rows, with "+ n mein rate nahi" under it when there are any. Cards follow price, department, category and search, **not** the "Dikhao" select; otherwise "Sirf target se upar" would show an average of only the bad rows. |
| F-12 | Rounding is half away from zero, in exact integers (bigint paisa / micro-units) or SQL numeric. The one float left is the inside of `batchUnitCosts`, as today; its result is fixed to 6 decimals before use, as 5.4 does. |

The recipe screen, production and wastage keep the last purchase rate (their contracts), so a recipe's cost there can differ from this report. The page note says which rate it uses. **Replaced by PKQ-313 (2026-12-31): they now use F-4 and F-5 as this report does.** [contract](fix-average-cost-and-item-list-contract.md)

## 6. API

Strict query and body schemas; 400 / 401 / 403 as the other stock reports.

1. `GET /api/inventory/reports/food-cost?price_type&department_id&category_id&search&show&with_ingredients`
   - `price_type`: `DINE_IN` (default) | `DELIVERY` | `TAKEAWAY`. `show`: `ALL` (default) | `ABOVE` | `NO_RECIPE`. `search`: item name or code.
   - Answer: `{ price_type, rows[], summary: { items, average_pct | null, above, no_recipe, no_rate } }`.
   - Row: `menu_item_size_id, item_code, item_name, size_name, only_size, category_name, department_id, department_name, price, recipe_cost | null, food_cost_pct | null, target_pct | null, margin | null, state, lines_without_rate, last_cost? | null, ingredients?[]`.
   - `only_size` (added 2026-12-25): true when the dish has no other size on the menu. It is asked of the menu, never of the filtered rows. The screen and the print leave out the name "Regular" only then.
   - Ingredient: `item_id, item_name, base_uom, is_batch, quantity, rate | null, rate_source ('BATCH_RECIPE' | 'AVERAGE' | 'DEFAULT' | null), line_cost | null, last_rate? | null, last_line_cost? | null, last_is_fallback?`.
   - Rs and % are text: money 2 decimals, rates 6, % 1. Order: department sort order, item name, size order.
   - More than 5 000 rows → `400 STOCK_REPORT_TOO_LARGE`, never a cut list.
2. `GET /api/inventory/reports/food-cost/export.csv` — same filters and permissions; one line per item, one per ingredient under it when asked. Platform `csvFile` / `text` / `num` cells (formula guard); `sendCsv`.
3. `GET /api/inventory/food-cost/targets` → `{ can_edit, rows: [{ department_id, department_name, target_pct | null, items }] }`: departments switched on, in their order; `items` = sizes on the menu.
4. `PUT /api/inventory/food-cost/targets` `{ changes: [{ department_id, target_pct: "30" | "30.5" | null, expected_pct: … | null }] }`, 1 … 200, each department once → the answer of 3. All or nothing, one transaction: permission and role before the body is read; advisory locks in department id order; then current values.
   - Value already as asked → left out, no row written, no error (so a repeated save is safe).
   - `expected_pct` not the stored one → `409 FOOD_COST_TARGET_CHANGED { departments: [{ department_id, current_pct }] }`, nothing saved.
   - Unknown or other branch → `404 POS_DEPARTMENT_NOT_FOUND`; switched off → `409 DEPARTMENT_INACTIVE` (both existing codes).
   - The two database refusals map to 403 `FORBIDDEN` and 409 `FOOD_COST_TARGET_CHANGED`.

The report reads everything in one `REPEATABLE READ READ ONLY` transaction, so prices, recipes, rates and targets belong together.

## 7. Code and screens (reuse, no copy)

- `recipe-sql.ts`: the rate SQL becomes a parameter of `readLineRates` / `loadBatchCostSources` with three settings: `PURCHASE` (today's, the default, byte-for-byte the same results), `AVERAGE` (F-4, F-5), `NEWEST` (F-6). `batchLineRate` gets an optional fallback rate for a WIP item, used only by the two new settings. **Existing callers pass nothing and their tests stay unchanged.**
- `item-cost.ts`: the `last_buy` rate SQL is extracted and shared, not copied.
- New: `domain/food-cost.ts` (pure rules F-7 … F-12), `persistence/pg-food-cost-repository.ts`, `application/food-cost-service.ts`, `api/food-cost-routes.ts`. Money through `platform/text/money.ts`.
- Frontend `features/stock/reports/`: `FoodCostPage.tsx` at `/stock/reports/food-cost`, `FoodCostTargetsPage.tsx` at `/stock/reports/food-cost/targets` (opened by a button "Target %" on the report). Tab "Food cost" in `ReportTabs`; the entry "Food cost aur margin" on All reports opens. Reuse the page shell, `useCsvDownload`, `formatSignedMoney`, Print / PDF, and the department list as in `WhereUsedPage`.
- Targets screen: read only when `can_edit` is false. On 409 it reads again, keeps what was typed and marks the changed departments. Leave guard as elsewhere.
- Docs: MODULE-BOUNDARIES (POS and Inventory records), screen list 6.5, DATABASE.md and ERROR-CODES.md regenerated, `backend/README.md` migration list; tests that name the newest migration.

## 8. Tests

**Unit:** F-7 … F-12: half-paisa rounding, 30.0 vs 30.04 vs 30.1 against 30, equal to target, price 0, cost above price, no stock, average of shown figures. `batchLineRate` without the fallback unchanged.

**Integration (test PostgreSQL only, never `erp_local`):**
- Prices: normal, group price, group price 0.00, group switched off, each of the three types.
- Recipes: line limited to Delivery in and out; waiting version ignored; none; uses no stock.
- Rates: average, default, none; batch, nested batch, batch with waste and extra cost, batch with a missing rate (with and without a default price); newest purchase with a changed pack factor, never purchased.
- Rows: item, size, category or department off; deal and add-on absent; every filter; cards unaffected by `show`; 5 000 limit.
- Targets: set, change, empty, repeat, stale `expected_pct`, two saves at once (one wins), range and decimals, switched-off and other-branch department, all-or-nothing.
- Permissions: each code missing (403, absent keys); Store Keeper with `item.cost.view` ticked sees but cannot change; custom role on a Manager base and on another base; Kitchen login 403; Department screen 403; both branches.
- Database: update, delete and truncate refused; direct insert by a non-Owner / Manager refused; migration fresh, re-run, upgrade, down empty, down refused with data; shipped grants only.
- CSV equals JSON; formula guard on an item named `=1+1`.

**Must stay green unchanged:** recipes, batch recipes, recipe tools, production, wastage, item levels, 6.1 / 6.2 / 6.4 / 6.7 reports, price groups 3.6b / 3.6c, custom roles 7.1.

**Frontend:** both screens, filters, ingredient toggle, states, no column without `purchase.view`, read-only targets, 409 on save, errors keep filters.

**Speed** [DEFAULT (Architect), technical]: 1 200 sizes, 10 lines each, 400 ingredients, 40 batch items (2 levels), one year of purchases: report ≤ 1 s, with ingredients ≤ 1.5 s. The reviewer states the measured figures.

| QA checks | Security checks |
|---|---|
| Recomputes by hand at least: a normal item, a nested batch, a Delivery price with a box, an item at exactly its target | Section 4 on every route including CSV, with direct calls, not only the screen |
| Existing recipe, production and wastage figures unchanged | Absent keys really absent (not null) without `purchase.view` / `recipe.view` |
| Screenshot of both screens against the two design boards | Branch isolation in every query and in the views' use; Kitchen login |
| Migration paths, concurrency, speed, full suites on the final commit | Grants minimal; history cannot be changed; no bypass of the role check through custom roles or overrides; CSV formula guard |

## 9. Not in this slice

Actual food cost from sales and variance; menu engineering (8.7); lowest / highest / period purchase rate as Mahir; target per dish; app commission; suggested prices; deals and add-ons; a screen for the history of targets (the record is kept); changing which rate the recipe, production or wastage screens use.

**8.7 may reuse:** `pos_menu_price_read`, the `AVERAGE` rate setting, and `food-cost.ts`. It must take sold quantities through its own POS read contract, and must not treat today's cost as the cost on the day of the sale.

## 10. Prototype results (section 3, 2026-12-24)

The SQL of section 3 was taken from this file and run with node-pg-migrate (`--no-single-transaction`), then the shipped grants plus the two new lines.

- Fresh to 202612310420, then upgrade to this migration (0460 at that time): applied. Re-run: "No migrations to run!". Down while empty, then a schema dump: identical to the dump before the upgrade. Up again: applied. Down with 3 target rows: refused, the 3 rows kept.
- As the runtime role: Owner sets 30 → stored 30.0, role stamped; Manager empties it → stored; the same value again, and emptying a never-set one → `FOOD_COST_TARGET_UNCHANGED`; Store Keeper → `FOOD_COST_TARGET_OWNER_MANAGER_ONLY`; department of another branch, 0 and 100.1 → refused by the constraints; 100 → stored. Update and delete → permission denied. As the owner of the tables, update, delete and truncate → "Inventory historical records are immutable".
- `pos_menu_price_read`, 1 200 sizes, one price group on 400 of them: the group price appears for Delivery and Market Delivery only; reading one order type joined to `pos_menu_recipe_target` took 18 ms.
- Not run here (the builder's tests): two saves at the same moment, the API, the whole report's speed. The project uses PostgreSQL 17; this container has 16.

## 11. Owner questions (none stops the build; the DEFAULT applies until answered)

| # | Question | Recommended DEFAULT |
|---|---|---|
| PKQ-211 | Should deals and add-ons (extra cheese) also be in the Food cost report? A deal's cost depends on what the customer picks, and an add-on has no department, so no target. | Not now: food items and their sizes only, as on the design. |
| PKQ-212 | A prepared item without a usable batch recipe (for example boneless made by manual production): which rate? | The item's average if it has one, else its default price, else "Rate nahi" (F-5). |
| PKQ-213 | When tax is switched on later (off today, PKQ-07) and menu prices include it: food cost % on the price with tax, or without? | The menu price as it is now. Must be answered before tax-inclusive prices are switched on. |
| PKQ-214 | "Aakhri khareed par", when an ingredient was never purchased: use today's rate for it, or show no figure for the dish? | Today's rate, with a mark on that ingredient. |

## 12. Builder notes (2026-12-25)

1. **Speed** (`mahir-6.5-food-cost-speed-postgres.test.ts`, real HTTP as the runtime role, PostgreSQL 16, a shared 2-core machine): 1 200 sizes × 10 lines, 400 ingredients (300 with an average, 50 never purchased), 40 batch items in 2 levels, 64 050 purchase lines over one year. Median of 7: report 273 ms, with ingredients 362 ms (3.7 MB), CSV with ingredients 399 ms, targets 10 ms. Limits 1 s / 1.5 s.
2. The newest-purchase query reads the item's own purchases first (`OFFSET 0`): without it PostgreSQL walked the whole purchase list by date for an item that was never purchased (report 752 ms instead of 273 ms). The existing last-purchase query of the recipe screens has the same shape and was not changed (section 1). **Later follow-up:** QA measured it at 15 ms for one never-purchased item and 684 ms for 50; the same `OFFSET 0` would be the fix, in a task of its own.
3. **PKQ-212**: section 11 named only the typed rate; its wording was corrected on 2026-12-25 to match F-5 and OWNER-QUESTIONS.md, which the build follows: average, else default price, else "Rate nahi".
4. **Added to the answer of 6.1:** `summary.averaged`, how many rows the average is of. The card "Recipe wale n items ka seedha ausat" needs it: rows with price 0 have a recipe but no %, and the rows sent follow `show`.
5. `last_is_fallback` marks the ingredient itself (`*` on the screen). A batch item priced by its batch recipe is not marked when something inside it was never purchased.
6. The 5 000-row limit counts sizes before `show` (the cards need them all); ingredient rows are not counted, as in 6.4. An unknown department in the report filter answers 404, an unknown category gives no rows.
7. `DEPARTMENT_INACTIVE` and `POS_DEPARTMENT_NOT_FOUND` carry `ids`, as POS sends them. A department screen is refused earlier, by the station guard (`403 STATION_NOT_ALLOWED`).
8. Rs on the screen use the shared `formatSignedMoney`, so whole rupees show without ".00" (the design shows "42.00"). The CSV has both decimals.
9. The department and category selects need `menu.view` or `pos.setup`, as in "Recipe mein kahan"; both screens use one new hook, `useMenuOptions`. The Food cost tab is hidden for a Kitchen login even with `item.cost.view` ticked.
10. The final migration number is the Master's at merge (section 3); it also stands in runtime-grants.sql, backend/README.md, MODULE-BOUNDARIES.md, DATABASE.md, four migration-list tests and the 6.5 integration test.
11. **Dish names** (QA, 2026-12-25): screen and print leave out the size "Regular" only when `only_size` is true. This is the report's own rule: the POS screens go by the name alone, which here would leave a dish without its size when a filter hides the other sizes. No POS file is touched. The CSV always has the size.
12. **Phone:** the target table has no minimum width; under 640 px the target and item columns are fixed and the name takes the rest, so nothing scrolls sideways at 390 px. Printed ingredient lines are indented with non-breaking spaces.
