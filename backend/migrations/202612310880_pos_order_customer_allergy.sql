-- Up Migration
-- CRM-6, Counter and kitchen (docs/engineering/crm-6-counter-kitchen-contract.md 3; owner PKQ-340, PKQ-341, PKQ-369).
-- Additive or widening; no existing row is rewritten and old dine-in orders get no customer.
-- 1. pos_order.customer_allergy: the customer's allergy as it was when the order was sent, a batch was added or a
--    dine-in order's customer was changed. Written by pos_guard_order_customer() only: no grant, and a statement that
--    names another value is refused (UPDATE) or overwritten (INSERT).
-- 2. A dine-in order may name a saved customer (optional). Then it carries his name and phone as a takeaway order
--    does; never a name or phone without a customer (the two checks).
-- 3. Until it is paid or Done a dine-in order's customer can be set, changed or removed: the guard writes the name,
--    the phone and the allergy from the record of that moment. Every other order keeps its customer as before.
-- 4. pos_order_audit takes ORDER / SET_CUSTOMER (the customer changed without new items).
-- No money column, bill, payment or credit rule is touched.

-- 1, 2. The column and the two checks (pos_order_type_fields: the 202612250010 text with the dine-in line changed).
ALTER TABLE pos_order
  ADD COLUMN customer_allergy text CONSTRAINT pos_order_customer_allergy
    CHECK (customer_allergy IS NULL OR (char_length(customer_allergy) BETWEEN 1 AND 100 AND customer_allergy = btrim(customer_allergy)
      AND customer_allergy !~ '[\x01-\x1f\x7f-\x9f]')),
  ADD CONSTRAINT pos_order_allergy_of_customer CHECK (customer_allergy IS NULL OR customer_id IS NOT NULL),
  DROP CONSTRAINT pos_order_customer_type,
  DROP CONSTRAINT pos_order_type_fields,
  ADD CONSTRAINT pos_order_type_fields CHECK (CASE
    WHEN order_type = 'DINE_IN' THEN delivery_address IS NULL AND (customer_name IS NULL) = (customer_id IS NULL)
      AND (customer_phone IS NULL) = (customer_id IS NULL)
    WHEN pos_order_delivery_like(order_type) THEN pos_table_id IS NULL AND customer_name IS NOT NULL AND customer_phone IS NOT NULL
      AND delivery_address IS NOT NULL
    ELSE pos_table_id IS NULL AND delivery_address IS NULL END);
COMMENT ON COLUMN pos_order.customer_allergy IS 'CRM-6: the customer''s allergy when the order was sent, last added to or its dine-in customer changed. Written by pos_guard_order_customer() only. For the kitchen; never on a bill or a rider slip.';

-- 3a. pos_guard_order_customer(): the 202612310340 body plus the allergy on INSERT and the whole UPDATE part.
CREATE OR REPLACE FUNCTION pos_guard_order_customer() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF pos_order_delivery_like(NEW.order_type) AND NEW.customer_id IS NULL THEN
      RAISE EXCEPTION 'A delivery order names its customer (PKQ-44)';
    END IF;
    -- CRM-6 (R-3): the allergy is never taken from the statement.
    NEW.customer_allergy := NULL;
    IF NEW.customer_id IS NOT NULL THEN
      SELECT name, phone, active, credit_allowed, blacklisted, allergy INTO c FROM pos_customer WHERE id = NEW.customer_id AND branch_id = NEW.branch_id;
      IF NOT FOUND OR NOT c.active THEN
        RAISE EXCEPTION 'An order names an active customer of its branch';
      END IF;
      -- Mahir parity 1.3 (D-3): the order path holds this customer FOR UPDATE, so the read is under its lock.
      IF NEW.order_type = 'MARKET_DELIVERY' AND NOT c.credit_allowed THEN
        RAISE EXCEPTION 'A Market Delivery order is for a customer allowed credit (PKQ-104)';
      END IF;
      -- Mahir parity 1.11 (D-3, PKQ-62 (b)): no Market Delivery (credit only) for a blacklisted customer.
      IF NEW.order_type = 'MARKET_DELIVERY' AND c.blacklisted THEN
        RAISE EXCEPTION 'A blacklisted customer has no Market Delivery (PKQ-62)';
      END IF;
      IF NEW.customer_name IS DISTINCT FROM c.name OR NEW.customer_phone IS DISTINCT FROM c.phone THEN
        RAISE EXCEPTION 'An order keeps its customer''s name and phone of this moment';
      END IF;
      NEW.customer_allergy := c.allergy;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.customer_id IS DISTINCT FROM OLD.customer_id THEN
    -- CRM-6 (R-2): only a dine-in order, and only until it is paid or Done.
    IF OLD.order_type <> 'DINE_IN' THEN
      RAISE EXCEPTION 'An order keeps its customer';
    END IF;
    IF OLD.paid_at IS NOT NULL OR NEW.paid_at IS NOT NULL OR OLD.kitchen_status = 'DONE' THEN
      RAISE EXCEPTION 'ORDER_CUSTOMER_FIXED: a paid or Done order keeps its customer';
    END IF;
    IF NEW.customer_id IS NULL THEN
      NEW.customer_name := NULL;
      NEW.customer_phone := NULL;
      NEW.customer_allergy := NULL;
      RETURN NEW;
    END IF;
    -- Plain read, no lock: the name, phone and allergy are written here, so nothing can differ from the record.
    SELECT name, phone, active, allergy INTO c FROM pos_customer WHERE id = NEW.customer_id AND branch_id = NEW.branch_id;
    IF NOT FOUND OR NOT c.active THEN
      RAISE EXCEPTION 'CUSTOMER_INACTIVE: an order names an active customer of its branch' USING DETAIL = NEW.customer_id::text;
    END IF;
    NEW.customer_name := c.name;
    NEW.customer_phone := c.phone;
    NEW.customer_allergy := c.allergy;
    RETURN NEW;
  END IF;
  -- CRM-6 (R-3): the same customer. A new batch takes his allergy of this moment (a switched-off customer's too).
  IF NEW.customer_id IS NOT NULL AND NEW.last_batch_no = OLD.last_batch_no + 1 THEN
    NEW.customer_allergy := (SELECT allergy FROM pos_customer WHERE id = NEW.customer_id AND branch_id = NEW.branch_id);
  ELSIF NEW.customer_allergy IS DISTINCT FROM OLD.customer_allergy THEN
    RAISE EXCEPTION 'The allergy on an order is written by the database only';
  END IF;
  RETURN NEW;
END $$;
-- It reads pos_customer by name: pinned, so that a TEMP table of that name never stands in front of it
-- (as pos_guard_bill, 202612310820). The Down re-creates the function without the setting.
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION pos_guard_order_customer() SET search_path = %I, pg_temp', current_schema());
END $$;
DROP TRIGGER pos_order_customer_guard ON pos_order;
CREATE TRIGGER pos_order_customer_guard BEFORE INSERT OR UPDATE OF customer_id, last_batch_no, customer_allergy ON pos_order
FOR EACH ROW EXECUTE FUNCTION pos_guard_order_customer();

-- 3b. pos_guard_order(): the 202612310340 body; only the name and phone of the "keeps" list are relaxed, for a
--     dine-in order whose customer changes in the same statement (3a decides whether it may).
CREATE OR REPLACE FUNCTION pos_guard_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.kitchen_status <> 'IN_KITCHEN' OR NEW.last_batch_no <> 1 OR NEW.live_version <> 0 THEN
      RAISE EXCEPTION 'An order starts IN_KITCHEN with its first batch';
    END IF;
    IF NEW.paid_at IS NOT NULL THEN
      RAISE EXCEPTION 'An order starts unpaid; its bill pays it';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pos_business_day WHERE id = NEW.business_day_id AND status = 'OPEN') THEN
      RAISE EXCEPTION 'An order needs an OPEN business day';
    END IF;
    NEW.last_batch_tx := pg_current_xact_id();
    NEW.created_at := clock_timestamp();
    NEW.updated_at := NEW.created_at;
    RETURN NEW;
  END IF;
  IF NEW.live_version IS DISTINCT FROM OLD.live_version THEN
    IF NEW.live_version <= OLD.live_version THEN
      RAISE EXCEPTION 'live_version only grows';
    END IF;
    IF (to_jsonb(NEW) - 'live_version') IS DISTINCT FROM (to_jsonb(OLD) - 'live_version') THEN
      RAISE EXCEPTION 'A live_version bump changes nothing else';
    END IF;
    RETURN NEW;
  END IF;
  -- Mahir parity 1.11 (D-11): an area / address correction of this transaction (pos_order_delivery_corrected) may
  -- change exactly the delivery area, the area's charge and the address; nothing else is relaxed.
  IF (NEW.delivery_address IS DISTINCT FROM OLD.delivery_address OR NEW.delivery_area_id IS DISTINCT FROM OLD.delivery_area_id
      OR NEW.area_delivery_charge IS DISTINCT FROM OLD.area_delivery_charge) AND pos_order_delivery_corrected(OLD, NEW) THEN
    NEW.updated_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.order_number IS DISTINCT FROM OLD.order_number OR NEW.business_day_id IS DISTINCT FROM OLD.business_day_id
     OR NEW.token_no IS DISTINCT FROM OLD.token_no OR NEW.order_type IS DISTINCT FROM OLD.order_type
     OR NEW.pos_table_id IS DISTINCT FROM OLD.pos_table_id OR NEW.delivery_address IS DISTINCT FROM OLD.delivery_address
     -- CRM-6 (R-2): the name and phone follow a dine-in order's changed customer (pos_guard_order_customer writes them).
     OR ((NEW.customer_name IS DISTINCT FROM OLD.customer_name OR NEW.customer_phone IS DISTINCT FROM OLD.customer_phone)
         AND NOT (OLD.order_type = 'DINE_IN' AND NEW.customer_id IS DISTINCT FROM OLD.customer_id))
     OR NEW.pos_counter_id IS DISTINCT FROM OLD.pos_counter_id OR NEW.taken_by IS DISTINCT FROM OLD.taken_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'An order keeps its number, day, token, type, table, customer, counter and taker';
  END IF;
  -- POS-3: payment (R-49, PKQ-27).
  IF OLD.paid_at IS NOT NULL THEN
    IF NEW.paid_at IS DISTINCT FROM OLD.paid_at THEN
      RAISE EXCEPTION 'A paid order stays paid';
    END IF;
    IF NEW.last_batch_no <> OLD.last_batch_no OR NEW.items_total <> OLD.items_total THEN
      RAISE EXCEPTION 'Nothing is added to a paid order; take a new order (R-49)';
    END IF;
  ELSIF NEW.paid_at IS NOT NULL THEN
    NEW.paid_at := clock_timestamp();
    IF OLD.kitchen_status = 'DONE' THEN
      IF (to_jsonb(NEW) - ARRAY['paid_at', 'updated_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['paid_at', 'updated_at']) THEN
        RAISE EXCEPTION 'Paying a Done order changes nothing else';
      END IF;
      NEW.updated_at := clock_timestamp();
      RETURN NEW;
    END IF;
  END IF;
  IF OLD.kitchen_status = 'DONE' THEN
    RAISE EXCEPTION 'A Done order cannot change';
  END IF;
  IF NEW.last_batch_no = OLD.last_batch_no + 1 THEN
    IF NEW.items_total < OLD.items_total THEN
      RAISE EXCEPTION 'Adding a batch never lowers the order total';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'No items are added while a credit approval of the order is pending';
    END IF;
    NEW.last_batch_tx := pg_current_xact_id();
  ELSIF NEW.last_batch_no <> OLD.last_batch_no OR NEW.items_total <> OLD.items_total
        OR NEW.last_batch_tx IS DISTINCT FROM OLD.last_batch_tx THEN
    RAISE EXCEPTION 'The order total changes only with a new batch, and batches are numbered one by one';
  END IF;
  IF NEW.kitchen_status <> OLD.kitchen_status AND NOT (
       (OLD.kitchen_status = 'IN_KITCHEN' AND NEW.kitchen_status IN ('READY', 'DONE'))
    OR (OLD.kitchen_status = 'READY' AND NEW.kitchen_status IN ('IN_KITCHEN', 'DONE'))) THEN
    RAISE EXCEPTION 'Order kitchen status % cannot become %', OLD.kitchen_status, NEW.kitchen_status;
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;

-- 4. The order audit takes SET_CUSTOMER.
ALTER TABLE pos_order_audit
  DROP CONSTRAINT pos_order_audit_action_check,
  ADD CONSTRAINT pos_order_audit_action_check CHECK (action IN ('CREATE', 'ADD_LINES', 'DONE', 'DAY_START', 'DAY_CLOSE', 'UPDATE', 'SET_CUSTOMER')),
  DROP CONSTRAINT pos_order_audit_action,
  ADD CONSTRAINT pos_order_audit_action CHECK (CASE entity_type
    WHEN 'ORDER' THEN action IN ('CREATE', 'ADD_LINES', 'DONE', 'SET_CUSTOMER')
    WHEN 'DAY' THEN action IN ('DAY_START', 'DAY_CLOSE')
    ELSE action = 'UPDATE' END);

-- Down Migration
-- Refuses (and changes nothing) while a dine-in order names a customer, an order keeps an allergy or a SET_CUSTOMER
-- audit row exists (audit is never deleted): recovery is by restoring a backup. Otherwise the checks, the trigger and
-- both functions come back exactly as 202612250010 / 202612230010 / 202612310340 left them.
LOCK TABLE pos_order, pos_order_audit IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_order WHERE customer_allergy IS NOT NULL OR (order_type = 'DINE_IN' AND customer_id IS NOT NULL))
     OR EXISTS (SELECT 1 FROM pos_order_audit WHERE action = 'SET_CUSTOMER') THEN
    RAISE EXCEPTION 'Rollback of CRM-6 refused: dine-in orders with a customer, orders with an allergy or their audit rows exist and are never deleted';
  END IF;
END $$;

ALTER TABLE pos_order_audit
  DROP CONSTRAINT pos_order_audit_action,
  ADD CONSTRAINT pos_order_audit_action CHECK (CASE entity_type
    WHEN 'ORDER' THEN action IN ('CREATE', 'ADD_LINES', 'DONE')
    WHEN 'DAY' THEN action IN ('DAY_START', 'DAY_CLOSE')
    ELSE action = 'UPDATE' END),
  DROP CONSTRAINT pos_order_audit_action_check,
  ADD CONSTRAINT pos_order_audit_action_check CHECK (action IN ('CREATE', 'ADD_LINES', 'DONE', 'DAY_START', 'DAY_CLOSE', 'UPDATE'));

-- pos_guard_order() and pos_guard_order_customer(): the 202612310340 texts, exactly.
CREATE OR REPLACE FUNCTION pos_guard_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.kitchen_status <> 'IN_KITCHEN' OR NEW.last_batch_no <> 1 OR NEW.live_version <> 0 THEN
      RAISE EXCEPTION 'An order starts IN_KITCHEN with its first batch';
    END IF;
    IF NEW.paid_at IS NOT NULL THEN
      RAISE EXCEPTION 'An order starts unpaid; its bill pays it';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pos_business_day WHERE id = NEW.business_day_id AND status = 'OPEN') THEN
      RAISE EXCEPTION 'An order needs an OPEN business day';
    END IF;
    NEW.last_batch_tx := pg_current_xact_id();
    NEW.created_at := clock_timestamp();
    NEW.updated_at := NEW.created_at;
    RETURN NEW;
  END IF;
  IF NEW.live_version IS DISTINCT FROM OLD.live_version THEN
    IF NEW.live_version <= OLD.live_version THEN
      RAISE EXCEPTION 'live_version only grows';
    END IF;
    IF (to_jsonb(NEW) - 'live_version') IS DISTINCT FROM (to_jsonb(OLD) - 'live_version') THEN
      RAISE EXCEPTION 'A live_version bump changes nothing else';
    END IF;
    RETURN NEW;
  END IF;
  -- Mahir parity 1.11 (D-11): an area / address correction of this transaction (pos_order_delivery_corrected) may
  -- change exactly the delivery area, the area's charge and the address; nothing else is relaxed.
  IF (NEW.delivery_address IS DISTINCT FROM OLD.delivery_address OR NEW.delivery_area_id IS DISTINCT FROM OLD.delivery_area_id
      OR NEW.area_delivery_charge IS DISTINCT FROM OLD.area_delivery_charge) AND pos_order_delivery_corrected(OLD, NEW) THEN
    NEW.updated_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.order_number IS DISTINCT FROM OLD.order_number OR NEW.business_day_id IS DISTINCT FROM OLD.business_day_id
     OR NEW.token_no IS DISTINCT FROM OLD.token_no OR NEW.order_type IS DISTINCT FROM OLD.order_type
     OR NEW.pos_table_id IS DISTINCT FROM OLD.pos_table_id OR NEW.customer_name IS DISTINCT FROM OLD.customer_name
     OR NEW.customer_phone IS DISTINCT FROM OLD.customer_phone OR NEW.delivery_address IS DISTINCT FROM OLD.delivery_address
     OR NEW.pos_counter_id IS DISTINCT FROM OLD.pos_counter_id OR NEW.taken_by IS DISTINCT FROM OLD.taken_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'An order keeps its number, day, token, type, table, customer, counter and taker';
  END IF;
  -- POS-3: payment (R-49, PKQ-27).
  IF OLD.paid_at IS NOT NULL THEN
    IF NEW.paid_at IS DISTINCT FROM OLD.paid_at THEN
      RAISE EXCEPTION 'A paid order stays paid';
    END IF;
    IF NEW.last_batch_no <> OLD.last_batch_no OR NEW.items_total <> OLD.items_total THEN
      RAISE EXCEPTION 'Nothing is added to a paid order; take a new order (R-49)';
    END IF;
  ELSIF NEW.paid_at IS NOT NULL THEN
    NEW.paid_at := clock_timestamp();
    IF OLD.kitchen_status = 'DONE' THEN
      IF (to_jsonb(NEW) - ARRAY['paid_at', 'updated_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['paid_at', 'updated_at']) THEN
        RAISE EXCEPTION 'Paying a Done order changes nothing else';
      END IF;
      NEW.updated_at := clock_timestamp();
      RETURN NEW;
    END IF;
  END IF;
  IF OLD.kitchen_status = 'DONE' THEN
    RAISE EXCEPTION 'A Done order cannot change';
  END IF;
  IF NEW.last_batch_no = OLD.last_batch_no + 1 THEN
    IF NEW.items_total < OLD.items_total THEN
      RAISE EXCEPTION 'Adding a batch never lowers the order total';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'No items are added while a credit approval of the order is pending';
    END IF;
    NEW.last_batch_tx := pg_current_xact_id();
  ELSIF NEW.last_batch_no <> OLD.last_batch_no OR NEW.items_total <> OLD.items_total
        OR NEW.last_batch_tx IS DISTINCT FROM OLD.last_batch_tx THEN
    RAISE EXCEPTION 'The order total changes only with a new batch, and batches are numbered one by one';
  END IF;
  IF NEW.kitchen_status <> OLD.kitchen_status AND NOT (
       (OLD.kitchen_status = 'IN_KITCHEN' AND NEW.kitchen_status IN ('READY', 'DONE'))
    OR (OLD.kitchen_status = 'READY' AND NEW.kitchen_status IN ('IN_KITCHEN', 'DONE'))) THEN
    RAISE EXCEPTION 'Order kitchen status % cannot become %', OLD.kitchen_status, NEW.kitchen_status;
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
DROP TRIGGER pos_order_customer_guard ON pos_order;
CREATE OR REPLACE FUNCTION pos_guard_order_customer() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF pos_order_delivery_like(NEW.order_type) AND NEW.customer_id IS NULL THEN
      RAISE EXCEPTION 'A delivery order names its customer (PKQ-44)';
    END IF;
    IF NEW.customer_id IS NOT NULL THEN
      SELECT name, phone, active, credit_allowed, blacklisted INTO c FROM pos_customer WHERE id = NEW.customer_id AND branch_id = NEW.branch_id;
      IF NOT FOUND OR NOT c.active THEN
        RAISE EXCEPTION 'An order names an active customer of its branch';
      END IF;
      -- Mahir parity 1.3 (D-3): the order path holds this customer FOR UPDATE, so the read is under its lock.
      IF NEW.order_type = 'MARKET_DELIVERY' AND NOT c.credit_allowed THEN
        RAISE EXCEPTION 'A Market Delivery order is for a customer allowed credit (PKQ-104)';
      END IF;
      -- Mahir parity 1.11 (D-3, PKQ-62 (b)): no Market Delivery (credit only) for a blacklisted customer.
      IF NEW.order_type = 'MARKET_DELIVERY' AND c.blacklisted THEN
        RAISE EXCEPTION 'A blacklisted customer has no Market Delivery (PKQ-62)';
      END IF;
      IF NEW.customer_name IS DISTINCT FROM c.name OR NEW.customer_phone IS DISTINCT FROM c.phone THEN
        RAISE EXCEPTION 'An order keeps its customer''s name and phone of this moment';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.customer_id IS DISTINCT FROM OLD.customer_id THEN
    RAISE EXCEPTION 'An order keeps its customer';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_order_customer_guard BEFORE INSERT OR UPDATE OF customer_id ON pos_order
FOR EACH ROW EXECUTE FUNCTION pos_guard_order_customer();

ALTER TABLE pos_order
  DROP CONSTRAINT pos_order_type_fields,
  ADD CONSTRAINT pos_order_type_fields CHECK (CASE
    WHEN order_type = 'DINE_IN' THEN customer_name IS NULL AND customer_phone IS NULL AND delivery_address IS NULL
    WHEN pos_order_delivery_like(order_type) THEN pos_table_id IS NULL AND customer_name IS NOT NULL AND customer_phone IS NOT NULL
      AND delivery_address IS NOT NULL
    ELSE pos_table_id IS NULL AND delivery_address IS NULL END),
  ADD CONSTRAINT pos_order_customer_type CHECK (order_type <> 'DINE_IN' OR customer_id IS NULL),
  DROP CONSTRAINT pos_order_allergy_of_customer,
  DROP COLUMN customer_allergy;
