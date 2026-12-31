-- Up Migration
-- Mahir 11.1 after CRM-4 (docs/engineering/mahir-11.1-activity-contract.md 5): a customer's birthday without its year and his special
-- days are personal like his phone, so activity_hide() learns the two keys that CRM-4 writes into pos_money_audit: `birthday` (text)
-- and `special_days` (a list of name and day, hidden as a whole, also when it is empty). CRM-3 writes only no_contact_via and
-- no_contact_by, which are not personal. Nothing else changes: no table, no row, no right. activity_log_page() calls the function
-- by name for each row it returns; no view, index or default is built on it, so nothing has to be made anew.
CREATE OR REPLACE FUNCTION activity_hide(p_data jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN jsonb_typeof(p_data) = 'object' THEN p_data || COALESCE((
    SELECT jsonb_object_agg(k.key, '(hidden)'::text) FROM unnest(ARRAY['phone', 'alt_phone', 'landline', 'email', 'date_of_birth', 'birthday', 'special_days', 'ntn', 'contact',
      'contact_phone', 'guest_phone', 'customer_phone', 'allergy', 'preference', 'address_text', 'landmark', 'delivery_address', 'old_address', 'new_address', 'account_no',
      'account_last4', 'reference', 'via', 'session_id', 'storage_path', 'sha256', 'request_key', 'request_hash', 'fingerprint_now', 'basis']) AS k(key)
    WHERE p_data ->> k.key IS NOT NULL), '{}'::jsonb) ELSE p_data END
$$;
-- CREATE OR REPLACE keeps the owner and the (missing) rights but drops the settings: the search_path is pinned again as in 0790.
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION activity_hide(jsonb) SET search_path = %I, pg_temp', current_schema());
END $$;

-- Down Migration
-- The text of 0790. The function then returns the two values again; no version of the backend sends them on (field map).
CREATE OR REPLACE FUNCTION activity_hide(p_data jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN jsonb_typeof(p_data) = 'object' THEN p_data || COALESCE((
    SELECT jsonb_object_agg(k.key, '(hidden)'::text) FROM unnest(ARRAY['phone', 'alt_phone', 'landline', 'email', 'date_of_birth', 'ntn', 'contact',
      'contact_phone', 'guest_phone', 'customer_phone', 'allergy', 'preference', 'address_text', 'landmark', 'delivery_address', 'old_address', 'new_address', 'account_no',
      'account_last4', 'reference', 'via', 'session_id', 'storage_path', 'sha256', 'request_key', 'request_hash', 'fingerprint_now', 'basis']) AS k(key)
    WHERE p_data ->> k.key IS NOT NULL), '{}'::jsonb) ELSE p_data END
$$;
-- CREATE OR REPLACE keeps the owner and the (missing) rights but drops the settings: the search_path is pinned again as in 0790.
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION activity_hide(jsonb) SET search_path = %I, pg_temp', current_schema());
END $$;
