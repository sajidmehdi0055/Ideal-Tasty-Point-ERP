-- Up Migration
-- Mahir parity slice 11.3: tax by payment method, bill number mark, tax invoice switch (docs/engineering/
-- mahir-11.3-tax-bill-number-contract.md; owner answers PKQ-275 to 279, 213). Additive: new columns, all empty (tax off or one rate:
-- nothing changes), small guards, one view, one read function. Re-created with the parts marked 11.3: seven POS functions
-- and the two that post a closed day (10.3); one CHECK of pos_bill is replaced by a wider one. No bill, payment, refund,
-- hand-over or posted entry is changed. "Cash rate" and "digital rate" are the two tax groups CASH and DIGITAL.

-- 1. Settings. tax_rate stays the rate of the cash group; digital_tax_rate is written only when it differs (NULL = one rate for
--    every payment, as before). The mark before the bill number; the tax invoice lines and their switch.
ALTER TABLE pos_setting
  ADD COLUMN digital_tax_rate numeric(5,2) CHECK (digital_tax_rate > 0 AND digital_tax_rate < 100),
  ADD COLUMN bill_mark text CHECK (bill_mark ~ '^[A-Z][A-Z0-9]{0,7}$'),
  ADD COLUMN tax_invoice_on boolean NOT NULL DEFAULT false,
  ADD COLUMN tax_invoice_authority text CHECK (char_length(tax_invoice_authority) BETWEEN 1 AND 20 AND tax_invoice_authority = btrim(tax_invoice_authority)),
  ADD COLUMN tax_registered_name text CHECK (char_length(tax_registered_name) BETWEEN 1 AND 100 AND tax_registered_name = btrim(tax_registered_name)),
  ADD COLUMN tax_registration_no text CHECK (char_length(tax_registration_no) BETWEEN 1 AND 30 AND tax_registration_no = btrim(tax_registration_no)),
  ADD CONSTRAINT pos_setting_two_rates CHECK (digital_tax_rate IS NULL OR (tax_rate IS NOT NULL AND digital_tax_rate <> tax_rate)),
  ADD CONSTRAINT pos_setting_tax_invoice CHECK (NOT tax_invoice_on
    OR (tax_mode IS NOT NULL AND num_nulls(tax_invoice_authority, tax_registered_name, tax_registration_no) = 0));

CREATE OR REPLACE FUNCTION pos_guard_setting_riders() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.tax_mode, NEW.tax_rate, NEW.tax_label, NEW.digital_tax_rate) IS DISTINCT FROM (OLD.tax_mode, OLD.tax_rate, OLD.tax_label, OLD.digital_tax_rate)
     AND EXISTS (SELECT 1 FROM pos_rider_handover WHERE branch_id = NEW.branch_id AND status = 'OUT' AND NOT paid_before) THEN
    RAISE EXCEPTION 'The tax setting cannot change while unpaid bills are out with riders';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER pos_setting_tax_riders_guard ON pos_setting;
CREATE TRIGGER pos_setting_tax_riders_guard BEFORE UPDATE OF tax_mode, tax_rate, tax_label, digital_tax_rate ON pos_setting
FOR EACH ROW EXECUTE FUNCTION pos_guard_setting_riders();

-- 2. Every payment method has its group. Start: Cash and Credit = CASH, the others = DIGITAL; a new method the same, unless it says
--    otherwise. Cash itself stays CASH: what an unpaid order or a rider owes is the cash total. The rows' updated_at stays.
ALTER TABLE pos_payment_method ADD COLUMN tax_group text CHECK (tax_group IN ('CASH', 'DIGITAL'));
ALTER TABLE pos_payment_method DISABLE TRIGGER pos_payment_method_guard;
UPDATE pos_payment_method SET tax_group = CASE WHEN kind IN ('CASH', 'CREDIT') THEN 'CASH' ELSE 'DIGITAL' END;
ALTER TABLE pos_payment_method ENABLE TRIGGER pos_payment_method_guard;
ALTER TABLE pos_payment_method ALTER COLUMN tax_group SET NOT NULL,
  ADD CONSTRAINT pos_payment_method_cash_rate CHECK (kind <> 'CASH' OR tax_group = 'CASH');

CREATE FUNCTION pos_guard_method_tax_group() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE two_rates boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.tax_group := COALESCE(NEW.tax_group, CASE WHEN NEW.kind IN ('CASH', 'CREDIT') THEN 'CASH' ELSE 'DIGITAL' END);
  ELSIF NEW.tax_group IS DISTINCT FROM OLD.tax_group THEN
    -- Waits for payments and hand-overs that are being saved (they hold the setting FOR SHARE).
    SELECT digital_tax_rate IS NOT NULL INTO two_rates FROM pos_setting WHERE branch_id = NEW.branch_id FOR UPDATE;
    IF two_rates AND EXISTS (SELECT 1 FROM pos_rider_handover WHERE branch_id = NEW.branch_id AND status = 'OUT' AND NOT paid_before) THEN
      RAISE EXCEPTION 'The tax setting cannot change while unpaid bills are out with riders';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_payment_method_tax_group_guard BEFORE INSERT OR UPDATE OF tax_group ON pos_payment_method
FOR EACH ROW EXECUTE FUNCTION pos_guard_method_tax_group();

-- 3. Bills. One rate for all: tax_group NULL (every bill until today). Two rates in force: tax_group names the group of tax_rate;
--    paid by both groups, tax_group is CASH, tax_rate the cash rate, and the digital part stands in the three digital columns
--    (its amount holds its tax). tax_amount and total always hold both. Mark and tax invoice lines: as printed on the original.
ALTER TABLE pos_bill
  ADD COLUMN tax_group text CHECK (tax_group IN ('CASH', 'DIGITAL')),
  ADD COLUMN digital_tax_rate numeric(5,2) CHECK (digital_tax_rate > 0 AND digital_tax_rate < 100),
  ADD COLUMN digital_amount numeric(14,2),
  ADD COLUMN digital_tax_amount numeric(14,2),
  ADD COLUMN bill_mark text CHECK (bill_mark ~ '^[A-Z][A-Z0-9]{0,7}$'),
  ADD COLUMN tax_invoice_authority text CHECK (char_length(tax_invoice_authority) BETWEEN 1 AND 20),
  ADD COLUMN tax_registered_name text CHECK (char_length(tax_registered_name) BETWEEN 1 AND 100),
  ADD COLUMN tax_registration_no text CHECK (char_length(tax_registration_no) BETWEEN 1 AND 30),
  ADD CONSTRAINT pos_bill_tax_group CHECK ((tax_group IS NULL OR tax_mode IS NOT NULL)
    AND num_nulls(digital_tax_rate, digital_amount, digital_tax_amount) IN (0, 3)
    AND (digital_amount IS NULL OR (tax_group IS NOT DISTINCT FROM 'CASH' AND digital_tax_rate <> tax_rate AND digital_amount > 0 AND digital_amount < total))),
  ADD CONSTRAINT pos_bill_tax_invoice CHECK (num_nulls(tax_invoice_authority, tax_registered_name, tax_registration_no) = 3
    OR (tax_mode IS NOT NULL AND num_nulls(tax_invoice_authority, tax_registered_name, tax_registration_no) = 0)),
  DROP CONSTRAINT pos_bill_tax,
  -- Two rates: the tax of each group is the tax inside its amount, and one of the two groups is exactly the rest of the bill
  -- (its tax is the tax on top of its base). That the bases add up to the bill is the unchanged CHECK pos_bill_total.
  ADD CONSTRAINT pos_bill_tax CHECK (CASE WHEN digital_amount IS NULL
    THEN tax_amount = pos_bill_tax(subtotal - cancelled_total + delivery_charge - discount_total, tax_mode, tax_rate)
    ELSE digital_tax_amount = pos_bill_tax(digital_amount, 'INCLUSIVE', digital_tax_rate)
     AND tax_amount - digital_tax_amount = pos_bill_tax(total - digital_amount, 'INCLUSIVE', tax_rate)
     AND (tax_mode = 'INCLUSIVE' OR digital_tax_amount = pos_bill_tax(digital_amount - digital_tax_amount, 'EXCLUSIVE', digital_tax_rate)
       OR tax_amount - digital_tax_amount = pos_bill_tax(total - digital_amount - (tax_amount - digital_tax_amount), 'EXCLUSIVE', tax_rate)) END);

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
  -- 11.3: the setting stands until this payment is saved (FOR SHARE), so its methods are read at the same moment. With two
  -- rates the bill names the group its rate belongs to; its mark and its tax invoice lines are the setting's of now.
  SELECT st.tax_mode, st.tax_rate, st.tax_label, st.digital_tax_rate, st.bill_mark,
         CASE WHEN st.tax_invoice_on THEN st.tax_invoice_authority END AS authority, CASE WHEN st.tax_invoice_on THEN st.tax_registered_name END AS registered_name,
         CASE WHEN st.tax_invoice_on THEN st.tax_registration_no END AS registration_no
    INTO setting FROM pos_setting st WHERE st.branch_id = NEW.branch_id FOR SHARE;
  IF NEW.tax_mode IS DISTINCT FROM setting.tax_mode OR NEW.tax_label IS DISTINCT FROM setting.tax_label
     OR (NEW.tax_group IS NULL) <> (setting.digital_tax_rate IS NULL)
     OR NEW.tax_rate IS DISTINCT FROM (CASE WHEN NEW.tax_group = 'DIGITAL' THEN setting.digital_tax_rate ELSE setting.tax_rate END)
     OR (NEW.digital_tax_rate IS NOT NULL AND NEW.digital_tax_rate IS DISTINCT FROM setting.digital_tax_rate) THEN
    RAISE EXCEPTION 'A bill takes the tax setting of the moment it is paid';
  END IF;
  IF NEW.bill_mark IS DISTINCT FROM setting.bill_mark OR NEW.tax_invoice_authority IS DISTINCT FROM setting.authority
     OR NEW.tax_registered_name IS DISTINCT FROM setting.registered_name OR NEW.tax_registration_no IS DISTINCT FROM setting.registration_no THEN
    RAISE EXCEPTION 'A bill takes the tax setting of the moment it is paid (its mark and its tax invoice lines too)';
  END IF;
  NEW.paid_tx := pg_current_xact_id();
  NEW.paid_at := clock_timestamp();
  RETURN NEW;
END $$;

-- 4. A payment part keeps the group its method had when it was paid (NULL while one rate is in force).
ALTER TABLE pos_payment ADD COLUMN tax_group text CHECK (tax_group IN ('CASH', 'DIGITAL'));

CREATE FUNCTION pos_guard_payment_tax_group() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE expected text;
BEGIN
  SELECT CASE WHEN b.tax_group IS NOT NULL THEN m.tax_group END INTO expected
    FROM pos_bill b, pos_payment_method m WHERE b.id = NEW.bill_id AND m.id = NEW.method_id;
  IF NEW.tax_group IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'A payment takes the tax setting of the moment it is paid (% is at the % rate)', NEW.method_name, COALESCE(lower(expected), 'one');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_payment_tax_group_guard BEFORE INSERT ON pos_payment FOR EACH ROW EXECUTE FUNCTION pos_guard_payment_tax_group();

-- At COMMIT: the digital money of the bill is exactly its payment parts of the digital group. A bill without a part (total 0) is
-- of the cash group.
CREATE FUNCTION pos_check_bill_tax_group() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE digital numeric(14,2);
BEGIN
  SELECT COALESCE(sum(p.amount), 0) INTO digital FROM pos_payment p WHERE p.bill_id = NEW.id AND p.tax_group = 'DIGITAL';
  IF digital <> (CASE WHEN NEW.tax_group = 'DIGITAL' THEN NEW.total ELSE COALESCE(NEW.digital_amount, 0) END)
     OR (NEW.tax_group = 'DIGITAL' AND NEW.total = 0) THEN
    RAISE EXCEPTION 'Bill %: its digital payments (%) carry the digital rate, the others the cash rate', NEW.bill_number, digital;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_bill_tax_group_state AFTER INSERT ON pos_bill DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW.tax_group IS NOT NULL) EXECUTE FUNCTION pos_check_bill_tax_group();

-- 5. Riders. amount_due stays the cash total: that is what he owes. With two rates the slip also keeps the digital rate and total.
ALTER TABLE pos_rider_handover
  ADD COLUMN digital_tax_rate numeric(5,2) CHECK (digital_tax_rate > 0 AND digital_tax_rate < 100),
  ADD COLUMN digital_due numeric(14,2),
  ADD CONSTRAINT pos_rider_handover_digital CHECK (CASE WHEN digital_tax_rate IS NULL THEN digital_due IS NULL
    ELSE NOT paid_before AND tax_mode IS NOT NULL AND digital_due IS NOT NULL
     AND digital_due = subtotal - cancelled_total + delivery_charge - discount_total
       + CASE WHEN tax_mode = 'EXCLUSIVE' THEN pos_bill_tax(subtotal - cancelled_total + delivery_charge - discount_total, tax_mode, digital_tax_rate) ELSE 0 END END);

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
      SELECT tax_mode, tax_rate, tax_label, digital_tax_rate INTO st FROM pos_setting WHERE branch_id = NEW.branch_id FOR SHARE;
      IF NEW.subtotal <> o.items_total OR NEW.delivery_charge <> pos_order_delivery_charge(NEW.order_id)
         OR NEW.tax_mode IS DISTINCT FROM st.tax_mode OR NEW.tax_rate IS DISTINCT FROM st.tax_rate
         OR NEW.tax_label IS DISTINCT FROM st.tax_label OR NEW.digital_tax_rate IS DISTINCT FROM st.digital_tax_rate
         OR NEW.cancelled_total <> pos_order_cancelled_total(NEW.order_id) OR NEW.discount_total <> pos_order_discount_total(NEW.order_id) THEN
        RAISE EXCEPTION 'A hand-over records its order''s bill of this moment (items, cancelled, discount, delivery charge, tax setting)';
      END IF;
    END IF;
    IF NEW.cancellation_id IS NOT NULL OR NEW.writeoff_id IS NOT NULL OR NEW.closed_at IS NOT NULL
       OR NEW.delivered_at IS NOT NULL OR NEW.delivered_by IS NOT NULL OR NEW.delivered_request_key IS NOT NULL
       OR NEW.delivered_request_hash IS NOT NULL THEN
      RAISE EXCEPTION 'A hand-over starts OUT';
    END IF;
    NEW.due_at := sl.handed_at + make_interval(mins => NEW.return_minutes);
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'settlement_id', 'settled_at', 'cancellation_id', 'writeoff_id', 'closed_at',
       'delivered_at', 'delivered_by', 'delivered_request_key', 'delivered_request_hash'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'settlement_id', 'settled_at', 'cancellation_id', 'writeoff_id', 'closed_at',
       'delivered_at', 'delivered_by', 'delivered_request_key', 'delivered_request_hash']) THEN
    RAISE EXCEPTION 'A hand-over keeps its rider, order and amount';
  END IF;
  -- Mahir parity 2.8 (owner answer 4): "Delivered" is recorded once, only while the hand-over is OUT, and changes
  -- nothing else of it (no money, no status). The time is the database's own.
  IF (NEW.delivered_at, NEW.delivered_by, NEW.delivered_request_key, NEW.delivered_request_hash)
     IS DISTINCT FROM (OLD.delivered_at, OLD.delivered_by, OLD.delivered_request_key, OLD.delivered_request_hash) THEN
    IF OLD.delivered_by IS NOT NULL OR OLD.delivered_at IS NOT NULL THEN
      RAISE EXCEPTION 'A hand-over is marked delivered once; its delivered time never changes';
    END IF;
    IF OLD.status <> 'OUT' OR NEW.status <> 'OUT' THEN
      RAISE EXCEPTION 'A hand-over is marked delivered only while it is out with its rider';
    END IF;
    IF NEW.delivered_by IS NULL OR NEW.delivered_request_key IS NULL OR NEW.delivered_request_hash IS NULL THEN
      RAISE EXCEPTION 'A delivered hand-over names who marked it and the request';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['delivered_at', 'delivered_by', 'delivered_request_key', 'delivered_request_hash'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['delivered_at', 'delivered_by', 'delivered_request_key', 'delivered_request_hash']) THEN
      RAISE EXCEPTION 'Marking a hand-over delivered changes nothing else of it';
    END IF;
    NEW.delivered_at := clock_timestamp();
    RETURN NEW;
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
  -- 11.3: a bill with digital money may come to another total; pos_guard_bill_rider held it to this slip.
  IF NOT NEW.paid_before AND NOT EXISTS (
       SELECT 1 FROM pos_bill b WHERE b.order_id = NEW.order_id AND b.rider_settlement_id = NEW.settlement_id
         AND (b.total = NEW.amount_due OR b.tax_group = 'DIGITAL' OR b.digital_amount IS NOT NULL) AND b.paid_tx = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'A hand-over is settled with its order''s bill, written in the same rider receipt for the slip''s amount';
  END IF;
  NEW.settled_at := clock_timestamp();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION pos_guard_bill_rider() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  charge numeric(14,2);
  h record;
  t record;
BEGIN
  charge := pos_order_delivery_charge(NEW.order_id);
  IF NEW.delivery_charge IS DISTINCT FROM charge THEN
    RAISE EXCEPTION 'A bill carries its order''s delivery charge (%)', charge;
  END IF;
  SELECT rider_id, status, amount_due, tax_mode, digital_tax_rate, digital_due,
         subtotal - cancelled_total + delivery_charge - discount_total AS base INTO h FROM pos_rider_handover WHERE order_id = NEW.order_id;
  IF h.status = 'OUT' THEN
    IF NEW.rider_settlement_id IS NULL THEN
      RAISE EXCEPTION 'This order is out with a rider: it is paid when his money is received (rider receipt, R-61)';
    END IF;
    SELECT rider_id, shift_id, settled_tx INTO t FROM pos_rider_settlement WHERE id = NEW.rider_settlement_id;
    IF t.rider_id IS DISTINCT FROM h.rider_id OR t.shift_id <> NEW.shift_id OR t.settled_tx <> pg_current_xact_id() THEN
      RAISE EXCEPTION 'A rider''s order is paid by a rider receipt of this transaction, for his own order, in the receipt''s shift';
    END IF;
    -- 11.3: he owes the cash total; what the customer paid digitally carries the slip's digital rate, on the same bill.
    IF NEW.tax_group IS NOT DISTINCT FROM 'DIGITAL' OR NEW.digital_amount IS NOT NULL THEN
      IF NEW.subtotal - NEW.cancelled_total + NEW.delivery_charge - NEW.discount_total IS DISTINCT FROM h.base OR NEW.tax_mode IS DISTINCT FROM h.tax_mode
         OR COALESCE(NEW.digital_tax_rate, NEW.tax_rate) IS DISTINCT FROM h.digital_tax_rate OR (NEW.digital_amount IS NULL AND NEW.total IS DISTINCT FROM h.digital_due) THEN
        RAISE EXCEPTION 'A rider''s order is paid at the amounts on his slip (% in cash, % by a digital payment)', h.amount_due, h.digital_due;
      END IF;
    ELSIF NEW.total <> h.amount_due THEN
      RAISE EXCEPTION 'A rider''s order is paid at the amount on his slip (%)', h.amount_due;
    END IF;
  ELSIF NEW.rider_settlement_id IS NOT NULL THEN
    RAISE EXCEPTION 'A rider receipt pays only orders out with that rider';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION pos_check_rider_settlement_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  orders numeric(14,2);
  order_count integer;
  changes numeric(14,2);
  slip_count integer;
  cash numeric(14,2);
BEGIN
  -- 11.3: what the orders came to = their bills of this receipt (the cash total of the slip, or less when paid digitally).
  SELECT COALESCE(sum(COALESCE(b.total, h.amount_due)), 0), count(*) INTO orders, order_count
    FROM pos_rider_handover h LEFT JOIN pos_bill b ON b.order_id = h.order_id AND b.rider_settlement_id = NEW.id WHERE h.settlement_id = NEW.id;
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

-- 6. Refunds. Of a two-rate bill: how much of the refund is digital money and the tax in it; else NULL.
ALTER TABLE pos_refund
  ADD COLUMN digital_amount numeric(14,2),
  ADD COLUMN digital_tax_amount numeric(14,2),
  ADD CONSTRAINT pos_refund_digital CHECK (num_nulls(digital_amount, digital_tax_amount) = 2
    OR (num_nulls(digital_amount, digital_tax_amount) = 0 AND digital_amount BETWEEN 0 AND amount AND digital_tax_amount BETWEEN 0 AND digital_amount
      AND tax_amount - digital_tax_amount BETWEEN 0 AND amount - digital_amount));

CREATE OR REPLACE FUNCTION pos_guard_refund() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  b record;
  d record;
  before_amount numeric(14,2);
  before_tax numeric(14,2);
  before_digital numeric(14,2);
  before_digital_tax numeric(14,2);
  share numeric(14,2);
  digital_share numeric(14,2);
BEGIN
  IF NEW.shift_id IS NOT NULL THEN
    SELECT status, cashier_id, business_day_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
    IF s.status IS DISTINCT FROM 'OPEN' OR s.cashier_id <> NEW.refunded_by OR s.business_day_id <> NEW.business_day_id THEN
      RAISE EXCEPTION 'A refund names the open shift of the cashier who pays it back, in its day';
    END IF;
  END IF;
  SELECT status, business_date INTO d FROM pos_business_day WHERE id = NEW.business_day_id AND branch_id = NEW.branch_id FOR SHARE;
  IF d.status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'A refund is made in the OPEN business day';
  END IF;
  PERFORM 1 FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
  SELECT b2.order_id, b2.total, b2.tax_amount, b2.digital_amount, b2.digital_tax_amount, bd.business_date, (b2.paid_at AT TIME ZONE 'Asia/Karachi')::date AS paid_date INTO b
    FROM pos_bill b2 JOIN pos_business_day bd ON bd.id = b2.business_day_id WHERE b2.id = NEW.bill_id FOR UPDATE OF b2;
  IF b.order_id IS DISTINCT FROM NEW.order_id THEN
    RAISE EXCEPTION 'A refund names its order''s bill';
  END IF;
  -- PKQ-67 "Sirf 7 din tak": the bill's business date is the refund's business
  -- date or one of the 7 business dates before it (inclusive), and (revision 3,
  -- re-check MINOR C) it was paid on today's Karachi date or one of the 7
  -- dates before it: a day opened for a wrong date cannot stretch the week.
  IF b.business_date < d.business_date - 7 THEN
    RAISE EXCEPTION 'A bill older than 7 days is not refunded (bill of %, refunds until %) (PKQ-67)', b.business_date, b.business_date + 7;
  END IF;
  IF b.paid_date < (clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date - 7 THEN
    RAISE EXCEPTION 'A bill paid more than 7 days ago is not refunded (paid %, refunds until %) (PKQ-67)', b.paid_date, b.paid_date + 7;
  END IF;
  SELECT COALESCE(sum(amount), 0), COALESCE(sum(tax_amount), 0), COALESCE(sum(digital_amount), 0), COALESCE(sum(digital_tax_amount), 0)
    INTO before_amount, before_tax, before_digital, before_digital_tax FROM pos_refund WHERE bill_id = NEW.bill_id;
  IF before_amount + NEW.amount > b.total THEN
    RAISE EXCEPTION 'A refund cannot be more than what is left of the bill (%)', b.total - before_amount;
  END IF;
  IF (NEW.digital_amount IS NULL) <> (b.digital_amount IS NULL) THEN
    RAISE EXCEPTION 'A refund says how much of it is digital money exactly when its bill has two tax rates';
  END IF;
  IF b.digital_amount IS NULL THEN
    share := pos_refund_tax(NEW.amount, b.total, b.tax_amount, before_amount, before_tax);
  ELSE
    -- 11.3: a bill with two rates gives back the tax of each rate from the money that carried it.
    IF before_digital + NEW.digital_amount > b.digital_amount
       OR before_amount - before_digital + NEW.amount - NEW.digital_amount > b.total - b.digital_amount THEN
      RAISE EXCEPTION 'A refund cannot be more than what is left of the bill (% digital, % cash rate)', b.digital_amount - before_digital,
        b.total - b.digital_amount - (before_amount - before_digital);
    END IF;
    digital_share := pos_refund_tax(NEW.digital_amount, b.digital_amount, b.digital_tax_amount, before_digital, before_digital_tax);
    share := digital_share + pos_refund_tax(NEW.amount - NEW.digital_amount, b.total - b.digital_amount, b.tax_amount - b.digital_tax_amount,
      before_amount - before_digital, before_tax - before_digital_tax);
  END IF;
  IF NEW.tax_amount <> share OR NEW.digital_tax_amount IS DISTINCT FROM digital_share THEN
    RAISE EXCEPTION 'A refund carries its share of the bill''s tax (%)', share;
  END IF;
  PERFORM pos_check_approval_link(NEW.order_id, NEW.approval_request_id, ARRAY['REFUND'], NEW.refunded_by, NEW.approved_by, NEW.amount);
  IF NEW.approval_request_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM pos_approval_request r WHERE r.id = NEW.approval_request_id AND r.shift_id IS NOT DISTINCT FROM NEW.shift_id
         AND r.bill_id = NEW.bill_id) THEN
    RAISE EXCEPTION 'An approved refund is paid from the shift the request named, for its bill';
  END IF;
  NEW.created_tx := pg_current_xact_id();
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;

CREATE FUNCTION pos_check_refund_tax_group() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE digital numeric(14,2);
BEGIN
  SELECT COALESCE(sum(rp.amount), 0) INTO digital FROM pos_refund_part rp JOIN pos_payment p ON p.id = rp.payment_id
   WHERE rp.refund_id = NEW.id AND p.tax_group = 'DIGITAL';
  IF digital <> NEW.digital_amount THEN
    RAISE EXCEPTION 'Refund %: its digital money (%) is what it takes back from digital payments (%)', NEW.refund_number, NEW.digital_amount, digital;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_refund_tax_group_state AFTER INSERT ON pos_refund DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW.digital_amount IS NOT NULL) EXECUTE FUNCTION pos_check_refund_tax_group();

-- 7. The tax of bills and refunds per rate, one row per rate of a document (a refund is negative): the only source of a tax
--    table. amount holds the tax; sale before tax = amount - tax_amount. A document without tax has no row.
CREATE VIEW pos_tax_line AS
  SELECT b.branch_id, b.business_day_id, b.id AS bill_id, NULL::uuid AS refund_id, b.paid_at AS at, l.tax_group, l.tax_rate, l.amount, l.tax_amount
  FROM pos_bill b CROSS JOIN LATERAL (VALUES
    (b.tax_group, b.tax_rate, b.total - COALESCE(b.digital_amount, 0), b.tax_amount - COALESCE(b.digital_tax_amount, 0)),
    ('DIGITAL', b.digital_tax_rate, b.digital_amount, b.digital_tax_amount)) AS l(tax_group, tax_rate, amount, tax_amount)
  WHERE b.tax_mode IS NOT NULL AND l.tax_rate IS NOT NULL
  UNION ALL
  SELECT r.branch_id, r.business_day_id, r.bill_id, r.id, r.created_at, l.tax_group, l.tax_rate, -l.amount, -l.tax_amount
  FROM pos_refund r JOIN pos_bill b ON b.id = r.bill_id CROSS JOIN LATERAL (VALUES
    (b.tax_group, b.tax_rate, r.amount - COALESCE(r.digital_amount, 0), r.tax_amount - COALESCE(r.digital_tax_amount, 0)),
    ('DIGITAL', b.digital_tax_rate, r.digital_amount, r.digital_tax_amount)) AS l(tax_group, tax_rate, amount, tax_amount)
  WHERE b.tax_mode IS NOT NULL AND l.tax_rate IS NOT NULL;

-- 8. A menu price without the tax inside it (PKQ-213: food cost %), at the cash rate. Added on top or off: the price itself.
CREATE FUNCTION pos_price_before_tax(p_branch_id text, p_price numeric) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT p_price - pos_bill_tax(p_price, 'INCLUSIVE', s.tax_rate) FROM pos_setting s
                   WHERE s.branch_id = p_branch_id AND s.tax_mode = 'INCLUSIVE'), p_price)
$$;

-- 9. A request that waits for approval is stale once the digital rate changes; with one rate the text is as before, so requests
--    waiting while this migration runs stay good.
CREATE OR REPLACE FUNCTION pos_order_fingerprint(p_order_id uuid, p_kitchen boolean) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT md5(concat_ws('|', o.items_total::text, o.last_batch_no::text, COALESCE(o.paid_at::text, '-'),
    pos_order_delivery_charge(o.id)::text,
    (SELECT concat_ws('/', COALESCE(st.tax_mode, '-'), COALESCE(st.tax_rate::text, '-'), COALESCE(st.tax_label, '-'), st.digital_tax_rate::text)
       FROM pos_setting st WHERE st.branch_id = o.branch_id),
    CASE WHEN p_kitchen THEN COALESCE((SELECT string_agg(l.id::text || COALESCE(l.status, '-') || l.ready_seq::text, ',' ORDER BY l.id)
                                       FROM pos_order_line l WHERE l.order_id = o.id), '-') ELSE '-' END,
    COALESCE((SELECT string_agg(d.id::text || d.status, ',' ORDER BY d.id) FROM pos_discount d WHERE d.order_id = o.id), '-'),
    COALESCE((SELECT string_agg(cl.id::text, ',' ORDER BY cl.id) FROM pos_cancellation c JOIN pos_cancellation_line cl ON cl.cancellation_id = c.id
              WHERE c.order_id = o.id), '-'),
    COALESCE((SELECT string_agg(r.id::text, ',' ORDER BY r.id) FROM pos_refund r WHERE r.order_id = o.id), '-'),
    COALESCE((SELECT h.status FROM pos_rider_handover h WHERE h.order_id = o.id), '-')))
  FROM pos_order o WHERE o.id = p_order_id
$$;

-- 10. The entry of a closed day (10.3), rule C3: an order of an earlier day, posted at the cash rate, received by a digital payment.
CREATE OR REPLACE FUNCTION pos_accounts_day_read(p_branch_id text, p_day_id uuid, p_known timestamptz)
RETURNS TABLE (part text, method_id uuid, method_kind text, method_name text, party_id uuid, head_id uuid, source_id uuid, note text, amount numeric)
LANGUAGE sql STABLE AS $$
  WITH t AS (
    SELECT d.id, d.branch_id, d.closed_at AS at,
           COALESCE((SELECT max(p.closed_at) FROM pos_business_day p WHERE p.branch_id = d.branch_id AND p.closed_at < d.closed_at), '-infinity') AS since
    FROM pos_business_day d WHERE d.id = p_day_id AND d.branch_id = p_branch_id AND d.status = 'CLOSED'
  ), bills AS (
    SELECT b.id, b.order_id, o.business_day_id = t.id AS own_day, b.subtotal - b.cancelled_total - CASE WHEN b.tax_mode = 'INCLUSIVE' THEN b.tax_amount ELSE 0 END AS goods,
           b.delivery_charge AS delivery, b.tax_amount AS tax, b.discount_total AS discount, b.total
    FROM t JOIN pos_bill b ON b.business_day_id = t.id AND b.paid_at <= t.at JOIN pos_order o ON o.id = b.order_id
  ), slips AS (
    -- Orders out with a rider that never had a bill: of this day (OUT), or of an earlier day and cancelled since the last close (CANCEL).
    SELECT x.part, h.rider_id, h.subtotal - h.cancelled_total - CASE WHEN h.tax_mode = 'INCLUSIVE' THEN h.tax_amount ELSE 0 END AS goods,
           h.delivery_charge AS delivery, h.tax_amount AS tax, h.discount_total AS discount, h.amount_due AS total
    FROM (
      SELECT 'OUT' AS part, h.id FROM t JOIN pos_order o ON o.business_day_id = t.id JOIN pos_rider_handover h ON h.order_id = o.id
      WHERE NOT EXISTS (SELECT 1 FROM pos_bill b WHERE b.order_id = o.id AND b.paid_at <= t.at)
        AND NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = o.id AND c.scope = 'ORDER' AND c.refund_id IS NULL AND c.created_at <= t.at)
      UNION ALL
      SELECT 'CANCEL', h.id FROM t JOIN pos_cancellation c ON c.branch_id = t.branch_id AND c.created_at > t.since AND c.created_at <= t.at
        AND c.scope = 'ORDER' AND c.refund_id IS NULL
      JOIN pos_order o ON o.id = c.order_id AND o.business_day_id <> t.id JOIN pos_rider_handover h ON h.cancellation_id = c.id
    ) x JOIN pos_rider_handover h ON h.id = x.id WHERE NOT h.paid_before
  ), shifts AS (
    SELECT s.id, s.pos_counter_id, c.name, s.opening_float, s.counted_cash, s.cash_difference, s.opened_at
    FROM t JOIN pos_shift s ON s.business_day_id = t.id JOIN pos_counter c ON c.id = s.pos_counter_id
  ), cash AS (
    SELECT e.* FROM t JOIN shifts s ON true JOIN pos_cash_entry e ON e.shift_id = s.id AND e.created_at <= t.at
  ), facts (part, method_id, method_kind, method_name, party_id, head_id, source_id, note, amount) AS (
    SELECT v.part, NULL::uuid, NULL::text, NULL::text, NULL::uuid, NULL::uuid, NULL::uuid, NULL::text, v.amount
    FROM (SELECT sum(goods) AS goods, sum(delivery) AS delivery, sum(tax) AS tax, sum(discount) AS discount FROM bills WHERE own_day) b
    CROSS JOIN LATERAL (VALUES ('SALE_GOODS', b.goods), ('SALE_DELIVERY', b.delivery), ('SALE_TAX', b.tax), ('SALE_DISCOUNT', b.discount)) AS v(part, amount)
    UNION ALL
    SELECT CASE WHEN b.own_day THEN 'SALE_PAID' ELSE 'EARLIER_PAID' END, p.method_id, p.method_kind, p.method_name, p.customer_id, NULL, NULL, NULL, sum(p.amount)
    FROM bills b JOIN pos_payment p ON p.bill_id = b.id GROUP BY b.own_day, p.method_id, p.method_kind, p.method_name, p.customer_id
    UNION ALL
    SELECT 'EARLIER_DUE', NULL, NULL, NULL, h.rider_id, NULL, NULL, NULL, sum(h.amount_due)
    FROM bills b JOIN pos_rider_handover h ON h.order_id = b.order_id WHERE NOT b.own_day GROUP BY h.rider_id
    UNION ALL
    -- 11.3: the day of the order was posted at the slip's cash rate. Received later by a digital payment, the tax is another
    -- one: the difference leaves the sales tax; included in the price it was sale all along, else the rider never owed it.
    SELECT v.part, NULL, NULL, NULL, NULL, NULL, NULL, NULL, v.amount
    FROM (SELECT sum(h.tax_amount - b.tax) AS tax, sum(h.tax_amount - b.tax) FILTER (WHERE h.tax_mode = 'INCLUSIVE') AS goods
          FROM bills b JOIN pos_rider_handover h ON h.order_id = b.order_id WHERE NOT b.own_day) d
    CROSS JOIN LATERAL (VALUES ('EARLIER_TAX', d.tax), ('EARLIER_GOODS', d.goods)) AS v(part, amount)
    UNION ALL
    SELECT s.part || v.part, NULL, NULL, NULL, NULL, NULL, NULL, NULL, v.amount
    FROM (SELECT part, sum(goods) AS goods, sum(delivery) AS delivery, sum(tax) AS tax, sum(discount) AS discount FROM slips GROUP BY part) s
    CROSS JOIN LATERAL (VALUES ('_GOODS', s.goods), ('_DELIVERY', s.delivery), ('_TAX', s.tax), ('_DISCOUNT', s.discount)) AS v(part, amount)
    UNION ALL
    SELECT part || '_DUE', NULL, NULL, NULL, rider_id, NULL, NULL, NULL, sum(total) FROM slips GROUP BY part, rider_id
    UNION ALL
    SELECT e.kind, NULL, NULL, NULL, sl.rider_id, NULL, NULL, NULL, sum(abs(e.amount))
    FROM cash e JOIN pos_rider_slip sl ON sl.id = e.rider_slip_id WHERE e.kind IN ('RIDER_CHANGE', 'RIDER_CHANGE_BACK') GROUP BY e.kind, sl.rider_id
    UNION ALL
    SELECT 'WRITEOFF', NULL, NULL, NULL, w.rider_id, NULL, NULL, NULL, sum(w.orders_total + w.change_total)
    FROM t JOIN pos_rider_writeoff w ON w.business_day_id = t.id AND w.created_at <= t.at GROUP BY w.rider_id
    UNION ALL
    SELECT 'DEBT_PAID', NULL, NULL, NULL, p.rider_id, NULL, NULL, NULL, sum(p.amount)
    FROM t JOIN shifts s ON true JOIN pos_rider_debt_payment p ON p.shift_id = s.id AND p.created_at <= t.at GROUP BY p.rider_id
    UNION ALL
    -- One row per entry of the cash account: a line to sort is one person's act with its own reason.
    SELECT CASE WHEN e.corrects_entry_id IS NOT NULL THEN 'EXPENSE_BACK' WHEN e.expense_head_id IS NOT NULL THEN 'EXPENSE'
                WHEN e.handover_to IS NOT NULL THEN 'HANDOVER' ELSE e.kind END,
           NULL, NULL, h.name, NULL, COALESCE(e.expense_head_id, c.expense_head_id), COALESCE(e.corrects_entry_id, e.id),
           concat_ws(': ', u.display_name, e.reason), abs(e.amount)
    FROM cash e LEFT JOIN pos_cash_entry c ON c.id = e.corrects_entry_id LEFT JOIN pos_expense_head h ON h.id = COALESCE(e.expense_head_id, c.expense_head_id)
    LEFT JOIN app_user u ON u.id = e.handover_to WHERE e.kind IN ('CASH_IN', 'CASH_OUT')
    UNION ALL
    SELECT 'COLLECTION', k.method_id, k.method_kind, k.method_name, k.customer_id, NULL, NULL, NULL, sum(k.amount)
    FROM t JOIN shifts s ON true JOIN pos_credit_collection k ON k.shift_id = s.id AND k.created_at <= t.at
    GROUP BY k.method_id, k.method_kind, k.method_name, k.customer_id
    UNION ALL
    SELECT 'CUSTOMER_OPENING', NULL, NULL, NULL, l.customer_id, NULL, NULL, NULL, l.amount
    FROM t JOIN pos_customer_ledger l ON l.branch_id = t.branch_id AND l.kind = 'OPENING' AND l.created_at > t.since AND l.created_at <= t.at AND l.created_at > p_known
    UNION ALL
    SELECT v.part, NULL, NULL, NULL, NULL, NULL, NULL, NULL, v.amount
    FROM (SELECT sum(r.amount - r.tax_amount) AS amount, sum(r.tax_amount) AS tax FROM t JOIN pos_refund r ON r.business_day_id = t.id AND r.created_at <= t.at) r
    CROSS JOIN LATERAL (VALUES ('REFUND', r.amount), ('REFUND_TAX', r.tax)) AS v(part, amount)
    UNION ALL
    -- Paid back by payout_kind; a part not paid back in cash goes out by the method of the original payment.
    SELECT 'REFUND_PAID', p.method_id, rp.payout_kind, rp.method_name, rp.customer_id, NULL, NULL, NULL, sum(rp.amount)
    FROM t JOIN pos_refund r ON r.business_day_id = t.id AND r.created_at <= t.at JOIN pos_refund_part rp ON rp.refund_id = r.id JOIN pos_payment p ON p.id = rp.payment_id
    GROUP BY p.method_id, rp.payout_kind, rp.method_name, rp.customer_id
    UNION ALL
    -- Float against the last count at the same counter, whichever day that was; no shift before: the whole float.
    SELECT 'FLOAT_GAP', NULL, NULL, NULL, NULL, NULL, s.id, s.name, s.opening_float - COALESCE((SELECT q.counted_cash FROM pos_shift q
      WHERE q.branch_id = p_branch_id AND q.pos_counter_id = s.pos_counter_id AND q.opened_at < s.opened_at ORDER BY q.opened_at DESC, q.id DESC LIMIT 1), 0) FROM shifts s
    UNION ALL
    SELECT 'SHIFT_DIFFERENCE', NULL, NULL, NULL, NULL, NULL, s.id, s.name, s.cash_difference FROM shifts s
  )
  SELECT f.part, f.method_id, f.method_kind, f.method_name, f.party_id, f.head_id, f.source_id, f.note, f.amount::numeric(18,2) FROM facts f WHERE f.amount <> 0
$$;
CREATE OR REPLACE FUNCTION acc_counter_day_lines(p_branch_id text, p_day_id uuid, p_known timestamptz)
RETURNS TABLE (line_no bigint, account_id uuid, debit numeric, credit numeric, customer_id uuid, rider_id uuid, remark text, rule text) LANGUAGE sql STABLE AS $$
  WITH f AS MATERIALIZED (SELECT * FROM pos_accounts_day_read(p_branch_id, p_day_id, p_known)),
  -- The account of a payment method or an expense head; NULL: not linked, or its account no longer fits.
  links AS MATERIALIZED (SELECT COALESCE(k.expense_head_id, k.payment_method_id) AS source_id, k.account_id FROM acc_link k
            WHERE k.branch_id = p_branch_id AND k.account_id IS NOT NULL AND acc_link_fits(k.account_id, k.payment_method_id IS NOT NULL)),
  method AS (
    SELECT f.*, l.account_id AS linked, CASE f.method_kind WHEN 'CASH' THEN 'COUNTER_CASH' WHEN 'CARD' THEN 'CARD_CLEARING' WHEN 'CREDIT' THEN 'CUSTOMERS' ELSE 'BANK_TO_SORT' END AS key,
           CASE WHEN f.method_kind IN ('ONLINE', 'BANK') THEN f.method_name END AS label
    FROM f LEFT JOIN links l ON l.source_id = f.method_id AND f.method_kind IN ('ONLINE', 'BANK') WHERE f.method_kind IS NOT NULL
  ), expense AS (
    SELECT f.*, l.account_id AS linked, count(*) FILTER (WHERE f.part = 'EXPENSE_BACK') OVER (PARTITION BY f.source_id) > 0 AS undone
    FROM f LEFT JOIN links l ON l.source_id = f.head_id WHERE f.part IN ('EXPENSE', 'EXPENSE_BACK')
  ), l (rule, key, linked, customer_id, rider_id, single, remark, amount) AS (
    SELECT r.rule, r.key, NULL::uuid, NULL::uuid, CASE WHEN r.named THEN f.party_id END, CASE WHEN r.single THEN f.source_id END,
           CASE WHEN r.single THEN f.note END, r.sign * f.amount
    FROM f JOIN (VALUES
      ('SALE_GOODS', 'C1', 'SALES', -1, false, false), ('SALE_DELIVERY', 'C1', 'DELIVERY_INCOME', -1, false, false),
      ('SALE_TAX', 'C1', 'SALES_TAX', -1, false, false), ('SALE_DISCOUNT', 'C1', 'DISCOUNT', 1, false, false),
      ('OUT_DUE', 'C2', 'RIDER_CASH', 1, true, false), ('OUT_GOODS', 'C2', 'SALES', -1, false, false), ('OUT_DELIVERY', 'C2', 'DELIVERY_INCOME', -1, false, false),
      ('OUT_TAX', 'C2', 'SALES_TAX', -1, false, false), ('OUT_DISCOUNT', 'C2', 'DISCOUNT', 1, false, false),
      ('EARLIER_DUE', 'C3', 'RIDER_CASH', -1, true, false),
      ('EARLIER_TAX', 'C3', 'SALES_TAX', 1, false, false), ('EARLIER_GOODS', 'C3', 'SALES', -1, false, false),
      ('CANCEL_DUE', 'C4', 'RIDER_CASH', -1, true, false), ('CANCEL_GOODS', 'C4', 'SALES', 1, false, false), ('CANCEL_DELIVERY', 'C4', 'DELIVERY_INCOME', 1, false, false),
      ('CANCEL_TAX', 'C4', 'SALES_TAX', 1, false, false), ('CANCEL_DISCOUNT', 'C4', 'DISCOUNT', -1, false, false),
      ('RIDER_CHANGE', 'C5', 'RIDER_CASH', 1, true, false), ('RIDER_CHANGE', 'C5', 'COUNTER_CASH', -1, false, false),
      ('RIDER_CHANGE_BACK', 'C5', 'COUNTER_CASH', 1, false, false), ('RIDER_CHANGE_BACK', 'C5', 'RIDER_CASH', -1, true, false),
      ('WRITEOFF', 'C6', 'RIDER_DEBT', 1, true, false), ('WRITEOFF', 'C6', 'RIDER_CASH', -1, true, false),
      ('DEBT_PAID', 'C7', 'COUNTER_CASH', 1, false, false), ('DEBT_PAID', 'C7', 'RIDER_DEBT', -1, true, false),
      ('HANDOVER', 'C9', 'OFFICE_CASH', 1, false, true), ('HANDOVER', 'C9', 'COUNTER_CASH', -1, false, false),
      ('CASH_OUT', 'C10', 'CASH_TO_SORT', 1, false, true), ('CASH_OUT', 'C10', 'COUNTER_CASH', -1, false, false),
      ('CASH_IN', 'C10', 'COUNTER_CASH', 1, false, false), ('CASH_IN', 'C10', 'CASH_TO_SORT', -1, false, true),
      ('REFUND', 'C13', 'REFUND', 1, false, false), ('REFUND_TAX', 'C13', 'SALES_TAX', 1, false, false),
      ('FLOAT_GAP', 'C14', 'COUNTER_CASH', 1, false, true), ('FLOAT_GAP', 'C14', 'CASH_TO_SORT', -1, false, true),
      ('SHIFT_DIFFERENCE', 'C15', 'COUNTER_CASH', 1, false, true), ('SHIFT_DIFFERENCE', 'C15', 'CASH_DIFFERENCE', -1, false, true)
    ) AS r(part, rule, key, sign, named, single) ON r.part = f.part
    UNION ALL
    SELECT r.rule, m.key, m.linked, CASE WHEN m.method_kind = 'CREDIT' THEN m.party_id END, NULL, CASE WHEN m.label IS NOT NULL THEN m.method_id END, m.label, r.sign * m.amount
    FROM method m JOIN (VALUES ('SALE_PAID', 'C1', 1), ('EARLIER_PAID', 'C3', 1), ('COLLECTION', 'C11', 1), ('REFUND_PAID', 'C13', -1)) AS r(part, rule, sign) ON r.part = m.part
    UNION ALL
    SELECT 'C11', 'CUSTOMERS', NULL, f.party_id, NULL, NULL, NULL, -f.amount FROM f WHERE f.part = 'COLLECTION'
    UNION ALL
    SELECT 'C12', v.key, NULL, CASE WHEN v.key = 'CUSTOMERS' THEN f.party_id END, NULL, NULL, NULL, v.sign * f.amount
    FROM f CROSS JOIN (VALUES ('CUSTOMERS', 1), ('OWNER_CAPITAL', -1)) AS v(key, sign) WHERE f.part = 'CUSTOMER_OPENING'
    UNION ALL
    -- Expenses. Linked: per head, a correction on the other side. Not linked: one line each to sort; one that was corrected in
    -- full (the only kind there is, slice 1.10) leaves nothing to sort and is left out on both sides.
    SELECT 'C8', 'CASH_TO_SORT', e.linked, NULL, NULL, CASE WHEN e.linked IS NULL THEN e.source_id ELSE e.head_id END,
           CASE WHEN e.linked IS NULL THEN concat_ws(': ', e.method_name, e.note) ELSE e.method_name END, CASE e.part WHEN 'EXPENSE' THEN e.amount ELSE -e.amount END
    FROM expense e WHERE e.linked IS NOT NULL OR NOT e.undone
    UNION ALL
    SELECT 'C8', 'COUNTER_CASH', NULL, NULL, NULL, NULL, NULL, CASE e.part WHEN 'EXPENSE' THEN -e.amount ELSE e.amount END
    FROM expense e WHERE e.linked IS NOT NULL OR NOT e.undone
  ), summed AS (
    -- In and out of one account stay two lines (l.amount > 0). The parts of one bill sum are netted by the source already.
    SELECT l.rule, l.key, COALESCE(l.linked, a.id) AS account_id, l.customer_id, l.rider_id, l.single, left(min(l.remark), 200) AS remark, l.amount > 0 AS is_debit, sum(abs(l.amount)) AS amount
    FROM l LEFT JOIN acc_account a ON a.branch_id = p_branch_id AND a.system_key = l.key AND l.linked IS NULL
    GROUP BY l.rule, l.key, COALESCE(l.linked, a.id), l.customer_id, l.rider_id, l.single, l.amount > 0
  )
  SELECT row_number() OVER (ORDER BY substr(s.rule, 2)::int, NOT s.is_debit, a.code, s.remark, s.customer_id, s.rider_id, s.single),
         s.account_id, CASE WHEN s.is_debit THEN s.amount ELSE 0 END, CASE WHEN s.is_debit THEN 0 ELSE s.amount END, s.customer_id, s.rider_id, s.remark, s.rule
  FROM summed s LEFT JOIN acc_account a ON a.id = s.account_id
$$;

-- 11. Every function of this migration names its schema (a TEMP table of the same name does not stand in front).
DO $$ DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['pos_guard_bill()',
    'pos_guard_bill_rider()',
    'pos_guard_refund()',
    'pos_check_rider_settlement_state()',
    'pos_guard_setting_riders()',
    'pos_guard_rider_handover()',
    'pos_order_fingerprint(uuid, boolean)',
    'pos_guard_method_tax_group()',
    'pos_guard_payment_tax_group()',
    'pos_check_bill_tax_group()',
    'pos_check_refund_tax_group()',
    'pos_price_before_tax(text, numeric)',
    'pos_accounts_day_read(text, uuid, timestamptz)',
    'acc_counter_day_lines(text, uuid, timestamptz)'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %I, pg_temp', f, current_schema());
  END LOOP;
END $$;

-- Down Migration
-- Refuses (and changes nothing) once anything of this slice was written: a second rate, a mark, a tax invoice text, a method moved to
-- the other rate, or a bill, payment, hand-over or refund that carries one of them. A bill is never rewritten. Otherwise it
-- restores 202612310790 exactly. Recovery with data: go forward with a new migration.
LOCK TABLE pos_setting, pos_payment_method, pos_rider_handover, pos_bill, pos_payment, pos_refund IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pos_setting WHERE tax_invoice_on OR num_nonnulls(digital_tax_rate, bill_mark, tax_invoice_authority, tax_registered_name, tax_registration_no) > 0)
     OR EXISTS (SELECT 1 FROM pos_payment_method WHERE tax_group <> CASE WHEN kind IN ('CASH', 'CREDIT') THEN 'CASH' ELSE 'DIGITAL' END)
     OR EXISTS (SELECT 1 FROM pos_bill WHERE num_nonnulls(tax_group, digital_amount, bill_mark, tax_invoice_authority) > 0)
     OR EXISTS (SELECT 1 FROM pos_payment WHERE tax_group IS NOT NULL) OR EXISTS (SELECT 1 FROM pos_rider_handover WHERE digital_tax_rate IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_refund WHERE digital_amount IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of slice 11.3 refused: a second tax rate, a bill mark, a tax invoice text or a record that carries one exists and is never deleted';
  END IF;
END $$;
DROP VIEW pos_tax_line;
DROP FUNCTION pos_price_before_tax(text, numeric);
DROP TRIGGER pos_refund_tax_group_state ON pos_refund;
DROP TRIGGER pos_bill_tax_group_state ON pos_bill;
DROP TRIGGER pos_payment_tax_group_guard ON pos_payment;
DROP TRIGGER pos_payment_method_tax_group_guard ON pos_payment_method;
DROP TRIGGER pos_setting_tax_riders_guard ON pos_setting;
DROP FUNCTION pos_check_refund_tax_group(), pos_check_bill_tax_group(), pos_guard_payment_tax_group(), pos_guard_method_tax_group();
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
CREATE OR REPLACE FUNCTION pos_guard_bill_rider() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE OR REPLACE FUNCTION pos_guard_refund() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  b record;
  d record;
  before_amount numeric(14,2);
  before_tax numeric(14,2);
BEGIN
  IF NEW.shift_id IS NOT NULL THEN
    SELECT status, cashier_id, business_day_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
    IF s.status IS DISTINCT FROM 'OPEN' OR s.cashier_id <> NEW.refunded_by OR s.business_day_id <> NEW.business_day_id THEN
      RAISE EXCEPTION 'A refund names the open shift of the cashier who pays it back, in its day';
    END IF;
  END IF;
  SELECT status, business_date INTO d FROM pos_business_day WHERE id = NEW.business_day_id AND branch_id = NEW.branch_id FOR SHARE;
  IF d.status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'A refund is made in the OPEN business day';
  END IF;
  PERFORM 1 FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
  SELECT b2.order_id, b2.total, b2.tax_amount, bd.business_date, (b2.paid_at AT TIME ZONE 'Asia/Karachi')::date AS paid_date INTO b
    FROM pos_bill b2 JOIN pos_business_day bd ON bd.id = b2.business_day_id WHERE b2.id = NEW.bill_id FOR UPDATE OF b2;
  IF b.order_id IS DISTINCT FROM NEW.order_id THEN
    RAISE EXCEPTION 'A refund names its order''s bill';
  END IF;
  -- PKQ-67 "Sirf 7 din tak": the bill's business date is the refund's business
  -- date or one of the 7 business dates before it (inclusive), and (revision 3,
  -- re-check MINOR C) it was paid on today's Karachi date or one of the 7
  -- dates before it: a day opened for a wrong date cannot stretch the week.
  IF b.business_date < d.business_date - 7 THEN
    RAISE EXCEPTION 'A bill older than 7 days is not refunded (bill of %, refunds until %) (PKQ-67)', b.business_date, b.business_date + 7;
  END IF;
  IF b.paid_date < (clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date - 7 THEN
    RAISE EXCEPTION 'A bill paid more than 7 days ago is not refunded (paid %, refunds until %) (PKQ-67)', b.paid_date, b.paid_date + 7;
  END IF;
  SELECT COALESCE(sum(amount), 0), COALESCE(sum(tax_amount), 0) INTO before_amount, before_tax FROM pos_refund WHERE bill_id = NEW.bill_id;
  IF before_amount + NEW.amount > b.total THEN
    RAISE EXCEPTION 'A refund cannot be more than what is left of the bill (%)', b.total - before_amount;
  END IF;
  IF NEW.tax_amount <> pos_refund_tax(NEW.amount, b.total, b.tax_amount, before_amount, before_tax) THEN
    RAISE EXCEPTION 'A refund carries its share of the bill''s tax (%)', pos_refund_tax(NEW.amount, b.total, b.tax_amount, before_amount, before_tax);
  END IF;
  PERFORM pos_check_approval_link(NEW.order_id, NEW.approval_request_id, ARRAY['REFUND'], NEW.refunded_by, NEW.approved_by, NEW.amount);
  IF NEW.approval_request_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM pos_approval_request r WHERE r.id = NEW.approval_request_id AND r.shift_id IS NOT DISTINCT FROM NEW.shift_id
         AND r.bill_id = NEW.bill_id) THEN
    RAISE EXCEPTION 'An approved refund is paid from the shift the request named, for its bill';
  END IF;
  NEW.created_tx := pg_current_xact_id();
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION pos_check_rider_settlement_state() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE OR REPLACE FUNCTION pos_guard_setting_riders() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.tax_mode, NEW.tax_rate, NEW.tax_label) IS DISTINCT FROM (OLD.tax_mode, OLD.tax_rate, OLD.tax_label)
     AND EXISTS (SELECT 1 FROM pos_rider_handover WHERE branch_id = NEW.branch_id AND status = 'OUT' AND NOT paid_before) THEN
    RAISE EXCEPTION 'The tax setting cannot change while unpaid bills are out with riders';
  END IF;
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
    IF NEW.cancellation_id IS NOT NULL OR NEW.writeoff_id IS NOT NULL OR NEW.closed_at IS NOT NULL
       OR NEW.delivered_at IS NOT NULL OR NEW.delivered_by IS NOT NULL OR NEW.delivered_request_key IS NOT NULL
       OR NEW.delivered_request_hash IS NOT NULL THEN
      RAISE EXCEPTION 'A hand-over starts OUT';
    END IF;
    NEW.due_at := sl.handed_at + make_interval(mins => NEW.return_minutes);
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'settlement_id', 'settled_at', 'cancellation_id', 'writeoff_id', 'closed_at',
       'delivered_at', 'delivered_by', 'delivered_request_key', 'delivered_request_hash'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'settlement_id', 'settled_at', 'cancellation_id', 'writeoff_id', 'closed_at',
       'delivered_at', 'delivered_by', 'delivered_request_key', 'delivered_request_hash']) THEN
    RAISE EXCEPTION 'A hand-over keeps its rider, order and amount';
  END IF;
  -- Mahir parity 2.8 (owner answer 4): "Delivered" is recorded once, only while the hand-over is OUT, and changes
  -- nothing else of it (no money, no status). The time is the database's own.
  IF (NEW.delivered_at, NEW.delivered_by, NEW.delivered_request_key, NEW.delivered_request_hash)
     IS DISTINCT FROM (OLD.delivered_at, OLD.delivered_by, OLD.delivered_request_key, OLD.delivered_request_hash) THEN
    IF OLD.delivered_by IS NOT NULL OR OLD.delivered_at IS NOT NULL THEN
      RAISE EXCEPTION 'A hand-over is marked delivered once; its delivered time never changes';
    END IF;
    IF OLD.status <> 'OUT' OR NEW.status <> 'OUT' THEN
      RAISE EXCEPTION 'A hand-over is marked delivered only while it is out with its rider';
    END IF;
    IF NEW.delivered_by IS NULL OR NEW.delivered_request_key IS NULL OR NEW.delivered_request_hash IS NULL THEN
      RAISE EXCEPTION 'A delivered hand-over names who marked it and the request';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['delivered_at', 'delivered_by', 'delivered_request_key', 'delivered_request_hash'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['delivered_at', 'delivered_by', 'delivered_request_key', 'delivered_request_hash']) THEN
      RAISE EXCEPTION 'Marking a hand-over delivered changes nothing else of it';
    END IF;
    NEW.delivered_at := clock_timestamp();
    RETURN NEW;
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
CREATE OR REPLACE FUNCTION pos_order_fingerprint(p_order_id uuid, p_kitchen boolean) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT md5(concat_ws('|', o.items_total::text, o.last_batch_no::text, COALESCE(o.paid_at::text, '-'),
    pos_order_delivery_charge(o.id)::text,
    (SELECT concat_ws('/', COALESCE(st.tax_mode, '-'), COALESCE(st.tax_rate::text, '-'), COALESCE(st.tax_label, '-'))
       FROM pos_setting st WHERE st.branch_id = o.branch_id),
    CASE WHEN p_kitchen THEN COALESCE((SELECT string_agg(l.id::text || COALESCE(l.status, '-') || l.ready_seq::text, ',' ORDER BY l.id)
                                       FROM pos_order_line l WHERE l.order_id = o.id), '-') ELSE '-' END,
    COALESCE((SELECT string_agg(d.id::text || d.status, ',' ORDER BY d.id) FROM pos_discount d WHERE d.order_id = o.id), '-'),
    COALESCE((SELECT string_agg(cl.id::text, ',' ORDER BY cl.id) FROM pos_cancellation c JOIN pos_cancellation_line cl ON cl.cancellation_id = c.id
              WHERE c.order_id = o.id), '-'),
    COALESCE((SELECT string_agg(r.id::text, ',' ORDER BY r.id) FROM pos_refund r WHERE r.order_id = o.id), '-'),
    COALESCE((SELECT h.status FROM pos_rider_handover h WHERE h.order_id = o.id), '-')))
  FROM pos_order o WHERE o.id = p_order_id
$$;
CREATE OR REPLACE FUNCTION pos_accounts_day_read(p_branch_id text, p_day_id uuid, p_known timestamptz)
RETURNS TABLE (part text, method_id uuid, method_kind text, method_name text, party_id uuid, head_id uuid, source_id uuid, note text, amount numeric)
LANGUAGE sql STABLE AS $$
  WITH t AS (
    SELECT d.id, d.branch_id, d.closed_at AS at,
           COALESCE((SELECT max(p.closed_at) FROM pos_business_day p WHERE p.branch_id = d.branch_id AND p.closed_at < d.closed_at), '-infinity') AS since
    FROM pos_business_day d WHERE d.id = p_day_id AND d.branch_id = p_branch_id AND d.status = 'CLOSED'
  ), bills AS (
    SELECT b.id, b.order_id, o.business_day_id = t.id AS own_day, b.subtotal - b.cancelled_total - CASE WHEN b.tax_mode = 'INCLUSIVE' THEN b.tax_amount ELSE 0 END AS goods,
           b.delivery_charge AS delivery, b.tax_amount AS tax, b.discount_total AS discount, b.total
    FROM t JOIN pos_bill b ON b.business_day_id = t.id AND b.paid_at <= t.at JOIN pos_order o ON o.id = b.order_id
  ), slips AS (
    -- Orders out with a rider that never had a bill: of this day (OUT), or of an earlier day and cancelled since the last close (CANCEL).
    SELECT x.part, h.rider_id, h.subtotal - h.cancelled_total - CASE WHEN h.tax_mode = 'INCLUSIVE' THEN h.tax_amount ELSE 0 END AS goods,
           h.delivery_charge AS delivery, h.tax_amount AS tax, h.discount_total AS discount, h.amount_due AS total
    FROM (
      SELECT 'OUT' AS part, h.id FROM t JOIN pos_order o ON o.business_day_id = t.id JOIN pos_rider_handover h ON h.order_id = o.id
      WHERE NOT EXISTS (SELECT 1 FROM pos_bill b WHERE b.order_id = o.id AND b.paid_at <= t.at)
        AND NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = o.id AND c.scope = 'ORDER' AND c.refund_id IS NULL AND c.created_at <= t.at)
      UNION ALL
      SELECT 'CANCEL', h.id FROM t JOIN pos_cancellation c ON c.branch_id = t.branch_id AND c.created_at > t.since AND c.created_at <= t.at
        AND c.scope = 'ORDER' AND c.refund_id IS NULL
      JOIN pos_order o ON o.id = c.order_id AND o.business_day_id <> t.id JOIN pos_rider_handover h ON h.cancellation_id = c.id
    ) x JOIN pos_rider_handover h ON h.id = x.id WHERE NOT h.paid_before
  ), shifts AS (
    SELECT s.id, s.pos_counter_id, c.name, s.opening_float, s.counted_cash, s.cash_difference, s.opened_at
    FROM t JOIN pos_shift s ON s.business_day_id = t.id JOIN pos_counter c ON c.id = s.pos_counter_id
  ), cash AS (
    SELECT e.* FROM t JOIN shifts s ON true JOIN pos_cash_entry e ON e.shift_id = s.id AND e.created_at <= t.at
  ), facts (part, method_id, method_kind, method_name, party_id, head_id, source_id, note, amount) AS (
    SELECT v.part, NULL::uuid, NULL::text, NULL::text, NULL::uuid, NULL::uuid, NULL::uuid, NULL::text, v.amount
    FROM (SELECT sum(goods) AS goods, sum(delivery) AS delivery, sum(tax) AS tax, sum(discount) AS discount FROM bills WHERE own_day) b
    CROSS JOIN LATERAL (VALUES ('SALE_GOODS', b.goods), ('SALE_DELIVERY', b.delivery), ('SALE_TAX', b.tax), ('SALE_DISCOUNT', b.discount)) AS v(part, amount)
    UNION ALL
    SELECT CASE WHEN b.own_day THEN 'SALE_PAID' ELSE 'EARLIER_PAID' END, p.method_id, p.method_kind, p.method_name, p.customer_id, NULL, NULL, NULL, sum(p.amount)
    FROM bills b JOIN pos_payment p ON p.bill_id = b.id GROUP BY b.own_day, p.method_id, p.method_kind, p.method_name, p.customer_id
    UNION ALL
    SELECT 'EARLIER_DUE', NULL, NULL, NULL, h.rider_id, NULL, NULL, NULL, sum(b.total)
    FROM bills b JOIN pos_rider_handover h ON h.order_id = b.order_id WHERE NOT b.own_day GROUP BY h.rider_id
    UNION ALL
    SELECT s.part || v.part, NULL, NULL, NULL, NULL, NULL, NULL, NULL, v.amount
    FROM (SELECT part, sum(goods) AS goods, sum(delivery) AS delivery, sum(tax) AS tax, sum(discount) AS discount FROM slips GROUP BY part) s
    CROSS JOIN LATERAL (VALUES ('_GOODS', s.goods), ('_DELIVERY', s.delivery), ('_TAX', s.tax), ('_DISCOUNT', s.discount)) AS v(part, amount)
    UNION ALL
    SELECT part || '_DUE', NULL, NULL, NULL, rider_id, NULL, NULL, NULL, sum(total) FROM slips GROUP BY part, rider_id
    UNION ALL
    SELECT e.kind, NULL, NULL, NULL, sl.rider_id, NULL, NULL, NULL, sum(abs(e.amount))
    FROM cash e JOIN pos_rider_slip sl ON sl.id = e.rider_slip_id WHERE e.kind IN ('RIDER_CHANGE', 'RIDER_CHANGE_BACK') GROUP BY e.kind, sl.rider_id
    UNION ALL
    SELECT 'WRITEOFF', NULL, NULL, NULL, w.rider_id, NULL, NULL, NULL, sum(w.orders_total + w.change_total)
    FROM t JOIN pos_rider_writeoff w ON w.business_day_id = t.id AND w.created_at <= t.at GROUP BY w.rider_id
    UNION ALL
    SELECT 'DEBT_PAID', NULL, NULL, NULL, p.rider_id, NULL, NULL, NULL, sum(p.amount)
    FROM t JOIN shifts s ON true JOIN pos_rider_debt_payment p ON p.shift_id = s.id AND p.created_at <= t.at GROUP BY p.rider_id
    UNION ALL
    -- One row per entry of the cash account: a line to sort is one person's act with its own reason.
    SELECT CASE WHEN e.corrects_entry_id IS NOT NULL THEN 'EXPENSE_BACK' WHEN e.expense_head_id IS NOT NULL THEN 'EXPENSE'
                WHEN e.handover_to IS NOT NULL THEN 'HANDOVER' ELSE e.kind END,
           NULL, NULL, h.name, NULL, COALESCE(e.expense_head_id, c.expense_head_id), COALESCE(e.corrects_entry_id, e.id),
           concat_ws(': ', u.display_name, e.reason), abs(e.amount)
    FROM cash e LEFT JOIN pos_cash_entry c ON c.id = e.corrects_entry_id LEFT JOIN pos_expense_head h ON h.id = COALESCE(e.expense_head_id, c.expense_head_id)
    LEFT JOIN app_user u ON u.id = e.handover_to WHERE e.kind IN ('CASH_IN', 'CASH_OUT')
    UNION ALL
    SELECT 'COLLECTION', k.method_id, k.method_kind, k.method_name, k.customer_id, NULL, NULL, NULL, sum(k.amount)
    FROM t JOIN shifts s ON true JOIN pos_credit_collection k ON k.shift_id = s.id AND k.created_at <= t.at
    GROUP BY k.method_id, k.method_kind, k.method_name, k.customer_id
    UNION ALL
    SELECT 'CUSTOMER_OPENING', NULL, NULL, NULL, l.customer_id, NULL, NULL, NULL, l.amount
    FROM t JOIN pos_customer_ledger l ON l.branch_id = t.branch_id AND l.kind = 'OPENING' AND l.created_at > t.since AND l.created_at <= t.at AND l.created_at > p_known
    UNION ALL
    SELECT v.part, NULL, NULL, NULL, NULL, NULL, NULL, NULL, v.amount
    FROM (SELECT sum(r.amount - r.tax_amount) AS amount, sum(r.tax_amount) AS tax FROM t JOIN pos_refund r ON r.business_day_id = t.id AND r.created_at <= t.at) r
    CROSS JOIN LATERAL (VALUES ('REFUND', r.amount), ('REFUND_TAX', r.tax)) AS v(part, amount)
    UNION ALL
    -- Paid back by payout_kind; a part not paid back in cash goes out by the method of the original payment.
    SELECT 'REFUND_PAID', p.method_id, rp.payout_kind, rp.method_name, rp.customer_id, NULL, NULL, NULL, sum(rp.amount)
    FROM t JOIN pos_refund r ON r.business_day_id = t.id AND r.created_at <= t.at JOIN pos_refund_part rp ON rp.refund_id = r.id JOIN pos_payment p ON p.id = rp.payment_id
    GROUP BY p.method_id, rp.payout_kind, rp.method_name, rp.customer_id
    UNION ALL
    -- Float against the last count at the same counter, whichever day that was; no shift before: the whole float.
    SELECT 'FLOAT_GAP', NULL, NULL, NULL, NULL, NULL, s.id, s.name, s.opening_float - COALESCE((SELECT q.counted_cash FROM pos_shift q
      WHERE q.branch_id = p_branch_id AND q.pos_counter_id = s.pos_counter_id AND q.opened_at < s.opened_at ORDER BY q.opened_at DESC, q.id DESC LIMIT 1), 0) FROM shifts s
    UNION ALL
    SELECT 'SHIFT_DIFFERENCE', NULL, NULL, NULL, NULL, NULL, s.id, s.name, s.cash_difference FROM shifts s
  )
  SELECT f.part, f.method_id, f.method_kind, f.method_name, f.party_id, f.head_id, f.source_id, f.note, f.amount::numeric(18,2) FROM facts f WHERE f.amount <> 0
$$;
CREATE OR REPLACE FUNCTION acc_counter_day_lines(p_branch_id text, p_day_id uuid, p_known timestamptz)
RETURNS TABLE (line_no bigint, account_id uuid, debit numeric, credit numeric, customer_id uuid, rider_id uuid, remark text, rule text) LANGUAGE sql STABLE AS $$
  WITH f AS MATERIALIZED (SELECT * FROM pos_accounts_day_read(p_branch_id, p_day_id, p_known)),
  -- The account of a payment method or an expense head; NULL: not linked, or its account no longer fits.
  links AS MATERIALIZED (SELECT COALESCE(k.expense_head_id, k.payment_method_id) AS source_id, k.account_id FROM acc_link k
            WHERE k.branch_id = p_branch_id AND k.account_id IS NOT NULL AND acc_link_fits(k.account_id, k.payment_method_id IS NOT NULL)),
  method AS (
    SELECT f.*, l.account_id AS linked, CASE f.method_kind WHEN 'CASH' THEN 'COUNTER_CASH' WHEN 'CARD' THEN 'CARD_CLEARING' WHEN 'CREDIT' THEN 'CUSTOMERS' ELSE 'BANK_TO_SORT' END AS key,
           CASE WHEN f.method_kind IN ('ONLINE', 'BANK') THEN f.method_name END AS label
    FROM f LEFT JOIN links l ON l.source_id = f.method_id AND f.method_kind IN ('ONLINE', 'BANK') WHERE f.method_kind IS NOT NULL
  ), expense AS (
    SELECT f.*, l.account_id AS linked, count(*) FILTER (WHERE f.part = 'EXPENSE_BACK') OVER (PARTITION BY f.source_id) > 0 AS undone
    FROM f LEFT JOIN links l ON l.source_id = f.head_id WHERE f.part IN ('EXPENSE', 'EXPENSE_BACK')
  ), l (rule, key, linked, customer_id, rider_id, single, remark, amount) AS (
    SELECT r.rule, r.key, NULL::uuid, NULL::uuid, CASE WHEN r.named THEN f.party_id END, CASE WHEN r.single THEN f.source_id END,
           CASE WHEN r.single THEN f.note END, r.sign * f.amount
    FROM f JOIN (VALUES
      ('SALE_GOODS', 'C1', 'SALES', -1, false, false), ('SALE_DELIVERY', 'C1', 'DELIVERY_INCOME', -1, false, false),
      ('SALE_TAX', 'C1', 'SALES_TAX', -1, false, false), ('SALE_DISCOUNT', 'C1', 'DISCOUNT', 1, false, false),
      ('OUT_DUE', 'C2', 'RIDER_CASH', 1, true, false), ('OUT_GOODS', 'C2', 'SALES', -1, false, false), ('OUT_DELIVERY', 'C2', 'DELIVERY_INCOME', -1, false, false),
      ('OUT_TAX', 'C2', 'SALES_TAX', -1, false, false), ('OUT_DISCOUNT', 'C2', 'DISCOUNT', 1, false, false),
      ('EARLIER_DUE', 'C3', 'RIDER_CASH', -1, true, false),
      ('CANCEL_DUE', 'C4', 'RIDER_CASH', -1, true, false), ('CANCEL_GOODS', 'C4', 'SALES', 1, false, false), ('CANCEL_DELIVERY', 'C4', 'DELIVERY_INCOME', 1, false, false),
      ('CANCEL_TAX', 'C4', 'SALES_TAX', 1, false, false), ('CANCEL_DISCOUNT', 'C4', 'DISCOUNT', -1, false, false),
      ('RIDER_CHANGE', 'C5', 'RIDER_CASH', 1, true, false), ('RIDER_CHANGE', 'C5', 'COUNTER_CASH', -1, false, false),
      ('RIDER_CHANGE_BACK', 'C5', 'COUNTER_CASH', 1, false, false), ('RIDER_CHANGE_BACK', 'C5', 'RIDER_CASH', -1, true, false),
      ('WRITEOFF', 'C6', 'RIDER_DEBT', 1, true, false), ('WRITEOFF', 'C6', 'RIDER_CASH', -1, true, false),
      ('DEBT_PAID', 'C7', 'COUNTER_CASH', 1, false, false), ('DEBT_PAID', 'C7', 'RIDER_DEBT', -1, true, false),
      ('HANDOVER', 'C9', 'OFFICE_CASH', 1, false, true), ('HANDOVER', 'C9', 'COUNTER_CASH', -1, false, false),
      ('CASH_OUT', 'C10', 'CASH_TO_SORT', 1, false, true), ('CASH_OUT', 'C10', 'COUNTER_CASH', -1, false, false),
      ('CASH_IN', 'C10', 'COUNTER_CASH', 1, false, false), ('CASH_IN', 'C10', 'CASH_TO_SORT', -1, false, true),
      ('REFUND', 'C13', 'REFUND', 1, false, false), ('REFUND_TAX', 'C13', 'SALES_TAX', 1, false, false),
      ('FLOAT_GAP', 'C14', 'COUNTER_CASH', 1, false, true), ('FLOAT_GAP', 'C14', 'CASH_TO_SORT', -1, false, true),
      ('SHIFT_DIFFERENCE', 'C15', 'COUNTER_CASH', 1, false, true), ('SHIFT_DIFFERENCE', 'C15', 'CASH_DIFFERENCE', -1, false, true)
    ) AS r(part, rule, key, sign, named, single) ON r.part = f.part
    UNION ALL
    SELECT r.rule, m.key, m.linked, CASE WHEN m.method_kind = 'CREDIT' THEN m.party_id END, NULL, CASE WHEN m.label IS NOT NULL THEN m.method_id END, m.label, r.sign * m.amount
    FROM method m JOIN (VALUES ('SALE_PAID', 'C1', 1), ('EARLIER_PAID', 'C3', 1), ('COLLECTION', 'C11', 1), ('REFUND_PAID', 'C13', -1)) AS r(part, rule, sign) ON r.part = m.part
    UNION ALL
    SELECT 'C11', 'CUSTOMERS', NULL, f.party_id, NULL, NULL, NULL, -f.amount FROM f WHERE f.part = 'COLLECTION'
    UNION ALL
    SELECT 'C12', v.key, NULL, CASE WHEN v.key = 'CUSTOMERS' THEN f.party_id END, NULL, NULL, NULL, v.sign * f.amount
    FROM f CROSS JOIN (VALUES ('CUSTOMERS', 1), ('OWNER_CAPITAL', -1)) AS v(key, sign) WHERE f.part = 'CUSTOMER_OPENING'
    UNION ALL
    -- Expenses. Linked: per head, a correction on the other side. Not linked: one line each to sort; one that was corrected in
    -- full (the only kind there is, slice 1.10) leaves nothing to sort and is left out on both sides.
    SELECT 'C8', 'CASH_TO_SORT', e.linked, NULL, NULL, CASE WHEN e.linked IS NULL THEN e.source_id ELSE e.head_id END,
           CASE WHEN e.linked IS NULL THEN concat_ws(': ', e.method_name, e.note) ELSE e.method_name END, CASE e.part WHEN 'EXPENSE' THEN e.amount ELSE -e.amount END
    FROM expense e WHERE e.linked IS NOT NULL OR NOT e.undone
    UNION ALL
    SELECT 'C8', 'COUNTER_CASH', NULL, NULL, NULL, NULL, NULL, CASE e.part WHEN 'EXPENSE' THEN -e.amount ELSE e.amount END
    FROM expense e WHERE e.linked IS NOT NULL OR NOT e.undone
  ), summed AS (
    -- In and out of one account stay two lines (l.amount > 0). The parts of one bill sum are netted by the source already.
    SELECT l.rule, l.key, COALESCE(l.linked, a.id) AS account_id, l.customer_id, l.rider_id, l.single, left(min(l.remark), 200) AS remark, l.amount > 0 AS is_debit, sum(abs(l.amount)) AS amount
    FROM l LEFT JOIN acc_account a ON a.branch_id = p_branch_id AND a.system_key = l.key AND l.linked IS NULL
    GROUP BY l.rule, l.key, COALESCE(l.linked, a.id), l.customer_id, l.rider_id, l.single, l.amount > 0
  )
  SELECT row_number() OVER (ORDER BY substr(s.rule, 2)::int, NOT s.is_debit, a.code, s.remark, s.customer_id, s.rider_id, s.single),
         s.account_id, CASE WHEN s.is_debit THEN s.amount ELSE 0 END, CASE WHEN s.is_debit THEN 0 ELSE s.amount END, s.customer_id, s.rider_id, s.remark, s.rule
  FROM summed s LEFT JOIN acc_account a ON a.id = s.account_id
$$;
CREATE TRIGGER pos_setting_tax_riders_guard BEFORE UPDATE OF tax_mode, tax_rate, tax_label ON pos_setting
FOR EACH ROW EXECUTE FUNCTION pos_guard_setting_riders();
DO $$ DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['pos_accounts_day_read(text, uuid, timestamptz)',
    'acc_counter_day_lines(text, uuid, timestamptz)'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %I, pg_temp', f, current_schema());
  END LOOP;
END $$;
ALTER TABLE pos_refund DROP CONSTRAINT pos_refund_digital, DROP COLUMN digital_amount, DROP COLUMN digital_tax_amount;
ALTER TABLE pos_rider_handover DROP CONSTRAINT pos_rider_handover_digital, DROP COLUMN digital_tax_rate, DROP COLUMN digital_due;
ALTER TABLE pos_payment DROP COLUMN tax_group;
ALTER TABLE pos_bill DROP CONSTRAINT pos_bill_tax, DROP CONSTRAINT pos_bill_tax_group, DROP CONSTRAINT pos_bill_tax_invoice,
  DROP COLUMN tax_group, DROP COLUMN digital_tax_rate, DROP COLUMN digital_amount, DROP COLUMN digital_tax_amount, DROP COLUMN bill_mark,
  DROP COLUMN tax_invoice_authority, DROP COLUMN tax_registered_name, DROP COLUMN tax_registration_no,
  ADD CONSTRAINT pos_bill_tax CHECK (tax_amount = pos_bill_tax(subtotal - cancelled_total + delivery_charge - discount_total, tax_mode, tax_rate));
ALTER TABLE pos_payment_method DROP CONSTRAINT pos_payment_method_cash_rate, DROP COLUMN tax_group;
ALTER TABLE pos_setting DROP CONSTRAINT pos_setting_two_rates, DROP CONSTRAINT pos_setting_tax_invoice, DROP COLUMN digital_tax_rate,
  DROP COLUMN bill_mark, DROP COLUMN tax_invoice_on, DROP COLUMN tax_invoice_authority, DROP COLUMN tax_registered_name, DROP COLUMN tax_registration_no;
