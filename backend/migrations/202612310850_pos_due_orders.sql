-- Up Migration
-- UI Counter 7, the "Due" button (docs/engineering/ui-counter-7-due-order-contract.md; owner PKQ-338, PKQ-378). Additive: one
-- table, one view, one test function, small triggers, one value more in three value lists, one account per existing chart. No
-- existing order, bill, hand-over or posted entry is changed.
-- Big functions learn "Due" by a patch of their text in the database, not by a copy of it here: feat/mahir-11.3 (0820)
-- re-creates four of them, and a copy would undo one of the two. A patch whose place is not found exactly stops the migration.

-- 0. Helpers of this migration only.
CREATE FUNCTION pg_temp.uic7_patch(p_function regproc, p_old text, p_new text, p_many boolean DEFAULT false) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  def text := pg_get_functiondef(p_function);
  found integer := (length(def) - length(replace(def, p_old, ''))) / length(p_old);
BEGIN
  IF found = 0 OR (found > 1 AND NOT p_many) THEN
    RAISE EXCEPTION 'Patch of %: its place stands % times: %', p_function, found, p_old;
  END IF;
  EXECUTE replace(def, p_old, p_new);
END $$;
-- One value more (or less) in a CHECK that is a plain list of texts.
CREATE FUNCTION pg_temp.uic7_value(p_table regclass, p_constraint text, p_value text, p_add boolean) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  def text := (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c WHERE c.conrelid = p_table AND c.conname = p_constraint);
  item text := quote_literal(p_value) || '::text, ';
BEGIN
  IF def IS NULL OR def !~ '^CHECK \(\([a-z_]+ = ANY \(ARRAY\[' OR (position(item IN def) > 0) = p_add THEN
    RAISE EXCEPTION 'Constraint % of % is not the list expected: %', p_constraint, p_table, def;
  END IF;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I %s', p_table, p_constraint, p_constraint,
    CASE WHEN p_add THEN replace(def, 'ARRAY[', 'ARRAY[' || item) ELSE replace(def, item, '') END);
END $$;

-- 1. One row per press of "Due"; "Due se nikalein" closes the row (removed_*), a later press writes a new one. The amount is
--    fixed like a rider slip's: the order's bill of that moment, stamped by the guard. Never deleted.
CREATE TABLE pos_order_due (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  order_id uuid NOT NULL,
  customer_name text NOT NULL CHECK (char_length(customer_name) BETWEEN 1 AND 60 AND customer_name = btrim(customer_name)),
  customer_phone text CHECK (customer_phone ~ '^[+]?[0-9][0-9 -]{5,18}[0-9]$'),
  subtotal numeric(14,2) NOT NULL,
  cancelled_total numeric(14,2) NOT NULL,
  discount_total numeric(14,2) NOT NULL,
  delivery_charge numeric(14,2) NOT NULL,
  tax_mode text,
  tax_amount numeric(14,2) NOT NULL,
  amount_due numeric(14,2) NOT NULL CONSTRAINT pos_order_due_amount CHECK (amount_due > 0),
  marked_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  marked_at timestamptz NOT NULL,
  removed_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  removed_at timestamptz,
  CONSTRAINT pos_order_due_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_due_removed CHECK ((removed_by IS NULL) = (removed_at IS NULL))
);
CREATE UNIQUE INDEX pos_order_due_one_open ON pos_order_due (order_id) WHERE removed_at IS NULL;
CREATE INDEX pos_order_due_order_idx ON pos_order_due (order_id);
CREATE INDEX pos_order_due_marked_idx ON pos_order_due (branch_id, marked_at);

-- The one test: is this order waiting in Due orders now? Payment and a whole cancellation end it by themselves.
CREATE FUNCTION pos_order_is_due(p_order_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM pos_order_due d JOIN pos_order o ON o.id = d.order_id
    WHERE d.order_id = p_order_id AND d.removed_at IS NULL AND o.paid_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = o.id AND c.scope = 'ORDER'))
$$;

-- Lock order (pos-5 2.4): business day, (rider,) order, setting. The service takes them first; these are the backstop.
CREATE FUNCTION pos_guard_order_due() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o record;
  st record;
  base numeric(14,2);
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.removed_at IS NOT NULL OR NEW.removed_by IS NULL
       OR (to_jsonb(NEW) - ARRAY['removed_by', 'removed_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['removed_by', 'removed_at']) THEN
      RAISE EXCEPTION 'A Due order is only taken out of Due, once';
    END IF;
    -- FOR SHARE: a day close waits for this, or this for the close.
    PERFORM 1 FROM pos_order x JOIN pos_business_day d ON d.id = x.business_day_id WHERE x.id = NEW.order_id AND d.status = 'OPEN' FOR SHARE OF d;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'ORDER_DAY_CLOSED: an order is taken out of Due only while its business day is open';
    END IF;
    PERFORM 1 FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
    IF NOT pos_order_is_due(NEW.order_id) THEN
      RAISE EXCEPTION 'ORDER_NOT_DUE: a paid or cancelled order is not taken out of Due';
    END IF;
    PERFORM pos_check_money_actor(NEW.removed_by);
    NEW.removed_at := clock_timestamp();
    RETURN NEW;
  END IF;
  PERFORM 1 FROM pos_business_day WHERE branch_id = NEW.branch_id AND status = 'OPEN' FOR SHARE;
  SELECT order_type, paid_at, items_total, customer_name, customer_phone INTO o FROM pos_order WHERE id = NEW.order_id AND branch_id = NEW.branch_id FOR UPDATE;
  IF NOT FOUND OR o.paid_at IS NOT NULL OR EXISTS (SELECT 1 FROM pos_cancellation WHERE order_id = NEW.order_id AND scope = 'ORDER')
     OR EXISTS (SELECT 1 FROM pos_rider_handover WHERE order_id = NEW.order_id AND status = 'WRITTEN_OFF') THEN
    RAISE EXCEPTION 'Only an unpaid order that is not cancelled or written off is put in Due';
  END IF;
  IF o.order_type = 'MARKET_DELIVERY' THEN
    RAISE EXCEPTION 'A Market Delivery order is on its customer''s account only (PKQ-104)';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_approval_request WHERE order_id = NEW.order_id AND status = 'PENDING')
     OR EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'An order with a request waiting for approval is not put in Due';
  END IF;
  PERFORM pos_check_money_actor(NEW.marked_by);
  -- The order's own name and phone stand; a typed one is only for an order without.
  NEW.customer_name := COALESCE(o.customer_name, NEW.customer_name);
  NEW.customer_phone := COALESCE(o.customer_phone, NEW.customer_phone);
  -- FOR SHARE: a tax change waits for this row, and is then refused by the setting's guard.
  SELECT tax_mode, tax_rate INTO st FROM pos_setting WHERE branch_id = NEW.branch_id FOR SHARE;
  NEW.subtotal := o.items_total;
  NEW.cancelled_total := pos_order_cancelled_total(NEW.order_id);
  NEW.discount_total := pos_order_discount_total(NEW.order_id);
  NEW.delivery_charge := pos_order_delivery_charge(NEW.order_id);
  base := NEW.subtotal - NEW.cancelled_total + NEW.delivery_charge - NEW.discount_total;
  NEW.tax_mode := st.tax_mode;
  NEW.tax_amount := COALESCE(pos_bill_tax(base, st.tax_mode, st.tax_rate), 0);
  NEW.amount_due := base + CASE WHEN NEW.tax_mode = 'EXCLUSIVE' THEN NEW.tax_amount ELSE 0 END;
  NEW.marked_at := clock_timestamp();
  NEW.removed_by := NULL;
  NEW.removed_at := NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_order_due_guard BEFORE INSERT OR UPDATE ON pos_order_due FOR EACH ROW EXECUTE FUNCTION pos_guard_order_due();
CREATE TRIGGER pos_order_due_no_delete BEFORE DELETE ON pos_order_due FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_order_due_no_truncate BEFORE TRUNCATE ON pos_order_due FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 2. Out with a rider: Due ends the hand-over (new end state DUE) in the same statement, so the bill is never on both. The
--    big hand-over guard is not touched: it no longer sees this one step, which has its own small guard.
SELECT pg_temp.uic7_value('pos_rider_handover', 'pos_rider_handover_status_check', 'DUE', true);
ALTER TABLE pos_rider_handover DROP CONSTRAINT pos_rider_handover_closed,
  ADD CONSTRAINT pos_rider_handover_closed CHECK ((status = 'CANCELLED') = (cancellation_id IS NOT NULL)
    AND (status = 'WRITTEN_OFF') = (writeoff_id IS NOT NULL) AND (status IN ('CANCELLED', 'WRITTEN_OFF', 'DUE')) = (closed_at IS NOT NULL));
CREATE FUNCTION pos_guard_handover_to_due() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.status <> 'OUT' OR OLD.paid_before
     OR (to_jsonb(NEW) - ARRAY['status', 'closed_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'closed_at'])
     OR NOT pos_order_is_due(NEW.order_id) THEN
    RAISE EXCEPTION 'Only an unpaid hand-over that is out ends as DUE, with its order put in Due';
  END IF;
  NEW.closed_at := clock_timestamp();
  RETURN NEW;
END $$;
DROP TRIGGER pos_rider_handover_guard ON pos_rider_handover;
CREATE TRIGGER pos_rider_handover_guard BEFORE INSERT OR UPDATE ON pos_rider_handover
FOR EACH ROW WHEN (NEW.status <> 'DUE') EXECUTE FUNCTION pos_guard_rider_handover();
CREATE TRIGGER pos_rider_handover_due_guard BEFORE INSERT OR UPDATE ON pos_rider_handover
FOR EACH ROW WHEN (NEW.status = 'DUE') EXECUTE FUNCTION pos_guard_handover_to_due();
CREATE FUNCTION pos_order_due_ends_handover() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE pos_rider_handover SET status = 'DUE' WHERE order_id = NEW.order_id AND status = 'OUT';
  RETURN NULL;
END $$;
CREATE TRIGGER pos_order_due_ends_handover AFTER INSERT ON pos_order_due FOR EACH ROW EXECUTE FUNCTION pos_order_due_ends_handover();

-- 3. While an order is in Due its amount stays: no items, discount, charge or area change, part cancellation or hand-over (as
--    for an order out with a rider). Payment and a whole cancellation go on as today.
CREATE FUNCTION pos_guard_order_not_due() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pos_order_is_due(COALESCE(to_jsonb(NEW) ->> 'order_id', to_jsonb(NEW) ->> 'id')::uuid) THEN
    RAISE EXCEPTION 'ORDER_IS_DUE: this order is in Due orders; take it out of Due first';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_order_not_due BEFORE UPDATE OF last_batch_no ON pos_order
FOR EACH ROW WHEN (NEW.last_batch_no <> OLD.last_batch_no) EXECUTE FUNCTION pos_guard_order_not_due();
CREATE TRIGGER pos_discount_not_due BEFORE INSERT OR UPDATE ON pos_discount FOR EACH ROW EXECUTE FUNCTION pos_guard_order_not_due();
CREATE TRIGGER pos_delivery_charge_change_not_due BEFORE INSERT ON pos_delivery_charge_change FOR EACH ROW EXECUTE FUNCTION pos_guard_order_not_due();
CREATE TRIGGER pos_order_delivery_correction_not_due BEFORE INSERT ON pos_order_delivery_correction
FOR EACH ROW EXECUTE FUNCTION pos_guard_order_not_due();
CREATE TRIGGER pos_rider_handover_not_due BEFORE INSERT ON pos_rider_handover FOR EACH ROW EXECUTE FUNCTION pos_guard_order_not_due();
CREATE TRIGGER pos_cancellation_not_due BEFORE INSERT ON pos_cancellation
FOR EACH ROW WHEN (NEW.scope = 'LINES') EXECUTE FUNCTION pos_guard_order_not_due();

-- 4. PKQ-378: the day closes over a Due order, and a Due order of a closed day is paid in the shift of today. The tax setting
--    waits for Due orders as it does for bills out with riders (their amount is fixed); 11.3 asks the same in a second guard.
SELECT pg_temp.uic7_patch('pos_guard_business_day', $q$AND NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = o.id AND c.scope = 'ORDER')) THEN$q$,
  $q$AND NOT pos_order_is_due(o.id) AND NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = o.id AND c.scope = 'ORDER')) THEN$q$);
SELECT pg_temp.uic7_patch('pos_guard_bill', $q$IF ord.day_status IS DISTINCT FROM 'OPEN' AND NOT (NEW.rider_settlement_id$q$,
  $q$IF ord.day_status IS DISTINCT FROM 'OPEN' AND NOT pos_order_is_due(NEW.order_id) AND NOT (NEW.rider_settlement_id$q$);
SELECT pg_temp.uic7_patch('pos_guard_credit_request', $q$IF o.day_status IS DISTINCT FROM 'OPEN' THEN$q$,
  $q$IF o.day_status IS DISTINCT FROM 'OPEN' AND NOT pos_order_is_due(NEW.order_id) THEN$q$);
SELECT pg_temp.uic7_patch(p.oid::regproc, $q$EXISTS (SELECT 1 FROM pos_rider_handover WHERE branch_id = NEW.branch_id AND status = 'OUT' AND NOT paid_before)$q$,
  $q$(EXISTS (SELECT 1 FROM pos_rider_handover WHERE branch_id = NEW.branch_id AND status = 'OUT' AND NOT paid_before)
      OR EXISTS (SELECT 1 FROM pos_order_due d WHERE d.branch_id = NEW.branch_id AND d.removed_at IS NULL AND pos_order_is_due(d.order_id)))$q$)
FROM pg_proc p WHERE p.pronamespace = current_schema()::regnamespace AND p.proname IN ('pos_guard_setting_riders', 'pos_guard_method_tax_group');

-- 5. What an order owes by a paper with a fixed amount, one row per order at most: the rider's slip, or its place in Due.
--    A Due order that was out with a rider first keeps the rider and the time he took it (due_at - return_minutes);
--    closed_at is when it went into Due. An order paid out of Due and then handed to a rider is on the rider's slip alone. The reports and the accounts read hand-overs through this view, so the sale of a Due
--    order counts in the order's own day and its money in the day it is paid, exactly as for a rider's order (PKQ-43).
CREATE VIEW pos_order_slip AS
SELECT h.id, h.branch_id, h.order_id, h.rider_id, h.due_at, h.return_minutes, h.paid_before, h.subtotal, h.cancelled_total, h.discount_total,
       h.delivery_charge, h.tax_mode, h.tax_amount, h.amount_due, h.status, h.settled_at, h.closed_at, h.cancellation_id
FROM pos_rider_handover h WHERE h.status <> 'DUE'
UNION ALL
SELECT d.id, d.branch_id, d.order_id, h.rider_id, COALESCE(h.due_at, d.marked_at), COALESCE(h.return_minutes, 0), false, d.subtotal, d.cancelled_total, d.discount_total,
       d.delivery_charge, d.tax_mode, d.tax_amount, d.amount_due, 'DUE', NULL, d.marked_at, NULL
FROM pos_order_due d LEFT JOIN pos_rider_handover h ON h.order_id = d.order_id
WHERE d.removed_at IS NULL AND (h.id IS NULL OR h.status = 'DUE');

-- 6. Accounts (10.3): the customer owes a Due order, not the rider. A new system account DUE_ORDERS, without a name on its lines
--    (a Due order may have a typed name only); a chart that exists gets it now, a new one from the chart seed.
SELECT pg_temp.uic7_value('acc_account', 'acc_account_system_key_check', 'DUE_ORDERS', true);
INSERT INTO acc_account (id, branch_id, code, name, account_group, system_key, hand_allowed, party_kind, created_by)
SELECT gen_random_uuid(), a.branch_id,
  (SELECT n::text FROM generate_series(1240, 1299) n WHERE NOT EXISTS (SELECT 1 FROM acc_account x WHERE x.branch_id = a.branch_id AND x.code = n::text) ORDER BY n LIMIT 1),
  'Due orders ka paisa' || CASE WHEN EXISTS (SELECT 1 FROM acc_account x WHERE x.branch_id = a.branch_id AND lower(x.name) = 'due orders ka paisa') THEN ' (khud)' ELSE '' END,
  'ASSET', 'DUE_ORDERS', false, NULL,
  (SELECT u.id FROM app_user u WHERE u.branch_id = a.branch_id AND u.role = 'OWNER' AND u.active ORDER BY u.id = a.created_by DESC, u.id LIMIT 1)
FROM acc_account a WHERE a.system_key = 'CUSTOMERS';

-- (Each patch leaves a function that is valid by itself: PostgreSQL checks it at once.) The day's facts: ..._OWED = owed in Due orders (no rider named), ..._DUE = owed by the rider, as at the close; RIDER_TO_DUE = an
-- order of an earlier day that left its rider for Due since the last close.
SELECT pg_temp.uic7_patch('pos_accounts_day_read', $q$) x JOIN pos_rider_handover h ON h.id = x.id$q$, $q$) x CROSS JOIN t JOIN pos_rider_handover h ON h.id = x.id$q$);
SELECT pg_temp.uic7_patch('pos_accounts_day_read', $q$SELECT x.part, h.rider_id, h.subtotal$q$,
  $q$SELECT x.part, CASE WHEN h.status = 'DUE' AND h.closed_at <= t.at THEN NULL ELSE h.rider_id END AS rider_id, h.subtotal$q$);
SELECT pg_temp.uic7_patch('pos_accounts_day_read', $q$ON h.cancellation_id = c.id$q$, $q$ON h.order_id = o.id AND (h.cancellation_id = c.id OR h.status = 'DUE')$q$);
SELECT pg_temp.uic7_patch('pos_accounts_day_read', $q$WHERE NOT b.own_day GROUP BY h.rider_id$q$, $q$WHERE NOT b.own_day GROUP BY 1, 5$q$);
SELECT pg_temp.uic7_patch('pos_accounts_day_read', $q$SELECT 'EARLIER_DUE', NULL, NULL, NULL, h.rider_id,$q$,
  $q$SELECT CASE h.status WHEN 'DUE' THEN 'EARLIER_OWED' ELSE 'EARLIER_DUE' END, NULL, NULL, NULL, CASE WHEN h.status <> 'DUE' THEN h.rider_id END,$q$);
SELECT pg_temp.uic7_patch('pos_accounts_day_read', $q$SELECT part || '_DUE', NULL, NULL, NULL, rider_id, NULL, NULL, NULL, sum(total) FROM slips GROUP BY part, rider_id$q$,
  $q$SELECT part || CASE WHEN rider_id IS NULL THEN '_OWED' ELSE '_DUE' END, NULL, NULL, NULL, rider_id, NULL, NULL, NULL, sum(total) FROM slips GROUP BY part, rider_id
    UNION ALL
    SELECT 'RIDER_TO_DUE', NULL, NULL, NULL, h.rider_id, NULL, NULL, NULL, sum(h.amount_due)
    FROM t JOIN pos_rider_handover h ON h.branch_id = t.branch_id AND h.status = 'DUE' AND h.closed_at > t.since AND h.closed_at <= t.at AND h.rider_id IS NOT NULL
    JOIN pos_order o ON o.id = h.order_id AND o.business_day_id <> t.id GROUP BY h.rider_id$q$);
SELECT pg_temp.uic7_patch('pos_accounts_day_read', $q$JOIN pos_rider_handover h$q$, $q$JOIN pos_order_slip h$q$, true);
SELECT pg_temp.uic7_patch('acc_counter_day_lines', $q$('EARLIER_DUE', 'C3', 'RIDER_CASH', -1, true, false),$q$,
  $q$('EARLIER_DUE', 'C3', 'RIDER_CASH', -1, true, false), ('EARLIER_OWED', 'C3', 'DUE_ORDERS', -1, false, false),
      ('OUT_OWED', 'C2', 'DUE_ORDERS', 1, false, false), ('CANCEL_OWED', 'C4', 'DUE_ORDERS', -1, false, false),
      ('RIDER_TO_DUE', 'C16', 'DUE_ORDERS', 1, false, false), ('RIDER_TO_DUE', 'C16', 'RIDER_CASH', -1, true, false),$q$);
-- What the opening balances take over: the Due orders waiting at that close.
SELECT pg_temp.uic7_patch('pos_accounts_opening_read', $q$SELECT 'RIDER_DEBT', r.id, r.name,$q$,
  $q$SELECT 'DUE_ORDERS', NULL, NULL, sum(h.amount_due), NULL
    FROM t JOIN pos_order_slip h ON h.branch_id = p_branch_id AND h.status = 'DUE' AND h.closed_at <= t.at
    WHERE NOT EXISTS (SELECT 1 FROM pos_bill b WHERE b.order_id = h.order_id AND b.paid_at <= t.at)
      AND NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = h.order_id AND c.scope = 'ORDER' AND c.created_at <= t.at)
    UNION ALL
    SELECT 'RIDER_DEBT', r.id, r.name,$q$);

-- 7. Money audit: DUE_ORDER / CREATE (put in Due) and UPDATE (taken out); pos_money_audit_action allows both already.
SELECT pg_temp.uic7_value('pos_money_audit', 'pos_money_audit_entity_type_check', 'DUE_ORDER', true);

-- 8. The new functions name their schema, as 0820's do (a TEMP table of the same name does not stand in front).
DO $$ DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['pos_order_is_due(uuid)', 'pos_guard_order_due()', 'pos_guard_handover_to_due()', 'pos_order_due_ends_handover()', 'pos_guard_order_not_due()'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %I, pg_temp', f, current_schema());
  END LOOP;
END $$;

DROP FUNCTION pg_temp.uic7_patch(regproc, text, text, boolean);
DROP FUNCTION pg_temp.uic7_value(regclass, text, text, boolean);

-- Down Migration
-- Refuses (and changes nothing) once an order was put in Due or a chart of accounts holds the Due account: neither is ever deleted.
-- Otherwise every patch is taken back word for word and what this file added is removed. With data: go forward with a new migration.
LOCK TABLE pos_order_due, pos_rider_handover, pos_money_audit, acc_account IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pos_order_due) OR EXISTS (SELECT 1 FROM pos_money_audit WHERE entity_type = 'DUE_ORDER') OR EXISTS (SELECT 1 FROM acc_account WHERE system_key = 'DUE_ORDERS') THEN
    RAISE EXCEPTION 'Rollback of UI Counter 7 refused: Due orders or the account of Due orders exist';
  END IF;
END $$;
CREATE FUNCTION pg_temp.uic7_patch(p_function regproc, p_old text, p_new text, p_many boolean DEFAULT false) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  def text := pg_get_functiondef(p_function);
  found integer := (length(def) - length(replace(def, p_old, ''))) / length(p_old);
BEGIN
  IF found = 0 OR (found > 1 AND NOT p_many) THEN
    RAISE EXCEPTION 'Patch of %: its place stands % times: %', p_function, found, p_old;
  END IF;
  EXECUTE replace(def, p_old, p_new);
END $$;
-- One value more (or less) in a CHECK that is a plain list of texts.
CREATE FUNCTION pg_temp.uic7_value(p_table regclass, p_constraint text, p_value text, p_add boolean) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  def text := (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c WHERE c.conrelid = p_table AND c.conname = p_constraint);
  item text := quote_literal(p_value) || '::text, ';
BEGIN
  IF def IS NULL OR def !~ '^CHECK \(\([a-z_]+ = ANY \(ARRAY\[' OR (position(item IN def) > 0) = p_add THEN
    RAISE EXCEPTION 'Constraint % of % is not the list expected: %', p_constraint, p_table, def;
  END IF;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I %s', p_table, p_constraint, p_constraint,
    CASE WHEN p_add THEN replace(def, 'ARRAY[', 'ARRAY[' || item) ELSE replace(def, item, '') END);
END $$;
SELECT pg_temp.uic7_value('pos_money_audit', 'pos_money_audit_entity_type_check', 'DUE_ORDER', false);
SELECT pg_temp.uic7_value('acc_account', 'acc_account_system_key_check', 'DUE_ORDERS', false);
SELECT pg_temp.uic7_patch('pos_accounts_opening_read', $q$SELECT 'DUE_ORDERS', NULL, NULL, sum(h.amount_due), NULL
    FROM t JOIN pos_order_slip h ON h.branch_id = p_branch_id AND h.status = 'DUE' AND h.closed_at <= t.at
    WHERE NOT EXISTS (SELECT 1 FROM pos_bill b WHERE b.order_id = h.order_id AND b.paid_at <= t.at)
      AND NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = h.order_id AND c.scope = 'ORDER' AND c.created_at <= t.at)
    UNION ALL
    SELECT 'RIDER_DEBT', r.id, r.name,$q$,
  $q$SELECT 'RIDER_DEBT', r.id, r.name,$q$);
SELECT pg_temp.uic7_patch('acc_counter_day_lines', $q$('EARLIER_DUE', 'C3', 'RIDER_CASH', -1, true, false), ('EARLIER_OWED', 'C3', 'DUE_ORDERS', -1, false, false),
      ('OUT_OWED', 'C2', 'DUE_ORDERS', 1, false, false), ('CANCEL_OWED', 'C4', 'DUE_ORDERS', -1, false, false),
      ('RIDER_TO_DUE', 'C16', 'DUE_ORDERS', 1, false, false), ('RIDER_TO_DUE', 'C16', 'RIDER_CASH', -1, true, false),$q$,
  $q$('EARLIER_DUE', 'C3', 'RIDER_CASH', -1, true, false),$q$);
SELECT pg_temp.uic7_patch('pos_accounts_day_read', $q$JOIN pos_order_slip h$q$,
  $q$JOIN pos_rider_handover h$q$, true);
SELECT pg_temp.uic7_patch('pos_accounts_day_read', $q$SELECT part || CASE WHEN rider_id IS NULL THEN '_OWED' ELSE '_DUE' END, NULL, NULL, NULL, rider_id, NULL, NULL, NULL, sum(total) FROM slips GROUP BY part, rider_id
    UNION ALL
    SELECT 'RIDER_TO_DUE', NULL, NULL, NULL, h.rider_id, NULL, NULL, NULL, sum(h.amount_due)
    FROM t JOIN pos_rider_handover h ON h.branch_id = t.branch_id AND h.status = 'DUE' AND h.closed_at > t.since AND h.closed_at <= t.at AND h.rider_id IS NOT NULL
    JOIN pos_order o ON o.id = h.order_id AND o.business_day_id <> t.id GROUP BY h.rider_id$q$,
  $q$SELECT part || '_DUE', NULL, NULL, NULL, rider_id, NULL, NULL, NULL, sum(total) FROM slips GROUP BY part, rider_id$q$);
SELECT pg_temp.uic7_patch('pos_accounts_day_read', $q$SELECT CASE h.status WHEN 'DUE' THEN 'EARLIER_OWED' ELSE 'EARLIER_DUE' END, NULL, NULL, NULL, CASE WHEN h.status <> 'DUE' THEN h.rider_id END,$q$,
  $q$SELECT 'EARLIER_DUE', NULL, NULL, NULL, h.rider_id,$q$);
SELECT pg_temp.uic7_patch('pos_accounts_day_read', $q$WHERE NOT b.own_day GROUP BY 1, 5$q$,
  $q$WHERE NOT b.own_day GROUP BY h.rider_id$q$);
SELECT pg_temp.uic7_patch('pos_accounts_day_read', $q$ON h.order_id = o.id AND (h.cancellation_id = c.id OR h.status = 'DUE')$q$,
  $q$ON h.cancellation_id = c.id$q$);
SELECT pg_temp.uic7_patch('pos_accounts_day_read', $q$SELECT x.part, CASE WHEN h.status = 'DUE' AND h.closed_at <= t.at THEN NULL ELSE h.rider_id END AS rider_id, h.subtotal$q$,
  $q$SELECT x.part, h.rider_id, h.subtotal$q$);
SELECT pg_temp.uic7_patch('pos_accounts_day_read', $q$) x CROSS JOIN t JOIN pos_rider_handover h ON h.id = x.id$q$,
  $q$) x JOIN pos_rider_handover h ON h.id = x.id$q$);
SELECT pg_temp.uic7_patch(p.oid::regproc, $q$(EXISTS (SELECT 1 FROM pos_rider_handover WHERE branch_id = NEW.branch_id AND status = 'OUT' AND NOT paid_before)
      OR EXISTS (SELECT 1 FROM pos_order_due d WHERE d.branch_id = NEW.branch_id AND d.removed_at IS NULL AND pos_order_is_due(d.order_id)))$q$,
  $q$EXISTS (SELECT 1 FROM pos_rider_handover WHERE branch_id = NEW.branch_id AND status = 'OUT' AND NOT paid_before)$q$)
FROM pg_proc p WHERE p.pronamespace = current_schema()::regnamespace AND p.proname IN ('pos_guard_setting_riders', 'pos_guard_method_tax_group');
SELECT pg_temp.uic7_patch('pos_guard_credit_request', $q$IF o.day_status IS DISTINCT FROM 'OPEN' AND NOT pos_order_is_due(NEW.order_id) THEN$q$,
  $q$IF o.day_status IS DISTINCT FROM 'OPEN' THEN$q$);
SELECT pg_temp.uic7_patch('pos_guard_bill', $q$IF ord.day_status IS DISTINCT FROM 'OPEN' AND NOT pos_order_is_due(NEW.order_id) AND NOT (NEW.rider_settlement_id$q$,
  $q$IF ord.day_status IS DISTINCT FROM 'OPEN' AND NOT (NEW.rider_settlement_id$q$);
SELECT pg_temp.uic7_patch('pos_guard_business_day', $q$AND NOT pos_order_is_due(o.id) AND NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = o.id AND c.scope = 'ORDER')) THEN$q$,
  $q$AND NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = o.id AND c.scope = 'ORDER')) THEN$q$);
DROP VIEW pos_order_slip;
DROP TRIGGER pos_cancellation_not_due ON pos_cancellation;
DROP TRIGGER pos_rider_handover_not_due ON pos_rider_handover;
DROP TRIGGER pos_order_delivery_correction_not_due ON pos_order_delivery_correction;
DROP TRIGGER pos_delivery_charge_change_not_due ON pos_delivery_charge_change;
DROP TRIGGER pos_discount_not_due ON pos_discount;
DROP TRIGGER pos_order_not_due ON pos_order;
DROP FUNCTION pos_guard_order_not_due();
DROP TRIGGER pos_rider_handover_due_guard ON pos_rider_handover;
DROP TRIGGER pos_rider_handover_guard ON pos_rider_handover;
CREATE TRIGGER pos_rider_handover_guard BEFORE INSERT OR UPDATE ON pos_rider_handover FOR EACH ROW EXECUTE FUNCTION pos_guard_rider_handover();
DROP FUNCTION pos_guard_handover_to_due();
SELECT pg_temp.uic7_value('pos_rider_handover', 'pos_rider_handover_status_check', 'DUE', false);
ALTER TABLE pos_rider_handover DROP CONSTRAINT pos_rider_handover_closed,
  ADD CONSTRAINT pos_rider_handover_closed CHECK ((status = 'CANCELLED') = (cancellation_id IS NOT NULL)
    AND (status = 'WRITTEN_OFF') = (writeoff_id IS NOT NULL) AND (status IN ('CANCELLED', 'WRITTEN_OFF')) = (closed_at IS NOT NULL));
DROP TABLE pos_order_due;
DROP FUNCTION pos_order_due_ends_handover();
DROP FUNCTION pos_guard_order_due();
DROP FUNCTION pos_order_is_due(uuid);
DROP FUNCTION pg_temp.uic7_patch(regproc, text, text, boolean);
DROP FUNCTION pg_temp.uic7_value(regclass, text, text, boolean);
