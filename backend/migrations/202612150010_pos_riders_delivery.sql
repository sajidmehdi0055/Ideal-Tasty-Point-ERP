-- Up Migration
-- POS-4 (docs/engineering/pos-4-contract.md; plan docs/engineering/pos-kds-purchaser-plan.md
-- B.6, POS-4; owner answers 2026-12-10 R-60 / R-61 (hand-over in the rider's
-- name; he pays at any POS into that cashier's account) and 2026-12-12
-- PKQ-09a (change for the rider from the giving cashier's drawer, added to
-- what he owes), PKQ-09b (the delivery charge depends on the delivery area),
-- PKQ-39 (Owner / Manager keep the riders list; the cashier picks the rider),
-- PKQ-40 (every area has its own return time; the late alert uses it),
-- PKQ-41 (the cashier may change or remove the delivery charge of one order,
-- with a reason, recorded), PKQ-43 (a Manager / Owner may close the day while
-- a rider is still out; what he owes carries to the next day and is received
-- on the day he brings it)): delivery areas (charge, return time), riders,
-- rider slips (one hand-over: one or more delivery orders and the change
-- given), hand-overs (one per order, OUT -> SETTLED), rider receipts (money
-- received from a rider at any POS, into the receiving cashier's open shift;
-- bills written there, also for an order of a day already closed), cash
-- entries RIDER_CHANGE / RIDER_CHANGE_BACK, orders get their delivery area
-- and the area's charge, delivery charge changes, bills their delivery
-- charge; the day is closed while a rider is out only with a confirmation of
-- what carries over; the tax setting does not change while unpaid bills are
-- out with riders; document numbers RIDER_SLIP / RIDER_RECEIPT; the money
-- audit, the notification entity POS_RIDER_HANDOVER and the live type
-- POS_RIDER. Rider outstanding is never stored: it is the sum of his OUT
-- hand-overs and his change not yet returned.
-- Additive: new tables, columns, functions and triggers. Re-created POS-3
-- functions (Down restores their POS-3 text): pos_check_doc_counter_used
-- (new kinds), pos_guard_bill (an order of a closed day is paid only by a
-- rider receipt, for an order out with that rider) and pos_guard_business_day
-- (orders out with a rider are not "unpaid" at the close; the riders guard
-- decides). CHECKs widened: pos_bill tax / total (with the delivery charge),
-- cash-entry kinds, money-audit kinds, document kinds, outbox / notification
-- entity types, data_change types. No existing row changes.

-- 1. Delivery areas (PKQ-09b, PKQ-40): name, Urdu name, delivery charge,
-- return time in minutes; kept by Owner / Manager; never deleted.
CREATE TABLE pos_delivery_area (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  name_ur text CHECK (name_ur IS NULL OR (char_length(name_ur) BETWEEN 1 AND 60 AND name_ur = btrim(name_ur))),
  delivery_charge numeric(14,2) NOT NULL CHECK (delivery_charge >= 0),
  return_minutes integer NOT NULL CHECK (return_minutes BETWEEN 5 AND 720),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_delivery_area_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX pos_delivery_area_name_key_unique ON pos_delivery_area (branch_id, pos_name_key(name));
CREATE INDEX pos_delivery_area_list_idx ON pos_delivery_area (branch_id, sort_order, lower(name), id);
CREATE TRIGGER pos_delivery_area_guard BEFORE UPDATE ON pos_delivery_area FOR EACH ROW EXECUTE FUNCTION pos_guard_money_master();
CREATE TRIGGER pos_delivery_area_no_delete BEFORE DELETE ON pos_delivery_area FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_delivery_area_no_truncate BEFORE TRUNCATE ON pos_delivery_area FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 2. Riders (R-63, PKQ-39): name and phone, no login; kept by Owner /
-- Manager; never deleted (switched off). live_version: the POS_RIDER row.
CREATE TABLE pos_rider (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  phone text NOT NULL CHECK (phone ~ '^[+]?[0-9][0-9 -]{5,18}[0-9]$'),
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 3 AND 200 AND note = btrim(note))),
  active boolean NOT NULL DEFAULT true,
  live_version bigint NOT NULL DEFAULT 0 CHECK (live_version >= 0),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_rider_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX pos_rider_name_key_unique ON pos_rider (branch_id, pos_name_key(name));
CREATE INDEX pos_rider_list_idx ON pos_rider (branch_id, lower(name), id);

CREATE FUNCTION pos_guard_rider() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.live_version <> 0 THEN
      RAISE EXCEPTION 'A rider starts at live version 0';
    END IF;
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
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'A rider keeps his id, branch, creator and creation time';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_rider_guard BEFORE INSERT OR UPDATE ON pos_rider FOR EACH ROW EXECUTE FUNCTION pos_guard_rider();
CREATE TRIGGER pos_rider_no_delete BEFORE DELETE ON pos_rider FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_rider_no_truncate BEFORE TRUNCATE ON pos_rider FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 3. Orders: a DELIVERY order names its delivery area and takes the area's
-- charge of that moment (PKQ-09b) as area_delivery_charge; a later change of
-- the area never changes it; neither column changes after the order is made.
-- Other order types have neither. (Orders made before this migration keep
-- NULL / 0.) The charge the bill takes is pos_order_delivery_charge(order):
-- the newest delivery charge change (3b), else area_delivery_charge.
ALTER TABLE pos_order
  ADD COLUMN delivery_area_id uuid,
  ADD COLUMN area_delivery_charge numeric(14,2) NOT NULL DEFAULT 0 CHECK (area_delivery_charge >= 0),
  ADD CONSTRAINT pos_order_delivery_area FOREIGN KEY (delivery_area_id, branch_id)
    REFERENCES pos_delivery_area (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_order_delivery_fields CHECK ((delivery_area_id IS NULL OR order_type = 'DELIVERY')
    AND (delivery_area_id IS NOT NULL OR area_delivery_charge = 0));

CREATE FUNCTION pos_guard_order_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE TRIGGER pos_order_delivery_guard BEFORE INSERT OR UPDATE OF delivery_area_id, area_delivery_charge ON pos_order
FOR EACH ROW EXECUTE FUNCTION pos_guard_order_delivery();

-- 3b. Delivery charge changes (PKQ-41): the cashier lowers or removes the
-- charge of one delivery order, with a reason, while it is unpaid, not handed
-- to a rider and not waiting for a credit approval; never above the area's
-- charge the order took. One row per change (old, new, by, reason, when);
-- insert-only; the newest row is the order's charge.
CREATE TABLE pos_delivery_charge_change (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  order_id uuid NOT NULL,
  change_no integer NOT NULL DEFAULT 1 CHECK (change_no > 0),
  old_charge numeric(14,2) NOT NULL CHECK (old_charge >= 0),
  new_charge numeric(14,2) NOT NULL CHECK (new_charge >= 0),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 200 AND reason = btrim(reason)),
  changed_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_delivery_charge_change_no_unique UNIQUE (order_id, change_no),
  CONSTRAINT pos_delivery_charge_change_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_delivery_charge_change_changes CHECK (new_charge <> old_charge)
);
CREATE INDEX pos_delivery_charge_change_branch_idx ON pos_delivery_charge_change (branch_id, changed_at DESC, id DESC);

CREATE FUNCTION pos_order_delivery_charge(p_order_id uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT c.new_charge FROM pos_delivery_charge_change c WHERE c.order_id = p_order_id
                   ORDER BY c.change_no DESC LIMIT 1),
                  (SELECT o.area_delivery_charge FROM pos_order o WHERE o.id = p_order_id))
$$;

CREATE FUNCTION pos_guard_delivery_charge_change() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE TRIGGER pos_delivery_charge_change_guard BEFORE INSERT ON pos_delivery_charge_change
FOR EACH ROW EXECUTE FUNCTION pos_guard_delivery_charge_change();
CREATE TRIGGER pos_delivery_charge_change_immutable BEFORE UPDATE OR DELETE ON pos_delivery_charge_change
FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_delivery_charge_change_no_truncate BEFORE TRUNCATE ON pos_delivery_charge_change
FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 4. Bills: the delivery charge (the order's charge when it is paid,
-- pos_order_delivery_charge) is a line of its own, in the tax base (DEFAULT)
-- and in the total. rider_settlement_id: the rider receipt that wrote the
-- bill (5c).
ALTER TABLE pos_bill
  ADD COLUMN delivery_charge numeric(14,2) NOT NULL DEFAULT 0 CHECK (delivery_charge >= 0),
  ADD COLUMN rider_settlement_id uuid,
  DROP CONSTRAINT pos_bill_tax,
  DROP CONSTRAINT pos_bill_total,
  ADD CONSTRAINT pos_bill_tax CHECK (tax_amount = pos_bill_tax(subtotal + delivery_charge - discount_total, tax_mode, tax_rate)),
  ADD CONSTRAINT pos_bill_total CHECK (total = subtotal + delivery_charge - discount_total
    + CASE WHEN tax_mode = 'EXCLUSIVE' THEN tax_amount ELSE 0 END);
CREATE INDEX pos_bill_rider_settlement_idx ON pos_bill (rider_settlement_id) WHERE rider_settlement_id IS NOT NULL;

-- 5. Rider slips, hand-overs and rider receipts.
-- 5a. A rider slip: one hand-over action (R-60): one or more delivery orders
-- of the OPEN day to one active rider, and the change given to him
-- (PKQ-09a: out of the giving cashier's open shift as a RIDER_CHANGE cash
-- entry; added to what he owes). The change comes back once, in a rider
-- receipt (change_settlement_id). Idempotency-Key per (branch, user, key).
CREATE TABLE pos_rider_slip (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  slip_number bigint NOT NULL CHECK (slip_number > 0),
  business_day_id uuid NOT NULL,
  rider_id uuid NOT NULL,
  handed_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  shift_id uuid,
  change_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (change_amount >= 0),
  change_settlement_id uuid,
  change_returned_at timestamptz,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  handed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_rider_slip_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_rider_slip_id_rider_unique UNIQUE (id, rider_id),
  CONSTRAINT pos_rider_slip_number_unique UNIQUE (branch_id, slip_number),
  CONSTRAINT pos_rider_slip_request_unique UNIQUE (branch_id, handed_by, request_key),
  CONSTRAINT pos_rider_slip_day FOREIGN KEY (business_day_id, branch_id) REFERENCES pos_business_day (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_slip_rider FOREIGN KEY (rider_id, branch_id) REFERENCES pos_rider (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_slip_shift FOREIGN KEY (shift_id, branch_id) REFERENCES pos_shift (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_slip_change CHECK ((change_amount = 0 OR shift_id IS NOT NULL)
    AND (change_settlement_id IS NULL OR change_amount > 0)
    AND (change_settlement_id IS NULL) = (change_returned_at IS NULL))
);
CREATE INDEX pos_rider_slip_change_out_idx ON pos_rider_slip (rider_id, handed_at, id) WHERE change_amount > 0 AND change_settlement_id IS NULL;
CREATE INDEX pos_rider_slip_change_out_branch_idx ON pos_rider_slip (branch_id) WHERE change_amount > 0 AND change_settlement_id IS NULL;
CREATE INDEX pos_rider_slip_day_idx ON pos_rider_slip (business_day_id, handed_at DESC, id DESC);
CREATE INDEX pos_rider_slip_shift_idx ON pos_rider_slip (shift_id) WHERE shift_id IS NOT NULL;

-- 5b. One hand-over per delivery order (R-60): OUT until the rider's money for
-- it is received (SETTLED), never again. It records the bill of that moment
-- (items, delivery charge, the tax setting; the slip and the customer's copy
-- show it; the bill written at the receipt must equal it) or, for an order
-- paid before hand-over, nothing due (paid_before). due_at = the slip's time
-- + the area's return time of that moment (PKQ-40); a later change of the
-- area's time never changes it.
CREATE TABLE pos_rider_handover (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  slip_id uuid NOT NULL,
  rider_id uuid NOT NULL,
  order_id uuid NOT NULL,
  business_day_id uuid NOT NULL,
  delivery_area_id uuid NOT NULL,
  return_minutes integer NOT NULL CHECK (return_minutes BETWEEN 5 AND 720),
  due_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  paid_before boolean NOT NULL,
  subtotal numeric(14,2) CHECK (subtotal >= 0),
  delivery_charge numeric(14,2) CHECK (delivery_charge >= 0),
  tax_mode text CHECK (tax_mode IN ('EXCLUSIVE', 'INCLUSIVE')),
  tax_rate numeric(5,2) CHECK (tax_rate > 0 AND tax_rate < 100),
  tax_label text CHECK (tax_label IS NULL OR char_length(tax_label) BETWEEN 1 AND 20),
  tax_amount numeric(14,2) CHECK (tax_amount >= 0),
  amount_due numeric(14,2) NOT NULL CHECK (amount_due >= 0),
  status text NOT NULL DEFAULT 'OUT' CHECK (status IN ('OUT', 'SETTLED')),
  settlement_id uuid,
  settled_at timestamptz,
  CONSTRAINT pos_rider_handover_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_rider_handover_one_per_order UNIQUE (order_id),
  CONSTRAINT pos_rider_handover_slip FOREIGN KEY (slip_id, rider_id) REFERENCES pos_rider_slip (id, rider_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_handover_rider FOREIGN KEY (rider_id, branch_id) REFERENCES pos_rider (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_handover_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_handover_day FOREIGN KEY (business_day_id, branch_id) REFERENCES pos_business_day (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_handover_area FOREIGN KEY (delivery_area_id, branch_id) REFERENCES pos_delivery_area (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_handover_bill CHECK (CASE WHEN paid_before THEN amount_due = 0 AND subtotal IS NULL AND delivery_charge IS NULL
      AND tax_mode IS NULL AND tax_rate IS NULL AND tax_label IS NULL AND tax_amount IS NULL
    ELSE subtotal IS NOT NULL AND delivery_charge IS NOT NULL AND tax_amount IS NOT NULL
      AND (tax_mode IS NULL) = (tax_rate IS NULL) AND (tax_mode IS NULL) = (tax_label IS NULL)
      AND tax_amount = pos_bill_tax(subtotal + delivery_charge, tax_mode, tax_rate)
      AND amount_due = subtotal + delivery_charge + CASE WHEN tax_mode = 'EXCLUSIVE' THEN tax_amount ELSE 0 END END),
  CONSTRAINT pos_rider_handover_settled CHECK ((status = 'SETTLED') = (settlement_id IS NOT NULL)
    AND (settlement_id IS NULL) = (settled_at IS NULL))
);
CREATE INDEX pos_rider_handover_out_rider_idx ON pos_rider_handover (rider_id, due_at, id) WHERE status = 'OUT';
CREATE INDEX pos_rider_handover_out_branch_idx ON pos_rider_handover (branch_id, due_at, id) WHERE status = 'OUT';
CREATE INDEX pos_rider_handover_day_idx ON pos_rider_handover (business_day_id, due_at DESC, id DESC);
CREATE INDEX pos_rider_handover_slip_idx ON pos_rider_handover (slip_id);
CREATE INDEX pos_rider_handover_settlement_idx ON pos_rider_handover (settlement_id) WHERE settlement_id IS NOT NULL;

-- 5c. Rider receipts ("payment received", R-61): at ANY POS, by the cashier
-- of his own OPEN shift; the money goes into that shift: each unpaid order
-- gets its bill there (paid by the receiving cashier, cash / card / online,
-- one part, the slip's amount), each returned change a RIDER_CHANGE_BACK cash
-- entry (PKQ-09a "wapsi par hisaab"). orders_total = the sum of the settled
-- hand-overs' amounts, change_total = the sum of the change returned,
-- cash_total = the cash parts + the change (checked at COMMIT). Insert-only;
-- numbered; Idempotency-Key.
CREATE TABLE pos_rider_settlement (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  receipt_number bigint NOT NULL CHECK (receipt_number > 0),
  rider_id uuid NOT NULL,
  shift_id uuid NOT NULL,
  received_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  orders_total numeric(14,2) NOT NULL CHECK (orders_total >= 0),
  change_total numeric(14,2) NOT NULL CHECK (change_total >= 0),
  cash_total numeric(14,2) NOT NULL CHECK (cash_total >= 0),
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 3 AND 200 AND note = btrim(note))),
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  settled_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_rider_settlement_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_rider_settlement_number_unique UNIQUE (branch_id, receipt_number),
  CONSTRAINT pos_rider_settlement_request_unique UNIQUE (branch_id, received_by, request_key),
  CONSTRAINT pos_rider_settlement_rider FOREIGN KEY (rider_id, branch_id) REFERENCES pos_rider (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_settlement_shift FOREIGN KEY (shift_id, branch_id) REFERENCES pos_shift (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_settlement_cash CHECK (cash_total >= change_total AND cash_total <= orders_total + change_total)
);
CREATE INDEX pos_rider_settlement_rider_idx ON pos_rider_settlement (rider_id, created_at DESC, id DESC);
CREATE INDEX pos_rider_settlement_shift_idx ON pos_rider_settlement (shift_id);
CREATE INDEX pos_rider_settlement_branch_idx ON pos_rider_settlement (branch_id, created_at DESC, id DESC);

ALTER TABLE pos_rider_slip ADD CONSTRAINT pos_rider_slip_change_settlement FOREIGN KEY (change_settlement_id, branch_id)
  REFERENCES pos_rider_settlement (id, branch_id) ON DELETE RESTRICT;
ALTER TABLE pos_rider_handover ADD CONSTRAINT pos_rider_handover_settlement FOREIGN KEY (settlement_id, branch_id)
  REFERENCES pos_rider_settlement (id, branch_id) ON DELETE RESTRICT;
ALTER TABLE pos_bill ADD CONSTRAINT pos_bill_rider_settlement FOREIGN KEY (rider_settlement_id, branch_id)
  REFERENCES pos_rider_settlement (id, branch_id) ON DELETE RESTRICT;

-- 5d. Guards. Lock order (contract 2.4): shift -> business day -> rider ->
-- order -> tickets -> delivery area -> hand-over -> slip -> POS setting ->
-- document counter.
-- The service takes every lock first; the guards' locks are no-op backstops.
CREATE FUNCTION pos_guard_rider_slip() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  day_status text;
  r record;
  s record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.change_settlement_id IS NOT NULL OR NEW.change_returned_at IS NOT NULL THEN
      RAISE EXCEPTION 'A rider slip starts with its change out';
    END IF;
    IF NEW.shift_id IS NOT NULL THEN
      SELECT status, cashier_id, business_day_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
      IF s.status IS DISTINCT FROM 'OPEN' OR s.cashier_id <> NEW.handed_by OR s.business_day_id <> NEW.business_day_id THEN
        RAISE EXCEPTION 'A rider slip names the open shift of the cashier who hands over, in its day';
      END IF;
    END IF;
    SELECT status INTO day_status FROM pos_business_day WHERE id = NEW.business_day_id FOR SHARE;
    IF day_status IS DISTINCT FROM 'OPEN' THEN
      RAISE EXCEPTION 'Orders are handed to a rider only in the OPEN business day';
    END IF;
    SELECT active INTO r FROM pos_rider WHERE id = NEW.rider_id FOR SHARE;
    IF NOT r.active THEN
      RAISE EXCEPTION 'Orders are handed only to an active rider';
    END IF;
    NEW.created_tx := pg_current_xact_id();
    NEW.handed_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['change_settlement_id', 'change_returned_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['change_settlement_id', 'change_returned_at']) THEN
    RAISE EXCEPTION 'A rider slip keeps what was handed over';
  END IF;
  IF OLD.change_settlement_id IS NOT NULL THEN
    RAISE EXCEPTION 'A rider''s change is received back once';
  END IF;
  IF NEW.change_settlement_id IS NULL THEN
    IF NEW.change_returned_at IS NOT NULL THEN
      RAISE EXCEPTION 'A rider''s change is received back only in a rider receipt';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pos_rider_settlement t WHERE t.id = NEW.change_settlement_id AND t.rider_id = NEW.rider_id
                   AND t.settled_tx = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'A rider''s change comes back in a rider receipt of this transaction, for his own slip';
  END IF;
  NEW.change_returned_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_rider_slip_guard BEFORE INSERT OR UPDATE ON pos_rider_slip FOR EACH ROW EXECUTE FUNCTION pos_guard_rider_slip();
CREATE TRIGGER pos_rider_slip_no_delete BEFORE DELETE ON pos_rider_slip FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_rider_slip_no_truncate BEFORE TRUNCATE ON pos_rider_slip FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

CREATE FUNCTION pos_guard_rider_handover() RETURNS trigger LANGUAGE plpgsql AS $$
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
         OR NEW.tax_label IS DISTINCT FROM st.tax_label THEN
        RAISE EXCEPTION 'A hand-over records its order''s bill of this moment (items, delivery charge, tax setting)';
      END IF;
    END IF;
    NEW.due_at := sl.handed_at + make_interval(mins => NEW.return_minutes);
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'settlement_id', 'settled_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'settlement_id', 'settled_at']) THEN
    RAISE EXCEPTION 'A hand-over keeps its rider, order and amount';
  END IF;
  IF OLD.status <> 'OUT' THEN
    RAISE EXCEPTION 'A settled hand-over never changes';
  END IF;
  IF NEW.status = 'OUT' THEN
    IF NEW.settled_at IS NOT NULL THEN
      RAISE EXCEPTION 'A hand-over is settled only by a rider receipt';
    END IF;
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
CREATE TRIGGER pos_rider_handover_guard BEFORE INSERT OR UPDATE ON pos_rider_handover FOR EACH ROW EXECUTE FUNCTION pos_guard_rider_handover();
CREATE TRIGGER pos_rider_handover_no_delete BEFORE DELETE ON pos_rider_handover FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_rider_handover_no_truncate BEFORE TRUNCATE ON pos_rider_handover FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

CREATE FUNCTION pos_guard_rider_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
BEGIN
  SELECT status, cashier_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
  IF s.status IS DISTINCT FROM 'OPEN' OR s.cashier_id <> NEW.received_by THEN
    RAISE EXCEPTION 'A rider''s money is received by the cashier of an open shift, into that shift (R-61)';
  END IF;
  NEW.settled_tx := pg_current_xact_id();
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_rider_settlement_guard BEFORE INSERT ON pos_rider_settlement FOR EACH ROW EXECUTE FUNCTION pos_guard_rider_settlement();
CREATE TRIGGER pos_rider_settlement_immutable BEFORE UPDATE OR DELETE ON pos_rider_settlement FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_rider_settlement_no_truncate BEFORE TRUNCATE ON pos_rider_settlement FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- Bills. POS-3's pos_guard_bill is re-created with one change (PKQ-43): an
-- order of a closed day is still refused, except by a rider receipt for an
-- order out with a rider (the receipt is written in the receiving day's
-- shift; pos_guard_bill_rider below checks the receipt). Everything else is
-- POS-3's text.
CREATE OR REPLACE FUNCTION pos_guard_bill() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ord record;
  s record;
  setting record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.reprint_count <> OLD.reprint_count + 1
       OR (to_jsonb(NEW) - 'reprint_count') IS DISTINCT FROM (to_jsonb(OLD) - 'reprint_count') THEN
      RAISE EXCEPTION 'A paid bill never changes (R-46, R-49); only a reprint is counted, one at a time';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status <> 'PAID' OR NEW.reprint_count <> 0 THEN
    RAISE EXCEPTION 'A bill is written once, PAID, not yet reprinted';
  END IF;
  SELECT o.items_total, o.paid_at, d.status AS day_status INTO ord
    FROM pos_order o JOIN pos_business_day d ON d.id = o.business_day_id WHERE o.id = NEW.order_id;
  IF ord.paid_at IS NOT NULL THEN
    RAISE EXCEPTION 'This order is already paid';
  END IF;
  IF ord.day_status IS DISTINCT FROM 'OPEN' AND NOT (NEW.rider_settlement_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM pos_rider_handover h WHERE h.order_id = NEW.order_id AND h.status = 'OUT')) THEN
    RAISE EXCEPTION 'Only an order of the OPEN business day is paid; an order out with a rider is paid by his rider receipt, also after its day is closed (PKQ-43)';
  END IF;
  IF NEW.subtotal <> ord.items_total THEN
    RAISE EXCEPTION 'A bill''s subtotal is its order''s total';
  END IF;
  SELECT status, cashier_id, business_day_id, pos_counter_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
  IF s.status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'A bill is paid only in an open shift';
  END IF;
  IF NEW.paid_by <> s.cashier_id OR NEW.business_day_id <> s.business_day_id OR NEW.pos_counter_id <> s.pos_counter_id THEN
    RAISE EXCEPTION 'A bill is paid by its shift''s cashier, in the shift''s day and at its counter';
  END IF;
  SELECT tax_mode, tax_rate, tax_label INTO setting FROM pos_setting WHERE branch_id = NEW.branch_id;
  IF NEW.tax_mode IS DISTINCT FROM setting.tax_mode OR NEW.tax_rate IS DISTINCT FROM setting.tax_rate
     OR NEW.tax_label IS DISTINCT FROM setting.tax_label THEN
    RAISE EXCEPTION 'A bill takes the tax setting of the moment it is paid';
  END IF;
  NEW.paid_tx := pg_current_xact_id();
  NEW.paid_at := clock_timestamp();
  RETURN NEW;
END $$;

-- Then (pos_bill_rider_guard sorts after pos_bill_guard): the delivery charge
-- is the order's charge now; an order OUT with a rider is paid only by a rider receipt of
-- this transaction, for that rider, in the receipt's shift, for the slip's
-- amount (R-61); a rider receipt pays only orders OUT with its rider.
CREATE FUNCTION pos_guard_bill_rider() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  charge numeric(14,2);
  h record;
  t record;
BEGIN
  charge := pos_order_delivery_charge(NEW.order_id);
  IF NEW.delivery_charge IS DISTINCT FROM charge THEN
    RAISE EXCEPTION 'A bill carries its order''s delivery charge (%)', charge;
  END IF;
  SELECT rider_id, status, amount_due INTO h FROM pos_rider_handover WHERE order_id = NEW.order_id;
  IF h.status = 'OUT' THEN
    IF NEW.rider_settlement_id IS NULL THEN
      RAISE EXCEPTION 'This order is out with a rider: it is paid when his money is received (rider receipt, R-61)';
    END IF;
    SELECT rider_id, shift_id, settled_tx INTO t FROM pos_rider_settlement WHERE id = NEW.rider_settlement_id;
    IF t.rider_id IS DISTINCT FROM h.rider_id OR t.shift_id <> NEW.shift_id OR t.settled_tx <> pg_current_xact_id() THEN
      RAISE EXCEPTION 'A rider''s order is paid by a rider receipt of this transaction, for his own order, in the receipt''s shift';
    END IF;
    IF NEW.total <> h.amount_due THEN
      RAISE EXCEPTION 'A rider''s order is paid at the amount on his slip (%)', h.amount_due;
    END IF;
  ELSIF NEW.rider_settlement_id IS NOT NULL THEN
    RAISE EXCEPTION 'A rider receipt pays only orders out with that rider';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_bill_rider_guard BEFORE INSERT ON pos_bill FOR EACH ROW EXECUTE FUNCTION pos_guard_bill_rider();

-- A credit approval request is not made for an order out with a rider.
CREATE FUNCTION pos_guard_credit_request_rider() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_rider_handover WHERE order_id = NEW.order_id AND status = 'OUT') THEN
    RAISE EXCEPTION 'This order is out with a rider: it is paid when his money is received';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_credit_request_rider_guard BEFORE INSERT ON pos_credit_request FOR EACH ROW EXECUTE FUNCTION pos_guard_credit_request_rider();

-- 6. The cashier's account: RIDER_CHANGE (minus, the change given with a
-- slip, out of the giver's open shift; never more than the drawer) and
-- RIDER_CHANGE_BACK (plus, that change received back in a rider receipt,
-- into the receiving shift). One of each per slip at most.
ALTER TABLE pos_cash_entry
  ADD COLUMN rider_slip_id uuid,
  ADD COLUMN rider_settlement_id uuid,
  ADD CONSTRAINT pos_cash_entry_rider_slip FOREIGN KEY (rider_slip_id, branch_id) REFERENCES pos_rider_slip (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_cash_entry_rider_settlement FOREIGN KEY (rider_settlement_id, branch_id)
    REFERENCES pos_rider_settlement (id, branch_id) ON DELETE RESTRICT,
  DROP CONSTRAINT pos_cash_entry_kind_check,
  ADD CONSTRAINT pos_cash_entry_kind_check CHECK (kind IN ('FLOAT', 'SALE', 'COLLECTION', 'CASH_IN', 'CASH_OUT', 'RIDER_CHANGE', 'RIDER_CHANGE_BACK')),
  DROP CONSTRAINT pos_cash_entry_by_kind,
  ADD CONSTRAINT pos_cash_entry_by_kind CHECK ((kind = 'SALE') = (payment_id IS NOT NULL) AND (kind = 'COLLECTION') = (collection_id IS NOT NULL)
    AND (kind IN ('RIDER_CHANGE', 'RIDER_CHANGE_BACK')) = (rider_slip_id IS NOT NULL)
    AND (kind = 'RIDER_CHANGE_BACK') = (rider_settlement_id IS NOT NULL)
    AND CASE kind
    WHEN 'FLOAT' THEN amount >= 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'SALE' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'COLLECTION' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'CASH_IN' THEN amount > 0 AND reason IS NOT NULL AND request_key IS NOT NULL
    WHEN 'CASH_OUT' THEN amount < 0 AND reason IS NOT NULL AND request_key IS NOT NULL
    WHEN 'RIDER_CHANGE' THEN amount < 0 AND reason IS NULL AND request_key IS NULL
    ELSE amount > 0 AND reason IS NULL AND request_key IS NULL END);
CREATE UNIQUE INDEX pos_cash_entry_one_rider_change ON pos_cash_entry (rider_slip_id) WHERE kind = 'RIDER_CHANGE';
CREATE UNIQUE INDEX pos_cash_entry_one_rider_change_back ON pos_cash_entry (rider_slip_id) WHERE kind = 'RIDER_CHANGE_BACK';
CREATE INDEX pos_cash_entry_rider_settlement_idx ON pos_cash_entry (rider_settlement_id) WHERE rider_settlement_id IS NOT NULL;

-- Runs after POS-3's pos_cash_entry_guard (trigger names in order), which
-- locks the shift and checks it is OPEN and the writer is its cashier.
CREATE FUNCTION pos_guard_cash_entry_rider() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sl record;
  t record;
  drawer numeric(14,2);
BEGIN
  IF NEW.kind = 'RIDER_CHANGE' THEN
    SELECT shift_id, change_amount, created_tx INTO sl FROM pos_rider_slip WHERE id = NEW.rider_slip_id;
    IF sl.shift_id IS DISTINCT FROM NEW.shift_id OR sl.change_amount <> -NEW.amount OR sl.created_tx <> pg_current_xact_id() THEN
      RAISE EXCEPTION 'A RIDER_CHANGE entry is the change of a rider slip of this transaction, out of the slip''s shift';
    END IF;
    SELECT COALESCE(sum(amount), 0) INTO drawer FROM pos_cash_entry WHERE shift_id = NEW.shift_id;
    IF drawer + NEW.amount < 0 THEN
      RAISE EXCEPTION 'Change for a rider cannot be more than the cash in the drawer (%)', drawer;
    END IF;
  ELSIF NEW.kind = 'RIDER_CHANGE_BACK' THEN
    SELECT change_amount, change_settlement_id INTO sl FROM pos_rider_slip WHERE id = NEW.rider_slip_id;
    SELECT shift_id, settled_tx INTO t FROM pos_rider_settlement WHERE id = NEW.rider_settlement_id;
    IF sl.change_settlement_id IS DISTINCT FROM NEW.rider_settlement_id OR t.shift_id <> NEW.shift_id
       OR sl.change_amount <> NEW.amount OR t.settled_tx <> pg_current_xact_id() THEN
      RAISE EXCEPTION 'A RIDER_CHANGE_BACK entry is a slip''s change received back in a rider receipt of this transaction, into its shift';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_cash_entry_rider_guard BEFORE INSERT ON pos_cash_entry FOR EACH ROW EXECUTE FUNCTION pos_guard_cash_entry_rider();

-- 7. Checked at COMMIT (deferred):
--   slip: it hands over at least one order; its change left the giver's
--         drawer (RIDER_CHANGE of its amount in its shift);
--   rider receipt: it settles at least one order or one change; its totals
--         are the sums of what it settled; every bill it wrote belongs to an
--         order it settled; every change it took back is in the receiving
--         drawer; cash_total = its cash parts + the change.
CREATE FUNCTION pos_check_rider_slip_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pos_rider_handover h WHERE h.slip_id = NEW.id) THEN
    RAISE EXCEPTION 'Rider slip %: it hands over no order', NEW.slip_number;
  END IF;
  IF NEW.change_amount > 0 AND NOT EXISTS (
       SELECT 1 FROM pos_cash_entry e WHERE e.rider_slip_id = NEW.id AND e.kind = 'RIDER_CHANGE'
         AND e.amount = -NEW.change_amount AND e.shift_id = NEW.shift_id) THEN
    RAISE EXCEPTION 'Rider slip %: the change did not leave the giving cashier''s account', NEW.slip_number;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_rider_slip_state AFTER INSERT ON pos_rider_slip
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_rider_slip_state();

CREATE FUNCTION pos_check_rider_settlement_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  orders numeric(14,2);
  order_count integer;
  changes numeric(14,2);
  slip_count integer;
  cash numeric(14,2);
BEGIN
  SELECT COALESCE(sum(amount_due), 0), count(*) INTO orders, order_count FROM pos_rider_handover WHERE settlement_id = NEW.id;
  SELECT COALESCE(sum(change_amount), 0), count(*) INTO changes, slip_count FROM pos_rider_slip WHERE change_settlement_id = NEW.id;
  IF order_count + slip_count = 0 THEN
    RAISE EXCEPTION 'Rider receipt %: it settles no order and no change', NEW.receipt_number;
  END IF;
  IF orders <> NEW.orders_total OR changes <> NEW.change_total THEN
    RAISE EXCEPTION 'Rider receipt %: its totals (% + %) are not what it settled (% + %)',
      NEW.receipt_number, NEW.orders_total, NEW.change_total, orders, changes;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_bill b WHERE b.rider_settlement_id = NEW.id
             AND NOT EXISTS (SELECT 1 FROM pos_rider_handover h WHERE h.order_id = b.order_id AND h.settlement_id = NEW.id)) THEN
    RAISE EXCEPTION 'Rider receipt %: a bill it wrote is not for an order it settled', NEW.receipt_number;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_rider_slip sl WHERE sl.change_settlement_id = NEW.id
             AND NOT EXISTS (SELECT 1 FROM pos_cash_entry e WHERE e.rider_slip_id = sl.id AND e.kind = 'RIDER_CHANGE_BACK'
                               AND e.rider_settlement_id = NEW.id)) THEN
    RAISE EXCEPTION 'Rider receipt %: change taken back is not in the receiving cashier''s account', NEW.receipt_number;
  END IF;
  cash := changes + COALESCE((SELECT sum(p.amount) FROM pos_payment p JOIN pos_bill b ON b.id = p.bill_id
                              WHERE b.rider_settlement_id = NEW.id AND p.method_kind = 'CASH'), 0);
  IF cash <> NEW.cash_total THEN
    RAISE EXCEPTION 'Rider receipt %: cash total % is not its cash parts and change (%)', NEW.receipt_number, NEW.cash_total, cash;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_rider_settlement_state AFTER INSERT ON pos_rider_settlement
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_rider_settlement_state();

-- 8. Document numbers: RIDER_SLIP and RIDER_RECEIPT (per branch, from 1, no
-- gap). The POS-3 check function is re-created with the two new kinds.
ALTER TABLE pos_doc_counter DROP CONSTRAINT pos_doc_counter_doc_kind_check,
  ADD CONSTRAINT pos_doc_counter_doc_kind_check CHECK (doc_kind IN ('BILL', 'CREDIT_REQUEST', 'COLLECTION', 'RIDER_SLIP', 'RIDER_RECEIPT'));
CREATE OR REPLACE FUNCTION pos_check_doc_counter_used() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  used boolean;
BEGIN
  IF NEW.doc_kind = 'BILL' THEN
    used := EXISTS (SELECT 1 FROM pos_bill WHERE branch_id = NEW.branch_id AND bill_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'CREDIT_REQUEST' THEN
    used := EXISTS (SELECT 1 FROM pos_credit_request WHERE branch_id = NEW.branch_id AND request_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'COLLECTION' THEN
    used := EXISTS (SELECT 1 FROM pos_credit_collection WHERE branch_id = NEW.branch_id AND collection_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'RIDER_SLIP' THEN
    used := EXISTS (SELECT 1 FROM pos_rider_slip WHERE branch_id = NEW.branch_id AND slip_number = NEW.last_number);
  ELSE
    used := EXISTS (SELECT 1 FROM pos_rider_settlement WHERE branch_id = NEW.branch_id AND receipt_number = NEW.last_number);
  END IF;
  IF NOT used THEN
    RAISE EXCEPTION '% number % was drawn but no document has it', NEW.doc_kind, NEW.last_number;
  END IF;
  RETURN NULL;
END $$;

-- 9. Business day (PKQ-43, 2026-12-12; replaces the Master DEFAULT "not
-- closed while a rider is out"): the day may be closed while orders are out
-- with riders or a rider's change is not back (of this day or of an earlier
-- one), but only with a confirmation of what carries over, written in the
-- closing transaction by the closer (the API lets only holders of
-- pos.day.close.override confirm). The carried hand-overs keep their order and
-- day; their bills are written when the rider pays, in that day's receiving
-- shift (pos_guard_bill above). POS-3's day guard is re-created with one
-- change: an order out with a rider is not "unpaid" at the close.
CREATE OR REPLACE FUNCTION pos_guard_business_day() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' OR NEW.last_token <> 0 THEN
      RAISE EXCEPTION 'A business day starts OPEN with no token used';
    END IF;
    NEW.opened_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.business_date IS DISTINCT FROM OLD.business_date OR NEW.opened_by IS DISTINCT FROM OLD.opened_by
     OR NEW.opened_at IS DISTINCT FROM OLD.opened_at THEN
    RAISE EXCEPTION 'A business day keeps its branch, date and opening';
  END IF;
  IF OLD.status = 'CLOSED' THEN
    RAISE EXCEPTION 'A closed business day cannot change';
  END IF;
  IF NEW.status = 'CLOSED' THEN
    IF NEW.last_token <> OLD.last_token THEN
      RAISE EXCEPTION 'Closing a day does not use a token';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_order WHERE business_day_id = NEW.id AND kitchen_status <> 'DONE') THEN
      RAISE EXCEPTION 'A business day with orders that are not Done cannot be closed';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_shift WHERE business_day_id = NEW.id AND status = 'OPEN') THEN
      RAISE EXCEPTION 'A business day with an open shift cannot be closed';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_order o WHERE o.business_day_id = NEW.id AND o.paid_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM pos_rider_handover h WHERE h.order_id = o.id AND h.status = 'OUT')) THEN
      RAISE EXCEPTION 'A business day with unpaid orders cannot be closed';
    END IF;
    NEW.closed_at := clock_timestamp();
  ELSIF NEW.last_token NOT IN (OLD.last_token, OLD.last_token + 1) THEN
    RAISE EXCEPTION 'The token counter grows by one per order';
  END IF;
  RETURN NEW;
END $$;

CREATE TABLE pos_day_riders_carry (
  business_day_id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  confirmed_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  handover_count integer NOT NULL CHECK (handover_count >= 0),
  orders_due numeric(14,2) NOT NULL CHECK (orders_due >= 0),
  change_count integer NOT NULL CHECK (change_count >= 0),
  change_out numeric(14,2) NOT NULL CHECK (change_out >= 0),
  -- Build note MINOR-2 (pos-4-contract.md 19): which hand-overs and change
  -- slips were confirmed, not only how many and how much.
  out_digest text NOT NULL CHECK (out_digest ~ '^[0-9a-f]{32}$'),
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_day_riders_carry_day FOREIGN KEY (business_day_id, branch_id) REFERENCES pos_business_day (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_day_riders_carry_something CHECK (handover_count + change_count > 0)
);

-- Build note MINOR-2 (pos-4-contract.md 19): md5 of the sorted ids of the OUT
-- hand-overs and of the slips whose change is not back (branch-wide), so a
-- confirmation names exactly these, not only their count and sum.
CREATE FUNCTION pos_riders_out_digest(p_branch_id text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT md5('H:' || COALESCE((SELECT string_agg(id::text, ',' ORDER BY id) FROM pos_rider_handover
                               WHERE branch_id = p_branch_id AND status = 'OUT'), '')
          || ';C:' || COALESCE((SELECT string_agg(id::text, ',' ORDER BY id) FROM pos_rider_slip
                               WHERE branch_id = p_branch_id AND change_amount > 0 AND change_settlement_id IS NULL), ''))
$$;

CREATE FUNCTION pos_riders_out_matches(p_branch_id text, p_handovers integer, p_orders_due numeric, p_changes integer, p_change_out numeric,
  p_out_digest text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT (SELECT count(*) FROM pos_rider_handover WHERE branch_id = p_branch_id AND status = 'OUT') = p_handovers
     AND (SELECT COALESCE(sum(amount_due), 0) FROM pos_rider_handover WHERE branch_id = p_branch_id AND status = 'OUT') = p_orders_due
     AND (SELECT count(*) FROM pos_rider_slip WHERE branch_id = p_branch_id AND change_amount > 0 AND change_settlement_id IS NULL) = p_changes
     AND (SELECT COALESCE(sum(change_amount), 0) FROM pos_rider_slip
          WHERE branch_id = p_branch_id AND change_amount > 0 AND change_settlement_id IS NULL) = p_change_out
     AND pos_riders_out_digest(p_branch_id) = p_out_digest
$$;

CREATE FUNCTION pos_guard_day_riders_carry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  day_status text;
BEGIN
  SELECT status INTO day_status FROM pos_business_day WHERE id = NEW.business_day_id AND branch_id = NEW.branch_id FOR UPDATE;
  IF day_status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'What carries over is confirmed while closing the OPEN business day';
  END IF;
  IF NOT pos_riders_out_matches(NEW.branch_id, NEW.handover_count, NEW.orders_due, NEW.change_count, NEW.change_out, NEW.out_digest) THEN
    RAISE EXCEPTION 'The confirmation names exactly the orders and change out with riders now';
  END IF;
  NEW.created_tx := pg_current_xact_id();
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_day_riders_carry_guard BEFORE INSERT ON pos_day_riders_carry FOR EACH ROW EXECUTE FUNCTION pos_guard_day_riders_carry();
CREATE TRIGGER pos_day_riders_carry_immutable BEFORE UPDATE OR DELETE ON pos_day_riders_carry FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_day_riders_carry_no_truncate BEFORE TRUNCATE ON pos_day_riders_carry FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- Build note MINOR-1 (pos-4-contract.md 19): checked at COMMIT, a confirmation
-- exists only with the close of its day by the one who confirmed it (a row
-- committed without the close would block every later close).
CREATE FUNCTION pos_check_day_riders_carry_closed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pos_business_day d WHERE d.id = NEW.business_day_id AND d.status = 'CLOSED'
                   AND d.closed_by = NEW.confirmed_by) THEN
    RAISE EXCEPTION 'A confirmation of what carries over is written only with the close of its day, by its closer (PKQ-43)';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_day_riders_carry_closed AFTER INSERT ON pos_day_riders_carry
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_day_riders_carry_closed();

-- Runs after POS-2 / POS-3's day guard (trigger names in order).
CREATE FUNCTION pos_guard_business_day_riders() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  k record;
BEGIN
  IF OLD.status = 'OPEN' AND NEW.status = 'CLOSED'
     AND (EXISTS (SELECT 1 FROM pos_rider_handover WHERE branch_id = NEW.branch_id AND status = 'OUT')
          OR EXISTS (SELECT 1 FROM pos_rider_slip WHERE branch_id = NEW.branch_id AND change_amount > 0 AND change_settlement_id IS NULL)) THEN
    SELECT confirmed_by, created_tx, handover_count, orders_due, change_count, change_out, out_digest INTO k
      FROM pos_day_riders_carry WHERE business_day_id = NEW.id;
    IF NOT FOUND OR k.created_tx <> pg_current_xact_id() OR k.confirmed_by IS DISTINCT FROM NEW.closed_by
       OR NOT pos_riders_out_matches(NEW.branch_id, k.handover_count, k.orders_due, k.change_count, k.change_out, k.out_digest) THEN
      RAISE EXCEPTION 'A business day with orders or change still out with riders is closed only with a Manager''s confirmation of what carries over (PKQ-43)';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_business_day_riders_guard BEFORE UPDATE OF status ON pos_business_day
FOR EACH ROW EXECUTE FUNCTION pos_guard_business_day_riders();

-- 10. The tax setting does not change while an unpaid bill is out with a
-- rider (his slip and the customer's copy show the total of that moment).
CREATE FUNCTION pos_guard_setting_riders() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.tax_mode, NEW.tax_rate, NEW.tax_label) IS DISTINCT FROM (OLD.tax_mode, OLD.tax_rate, OLD.tax_label)
     AND EXISTS (SELECT 1 FROM pos_rider_handover WHERE branch_id = NEW.branch_id AND status = 'OUT' AND NOT paid_before) THEN
    RAISE EXCEPTION 'The tax setting cannot change while unpaid bills are out with riders';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_setting_tax_riders_guard BEFORE UPDATE OF tax_mode, tax_rate, tax_label ON pos_setting
FOR EACH ROW EXECUTE FUNCTION pos_guard_setting_riders();

-- 11. Money audit: delivery areas, riders, slips (HANDOVER), rider receipts
-- (RECEIVE), delivery charge changes (ORDER / DELIVERY_CHARGE, PKQ-41), a day
-- closed with riders out (BUSINESS_DAY / CLOSE_RIDERS_OUT, PKQ-43).
ALTER TABLE pos_money_audit
  DROP CONSTRAINT pos_money_audit_entity_type_check,
  ADD CONSTRAINT pos_money_audit_entity_type_check CHECK (entity_type IN ('SHIFT', 'BILL', 'CUSTOMER', 'PAYMENT_METHOD', 'CREDIT_REQUEST',
    'COLLECTION', 'DELIVERY_AREA', 'RIDER', 'RIDER_SLIP', 'RIDER_RECEIPT', 'ORDER', 'BUSINESS_DAY')),
  DROP CONSTRAINT pos_money_audit_action_check,
  ADD CONSTRAINT pos_money_audit_action_check CHECK (action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW', 'PAY', 'REPRINT', 'CREATE',
    'UPDATE', 'OPENING_BALANCE', 'REQUEST', 'APPROVE', 'REJECT', 'CANCEL', 'COLLECT', 'HANDOVER', 'RECEIVE', 'DELIVERY_CHARGE',
    'CLOSE_RIDERS_OUT')),
  DROP CONSTRAINT pos_money_audit_action,
  ADD CONSTRAINT pos_money_audit_action CHECK (CASE entity_type
    WHEN 'SHIFT' THEN action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW')
    WHEN 'BILL' THEN action IN ('PAY', 'REPRINT')
    WHEN 'CUSTOMER' THEN action IN ('CREATE', 'UPDATE', 'OPENING_BALANCE')
    WHEN 'CREDIT_REQUEST' THEN action IN ('REQUEST', 'APPROVE', 'REJECT', 'CANCEL')
    WHEN 'COLLECTION' THEN action = 'COLLECT'
    WHEN 'RIDER_SLIP' THEN action = 'HANDOVER'
    WHEN 'RIDER_RECEIPT' THEN action = 'RECEIVE'
    WHEN 'ORDER' THEN action = 'DELIVERY_CHARGE'
    WHEN 'BUSINESS_DAY' THEN action = 'CLOSE_RIDERS_OUT'
    ELSE action IN ('CREATE', 'UPDATE') END);

-- 12. Notifications (P1a): the "rider late" INFO notification (PKQ-40) and its
-- resolve; entity type POS_RIDER_HANDOVER. No lock-screen token
-- (notification_action_token unchanged).
ALTER TABLE outbox_event DROP CONSTRAINT outbox_event_entity_type_check;
ALTER TABLE outbox_event ADD CONSTRAINT outbox_event_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST', 'POS_RIDER_HANDOVER'));
ALTER TABLE notification DROP CONSTRAINT notification_entity_type_check;
ALTER TABLE notification ADD CONSTRAINT notification_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST', 'POS_RIDER_HANDOVER'));
ALTER TABLE notification_action DROP CONSTRAINT notification_action_entity_type_check;
ALTER TABLE notification_action ADD CONSTRAINT notification_action_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST', 'POS_RIDER_HANDOVER'));

-- 13. Live data: POS_RIDER (one row per rider: what he owes now), view
-- permission pos.rider.view.
ALTER TABLE data_change DROP CONSTRAINT data_change_entity_type_check;
ALTER TABLE data_change ADD CONSTRAINT data_change_entity_type_check
  CHECK (entity_type IN ('TRANSFER', 'REQUISITION', 'COUNT', 'STOCK_POSITION', 'BULK', 'MENU', 'POS_ORDER', 'KDS_TICKET', 'POS_RIDER'));
ALTER TABLE data_change ADD CONSTRAINT data_change_pos_rider_permission
  CHECK (entity_type <> 'POS_RIDER' OR view_permission = 'pos.rider.view');

-- 14. Permissions (contract 4). Manager starts with every new code
-- (ADR-0015); Cashier with view, hand-over, receive (PKQ-39: the cashier
-- assigns the rider) and the delivery charge change (PKQ-41; an Owner can
-- take it from one person on the matrix), not with closing the day while
-- riders are out (PKQ-43: Manager / Owner); Store Keeper, Kitchen and Station
-- with none.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'pos.rider.view'), ('MANAGER', 'pos.rider.manage'), ('MANAGER', 'pos.delivery.handover'),
  ('MANAGER', 'pos.rider.receive'), ('MANAGER', 'pos.rider.alert'), ('MANAGER', 'pos.delivery.charge.edit'),
  ('MANAGER', 'pos.day.close.override'),
  ('CASHIER', 'pos.rider.view'), ('CASHIER', 'pos.delivery.handover'), ('CASHIER', 'pos.rider.receive'),
  ('CASHIER', 'pos.delivery.charge.edit')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once any POS-4 record exists: a delivery
-- area, rider, slip, hand-over, rider receipt, rider cash entry, rider
-- document number, delivery charge change, day closed with riders out,
-- money-audit row of a POS-4 kind, a "rider late" notification, a POS_RIDER
-- live row, or a per-user override of a POS-4 code. Otherwise it removes the
-- POS-4 objects and seeds and restores every POS-3 check and function
-- exactly.
LOCK TABLE pos_setting, pos_business_day, pos_order, pos_bill, pos_cash_entry, pos_doc_counter, pos_money_audit, pos_credit_request,
  outbox_event, notification, notification_action, data_change, user_permission_override, pos_delivery_charge_change,
  pos_day_riders_carry IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_rider_slip) OR EXISTS (SELECT 1 FROM pos_rider_handover) OR EXISTS (SELECT 1 FROM pos_rider_settlement)
     OR EXISTS (SELECT 1 FROM pos_cash_entry WHERE rider_slip_id IS NOT NULL OR rider_settlement_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_doc_counter WHERE doc_kind IN ('RIDER_SLIP', 'RIDER_RECEIPT')) THEN
    RAISE EXCEPTION 'Rollback of POS-4 refused: rider hand-overs or receipts exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_delivery_area) OR EXISTS (SELECT 1 FROM pos_rider)
     OR EXISTS (SELECT 1 FROM pos_order WHERE delivery_area_id IS NOT NULL OR area_delivery_charge <> 0)
     OR EXISTS (SELECT 1 FROM pos_bill WHERE delivery_charge <> 0 OR rider_settlement_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_delivery_charge_change) OR EXISTS (SELECT 1 FROM pos_day_riders_carry) THEN
    RAISE EXCEPTION 'Rollback of POS-4 refused: delivery areas or riders exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_money_audit WHERE entity_type IN ('DELIVERY_AREA', 'RIDER', 'RIDER_SLIP', 'RIDER_RECEIPT', 'ORDER',
       'BUSINESS_DAY')) THEN
    RAISE EXCEPTION 'Rollback of POS-4 refused: the money audit has POS-4 rows';
  END IF;
  IF EXISTS (SELECT 1 FROM outbox_event WHERE entity_type = 'POS_RIDER_HANDOVER')
     OR EXISTS (SELECT 1 FROM notification WHERE entity_type = 'POS_RIDER_HANDOVER')
     OR EXISTS (SELECT 1 FROM notification_action WHERE entity_type = 'POS_RIDER_HANDOVER')
     OR EXISTS (SELECT 1 FROM data_change WHERE entity_type = 'POS_RIDER') THEN
    RAISE EXCEPTION 'Rollback of POS-4 refused: rider notifications or live rows exist';
  END IF;
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('pos.rider.view', 'pos.rider.manage',
       'pos.delivery.handover', 'pos.rider.receive', 'pos.rider.alert', 'pos.delivery.charge.edit', 'pos.day.close.override')) THEN
    RAISE EXCEPTION 'Rollback of POS-4 refused: per-user overrides of POS-4 permissions exist; an Owner must remove them first';
  END IF;
END $$;

DELETE FROM role_permission WHERE permission_code IN ('pos.rider.view', 'pos.rider.manage', 'pos.delivery.handover',
  'pos.rider.receive', 'pos.rider.alert', 'pos.delivery.charge.edit', 'pos.day.close.override');

ALTER TABLE data_change DROP CONSTRAINT data_change_pos_rider_permission;
ALTER TABLE data_change DROP CONSTRAINT data_change_entity_type_check;
ALTER TABLE data_change ADD CONSTRAINT data_change_entity_type_check
  CHECK (entity_type IN ('TRANSFER', 'REQUISITION', 'COUNT', 'STOCK_POSITION', 'BULK', 'MENU', 'POS_ORDER', 'KDS_TICKET'));
ALTER TABLE notification_action DROP CONSTRAINT notification_action_entity_type_check;
ALTER TABLE notification_action ADD CONSTRAINT notification_action_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST'));
ALTER TABLE notification DROP CONSTRAINT notification_entity_type_check;
ALTER TABLE notification ADD CONSTRAINT notification_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST'));
ALTER TABLE outbox_event DROP CONSTRAINT outbox_event_entity_type_check;
ALTER TABLE outbox_event ADD CONSTRAINT outbox_event_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST'));

ALTER TABLE pos_money_audit
  DROP CONSTRAINT pos_money_audit_action,
  ADD CONSTRAINT pos_money_audit_action CHECK (CASE entity_type
    WHEN 'SHIFT' THEN action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW')
    WHEN 'BILL' THEN action IN ('PAY', 'REPRINT')
    WHEN 'CUSTOMER' THEN action IN ('CREATE', 'UPDATE', 'OPENING_BALANCE')
    WHEN 'CREDIT_REQUEST' THEN action IN ('REQUEST', 'APPROVE', 'REJECT', 'CANCEL')
    WHEN 'COLLECTION' THEN action = 'COLLECT'
    ELSE action IN ('CREATE', 'UPDATE') END),
  DROP CONSTRAINT pos_money_audit_action_check,
  ADD CONSTRAINT pos_money_audit_action_check CHECK (action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW', 'PAY', 'REPRINT', 'CREATE',
    'UPDATE', 'OPENING_BALANCE', 'REQUEST', 'APPROVE', 'REJECT', 'CANCEL', 'COLLECT')),
  DROP CONSTRAINT pos_money_audit_entity_type_check,
  ADD CONSTRAINT pos_money_audit_entity_type_check CHECK (entity_type IN ('SHIFT', 'BILL', 'CUSTOMER', 'PAYMENT_METHOD', 'CREDIT_REQUEST',
    'COLLECTION'));

DROP TRIGGER pos_setting_tax_riders_guard ON pos_setting;
DROP FUNCTION pos_guard_setting_riders();
DROP TRIGGER pos_business_day_riders_guard ON pos_business_day;
DROP FUNCTION pos_guard_business_day_riders();
DROP TRIGGER pos_day_riders_carry_closed ON pos_day_riders_carry;
DROP FUNCTION pos_check_day_riders_carry_closed();
DROP TABLE pos_day_riders_carry;
DROP FUNCTION pos_guard_day_riders_carry();
DROP FUNCTION pos_riders_out_matches(text, integer, numeric, integer, numeric, text);
DROP FUNCTION pos_riders_out_digest(text);
CREATE OR REPLACE FUNCTION pos_guard_business_day() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' OR NEW.last_token <> 0 THEN
      RAISE EXCEPTION 'A business day starts OPEN with no token used';
    END IF;
    NEW.opened_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.business_date IS DISTINCT FROM OLD.business_date OR NEW.opened_by IS DISTINCT FROM OLD.opened_by
     OR NEW.opened_at IS DISTINCT FROM OLD.opened_at THEN
    RAISE EXCEPTION 'A business day keeps its branch, date and opening';
  END IF;
  IF OLD.status = 'CLOSED' THEN
    RAISE EXCEPTION 'A closed business day cannot change';
  END IF;
  IF NEW.status = 'CLOSED' THEN
    IF NEW.last_token <> OLD.last_token THEN
      RAISE EXCEPTION 'Closing a day does not use a token';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_order WHERE business_day_id = NEW.id AND kitchen_status <> 'DONE') THEN
      RAISE EXCEPTION 'A business day with orders that are not Done cannot be closed';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_shift WHERE business_day_id = NEW.id AND status = 'OPEN') THEN
      RAISE EXCEPTION 'A business day with an open shift cannot be closed';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_order WHERE business_day_id = NEW.id AND paid_at IS NULL) THEN
      RAISE EXCEPTION 'A business day with unpaid orders cannot be closed';
    END IF;
    NEW.closed_at := clock_timestamp();
  ELSIF NEW.last_token NOT IN (OLD.last_token, OLD.last_token + 1) THEN
    RAISE EXCEPTION 'The token counter grows by one per order';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION pos_check_doc_counter_used() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  used boolean;
BEGIN
  IF NEW.doc_kind = 'BILL' THEN
    used := EXISTS (SELECT 1 FROM pos_bill WHERE branch_id = NEW.branch_id AND bill_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'CREDIT_REQUEST' THEN
    used := EXISTS (SELECT 1 FROM pos_credit_request WHERE branch_id = NEW.branch_id AND request_number = NEW.last_number);
  ELSE
    used := EXISTS (SELECT 1 FROM pos_credit_collection WHERE branch_id = NEW.branch_id AND collection_number = NEW.last_number);
  END IF;
  IF NOT used THEN
    RAISE EXCEPTION '% number % was drawn but no document has it', NEW.doc_kind, NEW.last_number;
  END IF;
  RETURN NULL;
END $$;
ALTER TABLE pos_doc_counter DROP CONSTRAINT pos_doc_counter_doc_kind_check,
  ADD CONSTRAINT pos_doc_counter_doc_kind_check CHECK (doc_kind IN ('BILL', 'CREDIT_REQUEST', 'COLLECTION'));

DROP TRIGGER pos_cash_entry_rider_guard ON pos_cash_entry;
DROP FUNCTION pos_guard_cash_entry_rider();
DROP INDEX pos_cash_entry_rider_settlement_idx;
DROP INDEX pos_cash_entry_one_rider_change_back;
DROP INDEX pos_cash_entry_one_rider_change;
ALTER TABLE pos_cash_entry
  DROP CONSTRAINT pos_cash_entry_by_kind,
  ADD CONSTRAINT pos_cash_entry_by_kind CHECK ((kind = 'SALE') = (payment_id IS NOT NULL) AND (kind = 'COLLECTION') = (collection_id IS NOT NULL)
    AND CASE kind
    WHEN 'FLOAT' THEN amount >= 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'SALE' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'COLLECTION' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'CASH_IN' THEN amount > 0 AND reason IS NOT NULL AND request_key IS NOT NULL
    ELSE amount < 0 AND reason IS NOT NULL AND request_key IS NOT NULL END),
  DROP CONSTRAINT pos_cash_entry_kind_check,
  ADD CONSTRAINT pos_cash_entry_kind_check CHECK (kind IN ('FLOAT', 'SALE', 'COLLECTION', 'CASH_IN', 'CASH_OUT')),
  DROP CONSTRAINT pos_cash_entry_rider_settlement,
  DROP CONSTRAINT pos_cash_entry_rider_slip,
  DROP COLUMN rider_settlement_id,
  DROP COLUMN rider_slip_id;

DROP TRIGGER pos_credit_request_rider_guard ON pos_credit_request;
DROP FUNCTION pos_guard_credit_request_rider();
DROP TRIGGER pos_bill_rider_guard ON pos_bill;
DROP FUNCTION pos_guard_bill_rider();
CREATE OR REPLACE FUNCTION pos_guard_bill() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ord record;
  s record;
  setting record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.reprint_count <> OLD.reprint_count + 1
       OR (to_jsonb(NEW) - 'reprint_count') IS DISTINCT FROM (to_jsonb(OLD) - 'reprint_count') THEN
      RAISE EXCEPTION 'A paid bill never changes (R-46, R-49); only a reprint is counted, one at a time';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status <> 'PAID' OR NEW.reprint_count <> 0 THEN
    RAISE EXCEPTION 'A bill is written once, PAID, not yet reprinted';
  END IF;
  SELECT o.items_total, o.paid_at, d.status AS day_status INTO ord
    FROM pos_order o JOIN pos_business_day d ON d.id = o.business_day_id WHERE o.id = NEW.order_id;
  IF ord.paid_at IS NOT NULL THEN
    RAISE EXCEPTION 'This order is already paid';
  END IF;
  IF ord.day_status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'Only an order of the OPEN business day is paid in POS-3 (review MINOR-6; POS-4 changes this for riders)';
  END IF;
  IF NEW.subtotal <> ord.items_total THEN
    RAISE EXCEPTION 'A bill''s subtotal is its order''s total';
  END IF;
  SELECT status, cashier_id, business_day_id, pos_counter_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
  IF s.status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'A bill is paid only in an open shift';
  END IF;
  IF NEW.paid_by <> s.cashier_id OR NEW.business_day_id <> s.business_day_id OR NEW.pos_counter_id <> s.pos_counter_id THEN
    RAISE EXCEPTION 'A bill is paid by its shift''s cashier, in the shift''s day and at its counter';
  END IF;
  SELECT tax_mode, tax_rate, tax_label INTO setting FROM pos_setting WHERE branch_id = NEW.branch_id;
  IF NEW.tax_mode IS DISTINCT FROM setting.tax_mode OR NEW.tax_rate IS DISTINCT FROM setting.tax_rate
     OR NEW.tax_label IS DISTINCT FROM setting.tax_label THEN
    RAISE EXCEPTION 'A bill takes the tax setting of the moment it is paid';
  END IF;
  NEW.paid_tx := pg_current_xact_id();
  NEW.paid_at := clock_timestamp();
  RETURN NEW;
END $$;
DROP INDEX pos_bill_rider_settlement_idx;
ALTER TABLE pos_bill
  DROP CONSTRAINT pos_bill_rider_settlement,
  DROP CONSTRAINT pos_bill_total,
  DROP CONSTRAINT pos_bill_tax,
  ADD CONSTRAINT pos_bill_tax CHECK (tax_amount = pos_bill_tax(subtotal - discount_total, tax_mode, tax_rate)),
  ADD CONSTRAINT pos_bill_total CHECK (total = subtotal - discount_total + CASE WHEN tax_mode = 'EXCLUSIVE' THEN tax_amount ELSE 0 END),
  DROP COLUMN rider_settlement_id,
  DROP COLUMN delivery_charge;

DROP TABLE pos_rider_handover;
DROP TABLE pos_rider_slip;
DROP TABLE pos_rider_settlement;
DROP FUNCTION pos_check_rider_settlement_state();
DROP FUNCTION pos_check_rider_slip_state();
DROP FUNCTION pos_guard_rider_settlement();
DROP FUNCTION pos_guard_rider_handover();
DROP FUNCTION pos_guard_rider_slip();

DROP TABLE pos_delivery_charge_change;
DROP FUNCTION pos_guard_delivery_charge_change();
DROP FUNCTION pos_order_delivery_charge(uuid);
DROP TRIGGER pos_order_delivery_guard ON pos_order;
DROP FUNCTION pos_guard_order_delivery();
ALTER TABLE pos_order
  DROP CONSTRAINT pos_order_delivery_fields,
  DROP CONSTRAINT pos_order_delivery_area,
  DROP COLUMN area_delivery_charge,
  DROP COLUMN delivery_area_id;

DROP TABLE pos_rider;
DROP FUNCTION pos_guard_rider();
DROP TABLE pos_delivery_area;
