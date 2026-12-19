-- Up Migration
-- Mahir parity slice 1.10, top bar: expenses, expense heads, cash handover (docs/engineering/mahir-1.10-top-bar-contract.md 5;
-- PKQ-126..129 pending, built to their Recommended options). Additive only; no row is written or rewritten.
-- 1. pos_expense_head: the branch's expense heads, kept by pos.bill.setup; never deleted, switched off.
-- 2. pos_cash_entry: a CASH_OUT may name an expense head (an expense) or a receiver (a cash handover confirmed
--    by his password, slice 1.8 check); a CASH_IN may name the expense it corrects. Still one cash account.
-- 3. pos_money_audit takes EXPENSE_HEAD (CREATE / UPDATE, the ELSE branch of pos_money_audit_action).
-- Constraint names and the pos_cash_entry_by_kind text confirmed with pg_constraint on a fresh database
-- (last changed by 202612200010_pos_discounts_cancels_refunds.sql).
CREATE TABLE pos_expense_head (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_expense_head_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX pos_expense_head_name_key_unique ON pos_expense_head (branch_id, pos_name_key(name));
CREATE INDEX pos_expense_head_list_idx ON pos_expense_head (branch_id, sort_order, lower(name), id);
CREATE TRIGGER pos_expense_head_guard BEFORE UPDATE ON pos_expense_head FOR EACH ROW EXECUTE FUNCTION pos_guard_money_master();
CREATE TRIGGER pos_expense_head_no_delete BEFORE DELETE ON pos_expense_head FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_expense_head_no_truncate BEFORE TRUNCATE ON pos_expense_head FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();
COMMENT ON TABLE pos_expense_head IS 'Expense heads of a branch (slice 1.10, PKQ-126): kept by pos.bill.setup; never deleted, switched off.';

ALTER TABLE pos_cash_entry
  ADD COLUMN expense_head_id uuid,
  ADD COLUMN expense_head_name text,
  ADD COLUMN handover_to uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  ADD COLUMN corrects_entry_id uuid,
  ADD CONSTRAINT pos_cash_entry_expense_head FOREIGN KEY (expense_head_id, branch_id) REFERENCES pos_expense_head (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_cash_entry_corrects FOREIGN KEY (corrects_entry_id, branch_id) REFERENCES pos_cash_entry (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_cash_entry_purpose CHECK ((expense_head_id IS NULL) = (expense_head_name IS NULL)
    AND (expense_head_id IS NULL OR kind = 'CASH_OUT') AND (handover_to IS NULL OR kind = 'CASH_OUT')
    AND (expense_head_id IS NULL OR handover_to IS NULL)
    AND (handover_to IS NULL OR handover_to <> created_by)
    AND (corrects_entry_id IS NULL OR kind = 'CASH_IN')),
  DROP CONSTRAINT pos_cash_entry_by_kind,
  ADD CONSTRAINT pos_cash_entry_by_kind CHECK ((kind = 'SALE') = (payment_id IS NOT NULL) AND (kind = 'COLLECTION') = (collection_id IS NOT NULL)
    AND (kind IN ('RIDER_CHANGE', 'RIDER_CHANGE_BACK')) = (rider_slip_id IS NOT NULL)
    AND (kind = 'RIDER_CHANGE_BACK') = (rider_settlement_id IS NOT NULL)
    AND (kind = 'REFUND') = (refund_part_id IS NOT NULL)
    AND (kind = 'RIDER_DEBT') = (rider_debt_payment_id IS NOT NULL)
    AND CASE kind
    WHEN 'FLOAT' THEN amount >= 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'SALE' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'COLLECTION' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'CASH_IN' THEN amount > 0 AND reason IS NOT NULL AND request_key IS NOT NULL
    WHEN 'CASH_OUT' THEN amount < 0 AND (reason IS NOT NULL OR handover_to IS NOT NULL) AND request_key IS NOT NULL
    WHEN 'RIDER_CHANGE' THEN amount < 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'REFUND' THEN amount < 0 AND reason IS NULL AND request_key IS NULL
    ELSE amount > 0 AND reason IS NULL AND request_key IS NULL END);
CREATE UNIQUE INDEX pos_cash_entry_one_correction ON pos_cash_entry (corrects_entry_id) WHERE corrects_entry_id IS NOT NULL;
CREATE INDEX pos_cash_entry_expense_idx ON pos_cash_entry (branch_id, created_at DESC, id DESC) WHERE expense_head_id IS NOT NULL;
CREATE INDEX pos_cash_entry_handover_idx ON pos_cash_entry (handover_to) WHERE handover_to IS NOT NULL;
COMMENT ON COLUMN pos_cash_entry.expense_head_id IS 'CASH_OUT only: an expense of this head (slice 1.10); expense_head_name is its name at that moment.';
COMMENT ON COLUMN pos_cash_entry.handover_to IS 'CASH_OUT only: cash handed to this Owner / Manager, who confirmed with his password (slice 1.10, PKQ-129).';
COMMENT ON COLUMN pos_cash_entry.corrects_entry_id IS 'CASH_IN only: undoes this expense of the same shift in full (slice 1.10 D-9); once per expense.';

-- Runs after POS-3's pos_cash_entry_guard (it locks the shift FOR UPDATE, checks OPEN, the writer is its cashier,
-- the drawer for CASH_OUT); trigger names fire in alphabetical order (guard, pos5_guard, rider_guard, top_bar_guard).
CREATE FUNCTION pos_guard_cash_entry_top_bar() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  h record;
  u record;
  c record;
BEGIN
  IF NEW.expense_head_id IS NOT NULL THEN
    SELECT name, active INTO h FROM pos_expense_head WHERE id = NEW.expense_head_id AND branch_id = NEW.branch_id;
    IF h.active IS DISTINCT FROM true OR h.name IS DISTINCT FROM NEW.expense_head_name THEN
      RAISE EXCEPTION 'An expense names an active head of its branch, with the head''s name';
    END IF;
  END IF;
  IF NEW.handover_to IS NOT NULL THEN
    SELECT active, branch_id INTO u FROM app_user WHERE id = NEW.handover_to;
    IF u.active IS DISTINCT FROM true OR u.branch_id IS DISTINCT FROM NEW.branch_id THEN
      RAISE EXCEPTION 'Cash is handed over only to an active user of the branch';
    END IF;
    PERFORM pos_check_money_actor(NEW.handover_to);
  END IF;
  IF NEW.corrects_entry_id IS NOT NULL THEN
    SELECT shift_id, kind, amount, expense_head_id INTO c FROM pos_cash_entry WHERE id = NEW.corrects_entry_id;
    IF c.shift_id IS DISTINCT FROM NEW.shift_id OR c.kind IS DISTINCT FROM 'CASH_OUT' OR c.expense_head_id IS NULL OR c.amount <> -NEW.amount THEN
      RAISE EXCEPTION 'A correction is a Cash in of the full amount of an expense of the same shift';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_cash_entry_top_bar_guard BEFORE INSERT ON pos_cash_entry FOR EACH ROW EXECUTE FUNCTION pos_guard_cash_entry_top_bar();

-- The list helper of 202612270010_pos_order_drafts.sql (pg_temp functions do not persist between migrations), renamed:
-- the current list is extended exactly, whatever other slices added to it.
CREATE OR REPLACE FUNCTION pg_temp.mahir110_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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

SELECT pg_temp.mahir110_set_values('pos_money_audit', 'pos_money_audit_entity_type_check', 'entity_type', ARRAY['EXPENSE_HEAD'], ARRAY[]::text[]);

-- Down Migration
-- Refuses (and changes nothing) once any slice 1.10 data exists: an expense head (it is the record of what an expense
-- was for; never deleted) or a cash entry naming a head, a receiver or a corrected expense (append-only money history).
-- Otherwise it restores the CHECK, drops the empty columns, the trigger and the empty table.
LOCK TABLE pos_expense_head, pos_cash_entry, pos_money_audit IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_expense_head)
     OR EXISTS (SELECT 1 FROM pos_cash_entry WHERE expense_head_id IS NOT NULL OR handover_to IS NOT NULL OR corrects_entry_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_money_audit WHERE entity_type = 'EXPENSE_HEAD') THEN
    RAISE EXCEPTION 'Rollback of slice 1.10 refused: expense heads, expenses, cash handovers or corrections exist';
  END IF;
END $$;

-- The same list helper as in Up.
CREATE OR REPLACE FUNCTION pg_temp.mahir110_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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

SELECT pg_temp.mahir110_set_values('pos_money_audit', 'pos_money_audit_entity_type_check', 'entity_type', ARRAY[]::text[], ARRAY['EXPENSE_HEAD']);
DROP TRIGGER pos_cash_entry_top_bar_guard ON pos_cash_entry;
DROP FUNCTION pos_guard_cash_entry_top_bar();
DROP INDEX pos_cash_entry_handover_idx;
DROP INDEX pos_cash_entry_expense_idx;
DROP INDEX pos_cash_entry_one_correction;
ALTER TABLE pos_cash_entry
  DROP CONSTRAINT pos_cash_entry_by_kind,
  ADD CONSTRAINT pos_cash_entry_by_kind CHECK ((kind = 'SALE') = (payment_id IS NOT NULL) AND (kind = 'COLLECTION') = (collection_id IS NOT NULL)
    AND (kind IN ('RIDER_CHANGE', 'RIDER_CHANGE_BACK')) = (rider_slip_id IS NOT NULL)
    AND (kind = 'RIDER_CHANGE_BACK') = (rider_settlement_id IS NOT NULL)
    AND (kind = 'REFUND') = (refund_part_id IS NOT NULL)
    AND (kind = 'RIDER_DEBT') = (rider_debt_payment_id IS NOT NULL)
    AND CASE kind
    WHEN 'FLOAT' THEN amount >= 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'SALE' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'COLLECTION' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'CASH_IN' THEN amount > 0 AND reason IS NOT NULL AND request_key IS NOT NULL
    WHEN 'CASH_OUT' THEN amount < 0 AND reason IS NOT NULL AND request_key IS NOT NULL
    WHEN 'RIDER_CHANGE' THEN amount < 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'REFUND' THEN amount < 0 AND reason IS NULL AND request_key IS NULL
    ELSE amount > 0 AND reason IS NULL AND request_key IS NULL END),
  DROP CONSTRAINT pos_cash_entry_purpose,
  DROP CONSTRAINT pos_cash_entry_corrects,
  DROP CONSTRAINT pos_cash_entry_expense_head,
  DROP COLUMN corrects_entry_id,
  DROP COLUMN handover_to,
  DROP COLUMN expense_head_name,
  DROP COLUMN expense_head_id;
DROP TABLE pos_expense_head;
