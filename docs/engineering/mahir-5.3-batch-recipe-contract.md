# Mahir slice 5.3 — Batch recipe (recipe of a WIP item): contract

Status: CONTRACT for the build. Date 2026-12-18. Branch `feat/mahir-5-recipe-production`. Authority: ERP-ROADMAP 4a Phase 5 ("batch waste % and unit cost"); screen list and slice table [5-recipe-production-wastage.md](../requirements/mahir-parity/5-recipe-production-wastage.md) (owner answers PKQ-110 … PKQ-112); approved design board "5.3 Batch recipe" (copy `docs/design/mahir-5/Batch.dc.html`; `Production.dc.html` shows how 5.4 will use it). Builds on RCP-1 ([rcp-1-prd-0-contract.md](rcp-1-prd-0-contract.md) 2, 5, 8, 11, 12) and 5.1 ([mahir-5.1-packing-order-type-contract.md](mahir-5.1-packing-order-type-contract.md)). Kept: Owner approval of recipe changes (PKQ-26 / PKQ-89).

Not money: no bill, payment, price, cash or stock change (the cost figures are a read-only preview). Review: one combined QA + Security agent (AGENTS.md gate 4).

## 1. What is built

1. **A batch recipe per WIP item** (`item_master.primary_item_type = 'WIP_SEMI_FINISHED'`), one per item per branch (as one menu recipe per size). Header per version: **output per batch** in the item's base unit (20 kg, 60 ball; no pack), **extra cost** Rs per batch (gas, labour; default 0), **instructions** (optional text, line breaks allowed).
2. **Lines** as menu recipe lines (stock item, quantity in base unit or a pack, 1 … 40 lines, an item once) plus **waste %** (0 ≤ w < 100, two decimals, default 0). "Stock se kam hoga" = base quantity × (1 + w / 100), stored per line. A line may be another WIP item (**nested**); it then stands for that item's stock, not its raw materials (design note "Recipe ke andar recipe").
3. **No cycle.** A batch recipe may not contain its own output item, directly or through nested batch recipes whose versions are in force or waiting (ACTIVE / PENDING). Enforced in the database (section 2) and checked first by the service for a clean answer.
4. **Versions and approval exactly as menu recipes** (PKQ-26 / PKQ-89; DEFAULT (Master), screen list "Kept ours"): the same version table, statuses, insert/update/approval triggers, `inventory_recipe_direct_allowed`, audit, notification `recipe.change_approval_needed`, approvals page. Any change — a line, a waste %, the output, the extra cost or the instructions — is a new version.
5. **Cost preview** (read-only, only with `purchase.view`, as RCP-1 5.5): line cost = stock quantity (with waste) × rate per base unit. Rate: a non-WIP item — the existing last-purchase-rate lateral (unchanged); a WIP item — the **unit cost of that item's batch recipe in force**, computed the same way at today's rates (recursively; the graph has no cycle), else unknown. Batch total = known ingredient costs + extra cost; **unit cost = total ÷ output**; total and unit cost are shown only when every line has a rate (otherwise "n lines without rate"). Average cost replaces the last purchase rate in Phase 4 (another chat; nothing here touches Phase 4 files). **Replaced by PKQ-313 (2026-12-31): average rate, else default price, instead of the last purchase rate; a WIP line of a menu recipe has a cost too.** [contract](fix-average-cost-and-item-list-contract.md)
6. **POS-6 never sees a batch recipe** (by construction: a batch head has `target_id` NULL and POS-6 reads only `target_id = ANY(size / add-on ids)`; section 2.1). 5.3 deducts no stock and does not change PRD-0 batch entry. 5.4 Production will use the batch version in force, scaled to "kitna banana hai", or a manual list (PKQ-110).
7. **Hooks, not built:** recipe group (5.2) and shelf life (5.6, a field on the item form) get no column, field or UI here; the editor header (section 4) leaves their rows out and 5.2 / 5.6 add them.

## 2. Database — migration `202612310020_inventory_batch_recipes.sql`

Number = next above main's highest (now `202612290010`); renumbered above main's highest at merge if another slice lands first (`--check-order false` is never used; the migration-list test is updated with the name).

**Schema choice (reuse, not a parallel set):** extend `menu_recipe` with target kind `BATCH` and `wip_item_id`; put the three header fields on `menu_recipe_version` (NULL for menu versions); put `waste_pct` and a generated `quantity_stock_base` on `menu_recipe_line`. Every existing constraint, trigger, index and the approval rule stay as they are and now also guard batch recipes. Why not new tables: versions, approval, audit, notifications, idempotency and the approval queue would all be copied. Why `wip_item_id` instead of putting the item in `target_id`: `target_id` is `GENERATED ALWAYS AS (COALESCE(menu_item_size_id, menu_addon_id))`; PostgreSQL 16 cannot change a generation expression without dropping and re-adding the column; dropping its NOT NULL instead keeps every menu row and the POS-6 key untouched and makes "POS-6 never picks a batch recipe" structural (tested on PG 16.15: DROP NOT NULL on a stored generated column, a partial-index `ON CONFLICT`, generated column computed after BEFORE triggers).

### 2.1 Up

```sql
-- 1. Head: target kind BATCH (widened only after checking the current text).
DO $$ BEGIN
  IF (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
      WHERE c.conrelid = 'menu_recipe'::regclass AND c.conname = 'menu_recipe_target_kind_check')
     IS DISTINCT FROM 'CHECK ((target_kind = ANY (ARRAY[''SIZE''::text, ''ADDON''::text])))' THEN
    RAISE EXCEPTION 'menu_recipe_target_kind_check is not the expected definition: merge by hand';
  END IF;
END $$;
ALTER TABLE menu_recipe
  DROP CONSTRAINT menu_recipe_target_kind_check,
  ADD CONSTRAINT menu_recipe_target_kind_check CHECK (target_kind IN ('SIZE', 'ADDON', 'BATCH')),
  ADD COLUMN wip_item_id uuid CONSTRAINT menu_recipe_wip_item REFERENCES item_master(id) ON DELETE RESTRICT,
  ADD CONSTRAINT menu_recipe_batch_target CHECK ((target_kind = 'BATCH') = (wip_item_id IS NOT NULL)),
  ALTER COLUMN target_id DROP NOT NULL,
  ADD CONSTRAINT menu_recipe_target_id_menu_only CHECK ((target_kind = 'BATCH') = (target_id IS NULL));
CREATE UNIQUE INDEX menu_recipe_wip_item_unique ON menu_recipe (wip_item_id) WHERE wip_item_id IS NOT NULL;

CREATE FUNCTION inventory_validate_batch_recipe_head() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE it record;
BEGIN
  IF NEW.target_kind <> 'BATCH' THEN RETURN NEW; END IF;
  SELECT branch_id, primary_item_type INTO it FROM item_master WHERE id = NEW.wip_item_id FOR SHARE;
  IF it.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'A batch recipe names a WIP item of the same branch';
  END IF;
  IF it.primary_item_type <> 'WIP_SEMI_FINISHED' THEN
    RAISE EXCEPTION 'BATCH_ITEM_NOT_WIP: a batch recipe is for a WIP / semi-finished item';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER menu_recipe_batch_head BEFORE INSERT ON menu_recipe
FOR EACH ROW EXECUTE FUNCTION inventory_validate_batch_recipe_head();

-- 2. Version header (batch only). output_uom_id is stamped (no grant).
ALTER TABLE menu_recipe_version
  ADD COLUMN output_quantity numeric(18,6),
  ADD COLUMN output_uom_id uuid CONSTRAINT menu_recipe_version_output_uom REFERENCES uom_master(id) ON DELETE RESTRICT,
  ADD COLUMN extra_cost numeric(14,2),
  ADD COLUMN instructions text,
  ADD CONSTRAINT menu_recipe_version_batch_header CHECK (
    (output_quantity IS NULL) = (output_uom_id IS NULL) AND (output_quantity IS NULL) = (extra_cost IS NULL)
    AND (output_quantity IS NOT NULL OR instructions IS NULL)
    AND (output_quantity IS NULL OR (output_quantity > 0 AND output_quantity <= 100000))
    AND (extra_cost IS NULL OR (extra_cost >= 0 AND extra_cost <= 10000000))
    AND (instructions IS NULL OR (char_length(instructions) BETWEEN 1 AND 2000 AND instructions = btrim(instructions)
         AND instructions !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f\u061c\u2028\u2029\u202a-\u202e\u2066-\u2069]')));

-- Batch versions: graph lock (cycle check, 2.2), output item active and WIP,
-- 1 … 40 lines, unit stamped, extra cost 0 when absent. Menu versions: no header.
CREATE FUNCTION inventory_validate_batch_recipe_version() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record; it record;
BEGIN
  SELECT target_kind, wip_item_id INTO r FROM menu_recipe WHERE id = NEW.recipe_id;
  IF r.target_kind IS DISTINCT FROM 'BATCH' THEN
    IF NEW.output_quantity IS NOT NULL OR NEW.output_uom_id IS NOT NULL OR NEW.extra_cost IS NOT NULL OR NEW.instructions IS NOT NULL THEN
      RAISE EXCEPTION 'Only a batch recipe has an output, an extra cost and instructions';
    END IF;
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('batch_recipe_graph:' || NEW.branch_id, 0));
  SELECT active, primary_item_type, base_uom_id INTO it FROM item_master WHERE id = r.wip_item_id FOR SHARE;
  IF NOT it.active THEN
    RAISE EXCEPTION 'BATCH_ITEM_INACTIVE: a batch recipe of an inactive item cannot change';
  END IF;
  IF it.primary_item_type <> 'WIP_SEMI_FINISHED' THEN
    RAISE EXCEPTION 'BATCH_ITEM_NOT_WIP: a batch recipe is for a WIP / semi-finished item';
  END IF;
  IF NEW.output_quantity IS NULL OR NEW.line_count < 1 THEN
    RAISE EXCEPTION 'A batch recipe version has an output quantity and at least one line';
  END IF;
  NEW.output_uom_id := it.base_uom_id;
  NEW.extra_cost := COALESCE(NEW.extra_cost, 0);
  RETURN NEW;
END $$;
-- Named to fire after menu_recipe_version_validate_insert (BEFORE triggers run in name order), so a raw-SQL
-- writer takes the recipe lock and the proposer's user row before the graph lock, as the service does.
CREATE TRIGGER menu_recipe_version_validate_insert_batch BEFORE INSERT ON menu_recipe_version
FOR EACH ROW EXECUTE FUNCTION inventory_validate_batch_recipe_version();

-- The header is content: it never changes (the RCP-1 update guard is unchanged).
CREATE FUNCTION inventory_guard_batch_recipe_header() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.output_quantity IS DISTINCT FROM OLD.output_quantity OR NEW.output_uom_id IS DISTINCT FROM OLD.output_uom_id
     OR NEW.extra_cost IS DISTINCT FROM OLD.extra_cost OR NEW.instructions IS DISTINCT FROM OLD.instructions THEN
    RAISE EXCEPTION 'The content of a recipe version never changes';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER menu_recipe_version_batch_header_frozen BEFORE UPDATE ON menu_recipe_version
FOR EACH ROW EXECUTE FUNCTION inventory_guard_batch_recipe_header();

-- 3. Lines: waste % (batch only) and the stock quantity (generated after the
-- BEFORE triggers stamped quantity_base; menu lines: = quantity_base).
ALTER TABLE menu_recipe_line
  ADD COLUMN waste_pct numeric(5,2) CONSTRAINT menu_recipe_line_waste_pct CHECK (waste_pct IS NULL OR (waste_pct >= 0 AND waste_pct < 100)),
  ADD COLUMN quantity_stock_base numeric(18,6) GENERATED ALWAYS AS (round(quantity_base * (1 + COALESCE(waste_pct, 0) / 100), 6)) STORED;

CREATE FUNCTION inventory_validate_batch_recipe_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  SELECT h.target_kind, h.wip_item_id INTO r
    FROM menu_recipe_version v JOIN menu_recipe h ON h.id = v.recipe_id WHERE v.id = NEW.version_id;
  IF r.target_kind IS DISTINCT FROM 'BATCH' THEN
    IF NEW.waste_pct IS NOT NULL THEN
      RAISE EXCEPTION 'Waste %% is only for a batch recipe line';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.order_types IS NOT NULL THEN
    RAISE EXCEPTION 'BATCH_LINE_ORDER_TYPES: order types are only for menu recipe lines';
  END IF;
  IF NEW.item_id = r.wip_item_id THEN
    RAISE EXCEPTION 'RECIPE_CYCLE: a batch recipe cannot contain its own output item';
  END IF;
  NEW.waste_pct := COALESCE(NEW.waste_pct, 0);
  RETURN NEW;
END $$;
-- Fires before menu_recipe_line_order_types and menu_recipe_line_validate (name order).
CREATE TRIGGER menu_recipe_line_batch BEFORE INSERT ON menu_recipe_line
FOR EACH ROW EXECUTE FUNCTION inventory_validate_batch_recipe_line();

-- 4. No cycle, checked at COMMIT (lines are in; statuses final) under the
-- branch's graph lock taken by the version insert (2.2).
CREATE FUNCTION inventory_check_batch_recipe_cycle() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE out_item uuid; cur_status text;
BEGIN
  SELECT h.wip_item_id, v.status INTO out_item, cur_status
    FROM menu_recipe_version v JOIN menu_recipe h ON h.id = v.recipe_id WHERE v.id = NEW.id;
  IF out_item IS NULL OR cur_status NOT IN ('ACTIVE', 'PENDING') THEN RETURN NULL; END IF;
  IF EXISTS (
    WITH RECURSIVE reach(item_id) AS (
      SELECT l.item_id FROM menu_recipe_line l WHERE l.version_id = NEW.id
      UNION
      SELECT l.item_id FROM reach
      JOIN menu_recipe h ON h.wip_item_id = reach.item_id
      JOIN menu_recipe_version v ON v.recipe_id = h.id AND v.status IN ('ACTIVE', 'PENDING')
      JOIN menu_recipe_line l ON l.version_id = v.id)
    SELECT 1 FROM reach WHERE item_id = out_item) THEN
    RAISE EXCEPTION 'RECIPE_CYCLE: this batch recipe would contain its own output item through another batch recipe';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER menu_recipe_version_batch_cycle AFTER INSERT ON menu_recipe_version
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_batch_recipe_cycle();

-- 5. The output's base unit is frozen while a batch version of it is in force
-- or waiting (as RCP-1 M-2 for line items; output_quantity would silently
-- mean another unit). Switching the output item off is not blocked (5.4
-- refuses production of an inactive item; PRD-0 trigger).
CREATE FUNCTION inventory_block_output_unit_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM menu_recipe h JOIN menu_recipe_version v ON v.recipe_id = h.id
             WHERE h.wip_item_id = NEW.id AND v.status IN ('ACTIVE', 'PENDING')) THEN
    RAISE EXCEPTION 'ITEM_IN_ACTIVE_RECIPE: this item is the output of a batch recipe in force or waiting; its base unit cannot change';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER item_master_batch_recipe_output BEFORE UPDATE ON item_master
FOR EACH ROW WHEN (OLD.base_uom_id IS DISTINCT FROM NEW.base_uom_id)
EXECUTE FUNCTION inventory_block_output_unit_change();
```

### 2.2 Down, grants, locks

**Down** (refuses and changes nothing once any batch recipe exists; otherwise removes only 5.3's objects):

```sql
LOCK TABLE menu_recipe, menu_recipe_version, menu_recipe_line IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM menu_recipe WHERE target_kind = 'BATCH')
     OR EXISTS (SELECT 1 FROM menu_recipe_version WHERE output_quantity IS NOT NULL)
     OR EXISTS (SELECT 1 FROM menu_recipe_line WHERE waste_pct IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of slice 5.3 refused: batch recipes exist and are never deleted';
  END IF;
END $$;
DROP TRIGGER item_master_batch_recipe_output ON item_master;
DROP FUNCTION inventory_block_output_unit_change();
DROP TRIGGER menu_recipe_version_batch_cycle ON menu_recipe_version;
DROP FUNCTION inventory_check_batch_recipe_cycle();
DROP TRIGGER menu_recipe_line_batch ON menu_recipe_line;
DROP FUNCTION inventory_validate_batch_recipe_line();
ALTER TABLE menu_recipe_line DROP COLUMN quantity_stock_base, DROP COLUMN waste_pct;
DROP TRIGGER menu_recipe_version_batch_header_frozen ON menu_recipe_version;
DROP FUNCTION inventory_guard_batch_recipe_header();
DROP TRIGGER menu_recipe_version_validate_insert_batch ON menu_recipe_version;
DROP FUNCTION inventory_validate_batch_recipe_version();
ALTER TABLE menu_recipe_version DROP CONSTRAINT menu_recipe_version_batch_header,
  DROP COLUMN instructions, DROP COLUMN extra_cost, DROP COLUMN output_uom_id, DROP COLUMN output_quantity;
DROP TRIGGER menu_recipe_batch_head ON menu_recipe;
DROP FUNCTION inventory_validate_batch_recipe_head();
DROP INDEX menu_recipe_wip_item_unique;
ALTER TABLE menu_recipe DROP CONSTRAINT menu_recipe_target_id_menu_only, DROP CONSTRAINT menu_recipe_batch_target,
  DROP COLUMN wip_item_id, ALTER COLUMN target_id SET NOT NULL,
  DROP CONSTRAINT menu_recipe_target_kind_check,
  ADD CONSTRAINT menu_recipe_target_kind_check CHECK (target_kind IN ('SIZE', 'ADDON'));
```

The dropped columns hold no information when the guard passes (all NULL; `quantity_stock_base` = `quantity_base`). No backfill; no existing row changes on Up (the line table is rewritten once for the stored generated column: ≤ 40 000 rows, RCP-1 2.5).

**Grants** — append to `backend/scripts/runtime-grants.sql` (SELECT on the three tables exists; `output_uom_id` and `quantity_stock_base` get no grant):

```sql
-- Mahir parity slice 5.3 (migration 202612310020_inventory_batch_recipes,
-- docs/engineering/mahir-5.3-batch-recipe-contract.md 2.2): batch recipes on the
-- menu recipe tables. Stamped / generated (no grant): output_uom_id, quantity_stock_base.
GRANT INSERT (wip_item_id) ON menu_recipe TO :"runtime_role";
GRANT INSERT (output_quantity, extra_cost, instructions) ON menu_recipe_version TO :"runtime_role";
GRANT INSERT (waste_pct) ON menu_recipe_line TO :"runtime_role";
```

**Lock order** (extends RCP-1 2.4; one order everywhere): retry identity → head insert (the head trigger reads the WIP item `FOR SHARE`) → recipe advisory lock → caller's `app_user` `FOR SHARE` → **graph lock** `batch_recipe_graph:<branch>` (the service takes it right after the user row, before the cycle pre-check; the version trigger takes it again, a no-op) → output item `FOR SHARE` → line items → packs (id order). Only batch saves take the graph lock; decide / withdraw add no edge, so they do not take it. Two saves that would close a cycle between them run one after the other; the second's commit-time check sees the first.

**Run while writing this contract** (PostgreSQL 16.15, throwaway database migrated to main 95386d3, dropped afterwards): the Up block in one transaction OK; Down (empty) OK; Up again OK; then not-WIP head → `BATCH_ITEM_NOT_WIP`; batch version 20 kg with lines 8 kg at 2 % and 0.5 kg nested WIP → `quantity_stock_base` 8.16 / 0.5, `extra_cost` 0, unit stamped, instructions with a line break kept; nested cycle and self line → `RECIPE_CYCLE`; batch line with order types → `BATCH_LINE_ORDER_TYPES`; batch version without output refused; output base-unit change → `ITEM_IN_ACTIVE_RECIPE`; header UPDATE refused; batch heads have `target_id` NULL; Down with a batch recipe refused. Grants, concurrency and the full suites are for the build (section 6).

**DB refusals → API** (added to `mapRace`): `RECIPE_CYCLE` → `409 RECIPE_CYCLE`; `BATCH_ITEM_NOT_WIP` → `409 BATCH_ITEM_NOT_WIP`; `BATCH_ITEM_INACTIVE` → `409 ITEM_INACTIVE`; `ITEM_IN_ACTIVE_RECIPE` on the item form is already mapped (pg-item-repository).

## 3. API (inventory; permissions `recipe.view` / `recipe.manage` / `recipe.approve` unchanged, cost with `purchase.view`)

| Method and path | Change |
|---|---|
| `GET /api/inventory/recipes?kind=BATCH` | `kind` gains `BATCH`: rows are the branch's WIP items (`active` filter on the item), state MISSING / DONE / WAITING as today; `department_id` with `BATCH` → `400 VALIDATION_ERROR`; search on item name / code; order lower(item name), id (cursor `[name, 0, id]`) |
| `GET /api/inventory/recipes/summary` | adds `batches: { total_active, with_recipe, waiting }` |
| `GET /api/inventory/batch-recipes/:itemId` | `RecipeDetail` of the WIP item's batch recipe (`recipe_id` / `active` null when none). `404 RECIPE_TARGET_NOT_FOUND` (unknown, other branch); `409 BATCH_ITEM_NOT_WIP` |
| `PUT /api/inventory/batch-recipes/:itemId` | `BatchRecipeSaveBody`, `Idempotency-Key`; `200 RecipeSaveResult`. Errors: all of RCP-1 8.3 PUT except `uses_no_stock`, plus `409 BATCH_ITEM_NOT_WIP`, `409 ITEM_INACTIVE` (output switched off), `409 RECIPE_CYCLE` (`{ line }`) |
| `GET /api/inventory/batch-recipes/:itemId/versions` | as `/recipes/:id/versions` |
| `recipe-versions/:id`, `…/decision`, `…/withdraw`, `recipe-changes`, `recipe-rates` | same paths and rules; now also return batch versions (target resolved by the head's kind) |

Why separate `/batch-recipes/:itemId` paths: the id is an `item_master` id, not a size / add-on id, and the body differs; the handlers call the **same** `RecipeService` methods with a target reference `{ kind: 'MENU' | 'BATCH', id }` (no copied service or repository). `readTarget` becomes `readTarget(db, branch, ref)`: MENU → `pos_menu_recipe_target` (unchanged), BATCH → `item_master` WIP item of the branch mapped to `TargetRow` (`target_kind 'BATCH'`, `target_id` = item id, `item_name` / `item_name_ur` / `item_code` of the item, `size_name` = base unit code, no category / department, `active` = item active). Head lookups use `COALESCE(r.target_id, r.wip_item_id)` with `r.target_kind`; head insert for BATCH uses `ON CONFLICT (wip_item_id) WHERE wip_item_id IS NOT NULL DO NOTHING`.

```ts
// domain/recipe.ts (additive)
RECIPE_TARGET_KINDS = ['SIZE', 'ADDON', 'BATCH'];
wastePctSchema = z.string().regex(/^[0-9]{1,2}(\.[0-9]{1,2})?$/)            // "0" … "99.99"
moneySchema('extra_cost')                                                    // "0" … "10000000", ≤ 2 decimals
batchRecipeLineInput = { item_id, pack_variant_id, quantity, waste_pct?: string (default "0") }   // strict: order_types -> 400
BatchRecipeSaveBody = { base_version_id, lines: 1 … 40, output_quantity: quantitySchema('output_quantity'),
  extra_cost?: Money (default "0"), instructions?: string | null (1 … 2000, plain text, "\n" allowed, "\r\n" -> "\n", trimmed),
  change_note? }                                                             // strict: uses_no_stock -> 400
RecipeLine   += { waste_pct: string | null /* null on menu lines */; quantity_stock_base: Qty }
LineCost     += { rate_source: 'PURCHASE' | 'BATCH_RECIPE' | null }
RecipeVersion += { batch: { output_quantity: Qty; output_uom: string; extra_cost: Money; instructions: string | null } | null;
                   batch_cost?: { total: Money | null; unit_cost: Money | null } }   // withCost only; null when a line has no rate
RecipeLineDiff += { before_waste_pct: string | null; after_waste_pct: string | null }
RecipeChangeRow += { header_changed: boolean }                               // batch output / extra cost / instructions changed
RecipeSummary += { batches: { total_active: number; with_recipe: number; waiting: number } }
```

Rules in the shared code (one place each): `sameLines` and `diffLines` compare `waste_pct` too (null = null; batch lines always carry a value); new `sameBatchHeader(body, base)` (output and extra cost as decimals, instructions as text); `RECIPE_UNCHANGED` only when lines **and** header equal the base. Line cost = `round(quantity_stock_base × rate, 2)` for every line (menu lines: = quantity_base, so RCP-1 figures do not move). Nested rate: `batchUnitCosts(db, branch, wipItemIds)` in `recipe-sql.ts` reads each item's ACTIVE batch version with lines and rates, recursion with a per-request memo and a depth limit of 10 [technical], unit cost unrounded internally (2 decimals in the answer). Menu recipe WIP lines keep "no price" in 5.3 (RCP-1 5.5 unchanged). Service pre-check of the cycle (same recursive query, under the graph lock) returns `409 RECIPE_CYCLE` with the first offending `line`. Audit `after_data` adds `batch` (output, unit id, extra cost, instructions) and `waste_pct` per line. Notification facts (`recipe-events.ts`): `target_kind` enum gains `BATCH`, `size_name` = `"Batch recipe"`; the template (`notifications/domain/templates.ts`) needs no change. New error code: `RECIPE_CYCLE` (409); `docs/reference/ERROR-CODES.md` and `DATABASE.md` regenerated.

## 4. Frontend (`frontend/src/features/recipes`, reuse; no new feature folder)

- **Nav / routes:** `nav-items.ts` adds `{ to: '/stock/batch-recipes', label: 'Batch recipes', permissions: ['recipe.view'] }` right after "Recipes"; `App.tsx` routes `/stock/batch-recipes` and `/stock/batch-recipes/:itemId`; `routes.ts` chunk regex and `breadcrumbs.ts` ("Stock › Batch recipes › Batch recipe"). `index.ts` exports thin `BatchRecipesListPage` / `BatchRecipeEditorPage` = the existing pages with `mode="BATCH"`.
- **List (`RecipesListPage`, mode BATCH):** no size/add-on tabs, no department filter; columns WIP item, Output per batch (`20 kg`), Version, State (Missing / Done / Waiting), as the menu list.
- **Editor (`RecipeEditorPage`, mode BATCH; `editor-model.ts`, `lines.ts` extended):** header card — Tayyar cheez (read-only), "Ek batch mein kitna banta hai" (quantity + base unit), "Extra cost (gas, mazdoori)" (Rs), "Banane ka tareeqa" (textarea). Lines table adds **Waste %** and **Stock se kam hoga** (display = quantity × factor × (1 + w/100), from `lines.ts`; the saved value comes from the server); WIP items carry a "batch" tag; the output item is not offered in `RecipeItemPicker`. Hidden in BATCH mode: order-type column and "Ready par kya kam hoga" card (5.1), "This item uses no stock", "Copy from…" and "Scale %" (5.2). Side card **"Batch ki qeemat"**: Ingredients (known), Extra cost, Kul (output), Unit cost / unit; ingredient and unit figures only with `purchase.view` (extra cost is recipe content, shown to `recipe.view`). Footnote as the design: rate = last purchase rate now, average cost after Phase 4. Save / version banner / approval texts unchanged.
- **Review, history, approvals (`RecipeReview.tsx`, `RecipeHistory.tsx`, `RecipeApprovalsPage.tsx`):** batch header before → after (output, extra cost, instructions changed), waste % in the line diff, target shown as "<item> · Batch recipe".
- `types.ts` / `api.ts` mirror section 3 (detail, save, versions for `batch-recipes`).

## 5. Not touched

POS-6 code and SQL (`pg-stock-from-sales.ts`, `sale_consumption_part` trigger, sale reports) — they never match a batch head (tested); PRD-0 batch entry (`production_batch`, its trigger, screens); Production / wastage (5.4, 5.5); Phase 4 files (costing, purchase records, adjustment reasons); `inventory_recipe_direct_allowed`, the RCP-1 version / line / audit triggers and every existing constraint; 5.1 order-type logic; notification templates; permissions (no new code).

## 6. Tests

- **Backend unit:** batch body schema (output, extra cost range, waste 0 / 99.99 / 100 / "1.234", instructions newline and control chars, `order_types` and `uses_no_stock` refused, 0 lines refused); `sameLines` / `diffLines` with waste; `sameBatchHeader`; header-only change ≠ unchanged; unit cost (all priced, one unpriced → null, extra only); nested cost memo and depth limit; `RECIPE_TARGET_KINDS` / facts enum.
- **Integration, throwaway test PostgreSQL only (never `erp_local`)** — new `backend/tests/integration/batch-recipes-postgres.test.ts`: migration fresh, re-run no-op, upgrade from `202612290010` with RCP-1 / 5.1 data present, Down refuses with a batch recipe and succeeds without; grants (runtime role cannot set `output_uom_id`, `quantity_stock_base`, cannot UPDATE header columns); head refuses a non-WIP or other-branch item; menu version with header refused, batch version without output / with 0 lines refused; menu line with `waste_pct` refused; batch line with `order_types` refused; `quantity_stock_base` = 8 × 1.02 = 8.16; direct self line → `RECIPE_CYCLE`; A ⊃ B, then B ⊃ A (ACTIVE and PENDING) → `RECIPE_CYCLE`; two concurrent saves closing a cycle → one commits, one `409 RECIPE_CYCLE`; rejected / withdrawn versions do not count; Manager first version direct, later change PENDING, Owner approves, approve after reject; header-only change → new version; output base-unit change blocked, switch-off allowed; POS-6: a sale whose size id equals nothing still `NO_RECIPE`, a batch head is never read by Ready deduction (existing POS-6 suite unchanged); recipe-changes lists batch versions with `header_changed`; cost preview: purchase line, nested WIP with and without its own recipe, without `purchase.view` no cost fields.
- **Frontend:** batch list rows; editor header fields and validation; waste % and "Stock se kam hoga" column; cost card with / without `purchase.view`; output item missing from the picker; save body shape; review shows header and waste changes; menu editor unchanged (existing tests).
- Full existing backend and frontend suites, typecheck, lint; DATABASE.md / ERROR-CODES.md regenerated.

## 7. Decisions

DEFAULT (Master), told to the owner with the build report:
1. Batch recipes follow PKQ-26 / PKQ-89 exactly (Owner direct; Manager's first version direct; every later change, including output, extra cost or instructions only, waits for the Owner).
2. One batch recipe per WIP item per branch, not per kitchen; the kitchen is chosen at production (5.4).
3. Output in the item's base unit only; waste % 0 … 99.99 with two decimals; stock quantity = qty × (1 + waste %/100) (design).
4. Line cost includes waste; unit cost = (ingredients + extra) ÷ output; total and unit cost shown only when every line has a rate; nested WIP line priced from its batch recipe in force, else no rate.
5. Extra cost is recipe content, visible with `recipe.view`; ingredient rates and unit cost only with `purchase.view` (RCP-1 5.5).
6. A batch recipe needs at least one line (no "uses no stock").
7. The output item's base unit is frozen while its batch recipe is in force or waiting; switching the item off is allowed.
8. Typo guards [technical]: output ≤ 100 000, extra cost ≤ Rs 10 000 000, instructions ≤ 2 000 characters, nesting depth for cost 10.

Open questions for the owner: none found; recipe group (5.2), shelf life (5.6) and production use (5.4, PKQ-110) are decided in their slices. Note for the Master: the output base-unit freeze is permanent once a batch recipe exists (recipes are never deleted), as for items in menu recipes; a "retire a batch recipe" action would be a later owner decision.
