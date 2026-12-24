-- Up Migration
-- Mahir parity slice 4.6, stock adjustment: reason list, adjustment document (ADJ-000001 per branch), write for
-- approval, lists; docs/engineering/mahir-4.6-adjustment-contract.md. Owner answers PKQ-190 (13 starting reasons),
-- PKQ-191 (the Owner adds / closes reasons; an old entry never changes its reason), PKQ-192 (Store Keeper and
-- Kitchen write, an Owner or Manager approves, then stock changes), PKQ-193 (no import).
-- Additive: six tables (reasons and their audit, document, lines, decision, posting), all insert-only except the
-- reason list; the triggers that repeat every rule; one deferred trigger on stock_movement; the counter kind and
-- the notification entity type STOCK_ADJUSTMENT (lists widened relative, so 0420 / 0430 may run before or after);
-- one permission code. No new ledger movement type. Not changed: stock_movement, its CHECKs,
-- inventory_validate_stock_movement (an ADJUSTMENT still may not end below zero and still needs earlier stock
-- history of the item at the location: ADR-0018 D-01), the stock count's reserved reason "Stock count CNT-", the
-- average cost (4.1 D-2: only a receipt changes it). No existing row changes: ADJUSTMENT rows written before this
-- migration stay valid with their free text.

-- 0. Helper (POS-6's pos6_set_values of 202612210010 section 0, verbatim, renamed).
CREATE OR REPLACE FUNCTION pg_temp.adj46_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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

-- 1. Document number ADJ-000001 per branch (the shared counter, as SP-); notification entity type.
SELECT pg_temp.adj46_set_values('inventory_doc_counter', 'inventory_doc_counter_doc_kind_check', 'doc_kind', ARRAY['STOCK_ADJUSTMENT'], ARRAY[]::text[]);
SELECT pg_temp.adj46_set_values('outbox_event', 'outbox_event_entity_type_check', 'entity_type', ARRAY['STOCK_ADJUSTMENT'], ARRAY[]::text[]);
SELECT pg_temp.adj46_set_values('notification', 'notification_entity_type_check', 'entity_type', ARRAY['STOCK_ADJUSTMENT'], ARRAY[]::text[]);
SELECT pg_temp.adj46_set_values('notification_action', 'notification_action_entity_type_check', 'entity_type', ARRAY['STOCK_ADJUSTMENT'], ARRAY[]::text[]);

-- 2. Reasons (PKQ-190 / PKQ-191). Per branch. A seeded row has a seed_code and no creator; every other row is
--    written by an Owner. name, direction and note_required change only before the first line uses the reason;
--    close / open (active) and sort_order any time. Never deleted. Stamped (no grant): seed_code, created_at, updated_at.
CREATE TABLE stock_adjustment_reason (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  seed_code text CHECK (seed_code ~ '^[A-Z_]{2,40}$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60 AND name = btrim(name) AND name !~ '[[:cntrl:]]'),
  direction text NOT NULL CHECK (direction IN ('DOWN', 'UP', 'BOTH')),
  note_required boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 100 CHECK (sort_order BETWEEN 0 AND 100000),
  active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- The ledger text of a line starts with the reason's name; "Stock count CNT-" stays reserved for the stock count.
  CONSTRAINT stock_adjustment_reason_not_count CHECK (name !~* '^\s*stock count cnt-'),
  CONSTRAINT stock_adjustment_reason_origin CHECK ((seed_code IS NULL) = (created_by IS NOT NULL)),
  CONSTRAINT stock_adjustment_reason_seed_unique UNIQUE (branch_id, seed_code),
  CONSTRAINT stock_adjustment_reason_id_branch UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX stock_adjustment_reason_name_unique ON stock_adjustment_reason (branch_id, lower(name));

CREATE TABLE stock_adjustment_reason_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id text NOT NULL,
  reason_id uuid NOT NULL REFERENCES stock_adjustment_reason (id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('SEED', 'CREATE', 'UPDATE')),
  actor_id uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  actor_role text,
  before_data jsonb,
  after_data jsonb NOT NULL CHECK (jsonb_typeof(after_data) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT stock_adjustment_reason_audit_actor CHECK ((action = 'SEED') = (actor_id IS NULL) AND (actor_id IS NULL) = (actor_role IS NULL)),
  CONSTRAINT stock_adjustment_reason_audit_before CHECK ((action = 'UPDATE') = (before_data IS NOT NULL))
);
CREATE INDEX stock_adjustment_reason_audit_reason_idx ON stock_adjustment_reason_audit (reason_id, occurred_at);
CREATE TRIGGER stock_adjustment_reason_audit_immutable BEFORE UPDATE OR DELETE ON stock_adjustment_reason_audit
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_adjustment_reason_audit_no_truncate BEFORE TRUNCATE ON stock_adjustment_reason_audit
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

CREATE FUNCTION inventory_guard_adjustment_reason() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := clock_timestamp(); NEW.updated_at := NEW.created_at; NEW.updated_by := NEW.created_by;
    IF NEW.seed_code IS NULL AND inventory_actor_role(NEW.created_by, NEW.branch_id) <> 'OWNER' THEN
      RAISE EXCEPTION 'ADJUSTMENT_REASON_OWNER_ONLY: only an Owner adds an adjustment reason (PKQ-191)';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.seed_code IS DISTINCT FROM OLD.seed_code
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'The id, branch, seed code and creation of an adjustment reason are immutable';
  END IF;
  IF NEW.updated_by IS NULL OR inventory_actor_role(NEW.updated_by, NEW.branch_id) <> 'OWNER' THEN
    RAISE EXCEPTION 'ADJUSTMENT_REASON_OWNER_ONLY: only an Owner changes an adjustment reason (PKQ-191)';
  END IF;
  IF NEW.name IS DISTINCT FROM OLD.name OR NEW.direction IS DISTINCT FROM OLD.direction OR NEW.note_required IS DISTINCT FROM OLD.note_required THEN
    -- A line locks its reason FOR SHARE, so a first use in flight is waited for.
    IF EXISTS (SELECT 1 FROM stock_adjustment_line WHERE reason_id = OLD.id) THEN
      RAISE EXCEPTION 'ADJUSTMENT_REASON_IN_USE: a reason that an adjustment already uses keeps its name, direction and note rule (close it and add a new one)';
    END IF;
    IF OLD.seed_code = 'OTHER' AND (NEW.direction <> 'BOTH' OR NOT NEW.note_required) THEN
      RAISE EXCEPTION 'ADJUSTMENT_REASON_OTHER_FIXED: "Doosri wajah" stays for both directions with a note';
    END IF;
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER stock_adjustment_reason_guard BEFORE INSERT OR UPDATE ON stock_adjustment_reason
FOR EACH ROW EXECUTE FUNCTION inventory_guard_adjustment_reason();
CREATE TRIGGER stock_adjustment_reason_no_delete BEFORE DELETE ON stock_adjustment_reason
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_adjustment_reason_no_truncate BEFORE TRUNCATE ON stock_adjustment_reason
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- The audit row is written by the database in the same statement (4.4b precedent: no runtime grant, cannot be skipped).
CREATE FUNCTION inventory_write_adjustment_reason_audit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE actor uuid := CASE WHEN TG_OP = 'INSERT' THEN NEW.created_by ELSE NEW.updated_by END;
BEGIN
  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) - 'updated_at' = to_jsonb(OLD) - 'updated_at' THEN RETURN NULL; END IF;
  INSERT INTO stock_adjustment_reason_audit (branch_id, reason_id, action, actor_id, actor_role, before_data, after_data)
  VALUES (NEW.branch_id, NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN 'UPDATE' WHEN actor IS NULL THEN 'SEED' ELSE 'CREATE' END, actor,
          (SELECT role FROM app_user WHERE id = actor), CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) END, to_jsonb(NEW));
  RETURN NULL;
END $$;
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION inventory_write_adjustment_reason_audit() SET search_path = %I, pg_temp', current_schema());
END $$;
REVOKE ALL ON FUNCTION inventory_write_adjustment_reason_audit() FROM PUBLIC;
CREATE TRIGGER stock_adjustment_reason_audit_write AFTER INSERT OR UPDATE ON stock_adjustment_reason
FOR EACH ROW EXECUTE FUNCTION inventory_write_adjustment_reason_audit();

-- The 13 starting reasons of a branch (PKQ-190). Idempotent; called here for every branch that has users and by the
-- service before a branch's first read (the pos_payment_method precedent). SECURITY DEFINER because the runtime
-- role may not write seed_code; it writes nothing but these fixed rows.
CREATE FUNCTION inventory_seed_adjustment_reasons(p_branch_id text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  IF p_branch_id IS NULL OR length(btrim(p_branch_id)) = 0 THEN RAISE EXCEPTION 'A branch is required'; END IF;
  -- One seeding per branch at a time (two first reads together would otherwise both insert).
  PERFORM pg_advisory_xact_lock(hashtextextended('adjustment-reason-seed:' || p_branch_id, 0));
  IF EXISTS (SELECT 1 FROM stock_adjustment_reason WHERE branch_id = p_branch_id AND seed_code IS NOT NULL) THEN RETURN; END IF;
  INSERT INTO stock_adjustment_reason (id, branch_id, seed_code, name, direction, note_required, sort_order)
  SELECT gen_random_uuid(), p_branch_id, s.code, s.name, s.direction, s.code = 'OTHER', s.ord * 10
  FROM (VALUES
    (1, 'COUNT_SHORT', 'Ginti mein kam nikla', 'DOWN'), (2, 'LOST_THEFT', 'Gum ho gaya / chori', 'DOWN'),
    (3, 'STAFF_MEAL', 'Staff ka khana', 'DOWN'), (4, 'FREE_SAMPLE', 'Muft diya / sample / taste', 'DOWN'),
    (5, 'OWNER_USE', 'Owner ka istemal', 'DOWN'), (6, 'NON_RECIPE_USE', 'Recipe ke bagair istemal', 'DOWN'),
    (7, 'ENTRY_FIX_DOWN', 'Ghalat entry ki durusti (kam)', 'DOWN'), (8, 'COUNT_OVER', 'Ginti mein zyada nikla', 'UP'),
    (9, 'OLD_STOCK_FOUND', 'Purana maal mil gaya', 'UP'), (10, 'SUPPLIER_FREE', 'Supplier ne muft diya', 'UP'),
    (11, 'RETURNED', 'Wapas aaya', 'UP'), (12, 'ENTRY_FIX_UP', 'Ghalat entry ki durusti (zyada)', 'UP'),
    (13, 'OTHER', 'Doosri wajah', 'BOTH')) AS s(ord, code, name, direction)
  ON CONFLICT DO NOTHING;
END $$;
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION inventory_seed_adjustment_reasons(text) SET search_path = %I, pg_temp', current_schema());
END $$;
REVOKE ALL ON FUNCTION inventory_seed_adjustment_reasons(text) FROM PUBLIC;
SELECT inventory_seed_adjustment_reasons(b.branch_id) FROM (SELECT DISTINCT branch_id FROM app_user) b;

-- 3. The document (header). Insert-only. Stamped (no grant): adjustment_number, created_role, created_at, business_date.
--    Its state is read from stock_adjustment_decision: none = waiting, APPROVED = counts in stock, REJECTED.
CREATE TABLE stock_adjustment (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  adjustment_number bigint NOT NULL CHECK (adjustment_number > 0),
  location_id uuid NOT NULL REFERENCES stock_location (id) ON DELETE RESTRICT,
  line_count smallint NOT NULL CHECK (line_count BETWEEN 1 AND 100),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_role text NOT NULL,
  session_id uuid,
  request_key text CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL,
  business_date date NOT NULL,
  CONSTRAINT stock_adjustment_number_unique UNIQUE (branch_id, adjustment_number),
  CONSTRAINT stock_adjustment_request_unique UNIQUE (branch_id, created_by, request_key),
  CONSTRAINT stock_adjustment_request_pair CHECK ((request_key IS NULL) = (request_hash IS NULL)),
  CONSTRAINT stock_adjustment_id_branch UNIQUE (id, branch_id)
);
CREATE INDEX stock_adjustment_list_idx ON stock_adjustment (branch_id, created_at DESC, id DESC);
CREATE INDEX stock_adjustment_location_idx ON stock_adjustment (location_id, created_at DESC);

CREATE FUNCTION inventory_validate_stock_adjustment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE loc record; main_kitchen uuid;
BEGIN
  IF NEW.adjustment_number IS NOT NULL THEN RAISE EXCEPTION 'The adjustment number is system generated'; END IF;
  NEW.created_role := inventory_actor_role(NEW.created_by, NEW.branch_id);
  IF NEW.session_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM user_session WHERE id = NEW.session_id AND user_id = NEW.created_by) THEN
    RAISE EXCEPTION 'ACTOR_INVALID: the session is not the writer''s';
  END IF;
  SELECT branch_id, location_type, parent_id, active INTO loc FROM stock_location WHERE id = NEW.location_id FOR SHARE;
  IF loc.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'A stock adjustment names a location of its branch'; END IF;
  IF NOT loc.active THEN RAISE EXCEPTION 'LOCATION_INACTIVE: a stock adjustment is written at an active location'; END IF;
  -- PKQ-192: a Kitchen login only at its own kitchen and that kitchen's freezers; a Store Keeper only at a store
  -- (a location that is not a kitchen or a kitchen's freezer).
  IF NEW.created_role = 'KITCHEN' THEN
    SELECT kitchen_location_id INTO main_kitchen FROM app_user WHERE id = NEW.created_by;
    IF main_kitchen IS NULL OR NOT (NEW.location_id = main_kitchen OR (loc.location_type = 'FREEZER' AND loc.parent_id = main_kitchen)) THEN
      RAISE EXCEPTION 'ADJUSTMENT_NOT_YOUR_KITCHEN: a Kitchen login writes an adjustment only at its own kitchen and its freezers';
    END IF;
  ELSIF NEW.created_role = 'STORE_KEEPER' AND inventory_kitchen_of(NEW.location_id) IS NOT NULL THEN
    RAISE EXCEPTION 'ADJUSTMENT_NOT_A_STORE: a Store Keeper writes an adjustment only at a store location';
  END IF;
  INSERT INTO inventory_doc_counter AS c (branch_id, doc_kind, last_number) VALUES (NEW.branch_id, 'STOCK_ADJUSTMENT', 1)
  ON CONFLICT (branch_id, doc_kind) DO UPDATE SET last_number = c.last_number + 1
  RETURNING c.last_number INTO NEW.adjustment_number;
  NEW.created_at := clock_timestamp(); NEW.business_date := (now() AT TIME ZONE 'Asia/Karachi')::date;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_adjustment_validate BEFORE INSERT ON stock_adjustment FOR EACH ROW EXECUTE FUNCTION inventory_validate_stock_adjustment();
CREATE TRIGGER stock_adjustment_no_change BEFORE UPDATE OR DELETE ON stock_adjustment FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_adjustment_no_truncate BEFORE TRUNCATE ON stock_adjustment FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 4. Lines, written with the header in one transaction. Insert-only. Stamped (no grant): conversion_factor,
--    quantity_base, base_uom_id. The same item may appear on several lines (two reasons for one item).
CREATE TABLE stock_adjustment_line (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  adjustment_id uuid NOT NULL,
  line_no smallint NOT NULL CHECK (line_no BETWEEN 1 AND 100),
  item_id uuid NOT NULL REFERENCES item_master (id) ON DELETE RESTRICT,
  pack_variant_id uuid REFERENCES pack_variant (id) ON DELETE RESTRICT,
  direction text NOT NULL CHECK (direction IN ('DOWN', 'UP')),
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0 AND quantity <= 100000),
  conversion_factor numeric(18,6) NOT NULL CHECK (conversion_factor > 0),
  quantity_base numeric(18,6) NOT NULL CHECK (quantity_base > 0),
  base_uom_id uuid NOT NULL REFERENCES uom_master (id) ON DELETE RESTRICT,
  reason_id uuid NOT NULL,
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 500 AND note = btrim(note) AND note !~ '[[:cntrl:]]')),
  CONSTRAINT stock_adjustment_line_no UNIQUE (adjustment_id, line_no),
  CONSTRAINT stock_adjustment_line_header FOREIGN KEY (adjustment_id, branch_id) REFERENCES stock_adjustment (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT stock_adjustment_line_reason FOREIGN KEY (reason_id, branch_id) REFERENCES stock_adjustment_reason (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX stock_adjustment_line_item_idx ON stock_adjustment_line (branch_id, item_id);
CREATE INDEX stock_adjustment_line_reason_idx ON stock_adjustment_line (reason_id);

CREATE FUNCTION inventory_validate_stock_adjustment_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h record; it record; pv record; rs record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('stock-adjustment:' || NEW.adjustment_id::text, 0));
  SELECT branch_id, line_count INTO h FROM stock_adjustment WHERE id = NEW.adjustment_id;
  IF h.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'An adjustment line belongs to a document of its branch'; END IF;
  -- A committed document always holds exactly line_count lines (deferred check below), so nothing is added later.
  IF NEW.line_no > h.line_count OR (SELECT count(*) FROM stock_adjustment_line WHERE adjustment_id = NEW.adjustment_id) >= h.line_count
     OR EXISTS (SELECT 1 FROM stock_adjustment_decision WHERE adjustment_id = NEW.adjustment_id) THEN
    RAISE EXCEPTION 'ADJUSTMENT_FIXED: the lines of a stock adjustment are written once, with it';
  END IF;
  SELECT branch_id, active, base_uom_id INTO it FROM item_master WHERE id = NEW.item_id FOR SHARE;
  IF it.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'An adjustment line names an item of its branch'; END IF;
  IF NOT it.active THEN RAISE EXCEPTION 'ITEM_INACTIVE: stock is adjusted for an active item'; END IF;
  NEW.conversion_factor := 1;
  IF NEW.pack_variant_id IS NOT NULL THEN
    SELECT item_id, active, conversion_factor INTO pv FROM pack_variant WHERE id = NEW.pack_variant_id FOR SHARE;
    IF pv.item_id IS DISTINCT FROM NEW.item_id OR NOT pv.active THEN RAISE EXCEPTION 'ADJUSTMENT_PACK_INVALID: the pack is not an active pack of this item'; END IF;
    NEW.conversion_factor := pv.conversion_factor;
  END IF;
  NEW.quantity_base := round(NEW.quantity * NEW.conversion_factor, 6); NEW.base_uom_id := it.base_uom_id;
  IF NEW.quantity_base <= 0 THEN RAISE EXCEPTION 'ADJUSTMENT_QUANTITY_TOO_SMALL: the quantity is zero in the base unit'; END IF;
  SELECT branch_id, active, direction, note_required INTO rs FROM stock_adjustment_reason WHERE id = NEW.reason_id FOR SHARE;
  IF rs.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'An adjustment line names a reason of its branch'; END IF;
  IF NOT rs.active THEN RAISE EXCEPTION 'ADJUSTMENT_REASON_CLOSED: this reason is closed for new adjustments'; END IF;
  IF rs.direction NOT IN (NEW.direction, 'BOTH') THEN RAISE EXCEPTION 'ADJUSTMENT_REASON_DIRECTION: this reason is not for this direction'; END IF;
  IF rs.note_required AND NEW.note IS NULL THEN RAISE EXCEPTION 'ADJUSTMENT_NOTE_REQUIRED: this reason needs a note'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_adjustment_line_validate BEFORE INSERT ON stock_adjustment_line FOR EACH ROW EXECUTE FUNCTION inventory_validate_stock_adjustment_line();
CREATE TRIGGER stock_adjustment_line_no_change BEFORE UPDATE OR DELETE ON stock_adjustment_line FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_adjustment_line_no_truncate BEFORE TRUNCATE ON stock_adjustment_line FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

CREATE FUNCTION inventory_check_stock_adjustment_complete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT count(*) FROM stock_adjustment_line WHERE adjustment_id = NEW.id) <> NEW.line_count THEN
    RAISE EXCEPTION 'Stock adjustment % does not hold its % lines', NEW.id, NEW.line_count;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER stock_adjustment_complete AFTER INSERT ON stock_adjustment DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION inventory_check_stock_adjustment_complete();

-- 5. The decision (one per document, final). Insert-only. An Owner or Manager; the writer's own decision in the
--    writer's transaction is "counts at once". Stamped (no grant): decided_role, decided_at.
CREATE TABLE stock_adjustment_decision (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  adjustment_id uuid NOT NULL UNIQUE,
  decision text NOT NULL CHECK (decision IN ('APPROVED', 'REJECTED')),
  reason text CHECK (reason IS NULL OR (char_length(reason) BETWEEN 3 AND 200 AND reason = btrim(reason) AND reason !~ '[[:cntrl:]]')),
  decided_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  decided_role text NOT NULL CONSTRAINT stock_adjustment_decision_owner_manager CHECK (decided_role IN ('OWNER', 'MANAGER')),
  session_id uuid,
  request_key text CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  decided_at timestamptz NOT NULL,
  CONSTRAINT stock_adjustment_decision_header FOREIGN KEY (adjustment_id, branch_id) REFERENCES stock_adjustment (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT stock_adjustment_decision_request_unique UNIQUE (branch_id, decided_by, request_key),
  CONSTRAINT stock_adjustment_decision_request_pair CHECK ((request_key IS NULL) = (request_hash IS NULL)),
  CONSTRAINT stock_adjustment_decision_reason CHECK ((decision = 'REJECTED') = (reason IS NOT NULL))
);
CREATE INDEX stock_adjustment_decision_list_idx ON stock_adjustment_decision (branch_id, decision, decided_at DESC);

CREATE FUNCTION inventory_validate_stock_adjustment_decision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h record;
BEGIN
  -- One lock per document (the API takes the same one first) orders parallel approve / reject: the second one
  -- waits, then finds the first decision. An advisory lock, because the runtime role holds no UPDATE on the header.
  PERFORM pg_advisory_xact_lock(hashtextextended('stock-adjustment:' || NEW.adjustment_id::text, 0));
  SELECT branch_id, location_id INTO h FROM stock_adjustment WHERE id = NEW.adjustment_id;
  IF h.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'A decision belongs to a stock adjustment of its branch'; END IF;
  IF EXISTS (SELECT 1 FROM stock_adjustment_decision WHERE adjustment_id = NEW.adjustment_id) THEN
    RAISE EXCEPTION 'ADJUSTMENT_ALREADY_DECIDED: this stock adjustment was already approved or rejected';
  END IF;
  NEW.decided_role := inventory_actor_role(NEW.decided_by, NEW.branch_id);
  IF NEW.decided_role NOT IN ('OWNER', 'MANAGER') THEN
    RAISE EXCEPTION 'ADJUSTMENT_DECIDER_NOT_MANAGER: only an Owner or Manager makes a stock adjustment count, or rejects it (PKQ-192)';
  END IF;
  IF NEW.session_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM user_session WHERE id = NEW.session_id AND user_id = NEW.decided_by) THEN
    RAISE EXCEPTION 'ACTOR_INVALID: the session is not the decider''s';
  END IF;
  NEW.decided_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER stock_adjustment_decision_validate BEFORE INSERT ON stock_adjustment_decision FOR EACH ROW EXECUTE FUNCTION inventory_validate_stock_adjustment_decision();
CREATE TRIGGER stock_adjustment_decision_no_change BEFORE UPDATE OR DELETE ON stock_adjustment_decision FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_adjustment_decision_no_truncate BEFORE TRUNCATE ON stock_adjustment_decision FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 6. The posting of one line: its ledger ADJUSTMENT row, written by the approval before the decision row.
--    Insert-only. Stamped (no grant): branch_id, adjustment_id, unit_cost, cost_source, value, balance_after.
--    Value = quantity x the item's unit cost at posting (average cost, else default price: 4.1 D-13); the average
--    cost itself is not changed by an adjustment (4.1 D-2), exactly as before this slice.
CREATE TABLE stock_adjustment_posting (
  line_id uuid PRIMARY KEY REFERENCES stock_adjustment_line (id) ON DELETE RESTRICT,
  branch_id text NOT NULL,
  adjustment_id uuid NOT NULL REFERENCES stock_adjustment (id) ON DELETE RESTRICT,
  stock_movement_id uuid NOT NULL UNIQUE REFERENCES stock_movement (id) ON DELETE RESTRICT,
  unit_cost numeric(18,6) CHECK (unit_cost >= 0),
  cost_source text CHECK (cost_source IN ('AVERAGE', 'DEFAULT')),
  value numeric(14,2),
  balance_after numeric(18,6) NOT NULL,
  CONSTRAINT stock_adjustment_posting_cost CHECK ((unit_cost IS NULL) = (cost_source IS NULL) AND (unit_cost IS NULL) = (value IS NULL))
);
CREATE INDEX stock_adjustment_posting_adjustment_idx ON stock_adjustment_posting (adjustment_id);

CREATE FUNCTION inventory_validate_stock_adjustment_posting() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE l record; h record; mv record; it record;
BEGIN
  SELECT branch_id, adjustment_id, item_id, direction, quantity_base INTO l FROM stock_adjustment_line WHERE id = NEW.line_id;
  IF l.adjustment_id IS NULL THEN RAISE EXCEPTION 'A posting names an adjustment line'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('stock-adjustment:' || l.adjustment_id::text, 0));
  SELECT location_id INTO h FROM stock_adjustment WHERE id = l.adjustment_id;
  IF EXISTS (SELECT 1 FROM stock_adjustment_decision WHERE adjustment_id = l.adjustment_id) THEN
    RAISE EXCEPTION 'ADJUSTMENT_ALREADY_DECIDED: this stock adjustment was already approved or rejected';
  END IF;
  NEW.branch_id := l.branch_id; NEW.adjustment_id := l.adjustment_id;
  -- Checked again at the moment it counts: the location and the item must still be active.
  IF NOT (SELECT active FROM stock_location WHERE id = h.location_id FOR SHARE) THEN
    RAISE EXCEPTION 'LOCATION_INACTIVE: the location of this stock adjustment was switched off';
  END IF;
  SELECT active, default_price INTO it FROM item_master WHERE id = l.item_id FOR SHARE;
  IF NOT it.active THEN RAISE EXCEPTION 'ITEM_INACTIVE: an item of this stock adjustment was switched off'; END IF;
  SELECT movement_type, item_id, location_id, quantity_delta, ledger_seq, reason, xmin INTO mv FROM stock_movement WHERE id = NEW.stock_movement_id;
  -- The movement is written by this very transaction (a savepoint's too): a row this session sees whose writer
  -- is still in progress can only be its own. An older ledger row (also a free-text one from before 4.6) is never
  -- a posting; its commit-time checks ran long ago. A stock count's reserved text is never a posting either, so
  -- stock_movement_adjustment_linked (posting + audit row by the decider) always judges this movement.
  IF mv.xmin IS NULL OR pg_xact_status(((pg_current_xact_id()::text::bigint >> 32 << 32) + mv.xmin::text::bigint)::text::xid8) IS DISTINCT FROM 'in progress' THEN
    RAISE EXCEPTION 'ADJUSTMENT_POSTING_OLD_MOVEMENT: a posting names a ledger row written in the same transaction';
  END IF;
  IF btrim(mv.reason) ILIKE 'stock count cnt-%' THEN
    RAISE EXCEPTION 'ADJUSTMENT_POSTING_COUNT_MOVEMENT: a stock count''s ledger row is never the posting of an adjustment';
  END IF;
  IF mv.movement_type IS DISTINCT FROM 'ADJUSTMENT' OR mv.item_id <> l.item_id OR mv.location_id <> h.location_id
     OR mv.quantity_delta <> (CASE l.direction WHEN 'DOWN' THEN -l.quantity_base ELSE l.quantity_base END) THEN
    RAISE EXCEPTION 'A posting names its own ADJUSTMENT movement (item, location, signed quantity)';
  END IF;
  SELECT COALESCE(sum(quantity_delta), 0) INTO NEW.balance_after FROM stock_movement
   WHERE item_id = l.item_id AND location_id = h.location_id AND ledger_seq <= mv.ledger_seq;
  SELECT COALESCE(ic.avg_cost, it.default_price), CASE WHEN ic.avg_cost IS NOT NULL THEN 'AVERAGE' WHEN it.default_price IS NOT NULL THEN 'DEFAULT' END
    INTO NEW.unit_cost, NEW.cost_source
    FROM (SELECT 1) one LEFT JOIN item_cost ic ON ic.item_id = l.item_id;
  NEW.value := round(l.quantity_base * NEW.unit_cost, 2);
  RETURN NEW;
END $$;
CREATE TRIGGER stock_adjustment_posting_validate BEFORE INSERT ON stock_adjustment_posting FOR EACH ROW EXECUTE FUNCTION inventory_validate_stock_adjustment_posting();
CREATE TRIGGER stock_adjustment_posting_no_change BEFORE UPDATE OR DELETE ON stock_adjustment_posting FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_adjustment_posting_no_truncate BEFORE TRUNCATE ON stock_adjustment_posting FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- At commit: an approved document has posted every line, a rejected one none; a posting has its approval.
CREATE FUNCTION inventory_check_stock_adjustment_decided() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE dec text; posted bigint; wanted integer;
BEGIN
  IF TG_TABLE_NAME = 'stock_adjustment_posting' THEN
    SELECT decision INTO dec FROM stock_adjustment_decision WHERE adjustment_id = NEW.adjustment_id;
    IF dec IS DISTINCT FROM 'APPROVED' THEN
      RAISE EXCEPTION 'Posting of line % belongs to a stock adjustment that was not approved in the same transaction', NEW.line_id;
    END IF;
    RETURN NULL;
  END IF;
  SELECT count(*) INTO posted FROM stock_adjustment_posting WHERE adjustment_id = NEW.adjustment_id;
  SELECT line_count INTO wanted FROM stock_adjustment WHERE id = NEW.adjustment_id;
  IF posted <> (CASE NEW.decision WHEN 'APPROVED' THEN wanted ELSE 0 END) THEN
    RAISE EXCEPTION 'ADJUSTMENT_POSTING_MISMATCH: an approved stock adjustment posts every line, a rejected one none (% of %)', posted, wanted;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER stock_adjustment_decision_complete AFTER INSERT ON stock_adjustment_decision DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION inventory_check_stock_adjustment_decided();
CREATE CONSTRAINT TRIGGER stock_adjustment_posting_approved AFTER INSERT ON stock_adjustment_posting DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION inventory_check_stock_adjustment_decided();

-- 7. From now on every ADJUSTMENT movement that is not a stock count's is the posting of an approved adjustment
--    line, and its stock audit row names the decider (so the Q-046 backstop on that audit row judges the decider).
--    Rows written before this migration are not touched and stay valid with their free text.
--    SECURITY DEFINER: the runtime role never reads audit tables (the 5.5 precedent).
CREATE FUNCTION inventory_check_adjustment_movement_linked() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE decider uuid;
BEGIN
  SELECT d.decided_by INTO decider FROM stock_adjustment_posting p
    JOIN stock_adjustment_decision d ON d.adjustment_id = p.adjustment_id AND d.decision = 'APPROVED'
   WHERE p.stock_movement_id = NEW.id;
  IF decider IS NULL THEN
    RAISE EXCEPTION 'ADJUSTMENT_NOT_LINKED: ADJUSTMENT movement % is not the posting of an approved stock adjustment', NEW.id;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM stock_movement_audit WHERE stock_movement_id = NEW.id AND actor_id = decider::text) THEN
    RAISE EXCEPTION 'ADJUSTMENT movement % has no audit row by its decider', NEW.id;
  END IF;
  RETURN NULL;
END $$;
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION inventory_check_adjustment_movement_linked() SET search_path = %I, pg_temp', current_schema());
END $$;
REVOKE ALL ON FUNCTION inventory_check_adjustment_movement_linked() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER stock_movement_adjustment_linked AFTER INSERT ON stock_movement DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW.movement_type = 'ADJUSTMENT' AND btrim(NEW.reason) NOT ILIKE 'stock count cnt-%')
EXECUTE FUNCTION inventory_check_adjustment_movement_linked();

-- 8. Permissions (PKQ-192). One new grantable code: stock.adjust.request (write for approval and see the
--    adjustment lists). Manager gets every new grantable code (ADR-0015); Store Keeper and Kitchen write.
--    stock.adjust (unchanged) = count at once and approve / reject. stock.adjust.reason.manage is Owner-only
--    (catalog only, no seed). Custom roles get nothing here (7.1 contract 6: an Owner ticks it).
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'stock.adjust.request'), ('STORE_KEEPER', 'stock.adjust.request'), ('KITCHEN', 'stock.adjust.request')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
CREATE OR REPLACE FUNCTION pg_temp.adj46_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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
-- Refuses (and changes nothing) once any 4.6 history exists: a stock adjustment, an ADJ number given out, a reason an
-- Owner added or changed, a notification about a stock adjustment, or a grant of the new code beyond the three seeds
-- (per-user override, custom role, or an Owner's tick for another role). Stock history is never deleted. Otherwise removes, in reverse order, every
-- object and value 4.6 added (the 13 seeded reasons and their seed audit rows go with their tables).
LOCK TABLE stock_adjustment, stock_adjustment_line, stock_adjustment_decision, stock_adjustment_posting, stock_adjustment_reason,
  stock_adjustment_reason_audit, stock_movement, inventory_doc_counter, outbox_event, notification, notification_action,
  user_permission_override, custom_role_permission, role_permission IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM stock_adjustment)
     OR EXISTS (SELECT 1 FROM inventory_doc_counter WHERE doc_kind = 'STOCK_ADJUSTMENT')
     OR EXISTS (SELECT 1 FROM stock_adjustment_reason WHERE seed_code IS NULL)
     OR EXISTS (SELECT 1 FROM stock_adjustment_reason_audit WHERE action <> 'SEED')
     OR EXISTS (SELECT 1 FROM outbox_event WHERE entity_type = 'STOCK_ADJUSTMENT')
     OR EXISTS (SELECT 1 FROM notification WHERE entity_type = 'STOCK_ADJUSTMENT')
     OR EXISTS (SELECT 1 FROM notification_action WHERE entity_type = 'STOCK_ADJUSTMENT')
     OR EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('stock.adjust.request', 'stock.adjust.reason.manage'))
     OR EXISTS (SELECT 1 FROM custom_role_permission WHERE permission_code IN ('stock.adjust.request', 'stock.adjust.reason.manage'))
     OR EXISTS (SELECT 1 FROM role_permission WHERE permission_code IN ('stock.adjust.request', 'stock.adjust.reason.manage')
                AND NOT (permission_code = 'stock.adjust.request' AND role IN ('MANAGER', 'STORE_KEEPER', 'KITCHEN'))) THEN
    RAISE EXCEPTION 'Rollback of slice 4.6 refused: stock adjustments, their numbers, reasons an Owner added or changed, notifications or permission grants exist and are never deleted';
  END IF;
END $$;
DELETE FROM role_permission WHERE permission_code = 'stock.adjust.request';
DROP TRIGGER stock_movement_adjustment_linked ON stock_movement;
DROP FUNCTION inventory_check_adjustment_movement_linked();
DROP TABLE stock_adjustment_posting;
DROP TABLE stock_adjustment_decision;
DROP TABLE stock_adjustment_line;
DROP TABLE stock_adjustment;
DROP TABLE stock_adjustment_reason_audit;
DROP TABLE stock_adjustment_reason;
DROP FUNCTION inventory_check_stock_adjustment_decided();
DROP FUNCTION inventory_validate_stock_adjustment_posting();
DROP FUNCTION inventory_validate_stock_adjustment_decision();
DROP FUNCTION inventory_check_stock_adjustment_complete();
DROP FUNCTION inventory_validate_stock_adjustment_line();
DROP FUNCTION inventory_validate_stock_adjustment();
DROP FUNCTION inventory_seed_adjustment_reasons(text);
DROP FUNCTION inventory_write_adjustment_reason_audit();
DROP FUNCTION inventory_guard_adjustment_reason();
SELECT pg_temp.adj46_set_values('notification_action', 'notification_action_entity_type_check', 'entity_type', ARRAY[]::text[], ARRAY['STOCK_ADJUSTMENT']);
SELECT pg_temp.adj46_set_values('notification', 'notification_entity_type_check', 'entity_type', ARRAY[]::text[], ARRAY['STOCK_ADJUSTMENT']);
SELECT pg_temp.adj46_set_values('outbox_event', 'outbox_event_entity_type_check', 'entity_type', ARRAY[]::text[], ARRAY['STOCK_ADJUSTMENT']);
SELECT pg_temp.adj46_set_values('inventory_doc_counter', 'inventory_doc_counter_doc_kind_check', 'doc_kind', ARRAY[]::text[], ARRAY['STOCK_ADJUSTMENT']);
