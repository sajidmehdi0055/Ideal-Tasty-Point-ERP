-- Up Migration
-- Mahir parity slice 3.2, deal choice option extra amount
-- (docs/engineering/mahir-3.2-deal-wizard-contract.md D-3, D-4, D-6, 3; owner
-- OK PKQ-109). Additive or widening; no existing row changes in meaning (every
-- option gets extra 0, every old DEAL_PART line keeps unit_price 0).
-- 1. menu_deal_part_option.extra_price (0 … 999999, default 0): only on an
--    option of a CHOICE part (deferred structure check).
-- 2. menu_price_history takes a third target, menu_deal_part_option_id (same
--    branch); the backstop also covers an option's extra (a new option with
--    extra > 0, or a changed extra).
-- 3. An order's DEAL_PART line: unit_price = the chosen option's extra at the
--    moment of sending (was 0); a new insert check holds it to the menu.
-- 4. A deal's value (cancellation amount of its parts, the base of a discount
--    on the deal line) includes its parts' extras (unit_price × quantity). The
--    parts' add-ons keep today's rule (not touched by this slice).

-- 1. The extra amount of a deal option, and the same-branch key price history points to.
ALTER TABLE menu_deal_part_option
  ADD COLUMN extra_price numeric(14,2) NOT NULL DEFAULT 0,
  ADD CONSTRAINT menu_deal_part_option_extra_price CHECK (extra_price >= 0 AND extra_price <= 999999),
  ADD CONSTRAINT menu_deal_part_option_id_branch_unique UNIQUE (id, branch_id);

-- The structure check (202612120010 section 10) also refuses an extra on an option of a FIXED part.
CREATE OR REPLACE FUNCTION pos_check_menu_structure() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  item_id uuid;
  deal_id uuid;
  part record;
  option_count integer;
BEGIN
  IF TG_TABLE_NAME = 'menu_item' THEN
    item_id := NEW.id;
    IF NEW.kind = 'DEAL' THEN deal_id := NEW.id; END IF;
  ELSIF TG_TABLE_NAME = 'menu_item_size' THEN
    item_id := NEW.menu_item_id;
  ELSIF TG_TABLE_NAME = 'menu_deal_part' THEN
    deal_id := NEW.deal_item_id;
  ELSIF TG_TABLE_NAME = 'menu_deal_part_option' THEN
    SELECT deal_item_id INTO deal_id FROM menu_deal_part WHERE id = NEW.deal_part_id;
    -- Mahir 3.2 (D-3): only an option of a CHOICE part carries an extra amount.
    IF NEW.extra_price <> 0 AND EXISTS (SELECT 1 FROM menu_deal_part WHERE id = NEW.deal_part_id AND kind = 'FIXED') THEN
      RAISE EXCEPTION 'Only an option of a choice deal part has an extra amount';
    END IF;
  END IF;

  IF item_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM menu_item WHERE id = item_id AND active)
     AND NOT EXISTS (SELECT 1 FROM menu_item_size WHERE menu_item_id = item_id AND active) THEN
    RAISE EXCEPTION 'An active menu item needs at least one active size';
  END IF;

  IF deal_id IS NOT NULL AND EXISTS (SELECT 1 FROM menu_item WHERE id = deal_id AND active) THEN
    IF NOT EXISTS (SELECT 1 FROM menu_deal_part WHERE deal_item_id = deal_id AND active) THEN
      RAISE EXCEPTION 'An active deal needs at least one active part';
    END IF;
    FOR part IN SELECT id, kind FROM menu_deal_part WHERE deal_item_id = deal_id AND active LOOP
      SELECT count(*) INTO option_count FROM menu_deal_part_option WHERE deal_part_id = part.id AND active;
      IF part.kind = 'FIXED' AND option_count <> 1 THEN
        RAISE EXCEPTION 'A fixed deal part needs exactly one active option';
      ELSIF part.kind = 'CHOICE' AND option_count < 2 THEN
        RAISE EXCEPTION 'A choice deal part needs at least two active options';
      END IF;
    END LOOP;
  END IF;
  RETURN NULL;
END $$;

-- 2. Price history of an option's extra.
ALTER TABLE menu_price_history
  ADD COLUMN menu_deal_part_option_id uuid,
  ADD CONSTRAINT menu_price_history_deal_option FOREIGN KEY (menu_deal_part_option_id, branch_id)
    REFERENCES menu_deal_part_option (id, branch_id) ON DELETE RESTRICT,
  DROP CONSTRAINT menu_price_history_one_target,
  ADD CONSTRAINT menu_price_history_one_target CHECK (num_nonnulls(menu_item_size_id, menu_addon_id, menu_deal_part_option_id) = 1);
CREATE INDEX menu_price_history_deal_option_idx ON menu_price_history (menu_deal_part_option_id, changed_at DESC, id DESC)
  WHERE menu_deal_part_option_id IS NOT NULL;

-- The backstop (202612120010 section 11) for sizes, add-ons and now option extras.
CREATE OR REPLACE FUNCTION pos_check_price_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  old_value numeric(14,2);
  new_value numeric(14,2);
BEGIN
  -- Mahir 3.2 (D-3): a deal choice option's extra amount is a price too.
  IF TG_TABLE_NAME = 'menu_deal_part_option' THEN
    new_value := NEW.extra_price;
    IF TG_OP = 'UPDATE' THEN old_value := OLD.extra_price; END IF;
  ELSE
    new_value := NEW.price;
    IF TG_OP = 'UPDATE' THEN old_value := OLD.price; END IF;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM menu_price_history h
    WHERE h.tx_id = pg_current_xact_id()
      AND h.new_price = new_value AND h.old_price IS NOT DISTINCT FROM old_value
      AND CASE TG_TABLE_NAME WHEN 'menu_item_size' THEN h.menu_item_size_id = NEW.id
                             WHEN 'menu_addon' THEN h.menu_addon_id = NEW.id
                             ELSE h.menu_deal_part_option_id = NEW.id END) THEN
    RAISE EXCEPTION 'A price of % must be recorded in menu_price_history in the same transaction', TG_TABLE_NAME;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER menu_deal_part_option_price_created AFTER INSERT ON menu_deal_part_option
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.extra_price <> 0)
EXECUTE FUNCTION pos_check_price_history();
CREATE CONSTRAINT TRIGGER menu_deal_part_option_price_changed AFTER UPDATE OF extra_price ON menu_deal_part_option
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.extra_price IS DISTINCT FROM NEW.extra_price)
EXECUTE FUNCTION pos_check_price_history();

-- 3. A DEAL_PART line may carry a price (its option's extra); the line total rule stays.
ALTER TABLE pos_order_line
  DROP CONSTRAINT pos_order_line_by_kind,
  ADD CONSTRAINT pos_order_line_by_kind CHECK (CASE line_kind
    WHEN 'DEAL' THEN parent_line_id IS NULL AND deal_part_id IS NULL AND department_id IS NULL AND ticket_id IS NULL
                     AND status IS NULL AND addons_unit_total = 0 AND instruction IS NULL AND part_label IS NULL
    WHEN 'ITEM' THEN parent_line_id IS NULL AND deal_part_id IS NULL AND department_id IS NOT NULL AND ticket_id IS NOT NULL
                     AND status IS NOT NULL AND part_label IS NULL
    ELSE parent_line_id IS NOT NULL AND deal_part_id IS NOT NULL AND department_id IS NOT NULL AND ticket_id IS NOT NULL
         AND status IS NOT NULL AND unit_price >= 0 AND part_label IS NOT NULL END);

-- A new DEAL_PART line is sold at its option's extra of this moment (as an ITEM line at its size's price).
CREATE FUNCTION pos_check_deal_part_price() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM menu_deal_part_option o
                 WHERE o.deal_part_id = NEW.deal_part_id AND o.menu_item_size_id = NEW.menu_item_size_id AND o.active
                   AND o.extra_price = NEW.unit_price) THEN
    RAISE EXCEPTION 'A deal part line is sold at its option''s extra amount';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_order_line_part_price BEFORE INSERT ON pos_order_line
FOR EACH ROW WHEN (NEW.line_kind = 'DEAL_PART') EXECUTE FUNCTION pos_check_deal_part_price();

-- 4. Discounts (202612200010 9b): the base of a discount on a deal line adds its parts' extras.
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

-- Cancellation lines (202612200010): a deal part is valued at its extra × quantity (was 0).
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

-- Down Migration
-- Refuses (and changes nothing) once any slice 3.2 money exists: an option
-- with an extra, a price-history row of an option, or a DEAL_PART line with a
-- price (orders and history are never deleted, so the narrower checks could
-- not come back). Otherwise it removes the 3.2 objects and restores
-- pos_guard_cancellation_line() and pos_guard_discount() exactly as in
-- 202612200010 Up, pos_order_line_by_kind exactly as in 202612130010 Up,
-- pos_check_price_history() and pos_check_menu_structure() exactly as in
-- 202612120010 Up.
LOCK TABLE menu_deal_part_option, menu_price_history, pos_order_line IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM menu_deal_part_option WHERE extra_price <> 0)
     OR EXISTS (SELECT 1 FROM menu_price_history WHERE menu_deal_part_option_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_order_line WHERE line_kind = 'DEAL_PART' AND unit_price <> 0) THEN
    RAISE EXCEPTION 'Rollback of slice 3.2 refused: deal options with an extra amount, their price history or deal part lines with a price exist';
  END IF;
END $$;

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
                                     WHEN 'DEAL' THEN l.line_total ELSE 0 END) THEN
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
              CASE WHEN pos_line_cancelled_quantity(NEW.line_id) = 0 THEN l.line_total ELSE 0 END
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

DROP TRIGGER pos_order_line_part_price ON pos_order_line;
DROP FUNCTION pos_check_deal_part_price();
ALTER TABLE pos_order_line
  DROP CONSTRAINT pos_order_line_by_kind,
  ADD CONSTRAINT pos_order_line_by_kind CHECK (CASE line_kind
    WHEN 'DEAL' THEN parent_line_id IS NULL AND deal_part_id IS NULL AND department_id IS NULL AND ticket_id IS NULL
                     AND status IS NULL AND addons_unit_total = 0 AND instruction IS NULL AND part_label IS NULL
    WHEN 'ITEM' THEN parent_line_id IS NULL AND deal_part_id IS NULL AND department_id IS NOT NULL AND ticket_id IS NOT NULL
                     AND status IS NOT NULL AND part_label IS NULL
    ELSE parent_line_id IS NOT NULL AND deal_part_id IS NOT NULL AND department_id IS NOT NULL AND ticket_id IS NOT NULL
         AND status IS NOT NULL AND unit_price = 0 AND part_label IS NOT NULL END);

DROP TRIGGER menu_deal_part_option_price_changed ON menu_deal_part_option;
DROP TRIGGER menu_deal_part_option_price_created ON menu_deal_part_option;
CREATE OR REPLACE FUNCTION pos_check_price_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  old_value numeric(14,2);
BEGIN
  IF TG_OP = 'UPDATE' THEN old_value := OLD.price; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM menu_price_history h
    WHERE h.tx_id = pg_current_xact_id()
      AND h.new_price = NEW.price AND h.old_price IS NOT DISTINCT FROM old_value
      AND CASE WHEN TG_TABLE_NAME = 'menu_item_size' THEN h.menu_item_size_id = NEW.id ELSE h.menu_addon_id = NEW.id END) THEN
    RAISE EXCEPTION 'A price of % must be recorded in menu_price_history in the same transaction', TG_TABLE_NAME;
  END IF;
  RETURN NULL;
END $$;
DROP INDEX menu_price_history_deal_option_idx;
ALTER TABLE menu_price_history
  DROP CONSTRAINT menu_price_history_one_target,
  ADD CONSTRAINT menu_price_history_one_target CHECK (num_nonnulls(menu_item_size_id, menu_addon_id) = 1),
  DROP CONSTRAINT menu_price_history_deal_option,
  DROP COLUMN menu_deal_part_option_id;

CREATE OR REPLACE FUNCTION pos_check_menu_structure() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  item_id uuid;
  deal_id uuid;
  part record;
  option_count integer;
BEGIN
  IF TG_TABLE_NAME = 'menu_item' THEN
    item_id := NEW.id;
    IF NEW.kind = 'DEAL' THEN deal_id := NEW.id; END IF;
  ELSIF TG_TABLE_NAME = 'menu_item_size' THEN
    item_id := NEW.menu_item_id;
  ELSIF TG_TABLE_NAME = 'menu_deal_part' THEN
    deal_id := NEW.deal_item_id;
  ELSIF TG_TABLE_NAME = 'menu_deal_part_option' THEN
    SELECT deal_item_id INTO deal_id FROM menu_deal_part WHERE id = NEW.deal_part_id;
  END IF;

  IF item_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM menu_item WHERE id = item_id AND active)
     AND NOT EXISTS (SELECT 1 FROM menu_item_size WHERE menu_item_id = item_id AND active) THEN
    RAISE EXCEPTION 'An active menu item needs at least one active size';
  END IF;

  IF deal_id IS NOT NULL AND EXISTS (SELECT 1 FROM menu_item WHERE id = deal_id AND active) THEN
    IF NOT EXISTS (SELECT 1 FROM menu_deal_part WHERE deal_item_id = deal_id AND active) THEN
      RAISE EXCEPTION 'An active deal needs at least one active part';
    END IF;
    FOR part IN SELECT id, kind FROM menu_deal_part WHERE deal_item_id = deal_id AND active LOOP
      SELECT count(*) INTO option_count FROM menu_deal_part_option WHERE deal_part_id = part.id AND active;
      IF part.kind = 'FIXED' AND option_count <> 1 THEN
        RAISE EXCEPTION 'A fixed deal part needs exactly one active option';
      ELSIF part.kind = 'CHOICE' AND option_count < 2 THEN
        RAISE EXCEPTION 'A choice deal part needs at least two active options';
      END IF;
    END LOOP;
  END IF;
  RETURN NULL;
END $$;
ALTER TABLE menu_deal_part_option
  DROP CONSTRAINT menu_deal_part_option_id_branch_unique,
  DROP CONSTRAINT menu_deal_part_option_extra_price,
  DROP COLUMN extra_price;
