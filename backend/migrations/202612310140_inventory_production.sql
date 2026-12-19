-- Up Migration
-- Mahir parity slice 5.4, production (draft -> Finalize, recipe or manual);
-- docs/engineering/mahir-5.4-production-contract.md 3 (SQL of 3.1 as written there, run on PG 16.15, 3.4).
-- Owner answers PKQ-110 (Finalize lowers the inputs; recipe scaled to "how much to make", or manual),
-- PKQ-112 (one Production screen, location Store or Kitchen), PKQ-121 (MANUAL production makes 1 … 10
-- outputs, each with a typed cost share %, total exactly 100 %; RECIPE one output) and PKQ-122 (an input may
-- go below zero, with a red warning). production_batch (PRD-0) becomes the header (= output 1); new tables:
-- input lines, outputs 2 … 10. PRD-0 rows (mode NULL) stay as they are, readable and reversible by the PRD-0
-- trigger. Changed existing objects by phrase, each replaced exactly once (5.5's way): the ledger type list
-- (relative), its shape CHECK, inventory_validate_stock_movement's below-zero list. No existing row changes.

-- 0. Helper (POS-6's pos6_set_values of 202612210010 section 0, verbatim, renamed).
CREATE OR REPLACE FUNCTION pg_temp.prd54_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  def text;
  current_values text[];
  wanted text[];
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c WHERE c.conrelid = p_table AND c.conname = p_constraint;
  IF def IS NULL THEN
    RAISE EXCEPTION 'Constraint % of % not found', p_constraint, p_table;
  END IF;
  SELECT array_agg(replace(r.m[1], '''''', '''') ORDER BY r.ord) INTO current_values
    FROM regexp_matches(def, '''((?:[^'']|'''')*)''', 'g') WITH ORDINALITY AS r(m, ord);
  IF current_values IS NULL OR def IS DISTINCT FROM format('CHECK ((%I = ANY (ARRAY[%s])))', p_column,
       (SELECT string_agg(quote_literal(x.v) || '::text', ', ' ORDER BY x.o) FROM unnest(current_values) WITH ORDINALITY AS x(v, o))) THEN
    RAISE EXCEPTION 'Constraint % of % is not a plain list of values; refused: %', p_constraint, p_table, def;
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_add) AS a(v) WHERE a.v IS NULL OR a.v = ANY (current_values))
     OR EXISTS (SELECT 1 FROM unnest(p_remove) AS d(v) WHERE d.v IS NULL OR NOT (d.v = ANY (current_values))) THEN
    RAISE EXCEPTION 'Constraint % of %: a value to add is already there, or a value to remove is not: %', p_constraint, p_table, def;
  END IF;
  SELECT array_agg(v ORDER BY o) INTO wanted FROM (
    SELECT v, o FROM unnest(current_values) WITH ORDINALITY AS x(v, o) WHERE NOT (v = ANY (p_remove))
    UNION ALL
    SELECT v, 100000 + o FROM unnest(p_add) WITH ORDINALITY AS y(v, o)) z;
  IF wanted IS NULL THEN
    RAISE EXCEPTION 'Constraint % of % would hold no value', p_constraint, p_table;
  END IF;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', p_table, p_constraint);
  EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (%I IN (%s))', p_table, p_constraint, p_column,
    (SELECT string_agg(quote_literal(v), ', ') FROM unnest(wanted) AS v));
END $$;

-- 1. Ledger types, relative to the current lists (POS-6 way); the shape CHECK by two phrases, each replaced exactly once
--    (5.5 way), so the order against 5.5 WASTAGE (already on main) does not matter.
SELECT pg_temp.prd54_set_values('stock_movement', 'stock_movement_movement_type_check', 'movement_type', ARRAY['PRODUCTION_INPUT', 'PRODUCTION_INPUT_REVERSAL'], ARRAY[]::text[]);
DO $$ DECLARE def text := pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'stock_movement_check' AND conrelid = 'stock_movement'::regclass));
  plus_old text := '''SALE_REVERSAL''::text'; plus_new text := '''SALE_REVERSAL''::text, ''PRODUCTION_INPUT_REVERSAL''::text';
  minus_old text := '''SALE''::text'; minus_new text := '''SALE''::text, ''PRODUCTION_INPUT''::text';
BEGIN
  IF def IS NULL OR (length(def) - length(replace(def, plus_old, ''))) / length(plus_old) <> 1
     OR (length(def) - length(replace(def, minus_old, ''))) / length(minus_old) <> 1 OR position('PRODUCTION_INPUT' IN def) > 0 THEN
    RAISE EXCEPTION 'stock_movement_check is not the expected shape; merge by hand';
  END IF;
  EXECUTE 'ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_check, ADD CONSTRAINT stock_movement_check '
    || replace(replace(def, plus_old, plus_new), minus_old, minus_new);
END $$;
-- 2. A PRODUCTION_INPUT may go below zero (CONFIRMED, PKQ-122; as SALE, ADR-0025): one phrase replaced, refused if not there once.
DO $$ DECLARE src text := pg_get_functiondef('inventory_validate_stock_movement'::regproc);
  old_phrase text := 'NOT IN (''TRANSFER_OUT'', ''TRANSFER_EXCESS_OUT'', ''SALE''';
  new_phrase text := 'NOT IN (''TRANSFER_OUT'', ''TRANSFER_EXCESS_OUT'', ''SALE'', ''PRODUCTION_INPUT''';
BEGIN
  IF (length(src) - length(replace(src, old_phrase, ''))) / length(old_phrase) <> 1 OR position('''PRODUCTION_INPUT''' IN src) > 0 THEN
    RAISE EXCEPTION 'inventory_validate_stock_movement is not the expected definition; merge by hand';
  END IF;
  EXECUTE replace(src, old_phrase, new_phrase);
END $$;
-- 3. Header (= output 1). Stamped (no grant): scale, updated_at, finalized_role, finalized_at, costs, business_date;
--    share_pct for RECIPE (always 100). total_cost = the whole production; output_cost / unit_cost = output 1's share.
ALTER TABLE production_batch
  ADD COLUMN mode text CONSTRAINT production_batch_mode CHECK (mode IN ('RECIPE', 'MANUAL')),
  ADD COLUMN status text NOT NULL DEFAULT 'FINALIZED' CONSTRAINT production_batch_status CHECK (status IN ('DRAFT', 'FINALIZED', 'CANCELLED')),
  ADD COLUMN recipe_version_id uuid CONSTRAINT production_batch_recipe_version REFERENCES menu_recipe_version(id) ON DELETE RESTRICT,
  ADD COLUMN make_quantity_base numeric(18,6) CONSTRAINT production_batch_make_quantity CHECK (make_quantity_base > 0 AND make_quantity_base <= 100000),
  ADD COLUMN scale numeric(18,6), ADD COLUMN revision integer NOT NULL DEFAULT 0 CONSTRAINT production_batch_revision CHECK (revision >= 0),
  ADD COLUMN updated_by uuid CONSTRAINT production_batch_updated_by REFERENCES app_user(id) ON DELETE RESTRICT, ADD COLUMN updated_at timestamptz,
  ADD COLUMN finalized_by uuid CONSTRAINT production_batch_finalized_by REFERENCES app_user(id) ON DELETE RESTRICT,
  ADD COLUMN finalized_role text, ADD COLUMN finalized_at timestamptz,
  ADD COLUMN finalize_key text CONSTRAINT production_batch_finalize_key CHECK (finalize_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  ADD COLUMN finalize_hash text CONSTRAINT production_batch_finalize_hash CHECK (finalize_hash ~ '^[0-9a-f]{64}$'),
  ADD COLUMN extra_cost numeric(14,2), ADD COLUMN input_cost numeric(14,2), ADD COLUMN unpriced_lines smallint,
  ADD COLUMN total_cost numeric(14,2), ADD COLUMN unit_cost numeric(18,6),
  ADD COLUMN share_pct numeric(5,2) CONSTRAINT production_batch_share CHECK (share_pct > 0 AND share_pct <= 100), ADD COLUMN output_cost numeric(14,2),
  ALTER COLUMN quantity DROP NOT NULL, ALTER COLUMN conversion_factor DROP NOT NULL,
  ALTER COLUMN quantity_base DROP NOT NULL, ALTER COLUMN stock_movement_id DROP NOT NULL,
  ADD CONSTRAINT production_batch_shape CHECK (
    (mode IS NOT NULL OR (status = 'FINALIZED' AND revision = 0 AND updated_by IS NULL AND finalized_by IS NULL AND finalize_key IS NULL))
    AND (kind = 'BATCH' OR status = 'FINALIZED') AND ((status = 'FINALIZED') = (stock_movement_id IS NOT NULL))
    AND (status <> 'FINALIZED' OR (quantity IS NOT NULL AND conversion_factor IS NOT NULL)) AND ((quantity IS NULL) = (quantity_base IS NULL))
    AND ((COALESCE(mode, '') = 'RECIPE') = (recipe_version_id IS NOT NULL)) AND ((COALESCE(mode, '') = 'RECIPE') = (make_quantity_base IS NOT NULL))
    AND ((COALESCE(mode, '') = 'RECIPE') = (scale IS NOT NULL)) AND ((updated_by IS NULL) = (updated_at IS NULL))
    AND ((finalized_by IS NULL) = (finalized_at IS NULL)) AND ((finalized_by IS NULL) = (finalized_role IS NULL))
    AND ((mode IS NOT NULL AND kind = 'BATCH' AND status = 'FINALIZED') = (finalized_by IS NOT NULL))
    AND ((finalize_key IS NULL) = (finalize_hash IS NULL)) AND (finalize_key IS NULL OR finalized_by IS NOT NULL)
    AND ((mode IS NOT NULL AND status = 'FINALIZED') = (extra_cost IS NOT NULL AND input_cost IS NOT NULL AND unpriced_lines IS NOT NULL))
    AND ((total_cost IS NULL) = (unit_cost IS NULL)) AND (total_cost IS NULL OR unpriced_lines = 0)
    AND (mode IS NOT NULL OR share_pct IS NULL) AND (COALESCE(mode, '') <> 'RECIPE' OR share_pct IS NOT DISTINCT FROM 100)
    AND (mode IS NULL OR status <> 'FINALIZED' OR share_pct IS NOT NULL) AND ((total_cost IS NULL) = (output_cost IS NULL))),
  ADD CONSTRAINT production_batch_finalize_unique UNIQUE (branch_id, finalized_by, finalize_key);
-- Guard (Master, build brief): output 1 takes the rounding remainder of the split; it never stores a negative cost
-- (the API refuses first with 409 PRODUCTION_OUTPUT_COST_NEGATIVE).
ALTER TABLE production_batch ADD CONSTRAINT production_batch_output_cost CHECK (output_cost >= 0);
CREATE INDEX production_batch_draft_idx ON production_batch (branch_id, location_id, created_at DESC) WHERE status = 'DRAFT';
CREATE FUNCTION inventory_production_output_factor(p_item uuid, p_pack uuid) RETURNS numeric LANGUAGE plpgsql AS $$
DECLARE pv record;
BEGIN
  IF p_pack IS NULL THEN RETURN 1; END IF;
  SELECT item_id, active, conversion_factor INTO pv FROM pack_variant WHERE id = p_pack FOR SHARE;
  IF pv.item_id IS DISTINCT FROM p_item OR NOT pv.active THEN RAISE EXCEPTION 'BATCH_PACK_INVALID: the pack is not an active pack of this item'; END IF;
  RETURN pv.conversion_factor;
END $$;
DROP TRIGGER production_batch_validate ON production_batch;
CREATE TRIGGER production_batch_validate BEFORE INSERT ON production_batch FOR EACH ROW WHEN (NEW.mode IS NULL) EXECUTE FUNCTION inventory_validate_production_batch();
DROP TRIGGER production_batch_no_update ON production_batch;
CREATE TRIGGER production_batch_no_delete BEFORE DELETE ON production_batch FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();

CREATE FUNCTION inventory_validate_production() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE main_kitchen uuid; loc record; it record; v record; orig record; mv record; seq text;
BEGIN
  IF NEW.batch_number IS NOT NULL THEN RAISE EXCEPTION 'The batch number is system generated'; END IF;
  NEW.recorded_role := inventory_actor_role(NEW.recorded_by, NEW.branch_id);
  IF NEW.session_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM user_session WHERE id = NEW.session_id AND user_id = NEW.recorded_by) THEN
    RAISE EXCEPTION 'ACTOR_INVALID: the session is not the recorder''s';
  END IF;
  SELECT kitchen_location_id INTO main_kitchen FROM app_user WHERE id = NEW.recorded_by;
  seq := nextval('production_batch_no_seq')::text;
  NEW.batch_number := 'PB-' || lpad(seq, greatest(6, length(seq)), '0');
  NEW.business_date := (now() AT TIME ZONE 'Asia/Karachi')::date; NEW.created_at := clock_timestamp(); NEW.revision := 0;
  SELECT location_type, active INTO loc FROM stock_location WHERE id = NEW.location_id FOR SHARE;
  IF NEW.recorded_role = 'KITCHEN' AND NEW.location_id IS DISTINCT FROM main_kitchen THEN RAISE EXCEPTION 'BATCH_NOT_YOUR_KITCHEN: a Kitchen login records production only at its own kitchen'; END IF;
  SELECT branch_id, active, primary_item_type, needs_kitchen_approval, base_uom_id INTO it FROM item_master WHERE id = NEW.item_id FOR SHARE;
  IF it.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'A production names an item of the same branch'; END IF;
  IF NEW.kind = 'BATCH' THEN
    IF loc.location_type IS NULL OR loc.location_type NOT IN ('STORE', 'KITCHEN') THEN RAISE EXCEPTION 'PRODUCTION_LOCATION_INVALID: production is recorded at a store or a kitchen'; END IF;
    IF NOT loc.active THEN RAISE EXCEPTION 'LOCATION_INACTIVE: production is recorded at an active location'; END IF;
    IF NOT it.active THEN RAISE EXCEPTION 'ITEM_INACTIVE: production is recorded for an active item'; END IF;
    IF NEW.stock_movement_id IS NOT NULL OR NEW.updated_by IS NOT NULL OR NEW.finalized_by IS NOT NULL THEN RAISE EXCEPTION 'A production starts as a draft'; END IF;
    NEW.status := 'DRAFT'; NEW.base_uom_id := it.base_uom_id;
    IF NEW.mode = 'RECIPE' THEN
      IF it.primary_item_type <> 'WIP_SEMI_FINISHED' THEN RAISE EXCEPTION 'BATCH_ITEM_NOT_WIP: recipe production is for a WIP / semi-finished item'; END IF;
      SELECT v2.status, v2.output_quantity, h.wip_item_id INTO v
        FROM menu_recipe_version v2 JOIN menu_recipe h ON h.id = v2.recipe_id WHERE v2.id = NEW.recipe_version_id FOR SHARE OF v2;
      IF v.wip_item_id IS DISTINCT FROM NEW.item_id OR v.status IS DISTINCT FROM 'ACTIVE' THEN
        RAISE EXCEPTION 'PRODUCTION_RECIPE_NOT_IN_FORCE: the batch recipe version is not the one in force for this item';
      END IF;
      NEW.scale := round(NEW.make_quantity_base / v.output_quantity, 6); NEW.share_pct := 100;
    ELSIF it.primary_item_type NOT IN ('RAW_MATERIAL', 'WIP_SEMI_FINISHED') THEN
      RAISE EXCEPTION 'PRODUCTION_OUTPUT_TYPE_INVALID: manual production makes a raw or WIP item';
    END IF;
    IF NEW.quantity IS NULL THEN NEW.pack_variant_id := NULL; NEW.conversion_factor := NULL; NEW.quantity_base := NULL;
    ELSE NEW.conversion_factor := inventory_production_output_factor(NEW.item_id, NEW.pack_variant_id);
         NEW.quantity_base := round(NEW.quantity * NEW.conversion_factor, 6);
    END IF;
    NEW.extra_cost := NULL; NEW.input_cost := NULL; NEW.unpriced_lines := NULL; NEW.total_cost := NULL; NEW.unit_cost := NULL; NEW.output_cost := NULL;
    NEW.finalized_role := NULL; NEW.finalized_at := NULL; NEW.updated_at := NULL;
    RETURN NEW;
  END IF;
  -- REVERSAL: exactly its production's output 1 (the other outputs and the lines follow; checked at COMMIT).
  SELECT * INTO orig FROM production_batch WHERE id = NEW.reversal_of;
  IF orig.kind IS DISTINCT FROM 'BATCH' OR orig.branch_id IS DISTINCT FROM NEW.branch_id OR orig.mode IS DISTINCT FROM NEW.mode THEN
    RAISE EXCEPTION 'A reversal takes back a production of the same branch';
  END IF;
  IF orig.status <> 'FINALIZED' THEN RAISE EXCEPTION 'PRODUCTION_NOT_FINALIZED: only a finalized production is reversed'; END IF;
  IF orig.location_id <> NEW.location_id OR orig.item_id <> NEW.item_id OR orig.pack_variant_id IS DISTINCT FROM NEW.pack_variant_id OR orig.quantity <> NEW.quantity THEN
    RAISE EXCEPTION 'A reversal takes back exactly its production (location, item, pack, quantity)';
  END IF;
  IF NEW.recorded_role NOT IN ('OWNER', 'MANAGER') AND orig.business_date <> NEW.business_date THEN
    RAISE EXCEPTION 'BATCH_REVERSAL_DAY_PASSED: only an Owner or Manager reverses a production of an earlier day';
  END IF;
  IF NEW.recorded_role NOT IN ('OWNER', 'MANAGER') AND (orig.finalized_role IN ('OWNER', 'MANAGER') OR it.needs_kitchen_approval
     OR EXISTS (SELECT 1 FROM production_batch_output po JOIN item_master i ON i.id = po.item_id
                WHERE po.batch_id = orig.id AND po.revision = orig.revision AND i.needs_kitchen_approval)) THEN
    RAISE EXCEPTION 'BATCH_REVERSAL_OWNER_MANAGER_ONLY: only an Owner or Manager reverses this production';
  END IF;
  NEW.status := 'FINALIZED'; NEW.conversion_factor := orig.conversion_factor; NEW.quantity_base := orig.quantity_base; NEW.base_uom_id := orig.base_uom_id;
  NEW.recipe_version_id := orig.recipe_version_id; NEW.make_quantity_base := orig.make_quantity_base; NEW.scale := orig.scale;
  NEW.extra_cost := orig.extra_cost; NEW.input_cost := orig.input_cost; NEW.unpriced_lines := orig.unpriced_lines;
  NEW.total_cost := orig.total_cost; NEW.unit_cost := orig.unit_cost; NEW.share_pct := orig.share_pct; NEW.output_cost := orig.output_cost;
  NEW.updated_by := NULL; NEW.updated_at := NULL;
  NEW.finalized_by := NULL; NEW.finalized_role := NULL; NEW.finalized_at := NULL; NEW.finalize_key := NULL; NEW.finalize_hash := NULL;
  SELECT movement_type, item_id, location_id, quantity_delta INTO mv FROM stock_movement WHERE id = NEW.stock_movement_id;
  IF mv.movement_type IS DISTINCT FROM 'PRODUCTION_REVERSAL' OR mv.item_id <> NEW.item_id OR mv.location_id <> NEW.location_id OR mv.quantity_delta <> -NEW.quantity_base THEN
    RAISE EXCEPTION 'A production row names its own movement (type, item, location, quantity)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER production_batch_validate_v2 BEFORE INSERT ON production_batch FOR EACH ROW WHEN (NEW.mode IS NOT NULL) EXECUTE FUNCTION inventory_validate_production();

-- Only a draft changes: edit (revision + 1), cancel, or finalize (lines, then outputs 2 …, then the header; revision unchanged).
CREATE FUNCTION inventory_guard_production_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor_role text; main_kitchen uuid; loc record; it record; mv record; agg record; outs record;
BEGIN
  IF OLD.mode IS NULL OR OLD.kind <> 'BATCH' OR OLD.status <> 'DRAFT' THEN RAISE EXCEPTION 'PRODUCTION_NOT_DRAFT: only a draft production changes'; END IF;
  IF (NEW.id, NEW.branch_id, NEW.batch_number, NEW.kind, NEW.location_id, NEW.item_id, NEW.mode, NEW.recipe_version_id, NEW.base_uom_id,
      NEW.recorded_by, NEW.recorded_role, NEW.session_id, NEW.request_key, NEW.request_hash, NEW.created_at, NEW.reversal_of, NEW.reason)
     IS DISTINCT FROM (OLD.id, OLD.branch_id, OLD.batch_number, OLD.kind, OLD.location_id, OLD.item_id, OLD.mode, OLD.recipe_version_id, OLD.base_uom_id,
      OLD.recorded_by, OLD.recorded_role, OLD.session_id, OLD.request_key, OLD.request_hash, OLD.created_at, OLD.reversal_of, OLD.reason) THEN
    RAISE EXCEPTION 'PRODUCTION_FIXED: the location, mode, output item and recipe of a production never change';
  END IF;
  actor_role := inventory_actor_role(NEW.updated_by, NEW.branch_id);
  SELECT kitchen_location_id INTO main_kitchen FROM app_user WHERE id = NEW.updated_by;
  IF actor_role = 'KITCHEN' AND NEW.location_id IS DISTINCT FROM main_kitchen THEN RAISE EXCEPTION 'BATCH_NOT_YOUR_KITCHEN: a Kitchen login records production only at its own kitchen'; END IF;
  NEW.updated_at := clock_timestamp(); NEW.finalized_role := NULL; NEW.finalized_at := NULL;
  NEW.extra_cost := NULL; NEW.input_cost := NULL; NEW.unpriced_lines := NULL; NEW.total_cost := NULL; NEW.unit_cost := NULL; NEW.output_cost := NULL;
  IF NEW.status = 'DRAFT' THEN
    IF NEW.revision <> OLD.revision + 1 THEN RAISE EXCEPTION 'PRODUCTION_CHANGED: someone changed this draft first'; END IF;
    IF NEW.stock_movement_id IS NOT NULL OR NEW.finalized_by IS NOT NULL OR NEW.finalize_key IS NOT NULL THEN RAISE EXCEPTION 'A draft has no movement and no finalizer'; END IF;
    IF NEW.quantity IS NULL THEN NEW.pack_variant_id := NULL; NEW.conversion_factor := NULL; NEW.quantity_base := NULL;
    ELSE NEW.conversion_factor := inventory_production_output_factor(NEW.item_id, NEW.pack_variant_id);
         NEW.quantity_base := round(NEW.quantity * NEW.conversion_factor, 6);
    END IF;
    IF NEW.mode = 'RECIPE' THEN
      NEW.scale := round(NEW.make_quantity_base / (SELECT output_quantity FROM menu_recipe_version WHERE id = NEW.recipe_version_id), 6); NEW.share_pct := 100;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.revision <> OLD.revision OR (NEW.pack_variant_id, NEW.quantity, NEW.conversion_factor, NEW.quantity_base, NEW.make_quantity_base, NEW.scale, NEW.note, NEW.share_pct)
     IS DISTINCT FROM (OLD.pack_variant_id, OLD.quantity, OLD.conversion_factor, OLD.quantity_base, OLD.make_quantity_base, OLD.scale, OLD.note, OLD.share_pct) THEN
    RAISE EXCEPTION 'PRODUCTION_CHANGED: finalize and cancel change nothing else';
  END IF;
  IF NEW.status = 'CANCELLED' THEN
    IF NEW.stock_movement_id IS NOT NULL OR NEW.finalized_by IS NOT NULL OR NEW.finalize_key IS NOT NULL THEN RAISE EXCEPTION 'A cancelled draft has no movement and no finalizer'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.finalized_by IS DISTINCT FROM NEW.updated_by THEN RAISE EXCEPTION 'The finalizer is the user making this change'; END IF;
  NEW.finalized_role := actor_role; NEW.finalized_at := NEW.updated_at; NEW.business_date := (now() AT TIME ZONE 'Asia/Karachi')::date;
  SELECT location_type, active INTO loc FROM stock_location WHERE id = NEW.location_id FOR SHARE;
  IF NOT loc.active THEN RAISE EXCEPTION 'LOCATION_INACTIVE: production is recorded at an active location'; END IF;
  -- Outputs 2 … of this revision (MANUAL only): all linked, active, priced alike.
  SELECT count(*) AS n, count(*) FILTER (WHERE o.stock_movement_id IS NULL) AS unlinked, COALESCE(sum(o.share_pct), 0) AS shares,
         count(*) FILTER (WHERE NOT i.active) AS inactive, bool_or(i.needs_kitchen_approval) AS approval
    INTO outs FROM production_batch_output o JOIN item_master i ON i.id = o.item_id WHERE o.batch_id = NEW.id AND o.revision = NEW.revision;
  SELECT active, needs_kitchen_approval INTO it FROM item_master WHERE id = NEW.item_id FOR SHARE;
  IF NOT it.active OR outs.inactive > 0 THEN RAISE EXCEPTION 'ITEM_INACTIVE: production is recorded for an active item'; END IF;
  IF (it.needs_kitchen_approval OR COALESCE(outs.approval, false)) AND loc.location_type = 'KITCHEN' AND actor_role NOT IN ('OWNER', 'MANAGER') THEN
    RAISE EXCEPTION 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY: only an Owner or Manager makes an item that needs kitchen approval at a kitchen';
  END IF;
  IF NEW.quantity IS NULL THEN RAISE EXCEPTION 'PRODUCTION_OUTPUT_REQUIRED: write how much was actually made'; END IF;
  IF outs.unlinked > 0 THEN RAISE EXCEPTION 'Each production output names its own PRODUCTION_OUTPUT movement'; END IF;
  IF NEW.share_pct IS NULL OR NEW.share_pct + outs.shares <> 100 THEN RAISE EXCEPTION 'PRODUCTION_SHARES_NOT_100: the cost shares of the outputs total exactly 100 %%'; END IF;
  SELECT movement_type, item_id, location_id, quantity_delta INTO mv FROM stock_movement WHERE id = NEW.stock_movement_id;
  IF mv.movement_type IS DISTINCT FROM 'PRODUCTION_OUTPUT' OR mv.item_id <> NEW.item_id OR mv.location_id <> NEW.location_id OR mv.quantity_delta <> NEW.quantity_base THEN
    RAISE EXCEPTION 'A production row names its own movement (type, item, location, quantity)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM production_batch_line WHERE batch_id = NEW.id AND revision = NEW.revision AND quantity_base > 0) THEN
    RAISE EXCEPTION 'PRODUCTION_INPUT_REQUIRED: a production uses at least one input';
  END IF;
  IF EXISTS (SELECT 1 FROM production_batch_line l LEFT JOIN stock_movement m ON m.id = l.stock_movement_id
             WHERE l.batch_id = NEW.id AND l.revision = NEW.revision AND ((l.quantity_base > 0) <> (m.id IS NOT NULL)
               OR (m.id IS NOT NULL AND (m.movement_type <> 'PRODUCTION_INPUT' OR m.item_id <> l.item_id OR m.location_id <> NEW.location_id OR m.quantity_delta <> -l.quantity_base)))) THEN
    RAISE EXCEPTION 'Each used production line names its own PRODUCTION_INPUT movement';
  END IF;
  SELECT COALESCE(sum(cost), 0) AS input_cost, count(*) FILTER (WHERE quantity_base > 0 AND rate IS NULL) AS unpriced INTO agg
    FROM production_batch_line WHERE batch_id = NEW.id AND revision = NEW.revision;
  NEW.input_cost := agg.input_cost; NEW.unpriced_lines := agg.unpriced;
  NEW.extra_cost := CASE WHEN NEW.mode = 'RECIPE' THEN round((SELECT extra_cost FROM menu_recipe_version WHERE id = NEW.recipe_version_id) * NEW.scale, 2) ELSE 0 END;
  IF agg.unpriced = 0 THEN NEW.total_cost := NEW.input_cost + NEW.extra_cost; END IF;
  -- Each output 2 … holds round(total × share ÷ 100, 2) (stamped when it was linked, lines first); output 1 takes the rest.
  IF EXISTS (SELECT 1 FROM production_batch_output WHERE batch_id = NEW.id AND revision = NEW.revision
             AND cost IS DISTINCT FROM round(NEW.total_cost * share_pct / 100, 2)) THEN
    RAISE EXCEPTION 'PRODUCTION_OUTPUT_COST_STALE: outputs are linked after the input rates';
  END IF;
  IF NEW.total_cost IS NOT NULL THEN
    NEW.output_cost := NEW.total_cost - (SELECT COALESCE(sum(cost), 0) FROM production_batch_output WHERE batch_id = NEW.id AND revision = NEW.revision);
    NEW.unit_cost := round(NEW.output_cost / NEW.quantity_base, 6);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER production_batch_update BEFORE UPDATE ON production_batch FOR EACH ROW EXECUTE FUNCTION inventory_guard_production_update();

-- 4. Input lines: a draft's lines per revision (all kept); a reversal's lines copy the used lines.
CREATE TABLE production_batch_line (
  id uuid PRIMARY KEY, branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  batch_id uuid NOT NULL REFERENCES production_batch(id) ON DELETE RESTRICT, revision integer NOT NULL CHECK (revision >= 0),
  line_no smallint NOT NULL CHECK (line_no BETWEEN 1 AND 60), item_id uuid NOT NULL REFERENCES item_master(id) ON DELETE RESTRICT,
  recipe_line_id uuid REFERENCES menu_recipe_line(id) ON DELETE RESTRICT, planned_quantity_base numeric(18,6) CHECK (planned_quantity_base >= 0),
  pack_variant_id uuid REFERENCES pack_variant(id) ON DELETE RESTRICT, quantity numeric(18,6) NOT NULL CHECK (quantity >= 0 AND quantity <= 100000),
  conversion_factor numeric(18,6) NOT NULL CHECK (conversion_factor > 0), quantity_base numeric(18,6) NOT NULL CHECK (quantity_base >= 0),
  base_uom_id uuid NOT NULL REFERENCES uom_master(id) ON DELETE RESTRICT,
  rate numeric(18,6) CHECK (rate >= 0), rate_source text CHECK (rate_source IN ('PURCHASE', 'BATCH_RECIPE')), cost numeric(14,2),
  stock_movement_id uuid UNIQUE REFERENCES stock_movement(id) ON DELETE RESTRICT,
  reverses_line_id uuid UNIQUE REFERENCES production_batch_line(id) ON DELETE RESTRICT,
  CONSTRAINT production_batch_line_no UNIQUE (batch_id, revision, line_no), CONSTRAINT production_batch_line_item UNIQUE (batch_id, revision, item_id),
  CONSTRAINT production_batch_line_rate CHECK ((rate IS NULL) = (rate_source IS NULL) AND (rate IS NULL) = (cost IS NULL)),
  CONSTRAINT production_batch_line_planned CHECK ((recipe_line_id IS NULL) = (planned_quantity_base IS NULL)));
CREATE FUNCTION inventory_validate_production_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h record; it record; rl record; o record; mv record;
BEGIN
  SELECT branch_id, kind, mode, status, revision, item_id, location_id, recipe_version_id, scale, reversal_of INTO h FROM production_batch WHERE id = NEW.batch_id;
  IF h.mode IS NULL OR h.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'A production line belongs to a production of its branch'; END IF;
  IF h.kind = 'BATCH' THEN
    IF h.status <> 'DRAFT' OR NEW.revision <> h.revision THEN RAISE EXCEPTION 'PRODUCTION_NOT_DRAFT: lines are written only into a draft''s current revision'; END IF;
    IF NEW.stock_movement_id IS NOT NULL OR NEW.rate IS NOT NULL OR NEW.reverses_line_id IS NOT NULL THEN RAISE EXCEPTION 'A draft line has no movement, rate or reversal'; END IF;
    SELECT branch_id, active, base_uom_id INTO it FROM item_master WHERE id = NEW.item_id FOR SHARE;
    IF it.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'A production line names an item of the same branch'; END IF;
    IF NOT it.active THEN RAISE EXCEPTION 'ITEM_INACTIVE: an inactive item cannot be used'; END IF;
    IF NEW.item_id = h.item_id OR EXISTS (SELECT 1 FROM production_batch_output WHERE batch_id = NEW.batch_id AND revision = NEW.revision AND item_id = NEW.item_id) THEN
      RAISE EXCEPTION 'PRODUCTION_INPUT_IS_OUTPUT: an item made cannot also be an input';
    END IF;
    NEW.base_uom_id := it.base_uom_id; NEW.conversion_factor := inventory_production_output_factor(NEW.item_id, NEW.pack_variant_id);
    NEW.quantity_base := round(NEW.quantity * NEW.conversion_factor, 6); NEW.cost := NULL;
    IF NEW.recipe_line_id IS NULL THEN NEW.planned_quantity_base := NULL;
    ELSE
      SELECT version_id, item_id, quantity_stock_base INTO rl FROM menu_recipe_line WHERE id = NEW.recipe_line_id;
      IF h.mode <> 'RECIPE' OR rl.version_id IS DISTINCT FROM h.recipe_version_id OR rl.item_id <> NEW.item_id THEN
        RAISE EXCEPTION 'PRODUCTION_RECIPE_LINE_INVALID: the line is not a line of this production''s recipe version';
      END IF;
      NEW.planned_quantity_base := round(rl.quantity_stock_base * h.scale, 6);
    END IF;
    RETURN NEW;
  END IF;
  SELECT l.*, b.revision AS batch_revision INTO o FROM production_batch_line l JOIN production_batch b ON b.id = l.batch_id WHERE l.id = NEW.reverses_line_id;
  IF o.batch_id IS DISTINCT FROM h.reversal_of OR o.revision <> o.batch_revision OR o.stock_movement_id IS NULL OR o.item_id <> NEW.item_id THEN
    RAISE EXCEPTION 'A reversal line takes back a used line of the production it reverses';
  END IF;
  NEW.revision := 0; NEW.line_no := o.line_no; NEW.recipe_line_id := o.recipe_line_id; NEW.planned_quantity_base := o.planned_quantity_base;
  NEW.pack_variant_id := o.pack_variant_id; NEW.quantity := o.quantity; NEW.conversion_factor := o.conversion_factor; NEW.quantity_base := o.quantity_base;
  NEW.base_uom_id := o.base_uom_id; NEW.rate := o.rate; NEW.rate_source := o.rate_source; NEW.cost := o.cost;
  SELECT movement_type, item_id, location_id, quantity_delta INTO mv FROM stock_movement WHERE id = NEW.stock_movement_id;
  IF mv.movement_type IS DISTINCT FROM 'PRODUCTION_INPUT_REVERSAL' OR mv.item_id <> NEW.item_id OR mv.location_id <> h.location_id OR mv.quantity_delta <> NEW.quantity_base THEN
    RAISE EXCEPTION 'A reversal line names its own PRODUCTION_INPUT_REVERSAL movement';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER production_batch_line_validate BEFORE INSERT ON production_batch_line FOR EACH ROW EXECUTE FUNCTION inventory_validate_production_line();
-- At finalize (header still DRAFT) only movement and rate are set, once; cost stamped.
CREATE FUNCTION inventory_guard_production_line_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h record;
BEGIN
  SELECT kind, status, revision INTO h FROM production_batch WHERE id = NEW.batch_id;
  IF OLD.stock_movement_id IS NOT NULL OR h.kind <> 'BATCH' OR h.status <> 'DRAFT' OR h.revision <> NEW.revision
     OR (NEW.id, NEW.branch_id, NEW.batch_id, NEW.revision, NEW.line_no, NEW.item_id, NEW.recipe_line_id, NEW.planned_quantity_base, NEW.pack_variant_id,
         NEW.quantity, NEW.conversion_factor, NEW.quantity_base, NEW.base_uom_id, NEW.reverses_line_id)
     IS DISTINCT FROM (OLD.id, OLD.branch_id, OLD.batch_id, OLD.revision, OLD.line_no, OLD.item_id, OLD.recipe_line_id, OLD.planned_quantity_base, OLD.pack_variant_id,
         OLD.quantity, OLD.conversion_factor, OLD.quantity_base, OLD.base_uom_id, OLD.reverses_line_id) THEN
    RAISE EXCEPTION 'PRODUCTION_NOT_DRAFT: a production line changes only once, at finalize';
  END IF;
  NEW.cost := CASE WHEN NEW.rate IS NULL THEN NULL ELSE round(NEW.quantity_base * NEW.rate, 2) END;
  RETURN NEW;
END $$;
CREATE TRIGGER production_batch_line_update BEFORE UPDATE ON production_batch_line FOR EACH ROW EXECUTE FUNCTION inventory_guard_production_line_update();
CREATE TRIGGER production_batch_line_no_delete BEFORE DELETE ON production_batch_line FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER production_batch_line_no_truncate BEFORE TRUNCATE ON production_batch_line FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 4a. Outputs 2 … 10 of a MANUAL production (PKQ-121; output 1 is the header), per revision like the lines; a reversal's copy them.
--     Stamped (no grant): conversion_factor, quantity_base, base_uom_id, cost, unit_cost.
CREATE TABLE production_batch_output (
  id uuid PRIMARY KEY, branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  batch_id uuid NOT NULL REFERENCES production_batch(id) ON DELETE RESTRICT, revision integer NOT NULL CHECK (revision >= 0),
  output_no smallint NOT NULL CHECK (output_no BETWEEN 2 AND 10), item_id uuid NOT NULL REFERENCES item_master(id) ON DELETE RESTRICT,
  pack_variant_id uuid REFERENCES pack_variant(id) ON DELETE RESTRICT, quantity numeric(18,6) CHECK (quantity > 0 AND quantity <= 100000),
  conversion_factor numeric(18,6) CHECK (conversion_factor > 0), quantity_base numeric(18,6) CHECK (quantity_base > 0),
  base_uom_id uuid NOT NULL REFERENCES uom_master(id) ON DELETE RESTRICT,
  share_pct numeric(5,2) CHECK (share_pct > 0 AND share_pct <= 100), cost numeric(14,2), unit_cost numeric(18,6),
  stock_movement_id uuid UNIQUE REFERENCES stock_movement(id) ON DELETE RESTRICT,
  reverses_output_id uuid UNIQUE REFERENCES production_batch_output(id) ON DELETE RESTRICT,
  CONSTRAINT production_batch_output_no UNIQUE (batch_id, revision, output_no), CONSTRAINT production_batch_output_item UNIQUE (batch_id, revision, item_id),
  CONSTRAINT production_batch_output_shape CHECK (((quantity IS NULL) = (quantity_base IS NULL)) AND ((quantity IS NULL) = (conversion_factor IS NULL))
    AND (stock_movement_id IS NULL OR (quantity IS NOT NULL AND share_pct IS NOT NULL)) AND ((cost IS NULL) = (unit_cost IS NULL))
    AND (cost IS NULL OR stock_movement_id IS NOT NULL)));
CREATE INDEX production_batch_output_item_idx ON production_batch_output (item_id);
CREATE FUNCTION inventory_validate_production_output() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h record; it record; o record; mv record;
BEGIN
  SELECT branch_id, kind, mode, status, revision, item_id, location_id, reversal_of INTO h FROM production_batch WHERE id = NEW.batch_id;
  IF h.mode IS NULL OR h.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'A production output belongs to a production of its branch'; END IF;
  IF h.kind = 'BATCH' THEN
    IF h.mode <> 'MANUAL' THEN RAISE EXCEPTION 'PRODUCTION_RECIPE_ONE_OUTPUT: recipe production makes one item'; END IF;
    IF h.status <> 'DRAFT' OR NEW.revision <> h.revision THEN RAISE EXCEPTION 'PRODUCTION_NOT_DRAFT: outputs are written only into a draft''s current revision'; END IF;
    IF NEW.stock_movement_id IS NOT NULL OR NEW.reverses_output_id IS NOT NULL THEN RAISE EXCEPTION 'A draft output has no movement or reversal'; END IF;
    SELECT branch_id, active, primary_item_type, base_uom_id INTO it FROM item_master WHERE id = NEW.item_id FOR SHARE;
    IF it.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'A production output names an item of the same branch'; END IF;
    IF NOT it.active THEN RAISE EXCEPTION 'ITEM_INACTIVE: production is recorded for an active item'; END IF;
    IF it.primary_item_type NOT IN ('RAW_MATERIAL', 'WIP_SEMI_FINISHED') THEN RAISE EXCEPTION 'PRODUCTION_OUTPUT_TYPE_INVALID: manual production makes a raw or WIP item'; END IF;
    IF NEW.item_id = h.item_id THEN RAISE EXCEPTION 'DUPLICATE_PRODUCTION_ITEM: an item is made once per production'; END IF;
    IF EXISTS (SELECT 1 FROM production_batch_line WHERE batch_id = NEW.batch_id AND revision = NEW.revision AND item_id = NEW.item_id) THEN
      RAISE EXCEPTION 'PRODUCTION_INPUT_IS_OUTPUT: an item made cannot also be an input';
    END IF;
    NEW.base_uom_id := it.base_uom_id; NEW.cost := NULL; NEW.unit_cost := NULL;
    IF NEW.quantity IS NULL THEN NEW.pack_variant_id := NULL; NEW.conversion_factor := NULL; NEW.quantity_base := NULL;
    ELSE NEW.conversion_factor := inventory_production_output_factor(NEW.item_id, NEW.pack_variant_id);
         NEW.quantity_base := round(NEW.quantity * NEW.conversion_factor, 6);
    END IF;
    RETURN NEW;
  END IF;
  SELECT po.*, b.revision AS batch_revision INTO o FROM production_batch_output po JOIN production_batch b ON b.id = po.batch_id WHERE po.id = NEW.reverses_output_id;
  IF o.batch_id IS DISTINCT FROM h.reversal_of OR o.revision <> o.batch_revision OR o.stock_movement_id IS NULL OR o.item_id <> NEW.item_id THEN
    RAISE EXCEPTION 'A reversal output takes back an output of the production it reverses';
  END IF;
  NEW.revision := 0; NEW.output_no := o.output_no; NEW.pack_variant_id := o.pack_variant_id; NEW.quantity := o.quantity;
  NEW.conversion_factor := o.conversion_factor; NEW.quantity_base := o.quantity_base; NEW.base_uom_id := o.base_uom_id;
  NEW.share_pct := o.share_pct; NEW.cost := o.cost; NEW.unit_cost := o.unit_cost;
  SELECT movement_type, item_id, location_id, quantity_delta INTO mv FROM stock_movement WHERE id = NEW.stock_movement_id;
  IF mv.movement_type IS DISTINCT FROM 'PRODUCTION_REVERSAL' OR mv.item_id <> NEW.item_id OR mv.location_id <> h.location_id OR mv.quantity_delta <> -NEW.quantity_base THEN
    RAISE EXCEPTION 'A reversal output names its own PRODUCTION_REVERSAL movement';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER production_batch_output_validate BEFORE INSERT ON production_batch_output FOR EACH ROW EXECUTE FUNCTION inventory_validate_production_output();
-- At finalize (header still DRAFT, after the line UPDATEs) only the movement is set, once; cost = round(total × share ÷ 100, 2)
-- when every used line has a rate (MANUAL: total = inputs, no extra cost), unit cost = cost ÷ its base quantity.
CREATE FUNCTION inventory_guard_production_output_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h record; mv record; agg record;
BEGIN
  SELECT kind, status, revision, location_id INTO h FROM production_batch WHERE id = NEW.batch_id;
  IF OLD.stock_movement_id IS NOT NULL OR NEW.stock_movement_id IS NULL OR h.kind <> 'BATCH' OR h.status <> 'DRAFT' OR h.revision <> NEW.revision
     OR (NEW.id, NEW.branch_id, NEW.batch_id, NEW.revision, NEW.output_no, NEW.item_id, NEW.pack_variant_id, NEW.quantity, NEW.conversion_factor,
         NEW.quantity_base, NEW.base_uom_id, NEW.share_pct, NEW.reverses_output_id)
     IS DISTINCT FROM (OLD.id, OLD.branch_id, OLD.batch_id, OLD.revision, OLD.output_no, OLD.item_id, OLD.pack_variant_id, OLD.quantity, OLD.conversion_factor,
         OLD.quantity_base, OLD.base_uom_id, OLD.share_pct, OLD.reverses_output_id) THEN
    RAISE EXCEPTION 'PRODUCTION_NOT_DRAFT: a production output changes only once, at finalize';
  END IF;
  IF NEW.quantity IS NULL THEN RAISE EXCEPTION 'PRODUCTION_OUTPUT_REQUIRED: write how much was actually made'; END IF;
  IF NEW.share_pct IS NULL THEN RAISE EXCEPTION 'PRODUCTION_SHARES_NOT_100: the cost shares of the outputs total exactly 100 %%'; END IF;
  SELECT movement_type, item_id, location_id, quantity_delta INTO mv FROM stock_movement WHERE id = NEW.stock_movement_id;
  IF mv.movement_type IS DISTINCT FROM 'PRODUCTION_OUTPUT' OR mv.item_id <> NEW.item_id OR mv.location_id <> h.location_id OR mv.quantity_delta <> NEW.quantity_base THEN
    RAISE EXCEPTION 'A production output names its own PRODUCTION_OUTPUT movement';
  END IF;
  SELECT COALESCE(sum(cost), 0) AS input_cost, count(*) FILTER (WHERE quantity_base > 0 AND rate IS NULL) AS unpriced INTO agg
    FROM production_batch_line WHERE batch_id = NEW.batch_id AND revision = NEW.revision;
  NEW.cost := NULL; NEW.unit_cost := NULL;
  IF agg.unpriced = 0 THEN NEW.cost := round(agg.input_cost * NEW.share_pct / 100, 2); NEW.unit_cost := round(NEW.cost / NEW.quantity_base, 6); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER production_batch_output_update BEFORE UPDATE ON production_batch_output FOR EACH ROW EXECUTE FUNCTION inventory_guard_production_output_update();
CREATE TRIGGER production_batch_output_no_delete BEFORE DELETE ON production_batch_output FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER production_batch_output_no_truncate BEFORE TRUNCATE ON production_batch_output FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();
-- 5. At COMMIT: each production movement has its row, output or line; a reversal takes back every output and every used line.
CREATE OR REPLACE FUNCTION inventory_check_production_movement_linked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM production_batch WHERE stock_movement_id = NEW.id) AND NOT EXISTS (SELECT 1 FROM production_batch_line WHERE stock_movement_id = NEW.id)
     AND NOT EXISTS (SELECT 1 FROM production_batch_output WHERE stock_movement_id = NEW.id) THEN
    RAISE EXCEPTION 'PRODUCTION movement % is not linked to a batch', NEW.id;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER stock_movement_production_linked ON stock_movement;
CREATE CONSTRAINT TRIGGER stock_movement_production_linked AFTER INSERT ON stock_movement DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
WHEN (NEW.movement_type IN ('PRODUCTION_OUTPUT', 'PRODUCTION_REVERSAL', 'PRODUCTION_INPUT', 'PRODUCTION_INPUT_REVERSAL')) EXECUTE FUNCTION inventory_check_production_movement_linked();
CREATE FUNCTION inventory_check_production_reversal_complete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT count(*) FROM production_batch_line WHERE batch_id = NEW.id) <> (SELECT count(*) FROM production_batch_line l JOIN production_batch o ON o.id = l.batch_id
      WHERE o.id = NEW.reversal_of AND l.revision = o.revision AND l.stock_movement_id IS NOT NULL)
     OR (SELECT count(*) FROM production_batch_output WHERE batch_id = NEW.id) <> (SELECT count(*) FROM production_batch_output po JOIN production_batch o ON o.id = po.batch_id
      WHERE o.id = NEW.reversal_of AND po.revision = o.revision AND po.stock_movement_id IS NOT NULL) THEN
    RAISE EXCEPTION 'PRODUCTION_REVERSAL_INCOMPLETE: a reversal takes back every output and every input of its production';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER production_batch_reversal_complete AFTER INSERT ON production_batch DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
WHEN (NEW.kind = 'REVERSAL' AND NEW.mode IS NOT NULL) EXECUTE FUNCTION inventory_check_production_reversal_complete();
-- 6. Audit: EDIT / FINALIZE / CANCEL; one RECORD / FINALIZE / CANCEL / REVERSE per row; actor = recorder or the row's last updater.
SELECT pg_temp.prd54_set_values('production_audit', 'production_audit_action_check', 'action', ARRAY['EDIT', 'FINALIZE', 'CANCEL'], ARRAY[]::text[]);
DROP INDEX production_audit_one_per_batch;
CREATE UNIQUE INDEX production_audit_one_per_batch_action ON production_audit (batch_id, action) WHERE action <> 'EDIT';
CREATE INDEX production_audit_batch_idx ON production_audit (batch_id);
CREATE OR REPLACE FUNCTION inventory_stamp_production_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b record; fits boolean; expected_actor uuid;
BEGIN
  SELECT branch_id, kind, mode, recorded_by, updated_by INTO b FROM production_batch WHERE id = NEW.batch_id;
  fits := CASE b.kind WHEN 'REVERSAL' THEN NEW.action = 'REVERSE'
    WHEN 'BATCH' THEN NEW.action = 'RECORD' OR (b.mode IS NOT NULL AND NEW.action IN ('EDIT', 'FINALIZE', 'CANCEL')) ELSE false END;
  IF b.branch_id IS DISTINCT FROM NEW.branch_id OR NOT fits THEN RAISE EXCEPTION 'AUDIT_ACTION_MISMATCH: % does not fit batch %', NEW.action, NEW.batch_id; END IF;
  expected_actor := CASE WHEN NEW.action IN ('RECORD', 'REVERSE') THEN b.recorded_by ELSE b.updated_by END;
  IF NEW.actor_id IS DISTINCT FROM expected_actor THEN RAISE EXCEPTION 'AUDIT_ACTOR_MISMATCH: a production audit row is recorded for the user who made the change'; END IF;
  IF NEW.session_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM user_session WHERE id = NEW.session_id AND user_id = NEW.actor_id) THEN
    RAISE EXCEPTION 'AUDIT_ACTOR_MISMATCH: the session is not the actor''s';
  END IF;
  NEW.actor_role := inventory_actor_role(NEW.actor_id, NEW.branch_id);
  RETURN NEW;
END $$;

-- Down Migration
CREATE OR REPLACE FUNCTION pg_temp.prd54_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  def text;
  current_values text[];
  wanted text[];
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c WHERE c.conrelid = p_table AND c.conname = p_constraint;
  IF def IS NULL THEN
    RAISE EXCEPTION 'Constraint % of % not found', p_constraint, p_table;
  END IF;
  SELECT array_agg(replace(r.m[1], '''''', '''') ORDER BY r.ord) INTO current_values
    FROM regexp_matches(def, '''((?:[^'']|'''')*)''', 'g') WITH ORDINALITY AS r(m, ord);
  IF current_values IS NULL OR def IS DISTINCT FROM format('CHECK ((%I = ANY (ARRAY[%s])))', p_column,
       (SELECT string_agg(quote_literal(x.v) || '::text', ', ' ORDER BY x.o) FROM unnest(current_values) WITH ORDINALITY AS x(v, o))) THEN
    RAISE EXCEPTION 'Constraint % of % is not a plain list of values; refused: %', p_constraint, p_table, def;
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_add) AS a(v) WHERE a.v IS NULL OR a.v = ANY (current_values))
     OR EXISTS (SELECT 1 FROM unnest(p_remove) AS d(v) WHERE d.v IS NULL OR NOT (d.v = ANY (current_values))) THEN
    RAISE EXCEPTION 'Constraint % of %: a value to add is already there, or a value to remove is not: %', p_constraint, p_table, def;
  END IF;
  SELECT array_agg(v ORDER BY o) INTO wanted FROM (
    SELECT v, o FROM unnest(current_values) WITH ORDINALITY AS x(v, o) WHERE NOT (v = ANY (p_remove))
    UNION ALL
    SELECT v, 100000 + o FROM unnest(p_add) WITH ORDINALITY AS y(v, o)) z;
  IF wanted IS NULL THEN
    RAISE EXCEPTION 'Constraint % of % would hold no value', p_constraint, p_table;
  END IF;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', p_table, p_constraint);
  EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (%I IN (%s))', p_table, p_constraint, p_column,
    (SELECT string_agg(quote_literal(v), ', ') FROM unnest(wanted) AS v));
END $$;
-- Refuses (and changes nothing) once any 5.4 production exists: a header with a mode, a line, an output row, an
-- audit row other than RECORD / REVERSE, or a PRODUCTION_INPUT* movement (productions are never deleted).
-- Otherwise removes every object and value 5.4 added, in reverse order; the PRD-0 functions, triggers and index
-- come back verbatim from 202612160030; the two phrases get their earlier text back (each refused unless 5.4's
-- phrase is there exactly once).
LOCK TABLE production_batch, production_batch_line, production_batch_output, production_audit, stock_movement IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM production_batch WHERE mode IS NOT NULL) OR EXISTS (SELECT 1 FROM production_batch_line)
     OR EXISTS (SELECT 1 FROM production_batch_output) OR EXISTS (SELECT 1 FROM production_audit WHERE action NOT IN ('RECORD', 'REVERSE'))
     OR EXISTS (SELECT 1 FROM stock_movement WHERE movement_type IN ('PRODUCTION_INPUT', 'PRODUCTION_INPUT_REVERSAL')) THEN
    RAISE EXCEPTION 'Rollback of slice 5.4 refused: productions exist and are never deleted';
  END IF;
END $$;
CREATE OR REPLACE FUNCTION inventory_stamp_production_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b record; expected text;
BEGIN
  SELECT branch_id, kind, recorded_by INTO b FROM production_batch WHERE id = NEW.batch_id;
  expected := CASE b.kind WHEN 'BATCH' THEN 'RECORD' WHEN 'REVERSAL' THEN 'REVERSE' END;
  IF b.branch_id IS DISTINCT FROM NEW.branch_id OR NEW.action IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'AUDIT_ACTION_MISMATCH: % does not fit batch %', NEW.action, NEW.batch_id;
  END IF;
  IF NEW.actor_id IS DISTINCT FROM b.recorded_by THEN
    RAISE EXCEPTION 'AUDIT_ACTOR_MISMATCH: a production audit row is recorded for the batch''s recorder';
  END IF;
  -- Re-check 3b N-2: a session named is the actor's own.
  IF NEW.session_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM user_session WHERE id = NEW.session_id AND user_id = NEW.actor_id) THEN
    RAISE EXCEPTION 'AUDIT_ACTOR_MISMATCH: the session is not the actor''s';
  END IF;
  NEW.actor_role := inventory_actor_role(NEW.actor_id, NEW.branch_id);
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION inventory_check_production_movement_linked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM production_batch WHERE stock_movement_id = NEW.id) THEN
    RAISE EXCEPTION 'PRODUCTION movement % is not linked to a batch', NEW.id;
  END IF;
  RETURN NULL;
END $$;
DROP INDEX production_audit_batch_idx;
DROP INDEX production_audit_one_per_batch_action;
CREATE UNIQUE INDEX production_audit_one_per_batch ON production_audit (batch_id);
SELECT pg_temp.prd54_set_values('production_audit', 'production_audit_action_check', 'action', ARRAY[]::text[], ARRAY['EDIT', 'FINALIZE', 'CANCEL']);
DROP TRIGGER production_batch_reversal_complete ON production_batch;
DROP FUNCTION inventory_check_production_reversal_complete();
DROP TRIGGER stock_movement_production_linked ON stock_movement;
CREATE CONSTRAINT TRIGGER stock_movement_production_linked AFTER INSERT ON stock_movement
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.movement_type IN ('PRODUCTION_OUTPUT', 'PRODUCTION_REVERSAL'))
EXECUTE FUNCTION inventory_check_production_movement_linked();
DROP TABLE production_batch_output;
DROP FUNCTION inventory_guard_production_output_update();
DROP FUNCTION inventory_validate_production_output();
DROP TABLE production_batch_line;
DROP FUNCTION inventory_guard_production_line_update();
DROP FUNCTION inventory_validate_production_line();
DROP TRIGGER production_batch_update ON production_batch;
DROP FUNCTION inventory_guard_production_update();
DROP TRIGGER production_batch_validate_v2 ON production_batch;
DROP FUNCTION inventory_validate_production();
DROP TRIGGER production_batch_no_delete ON production_batch;
CREATE TRIGGER production_batch_no_update BEFORE UPDATE OR DELETE ON production_batch
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
DROP TRIGGER production_batch_validate ON production_batch;
CREATE TRIGGER production_batch_validate BEFORE INSERT ON production_batch
FOR EACH ROW EXECUTE FUNCTION inventory_validate_production_batch();
DROP FUNCTION inventory_production_output_factor(uuid, uuid);
DROP INDEX production_batch_draft_idx;
ALTER TABLE production_batch DROP CONSTRAINT production_batch_output_cost, DROP CONSTRAINT production_batch_finalize_unique, DROP CONSTRAINT production_batch_shape,
  DROP COLUMN mode, DROP COLUMN status, DROP COLUMN recipe_version_id, DROP COLUMN make_quantity_base, DROP COLUMN scale, DROP COLUMN revision,
  DROP COLUMN updated_by, DROP COLUMN updated_at, DROP COLUMN finalized_by, DROP COLUMN finalized_role, DROP COLUMN finalized_at,
  DROP COLUMN finalize_key, DROP COLUMN finalize_hash, DROP COLUMN extra_cost, DROP COLUMN input_cost, DROP COLUMN unpriced_lines,
  DROP COLUMN total_cost, DROP COLUMN unit_cost, DROP COLUMN share_pct, DROP COLUMN output_cost,
  ALTER COLUMN quantity SET NOT NULL, ALTER COLUMN conversion_factor SET NOT NULL,
  ALTER COLUMN quantity_base SET NOT NULL, ALTER COLUMN stock_movement_id SET NOT NULL;
DO $$ DECLARE src text := pg_get_functiondef('inventory_validate_stock_movement'::regproc);
  old_phrase text := 'NOT IN (''TRANSFER_OUT'', ''TRANSFER_EXCESS_OUT'', ''SALE'', ''PRODUCTION_INPUT''';
  new_phrase text := 'NOT IN (''TRANSFER_OUT'', ''TRANSFER_EXCESS_OUT'', ''SALE''';
BEGIN
  IF (length(src) - length(replace(src, old_phrase, ''))) / length(old_phrase) <> 1 THEN
    RAISE EXCEPTION 'inventory_validate_stock_movement is not the expected definition; merge by hand';
  END IF;
  EXECUTE replace(src, old_phrase, new_phrase);
END $$;
DO $$ DECLARE def text := pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'stock_movement_check' AND conrelid = 'stock_movement'::regclass));
  plus_old text := '''SALE_REVERSAL''::text, ''PRODUCTION_INPUT_REVERSAL''::text'; plus_new text := '''SALE_REVERSAL''::text';
  minus_old text := '''SALE''::text, ''PRODUCTION_INPUT''::text'; minus_new text := '''SALE''::text';
BEGIN
  IF def IS NULL OR (length(def) - length(replace(def, plus_old, ''))) / length(plus_old) <> 1
     OR (length(def) - length(replace(def, minus_old, ''))) / length(minus_old) <> 1 THEN
    RAISE EXCEPTION 'stock_movement_check is not the expected shape; merge by hand';
  END IF;
  EXECUTE 'ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_check, ADD CONSTRAINT stock_movement_check '
    || replace(replace(def, plus_old, plus_new), minus_old, minus_new);
END $$;
SELECT pg_temp.prd54_set_values('stock_movement', 'stock_movement_movement_type_check', 'movement_type', ARRAY[]::text[], ARRAY['PRODUCTION_INPUT', 'PRODUCTION_INPUT_REVERSAL']);
