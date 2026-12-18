-- Up Migration
-- Mahir parity slice 5.5, wastage (raw, WIP and food; written, then approved);
-- docs/engineering/mahir-5.5-wastage-contract.md 3. Owner answer PKQ-111
-- (Kitchen or Store writes wastage; an Owner or Manager approves, then stock
-- goes down), PKQ-21 / PKQ-23 (the night count difference is wastage; nothing
-- is cut twice), PKQ-68 / PKQ-69 (cancelled food is a POS spare, read here
-- through POS's new read contract only). Additive: one ledger type (WASTAGE,
-- −), three insert-only tables (entry, its lines, its audit), a number
-- sequence, the triggers that repeat every rule, the live / notification
-- entity type WASTAGE, the POS view pos_spare_wastage_read and three
-- permission codes. Changed existing objects: the ledger type list (widened
-- relative), its shape CHECK and inventory_validate_stock_movement (one
-- phrase each, replaced only when found exactly once, so the slice also runs
-- on top of 5.4), four entity-type lists (widened relative). No existing row
-- changes. Below zero (Q-2, owner card pending): DEFAULT allowed, the one
-- shared rule with 5.4.

-- 0. Helper (POS-6's pos6_set_values of 202612210010 section 0, verbatim, renamed).
CREATE OR REPLACE FUNCTION pg_temp.wst55_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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

-- 1. Ledger type WASTAGE (−, reason NULL; the reason lives on the entry). Value list relative (POS-6 way);
--    the shape CHECK by one phrase replaced exactly once, so it works on top of 5.4's PRODUCTION_INPUT too.
SELECT pg_temp.wst55_set_values('stock_movement', 'stock_movement_movement_type_check', 'movement_type', ARRAY['WASTAGE'], ARRAY[]::text[]);
DO $$ DECLARE def text := pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'stock_movement_check' AND conrelid = 'stock_movement'::regclass));
  old_phrase text := '''SALE''::text'; new_phrase text := '''SALE''::text, ''WASTAGE''::text';
BEGIN
  IF def IS NULL OR (length(def) - length(replace(def, old_phrase, ''))) / length(old_phrase) <> 1 OR position('WASTAGE' IN def) > 0 THEN
    RAISE EXCEPTION 'stock_movement_check is not the expected shape; merge by hand';
  END IF;
  EXECUTE 'ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_check, ADD CONSTRAINT stock_movement_check ' || replace(def, old_phrase, new_phrase);
END $$;
-- 2. Shared below-zero rule (5.4 Q-2, DEFAULT allowed): WASTAGE may take a balance below zero, like SALE.
--    Backend twin: OUTFLOW_BELOW_ZERO_ALLOWED (inventory/persistence/outflow-stock.ts), one switch for 5.4 and 5.5.
DO $$ DECLARE src text := pg_get_functiondef('inventory_validate_stock_movement'::regproc);
  old_phrase text := 'NOT IN (''TRANSFER_OUT'', ''TRANSFER_EXCESS_OUT'', ''SALE''';
  new_phrase text := 'NOT IN (''TRANSFER_OUT'', ''TRANSFER_EXCESS_OUT'', ''SALE'', ''WASTAGE''';
BEGIN
  IF (length(src) - length(replace(src, old_phrase, ''))) / length(old_phrase) <> 1 OR position('''WASTAGE''' IN src) > 0 THEN
    RAISE EXCEPTION 'inventory_validate_stock_movement is not the expected definition; merge by hand';
  END IF;
  EXECUTE replace(src, old_phrase, new_phrase);
END $$;

-- 3. The entry (one thing wasted). Stamped (no grant): wastage_number, conversion_factor, quantity_base, base_uom_id,
--    recorded_role, created_at, business_date, decided_role, decided_at, total_cost, unpriced_lines.
CREATE SEQUENCE wastage_no_seq;
CREATE TABLE wastage_entry (
  id uuid PRIMARY KEY, branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0), wastage_number text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('RAW', 'WIP', 'FOOD')),
  location_id uuid NOT NULL REFERENCES stock_location(id) ON DELETE RESTRICT,
  item_id uuid REFERENCES item_master(id) ON DELETE RESTRICT, pack_variant_id uuid REFERENCES pack_variant(id) ON DELETE RESTRICT,
  menu_item_size_id uuid REFERENCES menu_item_size(id) ON DELETE RESTRICT,
  order_type text CHECK (order_type IS NULL OR inventory_recipe_order_types_ok(ARRAY[order_type])),
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0 AND quantity <= 100000),
  conversion_factor numeric(18,6) CHECK (conversion_factor > 0), quantity_base numeric(18,6) CHECK (quantity_base > 0),
  base_uom_id uuid REFERENCES uom_master(id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (reason IN ('SPOILED', 'DROPPED', 'EXPIRED', 'BURNT', 'OTHER')),
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 200 AND note = btrim(note))),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  recorded_by uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT, recorded_role text NOT NULL CONSTRAINT wastage_entry_recorded_role_not_station CHECK (recorded_role <> 'STATION'),
  session_id uuid, request_key text CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'), request_hash text CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL, business_date date NOT NULL,
  decided_by uuid REFERENCES app_user(id) ON DELETE RESTRICT, decided_role text CONSTRAINT wastage_entry_decided_role_owner_manager CHECK (decided_role IN ('OWNER', 'MANAGER')),
  decided_at timestamptz, decision_note text CHECK (decision_note IS NULL OR (char_length(decision_note) BETWEEN 3 AND 200 AND decision_note = btrim(decision_note))),
  decide_key text CHECK (decide_key ~ '^[A-Za-z0-9_-]{1,128}$'), decide_hash text CHECK (decide_hash ~ '^[0-9a-f]{64}$'),
  recipe_version_id uuid REFERENCES menu_recipe_version(id) ON DELETE RESTRICT,
  total_cost numeric(14,2), unpriced_lines smallint CHECK (unpriced_lines >= 0),
  live_version bigint NOT NULL DEFAULT 0 CHECK (live_version >= 0),
  CONSTRAINT wastage_entry_plain_text CHECK (concat_ws(' ', note, decision_note) !~ '[\x01-\x1f\x7f-\x9f؜  ‪-‮⁦-⁩]'),
  CONSTRAINT wastage_entry_request UNIQUE (branch_id, recorded_by, request_key),
  CONSTRAINT wastage_entry_decide UNIQUE (branch_id, decided_by, decide_key),
  CONSTRAINT wastage_entry_shape CHECK (
    ((kind = 'FOOD') = (menu_item_size_id IS NOT NULL)) AND ((kind = 'FOOD') = (order_type IS NOT NULL))
    AND ((kind = 'FOOD') = (item_id IS NULL)) AND (kind <> 'FOOD' OR (pack_variant_id IS NULL AND quantity = trunc(quantity) AND quantity <= 1000))
    AND ((kind = 'FOOD') = (conversion_factor IS NULL)) AND ((conversion_factor IS NULL) = (quantity_base IS NULL)) AND ((quantity_base IS NULL) = (base_uom_id IS NULL))
    AND (reason <> 'OTHER' OR note IS NOT NULL)
    AND ((status = 'PENDING') = (decided_by IS NULL)) AND ((decided_by IS NULL) = (decided_role IS NULL)) AND ((decided_by IS NULL) = (decided_at IS NULL))
    AND (status <> 'REJECTED' OR decision_note IS NOT NULL) AND ((decide_key IS NULL) = (decide_hash IS NULL)) AND (decide_key IS NULL OR decided_by IS NOT NULL)
    AND ((request_key IS NULL) = (request_hash IS NULL))
    AND ((status = 'APPROVED') = (unpriced_lines IS NOT NULL)) AND (total_cost IS NULL OR unpriced_lines = 0)
    AND ((kind = 'FOOD' AND status = 'APPROVED') = (recipe_version_id IS NOT NULL))));
CREATE INDEX wastage_entry_list_idx ON wastage_entry (branch_id, business_date DESC, created_at DESC, id);
CREATE INDEX wastage_entry_pending_idx ON wastage_entry (branch_id, created_at) WHERE status = 'PENDING';

CREATE FUNCTION inventory_validate_wastage() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE main_kitchen uuid; loc record; it record; pv record; seq text;
BEGIN
  IF NEW.wastage_number IS NOT NULL THEN RAISE EXCEPTION 'The wastage number is system generated'; END IF;
  NEW.recorded_role := inventory_actor_role(NEW.recorded_by, NEW.branch_id);
  IF NEW.session_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM user_session WHERE id = NEW.session_id AND user_id = NEW.recorded_by) THEN
    RAISE EXCEPTION 'ACTOR_INVALID: the session is not the recorder''s';
  END IF;
  IF NEW.status <> 'PENDING' OR NEW.decided_by IS NOT NULL OR NEW.decide_key IS NOT NULL OR NEW.recipe_version_id IS NOT NULL THEN
    RAISE EXCEPTION 'A wastage entry starts as PENDING (approval is a separate change)';
  END IF;
  seq := nextval('wastage_no_seq')::text;
  NEW.wastage_number := 'WST-' || lpad(seq, greatest(6, length(seq)), '0');
  NEW.created_at := clock_timestamp(); NEW.business_date := (now() AT TIME ZONE 'Asia/Karachi')::date; NEW.live_version := 0;
  NEW.decided_role := NULL; NEW.decided_at := NULL; NEW.total_cost := NULL; NEW.unpriced_lines := NULL;
  SELECT branch_id, location_type, parent_id, active INTO loc FROM stock_location WHERE id = NEW.location_id FOR SHARE;
  IF loc.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'A wastage entry names a location of its branch'; END IF;
  IF NOT loc.active THEN RAISE EXCEPTION 'LOCATION_INACTIVE: wastage is written at an active location'; END IF;
  IF NEW.kind = 'FOOD' AND loc.location_type <> 'KITCHEN' THEN RAISE EXCEPTION 'WASTAGE_LOCATION_INVALID: food wastage is written at a kitchen'; END IF;
  IF NEW.recorded_role = 'KITCHEN' THEN
    SELECT kitchen_location_id INTO main_kitchen FROM app_user WHERE id = NEW.recorded_by;
    IF main_kitchen IS NULL OR NOT (NEW.location_id = main_kitchen OR (loc.location_type = 'FREEZER' AND loc.parent_id = main_kitchen)) THEN
      RAISE EXCEPTION 'WASTAGE_NOT_YOUR_KITCHEN: a Kitchen login writes wastage only at its own kitchen and its freezers';
    END IF;
  END IF;
  IF NEW.kind = 'FOOD' THEN
    IF NOT EXISTS (SELECT 1 FROM pos_menu_recipe_target t WHERE t.target_kind = 'SIZE' AND t.target_id = NEW.menu_item_size_id AND t.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'A food wastage names a menu item size (not a deal) of its branch';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM menu_recipe r JOIN menu_recipe_version v ON v.recipe_id = r.id AND v.status = 'ACTIVE' WHERE r.target_id = NEW.menu_item_size_id) THEN
      RAISE EXCEPTION 'WASTAGE_NO_RECIPE: this size has no recipe in force';
    END IF;
    RETURN NEW;
  END IF;
  SELECT branch_id, active, primary_item_type, base_uom_id INTO it FROM item_master WHERE id = NEW.item_id FOR SHARE;
  IF it.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'A wastage entry names an item of its branch'; END IF;
  IF NOT it.active THEN RAISE EXCEPTION 'ITEM_INACTIVE: wastage is written for an active item'; END IF;
  IF (NEW.kind = 'WIP') <> (it.primary_item_type = 'WIP_SEMI_FINISHED') THEN
    RAISE EXCEPTION 'WASTAGE_ITEM_KIND: Tayyar cheez is a WIP item; Kacha maal is any other stock item';
  END IF;
  NEW.conversion_factor := 1;
  IF NEW.pack_variant_id IS NOT NULL THEN
    SELECT item_id, active, conversion_factor INTO pv FROM pack_variant WHERE id = NEW.pack_variant_id FOR SHARE;
    IF pv.item_id IS DISTINCT FROM NEW.item_id OR NOT pv.active THEN RAISE EXCEPTION 'BATCH_PACK_INVALID: the pack is not an active pack of this item'; END IF;
    NEW.conversion_factor := pv.conversion_factor;
  END IF;
  NEW.quantity_base := round(NEW.quantity * NEW.conversion_factor, 6); NEW.base_uom_id := it.base_uom_id;
  RETURN NEW;
END $$;
CREATE TRIGGER wastage_entry_validate BEFORE INSERT ON wastage_entry FOR EACH ROW EXECUTE FUNCTION inventory_validate_wastage();

-- 4. Lines: written only by the approval, before the header UPDATE (one per stock item that goes down).
CREATE TABLE wastage_line (
  id uuid PRIMARY KEY, branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  wastage_id uuid NOT NULL REFERENCES wastage_entry(id) ON DELETE RESTRICT, line_no smallint NOT NULL CHECK (line_no BETWEEN 1 AND 60),
  item_id uuid NOT NULL REFERENCES item_master(id) ON DELETE RESTRICT, quantity_base numeric(18,6) NOT NULL CHECK (quantity_base > 0),
  base_uom_id uuid NOT NULL REFERENCES uom_master(id) ON DELETE RESTRICT,
  rate numeric(18,6) CHECK (rate >= 0), rate_source text CHECK (rate_source IN ('PURCHASE', 'BATCH_RECIPE')), cost numeric(14,2),
  stock_movement_id uuid UNIQUE REFERENCES stock_movement(id) ON DELETE RESTRICT,
  covered_by_count_line_id uuid REFERENCES stock_count_line(id) ON DELETE RESTRICT,
  CONSTRAINT wastage_line_no UNIQUE (wastage_id, line_no), CONSTRAINT wastage_line_item UNIQUE (wastage_id, item_id),
  CONSTRAINT wastage_line_rate CHECK ((rate IS NULL) = (rate_source IS NULL) AND (rate IS NULL) = (cost IS NULL)),
  CONSTRAINT wastage_line_effect CHECK ((stock_movement_id IS NULL) <> (covered_by_count_line_id IS NULL)));

CREATE FUNCTION inventory_validate_wastage_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h record; it record; mv record; cover uuid;
BEGIN
  SELECT branch_id, status, kind, item_id, location_id, created_at INTO h FROM wastage_entry WHERE id = NEW.wastage_id;
  IF h.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'A wastage line belongs to an entry of its branch'; END IF;
  IF h.status <> 'PENDING' THEN RAISE EXCEPTION 'WASTAGE_NOT_PENDING: lines are written only while approving a pending entry'; END IF;
  IF h.kind <> 'FOOD' AND NEW.item_id <> h.item_id THEN RAISE EXCEPTION 'A raw / WIP wastage line is the entry''s own item'; END IF;
  SELECT branch_id, base_uom_id INTO it FROM item_master WHERE id = NEW.item_id;
  IF it.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'A wastage line names an item of its branch'; END IF;
  NEW.base_uom_id := it.base_uom_id; NEW.cost := CASE WHEN NEW.rate IS NULL THEN NULL ELSE round(NEW.quantity_base * NEW.rate, 2) END;
  -- Count interplay (PKQ-21 / PKQ-23): a FINALISED count of this item here, counted after the entry was written,
  -- already holds this loss in its difference; the line then moves nothing (no double counting). A finalised count
  -- is frozen, so the cover never changes afterwards. Without such a cover, a count still open (COUNTING or
  -- SUBMITTED) that counted the item after the entry was written refuses the approval until it is finalised or
  -- cancelled (one open count per location; the pair lock orders this against count saves and finalisation).
  SELECT l.id INTO cover FROM stock_count_line l JOIN stock_count c ON c.id = l.stock_count_id
   WHERE c.location_id = h.location_id AND l.item_id = NEW.item_id AND c.status = 'FINALISED' AND l.counted_at > h.created_at
   ORDER BY l.counted_at, l.id LIMIT 1;
  IF cover IS NULL AND EXISTS (SELECT 1 FROM stock_count_line l JOIN stock_count c ON c.id = l.stock_count_id
      WHERE c.location_id = h.location_id AND l.item_id = NEW.item_id AND c.status IN ('COUNTING', 'SUBMITTED') AND l.counted_at > h.created_at) THEN
    RAISE EXCEPTION 'WASTAGE_COUNT_OPEN: a stock count still open has counted this item here; approve after it is finalised or cancelled';
  END IF;
  IF NEW.covered_by_count_line_id IS DISTINCT FROM cover THEN
    RAISE EXCEPTION 'WASTAGE_COUNT_COVER: the line must name exactly the first finalised count line that already counted this loss (or none)';
  END IF;
  IF NEW.stock_movement_id IS NOT NULL THEN
    SELECT movement_type, item_id, location_id, quantity_delta INTO mv FROM stock_movement WHERE id = NEW.stock_movement_id;
    IF mv.movement_type IS DISTINCT FROM 'WASTAGE' OR mv.item_id <> NEW.item_id OR mv.location_id <> h.location_id OR mv.quantity_delta <> -NEW.quantity_base THEN
      RAISE EXCEPTION 'A wastage line names its own WASTAGE movement (item, location, quantity)';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER wastage_line_validate BEFORE INSERT ON wastage_line FOR EACH ROW EXECUTE FUNCTION inventory_validate_wastage_line();
CREATE TRIGGER wastage_line_no_change BEFORE UPDATE OR DELETE ON wastage_line FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE FUNCTION inventory_check_wastage_line_approved() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT status FROM wastage_entry WHERE id = NEW.wastage_id) <> 'APPROVED' THEN
    RAISE EXCEPTION 'Wastage line % belongs to an entry that was not approved in the same transaction', NEW.id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER wastage_line_approved AFTER INSERT ON wastage_line DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION inventory_check_wastage_line_approved();

-- 5. Only a pending entry is decided (once); live_version may only grow, alone, in any status.
CREATE FUNCTION inventory_guard_wastage_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE dec_cols text[] := ARRAY['status', 'decided_by', 'decided_role', 'decided_at', 'decision_note', 'decide_key', 'decide_hash',
                                 'recipe_version_id', 'total_cost', 'unpriced_lines', 'live_version'];
  v record; agg record; bad integer;
BEGIN
  IF (to_jsonb(NEW) - 'live_version') = (to_jsonb(OLD) - 'live_version') THEN
    IF NEW.live_version < OLD.live_version THEN RAISE EXCEPTION 'live_version only grows'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'PENDING' THEN RAISE EXCEPTION 'WASTAGE_NOT_PENDING: this wastage was already decided'; END IF;
  IF (to_jsonb(NEW) - dec_cols) <> (to_jsonb(OLD) - dec_cols) THEN RAISE EXCEPTION 'WASTAGE_FIXED: only the decision changes an entry'; END IF;
  IF NEW.status NOT IN ('APPROVED', 'REJECTED') OR NEW.decided_by IS NULL THEN RAISE EXCEPTION 'A decision approves or rejects, by a user'; END IF;
  NEW.decided_role := inventory_actor_role(NEW.decided_by, NEW.branch_id);
  IF NEW.decided_role NOT IN ('OWNER', 'MANAGER') THEN
    RAISE EXCEPTION 'WASTAGE_DECIDER_NOT_MANAGER: only an Owner or Manager approves or rejects wastage (PKQ-111)';
  END IF;
  NEW.decided_at := clock_timestamp(); NEW.total_cost := NULL; NEW.unpriced_lines := NULL;
  IF NEW.status = 'REJECTED' THEN
    IF EXISTS (SELECT 1 FROM wastage_line WHERE wastage_id = NEW.id) THEN RAISE EXCEPTION 'A rejected wastage has no lines'; END IF;
    NEW.recipe_version_id := NULL;
    RETURN NEW;
  END IF;
  IF NEW.kind = 'FOOD' THEN
    SELECT v2.status, r.target_id INTO v FROM menu_recipe_version v2 JOIN menu_recipe r ON r.id = v2.recipe_id WHERE v2.id = NEW.recipe_version_id FOR SHARE OF v2;
    IF v.status IS DISTINCT FROM 'ACTIVE' OR v.target_id IS DISTINCT FROM NEW.menu_item_size_id THEN
      RAISE EXCEPTION 'WASTAGE_RECIPE_NOT_IN_FORCE: food wastage is approved by the size''s recipe in force';
    END IF;
    -- Lines = recipe lines that fit the order type (5.1 rule, as at Ready) x plates, summed per item.
    SELECT count(*) INTO bad FROM (
      SELECT item_id, round(sum(quantity_base) * NEW.quantity, 6) AS q FROM menu_recipe_line
       WHERE version_id = NEW.recipe_version_id AND (order_types IS NULL OR NEW.order_type = ANY (order_types)) GROUP BY item_id) e
      FULL JOIN (SELECT item_id, quantity_base AS q FROM wastage_line WHERE wastage_id = NEW.id) w ON w.item_id = e.item_id
     WHERE e.q IS DISTINCT FROM w.q;
    IF bad > 0 THEN RAISE EXCEPTION 'WASTAGE_LINES_MISMATCH: food wastage lines are its recipe lines for the order type times the quantity'; END IF;
  ELSE
    NEW.recipe_version_id := NULL;
    IF (SELECT count(*) FROM wastage_line WHERE wastage_id = NEW.id AND item_id = NEW.item_id AND quantity_base = NEW.quantity_base) <> 1
       OR (SELECT count(*) FROM wastage_line WHERE wastage_id = NEW.id) <> 1 THEN
      RAISE EXCEPTION 'WASTAGE_LINES_MISMATCH: a raw / WIP wastage has exactly its own item and quantity as one line';
    END IF;
  END IF;
  SELECT count(*) AS n, COALESCE(sum(cost), 0) AS total, count(*) FILTER (WHERE rate IS NULL) AS unpriced INTO agg FROM wastage_line WHERE wastage_id = NEW.id;
  IF agg.n = 0 THEN RAISE EXCEPTION 'WASTAGE_NO_RECIPE: nothing to reduce (no recipe line fits this order type)'; END IF;
  NEW.unpriced_lines := agg.unpriced;
  IF agg.unpriced = 0 THEN NEW.total_cost := agg.total; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER wastage_entry_update BEFORE UPDATE ON wastage_entry FOR EACH ROW EXECUTE FUNCTION inventory_guard_wastage_update();
CREATE TRIGGER wastage_entry_no_delete BEFORE DELETE ON wastage_entry FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();

-- 6. Every WASTAGE movement is named by a wastage line and has its stock audit row (as SALE).
--    SECURITY DEFINER because the runtime role may never read audit tables; the POS-6 precedent
--    (inventory_check_sale_movement_linked): owned by the migration owner, search_path fixed to this
--    schema, then pg_temp (the schema a deployment migrates into, not always public), no EXECUTE for PUBLIC.
CREATE FUNCTION inventory_check_wastage_movement_linked() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM wastage_line WHERE stock_movement_id = NEW.id) THEN RAISE EXCEPTION 'WASTAGE movement % is not linked to a wastage line', NEW.id; END IF;
  IF NOT EXISTS (SELECT 1 FROM stock_movement_audit WHERE stock_movement_id = NEW.id) THEN RAISE EXCEPTION 'WASTAGE movement % has no audit row', NEW.id; END IF;
  RETURN NULL;
END $$;
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION inventory_check_wastage_movement_linked() SET search_path = %I, pg_temp', current_schema());
END $$;
REVOKE ALL ON FUNCTION inventory_check_wastage_movement_linked() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER stock_movement_wastage_linked AFTER INSERT ON stock_movement DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW.movement_type = 'WASTAGE') EXECUTE FUNCTION inventory_check_wastage_movement_linked();

-- 7. Audit (append-only): RECORD by the recorder, APPROVE / REJECT by the decider; role stamped.
CREATE TABLE wastage_audit (
  id uuid PRIMARY KEY, branch_id text NOT NULL, wastage_id uuid NOT NULL REFERENCES wastage_entry(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('RECORD', 'APPROVE', 'REJECT')), actor_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  actor_role text NOT NULL CONSTRAINT wastage_audit_actor_role_not_station CHECK (actor_role <> 'STATION'), session_id uuid,
  after_data jsonb NOT NULL CHECK (jsonb_typeof(after_data) = 'object'), occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT wastage_audit_one_per_action UNIQUE (wastage_id, action));
CREATE FUNCTION inventory_stamp_wastage_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h record;
BEGIN
  SELECT branch_id, status, recorded_by, decided_by INTO h FROM wastage_entry WHERE id = NEW.wastage_id;
  IF h.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'A wastage audit row belongs to an entry of its branch'; END IF;
  IF (NEW.action = 'RECORD' AND NEW.actor_id IS DISTINCT FROM h.recorded_by)
     OR (NEW.action = 'APPROVE' AND (h.status <> 'APPROVED' OR NEW.actor_id IS DISTINCT FROM h.decided_by))
     OR (NEW.action = 'REJECT' AND (h.status <> 'REJECTED' OR NEW.actor_id IS DISTINCT FROM h.decided_by)) THEN
    RAISE EXCEPTION 'A wastage audit row names the user and state of its action';
  END IF;
  NEW.actor_role := inventory_actor_role(NEW.actor_id, NEW.branch_id); NEW.occurred_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER wastage_audit_stamp BEFORE INSERT ON wastage_audit FOR EACH ROW EXECUTE FUNCTION inventory_stamp_wastage_audit();
CREATE TRIGGER wastage_audit_immutable BEFORE UPDATE OR DELETE ON wastage_audit FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();

-- 8. Live type WASTAGE (view wastage.view) and notification entity type WASTAGE, relative to the current lists.
SELECT pg_temp.wst55_set_values('data_change', 'data_change_entity_type_check', 'entity_type', ARRAY['WASTAGE'], ARRAY[]::text[]);
ALTER TABLE data_change ADD CONSTRAINT data_change_wastage_permission CHECK (entity_type <> 'WASTAGE' OR view_permission = 'wastage.view');
SELECT pg_temp.wst55_set_values('outbox_event', 'outbox_event_entity_type_check', 'entity_type', ARRAY['WASTAGE'], ARRAY[]::text[]);
SELECT pg_temp.wst55_set_values('notification', 'notification_entity_type_check', 'entity_type', ARRAY['WASTAGE'], ARRAY[]::text[]);
SELECT pg_temp.wst55_set_values('notification_action', 'notification_action_entity_type_check', 'entity_type', ARRAY['WASTAGE'], ARRAY[]::text[]);

-- 9. POS read contract (new, POS-owned object): spares a Manager closed as WASTED (POS-5), read-only "Spare (cancel)" rows.
CREATE VIEW pos_spare_wastage_read AS
SELECT sp.id, sp.branch_id, sp.closed_at AS wasted_at, sp.closed_by, sp.close_reason, sp.menu_item_size_id,
       (sp.quantity - COALESCE((SELECT sum(u.quantity) FROM pos_spare_use u WHERE u.spare_id = sp.id), 0))::integer AS wasted_quantity,
       d.stock_location_id AS location_id, d.name AS department_name, o.order_number
FROM pos_spare sp JOIN pos_department d ON d.id = sp.department_id
JOIN pos_cancellation_line cl ON cl.id = sp.cancellation_line_id JOIN pos_cancellation c ON c.id = cl.cancellation_id
JOIN pos_order o ON o.id = c.order_id
WHERE sp.status = 'WASTED';

-- 10. Permissions (PKQ-111). Manager gets every new grantable code (ADR-0015); Kitchen and Store Keeper write.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'wastage.view'), ('MANAGER', 'wastage.record'), ('MANAGER', 'wastage.approve'),
  ('KITCHEN', 'wastage.view'), ('KITCHEN', 'wastage.record'), ('STORE_KEEPER', 'wastage.view'), ('STORE_KEEPER', 'wastage.record')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
CREATE OR REPLACE FUNCTION pg_temp.wst55_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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
-- Refuses (and changes nothing) once any wastage history exists: an entry, a WASTAGE movement, a WASTAGE live /
-- outbox / notification row, or a per-user override of the three codes (wastage history is never deleted).
-- Otherwise removes, in reverse order, every object and value 5.5 added; the shape CHECK and the ledger trigger
-- function get their earlier text back (each refused unless 5.5's phrase is there exactly once).
LOCK TABLE wastage_entry, wastage_line, wastage_audit, stock_movement, data_change, outbox_event, notification, notification_action,
  user_permission_override IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM wastage_entry) OR EXISTS (SELECT 1 FROM stock_movement WHERE movement_type = 'WASTAGE')
     OR EXISTS (SELECT 1 FROM data_change WHERE entity_type = 'WASTAGE') OR EXISTS (SELECT 1 FROM outbox_event WHERE entity_type = 'WASTAGE')
     OR EXISTS (SELECT 1 FROM notification WHERE entity_type = 'WASTAGE') OR EXISTS (SELECT 1 FROM notification_action WHERE entity_type = 'WASTAGE')
     OR EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('wastage.view', 'wastage.record', 'wastage.approve')) THEN
    RAISE EXCEPTION 'Rollback of slice 5.5 refused: wastage history (entries, movements, live / notification rows or permission overrides) is never deleted';
  END IF;
END $$;
-- The seeds, and any later grant of the three codes to a role (they would name codes that no longer exist; RCP-1 Down precedent).
DELETE FROM role_permission WHERE permission_code IN ('wastage.view', 'wastage.record', 'wastage.approve');
DROP VIEW pos_spare_wastage_read;
SELECT pg_temp.wst55_set_values('notification_action', 'notification_action_entity_type_check', 'entity_type', ARRAY[]::text[], ARRAY['WASTAGE']);
SELECT pg_temp.wst55_set_values('notification', 'notification_entity_type_check', 'entity_type', ARRAY[]::text[], ARRAY['WASTAGE']);
SELECT pg_temp.wst55_set_values('outbox_event', 'outbox_event_entity_type_check', 'entity_type', ARRAY[]::text[], ARRAY['WASTAGE']);
ALTER TABLE data_change DROP CONSTRAINT data_change_wastage_permission;
SELECT pg_temp.wst55_set_values('data_change', 'data_change_entity_type_check', 'entity_type', ARRAY[]::text[], ARRAY['WASTAGE']);
DROP TRIGGER stock_movement_wastage_linked ON stock_movement;
DROP TABLE wastage_audit;
DROP TABLE wastage_line;
DROP TABLE wastage_entry;
DROP FUNCTION inventory_stamp_wastage_audit();
DROP FUNCTION inventory_check_wastage_movement_linked();
DROP FUNCTION inventory_guard_wastage_update();
DROP FUNCTION inventory_check_wastage_line_approved();
DROP FUNCTION inventory_validate_wastage_line();
DROP FUNCTION inventory_validate_wastage();
DROP SEQUENCE wastage_no_seq;
DO $$ DECLARE src text := pg_get_functiondef('inventory_validate_stock_movement'::regproc);
  old_phrase text := 'NOT IN (''TRANSFER_OUT'', ''TRANSFER_EXCESS_OUT'', ''SALE'', ''WASTAGE''';
  new_phrase text := 'NOT IN (''TRANSFER_OUT'', ''TRANSFER_EXCESS_OUT'', ''SALE''';
BEGIN
  IF (length(src) - length(replace(src, old_phrase, ''))) / length(old_phrase) <> 1 THEN
    RAISE EXCEPTION 'inventory_validate_stock_movement is not the expected definition; merge by hand';
  END IF;
  EXECUTE replace(src, old_phrase, new_phrase);
END $$;
DO $$ DECLARE def text := pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'stock_movement_check' AND conrelid = 'stock_movement'::regclass));
  old_phrase text := '''SALE''::text, ''WASTAGE''::text'; new_phrase text := '''SALE''::text';
BEGIN
  IF def IS NULL OR (length(def) - length(replace(def, old_phrase, ''))) / length(old_phrase) <> 1 THEN
    RAISE EXCEPTION 'stock_movement_check is not the expected shape; merge by hand';
  END IF;
  EXECUTE 'ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_check, ADD CONSTRAINT stock_movement_check ' || replace(def, old_phrase, new_phrase);
END $$;
SELECT pg_temp.wst55_set_values('stock_movement', 'stock_movement_movement_type_check', 'movement_type', ARRAY[]::text[], ARRAY['WASTAGE']);
