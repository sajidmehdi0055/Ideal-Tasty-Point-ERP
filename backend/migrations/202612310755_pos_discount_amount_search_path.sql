-- Up Migration

-- Security review of the joint merge 2026-12-30. The CHECK pos_discount_money calls pos_discount_amount(), which calls
-- pos_bill_tax() by its bare name. pg_restore and the live copy (ADR-0028, logical replication) write rows with an empty
-- search_path: with one discount row a backup did not restore and the copy stopped. The function now names its own
-- schema. No figure changes.
DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION pos_discount_amount(numeric, text, numeric) SET search_path = %I, pg_temp', current_schema());
END $$;

-- Down Migration

ALTER FUNCTION pos_discount_amount(numeric, text, numeric) RESET search_path;
