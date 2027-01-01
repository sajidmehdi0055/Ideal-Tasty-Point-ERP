# Mahir slice 5.4 — Production (draft → Finalize, recipe or manual): contract

Status: CONTRACT for the build. Date 2026-12-18. Branch `feat/mahir-5-recipe-production` (after 5.3, `12481fb`). Authority: ERP-ROADMAP 4a Phase 5; screen list and slice table [5-recipe-production-wastage.md](../requirements/mahir-parity/5-recipe-production-wastage.md); owner answers **PKQ-110** (Finalize reduces raw stock; two modes, recipe scaled to "how much to make" or manual; stock and cost follow what was entered — replaces R-111 for finalized production) and **PKQ-112** (expiry label behind a setting, default OFF; one Production screen with "Jagah" and mode Recipe / Manual, no Store / Department / Raw types); approved design `docs/design/mahir-5/Production.dc.html`. Amended 2026-12-19 for owner answers **PKQ-121** (MANUAL production may make several outputs, each with a typed cost share %, total exactly 100 %; RECIPE keeps one output) and **PKQ-122** (an input may take stock below zero, with a red warning). Builds on PRD-0 ([rcp-1-prd-0-contract.md](rcp-1-prd-0-contract.md) 7, 8.8, 12.6; PKQ-25, PKQ-72, PKQ-73, PKQ-76) and 5.3 ([mahir-5.3-batch-recipe-contract.md](mahir-5.3-batch-recipe-contract.md)).

Money: no bill, payment, cash or price; it changes stock and stores a cost figure. Not on the AGENTS.md money list; Master's call (if in doubt, two reviewers).

## 1. What is built

1. **One Production screen replaces PRD-0 batch entry** (owner: no duplicate code). PRD-0's `production_batch`, service, repository, routes and screen are **extended in place**; the PRD-0 entry route and screen are removed (no old code beside new). Old PRD-0 rows stay readable in the same list (mode "Batch (old)", no inputs) and reversible under their old rules; `PB-` numbering continues.
2. **Header:** Jagah (location), mode **RECIPE** ("Recipe se") or **MANUAL**, what is made, note. **RECIPE: one output** (the WIP item of the recipe). **MANUAL: 1 … 10 outputs** (PKQ-121; e.g. whole chicken → boneless + haddi), each an item, actual quantity (base unit or a pack) and **cost share %** (0.01 … 100, two decimals) typed by the person; the shares total **exactly 100.00** (checked at Finalize; on save when all are given). Each item at most once among the outputs. Output 1 lives on the header (as today), outputs 2 … 10 in a new table (3). RECIPE adds the batch recipe version in force and **"Kitna banana hai"** (base unit); **scale = make ÷ recipe output** (40 kg from a 20 kg recipe = 200 %).
3. **Inputs (lines):** RECIPE — every line of that version, **planned = line "stock se kam hoga" (`quantity_stock_base`) × scale**, actual editable (0 = not used), extra lines allowed; a nested WIP line consumes **that WIP item's stock**, never its ingredients. MANUAL — the kitchen types every input. Actual in base unit or a pack. An item once; no output item as an input; 1 … 60 lines.
4. **Draft → Finalize.** "Save draft" stores and edits freely (each edit = a new revision; old revisions kept). **Finalize is one transaction, idempotent:** + each output at the location (`PRODUCTION_OUTPUT`, one movement per output), − each used input at the **same** location (`PRODUCTION_INPUT`), costs stamped. A draft can be **cancelled** (never deleted). "Finalize" on a new form = create + finalize in one call.
5. **Cost (stored for history, read-only):** per used line, rate at Finalize = the 5.3 rule (`batchLineRate`: non-WIP → last purchase rate per base unit; WIP → unit cost of its batch recipe in force; else none); line cost = round(actual base × rate, 2); extra cost = recipe extra cost × scale (RECIPE), 0 (MANUAL); **total = inputs + extra**. **Split over the outputs (PKQ-121):** output *k* ≥ 2 cost = round(total × share ÷ 100, 2); output 1 cost = total − the others (it takes the rounding remainder, so the outputs sum to the total); each output's **unit cost = its cost ÷ its base quantity** (6 decimals). RECIPE and a one-output MANUAL: share 100, so output cost = total and unit cost = total ÷ actual output, as before. All of it only when every used line has a rate, else "n lines without rate" and no output costs. Shown only with `purchase.view` (RCP-1 5.5). Average cost is Phase 4's; nothing here touches Phase 4. **Replaced by PKQ-313 (2026-12-31): average rate, else default price, instead of the last purchase rate; stored costs stay.** [contract](fix-average-cost-and-item-list-contract.md)
6. **Reversal of a finalized production** (reason 3 … 200): one REVERSAL row taking back **every output** (`PRODUCTION_REVERSAL` each; none may go below zero — any one short → `409 REVERSAL_WOULD_GO_NEGATIVE`, nothing reversed, PRD-0 7.3) and every used input (`PRODUCTION_INPUT_REVERSAL`, +). Rules exactly PRD-0 / PKQ-76: Kitchen user the production's business day (= Finalize date) only, later Owner / Manager; a production **finalized** by an Owner / Manager, or with **any** output item that needs kitchen approval, only Owner / Manager; one reversal; a reversal is not reversed.
7. **Below zero:** a `PRODUCTION_INPUT` may take an input's balance below zero (as SALE, ADR-0025) — **CONFIRMED (PKQ-122, 2026-12-19)**; the night count corrects it; the form warns (red "Stock abhi") for callers with `stock.view`.
8. **Expiry label = hook only (5.6):** the detail answer carries what a label needs per output (item, Urdu name, `PB-` number, `finalized_at`, location, quantity); no setting, button or print here.

## 2. Who may record where (from the code: `kitchenOf` in `pg-production-repository.ts`, PRD-0 trigger m-1, PKQ-73, ADR-0019 D-02)

- Permissions unchanged: `production.batch.view` (Owner, Manager, Kitchen by default), `production.batch.record` (Owner, Manager by default; the Owner gives it per user — the Upper Kitchen login today, a Store Keeper for store production). Catalog labels become "See production (a Kitchen login: its own kitchen)" / "Record production at a store or kitchen, finalize and reverse it"; codes unchanged.
- **Role `KITCHEN`:** only its **main kitchen** (`app_user.kitchen_location_id`), not its freezers, not the Store; `location_id` optional (= main kitchen), any other → `404 LOCATION_NOT_FOUND`; no main kitchen → 404 / empty lists. Lists and detail show only that kitchen.
- **Every other role with the code** (Owner, Manager, Store Keeper, …): any **active `STORE` or `KITCHEN`** location of the branch (no location scope exists for them in code); `location_id` required (`400 LOCATION_REQUIRED`). `FREEZER` → `409 PRODUCTION_LOCATION_INVALID`.
- Editing, finalizing or cancelling a draft: anyone who may record at its location (DEFAULT). **Any** output item needing kitchen approval **at a KITCHEN location**: Finalize only by Owner / Manager (Q-046 / PKQ-72; at a Store no limit, as receiving). Role always from the caller's `app_user` row (M-1); the database repeats every rule.

## 3. Database — migration `202612310140_inventory_production.sql`

Renumbered at the merge of main on 2026-12-19 to `202612310140` (main had added `202612310110_menu_food_timing`, Menu 3.4, which touches only `menu_category` / `menu_item` and none of the objects below; `0120` and `0130` are reserved by other slices); renumber again only if main moves past it before merge. Expected base definitions (checked on main at `fe359f6`, 2026-12-19): the ledger type list and shape CHECK are POS-6's plus 5.5's `WASTAGE` (`202612310070`); `inventory_validate_stock_movement`'s below-zero list is `NOT IN ('TRANSFER_OUT', 'TRANSFER_EXCESS_OUT', 'SALE', 'WASTAGE')`; `production_batch`, `production_audit`, `inventory_validate_production_batch`, `inventory_check_production_movement_linked` and `inventory_stamp_production_audit` are still PRD-0's (`202612160030`, untouched since). No later migration touches them. Steps 1 and 2 therefore change those definitions **by phrase, each replaced exactly once** (5.5's way), not by comparing the whole text, so they work whichever of 5.4 / 5.5 runs first and refuse anything else. Schema choice: **`production_batch` becomes the header** (new rows `mode` NOT NULL; PRD-0 rows `mode` NULL, `status` FINALIZED), one new line table, and for PKQ-121 **one new output table for outputs 2 … 10**: the header keeps output 1 (item, pack, quantity, movement) plus its `share_pct` and `output_cost`. Why not move every output into the new table: PRD-0 rows, the RECIPE path, the header's own movement link, the PRD-0 reversal path, `item_id` list / filter index and the `production_batch_shape` rules all stay exactly as they are; a RECIPE or one-output MANUAL production writes no output row at all; the only new rules are the extra rows' own checks, the share total and the cost split. The PRD-0 insert trigger keeps PRD-0-shaped rows (`WHEN mode IS NULL`); new rows get their own insert trigger; `UPDATE` is allowed only on drafts. Up starts with `pg_temp.prd54_set_values` = `pg_temp.pos6_set_values` copied verbatim from `202612210010` section 0, renamed. Run as written below on PG 16.15 (section 3.4).

### 3.1 Up

```sql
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
```

### 3.2 Down, grants

**Down** (starts with the same helper): `LOCK TABLE production_batch, production_batch_line, production_batch_output, production_audit, stock_movement IN SHARE MODE`; **refuses and changes nothing** if any `production_batch.mode IS NOT NULL`, any line, any output row, any audit action other than RECORD / REVERSE, or any `PRODUCTION_INPUT*` movement ("Rollback of slice 5.4 refused: productions exist and are never deleted"). Otherwise, in this order: re-create `inventory_stamp_production_audit` and `inventory_check_production_movement_linked` **verbatim from `202612160030`** (`CREATE OR REPLACE`); drop the two audit indexes, re-create `UNIQUE INDEX production_audit_one_per_batch (batch_id)`, narrow the action list (`prd54_set_values(…, ARRAY[]::text[], ARRAY['EDIT','FINALIZE','CANCEL'])`); drop `production_batch_reversal_complete` and its function; re-create `stock_movement_production_linked` with `WHEN (NEW.movement_type IN ('PRODUCTION_OUTPUT', 'PRODUCTION_REVERSAL'))`; drop `production_batch_output` and its two functions; drop the line table and its two functions; the v2 insert / update triggers and functions, `production_batch_no_delete`; re-create `production_batch_no_update BEFORE UPDATE OR DELETE` and `production_batch_validate` without `WHEN`; drop `inventory_production_output_factor(uuid, uuid)`, the draft index, the two constraints and the 20 columns (the 18 of the first draft plus `share_pct`, `output_cost`); `SET NOT NULL` on quantity, conversion_factor, quantity_base, stock_movement_id; replace the validate-function phrase back (refused unless `…''SALE'', ''PRODUCTION_INPUT''` is there exactly once); replace the two shape-CHECK phrases back (each refused unless there exactly once); narrow the type list (`ARRAY['PRODUCTION_INPUT', 'PRODUCTION_INPUT_REVERSAL']` removed). Verified (3.4): Up → Down leaves `pg_dump -s` identical to before Up (only pg_dump's random `\restrict` token differs).

**Grants** — append to `backend/scripts/runtime-grants.sql` (SELECT on `production_batch` exists; no DELETE / TRUNCATE):

```sql
-- Mahir parity slice 5.4 (migration 202612310140_inventory_production, docs/engineering/mahir-5.4-production-contract.md 3.2).
-- Stamped (no grant): scale, updated_at, finalized_role, finalized_at, extra_cost, input_cost, unpriced_lines, total_cost,
-- unit_cost, output_cost, business_date; lines: planned_quantity_base, conversion_factor, quantity_base, base_uom_id, cost;
-- outputs 2 …: conversion_factor, quantity_base, base_uom_id, cost, unit_cost.
GRANT INSERT (mode, recipe_version_id, make_quantity_base, share_pct) ON production_batch TO :"runtime_role";
GRANT UPDATE (pack_variant_id, quantity, note, make_quantity_base, share_pct, revision, status, stock_movement_id, updated_by, finalized_by,
  finalize_key, finalize_hash) ON production_batch TO :"runtime_role";
GRANT SELECT, INSERT (id, branch_id, batch_id, revision, line_no, item_id, recipe_line_id, pack_variant_id, quantity, stock_movement_id,
  reverses_line_id, rate, rate_source), UPDATE (stock_movement_id, rate, rate_source) ON production_batch_line TO :"runtime_role";
GRANT SELECT, INSERT (id, branch_id, batch_id, revision, output_no, item_id, pack_variant_id, quantity, share_pct, stock_movement_id,
  reverses_output_id), UPDATE (stock_movement_id) ON production_batch_output TO :"runtime_role";
```

### 3.3 Lock order (one order everywhere; extends PRD-0 2.4)

Create / edit / cancel / finalize: retry identity (advisory `production:<branch>:<user>:<key>`; edit and cancel use `revision`) → caller's `app_user` FOR SHARE → the draft row FOR UPDATE → location FOR SHARE → recipe version FOR SHARE (RECIPE) → **all output items and input items together FOR SHARE in item-id order** (one statement) → their packs (id order). Writes: header (insert or UPDATE) → output rows 2 … → line rows → audit. Finalize then: rates (reads) → pair locks of every output + every input at the location **in item-id order in one statement** (as POS-6 step 6; `markPairLocked` each) → movements in that order → **line UPDATEs → output 2 … UPDATEs → header UPDATE** (this order is required: an output's cost is stamped from the already-rated lines; the header refuses `PRODUCTION_OUTPUT_COST_STALE` otherwise) → audits. Reverse: retry → user → original FOR UPDATE → location → all output and input items (id order) → pair locks (item-id order) → balance check of **every output** (any short → `409 REVERSAL_WOULD_GO_NEGATIVE`) → movements → REVERSAL row → output 2 … rows → lines → audit. The triggers re-lock rows already held (no-ops). Every UPDATE sets `updated_by` = caller (the audit actor check catches a missed one).

### 3.4 Run while writing this contract (PG 16.15, throwaway databases, dropped afterwards; never `erp_local`)

**2026-12-19 run (this text, after PKQ-121 / PKQ-122).** A fresh superuser role and database of my own, migrated with the repo's node-pg-migrate to main's head (`202612310100`, incl. 5.5 wastage) → `pg_dump -s` → section 3.1 (with the helper) in one transaction: OK → the Down of 3.2 in one transaction: OK, `pg_dump -s` identical to before Up (only the random `\restrict` line differs) → Up again: OK, dump identical to the first Up. node-pg-migrate on a second fresh database with the file `202612310140_inventory_production.sql` added (in a temporary copy of the migrations folder): up OK, second up "No migrations to run!", down OK, up OK. `runtime-grants.sql` + the 3.2 block applied twice to a test runtime role: OK. Scenarios (Owner at the Kitchen unless said):
- MANUAL, whole chicken 10 kg at rate 333.33 → boneless 6 kg (70 %) + haddi 3 kg (30 %): `PB-000001` FINALIZED, input = total 3333.30; haddi cost 999.99, unit 333.33; boneless (output 1) 2333.31 (remainder), unit 388.885; chicken 10 → 0, boneless +6, haddi +3.
- Shares 70 + 29 → `PRODUCTION_SHARES_NOT_100`; share missing → same. Edit to revision 1 with 70 / 30 then finalize: OK (revision-0 output row kept, costless; revision 1 costed 7.00 / 3.00 of 10.00).
- Refused: output = header item (`DUPLICATE_PRODUCTION_ITEM`); an output also an input, inserted in either order (`PRODUCTION_INPUT_IS_OUTPUT`); output number 11; two outputs of one item (unique); share 0; output linked before the line rates (`PRODUCTION_OUTPUT_COST_STALE`); an output 2 without its movement at finalize; approval-item output 2 finalized by the Kitchen login at its kitchen (`APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY`); header / output UPDATE and output DELETE after finalize.
- Unpriced input: `unpriced_lines` 1, total, output 1 and output 2 costs NULL. An input below zero allowed (chicken −2, PKQ-122).
- Reversal of the 70 / 30 production: without its output 2 → `PRODUCTION_REVERSAL_INCOMPLETE` at commit; after another production used 4 of the 5 kg haddi → haddi `PRODUCTION_REVERSAL` refused below zero (whole reversal rolled back); by the Kitchen login (finalized by Owner) → `BATCH_REVERSAL_OWNER_MANAGER_ONLY`; by the Owner → OK, both outputs taken back, input back, shares and costs copied.
- A PRD-0-shaped row still inserts (mode NULL, FINALIZED, share NULL). Down refused with data.
- As the runtime role: MANUAL 60 / 40, inputs 2 kg at 100 → total 200.00, output 2 cost 80.00, output 1 120.00 / unit 60; cannot set `cost` on an output row, cannot UPDATE an output's share, cannot DELETE an output row, cannot set `output_cost`.
- Not re-run this time: the RECIPE path (its SQL changed only by stamping `share_pct` = 100 and the extra-output refusal `PRODUCTION_RECIPE_ONE_OUTPUT`); the integration suite (7) covers it.

**2026-12-18 run (first draft, branch head `202612300010`, before 5.5 was on main):** Up / Down / Up with identical dumps; node-pg-migrate up / no-op / down / up. Scenarios: Kitchen login, RECIPE 40 kg from a 20 kg recipe (rice 8 kg at 2 % waste, onion 3 kg) → `PB-000001` DRAFT, scale 2, planned 16.32 / 6; edit (revision 1, output 39.5, actual 16.5 / 6.6) → finalize with rates 100 / 50 → input 1980.00, extra 1000.00, total 2980.00, unit 75.443038, `finalized_role` KITCHEN; onion went to −5.6 (allowed); audits RECORD / EDIT / FINALIZE stamped KITCHEN. Refused: update or line update after finalize, DELETE of row / line, Kitchen login at Store (`BATCH_NOT_YOUR_KITCHEN`), MANUAL finished item (`PRODUCTION_OUTPUT_TYPE_INVALID`), RECIPE for a raw item (`BATCH_ITEM_NOT_WIP`), MANUAL with a recipe (shape), stale revision (`PRODUCTION_CHANGED`), input = output, recipe line of another mode, finalize without input (`PRODUCTION_INPUT_REQUIRED`), unlinked `PRODUCTION_INPUT` at commit, negative `PRODUCTION_INPUT_REVERSAL`, `PRODUCTION_REVERSAL` below zero, output-only reversal (`PRODUCTION_REVERSAL_INCOMPLETE`). Cancel OK; same-day Kitchen reversal OK; a PRD-0-shaped row still inserts; Down refused with data. Runtime role: Store Keeper MANUAL at Store without rates → `unpriced_lines` 1, total NULL; cannot set `total_cost` / `cost` / `status` on insert, cannot DELETE lines. (That run used the earlier whole-text guard of step 1, which main's 5.5 `WASTAGE` would now refuse; replaced by the phrase guards above.)

## 4. API (inventory; PRD-0 8.1 common rules; quantities decimal strings; zod `.strict()`)

| Method and path | Permission | Body / query → answer | Errors (besides 400 VALIDATION_ERROR, 403 FORBIDDEN) |
|---|---|---|---|
| `GET /api/inventory/productions` | view | `?status=DRAFT\|FINALIZED\|REVERSED\|CANCELLED&location_id&item_id&date_from&date_to&limit&cursor` (default today; DRAFT ignores dates; `item_id` matches any output of the current revision) → `ProductionRow[]` newest first, PRD-0 rows included; REVERSAL rows shown inside their production | — |
| `GET /api/inventory/productions/:id` | view | → `ProductionDetail` (current lines; reversal; costs per 1.5) | 404 `BATCH_NOT_FOUND` |
| `GET /api/inventory/production-items` | record | `?location_id&mode` → `{ item_id, code, name, name_ur, base_uom, packs[], recipe: { version_id, output_quantity } \| null, recent_make: Qty[] }[]`: RECIPE = active WIP items with a batch recipe in force; MANUAL = active RAW / WIP; used here in 14 days first | — |
| `GET /api/inventory/production-plan` | record | `?item_id&make_quantity&location_id` → `{ version_id, output_quantity, scale, extra_cost?, lines: PlanLine[] }` | 404 `ITEM_NOT_FOUND`; 409 `BATCH_ITEM_NOT_WIP`, `PRODUCTION_NO_RECIPE` |
| `POST /api/inventory/productions` | record | `CreateBody`, `Idempotency-Key` (route `PRODUCTION`) → `201 ProductionDetail` (DRAFT, or FINALIZED with `finalize: true`) | 400 `LOCATION_REQUIRED`, `DUPLICATE_PRODUCTION_ITEM` (among outputs, among lines), `PRODUCTION_RECIPE_LINES_MISMATCH`, `PRODUCTION_SHARES_NOT_100` (every share given and the total is not 100.00; with `finalize: true` also a share missing); 404 `LOCATION_NOT_FOUND`, `ITEM_NOT_FOUND`; 409 `PRODUCTION_LOCATION_INVALID`, `LOCATION_INACTIVE`, `ITEM_INACTIVE`, `BATCH_ITEM_NOT_WIP`, `PRODUCTION_OUTPUT_TYPE_INVALID`, `PRODUCTION_RECIPE_NOT_IN_FORCE`, `PRODUCTION_INPUT_IS_OUTPUT`, `BATCH_PACK_INVALID`, `IDEMPOTENCY_CONFLICT`; with finalize also the finalize errors |
| `PUT /api/inventory/productions/:id` | record | `EditBody` (whole draft) → `200 ProductionDetail`; body equal to the current revision → 200, no write | 404; 400 `PRODUCTION_OUTPUT_FIXED` (output 1's item differs from the draft's); 409 `PRODUCTION_NOT_DRAFT`, `PRODUCTION_CHANGED` (`{ current: ProductionDetail }`), and the create 400 / 409 output and line errors |
| `POST /api/inventory/productions/:id/finalize` | record | `{ revision }`, `Idempotency-Key` (route `FINALIZE:<id>`) → `200 ProductionDetail`; same key → stored result, `Idempotent-Replay: true` | 404; 409 `PRODUCTION_NOT_DRAFT`, `PRODUCTION_CHANGED`, `PRODUCTION_OUTPUT_REQUIRED` (any output without a quantity), `PRODUCTION_SHARES_NOT_100` (a share missing or the total not 100.00), `PRODUCTION_INPUT_REQUIRED`, `PRODUCTION_OUTPUT_COST_NEGATIVE`, `PRODUCTION_STOCK_SHORT` (see below), `LOCATION_INACTIVE`, `ITEM_INACTIVE`, `IDEMPOTENCY_CONFLICT`; 403 `APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY` |
| `POST /api/inventory/productions/:id/cancel` | record | `{ revision }` → `200 ProductionDetail` (repeat → 200 as it is) | 404; 409 `PRODUCTION_NOT_DRAFT`, `PRODUCTION_CHANGED` |
| `POST /api/inventory/productions/:id/reverse` | record | `{ reason }`, `Idempotency-Key` (route `REVERSE:<id>`) → `201 ProductionDetail` (the REVERSAL); takes back every output and every used input; PRD-0 rows by the existing PRD-0 path | PRD-0 8.8 reverse errors unchanged (`REVERSAL_WOULD_GO_NEGATIVE` when **any** output is short, `{ item_id, available }` of the first short one in item-id order); 409 `PRODUCTION_NOT_FINALIZED` |

```ts
type Qty = string;
LineInput = { item_id; pack_variant_id?: string | null; quantity: Qty /* 0 … 100000, 0 allowed */; recipe_line_no?: number /* RECIPE: each line of the version exactly once; MANUAL: none */ }
OutputInput = { item_id; pack_variant_id?: string | null; quantity?: Qty | null /* > 0 … 100000; null in a draft */;
  share_pct?: string /* MANUAL: '0.01' … '100', two decimals; RECIPE: not sent (always 100) */ }
// outputs: RECIPE exactly 1 (the recipe's WIP item); MANUAL 1 … 10, item ids distinct, none also in lines.
// MANUAL with one output and no share_pct → 100. Shares: optional in a draft; if all given they total exactly 100.00.
CreateBody = { location_id?; mode: 'RECIPE' | 'MANUAL'; recipe_version_id? /* RECIPE: from production-plan */; make_quantity?: Qty /* RECIPE, base unit */;
  outputs: OutputInput[]; note?: string /* 1 … 200, plain text */; lines: LineInput[] /* 1 … 60 */; finalize?: boolean }
EditBody = { revision: number; make_quantity?: Qty; outputs: OutputInput[] /* outputs[0].item_id = the draft's item */; note?: string | null; lines: LineInput[] }
PlanLine = { recipe_line_no; item: { id, code, name, base_uom, is_wip }; planned_quantity_base: Qty; packs[]; stock_now?: Qty /* stock.view */; rate?: Money | null; line_cost?: Money | null /* purchase.view */ }
OutputRow = { output_no /* 1 = header */; item: { id, code, name, name_ur, base_uom }; quantity: Qty | null; quantity_base: Qty | null; pack_label: string | null; share_pct: string | null }
ProductionRow = { id; batch_number; kind: 'BATCH' | 'REVERSAL'; mode: 'RECIPE' | 'MANUAL' | null /* null = PRD-0 */; status: 'DRAFT' | 'FINALIZED' | 'CANCELLED';
  location; item: { id, code, name, name_ur, base_uom } /* = output 1 */; make_quantity_base: Qty | null; quantity: Qty | null; quantity_base: Qty | null; pack_label: string | null;
  outputs: OutputRow[] /* current revision, output_no order; PRD-0 rows: one, share null */;
  revision; note; reason; reversal_of; reversed_by; recorded_by; finalized_by: Person | null; created_at; finalized_at: string | null; business_date;
  can_edit: boolean; can_finalize: boolean; can_reverse: boolean; total_cost?: Money | null /* purchase.view */ }
ProductionDetail = ProductionRow & { recipe: { version_id, version_no, output_quantity, scale } | null;
  outputs: (OutputRow & { pack_variant_id; stock_now?: Qty /* drafts, stock.view */; cost?: Money | null; unit_cost?: Money | null /* purchase.view */ })[];
  lines: { line_no; item; recipe_line_no: number | null;
  planned_quantity_base: Qty | null; pack_variant_id; pack_label; quantity; quantity_base; stock_now?: Qty /* drafts, stock.view */; rate?; rate_source?; cost? }[];
  costs?: { input_cost, extra_cost, total_cost, unpriced_lines } | null /* finalized, purchase.view; per-output cost and unit cost in outputs[] */ }
```

- `can_reverse` = PRD-0 `canReverse` with `finalized_role` in place of `recorded_role` for new rows; `can_edit` / `can_finalize` = DRAFT and the caller may record at its location.
- Outputs: `outputs[0]` is written to the header (item, pack, quantity, `share_pct`), `outputs[1…]` to `production_batch_output` as `output_no` 2 …; the service sends shares only, the database stamps every output cost (3.1). One body schema for both modes (RECIPE = one output, no share), so the screen and the service have one path.
- Rates at Finalize: new `readLineRates(db, branchId, itemIds)` in `recipe-sql.ts` (unrounded last purchase rate per base + is-WIP, one query over `RATE_LATERAL`) and the 5.3 `batchLineRate` / `batchUnitCosts(loadBatchCostSources)` — one rule, no copy. Sent as `rate` / `rate_source`; the database stamps cost and totals.
- DB refusals → API in `mapRace` (message prefix → code as listed; `PRODUCTION_FIXED`, `PRODUCTION_REVERSAL_INCOMPLETE`, `PRODUCTION_OUTPUT_COST_STALE`, `PRODUCTION_RECIPE_ONE_OUTPUT` → 500, they mean a bug; the API checks them first). Errors new in `ERROR-CODES.md`: `PRODUCTION_LOCATION_INVALID`, `PRODUCTION_OUTPUT_TYPE_INVALID`, `PRODUCTION_NO_RECIPE`, `PRODUCTION_RECIPE_NOT_IN_FORCE`, `PRODUCTION_NOT_DRAFT`, `PRODUCTION_CHANGED`, `PRODUCTION_INPUT_IS_OUTPUT`, `PRODUCTION_OUTPUT_REQUIRED`, `PRODUCTION_INPUT_REQUIRED`, `PRODUCTION_NOT_FINALIZED`, `PRODUCTION_OUTPUT_COST_NEGATIVE` (finalize with several outputs: the split would leave output 1 below 0 — give it a larger share; CHECK `production_batch_output_cost` repeats it), `PRODUCTION_STOCK_SHORT` (`{ lines }`; finalize, only if the shared below-zero switch is ever turned off — cannot happen while PKQ-122 allows it) (409); `DUPLICATE_PRODUCTION_ITEM`, `PRODUCTION_RECIPE_LINES_MISMATCH`, `PRODUCTION_OUTPUT_FIXED` (400); `PRODUCTION_SHARES_NOT_100` (400 when the request's own shares are wrong, 409 when a stored draft is finalized with shares missing or not 100.00). Retired with the PRD-0 entry route: `BATCH_LOCATION_NOT_KITCHEN`.
- **Removed:** `POST /api/inventory/batches`, `GET /api/inventory/batches[/:id]`, `POST /api/inventory/batches/:id/reverse`, `GET /api/inventory/batch-items` (their handlers become the routes above; nothing left beside them).
- Ledger: `movement_type` filter accepts the two new types; `batch_number` also for `PRODUCTION_INPUT*` rows (join through `production_batch_line`) and for the `PRODUCTION_OUTPUT` / `PRODUCTION_REVERSAL` rows of outputs 2 … (join through `production_batch_output`). Audit `after_data`: header fields, outputs with shares, lines, rates, costs. No notification, no new live type (STOCK_POSITION via the movement audits).

## 5. Frontend

- `frontend/src/features/stock/batches/` is **moved** (`git mv`) to `features/stock/production/` and rewritten as `ProductionPage` (`BatchesPage` removed); route `/stock/production` (+ `/stock/production/:id`), `/stock/batches` → `<Navigate>` keeping the query (old ledger links); nav "Batches" → "Production" (same permission); `routes.ts`, `breadcrumbs.ts`, `MovementsView` link, `Tags.tsx` (`PRODUCTION_OUTPUT` "Production made", `PRODUCTION_INPUT` "Used in production", `PRODUCTION_INPUT_REVERSAL` "Production reversed (input back)").
- **List** (design): "+ Nayi production"; tabs Aaj / Draft / Finalized; row "item · qty (several outputs: "Boneless 6 kg + 1") · Recipe/Manual/Batch (old) · location · time" with Draft / Finalized / Reversed / Cancelled chip; Reverse (when `can_reverse`, reason dialog, PRD-0 texts).
- **Form** (design): Jagah chip (Kitchen login: fixed); mode toggle with the two help texts; Tayyar cheez tiles (`production-items`); RECIPE: "Kitna banana hai" + quick sizes (× 0.5, × 1, × 2 of the recipe output and `recent_make`) + "= recipe (20 kg) × 200%"; table Kacha maal / Recipe ke hisaab se / Asal laga (editable, unit or pack) / Stock abhi (only `stock.view`; red when actual > stock, line "stock minus mein jayega" — Finalize is still allowed, PKQ-122); "+ cheez" (the existing `RecipeItemPicker`, output item excluded); MANUAL: empty table. **"Kya bana" list (PKQ-121)**: RECIPE one row (the recipe item, Asal output quantity + unit / pack, no %); MANUAL rows 1 … 10, each item (Tayyar cheez tiles / picker; an item already in the list or in the kacha maal table is not offered), quantity + unit / pack and **"Kharcha %"** (two decimals), "+ aur cheez" and remove (row 1 cannot be removed after the first save); with one row the % is 100 and hidden. Below the list **"Kul: 70 + 30 = 100%"**, red with "kul 100% hona zaroori" when not 100.00; Finalize disabled until it is 100.00 and every row has a quantity. With `purchase.view` after Finalize each row shows its cost and cost per unit. Footer "Finalize par: <item> +<qty> (each output); upar wala kacha maal <location> se kam", costs with `purchase.view`. Save draft / Finalize (confirm) / Cancel draft; one `Idempotency-Key` per form, kept for Retry; `PRODUCTION_CHANGED` reloads with a message. After Finalize at a kitchen: "Send to department" (existing `SendTransferDialog`, `transfer.send`). Bilingual labels as today.

## 6. Not touched

POS-6 code and SQL; menu recipe / batch recipe tables, triggers and editor (5.3; `recipe-sql.ts` only gains `readLineRates`, after the open 5.3 fixes land); Phase 4 files (average cost, purchase records, adjustment reasons); stock counts, transfers (dialog reused), demands; notifications; KDS; permission codes and role defaults; expiry label (5.6); wastage (5.5).

## 7. Tests

- **Backend unit:** body schemas (modes, recipe lines exactly once, 0 allowed, 60 limit, duplicate item, `finalize` flag, strict; outputs: RECIPE exactly one without share, MANUAL 1 … 10, distinct, not an input, share format 0.01 … 100, total 100.00 when all given, one output → 100, edit keeps output 1's item); cost split helper for display (70 / 30 of 3333.30 → 2333.31 / 999.99); plan scaling (6 / 8 = 0.75, 40 / 20 = 2, waste included, nested WIP line stays the WIP item); `canReverse` with `finalized_role`; rate rule reuse; quick-size list.
- **Integration (throwaway test PostgreSQL via `TEST_DATABASE_URL` only, never `erp_local`)** — `production-postgres.test.ts` rewritten for the new routes + new `production-db-postgres.test.ts`: migration fresh, re-run no-op, upgrade from `202612310100` with PRD-0 batches present (listed, readable, reversible by the old rules), Down refused with data and clean without; grants (stamped columns, no DELETE); every 3.4 scenario through the API; idempotent create / finalize replay and conflict; concurrent finalize of one draft (one wins, other `PRODUCTION_NOT_DRAFT` or replay) and concurrent edit (`PRODUCTION_CHANGED`); Kitchen login: own kitchen only, freezer and Store refused, lists scoped; Store Keeper with the code at Store; approval-item output at a kitchen by Kitchen refused, at Store allowed; reversal day / Owner-Manager rules, `REVERSAL_WOULD_GO_NEGATIVE` after a transfer, inputs back; input below zero allowed, output reversal not; costs (all priced, one unpriced, WIP input priced from its batch recipe, extra × scale, MANUAL extra 0); MANUAL several outputs (70 / 30 split with the remainder on output 1, shares 99 refused at save and at finalize, missing share refused at finalize, approval item as output 2 at a kitchen by Kitchen refused, reversal takes back every output, `REVERSAL_WOULD_GO_NEGATIVE` when output 2 is short, list `item_id` filter finds output 2); answers without `purchase.view` / `stock.view` carry no cost / stock; ledger shows the new types and `PB-` numbers; POS-6 suite unchanged.
- **Frontend:** list tabs and chips (incl. PRD-0 rows); form both modes, quick sizes and "× %" text, "Kya bana" rows (add / remove, % total and red message, Finalize disabled until 100),  planned vs actual, red stock with / without `stock.view`, costs with / without `purchase.view`, draft save / edit / cancel / finalize bodies, conflict reload, reverse dialog; `/stock/batches` redirect; ledger tags.
- Full backend and frontend suites, typecheck, lint; `DATABASE.md` / `ERROR-CODES.md` regenerated; migration-list test updated.

## 8. Decisions and questions

**DEFAULT (Master)**, told to the owner with the build report:
1. ~~One output per production in both modes~~ — replaced by **PKQ-121 (CONFIRMED 2026-12-19)**: RECIPE one output; MANUAL several outputs with a typed cost share %, total exactly 100.00. DEFAULT (Master) inside that answer: at most **10** outputs; share with two decimals; rounding remainder on output 1; an output item at most once and never also an input; any output needing kitchen approval brings the kitchen Owner / Manager rule (Q-046) to the whole production.
2. Inputs may take stock below zero, with a red warning for `stock.view` users — **CONFIRMED (PKQ-122, 2026-12-19)**. Output reversal keeps the PRD-0 no-below-zero rule (for every output).
3. Locations: active Store or Kitchen, never a freezer; Kitchen login only its main kitchen; others any of the branch (2). Store Keepers need "Record production" from the Owner.
4. RECIPE output = WIP item with a batch recipe in force; MANUAL output = raw or WIP item.
5. RECIPE shows every recipe line (actual 0 = not used) and allows extra lines; at least one used input to Finalize; inputs are not re-checked for "active" at Finalize.
6. The recipe version is fixed when the draft is made (a later approval does not move its planned figures).
7. Drafts: edited / finalized / cancelled by anyone who may record there; cancelled, never deleted; every revision kept.
8. Business date = Finalize date (reversal day rule); "recorded by Owner / Manager" = finalized by them; approval-item output limit only at kitchens (Q-046).
9. Cost as 1.5, stored at Finalize; totals only when every used line has a rate.
10. Quick sizes × 0.5 / × 1 / × 2 and the last three amounts made here; typo guards 60 lines, ≤ 100 000.
11. PRD-0 entry replaced; old rows readable and reversible; `PB-` numbers continue. The database still accepts a PRD-0-shaped row (no route writes one; blocking it would rewrite older test fixtures) [technical].

**Owner questions (answered):**
- **Q-1 → PKQ-121** (2026-12-19, "Har cheez ka % khud likho"): manual production may make several outputs; the person types each output's cost share %, total exactly 100 %. Recipe production keeps one output. Built as sections 1.2, 1.5, 3.1 step 4a, 4, 5.
- **Q-2 → PKQ-122** (2026-12-19, "Hone do, warning dikhao"): production may take an input below zero, with a red warning; the night count corrects it. Section 3.1 step 2 as written; no `PRODUCTION_INPUT_SHORT`.

Documents on merge (Master): ADR-0025 update or new ADR recording PKQ-122 (production inputs below zero, as sales) and PKQ-121 (several manual outputs, cost by typed %); requirements R-111 marked replaced by PKQ-110 for finalized production; README / ERP-ROADMAP slice status.
