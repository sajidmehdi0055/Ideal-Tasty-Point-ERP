-- Up Migration
-- Mahir parity slice 4.7, closing inventory and stock reconciliation (docs/engineering/mahir-4.7-closing-contract.md).
-- Owner answers PKQ-203 (starting list of count-difference reasons), PKQ-204 (a reason on every line with a
-- difference before posting), PKQ-205 (each location's daily count list, or all items), PKQ-206 (Kitchen counts its
-- own kitchen and freezers, blind; posting stays with the finaliser), PKQ-207 (one daily count per location per
-- business day; surprise counts any time; yesterday's daily count may be started until 12:00 today), PKQ-164 (the
-- business day is the calendar day, Asia/Karachi). EXTENDS the stock count of 202612090040; no second count.
-- Additive: two nullable columns on stock_count (type, business date) and five on stock_count_result (reason and
-- Rs at posting), all NULL on rows written before this migration (they stay valid as they are); the scope value
-- LIST and the audit action SET_REASONS (lists widened relative); four new tables (reason list, the finaliser's
-- reason per line, daily count list, setup audit); guard triggers added beside the existing ones (no existing
-- count function is replaced); permission seeds. Not changed: stock_movement and its triggers (a count's
-- ADJUSTMENT keeps the reserved text "Stock count CNT-..." and stays exempt from 4.6's
-- stock_movement_adjustment_linked), the average cost (only a receipt changes it), the 4.6 adjustment reasons.

-- 0. Helper (POS-6's pos6_set_values of 202612210010 section 0, verbatim, renamed).
CREATE OR REPLACE FUNCTION pg_temp.cr47_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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
ALTER FUNCTION pg_temp.cr47_set_values(regclass, text, text, text[], text[]) SET search_path = pg_catalog, pg_temp;

-- 1. Scope LIST (the location's daily count list, PKQ-205) and the audit action SET_REASONS (the finaliser saves the
--    reasons of a SUBMITTED count; written by the API like every other count audit row).
SELECT pg_temp.cr47_set_values('stock_count', 'stock_count_scope_check', 'scope', ARRAY['LIST'], ARRAY[]::text[]);
SELECT pg_temp.cr47_set_values('stock_count_audit', 'stock_count_audit_action_check', 'action', ARRAY['SET_REASONS'], ARRAY[]::text[]);

-- 2. Type and business date of a count (D-1 .. D-3). Both NULL on counts started before this migration ("old count",
--    no type); both set on every new count by the insert trigger below. Never changed afterwards.
ALTER TABLE stock_count ADD COLUMN count_type text CONSTRAINT stock_count_count_type_check CHECK (count_type IN ('DAILY', 'SURPRISE'));
ALTER TABLE stock_count ADD COLUMN business_date date;
ALTER TABLE stock_count ADD CONSTRAINT stock_count_type_date CHECK ((count_type IS NULL) = (business_date IS NULL));
-- PKQ-207: one DAILY count per location per business day; a cancelled one frees the day.
CREATE UNIQUE INDEX stock_count_one_daily_per_day ON stock_count (location_id, business_date)
  WHERE count_type = 'DAILY' AND status <> 'CANCELLED';
CREATE INDEX stock_count_business_date_idx ON stock_count (business_date, location_id) WHERE business_date IS NOT NULL;

-- Insert (fires after stock_count_validate_insert, which numbers the count and checks the location): type defaults
-- to SURPRISE and the date to today (Asia/Karachi), so the old start call keeps working. A SURPRISE count is for
-- today only; a DAILY count for today, or for yesterday while it is still before 12:00 today (PKQ-207). A count
-- started by a Kitchen login is at its own kitchen or that kitchen's freezer (PKQ-206; the API answers 404 first).
CREATE FUNCTION inventory_closing_validate_count_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE local_now timestamp := clock_timestamp() AT TIME ZONE 'Asia/Karachi'; today date; actor record;
BEGIN
  today := local_now::date;
  NEW.count_type := COALESCE(NEW.count_type, 'SURPRISE');
  NEW.business_date := COALESCE(NEW.business_date, today);
  IF NEW.business_date > today THEN
    RAISE EXCEPTION 'COUNT_DATE_NOT_ALLOWED: a count is never for a day that has not started';
  END IF;
  IF NEW.count_type = 'SURPRISE' AND NEW.business_date <> today THEN
    RAISE EXCEPTION 'COUNT_DATE_NOT_ALLOWED: a surprise count is for today';
  END IF;
  IF NEW.count_type = 'DAILY' AND NEW.business_date <> today
     AND NOT (NEW.business_date = today - 1 AND local_now::time < time '12:00') THEN
    RAISE EXCEPTION 'COUNT_DATE_NOT_ALLOWED: yesterday''s daily count may be started only until 12:00 today';
  END IF;
  SELECT role, kitchen_location_id INTO actor FROM app_user WHERE id::text = NEW.started_by;
  IF actor.role = 'KITCHEN' AND (actor.kitchen_location_id IS NULL
       OR inventory_kitchen_of(NEW.location_id) IS DISTINCT FROM actor.kitchen_location_id) THEN
    RAISE EXCEPTION 'COUNT_NOT_YOUR_KITCHEN: a Kitchen login counts only its own kitchen and its freezers';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_count_zz_closing_insert BEFORE INSERT ON stock_count
FOR EACH ROW EXECUTE FUNCTION inventory_closing_validate_count_insert();

-- Update (fires after stock_count_guard_update): type and business date never change.
CREATE FUNCTION inventory_closing_guard_count_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.count_type IS DISTINCT FROM OLD.count_type OR NEW.business_date IS DISTINCT FROM OLD.business_date THEN
    RAISE EXCEPTION 'The type and business date of a stock count are immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_count_zz_closing_update BEFORE UPDATE ON stock_count
FOR EACH ROW EXECUTE FUNCTION inventory_closing_guard_count_update();

-- Entry (fires after stock_count_line_guard_update): a Kitchen login enters quantities only on a count of its own
-- kitchen or that kitchen's freezer.
CREATE FUNCTION inventory_closing_guard_count_entry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor record; loc uuid;
BEGIN
  IF NEW.counted_by IS NULL OR NEW.counted_by IS NOT DISTINCT FROM OLD.counted_by THEN RETURN NEW; END IF;
  SELECT role, kitchen_location_id INTO actor FROM app_user WHERE id::text = NEW.counted_by;
  IF actor.role = 'KITCHEN' THEN
    SELECT location_id INTO loc FROM stock_count WHERE id = NEW.stock_count_id;
    IF actor.kitchen_location_id IS NULL OR inventory_kitchen_of(loc) IS DISTINCT FROM actor.kitchen_location_id THEN
      RAISE EXCEPTION 'COUNT_NOT_YOUR_KITCHEN: a Kitchen login counts only its own kitchen and its freezers';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_count_line_zz_closing_entry BEFORE UPDATE ON stock_count_line
FOR EACH ROW EXECUTE FUNCTION inventory_closing_guard_count_entry();

-- 3. Setup audit (reasons and daily lists), written by the database in the same statement (SECURITY DEFINER, no
--    runtime grant; the 4.6 reason-audit precedent).
CREATE TABLE stock_count_setup_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  entity_type text NOT NULL CHECK (entity_type IN ('REASON', 'DAILY_ITEM')),
  entity_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('SEED', 'CREATE', 'UPDATE')),
  actor_id uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  actor_role text,
  before_data jsonb,
  after_data jsonb NOT NULL CHECK (jsonb_typeof(after_data) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT stock_count_setup_audit_actor CHECK ((action = 'SEED') = (actor_id IS NULL) AND (actor_id IS NULL) = (actor_role IS NULL)),
  CONSTRAINT stock_count_setup_audit_before CHECK ((action = 'UPDATE') = (before_data IS NOT NULL))
);
CREATE INDEX stock_count_setup_audit_entity_idx ON stock_count_setup_audit (entity_type, entity_id, occurred_at);
CREATE TRIGGER stock_count_setup_audit_immutable BEFORE UPDATE OR DELETE ON stock_count_setup_audit
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_count_setup_audit_no_truncate BEFORE TRUNCATE ON stock_count_setup_audit
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

CREATE FUNCTION inventory_write_count_setup_audit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE actor uuid := CASE WHEN TG_OP = 'INSERT' THEN NEW.created_by ELSE NEW.updated_by END;
BEGIN
  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) - 'updated_at' = to_jsonb(OLD) - 'updated_at' THEN RETURN NULL; END IF;
  INSERT INTO stock_count_setup_audit (branch_id, entity_type, entity_id, action, actor_id, actor_role, before_data, after_data)
  VALUES (NEW.branch_id, TG_ARGV[0], NEW.id,
          CASE WHEN TG_OP = 'UPDATE' THEN 'UPDATE' WHEN actor IS NULL THEN 'SEED' ELSE 'CREATE' END, actor,
          (SELECT role FROM app_user WHERE id = actor), CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) END, to_jsonb(NEW));
  RETURN NULL;
END $$;
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION inventory_write_count_setup_audit() SET search_path = %I, pg_temp', current_schema());
END $$;
REVOKE ALL ON FUNCTION inventory_write_count_setup_audit() FROM PUBLIC;

-- Text rule (review NOTE-1): a reason name and a note hold at least one visible character, so a text of only
--    white space, zero-width or other invisible marks (U+200B, U+2060, U+FEFF, Hangul fillers, U+2800 ...) is never a
--    name or a "required" note; the API's plainText rule (platform/text/plain-text.ts) is the first check.
-- 4. Count-difference reasons (PKQ-203), per branch, separate from the 4.6 adjustment reasons; same pattern. A seeded
--    row has a seed_code and no creator; every other row is written by an Owner. name, direction and note_required
--    change only before the first line uses the reason; close / open (active) and sort_order any time. "Doosri wajah"
--    (seed OTHER) stays open, for both directions, with a note (CHECK below: enforced by the database). Never deleted.
--    Stamped (no grant): seed_code, created_at, updated_at.
CREATE TABLE stock_count_reason (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  seed_code text CHECK (seed_code ~ '^[A-Z_]{2,40}$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60 AND name = btrim(name) AND name !~ '[[:cntrl:]]'
    AND name ~ '[^\t\n\v\f\r \u0085\u00a0\u00ad\u034f\u061c\u115f\u1160\u1680\u17b4\u17b5\u180b-\u180f\u2000-\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\u3164\ufe00-\ufe0f\ufeff\uffa0[:cntrl:]]'),
  direction text NOT NULL CHECK (direction IN ('DOWN', 'UP', 'BOTH')),
  note_required boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 100 CHECK (sort_order BETWEEN 0 AND 100000),
  active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT stock_count_reason_origin CHECK ((seed_code IS NULL) = (created_by IS NOT NULL)),
  CONSTRAINT stock_count_reason_other_fixed CHECK (seed_code IS DISTINCT FROM 'OTHER' OR (active AND direction = 'BOTH' AND note_required)),
  CONSTRAINT stock_count_reason_seed_unique UNIQUE (branch_id, seed_code),
  CONSTRAINT stock_count_reason_id_branch UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX stock_count_reason_name_unique ON stock_count_reason (branch_id, lower(name));

-- 5. The finaliser's reason for one line of a SUBMITTED count (draft until posting; the screen "Reconciliation").
--    Saved and changed only while the count is SUBMITTED; frozen otherwise (also after a send-back: it is checked
--    again when the count is posted). Never deleted. Stamped (no grant): stock_count_id, branch_id, chosen_at.
--    chosen_by is text like every actor of the count tables.
CREATE TABLE stock_count_line_reason (
  line_id uuid PRIMARY KEY REFERENCES stock_count_line (id) ON DELETE RESTRICT,
  stock_count_id uuid NOT NULL REFERENCES stock_count (id) ON DELETE RESTRICT,
  branch_id text NOT NULL,
  reason_id uuid NOT NULL,
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 500 AND note = btrim(note) AND note !~ '[[:cntrl:]]'
    AND note ~ '[^\t\n\v\f\r \u0085\u00a0\u00ad\u034f\u061c\u115f\u1160\u1680\u17b4\u17b5\u180b-\u180f\u2000-\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\u3164\ufe00-\ufe0f\ufeff\uffa0[:cntrl:]]')),
  chosen_by text NOT NULL CHECK (length(btrim(chosen_by)) > 0),
  chosen_at timestamptz NOT NULL,
  CONSTRAINT stock_count_line_reason_reason FOREIGN KEY (reason_id, branch_id) REFERENCES stock_count_reason (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX stock_count_line_reason_count_idx ON stock_count_line_reason (stock_count_id);
CREATE INDEX stock_count_line_reason_reason_idx ON stock_count_line_reason (reason_id);

CREATE FUNCTION inventory_closing_validate_line_reason() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE l record; c record; rs record; diff numeric;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.line_id IS DISTINCT FROM OLD.line_id OR NEW.stock_count_id IS DISTINCT FROM OLD.stock_count_id
       OR NEW.branch_id IS DISTINCT FROM OLD.branch_id) THEN
    RAISE EXCEPTION 'The line of a count-difference reason is fixed';
  END IF;
  SELECT stock_count_id, counted_quantity, book_at_count INTO l FROM stock_count_line WHERE id = NEW.line_id;
  IF l.stock_count_id IS NULL THEN RAISE EXCEPTION 'A count-difference reason names a count line'; END IF;
  -- Same first lock as every count write (the header), so it is ordered against send-back and finalise.
  SELECT sc.id, sc.status, sl.branch_id INTO c FROM stock_count sc JOIN stock_location sl ON sl.id = sc.location_id
   WHERE sc.id = l.stock_count_id FOR UPDATE OF sc;
  IF c.status <> 'SUBMITTED' THEN
    RAISE EXCEPTION 'COUNT_STATUS_CONFLICT: reasons are chosen while the count is SUBMITTED';
  END IF;
  NEW.stock_count_id := c.id; NEW.branch_id := c.branch_id; NEW.chosen_at := clock_timestamp();
  diff := l.counted_quantity - l.book_at_count;
  IF diff IS NULL OR diff = 0 THEN
    RAISE EXCEPTION 'COUNT_REASON_NO_DIFFERENCE: a reason is chosen only for a line with a difference';
  END IF;
  SELECT branch_id, active, direction, note_required INTO rs FROM stock_count_reason WHERE id = NEW.reason_id FOR SHARE;
  IF rs.branch_id IS DISTINCT FROM c.branch_id THEN RAISE EXCEPTION 'A count-difference reason of the count''s branch'; END IF;
  IF NOT rs.active AND (TG_OP = 'INSERT' OR NEW.reason_id IS DISTINCT FROM OLD.reason_id) THEN
    RAISE EXCEPTION 'COUNT_REASON_CLOSED: this reason is closed';
  END IF;
  IF rs.direction <> 'BOTH' AND rs.direction <> (CASE WHEN diff < 0 THEN 'DOWN' ELSE 'UP' END) THEN
    RAISE EXCEPTION 'COUNT_REASON_DIRECTION: this reason is not for this direction of difference';
  END IF;
  IF rs.note_required AND NEW.note IS NULL THEN RAISE EXCEPTION 'COUNT_REASON_NOTE_REQUIRED: this reason needs a note'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_count_line_reason_validate BEFORE INSERT OR UPDATE ON stock_count_line_reason
FOR EACH ROW EXECUTE FUNCTION inventory_closing_validate_line_reason();
CREATE TRIGGER stock_count_line_reason_no_delete BEFORE DELETE ON stock_count_line_reason
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_count_line_reason_no_truncate BEFORE TRUNCATE ON stock_count_line_reason
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- Reason guard (after the line-reason table exists, which it reads).
CREATE FUNCTION inventory_guard_count_reason() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := clock_timestamp(); NEW.updated_at := NEW.created_at; NEW.updated_by := NEW.created_by;
    IF NEW.seed_code IS NULL AND inventory_actor_role(NEW.created_by, NEW.branch_id) <> 'OWNER' THEN
      RAISE EXCEPTION 'COUNT_REASON_OWNER_ONLY: only an Owner adds a count-difference reason';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.seed_code IS DISTINCT FROM OLD.seed_code
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'The id, branch, seed code and creation of a count-difference reason are immutable';
  END IF;
  IF NEW.updated_by IS NULL OR inventory_actor_role(NEW.updated_by, NEW.branch_id) <> 'OWNER' THEN
    RAISE EXCEPTION 'COUNT_REASON_OWNER_ONLY: only an Owner changes a count-difference reason';
  END IF;
  IF NEW.name IS DISTINCT FROM OLD.name OR NEW.direction IS DISTINCT FROM OLD.direction OR NEW.note_required IS DISTINCT FROM OLD.note_required THEN
    -- A chosen line locks its reason FOR SHARE, so a first use in flight is waited for.
    IF EXISTS (SELECT 1 FROM stock_count_line_reason WHERE reason_id = OLD.id) OR EXISTS (SELECT 1 FROM stock_count_result WHERE reason_id = OLD.id) THEN
      RAISE EXCEPTION 'COUNT_REASON_IN_USE: a reason a count already uses keeps its name, direction and note rule (close it and add a new one)';
    END IF;
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;

-- 6. Reason and Rs stored at posting, on the result of each line (insert-only already). All five NULL on results
--    written before this migration (cost_source NULL = old result). For every new result the trigger below stamps
--    them (no grant): reason and note copied from the line's chosen reason (required when the difference is not
--    zero, PKQ-204), unit cost = average cost, else default price (4.6 D-2 / 4.1 D-13), else none; value =
--    round(difference x unit cost, 2), signed (negative = kam). It never changes (stock_count_result_no_update).
ALTER TABLE stock_count_result ADD COLUMN reason_id uuid REFERENCES stock_count_reason (id) ON DELETE RESTRICT;
ALTER TABLE stock_count_result ADD COLUMN reason_note text;
ALTER TABLE stock_count_result ADD COLUMN unit_cost numeric(18,6) CONSTRAINT stock_count_result_unit_cost_check CHECK (unit_cost >= 0);
ALTER TABLE stock_count_result ADD COLUMN cost_source text CONSTRAINT stock_count_result_cost_source_check CHECK (cost_source IN ('AVERAGE', 'DEFAULT', 'NONE'));
ALTER TABLE stock_count_result ADD COLUMN difference_value numeric(14,2);
ALTER TABLE stock_count_result ADD CONSTRAINT stock_count_result_closing CHECK (
  (cost_source IS NULL AND unit_cost IS NULL AND difference_value IS NULL AND reason_id IS NULL AND reason_note IS NULL)
  OR (cost_source IS NOT NULL AND (cost_source = 'NONE') = (unit_cost IS NULL) AND (unit_cost IS NULL) = (difference_value IS NULL)
      AND (difference_quantity = 0) = (reason_id IS NULL) AND (reason_id IS NOT NULL OR reason_note IS NULL)));
CREATE INDEX stock_count_result_reason_idx ON stock_count_result (reason_id) WHERE reason_id IS NOT NULL;

-- Fires after stock_count_result_validate (which locks the header and checks the line, the ledger and the ADJUSTMENT).
CREATE FUNCTION inventory_closing_stamp_count_result() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE l record; c record; lr record; rs record; it record;
BEGIN
  SELECT stock_count_id, item_id INTO l FROM stock_count_line WHERE id = NEW.stock_count_line_id;
  SELECT sl.branch_id INTO c FROM stock_count sc JOIN stock_location sl ON sl.id = sc.location_id WHERE sc.id = l.stock_count_id;
  NEW.reason_id := NULL; NEW.reason_note := NULL;
  IF NEW.difference_quantity <> 0 THEN
    SELECT reason_id, note INTO lr FROM stock_count_line_reason WHERE line_id = NEW.stock_count_line_id;
    IF lr.reason_id IS NULL THEN
      RAISE EXCEPTION 'COUNT_REASON_REQUIRED: every line with a difference needs a reason before the count is posted';
    END IF;
    SELECT branch_id, direction, note_required INTO rs FROM stock_count_reason WHERE id = lr.reason_id FOR SHARE;
    -- A reason closed after it was chosen does not stop posting (4.6 D-3); direction and note are checked again,
    -- because a recount may have changed the difference.
    IF rs.branch_id IS DISTINCT FROM c.branch_id THEN RAISE EXCEPTION 'A count-difference reason of the count''s branch'; END IF;
    IF rs.direction <> 'BOTH' AND rs.direction <> (CASE WHEN NEW.difference_quantity < 0 THEN 'DOWN' ELSE 'UP' END) THEN
      RAISE EXCEPTION 'COUNT_REASON_DIRECTION: this reason is not for this direction of difference';
    END IF;
    IF rs.note_required AND lr.note IS NULL THEN RAISE EXCEPTION 'COUNT_REASON_NOTE_REQUIRED: this reason needs a note'; END IF;
    NEW.reason_id := lr.reason_id; NEW.reason_note := lr.note;
  END IF;
  SELECT COALESCE(ic.avg_cost, im.default_price) AS unit_cost,
         CASE WHEN ic.avg_cost IS NOT NULL THEN 'AVERAGE' WHEN im.default_price IS NOT NULL THEN 'DEFAULT' ELSE 'NONE' END AS source
    INTO it FROM item_master im LEFT JOIN item_cost ic ON ic.item_id = im.id WHERE im.id = l.item_id;
  NEW.unit_cost := it.unit_cost; NEW.cost_source := it.source;
  NEW.difference_value := round(NEW.difference_quantity * it.unit_cost, 2);
  RETURN NEW;
END $$;
CREATE TRIGGER stock_count_result_zz_closing BEFORE INSERT ON stock_count_result
FOR EACH ROW EXECUTE FUNCTION inventory_closing_stamp_count_result();

-- The reason table's triggers (the guard reads stock_count_result.reason_id, added just above).
CREATE TRIGGER stock_count_reason_guard BEFORE INSERT OR UPDATE ON stock_count_reason
FOR EACH ROW EXECUTE FUNCTION inventory_guard_count_reason();
CREATE TRIGGER stock_count_reason_no_delete BEFORE DELETE ON stock_count_reason
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_count_reason_no_truncate BEFORE TRUNCATE ON stock_count_reason
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_count_reason_audit_write AFTER INSERT OR UPDATE ON stock_count_reason
FOR EACH ROW EXECUTE FUNCTION inventory_write_count_setup_audit('REASON');

-- The 10 starting reasons of a branch (PKQ-203; "Ginti ki ghalti" and "Pata nahi chala" are on both lists, so one
-- row each for both directions). Idempotent; called here for every branch that has users and by the service before
-- a branch's first read. SECURITY DEFINER because the runtime role may not write seed_code.
CREATE FUNCTION inventory_seed_count_reasons(p_branch_id text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  IF p_branch_id IS NULL OR length(btrim(p_branch_id)) = 0 THEN RAISE EXCEPTION 'A branch is required'; END IF;
  -- Review NOTE-2: only a branch that exists (has a login or a stock location); the runtime may call this.
  IF NOT EXISTS (SELECT 1 FROM app_user WHERE branch_id = p_branch_id) AND NOT EXISTS (SELECT 1 FROM stock_location WHERE branch_id = p_branch_id) THEN
    RAISE EXCEPTION 'BRANCH_UNKNOWN: no such branch';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('count-reason-seed:' || p_branch_id, 0));
  IF EXISTS (SELECT 1 FROM stock_count_reason WHERE branch_id = p_branch_id AND seed_code IS NOT NULL) THEN RETURN; END IF;
  INSERT INTO stock_count_reason (id, branch_id, seed_code, name, direction, note_required, sort_order)
  SELECT gen_random_uuid(), p_branch_id, s.code, s.name, s.direction, s.code = 'OTHER', s.ord * 10
  FROM (VALUES
    (1, 'COUNT_ERROR', 'Ginti ki ghalti', 'BOTH'), (2, 'WASTAGE_NOT_ENTERED', 'Wastage likhna reh gaya', 'DOWN'),
    (3, 'RECIPE_USED_MORE', 'Recipe se zyada laga', 'DOWN'), (4, 'RECIPE_USED_LESS', 'Recipe se kam laga', 'UP'),
    (5, 'STAFF_MEAL_NOT_ENTERED', 'Staff ka khana likhna reh gaya', 'DOWN'),
    (6, 'RECEIVING_NOT_ENTERED', 'Receiving / transfer likhna reh gaya', 'DOWN'),
    (7, 'RECEIVING_DOUBLE_OR_WRONG', 'Receiving / transfer do dafa ya ghalat', 'UP'),
    (8, 'THEFT_LOST', 'Chori / gum', 'DOWN'), (9, 'NOT_KNOWN', 'Pata nahi chala', 'BOTH'),
    (10, 'OTHER', 'Doosri wajah', 'BOTH')) AS s(ord, code, name, direction)
  ON CONFLICT DO NOTHING;
END $$;
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION inventory_seed_count_reasons(text) SET search_path = %I, pg_temp', current_schema());
END $$;
REVOKE ALL ON FUNCTION inventory_seed_count_reasons(text) FROM PUBLIC;
SELECT inventory_seed_count_reasons(b.branch_id) FROM (SELECT DISTINCT branch_id FROM app_user) b;

-- 7. Daily count list per location (PKQ-205): the items a "Roz ki" count of LIST scope starts with. Made by an Owner
--    or Manager; an item is taken off by active = false and put back by active = true (never deleted).
--    Stamped (no grant): created_at, updated_at.
CREATE TABLE stock_count_daily_item (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  location_id uuid NOT NULL REFERENCES stock_location (id) ON DELETE RESTRICT,
  item_id uuid NOT NULL REFERENCES item_master (id) ON DELETE RESTRICT,
  active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT stock_count_daily_item_unique UNIQUE (location_id, item_id)
);
CREATE INDEX stock_count_daily_item_location_idx ON stock_count_daily_item (location_id) WHERE active;

CREATE FUNCTION inventory_guard_count_daily_item() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE loc record; it record; actor uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := clock_timestamp(); NEW.updated_at := NEW.created_at; NEW.updated_by := NEW.created_by; actor := NEW.created_by;
    SELECT branch_id, active INTO loc FROM stock_location WHERE id = NEW.location_id FOR SHARE;
    SELECT branch_id, active INTO it FROM item_master WHERE id = NEW.item_id FOR SHARE;
    IF loc.branch_id IS DISTINCT FROM NEW.branch_id OR it.branch_id IS DISTINCT FROM NEW.branch_id THEN
      RAISE EXCEPTION 'A daily count list names a location and an item of its branch';
    END IF;
    IF NOT loc.active THEN RAISE EXCEPTION 'LOCATION_INACTIVE: a daily count list is kept for an active location'; END IF;
    IF NOT it.active THEN RAISE EXCEPTION 'ITEM_INACTIVE: only an active item is put on a daily count list'; END IF;
  ELSE
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.location_id IS DISTINCT FROM OLD.location_id
       OR NEW.item_id IS DISTINCT FROM OLD.item_id OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'A daily count list row keeps its location, item and creation';
    END IF;
    NEW.updated_at := clock_timestamp(); actor := NEW.updated_by;
  END IF;
  IF inventory_actor_role(actor, NEW.branch_id) NOT IN ('OWNER', 'MANAGER') THEN
    RAISE EXCEPTION 'COUNT_LIST_OWNER_MANAGER_ONLY: only an Owner or Manager keeps the daily count list (PKQ-205)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_count_daily_item_guard BEFORE INSERT OR UPDATE ON stock_count_daily_item
FOR EACH ROW EXECUTE FUNCTION inventory_guard_count_daily_item();
CREATE TRIGGER stock_count_daily_item_no_delete BEFORE DELETE ON stock_count_daily_item
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_count_daily_item_no_truncate BEFORE TRUNCATE ON stock_count_daily_item
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_count_daily_item_audit_write AFTER INSERT OR UPDATE ON stock_count_daily_item
FOR EACH ROW EXECUTE FUNCTION inventory_write_count_setup_audit('DAILY_ITEM');

-- Review MAJOR-1: every function of this migration runs with a fixed search_path (this schema, pg_temp last), so a
--    TEMP table of the caller can never stand in for item_cost, app_user, stock_count_line_reason or any other table
--    they read (nested calls such as inventory_actor_role / inventory_kitchen_of run under the same path).
DO $$ DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['inventory_closing_validate_count_insert()', 'inventory_closing_guard_count_update()',
    'inventory_closing_guard_count_entry()', 'inventory_write_count_setup_audit()', 'inventory_closing_validate_line_reason()',
    'inventory_guard_count_reason()', 'inventory_closing_stamp_count_result()', 'inventory_seed_count_reasons(text)',
    'inventory_guard_count_daily_item()'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %I, pg_temp', f, current_schema());
  END LOOP;
END $$;

-- 8. Permissions (PKQ-206). Kitchen views and enters counts (its own kitchen and freezers: the service's kitchen set,
--    and the triggers of section 2 for start and entry); posting (count.finalise) is not given to it.
--    count.reason.manage (the reason list) is Owner-only: catalog only, no seed. The daily count list reuses
--    count.finalise (no new code). ON CONFLICT: an Owner's earlier choice stays.
INSERT INTO role_permission (role, permission_code) VALUES ('KITCHEN', 'count.view'), ('KITCHEN', 'count.enter')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
CREATE OR REPLACE FUNCTION pg_temp.cr47_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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
ALTER FUNCTION pg_temp.cr47_set_values(regclass, text, text, text[], text[]) SET search_path = pg_catalog, pg_temp;
-- Refuses (and changes nothing) once any 4.7 history exists: a count started after Up (it has a type), a chosen
-- reason, a result valued at posting, a SET_REASONS audit row, a reason an Owner added or changed, a daily list row,
-- or a grant of count.reason.manage (role, custom role, per-user override). Count history is never deleted.
-- Otherwise removes every object and value 4.7 added (the seeded reasons and their SEED audit rows go with their
-- tables). The two KITCHEN rows count.view / count.enter stay: they are valid codes an Owner could already grant to
-- Kitchen before 4.7 (stock-count contract), so removing them could take away an Owner's choice (the 0040 precedent
-- for the Store Keeper's item.view / location.view); a Kitchen login stays limited to its kitchen by the service.
LOCK TABLE stock_count, stock_count_line, stock_count_result, stock_count_audit, stock_count_reason, stock_count_line_reason,
  stock_count_daily_item, stock_count_setup_audit, user_permission_override, custom_role_permission, role_permission IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM stock_count WHERE count_type IS NOT NULL)
     OR EXISTS (SELECT 1 FROM stock_count_line_reason)
     OR EXISTS (SELECT 1 FROM stock_count_result WHERE cost_source IS NOT NULL)
     OR EXISTS (SELECT 1 FROM stock_count_audit WHERE action = 'SET_REASONS')
     OR EXISTS (SELECT 1 FROM stock_count_reason WHERE seed_code IS NULL)
     OR EXISTS (SELECT 1 FROM stock_count_setup_audit WHERE action <> 'SEED')
     OR EXISTS (SELECT 1 FROM stock_count_daily_item)
     OR EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code = 'count.reason.manage')
     OR EXISTS (SELECT 1 FROM custom_role_permission WHERE permission_code = 'count.reason.manage')
     OR EXISTS (SELECT 1 FROM role_permission WHERE permission_code = 'count.reason.manage') THEN
    RAISE EXCEPTION 'Rollback of slice 4.7 refused: closing counts, chosen reasons, valued results, reasons an Owner added or changed, daily count lists or permission grants exist and are never deleted';
  END IF;
END $$;
DROP TRIGGER stock_count_daily_item_audit_write ON stock_count_daily_item;
DROP TABLE stock_count_daily_item;
DROP FUNCTION inventory_guard_count_daily_item();
DROP TRIGGER stock_count_result_zz_closing ON stock_count_result;
DROP FUNCTION inventory_closing_stamp_count_result();
DROP INDEX stock_count_result_reason_idx;
ALTER TABLE stock_count_result DROP CONSTRAINT stock_count_result_closing;
ALTER TABLE stock_count_result DROP COLUMN difference_value;
ALTER TABLE stock_count_result DROP COLUMN cost_source;
ALTER TABLE stock_count_result DROP COLUMN unit_cost;
ALTER TABLE stock_count_result DROP COLUMN reason_note;
ALTER TABLE stock_count_result DROP COLUMN reason_id;
DROP TABLE stock_count_line_reason;
DROP FUNCTION inventory_closing_validate_line_reason();
DROP TABLE stock_count_reason;
DROP FUNCTION inventory_seed_count_reasons(text);
DROP FUNCTION inventory_guard_count_reason();
DROP TABLE stock_count_setup_audit;
DROP FUNCTION inventory_write_count_setup_audit();
DROP TRIGGER stock_count_line_zz_closing_entry ON stock_count_line;
DROP FUNCTION inventory_closing_guard_count_entry();
DROP TRIGGER stock_count_zz_closing_update ON stock_count;
DROP FUNCTION inventory_closing_guard_count_update();
DROP TRIGGER stock_count_zz_closing_insert ON stock_count;
DROP FUNCTION inventory_closing_validate_count_insert();
DROP INDEX stock_count_business_date_idx;
DROP INDEX stock_count_one_daily_per_day;
ALTER TABLE stock_count DROP CONSTRAINT stock_count_type_date;
ALTER TABLE stock_count DROP COLUMN business_date;
ALTER TABLE stock_count DROP COLUMN count_type;
SELECT pg_temp.cr47_set_values('stock_count_audit', 'stock_count_audit_action_check', 'action', ARRAY[]::text[], ARRAY['SET_REASONS']);
SELECT pg_temp.cr47_set_values('stock_count', 'stock_count_scope_check', 'scope', ARRAY[]::text[], ARRAY['LIST']);
