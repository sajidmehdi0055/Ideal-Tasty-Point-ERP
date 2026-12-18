-- Up Migration
-- Mahir parity slice 3.3a, a cancelled deal takes its parts' add-ons off the bill
-- (docs/engineering/mahir-3.3a-deal-cancel-addons-contract.md; owner decision
-- PKQ-115, "han sab kuch he wapis ho ga"). Replaces two function bodies only;
-- no table, column, constraint or row changes.
-- A deal's value = its line total + Σ its parts' (unit_price + addons_unit_total)
-- × quantity (= the parts' line totals). It is
-- 1. the base of a discount on the deal line (pos_guard_discount), and
-- 2. what a cancellation of the deal takes off the bill: each DEAL_PART
--    cancellation line is valued (unit_price + addons_unit_total) × quantity,
--    like an ITEM line (pos_guard_cancellation_line).
-- The backend computes the same (src/pos/persistence/pos5-sql.ts dealValue,
-- cancelLineValue). Cancellations and discounts recorded before this migration
-- keep their amounts (no backfill: history is never rewritten).

-- 1. The base of a discount on a deal line adds its parts' add-ons.
CREATE OR REPLACE FUNCTION pos_guard_discount() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o record;
  l record;
  base numeric(14,2);
  line_discounts numeric(14,2);
BEGIN
  SELECT id, paid_at, items_total INTO o FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
  IF o.paid_at IS NOT NULL THEN
    RAISE EXCEPTION 'A paid bill never changes: a discount is given before payment (after payment: a refund)';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_rider_handover WHERE order_id = NEW.order_id) THEN
    RAISE EXCEPTION 'An order handed to a rider keeps the amount on his slip';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - ARRAY['status', 'removed_by', 'removed_at', 'remove_reason'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'removed_by', 'removed_at', 'remove_reason']) OR OLD.status <> 'ACTIVE'
       OR NEW.status <> 'REMOVED' THEN
      RAISE EXCEPTION 'A discount is only removed, once';
    END IF;
    PERFORM pos_check_money_actor(NEW.removed_by);
    NEW.removed_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'A discount starts ACTIVE';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_cancellation WHERE order_id = NEW.order_id AND scope = 'ORDER') THEN
    RAISE EXCEPTION 'A cancelled order gets no discount';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'No discount while a credit approval waits';
  END IF;
  PERFORM pos_check_approval_link(NEW.order_id, NEW.approval_request_id, ARRAY['DISCOUNT'], NEW.requested_by, NEW.approved_by, NEW.amount);
  IF NEW.approval_request_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM pos_approval_request r WHERE r.id = NEW.approval_request_id
         AND (r.action ->> 'line_id')::uuid IS NOT DISTINCT FROM NEW.line_id AND r.action ->> 'kind' = NEW.discount_kind
         AND (r.action ->> 'value')::numeric = NEW.value) THEN
    RAISE EXCEPTION 'An approved discount is the one asked (target, kind, value)';
  END IF;
  IF NEW.line_id IS NOT NULL THEN
    SELECT order_id, line_kind, quantity, unit_price, addons_unit_total, line_total INTO l FROM pos_order_line WHERE id = NEW.line_id;
    IF l.order_id IS DISTINCT FROM NEW.order_id OR l.line_kind NOT IN ('ITEM', 'DEAL') THEN
      RAISE EXCEPTION 'A line discount is on an item or deal line of its order';
    END IF;
    base := CASE WHEN l.line_kind = 'DEAL' THEN
              CASE WHEN pos_line_cancelled_quantity(NEW.line_id) = 0
                   THEN l.line_total + (SELECT COALESCE(sum((p.unit_price + p.addons_unit_total) * p.quantity), 0)
                                        FROM pos_order_line p WHERE p.parent_line_id = NEW.line_id)
                   ELSE 0 END
            ELSE (l.unit_price + l.addons_unit_total) * (l.quantity - pos_line_cancelled_quantity(NEW.line_id)) END;
  ELSE
    SELECT COALESCE(sum(d.amount), 0) INTO line_discounts FROM pos_discount d JOIN pos_order_line ol ON ol.id = d.line_id
      WHERE d.order_id = NEW.order_id AND d.status = 'ACTIVE' AND ol.quantity > pos_line_cancelled_quantity(ol.id);
    base := o.items_total - pos_order_cancelled_total(NEW.order_id) - line_discounts;
  END IF;
  IF base <= 0 THEN
    RAISE EXCEPTION 'Nothing is left to discount';
  END IF;
  IF NEW.base_amount <> base THEN
    RAISE EXCEPTION 'A discount is computed on its base of this moment (%)', base;
  END IF;
  IF NEW.discount_kind = 'AMOUNT' AND NEW.value > base THEN
    RAISE EXCEPTION 'A discount cannot be more than what it is given on (%)', base;
  END IF;
  NEW.created_tx := pg_current_xact_id();
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;

-- 2. A cancelled deal part is valued at (its extra + its add-ons) × quantity.
CREATE OR REPLACE FUNCTION pos_guard_cancellation_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c record;
  l record;
  done boolean;
  left_quantity integer;
BEGIN
  SELECT order_id, created_tx INTO c FROM pos_cancellation WHERE id = NEW.cancellation_id;
  SELECT order_id, line_kind, parent_line_id, quantity, unit_price, addons_unit_total, line_total, status, ready_seq, ticket_id, department_id
    INTO l FROM pos_order_line WHERE id = NEW.line_id;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - ARRAY['seen_by', 'seen_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['seen_by', 'seen_at'])
       OR OLD.seen_at IS NOT NULL OR NEW.seen_by IS NULL OR OLD.ticket_id IS NULL THEN
      RAISE EXCEPTION 'A cancellation is marked Seen once, on the department screen of its ticket';
    END IF;
    -- Security review nit: "Seen" has its own refusal for a screen of another department.
    IF EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.seen_by AND u.role = 'STATION' AND u.pos_department_id IS DISTINCT FROM l.department_id) THEN
      RAISE EXCEPTION 'A department screen marks Seen only the cancellations of its own department';
    END IF;
    NEW.seen_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF c.created_tx IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'Cancellation lines are written with their cancellation, in its transaction';
  END IF;
  IF l.order_id IS DISTINCT FROM c.order_id THEN
    RAISE EXCEPTION 'A cancellation cancels lines of its own order';
  END IF;
  left_quantity := l.quantity - pos_line_cancelled_quantity(NEW.line_id);
  IF NEW.quantity > left_quantity THEN
    RAISE EXCEPTION 'Only what is left of a line is cancelled (%)', left_quantity;
  END IF;
  IF l.line_kind IN ('DEAL', 'DEAL_PART') AND NEW.quantity <> l.quantity THEN
    RAISE EXCEPTION 'A deal is cancelled whole, with all its parts';
  END IF;
  IF l.line_kind = 'DEAL_PART' AND NOT EXISTS (
       SELECT 1 FROM pos_cancellation_line p WHERE p.cancellation_id = NEW.cancellation_id AND p.line_id = l.parent_line_id) THEN
    RAISE EXCEPTION 'A deal part is cancelled only with its deal';
  END IF;
  IF l.line_kind = 'ITEM' AND NEW.quantity < left_quantity
     AND EXISTS (SELECT 1 FROM pos_discount d WHERE d.line_id = NEW.line_id AND d.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'A discounted line is cancelled whole (or remove its discount first)';
  END IF;
  -- Mahir 3.3a (PKQ-115): a deal part is valued like an item, (its extra + its add-ons) × quantity.
  IF NEW.amount <> (CASE l.line_kind WHEN 'DEAL' THEN l.line_total ELSE (l.unit_price + l.addons_unit_total) * NEW.quantity END) THEN
    RAISE EXCEPTION 'A cancelled line is valued at its selling price';
  END IF;
  SELECT kitchen_status = 'DONE' INTO done FROM pos_order WHERE id = c.order_id;
  IF NEW.stage IS DISTINCT FROM (CASE
       WHEN done THEN 'AFTER_DONE'
       WHEN l.line_kind = 'DEAL' THEN CASE WHEN EXISTS (SELECT 1 FROM pos_order_line p WHERE p.parent_line_id = NEW.line_id AND p.status = 'READY')
                                           THEN 'AFTER_READY' ELSE 'BEFORE_READY' END
       WHEN l.status = 'READY' THEN 'AFTER_READY' ELSE 'BEFORE_READY' END)
     OR NEW.ready_seq <> l.ready_seq
     OR NEW.ticket_id IS DISTINCT FROM (CASE WHEN done THEN NULL ELSE l.ticket_id END) THEN
    RAISE EXCEPTION 'A cancelled line records its kitchen state of this moment (stage, ready count, ticket)';
  END IF;
  IF NEW.seen_at IS NOT NULL OR NEW.seen_by IS NOT NULL THEN
    RAISE EXCEPTION 'A cancellation starts not yet seen';
  END IF;
  RETURN NEW;
END $$;

-- Down Migration
-- Restores pos_guard_discount() and pos_guard_cancellation_line() exactly as in
-- 202612310010 Up (Mahir 3.2: parts' extras only, not their add-ons). Rows
-- written under 3.3a stay as they are (the guards only check new rows).

CREATE OR REPLACE FUNCTION pos_guard_cancellation_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c record;
  l record;
  done boolean;
  left_quantity integer;
BEGIN
  SELECT order_id, created_tx INTO c FROM pos_cancellation WHERE id = NEW.cancellation_id;
  SELECT order_id, line_kind, parent_line_id, quantity, unit_price, addons_unit_total, line_total, status, ready_seq, ticket_id, department_id
    INTO l FROM pos_order_line WHERE id = NEW.line_id;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - ARRAY['seen_by', 'seen_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['seen_by', 'seen_at'])
       OR OLD.seen_at IS NOT NULL OR NEW.seen_by IS NULL OR OLD.ticket_id IS NULL THEN
      RAISE EXCEPTION 'A cancellation is marked Seen once, on the department screen of its ticket';
    END IF;
    -- Security review nit: "Seen" has its own refusal for a screen of another department.
    IF EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.seen_by AND u.role = 'STATION' AND u.pos_department_id IS DISTINCT FROM l.department_id) THEN
      RAISE EXCEPTION 'A department screen marks Seen only the cancellations of its own department';
    END IF;
    NEW.seen_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF c.created_tx IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'Cancellation lines are written with their cancellation, in its transaction';
  END IF;
  IF l.order_id IS DISTINCT FROM c.order_id THEN
    RAISE EXCEPTION 'A cancellation cancels lines of its own order';
  END IF;
  left_quantity := l.quantity - pos_line_cancelled_quantity(NEW.line_id);
  IF NEW.quantity > left_quantity THEN
    RAISE EXCEPTION 'Only what is left of a line is cancelled (%)', left_quantity;
  END IF;
  IF l.line_kind IN ('DEAL', 'DEAL_PART') AND NEW.quantity <> l.quantity THEN
    RAISE EXCEPTION 'A deal is cancelled whole, with all its parts';
  END IF;
  IF l.line_kind = 'DEAL_PART' AND NOT EXISTS (
       SELECT 1 FROM pos_cancellation_line p WHERE p.cancellation_id = NEW.cancellation_id AND p.line_id = l.parent_line_id) THEN
    RAISE EXCEPTION 'A deal part is cancelled only with its deal';
  END IF;
  IF l.line_kind = 'ITEM' AND NEW.quantity < left_quantity
     AND EXISTS (SELECT 1 FROM pos_discount d WHERE d.line_id = NEW.line_id AND d.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'A discounted line is cancelled whole (or remove its discount first)';
  END IF;
  IF NEW.amount <> (CASE l.line_kind WHEN 'ITEM' THEN (l.unit_price + l.addons_unit_total) * NEW.quantity
                                     WHEN 'DEAL' THEN l.line_total ELSE l.unit_price * NEW.quantity END) THEN
    RAISE EXCEPTION 'A cancelled line is valued at its selling price';
  END IF;
  SELECT kitchen_status = 'DONE' INTO done FROM pos_order WHERE id = c.order_id;
  IF NEW.stage IS DISTINCT FROM (CASE
       WHEN done THEN 'AFTER_DONE'
       WHEN l.line_kind = 'DEAL' THEN CASE WHEN EXISTS (SELECT 1 FROM pos_order_line p WHERE p.parent_line_id = NEW.line_id AND p.status = 'READY')
                                           THEN 'AFTER_READY' ELSE 'BEFORE_READY' END
       WHEN l.status = 'READY' THEN 'AFTER_READY' ELSE 'BEFORE_READY' END)
     OR NEW.ready_seq <> l.ready_seq
     OR NEW.ticket_id IS DISTINCT FROM (CASE WHEN done THEN NULL ELSE l.ticket_id END) THEN
    RAISE EXCEPTION 'A cancelled line records its kitchen state of this moment (stage, ready count, ticket)';
  END IF;
  IF NEW.seen_at IS NOT NULL OR NEW.seen_by IS NOT NULL THEN
    RAISE EXCEPTION 'A cancellation starts not yet seen';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION pos_guard_discount() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o record;
  l record;
  base numeric(14,2);
  line_discounts numeric(14,2);
BEGIN
  SELECT id, paid_at, items_total INTO o FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
  IF o.paid_at IS NOT NULL THEN
    RAISE EXCEPTION 'A paid bill never changes: a discount is given before payment (after payment: a refund)';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_rider_handover WHERE order_id = NEW.order_id) THEN
    RAISE EXCEPTION 'An order handed to a rider keeps the amount on his slip';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - ARRAY['status', 'removed_by', 'removed_at', 'remove_reason'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'removed_by', 'removed_at', 'remove_reason']) OR OLD.status <> 'ACTIVE'
       OR NEW.status <> 'REMOVED' THEN
      RAISE EXCEPTION 'A discount is only removed, once';
    END IF;
    PERFORM pos_check_money_actor(NEW.removed_by);
    NEW.removed_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'A discount starts ACTIVE';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_cancellation WHERE order_id = NEW.order_id AND scope = 'ORDER') THEN
    RAISE EXCEPTION 'A cancelled order gets no discount';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'No discount while a credit approval waits';
  END IF;
  PERFORM pos_check_approval_link(NEW.order_id, NEW.approval_request_id, ARRAY['DISCOUNT'], NEW.requested_by, NEW.approved_by, NEW.amount);
  IF NEW.approval_request_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM pos_approval_request r WHERE r.id = NEW.approval_request_id
         AND (r.action ->> 'line_id')::uuid IS NOT DISTINCT FROM NEW.line_id AND r.action ->> 'kind' = NEW.discount_kind
         AND (r.action ->> 'value')::numeric = NEW.value) THEN
    RAISE EXCEPTION 'An approved discount is the one asked (target, kind, value)';
  END IF;
  IF NEW.line_id IS NOT NULL THEN
    SELECT order_id, line_kind, quantity, unit_price, addons_unit_total, line_total INTO l FROM pos_order_line WHERE id = NEW.line_id;
    IF l.order_id IS DISTINCT FROM NEW.order_id OR l.line_kind NOT IN ('ITEM', 'DEAL') THEN
      RAISE EXCEPTION 'A line discount is on an item or deal line of its order';
    END IF;
    base := CASE WHEN l.line_kind = 'DEAL' THEN
              CASE WHEN pos_line_cancelled_quantity(NEW.line_id) = 0
                   THEN l.line_total + (SELECT COALESCE(sum(p.unit_price * p.quantity), 0) FROM pos_order_line p WHERE p.parent_line_id = NEW.line_id)
                   ELSE 0 END
            ELSE (l.unit_price + l.addons_unit_total) * (l.quantity - pos_line_cancelled_quantity(NEW.line_id)) END;
  ELSE
    SELECT COALESCE(sum(d.amount), 0) INTO line_discounts FROM pos_discount d JOIN pos_order_line ol ON ol.id = d.line_id
      WHERE d.order_id = NEW.order_id AND d.status = 'ACTIVE' AND ol.quantity > pos_line_cancelled_quantity(ol.id);
    base := o.items_total - pos_order_cancelled_total(NEW.order_id) - line_discounts;
  END IF;
  IF base <= 0 THEN
    RAISE EXCEPTION 'Nothing is left to discount';
  END IF;
  IF NEW.base_amount <> base THEN
    RAISE EXCEPTION 'A discount is computed on its base of this moment (%)', base;
  END IF;
  IF NEW.discount_kind = 'AMOUNT' AND NEW.value > base THEN
    RAISE EXCEPTION 'A discount cannot be more than what it is given on (%)', base;
  END IF;
  NEW.created_tx := pg_current_xact_id();
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
