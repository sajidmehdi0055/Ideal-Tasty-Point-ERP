-- Up Migration
-- Mahir parity slice 11.1, Activity and Order trail (docs/engineering/mahir-11.1-activity-contract.md; owner PKQ-274).
-- Read only: one view over the audit tables every module already writes, three read functions, eleven indexes. No table,
-- column, constraint, trigger or row changes; nothing is copied or back-filled.
-- The runtime role may write most audit tables but never read them, and that stays: it gets no right on the view or the
-- tables, only EXECUTE on the functions (runtime-grants.sql), which are SECURITY DEFINER (owner = the migration owner),
-- take a branch, a time range of at most 31 days and a row limit, and run with search_path = this schema, pg_temp last,
-- so a TEMP table of the caller can never stand in for a name they use (PKQ-209). The view binds its tables at creation.

-- 1. Indexes for the newest-first read, only on tables that grow every day and had no index led by the time. None on
-- pos_order_audit, pos_money_audit, menu_audit and identity_audit: theirs serve, so the Counter's inserts cost the same.
CREATE INDEX goods_receipt_audit_activity_idx ON goods_receipt_audit (branch_id, occurred_at DESC, id DESC);
CREATE INDEX purchase_record_audit_activity_idx ON purchase_record_audit (branch_id, occurred_at DESC, id DESC);
CREATE INDEX purchase_order_audit_activity_idx ON purchase_order_audit (branch_id, occurred_at DESC, id DESC);
CREATE INDEX stock_transfer_audit_activity_idx ON stock_transfer_audit (branch_id, occurred_at DESC, id DESC);
CREATE INDEX stock_requisition_audit_activity_idx ON stock_requisition_audit (branch_id, occurred_at DESC, id DESC);
CREATE INDEX stock_count_audit_activity_idx ON stock_count_audit (branch_id, occurred_at DESC, id DESC);
CREATE INDEX production_audit_activity_idx ON production_audit (branch_id, occurred_at DESC, id DESC);
CREATE INDEX wastage_audit_activity_idx ON wastage_audit (branch_id, occurred_at DESC, id DESC);
CREATE INDEX supplier_ledger_audit_activity_idx ON supplier_ledger_audit (branch_id, occurred_at DESC, id DESC);
CREATE INDEX acc_audit_activity_idx ON acc_audit (branch_id, occurred_at DESC, id DESC);
-- Every sale writes a stock_movement_audit row; only opening stock and adjustments (a handful) enter this index.
CREATE INDEX stock_movement_audit_activity_idx ON stock_movement_audit (branch_id, occurred_at DESC, id DESC)
  WHERE after_data ->> 'movement_type' IN ('OPENING', 'ADJUSTMENT');

-- 2. Hides personal and secret values before a row leaves the database: a listed key keeps its place, its value becomes
-- "(hidden)" (null stays null), so the screen can say "Phone changed" without the number. Second line of defence: the
-- API sends only the fields of its own field map (contract 5).
CREATE FUNCTION activity_hide(p_data jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN jsonb_typeof(p_data) = 'object' THEN p_data || COALESCE((
    SELECT jsonb_object_agg(k.key, '(hidden)'::text) FROM unnest(ARRAY['phone', 'alt_phone', 'landline', 'email', 'date_of_birth', 'ntn', 'contact',
      'contact_phone', 'guest_phone', 'customer_phone', 'allergy', 'preference', 'address_text', 'landmark', 'delivery_address', 'old_address', 'new_address', 'account_no',
      'account_last4', 'reference', 'via', 'session_id', 'storage_path', 'sha256', 'request_key', 'request_hash', 'fingerprint_now', 'basis']) AS k(key)
    WHERE p_data ->> k.key IS NOT NULL), '{}'::jsonb) ELSE p_data END
$$;

-- What happened to the extra prices of a deal's choices in one save: [{kind: CHANGED | ADDED | REMOVED, part, name, was, now}].
-- A choice is followed by what it sells (the size), not by its row: a part sent without its id gets new rows. Paired by row
-- id, else by part name and size, else by size (equal extras first). A size that was not in the deal before this save but
-- once was is compared with the last extra it had: taken out at 40 and put back at 90 is a change of the price.
-- Plain loops, and jsonb_array_elements (guessed at 100 rows, jsonb_path_query at 1,000): a deal has a few choices, and a
-- joined statement with too high a guess costs from 30 ms (JIT) to seconds for one row.
CREATE FUNCTION activity_deal_extras(p_branch_id text, p_deal_id uuid, p_at timestamptz, p_before jsonb, p_after jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_was jsonb[] := ARRAY(SELECT o.v || jsonb_build_object('part', p.v ->> 'label') FROM jsonb_array_elements(jsonb_path_query_array(p_before, '$.deal_parts[*]')) WITH ORDINALITY AS p(v, n)
    CROSS JOIN LATERAL jsonb_array_elements(jsonb_path_query_array(p.v, '$.options[*]')) WITH ORDINALITY AS o(v, n) ORDER BY p.n, o.n);
  v_now jsonb[] := ARRAY(SELECT o.v || jsonb_build_object('part', p.v ->> 'label') FROM jsonb_array_elements(jsonb_path_query_array(p_after, '$.deal_parts[*]')) WITH ORDINALITY AS p(v, n)
    CROSS JOIN LATERAL jsonb_array_elements(jsonb_path_query_array(p.v, '$.options[*]')) WITH ORDINALITY AS o(v, n) ORDER BY p.n, o.n);
  v_pair integer[] := array_fill(0, ARRAY[cardinality(v_now)]);
  v_taken boolean[] := array_fill(false, ARRAY[cardinality(v_was)]);
  v_known boolean;
  v_extra numeric;
  v_last numeric;
  v_kind text;
  v_result jsonb := '[]';
BEGIN
  FOR v_step IN 1..4 LOOP
    FOR i IN 1..cardinality(v_now) LOOP
      CONTINUE WHEN v_pair[i] > 0;
      FOR j IN 1..cardinality(v_was) LOOP
        CONTINUE WHEN v_taken[j];
        v_known := CASE v_step
          WHEN 1 THEN v_now[i] ->> 'id' = v_was[j] ->> 'id'
          WHEN 2 THEN v_now[i] ->> 'size_id' = v_was[j] ->> 'size_id' AND v_now[i] ->> 'part' = v_was[j] ->> 'part'
          WHEN 3 THEN v_now[i] ->> 'size_id' = v_was[j] ->> 'size_id' AND (v_now[i] ->> 'extra_price')::numeric = (v_was[j] ->> 'extra_price')::numeric
          ELSE v_now[i] ->> 'size_id' = v_was[j] ->> 'size_id' END;
        IF v_known THEN
          v_pair[i] := j;
          v_taken[j] := true;
          EXIT;
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;
  FOR i IN 1..cardinality(v_now) LOOP
    v_extra := (v_now[i] ->> 'extra_price')::numeric;
    IF v_pair[i] > 0 THEN
      v_last := (v_was[v_pair[i]] ->> 'extra_price')::numeric;
      CONTINUE WHEN v_last = v_extra;
      v_kind := 'CHANGED';
    ELSE
      SELECT EXISTS (SELECT 1 FROM unnest(v_was) AS w(v) WHERE w.v ->> 'size_id' = v_now[i] ->> 'size_id') INTO v_known;
      v_last := NULL;
      IF NOT v_known THEN
        SELECT (o.v ->> 'extra_price')::numeric INTO v_last FROM menu_audit m CROSS JOIN LATERAL jsonb_array_elements(jsonb_path_query_array(m.before_data, '$.deal_parts[*].options[*]')) AS o(v)
        WHERE m.entity_id = p_deal_id AND m.branch_id = p_branch_id AND m.entity_type = 'ITEM' AND m.occurred_at < p_at AND o.v ->> 'size_id' = v_now[i] ->> 'size_id'
        ORDER BY m.occurred_at DESC, ((o.v ->> 'extra_price')::numeric = v_extra) DESC LIMIT 1;
      END IF;
      v_kind := CASE WHEN v_last <> v_extra THEN 'CHANGED' ELSE 'ADDED' END;
      IF v_kind = 'ADDED' THEN v_last := NULL; END IF;
    END IF;
    v_result := v_result || jsonb_build_object('kind', v_kind, 'part', v_now[i] ->> 'part', 'name', concat_ws(' ', v_now[i] ->> 'item_name', NULLIF(v_now[i] ->> 'size_name', '')),
      'was', v_last::text, 'now', v_extra::text);
  END LOOP;
  FOR j IN 1..cardinality(v_was) LOOP
    CONTINUE WHEN v_taken[j];
    v_result := v_result || jsonb_build_object('kind', 'REMOVED', 'part', v_was[j] ->> 'part', 'name', concat_ws(' ', v_was[j] ->> 'item_name', NULLIF(v_was[j] ->> 'size_name', '')),
      'was', v_was[j] ->> 'extra_price', 'now', NULL);
  END LOOP;
  RETURN v_result;
END $$;

-- 3. The one place that says which audit row is shown, in which section, as which kind of work, and what is
-- "Khaas kaam" (contract 3 and 4 give the reasons). Kinds: CREATE, CHANGE, CANCEL, DECIDE, LOGIN; OTHER (prints) has no
-- filter of its own. Rows that repeat another row of the same action are left out here.
CREATE VIEW activity_log AS
SELECT 'pos_order_audit'::text AS source, a.id, a.branch_id, a.occurred_at,
  CASE a.entity_type WHEN 'DAY' THEN 'SHIFTS' ELSE 'ORDERS' END AS section,
  CASE a.action WHEN 'CREATE' THEN 'CREATE' WHEN 'DAY_START' THEN 'CREATE' WHEN 'DAY_CLOSE' THEN 'DECIDE' ELSE 'CHANGE' END AS kind,
  a.action = 'DAY_CLOSE' AS important, a.actor_id::text AS actor_id, a.actor_role, a.entity_type, a.action, a.entity_id,
  a.before_data, a.after_data, NULL::text AS ip
FROM pos_order_audit a WHERE a.action <> 'DONE'
UNION ALL
SELECT 'pos_money_audit', a.id, a.branch_id, a.occurred_at,
  CASE WHEN a.entity_type = 'SHIFT' THEN 'SHIFTS'
       WHEN a.entity_type IN ('CUSTOMER', 'CUSTOMER_ADDRESS', 'COLLECTION', 'CREDIT_REQUEST') THEN 'CUSTOMERS' ELSE 'ORDERS' END,
  CASE WHEN a.entity_type = 'DISCOUNT' AND a.action = 'APPLY' AND a.after_data ->> 'approved_by' IS NOT NULL THEN 'DECIDE'
       WHEN a.action IN ('CANCEL', 'REFUND', 'WITHDRAW', 'REMOVE', 'WRITE_OFF') THEN 'CANCEL'
       WHEN a.action IN ('APPROVE', 'REJECT', 'REVIEW') THEN 'DECIDE'
       WHEN a.action IN ('REPRINT', 'PRINT_UNPAID') THEN 'OTHER'
       WHEN a.action IN ('UPDATE', 'CLOSE', 'DELIVERY_CHARGE', 'DELIVERY_CORRECTION', 'DELIVERED', 'WASTE') THEN 'CHANGE' ELSE 'CREATE' END,
  a.entity_type IN ('CANCELLATION', 'REFUND') OR (a.entity_type = 'DISCOUNT' AND a.action = 'APPLY'),
  a.actor_id::text, a.actor_role, a.entity_type, a.action, a.entity_id, a.before_data, a.after_data, NULL
FROM pos_money_audit a
WHERE a.action NOT IN ('RIDER_PLAN', 'CLOSE_RIDERS_OUT', 'STALE')
  AND NOT (a.entity_type = 'APPROVAL_REQUEST' AND a.action = 'APPROVE')
  AND NOT (a.entity_type = 'CANCELLATION' AND a.after_data ->> 'refund_number' IS NOT NULL)
  AND NOT (a.entity_type = 'DISCOUNT' AND a.action = 'REMOVE' AND a.after_data ->> 'via' IS NOT DISTINCT FROM 'CANCEL')
  AND NOT (a.action = 'DELIVERY_CHARGE' AND a.after_data ->> 'correction_id' IS NOT NULL)
UNION ALL
-- A deal's parts are saved without a PRICES row: when the extra price of what a choice sells differs, the row is a price
-- change (DEAL_PRICE); after_data says which (extra_changes). A bulk edit of prices only repeats its PRICES row.
SELECT 'menu_audit', a.id, a.branch_id, a.occurred_at,
  CASE WHEN a.entity_type IN ('CUSTOMER_GROUP', 'CUSTOMER_LEVEL') THEN 'CUSTOMERS' ELSE 'MENU' END,
  CASE a.action WHEN 'CREATE' THEN 'CREATE' ELSE 'CHANGE' END, x.action IN ('PRICE_CHANGE', 'DEAL_PRICE'),
  a.actor_id, a.actor_role, a.entity_type, x.action, a.entity_id, a.before_data,
  CASE WHEN e.extras IS NULL THEN a.after_data ELSE a.after_data || jsonb_build_object('extra_changes', e.extras) END, NULL
FROM menu_audit a
CROSS JOIN LATERAL (SELECT CASE WHEN a.entity_type = 'ITEM' AND a.action = 'UPDATE' AND a.after_data ? 'deal_parts'
  THEN activity_deal_extras(a.branch_id, a.entity_id, a.occurred_at, a.before_data, a.after_data) END AS extras) e
CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_path_exists(e.extras, '$[*] ? (@.kind == "CHANGED")') THEN 'DEAL_PRICE' ELSE a.action END AS action) x
WHERE (a.import_batch_id IS NULL OR a.action IN ('IMPORT', 'PRICE_CHANGE'))
  AND NOT (a.entity_type = 'BULK_EDIT' AND jsonb_path_exists(a.after_data, '$.cells[*] ? (@.field == "price")')
    AND NOT jsonb_path_exists(a.after_data, '$.cells[*] ? (@.field != "price")'))
UNION ALL
SELECT 'pos_booking_event', a.id, a.branch_id, a.created_at, 'CUSTOMERS',
  CASE WHEN a.action = 'CREATED' THEN 'CREATE' WHEN a.action IN ('CANCELLED', 'NO_SHOW') THEN 'CANCEL' ELSE 'CHANGE' END, false,
  a.created_by::text, NULL, 'BOOKING', a.action, a.booking_id, NULL, a.after_data || jsonb_build_object('note', a.note), NULL
FROM pos_booking_event a
UNION ALL
SELECT 'pos_complaint_event', a.id, a.branch_id, a.created_at, 'CUSTOMERS', CASE WHEN a.event_no = 1 THEN 'CREATE' ELSE 'CHANGE' END, false,
  a.created_by::text, NULL, 'COMPLAINT', CASE WHEN a.event_no = 1 THEN 'CREATE' ELSE 'UPDATE' END, a.complaint_id, NULL,
  jsonb_build_object('status', a.status, 'priority', a.priority, 'assigned_to', a.assigned_to, 'due_at', a.due_at, 'note', a.note), NULL
FROM pos_complaint_event a
UNION ALL
-- The branch of a login row: the actor's, else the person's. A row with neither (an unknown username) is shown only
-- while the installation has one branch. username_attempted is never read; details are named one by one.
SELECT 'identity_audit', a.id, b.branch_id, a.occurred_at, 'USERS',
  CASE WHEN a.event_type = 'USER_CREATED' THEN 'CREATE'
       WHEN a.event_type IN ('USER_UPDATED', 'PERMISSIONS_CHANGED', 'PASSWORD_CHANGED', 'PASSWORD_RESET') THEN 'CHANGE' ELSE 'LOGIN' END,
  a.event_type IN ('LOGIN_FAILED', 'ACCOUNT_LOCKED', 'PERMISSIONS_CHANGED')
    OR (a.event_type = 'USER_UPDATED' AND (a.details -> 'after') ?| ARRAY['role', 'custom_role_id']),
  COALESCE(a.actor_user_id, a.target_user_id)::text, a.actor_role, 'LOGIN', a.event_type, a.target_user_id, NULL,
  jsonb_strip_nulls(jsonb_build_object('reason', a.details -> 'reason', 'source', a.details -> 'source', 'purpose', a.details -> 'purpose',
    'username_format_invalid', a.details -> 'username_format_invalid', 'failed_attempts', a.details -> 'failed_attempts',
    'locked_until', a.details -> 'locked_until', 'sessions_revoked', a.details -> 'sessions_revoked', 'was_locked', a.details -> 'was_locked',
    'quick_test_login', a.details -> 'quick_test_login', 'username', a.details -> 'username', 'display_name', a.details -> 'display_name',
    'role', a.details -> 'role', 'custom_role_name', a.details -> 'custom_role_name', 'scope', a.details -> 'scope', 'action', a.details -> 'action',
    'role_id', a.details -> 'role_id', 'base_role', a.details -> 'base_role', 'added', a.details -> 'added', 'removed', a.details -> 'removed'))
  || CASE WHEN a.event_type IN ('USER_UPDATED', 'PERMISSIONS_CHANGED') THEN jsonb_build_object(
    'before', (SELECT jsonb_object_agg(f.key, f.value) FROM jsonb_each(CASE jsonb_typeof(a.details -> 'before') WHEN 'object' THEN a.details -> 'before' END) f
      WHERE f.key IN ('display_name', 'role', 'active', 'kitchen_location_id', 'pos_department_id', 'custom_role_id', 'custom_role_name', 'name', 'description')),
    'after', (SELECT jsonb_object_agg(f.key, f.value) FROM jsonb_each(CASE jsonb_typeof(a.details -> 'after') WHEN 'object' THEN a.details -> 'after' END) f
      WHERE f.key IN ('display_name', 'role', 'active', 'kitchen_location_id', 'pos_department_id', 'custom_role_id', 'custom_role_name', 'name', 'description')))
  ELSE '{}'::jsonb END, a.ip
FROM identity_audit a
CROSS JOIN LATERAL (
  SELECT COALESCE(a.actor_branch_id, (SELECT u.branch_id FROM app_user u WHERE u.id = a.target_user_id),
    (SELECT CASE WHEN min(u.branch_id) = max(u.branch_id) THEN min(u.branch_id) END FROM app_user u)) AS branch_id) b
WHERE a.event_type NOT IN ('REFRESH_GRACE_USED', 'STATION_ACCESS_REFUSED', 'APPROVER_VERIFIED')
  AND NOT (a.event_type = 'SESSIONS_REVOKED' AND a.details ->> 'reason' IS NOT DISTINCT FROM 'REPLACED_BY_LOGIN')
UNION ALL
-- Stock. A stock adjustment has no audit table: the document (waiting) and its decision are the record. The adjuster's own
-- immediate decision is one row (the decision), not two.
SELECT 'stock_adjustment', a.id, a.branch_id, a.created_at, 'STOCK', 'CREATE', false, a.created_by::text, a.created_role, 'STOCK_ADJUSTMENT', 'CREATE', a.id, NULL,
  jsonb_build_object('adjustment_number', a.adjustment_number, 'location_id', a.location_id, 'line_count', a.line_count), NULL
FROM stock_adjustment a
WHERE NOT EXISTS (SELECT 1 FROM stock_adjustment_decision d WHERE d.adjustment_id = a.id AND d.decided_by = a.created_by)
UNION ALL
SELECT 'stock_adjustment_decision', d.id, d.branch_id, d.decided_at, 'STOCK', CASE WHEN d.decided_by = a.created_by THEN 'CHANGE' ELSE 'DECIDE' END,
  d.decision = 'APPROVED', d.decided_by::text, d.decided_role, 'STOCK_ADJUSTMENT', d.decision, a.id, NULL,
  jsonb_build_object('adjustment_number', a.adjustment_number, 'location_id', a.location_id, 'line_count', a.line_count, 'reason', d.reason,
    'requested_by', a.created_by, 'lines', (SELECT jsonb_agg(jsonb_build_object('item_id', l.item_id, 'base_uom_id', l.base_uom_id, 'direction', l.direction,
        'quantity_base', l.quantity_base::text, 'reason_id', l.reason_id, 'note', l.note, 'balance_after', p.balance_after::text) ORDER BY l.line_no)
      FROM stock_adjustment_line l LEFT JOIN stock_adjustment_posting p ON p.line_id = l.id WHERE l.adjustment_id = a.id)), NULL
FROM stock_adjustment_decision d JOIN stock_adjustment a ON a.id = d.adjustment_id
UNION ALL
-- Movements: every other type is the second row of a sale, receipt, transfer, count, batch, wastage or return.
SELECT 'stock_movement_audit', a.id, a.branch_id, a.occurred_at, 'STOCK', CASE a.after_data ->> 'movement_type' WHEN 'OPENING' THEN 'CREATE' ELSE 'CHANGE' END,
  a.after_data ->> 'movement_type' = 'ADJUSTMENT', a.actor_id, a.actor_role, 'STOCK_MOVEMENT', a.after_data ->> 'movement_type', a.stock_movement_id,
  a.before_data, a.after_data, NULL
FROM stock_movement_audit a
WHERE a.after_data ->> 'movement_type' IN ('OPENING', 'ADJUSTMENT') AND COALESCE(a.after_data ->> 'reason', '') !~* '^\s*stock count cnt-'
  AND NOT EXISTS (SELECT 1 FROM stock_adjustment_posting p WHERE p.stock_movement_id = a.stock_movement_id)
UNION ALL
SELECT 'stock_count_audit', a.id, a.branch_id, a.occurred_at, 'STOCK',
  CASE a.action WHEN 'START' THEN 'CREATE' WHEN 'SUBMIT' THEN 'CHANGE' WHEN 'CANCEL' THEN 'CANCEL' ELSE 'DECIDE' END,
  a.action = 'FINALISE' AND jsonb_path_exists(a.after_data, '$.results[*] ? (@.adjustment_movement_id != null)'),
  a.actor_id, a.actor_role, 'STOCK_COUNT', a.action, a.stock_count_id, a.before_data, a.after_data, NULL
FROM stock_count_audit a WHERE a.action IN ('START', 'SUBMIT', 'SEND_BACK', 'FINALISE', 'CANCEL')
UNION ALL
SELECT 'stock_transfer_audit', a.id, a.branch_id, a.occurred_at, 'STOCK', CASE a.action WHEN 'CREATE' THEN 'CREATE' WHEN 'CANCEL' THEN 'CANCEL' ELSE 'CHANGE' END,
  false, a.actor_id, a.actor_role, 'STOCK_TRANSFER', a.action, a.stock_transfer_id, a.before_data, a.after_data, NULL
FROM stock_transfer_audit a
UNION ALL
SELECT 'stock_requisition_audit', a.id, a.branch_id, a.occurred_at, 'STOCK',
  CASE a.action WHEN 'CREATE' THEN 'CREATE' WHEN 'DECIDE' THEN 'DECIDE' WHEN 'CANCEL' THEN 'CANCEL' ELSE 'CHANGE' END,
  false, a.actor_id, a.actor_role, 'KITCHEN_DEMAND', a.action, a.stock_requisition_id, a.before_data, a.after_data, NULL
FROM stock_requisition_audit a WHERE a.action NOT IN ('SEND', 'TRANSFER_CANCELLED')
UNION ALL
SELECT 'wastage_audit', a.id, a.branch_id, a.occurred_at, 'STOCK', CASE a.action WHEN 'RECORD' THEN 'CREATE' ELSE 'DECIDE' END,
  false, a.actor_id::text, a.actor_role, 'WASTAGE', a.action, a.wastage_id, NULL, a.after_data, NULL
FROM wastage_audit a
WHERE NOT (a.action = 'APPROVE' AND EXISTS (SELECT 1 FROM wastage_audit r WHERE r.wastage_id = a.wastage_id AND r.action = 'RECORD' AND r.actor_id = a.actor_id))
UNION ALL
SELECT 'production_audit', a.id, a.branch_id, a.occurred_at, 'STOCK', CASE WHEN a.action = 'RECORD' THEN 'CREATE' WHEN a.action IN ('CANCEL', 'REVERSE') THEN 'CANCEL' ELSE 'CHANGE' END,
  false, a.actor_id::text, a.actor_role, 'PRODUCTION', a.action, a.batch_id, NULL, a.after_data, NULL
FROM production_audit a
UNION ALL
SELECT 'menu_recipe_audit', a.id, a.branch_id, a.occurred_at, 'STOCK',
  CASE a.action WHEN 'PROPOSE' THEN 'CREATE' WHEN 'ACTIVATE' THEN 'CHANGE' WHEN 'WITHDRAW' THEN 'CANCEL' ELSE 'DECIDE' END,
  false, a.actor_id::text, a.actor_role, 'RECIPE', a.action, a.recipe_id, a.before_data, a.after_data, NULL
FROM menu_recipe_audit a
UNION ALL
SELECT 'inventory_audit', a.id, a.branch_id, a.occurred_at, 'STOCK', CASE a.action WHEN 'CREATE' THEN 'CREATE' ELSE 'CHANGE' END,
  false, a.actor_id, a.actor_role, 'ITEM', a.action, a.item_id, a.before_data, a.after_data, NULL
FROM inventory_audit a
UNION ALL
SELECT 'uom_audit', a.id, a.branch_id, a.occurred_at, 'STOCK', CASE a.action WHEN 'CREATE' THEN 'CREATE' ELSE 'CHANGE' END,
  false, a.actor_id, a.actor_role, 'UOM', a.action, a.uom_id, a.before_data, a.after_data, NULL
FROM uom_audit a
UNION ALL
SELECT 'brand_audit', a.id, a.branch_id, a.occurred_at, 'STOCK', CASE a.action WHEN 'CREATE' THEN 'CREATE' ELSE 'CHANGE' END,
  false, a.actor_id, a.actor_role, 'BRAND', a.action, a.brand_id, a.before_data, a.after_data, NULL
FROM brand_audit a
UNION ALL
SELECT 'pack_variant_audit', a.id, a.branch_id, a.occurred_at, 'STOCK', CASE a.action WHEN 'CREATE' THEN 'CREATE' ELSE 'CHANGE' END,
  false, a.actor_id, a.actor_role, 'PACK', a.action, a.pack_variant_id, a.before_data, a.after_data, NULL
FROM pack_variant_audit a
UNION ALL
SELECT 'item_category_audit', a.id, a.branch_id, a.occurred_at, 'STOCK', CASE a.action WHEN 'CREATE' THEN 'CREATE' ELSE 'CHANGE' END,
  false, a.actor_id, a.actor_role, 'ITEM_CATEGORY', a.action, a.category_id, a.before_data, a.after_data, NULL
FROM item_category_audit a
UNION ALL
SELECT 'recipe_group_audit', a.id, a.branch_id, a.occurred_at, 'STOCK', CASE a.action WHEN 'CREATE' THEN 'CREATE' ELSE 'CHANGE' END,
  false, a.actor_id, a.actor_role, 'RECIPE_GROUP', a.action, a.group_id, a.before_data, a.after_data, NULL
FROM recipe_group_audit a
UNION ALL
SELECT 'stock_location_audit', a.id, a.branch_id, a.occurred_at, 'STOCK', CASE a.action WHEN 'CREATE' THEN 'CREATE' ELSE 'CHANGE' END,
  false, a.actor_id, a.actor_role, 'LOCATION', a.action, a.location_id, a.before_data, a.after_data, NULL
FROM stock_location_audit a
UNION ALL
SELECT 'inventory_setting_audit', a.id, a.branch_id, a.occurred_at, 'STOCK', 'CHANGE',
  false, a.actor_id::text, a.actor_role, 'STOCK_SETTING', 'UPDATE', NULL, a.before_data, a.after_data, NULL
FROM inventory_setting_audit a
UNION ALL
SELECT 'stock_adjustment_reason_audit', a.id, a.branch_id, a.occurred_at, 'STOCK', CASE a.action WHEN 'CREATE' THEN 'CREATE' ELSE 'CHANGE' END,
  false, a.actor_id::text, a.actor_role, 'ADJUSTMENT_REASON', a.action, a.reason_id, a.before_data, a.after_data, NULL
FROM stock_adjustment_reason_audit a WHERE a.action <> 'SEED'
UNION ALL
SELECT 'stock_count_setup_audit', a.id, a.branch_id, a.occurred_at, 'STOCK', CASE a.action WHEN 'CREATE' THEN 'CREATE' ELSE 'CHANGE' END,
  false, a.actor_id::text, a.actor_role, 'COUNT_' || a.entity_type, a.action, a.entity_id, a.before_data, a.after_data, NULL
FROM stock_count_setup_audit a WHERE a.action <> 'SEED'
UNION ALL
-- Purchases. A receipt's rows in purchase_order_audit (RECEIPT) and purchase_record_audit are the same action.
SELECT 'purchase_order_audit', a.id, a.branch_id, a.occurred_at, 'PURCHASES', CASE a.action WHEN 'CREATE' THEN 'CREATE' WHEN 'CANCEL' THEN 'CANCEL' ELSE 'CHANGE' END,
  false, a.actor_id, a.actor_role, 'PURCHASE_ORDER', a.action, a.purchase_order_id, a.before_data, a.after_data, NULL
FROM purchase_order_audit a WHERE a.action <> 'RECEIPT'
UNION ALL
SELECT 'goods_receipt_audit', a.id, a.branch_id, a.occurred_at, 'PURCHASES', 'CREATE',
  false, a.actor_id, a.actor_role, 'GOODS_RECEIPT', a.action, a.goods_receipt_id, a.before_data, a.after_data, NULL
FROM goods_receipt_audit a
UNION ALL
SELECT 'purchase_record_audit', a.id, a.branch_id, a.occurred_at, 'PURCHASES', 'CREATE',
  false, a.actor_id, a.actor_role, 'PURCHASE', a.action, a.purchase_record_id, a.before_data, a.after_data, NULL
FROM purchase_record_audit a WHERE NOT EXISTS (SELECT 1 FROM goods_receipt_line l WHERE l.purchase_record_id = a.purchase_record_id)
UNION ALL
SELECT 'purchase_return_audit', a.id, a.branch_id, a.occurred_at, 'PURCHASES', 'CANCEL',
  false, a.actor_id::text, a.actor_role, 'PURCHASE_RETURN', a.action, a.purchase_return_id, NULL, a.after_data, NULL
FROM purchase_return_audit a
UNION ALL
SELECT 'purchase_demand_audit', a.id, a.branch_id, a.occurred_at, 'PURCHASES', CASE a.action WHEN 'CREATE' THEN 'CREATE' WHEN 'CANCEL' THEN 'CANCEL' ELSE 'DECIDE' END,
  false, a.actor_id::text, a.actor_role, 'PURCHASE_DEMAND', a.action, a.purchase_demand_id, NULL, a.after_data, NULL
FROM purchase_demand_audit a
UNION ALL
SELECT 'repeat_order_audit', a.id, a.branch_id, a.occurred_at, 'PURCHASES',
  CASE a.action WHEN 'REPEAT_CREATE' THEN 'CREATE' WHEN 'DRAFT_CONFIRM' THEN 'DECIDE' WHEN 'DRAFT_SKIP' THEN 'DECIDE' ELSE 'CHANGE' END,
  false, a.actor_id::text, a.actor_role, 'REPEATING_ORDER', a.action, a.repeat_order_id, a.before_data, a.after_data, NULL
FROM repeat_order_audit a
UNION ALL
SELECT 'supplier_audit', a.id, a.branch_id, a.occurred_at, 'PURCHASES', CASE a.action WHEN 'CREATE' THEN 'CREATE' ELSE 'CHANGE' END,
  false, a.actor_id, a.actor_role, 'SUPPLIER', a.action, a.supplier_id, a.before_data, a.after_data, NULL
FROM supplier_audit a
UNION ALL
SELECT 'supplier_price_audit', a.id, a.branch_id, a.occurred_at, 'PURCHASES', CASE a.action WHEN 'PRICE_SET' THEN 'CREATE' ELSE 'CHANGE' END,
  a.action = 'PRICE_CHANGE', a.actor_id::text, a.actor_role, 'SUPPLIER_PRICE', a.action, a.supplier_id, a.before_data, a.after_data, NULL
FROM supplier_price_audit a
UNION ALL
SELECT 'supplier_ledger_audit', a.id, a.branch_id, a.occurred_at, 'PURCHASES',
  CASE WHEN a.action IN ('PAYMENT_CREATE', 'OPENING_SET') THEN 'CREATE' WHEN a.action = 'REVERSAL_CREATE' THEN 'CANCEL'
       WHEN a.action IN ('CHEQUE_CLEAR', 'CHEQUE_BOUNCE', 'OPENING_CORRECT') THEN 'CHANGE' ELSE 'DECIDE' END,
  false, a.actor_id::text, a.actor_role, 'SUPPLIER_LEDGER', a.action, a.supplier_id, a.before_data, a.after_data, NULL
FROM supplier_ledger_audit a
WHERE NOT (a.action IN ('PAYMENT_APPROVE', 'REVERSAL_APPROVE') AND EXISTS (SELECT 1 FROM supplier_ledger_audit c
  WHERE c.entity_id = COALESCE(a.after_data ->> 'payment_id', a.after_data ->> 'reversal_id')::uuid AND c.actor_id = a.actor_id))
UNION ALL
-- Accounting: hand-made entries and settings; an entry the system posts by itself has no person.
SELECT 'acc_audit', a.id, a.branch_id, a.occurred_at, 'ACCOUNTING',
  CASE WHEN a.action IN ('ACCOUNT_CREATE', 'YEAR_CREATE', 'ENTRY_CREATE', 'LINK_CREATE', 'FILE_ADD') THEN 'CREATE' WHEN a.action IN ('ENTRY_APPROVE', 'ENTRY_REJECT') THEN 'DECIDE' ELSE 'CHANGE' END,
  false, a.actor_id::text, a.actor_role, 'ACCOUNTS', a.action, a.entity_id, a.before_data, a.after_data, NULL
FROM acc_audit a WHERE a.actor_id IS NOT NULL;
COMMENT ON VIEW activity_log IS 'Mahir 11.1: the audit tables of every module as one list. Read only through activity_log_page() and activity_log_counts(); no role is granted SELECT.';

-- 4. The checks both functions share (a caller's mistake is an error, never an unbounded read).
CREATE FUNCTION activity_check_range(p_branch_id text, p_from timestamptz, p_to timestamptz, p_sections text[]) RETURNS void LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF p_branch_id IS NULL OR length(btrim(p_branch_id)) = 0 THEN
    RAISE EXCEPTION 'activity: a branch is required' USING ERRCODE = '22023';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR NOT isfinite(p_from) OR NOT isfinite(p_to) OR p_from >= p_to OR p_to - p_from > interval '31 days' THEN
    RAISE EXCEPTION 'activity: a time range of at most 31 days is required' USING ERRCODE = '22023';
  END IF;
  IF p_sections IS NULL OR cardinality(p_sections) = 0 THEN
    RAISE EXCEPTION 'activity: at least one section is required' USING ERRCODE = '22023';
  END IF;
END $$;

-- 5. One page, newest first; keyset (occurred_at, id). Reads back in growing steps (2 hours, 8 hours, 32 hours ...) and
-- stops when the page is full, so a page never reads the whole range unless it must. p_ids: rows about one of these
-- records (the search: the API turns the typed text into ids; the text itself never reaches an audit row).
-- p_hidden: what the person may not see inside his sections, as 'SECTION:ENTITY' or 'SECTION:ENTITY:ACTION' (contract 6).
CREATE FUNCTION activity_log_page(p_branch_id text, p_from timestamptz, p_to timestamptz, p_sections text[], p_hidden text[],
  p_kinds text[], p_important boolean, p_actor_id text, p_ids uuid[], p_before_at timestamptz, p_before_id uuid, p_limit integer)
RETURNS TABLE (source text, id uuid, occurred_at timestamptz, section text, kind text, important boolean, actor_id text, actor_role text,
  entity_type text, action text, entity_id uuid, before_data jsonb, after_data jsonb, ip text)
LANGUAGE plpgsql STABLE SECURITY DEFINER AS $$
DECLARE
  v_high timestamptz := p_to;
  v_low timestamptz;
  v_step interval := interval '2 hours';
  v_left integer := p_limit;
  v_rows integer;
  v_ids text[] := p_ids::text[];
BEGIN
  PERFORM activity_check_range(p_branch_id, p_from, p_to, p_sections);
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 501 THEN
    RAISE EXCEPTION 'activity: a limit of 1 to 501 rows is required' USING ERRCODE = '22023';
  END IF;
  IF (p_before_at IS NULL) <> (p_before_id IS NULL) OR cardinality(p_ids) > 50 THEN
    RAISE EXCEPTION 'activity: a whole cursor and at most 50 records are required' USING ERRCODE = '22023';
  END IF;
  IF cardinality(p_ids) = 0 THEN RETURN; END IF;
  IF p_before_at < v_high THEN v_high := p_before_at + interval '1 microsecond'; END IF;
  WHILE v_left > 0 AND v_high > p_from LOOP
    v_low := greatest(p_from, v_high - v_step);
    RETURN QUERY
      SELECT l.source, l.id, l.occurred_at, l.section, l.kind, l.important, l.actor_id, l.actor_role, l.entity_type, l.action, l.entity_id,
        activity_hide(l.before_data), activity_hide(l.after_data), l.ip
      FROM (
        SELECT v.* FROM activity_log v
        WHERE v.branch_id = p_branch_id AND v.occurred_at >= v_low AND v.occurred_at < v_high AND v.section = ANY (p_sections)
          AND (p_hidden IS NULL OR NOT ARRAY[v.section || ':' || v.entity_type, v.section || ':' || v.entity_type || ':' || v.action] && p_hidden)
          AND (p_kinds IS NULL OR v.kind = ANY (p_kinds)) AND (p_important IS NOT TRUE OR v.important)
          AND (p_actor_id IS NULL OR v.actor_id = p_actor_id)
          AND (p_before_at IS NULL OR (v.occurred_at, v.id) < (p_before_at, p_before_id))
          AND (p_ids IS NULL OR v.entity_id = ANY (p_ids) OR jsonb_path_query_array(v.after_data, '$.** ? (@.type() == "string")') ?| v_ids)
        ORDER BY v.occurred_at DESC, v.id DESC LIMIT v_left) l
      ORDER BY l.occurred_at DESC, l.id DESC;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_left := v_left - v_rows;
    v_high := v_low;
    v_step := v_step * 4;
  END LOOP;
END $$;

-- 6. How many rows each section has in the range (and how many of them are "Khaas kaam"). Figures only.
CREATE FUNCTION activity_log_counts(p_branch_id text, p_from timestamptz, p_to timestamptz, p_sections text[], p_hidden text[],
  p_kinds text[], p_actor_id text)
RETURNS TABLE (section text, total bigint, important bigint) LANGUAGE plpgsql STABLE SECURITY DEFINER AS $$
BEGIN
  PERFORM activity_check_range(p_branch_id, p_from, p_to, p_sections);
  RETURN QUERY
    SELECT v.section, count(*), count(*) FILTER (WHERE v.important) FROM activity_log v
    WHERE v.branch_id = p_branch_id AND v.occurred_at >= p_from AND v.occurred_at < p_to AND v.section = ANY (p_sections)
      AND (p_hidden IS NULL OR NOT ARRAY[v.section || ':' || v.entity_type, v.section || ':' || v.entity_type || ':' || v.action] && p_hidden)
      AND (p_kinds IS NULL OR v.kind = ANY (p_kinds)) AND (p_actor_id IS NULL OR v.actor_id = p_actor_id)
    GROUP BY v.section;
END $$;

-- 7. Order trail: the things the order's history cannot know, because only audit rows hold them: each reprint of the
-- paid bill, each take-back of a kitchen Ready, and each Ready of which a line was taken back later (the history has only
-- the Ready that stands). Who, when, and which lines; no other data.
CREATE FUNCTION activity_order_events(p_branch_id text, p_order_id uuid)
RETURNS TABLE (id uuid, occurred_at timestamptz, kind text, actor_id uuid, department_id uuid, copy_no integer, batch_no integer, line_ids uuid[])
LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT a.id, a.occurred_at, 'BILL_REPRINTED', a.actor_id, NULL::uuid, (a.after_data ->> 'reprint_no')::integer, NULL::integer, NULL::uuid[]
  FROM pos_bill b JOIN pos_money_audit a ON a.entity_id = b.id AND a.entity_type = 'BILL' AND a.action = 'REPRINT'
  WHERE b.order_id = p_order_id AND b.branch_id = p_branch_id AND a.branch_id = p_branch_id
  UNION ALL
  SELECT a.id, a.occurred_at, CASE a.action WHEN 'RECALL' THEN 'READY_TAKEN_BACK' ELSE 'READY_BEFORE_TAKE_BACK' END, a.actor_id, t.department_id, NULL,
    t.batch_no::integer, a.line_ids
  FROM kds_ticket t JOIN kds_ticket_audit a ON a.ticket_id = t.id
  WHERE t.order_id = p_order_id AND t.branch_id = p_branch_id AND a.branch_id = p_branch_id
    AND (a.action = 'RECALL' OR (a.action IN ('READY', 'HANDOVER_READY') AND EXISTS (SELECT 1 FROM kds_ticket_audit c
      WHERE c.ticket_id = a.ticket_id AND c.action = 'RECALL' AND c.occurred_at > a.occurred_at AND c.line_ids && a.line_ids)))
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['activity_hide(jsonb)', 'activity_deal_extras(text, uuid, timestamptz, jsonb, jsonb)', 'activity_check_range(text, timestamptz, timestamptz, text[])',
    'activity_log_page(text, timestamptz, timestamptz, text[], text[], text[], boolean, text, uuid[], timestamptz, uuid, integer)',
    'activity_log_counts(text, timestamptz, timestamptz, text[], text[], text[], text)', 'activity_order_events(text, uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %I, pg_temp', f, current_schema());
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;

-- Down Migration
-- Nothing is stored by this migration, so no history can be lost. Refuses (and changes nothing) while activity.view is given
-- to or blocked for a person, or is in a role's or custom role's list: an Owner removes it first. Roll the backend back first.
LOCK TABLE user_permission_override, role_permission, custom_role_permission IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code = 'activity.view')
     OR EXISTS (SELECT 1 FROM role_permission WHERE permission_code = 'activity.view')
     OR EXISTS (SELECT 1 FROM custom_role_permission WHERE permission_code = 'activity.view') THEN
    RAISE EXCEPTION 'Rollback of slice 11.1 refused: a person, a role or a custom role holds activity.view; an Owner must remove it first';
  END IF;
END $$;
DROP FUNCTION activity_order_events(text, uuid);
DROP FUNCTION activity_log_counts(text, timestamptz, timestamptz, text[], text[], text[], text);
DROP FUNCTION activity_log_page(text, timestamptz, timestamptz, text[], text[], text[], boolean, text, uuid[], timestamptz, uuid, integer);
DROP FUNCTION activity_check_range(text, timestamptz, timestamptz, text[]);
DROP VIEW activity_log;
DROP FUNCTION activity_deal_extras(text, uuid, timestamptz, jsonb, jsonb);
DROP FUNCTION activity_hide(jsonb);
DROP INDEX goods_receipt_audit_activity_idx, purchase_record_audit_activity_idx, purchase_order_audit_activity_idx, stock_transfer_audit_activity_idx,
  stock_requisition_audit_activity_idx, stock_count_audit_activity_idx, production_audit_activity_idx, wastage_audit_activity_idx,
  supplier_ledger_audit_activity_idx, acc_audit_activity_idx, stock_movement_audit_activity_idx;
