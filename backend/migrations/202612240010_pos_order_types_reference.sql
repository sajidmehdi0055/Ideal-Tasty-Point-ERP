-- Up Migration
-- Mahir parity slice 1.3, order types Market Delivery and Car Service, and the
-- Reference / Token / Car no. of an order
-- (docs/engineering/mahir-1.3-order-types-contract.md 3; PKQ-98, PKQ-99,
-- PKQ-104). All additive or widening; no existing row is rewritten.
-- 1. pos_order_delivery_like(order_type): the one list of delivery-like types
--    (DELIVERY, MARKET_DELIVERY), used by every constraint, trigger and query
--    that asks "is this a delivery?".
-- 2. pos_order: two more order types; the type, token and delivery-area rules
--    re-added through the helper (CAR_SERVICE is takeaway-like); the
--    reference (1 … 30 characters, one line, set at insert, never changed),
--    required for CAR_SERVICE.
-- 3. pos_setting.car_service_enabled (per branch, default OFF; no row = OFF).
-- 4. The delivery guards of POS-4 / POS-5 / slice 1.2 take the helper; a
--    Market Delivery order is for a credit-allowed customer and goes with a
--    rider only once its bill is on credit.
-- 5. New guards: Car Service only when switched on, the reference never
--    changes; a Market Delivery bill (or credit request) is one CREDIT part
--    for the order's own customer; a Market Delivery order is committed only
--    with its bill or a pending credit request.

-- 1. The helper. Never NULL (a NULL type is not delivery-like). A later change
-- of this function must drop and re-add the constraints that use it
-- (pos_order_type_fields, pos_order_delivery_fields) in the same migration:
-- PostgreSQL does not re-check them by itself.
CREATE FUNCTION pos_order_delivery_like(p_order_type text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT p_order_type IS NOT NULL AND p_order_type IN ('DELIVERY', 'MARKET_DELIVERY') $$;
COMMENT ON FUNCTION pos_order_delivery_like(text) IS
  'Mahir 1.3: the delivery-like order types. Changing it: drop and re-add pos_order_type_fields and pos_order_delivery_fields in the same migration.';

-- 2. pos_order: types, type fields, token, delivery fields, reference.
ALTER TABLE pos_order
  DROP CONSTRAINT pos_order_order_type_check,
  ADD CONSTRAINT pos_order_order_type_check CHECK (order_type IN ('DINE_IN', 'TAKEAWAY', 'DELIVERY', 'MARKET_DELIVERY', 'CAR_SERVICE')),
  DROP CONSTRAINT pos_order_type_fields,
  ADD CONSTRAINT pos_order_type_fields CHECK (CASE
    WHEN order_type = 'DINE_IN' THEN pos_table_id IS NOT NULL AND customer_name IS NULL AND customer_phone IS NULL AND delivery_address IS NULL
    WHEN pos_order_delivery_like(order_type) THEN pos_table_id IS NULL AND customer_name IS NOT NULL AND customer_phone IS NOT NULL
      AND delivery_address IS NOT NULL
    ELSE pos_table_id IS NULL AND delivery_address IS NULL END),
  DROP CONSTRAINT pos_order_token_by_type,
  ADD CONSTRAINT pos_order_token_by_type CHECK ((order_type <> 'DINE_IN') = (token_no IS NOT NULL)),
  DROP CONSTRAINT pos_order_delivery_fields,
  ADD CONSTRAINT pos_order_delivery_fields CHECK ((delivery_area_id IS NULL OR pos_order_delivery_like(order_type))
    AND (delivery_area_id IS NOT NULL OR area_delivery_charge = 0)),
  ADD COLUMN order_reference text CONSTRAINT pos_order_reference_text CHECK (order_reference IS NULL
    OR (char_length(order_reference) BETWEEN 1 AND 30 AND order_reference = btrim(order_reference) AND order_reference !~ '[[:cntrl:]]')),
  ADD CONSTRAINT pos_order_car_service_reference CHECK (order_type <> 'CAR_SERVICE' OR order_reference IS NOT NULL);

-- 3. The Car Service switch (D-8): changed with PATCH /api/pos/settings (pos.setup), audited as SETTING / UPDATE.
ALTER TABLE pos_setting ADD COLUMN car_service_enabled boolean NOT NULL DEFAULT false;

-- 4. Guards that ask "is this a delivery?" (the current bodies; only the lines named in contract 3.4 change).
CREATE OR REPLACE FUNCTION pos_guard_order_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  a record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF pos_order_delivery_like(NEW.order_type) THEN
      SELECT active, delivery_charge INTO a FROM pos_delivery_area WHERE id = NEW.delivery_area_id AND branch_id = NEW.branch_id;
      IF NOT FOUND OR NOT a.active THEN
        RAISE EXCEPTION 'A delivery order names an active delivery area of its branch (PKQ-09b)';
      END IF;
      IF NEW.area_delivery_charge <> a.delivery_charge THEN
        RAISE EXCEPTION 'A delivery order takes its area''s delivery charge of this moment (%)', a.delivery_charge;
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.delivery_area_id IS DISTINCT FROM OLD.delivery_area_id OR NEW.area_delivery_charge IS DISTINCT FROM OLD.area_delivery_charge THEN
    RAISE EXCEPTION 'An order keeps its delivery area and its area''s charge (a change of the charge is a delivery charge change)';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION pos_guard_delivery_charge_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o record;
  charge_now numeric(14,2);
BEGIN
  SELECT order_type, delivery_area_id, area_delivery_charge, paid_at INTO o FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
  IF NOT pos_order_delivery_like(o.order_type) OR o.delivery_area_id IS NULL THEN
    RAISE EXCEPTION 'Only the delivery charge of a delivery order with a delivery area is changed (PKQ-41)';
  END IF;
  IF o.paid_at IS NOT NULL THEN
    RAISE EXCEPTION 'The delivery charge of a paid order never changes (PKQ-41)';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_rider_handover WHERE order_id = NEW.order_id) THEN
    RAISE EXCEPTION 'The delivery charge of an order handed to a rider does not change (PKQ-41)';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'The delivery charge does not change while a credit approval waits';
  END IF;
  charge_now := pos_order_delivery_charge(NEW.order_id);
  IF NEW.old_charge <> charge_now THEN
    RAISE EXCEPTION 'A delivery charge change starts from the order''s charge now (%)', charge_now;
  END IF;
  IF NEW.new_charge > o.area_delivery_charge THEN
    RAISE EXCEPTION 'A delivery charge is lowered or removed, never raised above its area''s charge (%)', o.area_delivery_charge;
  END IF;
  NEW.change_no := COALESCE((SELECT max(c.change_no) FROM pos_delivery_charge_change c WHERE c.order_id = NEW.order_id), 0) + 1;
  NEW.created_tx := pg_current_xact_id();
  NEW.changed_at := clock_timestamp();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION pos_guard_rider_handover() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sl record;
  o record;
  minutes integer;
  st record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OUT' OR NEW.settlement_id IS NOT NULL OR NEW.settled_at IS NOT NULL THEN
      RAISE EXCEPTION 'A hand-over starts OUT';
    END IF;
    SELECT business_day_id, created_tx, handed_at INTO sl FROM pos_rider_slip WHERE id = NEW.slip_id;
    IF sl.created_tx IS DISTINCT FROM pg_current_xact_id() OR sl.business_day_id <> NEW.business_day_id THEN
      RAISE EXCEPTION 'A hand-over is written with its rider slip, in its transaction and day';
    END IF;
    SELECT order_type, business_day_id, kitchen_status, paid_at, items_total, delivery_area_id INTO o
      FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
    IF NOT pos_order_delivery_like(o.order_type) THEN
      RAISE EXCEPTION 'Only a delivery order is handed to a rider';
    END IF;
    -- Mahir parity 1.3 (D-6, PKQ-104): a Market Delivery order goes out only with its bill on credit; its rider never carries money for it.
    IF o.order_type = 'MARKET_DELIVERY' AND o.paid_at IS NULL THEN
      RAISE EXCEPTION 'A Market Delivery order goes with a rider only after its bill is on the customer''s credit (PKQ-104)';
    END IF;
    IF o.business_day_id <> NEW.business_day_id THEN
      RAISE EXCEPTION 'An order is handed to a rider in its own business day';
    END IF;
    IF o.kitchen_status <> 'DONE' THEN
      RAISE EXCEPTION 'An order is marked Done (handed over) in the same transaction before it goes with a rider';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'An order waiting for a credit approval is not handed to a rider';
    END IF;
    -- POS-5: not while a request of the order waits; never a cancelled order.
    IF EXISTS (SELECT 1 FROM pos_approval_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'An order with a request waiting for approval is not handed to a rider';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_cancellation WHERE order_id = NEW.order_id AND scope = 'ORDER') THEN
      RAISE EXCEPTION 'A cancelled order is not handed to a rider';
    END IF;
    IF NEW.delivery_area_id IS DISTINCT FROM o.delivery_area_id THEN
      RAISE EXCEPTION 'A hand-over takes its order''s delivery area';
    END IF;
    -- FOR SHARE (lock order 2.4: ... tickets -> delivery area -> hand-over):
    -- an area edit waits for the hand-over, or the hand-over for the edit.
    SELECT return_minutes INTO minutes FROM pos_delivery_area WHERE id = NEW.delivery_area_id FOR SHARE;
    IF NEW.return_minutes IS DISTINCT FROM minutes THEN
      RAISE EXCEPTION 'A hand-over takes its area''s return time of this moment (% minutes)', minutes;
    END IF;
    IF NEW.paid_before <> (o.paid_at IS NOT NULL) THEN
      RAISE EXCEPTION 'paid_before states whether the order is paid at hand-over';
    END IF;
    IF NOT NEW.paid_before THEN
      SELECT tax_mode, tax_rate, tax_label INTO st FROM pos_setting WHERE branch_id = NEW.branch_id FOR SHARE;
      IF NEW.subtotal <> o.items_total OR NEW.delivery_charge <> pos_order_delivery_charge(NEW.order_id)
         OR NEW.tax_mode IS DISTINCT FROM st.tax_mode OR NEW.tax_rate IS DISTINCT FROM st.tax_rate
         OR NEW.tax_label IS DISTINCT FROM st.tax_label
         OR NEW.cancelled_total <> pos_order_cancelled_total(NEW.order_id) OR NEW.discount_total <> pos_order_discount_total(NEW.order_id) THEN
        RAISE EXCEPTION 'A hand-over records its order''s bill of this moment (items, cancelled, discount, delivery charge, tax setting)';
      END IF;
    END IF;
    IF NEW.cancellation_id IS NOT NULL OR NEW.writeoff_id IS NOT NULL OR NEW.closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'A hand-over starts OUT';
    END IF;
    NEW.due_at := sl.handed_at + make_interval(mins => NEW.return_minutes);
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'settlement_id', 'settled_at', 'cancellation_id', 'writeoff_id', 'closed_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'settlement_id', 'settled_at', 'cancellation_id', 'writeoff_id', 'closed_at']) THEN
    RAISE EXCEPTION 'A hand-over keeps its rider, order and amount';
  END IF;
  IF OLD.status <> 'OUT' THEN
    RAISE EXCEPTION 'A settled, cancelled or written-off hand-over never changes';
  END IF;
  IF NEW.status = 'OUT' THEN
    IF NEW.settled_at IS NOT NULL OR NEW.closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'A hand-over is settled only by a rider receipt';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = 'CANCELLED' THEN
    IF NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.id = NEW.cancellation_id AND c.order_id = NEW.order_id AND c.scope = 'ORDER'
                     AND c.created_tx = pg_current_xact_id()) THEN
      RAISE EXCEPTION 'A hand-over is cancelled with its order''s whole cancellation, in this transaction';
    END IF;
    NEW.closed_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.status = 'WRITTEN_OFF' THEN
    IF NOT EXISTS (SELECT 1 FROM pos_rider_writeoff w JOIN pos_rider_writeoff_line wl ON wl.writeoff_id = w.id
                   WHERE w.id = NEW.writeoff_id AND w.rider_id = NEW.rider_id AND wl.handover_id = NEW.id
                     AND w.created_tx = pg_current_xact_id()) THEN
      RAISE EXCEPTION 'A hand-over is written off by a write-off of this transaction, for its own rider';
    END IF;
    NEW.closed_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pos_rider_settlement t WHERE t.id = NEW.settlement_id AND t.rider_id = NEW.rider_id
                   AND t.settled_tx = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'A hand-over is settled by a rider receipt of this transaction, for its own rider';
  END IF;
  IF NOT NEW.paid_before AND NOT EXISTS (
       SELECT 1 FROM pos_bill b WHERE b.order_id = NEW.order_id AND b.rider_settlement_id = NEW.settlement_id
         AND b.total = NEW.amount_due AND b.paid_tx = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'A hand-over is settled with its order''s bill, written in the same rider receipt for the slip''s amount';
  END IF;
  NEW.settled_at := clock_timestamp();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION pos_guard_order_customer() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF pos_order_delivery_like(NEW.order_type) AND NEW.customer_id IS NULL THEN
      RAISE EXCEPTION 'A delivery order names its customer (PKQ-44)';
    END IF;
    IF NEW.customer_id IS NOT NULL THEN
      SELECT name, phone, active, credit_allowed INTO c FROM pos_customer WHERE id = NEW.customer_id AND branch_id = NEW.branch_id;
      IF NOT FOUND OR NOT c.active THEN
        RAISE EXCEPTION 'An order names an active customer of its branch';
      END IF;
      -- Mahir parity 1.3 (D-3): the order path holds this customer FOR UPDATE, so the read is under its lock.
      IF NEW.order_type = 'MARKET_DELIVERY' AND NOT c.credit_allowed THEN
        RAISE EXCEPTION 'A Market Delivery order is for a customer allowed credit (PKQ-104)';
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

-- 5a. Car Service only when switched on for the branch (plain read: the
-- setting only gates new orders); the reference is fixed at insert (D-9).
CREATE FUNCTION pos_guard_order_type_extra() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.order_type = 'CAR_SERVICE'
       AND NOT COALESCE((SELECT s.car_service_enabled FROM pos_setting s WHERE s.branch_id = NEW.branch_id), false) THEN
      RAISE EXCEPTION 'Car Service is switched off for this branch (PKQ-99)';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.order_reference IS DISTINCT FROM OLD.order_reference THEN
    RAISE EXCEPTION 'An order keeps the reference it was sent with';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_order_type_extra_guard BEFORE INSERT OR UPDATE OF order_reference ON pos_order
FOR EACH ROW EXECUTE FUNCTION pos_guard_order_type_extra();

-- 5b. A Market Delivery bill goes to its customer's credit only (D-4): every
-- payment part is CREDIT for the order's customer (with "parts add up to the
-- bill" and "one CREDIT part per bill": exactly one CREDIT part of the whole
-- bill), and a credit request of such an order has that one part only.
CREATE FUNCTION pos_guard_market_delivery_credit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o record;
BEGIN
  IF TG_TABLE_NAME = 'pos_payment' THEN
    SELECT od.order_type, od.customer_id INTO o FROM pos_bill b JOIN pos_order od ON od.id = b.order_id WHERE b.id = NEW.bill_id;
    IF o.order_type = 'MARKET_DELIVERY' AND (NEW.method_kind <> 'CREDIT' OR NEW.customer_id IS DISTINCT FROM o.customer_id) THEN
      RAISE EXCEPTION 'A Market Delivery bill goes to its customer''s credit only (PKQ-104)';
    END IF;
  ELSE
    SELECT od.order_type, od.customer_id INTO o FROM pos_order od WHERE od.id = NEW.order_id;
    IF o.order_type = 'MARKET_DELIVERY' AND (jsonb_array_length(NEW.parts) <> 1 OR NEW.customer_id IS DISTINCT FROM o.customer_id) THEN
      RAISE EXCEPTION 'A Market Delivery bill goes to its customer''s credit only (PKQ-104)';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_payment_market_delivery_guard BEFORE INSERT ON pos_payment
FOR EACH ROW EXECUTE FUNCTION pos_guard_market_delivery_credit();
CREATE TRIGGER pos_credit_request_market_delivery_guard BEFORE INSERT ON pos_credit_request
FOR EACH ROW EXECUTE FUNCTION pos_guard_market_delivery_credit();

-- 5c. A Market Delivery order is sent with its bill on credit (Pay & Send):
-- at COMMIT it is paid or has a PENDING credit request (D-6).
CREATE FUNCTION pos_check_market_delivery_sent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pos_order o WHERE o.id = NEW.id AND o.paid_at IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM pos_credit_request r WHERE r.order_id = NEW.id AND r.status = 'PENDING') THEN
    RAISE EXCEPTION 'A Market Delivery order is sent with its bill on credit (Pay & Send) (PKQ-104)';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_order_market_delivery_sent AFTER INSERT ON pos_order
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.order_type = 'MARKET_DELIVERY') EXECUTE FUNCTION pos_check_market_delivery_sent();

-- Down Migration
-- Refuses (and changes nothing) once any slice 1.3 data exists: a Market
-- Delivery or Car Service order, an order with a reference, or a branch with
-- Car Service switched on. Otherwise it removes the 1.3 objects and restores
-- the four guard bodies (202612150010, 202612200010 Up, 202612230010) and the
-- four constraints exactly as before. Audit rows are never touched.
LOCK TABLE pos_order, pos_setting IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_order WHERE order_type IN ('MARKET_DELIVERY', 'CAR_SERVICE') OR order_reference IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_setting WHERE car_service_enabled) THEN
    RAISE EXCEPTION 'Rollback of slice 1.3 refused: Market Delivery or Car Service orders, order references or a Car Service switch exist';
  END IF;
END $$;

DROP TRIGGER pos_order_market_delivery_sent ON pos_order;
DROP FUNCTION pos_check_market_delivery_sent();
DROP TRIGGER pos_credit_request_market_delivery_guard ON pos_credit_request;
DROP TRIGGER pos_payment_market_delivery_guard ON pos_payment;
DROP FUNCTION pos_guard_market_delivery_credit();
DROP TRIGGER pos_order_type_extra_guard ON pos_order;
DROP FUNCTION pos_guard_order_type_extra();

CREATE OR REPLACE FUNCTION pos_guard_order_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  a record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.order_type = 'DELIVERY' THEN
      SELECT active, delivery_charge INTO a FROM pos_delivery_area WHERE id = NEW.delivery_area_id AND branch_id = NEW.branch_id;
      IF NOT FOUND OR NOT a.active THEN
        RAISE EXCEPTION 'A delivery order names an active delivery area of its branch (PKQ-09b)';
      END IF;
      IF NEW.area_delivery_charge <> a.delivery_charge THEN
        RAISE EXCEPTION 'A delivery order takes its area''s delivery charge of this moment (%)', a.delivery_charge;
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.delivery_area_id IS DISTINCT FROM OLD.delivery_area_id OR NEW.area_delivery_charge IS DISTINCT FROM OLD.area_delivery_charge THEN
    RAISE EXCEPTION 'An order keeps its delivery area and its area''s charge (a change of the charge is a delivery charge change)';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION pos_guard_delivery_charge_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o record;
  charge_now numeric(14,2);
BEGIN
  SELECT order_type, delivery_area_id, area_delivery_charge, paid_at INTO o FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
  IF o.order_type IS DISTINCT FROM 'DELIVERY' OR o.delivery_area_id IS NULL THEN
    RAISE EXCEPTION 'Only the delivery charge of a delivery order with a delivery area is changed (PKQ-41)';
  END IF;
  IF o.paid_at IS NOT NULL THEN
    RAISE EXCEPTION 'The delivery charge of a paid order never changes (PKQ-41)';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_rider_handover WHERE order_id = NEW.order_id) THEN
    RAISE EXCEPTION 'The delivery charge of an order handed to a rider does not change (PKQ-41)';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'The delivery charge does not change while a credit approval waits';
  END IF;
  charge_now := pos_order_delivery_charge(NEW.order_id);
  IF NEW.old_charge <> charge_now THEN
    RAISE EXCEPTION 'A delivery charge change starts from the order''s charge now (%)', charge_now;
  END IF;
  IF NEW.new_charge > o.area_delivery_charge THEN
    RAISE EXCEPTION 'A delivery charge is lowered or removed, never raised above its area''s charge (%)', o.area_delivery_charge;
  END IF;
  NEW.change_no := COALESCE((SELECT max(c.change_no) FROM pos_delivery_charge_change c WHERE c.order_id = NEW.order_id), 0) + 1;
  NEW.created_tx := pg_current_xact_id();
  NEW.changed_at := clock_timestamp();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION pos_guard_rider_handover() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sl record;
  o record;
  minutes integer;
  st record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OUT' OR NEW.settlement_id IS NOT NULL OR NEW.settled_at IS NOT NULL THEN
      RAISE EXCEPTION 'A hand-over starts OUT';
    END IF;
    SELECT business_day_id, created_tx, handed_at INTO sl FROM pos_rider_slip WHERE id = NEW.slip_id;
    IF sl.created_tx IS DISTINCT FROM pg_current_xact_id() OR sl.business_day_id <> NEW.business_day_id THEN
      RAISE EXCEPTION 'A hand-over is written with its rider slip, in its transaction and day';
    END IF;
    SELECT order_type, business_day_id, kitchen_status, paid_at, items_total, delivery_area_id INTO o
      FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
    IF o.order_type IS DISTINCT FROM 'DELIVERY' THEN
      RAISE EXCEPTION 'Only a delivery order is handed to a rider';
    END IF;
    IF o.business_day_id <> NEW.business_day_id THEN
      RAISE EXCEPTION 'An order is handed to a rider in its own business day';
    END IF;
    IF o.kitchen_status <> 'DONE' THEN
      RAISE EXCEPTION 'An order is marked Done (handed over) in the same transaction before it goes with a rider';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'An order waiting for a credit approval is not handed to a rider';
    END IF;
    -- POS-5: not while a request of the order waits; never a cancelled order.
    IF EXISTS (SELECT 1 FROM pos_approval_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'An order with a request waiting for approval is not handed to a rider';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_cancellation WHERE order_id = NEW.order_id AND scope = 'ORDER') THEN
      RAISE EXCEPTION 'A cancelled order is not handed to a rider';
    END IF;
    IF NEW.delivery_area_id IS DISTINCT FROM o.delivery_area_id THEN
      RAISE EXCEPTION 'A hand-over takes its order''s delivery area';
    END IF;
    -- FOR SHARE (lock order 2.4: ... tickets -> delivery area -> hand-over):
    -- an area edit waits for the hand-over, or the hand-over for the edit.
    SELECT return_minutes INTO minutes FROM pos_delivery_area WHERE id = NEW.delivery_area_id FOR SHARE;
    IF NEW.return_minutes IS DISTINCT FROM minutes THEN
      RAISE EXCEPTION 'A hand-over takes its area''s return time of this moment (% minutes)', minutes;
    END IF;
    IF NEW.paid_before <> (o.paid_at IS NOT NULL) THEN
      RAISE EXCEPTION 'paid_before states whether the order is paid at hand-over';
    END IF;
    IF NOT NEW.paid_before THEN
      SELECT tax_mode, tax_rate, tax_label INTO st FROM pos_setting WHERE branch_id = NEW.branch_id FOR SHARE;
      IF NEW.subtotal <> o.items_total OR NEW.delivery_charge <> pos_order_delivery_charge(NEW.order_id)
         OR NEW.tax_mode IS DISTINCT FROM st.tax_mode OR NEW.tax_rate IS DISTINCT FROM st.tax_rate
         OR NEW.tax_label IS DISTINCT FROM st.tax_label
         OR NEW.cancelled_total <> pos_order_cancelled_total(NEW.order_id) OR NEW.discount_total <> pos_order_discount_total(NEW.order_id) THEN
        RAISE EXCEPTION 'A hand-over records its order''s bill of this moment (items, cancelled, discount, delivery charge, tax setting)';
      END IF;
    END IF;
    IF NEW.cancellation_id IS NOT NULL OR NEW.writeoff_id IS NOT NULL OR NEW.closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'A hand-over starts OUT';
    END IF;
    NEW.due_at := sl.handed_at + make_interval(mins => NEW.return_minutes);
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'settlement_id', 'settled_at', 'cancellation_id', 'writeoff_id', 'closed_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'settlement_id', 'settled_at', 'cancellation_id', 'writeoff_id', 'closed_at']) THEN
    RAISE EXCEPTION 'A hand-over keeps its rider, order and amount';
  END IF;
  IF OLD.status <> 'OUT' THEN
    RAISE EXCEPTION 'A settled, cancelled or written-off hand-over never changes';
  END IF;
  IF NEW.status = 'OUT' THEN
    IF NEW.settled_at IS NOT NULL OR NEW.closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'A hand-over is settled only by a rider receipt';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = 'CANCELLED' THEN
    IF NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.id = NEW.cancellation_id AND c.order_id = NEW.order_id AND c.scope = 'ORDER'
                     AND c.created_tx = pg_current_xact_id()) THEN
      RAISE EXCEPTION 'A hand-over is cancelled with its order''s whole cancellation, in this transaction';
    END IF;
    NEW.closed_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.status = 'WRITTEN_OFF' THEN
    IF NOT EXISTS (SELECT 1 FROM pos_rider_writeoff w JOIN pos_rider_writeoff_line wl ON wl.writeoff_id = w.id
                   WHERE w.id = NEW.writeoff_id AND w.rider_id = NEW.rider_id AND wl.handover_id = NEW.id
                     AND w.created_tx = pg_current_xact_id()) THEN
      RAISE EXCEPTION 'A hand-over is written off by a write-off of this transaction, for its own rider';
    END IF;
    NEW.closed_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pos_rider_settlement t WHERE t.id = NEW.settlement_id AND t.rider_id = NEW.rider_id
                   AND t.settled_tx = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'A hand-over is settled by a rider receipt of this transaction, for its own rider';
  END IF;
  IF NOT NEW.paid_before AND NOT EXISTS (
       SELECT 1 FROM pos_bill b WHERE b.order_id = NEW.order_id AND b.rider_settlement_id = NEW.settlement_id
         AND b.total = NEW.amount_due AND b.paid_tx = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'A hand-over is settled with its order''s bill, written in the same rider receipt for the slip''s amount';
  END IF;
  NEW.settled_at := clock_timestamp();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION pos_guard_order_customer() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.order_type = 'DELIVERY' AND NEW.customer_id IS NULL THEN
      RAISE EXCEPTION 'A delivery order names its customer (PKQ-44)';
    END IF;
    IF NEW.customer_id IS NOT NULL THEN
      SELECT name, phone, active INTO c FROM pos_customer WHERE id = NEW.customer_id AND branch_id = NEW.branch_id;
      IF NOT FOUND OR NOT c.active THEN
        RAISE EXCEPTION 'An order names an active customer of its branch';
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

ALTER TABLE pos_setting DROP COLUMN car_service_enabled;

ALTER TABLE pos_order
  DROP CONSTRAINT pos_order_car_service_reference,
  DROP CONSTRAINT pos_order_reference_text,
  DROP COLUMN order_reference,
  DROP CONSTRAINT pos_order_delivery_fields,
  ADD CONSTRAINT pos_order_delivery_fields CHECK ((delivery_area_id IS NULL OR order_type = 'DELIVERY')
    AND (delivery_area_id IS NOT NULL OR area_delivery_charge = 0)),
  DROP CONSTRAINT pos_order_token_by_type,
  ADD CONSTRAINT pos_order_token_by_type CHECK ((order_type IN ('TAKEAWAY', 'DELIVERY')) = (token_no IS NOT NULL)),
  DROP CONSTRAINT pos_order_type_fields,
  ADD CONSTRAINT pos_order_type_fields CHECK (CASE order_type
    WHEN 'DINE_IN'  THEN pos_table_id IS NOT NULL AND customer_name IS NULL AND customer_phone IS NULL AND delivery_address IS NULL
    WHEN 'TAKEAWAY' THEN pos_table_id IS NULL AND delivery_address IS NULL
    ELSE pos_table_id IS NULL AND customer_name IS NOT NULL AND customer_phone IS NOT NULL AND delivery_address IS NOT NULL END),
  DROP CONSTRAINT pos_order_order_type_check,
  ADD CONSTRAINT pos_order_order_type_check CHECK (order_type IN ('DINE_IN', 'TAKEAWAY', 'DELIVERY'));

DROP FUNCTION pos_order_delivery_like(text);
