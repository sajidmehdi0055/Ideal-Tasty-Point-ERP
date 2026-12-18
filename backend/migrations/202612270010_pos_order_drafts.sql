-- Up Migration
-- Mahir parity slice 1.6, Hold / Draft orders (docs/engineering/mahir-1.6-hold-drafts-contract.md 4;
-- PKQ-50 CONFIRMED; R-139 (a); PKQ-63 CONFIRMED option 1: each counter its own, Manager sees all, they end
-- at day close). Additive only; no existing row is rewritten.
-- 1. pos_order_draft: a held cart as one validated JSON snapshot with its lifecycle columns
--    (ADR-0026: branch on the new table). Not an order: no number, token, ticket, bill, stock or report.
-- 2. pos_guard_order_draft(): inserted OPEN in the open business day; the only change is
--    OPEN -> RESUMED / DISCARDED while its day is still OPEN (ended_at stamped here).
--    EXPIRED is never stored: an OPEN draft of a CLOSED day reads as EXPIRED (D-4), so the
--    day close never reads, waits for or changes a draft.
-- 3. data_change takes POS_DRAFT (one signal row per counter: its open count), view permission
--    pos.order.create.

-- 1. The held orders.
CREATE TABLE pos_order_draft (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  business_day_id uuid NOT NULL,
  pos_counter_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESUMED', 'DISCARDED')),
  snapshot jsonb NOT NULL,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  ended_at timestamptz,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT pos_order_draft_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_order_draft_day FOREIGN KEY (business_day_id, branch_id) REFERENCES pos_business_day (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_draft_counter FOREIGN KEY (pos_counter_id, branch_id) REFERENCES pos_counter (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_draft_request UNIQUE (branch_id, created_by, request_key),
  CONSTRAINT pos_order_draft_ended CHECK ((status = 'OPEN') = (ended_by IS NULL) AND (ended_by IS NULL) = (ended_at IS NULL)),
  -- COALESCE / CASE: a missing key gives NULL, which a CHECK would let pass; a scalar "lines" must not reach jsonb_array_length.
  CONSTRAINT pos_order_draft_snapshot CHECK (COALESCE(jsonb_typeof(snapshot) = 'object' AND jsonb_typeof(snapshot -> 'order_type') = 'string'
    AND CASE WHEN jsonb_typeof(snapshot -> 'lines') = 'array' THEN jsonb_array_length(snapshot -> 'lines') BETWEEN 1 AND 250 ELSE false END
    AND octet_length(snapshot::text) <= 262144, false))
);
CREATE INDEX pos_order_draft_open_idx ON pos_order_draft (branch_id, pos_counter_id, created_at DESC) WHERE status = 'OPEN';
CREATE INDEX pos_order_draft_day_idx ON pos_order_draft (business_day_id);
CREATE TRIGGER pos_order_draft_no_delete BEFORE DELETE ON pos_order_draft FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_order_draft_no_truncate BEFORE TRUNCATE ON pos_order_draft FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();
COMMENT ON COLUMN pos_order_draft.status IS
  'EXPIRED is not stored: an OPEN draft whose business day is CLOSED reads as EXPIRED (Mahir 1.6 D-4)';
COMMENT ON COLUMN pos_order_draft.snapshot IS
  'The cart as the Counter held it (contract 5.1); names and prices informational only (D-13)';

-- 2. The guard (contract 4.2). The day is read plainly (never locked): a resume committed in the
-- same instant as a day close only puts a cart back on a screen whose next Send is refused.
CREATE FUNCTION pos_guard_order_draft() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'OPEN' OR NEW.ended_by IS NOT NULL OR NEW.ended_at IS NOT NULL THEN
      RAISE EXCEPTION 'A held order is inserted OPEN, not ended (Mahir 1.6)';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pos_business_day d WHERE d.id = NEW.business_day_id AND d.branch_id = NEW.branch_id AND d.status = 'OPEN') THEN
      RAISE EXCEPTION 'A draft is held only in the open business day (Mahir 1.6 D-6)';
    END IF;
    NEW.created_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF OLD.status <> 'OPEN' OR NEW.status NOT IN ('RESUMED', 'DISCARDED') OR NEW.ended_by IS NULL
     OR NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.business_day_id IS DISTINCT FROM OLD.business_day_id OR NEW.pos_counter_id IS DISTINCT FROM OLD.pos_counter_id
     OR NEW.snapshot IS DISTINCT FROM OLD.snapshot OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.request_key IS DISTINCT FROM OLD.request_key
     OR NEW.request_hash IS DISTINCT FROM OLD.request_hash THEN
    RAISE EXCEPTION 'A held order only ends once, OPEN to RESUMED or DISCARDED, and nothing else of it changes (Mahir 1.6)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pos_business_day d WHERE d.id = OLD.business_day_id AND d.status = 'OPEN') THEN
    RAISE EXCEPTION 'This held order ended with its business day (Mahir 1.6 D-4)';
  END IF;
  NEW.ended_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_order_draft_guard BEFORE INSERT OR UPDATE ON pos_order_draft FOR EACH ROW EXECUTE FUNCTION pos_guard_order_draft();

-- 3. Live data: POS_DRAFT (contract 4.3, 5.5). The list helper of 202612200010 (pg_temp functions do not
-- persist between migrations), so the current list is extended exactly, whatever it holds now.
CREATE OR REPLACE FUNCTION pg_temp.mahir16_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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
  SELECT array_agg(v ORDER BY o) INTO wanted FROM (
    SELECT v, o FROM unnest(current_values) WITH ORDINALITY AS x(v, o) WHERE NOT (v = ANY (p_remove))
    UNION ALL
    SELECT v, 100000 + o FROM unnest(p_add) WITH ORDINALITY AS y(v, o) WHERE NOT (v = ANY (current_values))) z;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', p_table, p_constraint);
  EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (%I IN (%s))', p_table, p_constraint, p_column,
    (SELECT string_agg(quote_literal(v), ', ') FROM unnest(wanted) AS v));
END $$;

SELECT pg_temp.mahir16_set_values('data_change', 'data_change_entity_type_check', 'entity_type', ARRAY['POS_DRAFT'], ARRAY[]::text[]);
ALTER TABLE data_change ADD CONSTRAINT data_change_pos_draft_permission
  CHECK (entity_type <> 'POS_DRAFT' OR view_permission = 'pos.order.create');

-- Down Migration
-- Refuses (and changes nothing) once any slice 1.6 data exists: a held order (never deleted, it is the
-- record) or a POS_DRAFT live row. Otherwise it removes the 1.6 objects and restores the live type list.
LOCK TABLE pos_order_draft, data_change IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_order_draft) OR EXISTS (SELECT 1 FROM data_change WHERE entity_type = 'POS_DRAFT') THEN
    RAISE EXCEPTION 'Rollback of slice 1.6 refused: held orders or POS_DRAFT live rows exist';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.mahir16_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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
  SELECT array_agg(v ORDER BY o) INTO wanted FROM (
    SELECT v, o FROM unnest(current_values) WITH ORDINALITY AS x(v, o) WHERE NOT (v = ANY (p_remove))
    UNION ALL
    SELECT v, 100000 + o FROM unnest(p_add) WITH ORDINALITY AS y(v, o) WHERE NOT (v = ANY (current_values))) z;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', p_table, p_constraint);
  EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (%I IN (%s))', p_table, p_constraint, p_column,
    (SELECT string_agg(quote_literal(v), ', ') FROM unnest(wanted) AS v));
END $$;

ALTER TABLE data_change DROP CONSTRAINT data_change_pos_draft_permission;
SELECT pg_temp.mahir16_set_values('data_change', 'data_change_entity_type_check', 'entity_type', ARRAY[]::text[], ARRAY['POS_DRAFT']);

DROP TRIGGER pos_order_draft_guard ON pos_order_draft;
DROP FUNCTION pos_guard_order_draft();
DROP TABLE pos_order_draft;
