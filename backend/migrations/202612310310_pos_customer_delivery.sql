-- Up Migration
-- Mahir parity slice 1.11: blacklist reason / by / when and its order and credit rules (PKQ-62 (b), PKQ-150 (b)),
-- planned rider (PKQ-151 (b)), area / address correction after send (PKQ-152 (a))
-- (docs/engineering/mahir-1.11-customer-delivery-contract.md 4). The four owner answers are PENDING (asked
-- 2026-12-19); this migration is built to their Recommended options and is not merged before they are in.
-- Additive; no existing row is written or rewritten.
-- 1. pos_customer: blacklist_reason, blacklisted_by, blacklisted_at (D-5); set with a reason and by whom, never edited
--    in place, cleared on removal (trigger on change only: legacy blacklisted rows keep NULLs, no backfill).
-- 2. No Market Delivery (pos_guard_order_customer, the 202612240010 text plus two lines) and no credit (payment part or
--    credit request) for a blacklisted customer (D-2, D-3).
-- 3. A DELIVERY order of a blacklisted customer is paid at COMMIT (deferred, the 1.3 pattern) (D-4).
-- 4. pos_order_rider_plan: the planned rider, append-only; the newest row is the plan (D-10).
-- 5. pos_order_delivery_correction: the area / address correction, append-only (D-11); the one relaxation of
--    pos_guard_order (202612140010 text) and pos_guard_order_delivery (202612240010 text) for exactly the three
--    delivery columns; 5b. the linked charge reset row (D-12, D-13).
-- 6. pos_money_audit: ORDER / DELIVERY_CORRECTION and ORDER / RIDER_PLAN.
-- 7. Amendment 1 (contract 13, PKQ-150): a Cashier's blacklist waits for a Manager / Owner as a fourth kind BLACKLIST of
--    pos_approval_request (no order; its customer), one basis function for every kind, the approval's link on
--    pos_customer (blacklist_approved_by, blacklist_request_id, part 1), and a waiting BLACKLIST request does not block
--    a day close (contract 13.1 E-7, DEFAULT (Master)).

-- 1. Blacklist reason, by, when (D-5).
ALTER TABLE pos_customer
  ADD COLUMN blacklist_reason text CHECK (blacklist_reason IS NULL OR (char_length(blacklist_reason) BETWEEN 3 AND 200
    AND blacklist_reason = btrim(blacklist_reason) AND blacklist_reason !~ '[[:cntrl:]]')),
  ADD COLUMN blacklisted_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  ADD COLUMN blacklisted_at timestamptz,
  -- Amendment 1 (contract 13.3 1, E-8): who approved a Cashier's blacklist and, through the queue, which request.
  ADD COLUMN blacklist_approved_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  ADD COLUMN blacklist_request_id uuid,
  ADD CONSTRAINT pos_customer_blacklist_request FOREIGN KEY (blacklist_request_id, branch_id)
    REFERENCES pos_approval_request (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_customer_blacklist_not_self CHECK (blacklist_approved_by IS NULL OR blacklist_approved_by <> blacklisted_by),
  ADD CONSTRAINT pos_customer_blacklist_request_approved CHECK (blacklist_request_id IS NULL OR blacklist_approved_by IS NOT NULL);
CREATE INDEX pos_customer_blacklisted_idx ON pos_customer (branch_id, lower(name), id) WHERE blacklisted;

CREATE FUNCTION pos_guard_customer_blacklist() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.blacklisted AND (TG_OP = 'INSERT' OR NOT OLD.blacklisted) THEN
    -- Set: with a reason and by whom (PKQ-150 (b)); the time is stamped here.
    IF NEW.blacklist_reason IS NULL OR NEW.blacklisted_by IS NULL THEN
      RAISE EXCEPTION 'A customer is blacklisted with a reason and by whom (PKQ-150)';
    END IF;
    PERFORM pos_check_money_actor(NEW.blacklisted_by);
    -- Amendment 1 (13.3 2): the approver is no department screen or kitchen user; through the queue the request is the
    -- BLACKLIST request of this customer approved in this transaction, of the same requester, approver and reason.
    PERFORM pos_check_money_actor(NEW.blacklist_approved_by);
    IF NEW.blacklist_request_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM pos_approval_request r WHERE r.id = NEW.blacklist_request_id AND r.kind = 'BLACKLIST' AND r.customer_id = NEW.id
           AND r.status = 'APPROVED' AND r.decided_tx = pg_current_xact_id() AND r.requested_by = NEW.blacklisted_by
           AND r.decided_by = NEW.blacklist_approved_by AND r.reason = NEW.blacklist_reason) THEN
      RAISE EXCEPTION 'A blacklist through a request is set by its approval, in the same transaction, as asked (PKQ-150)';
    END IF;
    -- E-6 backstop: while a BLACKLIST request of this customer waits, it is decided (or withdrawn) instead.
    IF EXISTS (SELECT 1 FROM pos_approval_request r WHERE r.customer_id = NEW.id AND r.kind = 'BLACKLIST' AND r.status = 'PENDING') THEN
      RAISE EXCEPTION 'A blacklist request of this customer is waiting for approval: decide it first (PKQ-150)';
    END IF;
    NEW.blacklisted_at := clock_timestamp();
  ELSIF NEW.blacklisted THEN
    -- Stays blacklisted (D-7): the reason, by, when and approval are not edited (remove, then set again).
    IF NEW.blacklist_reason IS DISTINCT FROM OLD.blacklist_reason OR NEW.blacklisted_by IS DISTINCT FROM OLD.blacklisted_by
       OR NEW.blacklisted_at IS DISTINCT FROM OLD.blacklisted_at OR NEW.blacklist_approved_by IS DISTINCT FROM OLD.blacklist_approved_by
       OR NEW.blacklist_request_id IS DISTINCT FROM OLD.blacklist_request_id THEN
      RAISE EXCEPTION 'A blacklist reason is not edited; remove the blacklist and set it again';
    END IF;
  ELSE
    -- Not blacklisted, or removed: the five are cleared (the money audit keeps the before / after).
    NEW.blacklist_reason := NULL;
    NEW.blacklisted_by := NULL;
    NEW.blacklisted_at := NULL;
    NEW.blacklist_approved_by := NULL;
    NEW.blacklist_request_id := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_customer_blacklist_guard BEFORE INSERT OR UPDATE OF blacklisted, blacklist_reason, blacklisted_by, blacklisted_at,
  blacklist_approved_by, blacklist_request_id
ON pos_customer FOR EACH ROW EXECUTE FUNCTION pos_guard_customer_blacklist();

-- 2a. No Market Delivery for a blacklisted customer (D-3): the 202612240010 body plus `blacklisted` and two lines.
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

-- 2b. No credit part and no credit request for a blacklisted customer (D-2). The order path, Pay & Send, pay later and
--     the approval hold the customer FOR UPDATE, so the read is under its lock.
CREATE FUNCTION pos_guard_blacklist_credit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_customer c WHERE c.id = NEW.customer_id AND c.blacklisted) THEN
    RAISE EXCEPTION 'A blacklisted customer gets no credit (PKQ-62)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_payment_blacklist_guard BEFORE INSERT ON pos_payment
FOR EACH ROW WHEN (NEW.method_kind = 'CREDIT') EXECUTE FUNCTION pos_guard_blacklist_credit();
CREATE TRIGGER pos_credit_request_blacklist_guard BEFORE INSERT ON pos_credit_request
FOR EACH ROW EXECUTE FUNCTION pos_guard_blacklist_credit();

-- 3. Pay first (D-4): at COMMIT a DELIVERY order of a blacklisted customer is paid (Pay & Send). An unpaid delivery sent
--    before the blacklist is not touched (the check runs only on insert).
CREATE FUNCTION pos_check_blacklist_pay_first() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_customer c WHERE c.id = NEW.customer_id AND c.blacklisted)
     AND NOT EXISTS (SELECT 1 FROM pos_order o WHERE o.id = NEW.id AND o.paid_at IS NOT NULL) THEN
    RAISE EXCEPTION 'A delivery for a blacklisted customer is sent paid (Pay & Send) (PKQ-62)';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_order_blacklist_pay_first AFTER INSERT ON pos_order
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.order_type = 'DELIVERY' AND NEW.customer_id IS NOT NULL)
EXECUTE FUNCTION pos_check_blacklist_pay_first();

-- 4. Planned rider (D-10): append-only; the newest row of an order is its plan; rider_id NULL = the plan cleared.
--    No money, no Done, no hand-over: nothing else reads it except the screens.
CREATE TABLE pos_order_rider_plan (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  order_id uuid NOT NULL,
  plan_no integer NOT NULL DEFAULT 1 CHECK (plan_no > 0),
  rider_id uuid,
  planned_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  planned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_order_rider_plan_no_unique UNIQUE (order_id, plan_no),
  CONSTRAINT pos_order_rider_plan_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_rider_plan_rider FOREIGN KEY (rider_id, branch_id) REFERENCES pos_rider (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX pos_order_rider_plan_current_idx ON pos_order_rider_plan (order_id, plan_no DESC);
CREATE INDEX pos_order_rider_plan_rider_idx ON pos_order_rider_plan (rider_id) WHERE rider_id IS NOT NULL;

CREATE FUNCTION pos_order_planned_rider(p_order_id uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT p.rider_id FROM pos_order_rider_plan p WHERE p.order_id = p_order_id ORDER BY p.plan_no DESC LIMIT 1
$$;

CREATE FUNCTION pos_guard_order_rider_plan() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o record;
BEGIN
  SELECT order_type INTO o FROM pos_order WHERE id = NEW.order_id AND branch_id = NEW.branch_id FOR UPDATE;
  IF NOT FOUND OR NOT pos_order_delivery_like(o.order_type) THEN
    RAISE EXCEPTION 'Only a delivery order has a planned rider (PKQ-151)';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_rider_handover WHERE order_id = NEW.order_id) THEN
    RAISE EXCEPTION 'The rider of an order handed over is its hand-over; the plan does not change';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_cancellation WHERE order_id = NEW.order_id AND scope = 'ORDER') THEN
    RAISE EXCEPTION 'A cancelled order gets no planned rider';
  END IF;
  IF NEW.rider_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pos_rider WHERE id = NEW.rider_id AND branch_id = NEW.branch_id AND active) THEN
    RAISE EXCEPTION 'A planned rider is an active rider of the branch';
  END IF;
  IF NEW.rider_id IS NOT DISTINCT FROM pos_order_planned_rider(NEW.order_id) THEN
    RAISE EXCEPTION 'A plan row changes the planned rider';
  END IF;
  PERFORM pos_check_money_actor(NEW.planned_by);
  NEW.plan_no := COALESCE((SELECT max(p.plan_no) FROM pos_order_rider_plan p WHERE p.order_id = NEW.order_id), 0) + 1;
  NEW.created_tx := pg_current_xact_id();
  NEW.planned_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_order_rider_plan_guard BEFORE INSERT ON pos_order_rider_plan FOR EACH ROW EXECUTE FUNCTION pos_guard_order_rider_plan();
CREATE TRIGGER pos_order_rider_plan_immutable BEFORE UPDATE OR DELETE ON pos_order_rider_plan FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_order_rider_plan_no_truncate BEFORE TRUNCATE ON pos_order_rider_plan FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 5. Area / address correction after send (D-11 … D-13).
CREATE TABLE pos_order_delivery_correction (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  order_id uuid NOT NULL,
  correction_no integer NOT NULL DEFAULT 1 CHECK (correction_no > 0),
  old_area_id uuid NOT NULL,
  new_area_id uuid NOT NULL,
  old_area_charge numeric(14,2) NOT NULL CHECK (old_area_charge >= 0),
  new_area_charge numeric(14,2) NOT NULL CHECK (new_area_charge >= 0),
  old_delivery_charge numeric(14,2) NOT NULL CHECK (old_delivery_charge >= 0),
  old_address text NOT NULL,
  new_address text NOT NULL CHECK (char_length(new_address) BETWEEN 1 AND 300 AND new_address = btrim(new_address)),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 200 AND reason = btrim(reason)),
  corrected_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  corrected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_order_delivery_correction_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_order_delivery_correction_no_unique UNIQUE (order_id, correction_no),
  CONSTRAINT pos_order_delivery_correction_one_per_tx UNIQUE (order_id, created_tx),
  CONSTRAINT pos_order_delivery_correction_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_delivery_correction_old_area FOREIGN KEY (old_area_id, branch_id) REFERENCES pos_delivery_area (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_delivery_correction_new_area FOREIGN KEY (new_area_id, branch_id) REFERENCES pos_delivery_area (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_delivery_correction_changes CHECK (new_area_id <> old_area_id OR new_address <> old_address),
  CONSTRAINT pos_order_delivery_correction_charge CHECK (new_area_id <> old_area_id OR new_area_charge = old_area_charge)
);
CREATE INDEX pos_order_delivery_correction_branch_idx ON pos_order_delivery_correction (branch_id, corrected_at DESC, id DESC);
CREATE INDEX pos_order_delivery_correction_new_area_idx ON pos_order_delivery_correction (new_area_id);
CREATE INDEX pos_order_delivery_correction_old_area_idx ON pos_order_delivery_correction (old_area_id);

-- The PKQ-41 conditions (pos_guard_delivery_charge_change): delivery-like with an area, unpaid, not handed over, no
-- credit approval waiting, not cancelled whole; the old values are the order's now; the new area is active and of the
-- branch, and its charge of this moment when the area changes.
CREATE FUNCTION pos_guard_order_delivery_correction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o record;
  a record;
BEGIN
  SELECT order_type, delivery_area_id, area_delivery_charge, delivery_address, paid_at INTO o
    FROM pos_order WHERE id = NEW.order_id AND branch_id = NEW.branch_id FOR UPDATE;
  IF NOT FOUND OR NOT pos_order_delivery_like(o.order_type) OR o.delivery_area_id IS NULL THEN
    RAISE EXCEPTION 'Only a delivery order with a delivery area is corrected (PKQ-152)';
  END IF;
  IF o.paid_at IS NOT NULL THEN
    RAISE EXCEPTION 'The area and address of a paid order do not change (PKQ-152)';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_rider_handover WHERE order_id = NEW.order_id) THEN
    RAISE EXCEPTION 'The area and address of an order handed to a rider do not change (PKQ-152)';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'The area and address do not change while a credit approval waits';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_cancellation WHERE order_id = NEW.order_id AND scope = 'ORDER') THEN
    RAISE EXCEPTION 'The area and address of a cancelled order do not change';
  END IF;
  IF NEW.old_area_id <> o.delivery_area_id OR NEW.old_area_charge <> o.area_delivery_charge
     OR NEW.old_address IS DISTINCT FROM o.delivery_address OR NEW.old_delivery_charge <> pos_order_delivery_charge(NEW.order_id) THEN
    RAISE EXCEPTION 'A delivery correction starts from the order''s area, area charge, address and charge now';
  END IF;
  IF NEW.new_area_id <> NEW.old_area_id THEN
    SELECT active, delivery_charge INTO a FROM pos_delivery_area WHERE id = NEW.new_area_id AND branch_id = NEW.branch_id;
    IF NOT FOUND OR NOT a.active THEN
      RAISE EXCEPTION 'A delivery order names an active delivery area of its branch (PKQ-09b)';
    END IF;
    IF NEW.new_area_charge <> a.delivery_charge THEN
      RAISE EXCEPTION 'A corrected order takes its new area''s delivery charge of this moment (%)', a.delivery_charge;
    END IF;
  END IF;
  PERFORM pos_check_money_actor(NEW.corrected_by);
  NEW.correction_no := COALESCE((SELECT max(c.correction_no) FROM pos_order_delivery_correction c WHERE c.order_id = NEW.order_id), 0) + 1;
  NEW.created_tx := pg_current_xact_id();
  NEW.corrected_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_order_delivery_correction_guard BEFORE INSERT ON pos_order_delivery_correction
FOR EACH ROW EXECUTE FUNCTION pos_guard_order_delivery_correction();
CREATE TRIGGER pos_order_delivery_correction_immutable BEFORE UPDATE OR DELETE ON pos_order_delivery_correction
FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_order_delivery_correction_no_truncate BEFORE TRUNCATE ON pos_order_delivery_correction
FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- Deferred: at COMMIT the order carries the correction's new area, area charge and address (no correction without the
-- order update).
CREATE FUNCTION pos_check_delivery_correction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pos_order o WHERE o.id = NEW.order_id AND o.delivery_area_id = NEW.new_area_id
                   AND o.area_delivery_charge = NEW.new_area_charge AND o.delivery_address = NEW.new_address) THEN
    RAISE EXCEPTION 'A delivery correction is applied to its order in the same transaction';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_order_delivery_correction_applied AFTER INSERT ON pos_order_delivery_correction
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_delivery_correction();

-- 5a. The one relaxation: the order row may change exactly these three columns (and updated_at) when the matching
--     correction row of this transaction exists. Used by both order guards; nothing else is relaxed.
CREATE FUNCTION pos_order_delivery_corrected(o pos_order, n pos_order) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT (to_jsonb(n) - ARRAY['delivery_area_id', 'area_delivery_charge', 'delivery_address', 'updated_at'])
         = (to_jsonb(o) - ARRAY['delivery_area_id', 'area_delivery_charge', 'delivery_address', 'updated_at'])
     AND EXISTS (SELECT 1 FROM pos_order_delivery_correction c
                 WHERE c.order_id = n.id AND c.created_tx = pg_current_xact_id()
                   AND c.old_area_id = o.delivery_area_id AND c.new_area_id = n.delivery_area_id
                   AND c.old_area_charge = o.area_delivery_charge AND c.new_area_charge = n.area_delivery_charge
                   AND c.old_address = o.delivery_address AND c.new_address = n.delivery_address)
$$;

-- pos_guard_order(): the 202612140010 body plus the correction branch right after the live_version branch.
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

-- pos_guard_order_delivery(): the 202612240010 body plus the correction line at the top of the UPDATE part.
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
  -- Mahir parity 1.11 (D-11): an area correction of this transaction (pos_order_delivery_corrected).
  IF pos_order_delivery_corrected(OLD, NEW) THEN
    RETURN NEW;
  END IF;
  IF NEW.delivery_area_id IS DISTINCT FROM OLD.delivery_area_id OR NEW.area_delivery_charge IS DISTINCT FROM OLD.area_delivery_charge THEN
    RAISE EXCEPTION 'An order keeps its delivery area and its area''s charge (a change of the charge is a delivery charge change)';
  END IF;
  RETURN NEW;
END $$;

-- 5b. The charge reset row of an area correction (D-13): one pos_delivery_charge_change row linked to the correction.
ALTER TABLE pos_delivery_charge_change
  ADD COLUMN correction_id uuid,
  ADD CONSTRAINT pos_delivery_charge_change_correction FOREIGN KEY (correction_id, branch_id)
    REFERENCES pos_order_delivery_correction (id, branch_id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX pos_delivery_charge_change_one_per_correction ON pos_delivery_charge_change (correction_id) WHERE correction_id IS NOT NULL;

-- Runs after pos_delivery_charge_change_guard (alphabetical), whose PKQ-41 checks apply unchanged: the correction is of
-- this order and this transaction, changed the area, and new_charge is its new area charge.
CREATE FUNCTION pos_guard_delivery_charge_reset() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pos_order_delivery_correction c
                 WHERE c.id = NEW.correction_id AND c.order_id = NEW.order_id AND c.created_tx = pg_current_xact_id()
                   AND c.new_area_id <> c.old_area_id AND c.new_area_charge = NEW.new_charge) THEN
    RAISE EXCEPTION 'A charge row of a correction resets the charge to the new area''s charge, in the correction''s transaction';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_delivery_charge_change_reset_guard BEFORE INSERT ON pos_delivery_charge_change
FOR EACH ROW WHEN (NEW.correction_id IS NOT NULL) EXECUTE FUNCTION pos_guard_delivery_charge_reset();

-- 6. Audit values: ORDER gains DELIVERY_CORRECTION and RIDER_PLAN (the plain list through the 202612270010 helper,
--    renamed; the CASE constraint with the text of 202612300010 and the widened ORDER line).
CREATE OR REPLACE FUNCTION pg_temp.mahir111_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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
SELECT pg_temp.mahir111_set_values('pos_money_audit', 'pos_money_audit_action_check', 'action',
  ARRAY['DELIVERY_CORRECTION', 'RIDER_PLAN'], ARRAY[]::text[]);
ALTER TABLE pos_money_audit
  DROP CONSTRAINT pos_money_audit_action,
  ADD CONSTRAINT pos_money_audit_action CHECK (CASE entity_type
    WHEN 'SHIFT' THEN action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW')
    WHEN 'BILL' THEN action IN ('PAY', 'REPRINT')
    WHEN 'CUSTOMER' THEN action IN ('CREATE', 'UPDATE', 'OPENING_BALANCE')
    WHEN 'CREDIT_REQUEST' THEN action IN ('REQUEST', 'APPROVE', 'REJECT', 'CANCEL')
    WHEN 'COLLECTION' THEN action = 'COLLECT'
    WHEN 'RIDER_SLIP' THEN action = 'HANDOVER'
    WHEN 'RIDER_RECEIPT' THEN action = 'RECEIVE'
    WHEN 'ORDER' THEN action IN ('DELIVERY_CHARGE', 'PRINT_UNPAID', 'DELIVERED', 'DELIVERY_CORRECTION', 'RIDER_PLAN')
    WHEN 'BUSINESS_DAY' THEN action = 'CLOSE_RIDERS_OUT'
    WHEN 'DISCOUNT' THEN action IN ('APPLY', 'REMOVE')
    WHEN 'CANCELLATION' THEN action = 'CANCEL'
    WHEN 'REFUND' THEN action = 'REFUND'
    WHEN 'APPROVAL_REQUEST' THEN action IN ('REQUEST', 'APPROVE', 'REJECT', 'WITHDRAW', 'STALE')
    WHEN 'RIDER_WRITEOFF' THEN action = 'WRITE_OFF'
    WHEN 'RIDER_DEBT_PAYMENT' THEN action = 'RECEIVE'
    WHEN 'SPARE' THEN action IN ('USE', 'WASTE')
    ELSE action IN ('CREATE', 'UPDATE') END);

-- 7. Amendment 1 (contract 13.3, PKQ-150): a Cashier's blacklist waits for a Manager / Owner.
-- 7a. The fourth kind BLACKLIST: no order, no bill, no shift, no money; its customer. One waiting request per customer.
SELECT pg_temp.mahir111_set_values('pos_approval_request', 'pos_approval_request_kind_check', 'kind', ARRAY['BLACKLIST'], ARRAY[]::text[]);
ALTER TABLE pos_approval_request
  ALTER COLUMN order_id DROP NOT NULL,
  ADD COLUMN customer_id uuid,
  ADD CONSTRAINT pos_approval_request_customer FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_approval_request_subject CHECK (CASE WHEN kind = 'BLACKLIST'
    THEN order_id IS NULL AND customer_id IS NOT NULL AND bill_id IS NULL AND shift_id IS NULL AND amount = 0 AND bill_total_before = 0
         AND bill_total_after = 0
    ELSE order_id IS NOT NULL AND customer_id IS NULL END);
CREATE UNIQUE INDEX pos_approval_request_one_pending_customer ON pos_approval_request (customer_id)
  WHERE status = 'PENDING' AND customer_id IS NOT NULL;

-- 7b. The basis of every kind: the order's fingerprint (202612200010) for an order kind; the customer's id, blacklist
--     flag and active flag for BLACKLIST (a change of either makes the request stale).
CREATE FUNCTION pos_approval_basis(p_kind text, p_order_id uuid, p_customer_id uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p_kind = 'BLACKLIST'
    THEN (SELECT md5(c.id::text || ':' || c.blacklisted::text || ':' || c.active::text) FROM pos_customer c WHERE c.id = p_customer_id)
    ELSE pos_order_fingerprint(p_order_id, p_kind <> 'DISCOUNT') END
$$;

-- 7c. pos_guard_approval_request(): the 202612200010 text; a BLACKLIST request locks and checks its customer instead of
--     its order (the credit-request and bill checks are the order kinds'); both basis comparisons use pos_approval_basis.
CREATE OR REPLACE FUNCTION pos_guard_approval_request() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  o record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' OR NEW.decided_by IS NOT NULL THEN
      RAISE EXCEPTION 'An approval request starts PENDING';
    END IF;
    IF NEW.shift_id IS NOT NULL THEN
      SELECT status, cashier_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
      IF s.status IS DISTINCT FROM 'OPEN' OR s.cashier_id <> NEW.requested_by THEN
        RAISE EXCEPTION 'A refund request names the requester''s own open shift';
      END IF;
    END IF;
    PERFORM 1 FROM pos_business_day WHERE branch_id = NEW.branch_id AND status = 'OPEN' FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'An approval request is made only while the business day is OPEN';
    END IF;
    IF NEW.kind = 'BLACKLIST' THEN
      -- Mahir parity 1.11 Amendment 1 (E-1): a customer of the request's branch who is not blacklisted (locked).
      SELECT id, blacklisted INTO o FROM pos_customer WHERE id = NEW.customer_id AND branch_id = NEW.branch_id FOR UPDATE;
      IF NOT FOUND OR o.blacklisted THEN
        RAISE EXCEPTION 'A blacklist request is for a customer of its branch who is not blacklisted (PKQ-150)';
      END IF;
    ELSE
      SELECT id, branch_id INTO o FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
      IF NEW.kind = 'REFUND' AND NOT EXISTS (SELECT 1 FROM pos_bill b WHERE b.id = NEW.bill_id AND b.order_id = NEW.order_id) THEN
        RAISE EXCEPTION 'A refund request names its order''s bill';
      END IF;
      IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
        RAISE EXCEPTION 'An order waiting for a credit approval gets no other request';
      END IF;
    END IF;
    IF NEW.basis <> pos_approval_basis(NEW.kind, NEW.order_id, NEW.customer_id) THEN
      RAISE EXCEPTION 'An approval request records its order as it is now';
    END IF;
    PERFORM pos_check_money_actor(NEW.requested_by);
    NEW.created_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'decided_by', 'decided_at', 'decided_tx', 'decision_note'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'decided_by', 'decided_at', 'decided_tx', 'decision_note']) THEN
    RAISE EXCEPTION 'An approval request keeps what was asked';
  END IF;
  IF OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION 'A decided approval request never changes';
  END IF;
  IF NEW.status = 'PENDING' THEN
    RAISE EXCEPTION 'An approval request changes only by its decision';
  END IF;
  IF NEW.kind = 'BLACKLIST' THEN
    PERFORM 1 FROM pos_customer WHERE id = NEW.customer_id FOR UPDATE;
  ELSE
    PERFORM 1 FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
  END IF;
  PERFORM pos_check_money_actor(NEW.decided_by);
  IF NEW.status = 'APPROVED' AND NEW.basis <> pos_approval_basis(NEW.kind, NEW.order_id, NEW.customer_id) THEN
    RAISE EXCEPTION 'The order changed since the request: it is stale, ask again';
  END IF;
  IF NEW.status = 'STALE' AND NEW.basis = pos_approval_basis(NEW.kind, NEW.order_id, NEW.customer_id) THEN
    RAISE EXCEPTION 'A request is stale only when its order changed';
  END IF;
  NEW.decided_tx := pg_current_xact_id();
  NEW.decided_at := clock_timestamp();
  RETURN NEW;
END $$;

-- 7d. pos_check_approval_request_state(): the 202612200010 text plus the BLACKLIST line (an approval sets exactly its
--     one customer).
CREATE OR REPLACE FUNCTION pos_check_approval_request_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  written integer;
BEGIN
  IF NEW.status = 'APPROVED' THEN
    written := CASE NEW.kind
      WHEN 'DISCOUNT' THEN (SELECT count(*) FROM pos_discount WHERE approval_request_id = NEW.id)
      WHEN 'CANCEL' THEN (SELECT count(*) FROM pos_cancellation WHERE approval_request_id = NEW.id AND refund_id IS NULL)
      WHEN 'BLACKLIST' THEN (SELECT count(*) FROM pos_customer WHERE blacklist_request_id = NEW.id)
      ELSE (SELECT count(*) FROM pos_refund WHERE approval_request_id = NEW.id) END;
    IF written <> 1 THEN
      RAISE EXCEPTION 'Approval request %: an approval carries out exactly what was asked (one document)', NEW.request_number;
    END IF;
  END IF;
  RETURN NULL;
END $$;

-- 7e. pos_guard_business_day_approvals(): the 202612200010 text; a waiting BLACKLIST request (no money, no order) does
--     not block a day close and stays waiting across days (contract 13.1 E-7, DEFAULT (Master)).
CREATE OR REPLACE FUNCTION pos_guard_business_day_approvals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'OPEN' AND NEW.status = 'CLOSED'
     AND EXISTS (SELECT 1 FROM pos_approval_request WHERE branch_id = NEW.branch_id AND status = 'PENDING' AND kind <> 'BLACKLIST') THEN
    RAISE EXCEPTION 'A business day with requests waiting for approval cannot be closed';
  END IF;
  RETURN NEW;
END $$;

-- Down Migration
-- Refuses (and changes nothing) once any 1.11 record exists: a planned rider, a delivery correction, a charge row
-- linked to a correction, a 1.11 audit action, a customer with a blacklist reason / by / when, or a BLACKLIST approval
-- request of any status (records, never deleted). Otherwise it restores the three function bodies and the audit checks exactly as before and drops the
-- empty objects. Legacy blacklisted customers (flag only) do not block it: the flag is 1.2's column. The pay-first
-- and no-credit triggers hold no data of their own; removing them changes no row.
LOCK TABLE pos_customer, pos_order_rider_plan, pos_order_delivery_correction, pos_delivery_charge_change, pos_money_audit,
  pos_approval_request IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_order_rider_plan) OR EXISTS (SELECT 1 FROM pos_order_delivery_correction)
     OR EXISTS (SELECT 1 FROM pos_delivery_charge_change WHERE correction_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_money_audit WHERE action IN ('DELIVERY_CORRECTION', 'RIDER_PLAN'))
     OR EXISTS (SELECT 1 FROM pos_customer WHERE blacklist_reason IS NOT NULL OR blacklisted_by IS NOT NULL OR blacklisted_at IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_approval_request WHERE kind = 'BLACKLIST') THEN
    RAISE EXCEPTION 'Rollback of slice 1.11 refused: blacklist reasons or requests, planned riders or delivery corrections exist';
  END IF;
END $$;

-- 6. The audit checks of 202612300010, exactly.
CREATE OR REPLACE FUNCTION pg_temp.mahir111_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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
SELECT pg_temp.mahir111_set_values('pos_money_audit', 'pos_money_audit_action_check', 'action',
  ARRAY[]::text[], ARRAY['DELIVERY_CORRECTION', 'RIDER_PLAN']);
ALTER TABLE pos_money_audit
  DROP CONSTRAINT pos_money_audit_action,
  ADD CONSTRAINT pos_money_audit_action CHECK (CASE entity_type
    WHEN 'SHIFT' THEN action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW')
    WHEN 'BILL' THEN action IN ('PAY', 'REPRINT')
    WHEN 'CUSTOMER' THEN action IN ('CREATE', 'UPDATE', 'OPENING_BALANCE')
    WHEN 'CREDIT_REQUEST' THEN action IN ('REQUEST', 'APPROVE', 'REJECT', 'CANCEL')
    WHEN 'COLLECTION' THEN action = 'COLLECT'
    WHEN 'RIDER_SLIP' THEN action = 'HANDOVER'
    WHEN 'RIDER_RECEIPT' THEN action = 'RECEIVE'
    WHEN 'ORDER' THEN action IN ('DELIVERY_CHARGE', 'PRINT_UNPAID', 'DELIVERED')
    WHEN 'BUSINESS_DAY' THEN action = 'CLOSE_RIDERS_OUT'
    WHEN 'DISCOUNT' THEN action IN ('APPLY', 'REMOVE')
    WHEN 'CANCELLATION' THEN action = 'CANCEL'
    WHEN 'REFUND' THEN action = 'REFUND'
    WHEN 'APPROVAL_REQUEST' THEN action IN ('REQUEST', 'APPROVE', 'REJECT', 'WITHDRAW', 'STALE')
    WHEN 'RIDER_WRITEOFF' THEN action = 'WRITE_OFF'
    WHEN 'RIDER_DEBT_PAYMENT' THEN action = 'RECEIVE'
    WHEN 'SPARE' THEN action IN ('USE', 'WASTE')
    ELSE action IN ('CREATE', 'UPDATE') END);

-- 7. Amendment 1 (proved: no BLACKLIST request, so no order_id NULL): the three functions of 202612200010, exactly; the
--    basis function, the index, the subject CHECK, customer_id and the kind dropped; order_id NOT NULL again.
CREATE OR REPLACE FUNCTION pos_guard_business_day_approvals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'OPEN' AND NEW.status = 'CLOSED'
     AND EXISTS (SELECT 1 FROM pos_approval_request WHERE branch_id = NEW.branch_id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'A business day with requests waiting for approval cannot be closed';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION pos_check_approval_request_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  written integer;
BEGIN
  IF NEW.status = 'APPROVED' THEN
    written := CASE NEW.kind
      WHEN 'DISCOUNT' THEN (SELECT count(*) FROM pos_discount WHERE approval_request_id = NEW.id)
      WHEN 'CANCEL' THEN (SELECT count(*) FROM pos_cancellation WHERE approval_request_id = NEW.id AND refund_id IS NULL)
      ELSE (SELECT count(*) FROM pos_refund WHERE approval_request_id = NEW.id) END;
    IF written <> 1 THEN
      RAISE EXCEPTION 'Approval request %: an approval carries out exactly what was asked (one document)', NEW.request_number;
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION pos_guard_approval_request() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  o record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' OR NEW.decided_by IS NOT NULL THEN
      RAISE EXCEPTION 'An approval request starts PENDING';
    END IF;
    IF NEW.shift_id IS NOT NULL THEN
      SELECT status, cashier_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
      IF s.status IS DISTINCT FROM 'OPEN' OR s.cashier_id <> NEW.requested_by THEN
        RAISE EXCEPTION 'A refund request names the requester''s own open shift';
      END IF;
    END IF;
    PERFORM 1 FROM pos_business_day WHERE branch_id = NEW.branch_id AND status = 'OPEN' FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'An approval request is made only while the business day is OPEN';
    END IF;
    SELECT id, branch_id INTO o FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
    IF NEW.kind = 'REFUND' AND NOT EXISTS (SELECT 1 FROM pos_bill b WHERE b.id = NEW.bill_id AND b.order_id = NEW.order_id) THEN
      RAISE EXCEPTION 'A refund request names its order''s bill';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'An order waiting for a credit approval gets no other request';
    END IF;
    IF NEW.basis <> pos_order_fingerprint(NEW.order_id, NEW.kind <> 'DISCOUNT') THEN
      RAISE EXCEPTION 'An approval request records its order as it is now';
    END IF;
    PERFORM pos_check_money_actor(NEW.requested_by);
    NEW.created_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'decided_by', 'decided_at', 'decided_tx', 'decision_note'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'decided_by', 'decided_at', 'decided_tx', 'decision_note']) THEN
    RAISE EXCEPTION 'An approval request keeps what was asked';
  END IF;
  IF OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION 'A decided approval request never changes';
  END IF;
  IF NEW.status = 'PENDING' THEN
    RAISE EXCEPTION 'An approval request changes only by its decision';
  END IF;
  PERFORM 1 FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
  PERFORM pos_check_money_actor(NEW.decided_by);
  IF NEW.status = 'APPROVED' AND NEW.basis <> pos_order_fingerprint(NEW.order_id, NEW.kind <> 'DISCOUNT') THEN
    RAISE EXCEPTION 'The order changed since the request: it is stale, ask again';
  END IF;
  IF NEW.status = 'STALE' AND NEW.basis = pos_order_fingerprint(NEW.order_id, NEW.kind <> 'DISCOUNT') THEN
    RAISE EXCEPTION 'A request is stale only when its order changed';
  END IF;
  NEW.decided_tx := pg_current_xact_id();
  NEW.decided_at := clock_timestamp();
  RETURN NEW;
END $$;
DROP FUNCTION pos_approval_basis(text, uuid, uuid);
DROP INDEX pos_approval_request_one_pending_customer;
ALTER TABLE pos_approval_request
  DROP CONSTRAINT pos_approval_request_subject,
  DROP CONSTRAINT pos_approval_request_customer,
  DROP COLUMN customer_id,
  ALTER COLUMN order_id SET NOT NULL;
SELECT pg_temp.mahir111_set_values('pos_approval_request', 'pos_approval_request_kind_check', 'kind', ARRAY[]::text[], ARRAY['BLACKLIST']);

-- 5b. The charge reset row (proved absent above).
DROP TRIGGER pos_delivery_charge_change_reset_guard ON pos_delivery_charge_change;
DROP FUNCTION pos_guard_delivery_charge_reset();
DROP INDEX pos_delivery_charge_change_one_per_correction;
ALTER TABLE pos_delivery_charge_change DROP CONSTRAINT pos_delivery_charge_change_correction, DROP COLUMN correction_id;

-- 5a. pos_guard_order_delivery() and pos_guard_order(): the 202612240010 and 202612140010 texts, exactly.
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
DROP FUNCTION pos_order_delivery_corrected(pos_order, pos_order);

-- 5. The correction table (proved empty above).
DROP TRIGGER pos_order_delivery_correction_applied ON pos_order_delivery_correction;
DROP FUNCTION pos_check_delivery_correction();
DROP TABLE pos_order_delivery_correction;
DROP FUNCTION pos_guard_order_delivery_correction();

-- 4. The plan table (proved empty above).
DROP TABLE pos_order_rider_plan;
DROP FUNCTION pos_guard_order_rider_plan();
DROP FUNCTION pos_order_planned_rider(uuid);

-- 3. Pay first.
DROP TRIGGER pos_order_blacklist_pay_first ON pos_order;
DROP FUNCTION pos_check_blacklist_pay_first();

-- 2b. No credit.
DROP TRIGGER pos_payment_blacklist_guard ON pos_payment;
DROP TRIGGER pos_credit_request_blacklist_guard ON pos_credit_request;
DROP FUNCTION pos_guard_blacklist_credit();

-- 2a. pos_guard_order_customer(): the 202612240010 text, exactly.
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

-- 1. The blacklist columns (proved empty above).
DROP TRIGGER pos_customer_blacklist_guard ON pos_customer;
DROP FUNCTION pos_guard_customer_blacklist();
DROP INDEX pos_customer_blacklisted_idx;
ALTER TABLE pos_customer DROP COLUMN blacklist_request_id, DROP COLUMN blacklist_approved_by, DROP COLUMN blacklisted_at,
  DROP COLUMN blacklisted_by, DROP COLUMN blacklist_reason;
