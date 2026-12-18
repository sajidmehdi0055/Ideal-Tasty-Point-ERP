-- Up Migration
-- Mahir parity slice 2.8, the rider's "Delivered" step (docs/engineering/mahir-2-order-lists-contract.md 5,
-- owner answer 4 CONFIRMED 2026-12-18: "Haan, Delivered button"). Additive only; no existing row is rewritten
-- and no money, status or approval rule changes.
-- 1. pos_rider_handover: delivered_at (stamped by the guard, clock_timestamp()), delivered_by (FK app_user, as
--    the other *_by columns) and the Idempotency-Key of the request that set them (delivered_request_key /
--    delivered_request_hash; one key per user and branch). All four NULL, or all four set; delivered_at is never
--    before the hand-over (handed_at = due_at - return_minutes, both fixed at insert).
-- 2. pos_guard_rider_handover(): a hand-over starts not delivered; "Delivered" is set once, only while OUT, and
--    changes nothing else; every other update keeps the delivered columns as they are (a later receipt,
--    write-off or cancellation of the order leaves them unchanged).
-- 3. pos_money_audit: ORDER / DELIVERED (who marked it, with the hand-over), like the other rider actions.

-- 1. The columns.
ALTER TABLE pos_rider_handover
  ADD COLUMN delivered_at timestamptz,
  ADD COLUMN delivered_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  ADD COLUMN delivered_request_key text CHECK (delivered_request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  ADD COLUMN delivered_request_hash text CHECK (delivered_request_hash ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT pos_rider_handover_delivered CHECK ((delivered_at IS NULL) = (delivered_by IS NULL)
    AND (delivered_at IS NULL) = (delivered_request_key IS NULL) AND (delivered_at IS NULL) = (delivered_request_hash IS NULL)),
  ADD CONSTRAINT pos_rider_handover_delivered_after_handed CHECK (delivered_at IS NULL
    OR delivered_at - due_at >= -(return_minutes * interval '1 minute'));
CREATE UNIQUE INDEX pos_rider_handover_delivered_request_unique ON pos_rider_handover (branch_id, delivered_by, delivered_request_key)
  WHERE delivered_request_key IS NOT NULL;

-- 2. The guard (the 202612240010 version plus the delivered columns).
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


-- 3. The audit row of "Delivered".
ALTER TABLE pos_money_audit
  DROP CONSTRAINT pos_money_audit_action_check,
  ADD CONSTRAINT pos_money_audit_action_check CHECK (action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW', 'PAY', 'REPRINT', 'CREATE',
    'UPDATE', 'OPENING_BALANCE', 'REQUEST', 'APPROVE', 'REJECT', 'CANCEL', 'COLLECT', 'HANDOVER', 'RECEIVE', 'DELIVERY_CHARGE',
    'CLOSE_RIDERS_OUT', 'APPLY', 'REMOVE', 'REFUND', 'WITHDRAW', 'STALE', 'WRITE_OFF', 'USE', 'WASTE', 'PRINT_UNPAID', 'DELIVERED')),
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

-- Down Migration
-- Refuses (and changes nothing) once any hand-over was marked delivered or a DELIVERED audit row exists (both are
-- records, never deleted). Otherwise it restores the 202612240010 guard and the audit checks exactly and removes
-- the delivered columns.
LOCK TABLE pos_rider_handover, pos_money_audit IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_rider_handover WHERE delivered_at IS NOT NULL OR delivered_by IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_money_audit WHERE action = 'DELIVERED') THEN
    RAISE EXCEPTION 'Rollback of slice 2.8 Delivered refused: delivered hand-overs or DELIVERED audit rows exist';
  END IF;
END $$;

-- The 202612240010 guard, exactly.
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
    WHEN 'ORDER' THEN action IN ('DELIVERY_CHARGE', 'PRINT_UNPAID')
    WHEN 'BUSINESS_DAY' THEN action = 'CLOSE_RIDERS_OUT'
    WHEN 'DISCOUNT' THEN action IN ('APPLY', 'REMOVE')
    WHEN 'CANCELLATION' THEN action = 'CANCEL'
    WHEN 'REFUND' THEN action = 'REFUND'
    WHEN 'APPROVAL_REQUEST' THEN action IN ('REQUEST', 'APPROVE', 'REJECT', 'WITHDRAW', 'STALE')
    WHEN 'RIDER_WRITEOFF' THEN action = 'WRITE_OFF'
    WHEN 'RIDER_DEBT_PAYMENT' THEN action = 'RECEIVE'
    WHEN 'SPARE' THEN action IN ('USE', 'WASTE')
    ELSE action IN ('CREATE', 'UPDATE') END),
  DROP CONSTRAINT pos_money_audit_action_check,
  ADD CONSTRAINT pos_money_audit_action_check CHECK (action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW', 'PAY', 'REPRINT', 'CREATE',
    'UPDATE', 'OPENING_BALANCE', 'REQUEST', 'APPROVE', 'REJECT', 'CANCEL', 'COLLECT', 'HANDOVER', 'RECEIVE', 'DELIVERY_CHARGE',
    'CLOSE_RIDERS_OUT', 'APPLY', 'REMOVE', 'REFUND', 'WITHDRAW', 'STALE', 'WRITE_OFF', 'USE', 'WASTE', 'PRINT_UNPAID'));

DROP INDEX pos_rider_handover_delivered_request_unique;
ALTER TABLE pos_rider_handover
  DROP CONSTRAINT pos_rider_handover_delivered_after_handed,
  DROP CONSTRAINT pos_rider_handover_delivered,
  DROP COLUMN delivered_request_hash,
  DROP COLUMN delivered_request_key,
  DROP COLUMN delivered_by,
  DROP COLUMN delivered_at;
