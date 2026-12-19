-- Up Migration
-- Mahir parity slice 1.9, Pay in Bank and banks list (docs/engineering/mahir-1.9-pay-in-bank-contract.md 5;
-- PKQ-116 pending, built to its Recommended options). Additive only; no row is written or rewritten.
-- 1. A payment method may be a BANK: the restaurant's bank account (name + account number), added by the
--    Owner / Manager (pos.bill.setup). It may require a transaction / reference number. Not cash: never in the drawer.
-- 2. Payments, credit collections and refund parts accept BANK where they accept CARD / ONLINE.
-- Constraint names confirmed with pg_constraint on a fresh database: the inline CHECK of pos_payment.method_kind is
-- pos_payment_method_kind_check1 (PostgreSQL added "1": pos_payment_method_kind_check was taken by pos_payment_method.kind).

-- The list helper of 202612270010_pos_order_drafts.sql (pg_temp functions do not persist between migrations), renamed:
-- the current list is extended exactly, whatever other slices added to it.
CREATE OR REPLACE FUNCTION pg_temp.mahir19_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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

SELECT pg_temp.mahir19_set_values('pos_payment_method', 'pos_payment_method_kind_check', 'kind', ARRAY['BANK'], ARRAY[]::text[]);
SELECT pg_temp.mahir19_set_values('pos_payment', 'pos_payment_method_kind_check1', 'method_kind', ARRAY['BANK'], ARRAY[]::text[]);
SELECT pg_temp.mahir19_set_values('pos_credit_collection', 'pos_credit_collection_method_kind_check', 'method_kind', ARRAY['BANK'], ARRAY[]::text[]);
SELECT pg_temp.mahir19_set_values('pos_refund_part', 'pos_refund_part_method_kind_check', 'method_kind', ARRAY['BANK'], ARRAY[]::text[]);
SELECT pg_temp.mahir19_set_values('pos_refund_part', 'pos_refund_part_payout_kind_check', 'payout_kind', ARRAY['BANK'], ARRAY[]::text[]);

ALTER TABLE pos_payment_method
  ADD COLUMN account_no text,
  ADD COLUMN account_last4 text GENERATED ALWAYS AS (right(regexp_replace(account_no, '[^A-Za-z0-9]', '', 'g'), 4)) STORED,
  DROP CONSTRAINT pos_payment_method_reference,
  ADD CONSTRAINT pos_payment_method_reference CHECK (kind IN ('CARD', 'ONLINE', 'BANK') OR NOT reference_required),
  ADD CONSTRAINT pos_payment_method_account CHECK ((kind = 'BANK') = (account_no IS NOT NULL)
    AND (account_no IS NULL OR (char_length(account_no) BETWEEN 4 AND 34 AND account_no = btrim(account_no)
      AND account_no ~ '^[A-Za-z0-9]([A-Za-z0-9 -]*[A-Za-z0-9])?$'
      AND char_length(regexp_replace(account_no, '[^A-Za-z0-9]', '', 'g')) >= 4)));
COMMENT ON COLUMN pos_payment_method.account_no IS
  'BANK only: the restaurant''s account number as typed (slice 1.9). Shown in full only on the setup screen.';
COMMENT ON COLUMN pos_payment_method.account_last4 IS 'Derived: last 4 letters / digits of account_no, the only part shown on the Counter, receipts and reports.';

ALTER TABLE pos_refund_part
  DROP CONSTRAINT pos_refund_part_by_kind,
  ADD CONSTRAINT pos_refund_part_by_kind CHECK ((method_kind = 'CREDIT') = (customer_id IS NOT NULL)
    AND (payout_kind = method_kind OR (payout_kind = 'CASH' AND method_kind IN ('CARD', 'ONLINE', 'BANK')))
    AND (reference IS NULL OR payout_kind IN ('CARD', 'ONLINE', 'BANK')));

-- Down Migration
-- Refuses (and changes nothing) once any BANK method exists: a payment method is never deleted (it is the record
-- of where money went), and every BANK payment, collection or refund part names one. Otherwise it restores the
-- CHECKs and removes the two account columns, which are empty (account_no is set only on BANK rows).
LOCK TABLE pos_payment_method, pos_payment, pos_credit_collection, pos_refund_part IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_payment_method WHERE kind = 'BANK') THEN
    RAISE EXCEPTION 'Rollback of slice 1.9 refused: bank payment methods exist';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.mahir19_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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

ALTER TABLE pos_refund_part
  DROP CONSTRAINT pos_refund_part_by_kind,
  ADD CONSTRAINT pos_refund_part_by_kind CHECK ((method_kind = 'CREDIT') = (customer_id IS NOT NULL)
    AND (payout_kind = method_kind OR (payout_kind = 'CASH' AND method_kind IN ('CARD', 'ONLINE')))
    AND (reference IS NULL OR payout_kind IN ('CARD', 'ONLINE')));
ALTER TABLE pos_payment_method
  DROP CONSTRAINT pos_payment_method_account,
  DROP CONSTRAINT pos_payment_method_reference,
  ADD CONSTRAINT pos_payment_method_reference CHECK (kind IN ('CARD', 'ONLINE') OR NOT reference_required),
  DROP COLUMN account_last4,
  DROP COLUMN account_no;
SELECT pg_temp.mahir19_set_values('pos_refund_part', 'pos_refund_part_payout_kind_check', 'payout_kind', ARRAY[]::text[], ARRAY['BANK']);
SELECT pg_temp.mahir19_set_values('pos_refund_part', 'pos_refund_part_method_kind_check', 'method_kind', ARRAY[]::text[], ARRAY['BANK']);
SELECT pg_temp.mahir19_set_values('pos_credit_collection', 'pos_credit_collection_method_kind_check', 'method_kind', ARRAY[]::text[], ARRAY['BANK']);
SELECT pg_temp.mahir19_set_values('pos_payment', 'pos_payment_method_kind_check1', 'method_kind', ARRAY[]::text[], ARRAY['BANK']);
SELECT pg_temp.mahir19_set_values('pos_payment_method', 'pos_payment_method_kind_check', 'kind', ARRAY[]::text[], ARRAY['BANK']);
