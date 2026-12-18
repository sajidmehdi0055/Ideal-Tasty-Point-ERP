-- Up Migration
-- Mahir parity slice 5.3, batch recipe (recipe of a WIP item)
-- (docs/engineering/mahir-5.3-batch-recipe-contract.md 2): the menu recipe
-- tables are extended, not copied. menu_recipe gains target kind BATCH and
-- wip_item_id (target_id stays the generated size / add-on id and is NULL for
-- a batch head, so POS-6 never reads one); menu_recipe_version gains the
-- batch header (output per batch in the item's base unit, extra cost,
-- instructions; NULL for menu versions); menu_recipe_line gains waste_pct
-- (batch only) and the generated stock quantity quantity_stock_base. Every
-- RCP-1 / 5.1 constraint, trigger and the approval rule stay and now guard
-- batch recipes too. No cycle between batch recipes (checked at COMMIT under
-- the branch's graph lock). No existing row changes; no backfill.
-- The runtime role gets INSERT on the three writable columns
-- (scripts/runtime-grants.sql); output_uom_id and quantity_stock_base are
-- stamped / generated (no grant).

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

-- Down Migration
-- Refuses (and changes nothing) once any batch recipe exists: recipes are
-- never deleted. Otherwise it removes only the 5.3 objects (the dropped
-- columns are then all NULL; quantity_stock_base = quantity_base).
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
