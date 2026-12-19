-- Up Migration
-- Mahir parity slice 1.8, discount popup with a manager password (docs/engineering/mahir-1.8-discount-popup-contract.md 5;
-- PKQ-91 CONFIRMED). Additive only; no row is written or rewritten.
-- 1. pos_discount may name its approver without an approval request: an Owner / Manager (holder of
--    pos.discount.approve) typed his user name and password on the cashier's screen ("approved at the counter").
--    A discount of a request still names its approver; nobody approves his own discount.
-- 2. identity_audit takes APPROVER_VERIFIED: an approver's password accepted on another user's screen.
ALTER TABLE pos_discount
  DROP CONSTRAINT pos_discount_approval,
  ADD CONSTRAINT pos_discount_approval CHECK ((approval_request_id IS NULL OR approved_by IS NOT NULL)
    AND (approved_by IS NULL OR approved_by <> requested_by));
COMMENT ON CONSTRAINT pos_discount_approval ON pos_discount IS
  'Both empty: given directly by a holder of pos.discount.approve (PKQ-10). Both set: carried out by that approval request. approved_by set, request empty: approved at the counter with the approver''s password (slice 1.8, PKQ-91). Never self-approved.';

-- The list helper of 202612270010_pos_order_drafts.sql (pg_temp functions do not persist between migrations), renamed:
-- the current list is extended exactly, whatever other slices added to it.
CREATE OR REPLACE FUNCTION pg_temp.mahir18_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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

SELECT pg_temp.mahir18_set_values('identity_audit', 'identity_audit_event_type_check', 'event_type', ARRAY['APPROVER_VERIFIED'], ARRAY[]::text[]);

-- Down Migration
-- Refuses (and changes nothing) once slice 1.8 data exists: a discount approved at the counter or an
-- APPROVER_VERIFIED row (the record of who approved; never deleted). Otherwise it restores both CHECKs.
LOCK TABLE pos_discount, identity_audit IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_discount WHERE approved_by IS NOT NULL AND approval_request_id IS NULL)
     OR EXISTS (SELECT 1 FROM identity_audit WHERE event_type = 'APPROVER_VERIFIED') THEN
    RAISE EXCEPTION 'Rollback of slice 1.8 refused: discounts approved at the counter or APPROVER_VERIFIED audit rows exist';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.mahir18_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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

SELECT pg_temp.mahir18_set_values('identity_audit', 'identity_audit_event_type_check', 'event_type', ARRAY[]::text[], ARRAY['APPROVER_VERIFIED']);
ALTER TABLE pos_discount
  DROP CONSTRAINT pos_discount_approval,
  ADD CONSTRAINT pos_discount_approval CHECK ((approved_by IS NULL) = (approval_request_id IS NULL)
    AND (approved_by IS NULL OR approved_by <> requested_by));
