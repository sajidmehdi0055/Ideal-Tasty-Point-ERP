-- Up Migration
-- ADR-0018 (owner-approved 2026-12-09, Q-031): negative stock on transfers.
-- A transfer may be sent even when the source balance is lower than the
-- quantity sent, and a receiver may record more than was sent; the extra is
-- taken out of the sending location at receipt with a new ledger type
-- TRANSFER_EXCESS_OUT (negative, source, linked to the transfer line's
-- settlement). Only these two movement types may leave a balance below zero;
-- every other outgoing movement keeps ADR-0008 D-04 (may not end below zero,
-- nor lower an already negative balance). Positive movements are always
-- allowed. A transfer may only take stock from a location where the item
-- already has a ledger entry (opening must stay first, ADR-0008 D-03).
-- New permission stock.negative.view (Owner + Manager by default).
-- Additive: no existing row is changed.

-- 1. Ledger: new movement type, negative, without reason (the reason is on the settlement).
ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_movement_type_check;
ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_movement_type_check
  CHECK (movement_type IN ('OPENING', 'ADJUSTMENT', 'RECEIPT', 'TRANSFER_OUT', 'TRANSFER_IN', 'TRANSFER_RETURN', 'TRANSFER_EXCESS_OUT'));
ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_check;
ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_check
  CHECK ((movement_type = 'OPENING' AND quantity_delta > 0 AND reason IS NULL)
      OR (movement_type = 'ADJUSTMENT' AND reason IS NOT NULL)
      OR (movement_type IN ('RECEIPT', 'TRANSFER_IN', 'TRANSFER_RETURN') AND quantity_delta > 0 AND reason IS NULL)
      OR (movement_type IN ('TRANSFER_OUT', 'TRANSFER_EXCESS_OUT') AND quantity_delta < 0 AND reason IS NULL));

-- 2. Ledger backstop (final guard, ADR-0018 D-02). Same advisory lock, branch
-- match and opening-first rules as before (ADR-0008 D-06, ADR-0009 D-02).
-- A balance may end below zero only through TRANSFER_OUT / TRANSFER_EXCESS_OUT,
-- and those need an earlier entry for the item at that location.
CREATE OR REPLACE FUNCTION inventory_validate_stock_movement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE item_branch text; location_branch text; current_balance numeric; has_history boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.item_id::text || ':' || NEW.location_id::text, 0));
  SELECT branch_id INTO item_branch FROM item_master WHERE id = NEW.item_id;
  SELECT branch_id INTO location_branch FROM stock_location WHERE id = NEW.location_id;
  IF item_branch IS DISTINCT FROM location_branch THEN
    RAISE EXCEPTION 'Stock movement item and location must belong to the same branch';
  END IF;
  SELECT EXISTS (SELECT 1 FROM stock_movement WHERE item_id = NEW.item_id AND location_id = NEW.location_id) INTO has_history;
  IF NEW.movement_type = 'OPENING' AND has_history THEN
    RAISE EXCEPTION 'Opening stock must be the first entry for an item and location';
  END IF;
  IF NEW.movement_type = 'ADJUSTMENT' AND NOT has_history THEN
    RAISE EXCEPTION 'An adjustment requires an existing opening or receipt entry for the same item and location';
  END IF;
  IF NEW.movement_type IN ('TRANSFER_OUT', 'TRANSFER_EXCESS_OUT') AND NOT has_history THEN
    RAISE EXCEPTION 'A transfer can only take stock from a location where the item already has a stock entry';
  END IF;
  IF NEW.quantity_delta < 0 AND NEW.movement_type NOT IN ('TRANSFER_OUT', 'TRANSFER_EXCESS_OUT') THEN
    SELECT COALESCE(sum(quantity_delta), 0) INTO current_balance
      FROM stock_movement WHERE item_id = NEW.item_id AND location_id = NEW.location_id;
    IF current_balance + NEW.quantity_delta < 0 THEN
      RAISE EXCEPTION 'Stock balance cannot go below zero';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- 3. Settlement: a RECEIVE may record more than was sent. The extra
-- (received - sent) is excess_quantity with its own TRANSFER_EXCESS_OUT at the
-- source; variance_quantity stays the shortage (sent - received, 0 otherwise).
-- The reason (variance_reason) is required whenever received <> sent.
ALTER TABLE stock_transfer_settlement
  ADD COLUMN excess_quantity numeric(18,6) CONSTRAINT stock_transfer_settlement_excess_quantity_check CHECK (excess_quantity > 0),
  ADD COLUMN excess_movement_id uuid CONSTRAINT stock_transfer_settlement_excess_movement_id_key UNIQUE
    CONSTRAINT stock_transfer_settlement_excess_movement_id_fkey REFERENCES stock_movement(id) ON DELETE RESTRICT;
ALTER TABLE stock_transfer_settlement DROP CONSTRAINT stock_transfer_settlement_check;
ALTER TABLE stock_transfer_settlement ADD CONSTRAINT stock_transfer_settlement_check
  CHECK ((kind = 'RECEIVE' AND received_quantity IS NOT NULL AND variance_quantity IS NOT NULL
          AND (excess_quantity IS NULL) = (excess_movement_id IS NULL)
          AND NOT (variance_quantity > 0 AND excess_quantity IS NOT NULL)
          AND (variance_quantity > 0 OR excess_quantity IS NOT NULL) = (variance_reason IS NOT NULL)
          AND (received_quantity > 0) = (movement_id IS NOT NULL))
      OR (kind = 'CANCEL' AND received_quantity IS NULL AND variance_quantity IS NULL
          AND variance_reason IS NULL AND movement_id IS NOT NULL
          AND excess_quantity IS NULL AND excess_movement_id IS NULL));

CREATE OR REPLACE FUNCTION inventory_validate_stock_transfer_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE l record; t record; mv record;
BEGIN
  SELECT id, stock_transfer_id, item_id, sent_quantity INTO l FROM stock_transfer_line WHERE id = NEW.stock_transfer_line_id;
  IF l.id IS NULL THEN
    RAISE EXCEPTION 'Settlement must reference an existing transfer line';
  END IF;
  -- Row lock: a concurrent receive and cancel of the same transfer serialise here.
  SELECT id, status, from_location_id, to_location_id INTO t FROM stock_transfer WHERE id = l.stock_transfer_id FOR UPDATE;
  IF t.status <> 'SENT' THEN
    RAISE EXCEPTION 'Only a SENT transfer can be received or cancelled';
  END IF;
  IF EXISTS (
    SELECT 1 FROM stock_transfer_settlement s JOIN stock_transfer_line x ON x.id = s.stock_transfer_line_id
    WHERE x.stock_transfer_id = t.id AND s.kind <> NEW.kind
  ) THEN
    RAISE EXCEPTION 'A transfer is either received or cancelled, never both';
  END IF;
  IF NEW.kind = 'RECEIVE' THEN
    IF NEW.received_quantity + NEW.variance_quantity - COALESCE(NEW.excess_quantity, 0) <> l.sent_quantity THEN
      RAISE EXCEPTION 'Received quantity must equal sent - variance + excess (variance = sent - received, excess = received - sent)';
    END IF;
    IF NEW.movement_id IS NOT NULL THEN
      SELECT movement_type, item_id, location_id, quantity_delta INTO mv FROM stock_movement WHERE id = NEW.movement_id;
      IF mv.movement_type IS DISTINCT FROM 'TRANSFER_IN' OR mv.item_id IS DISTINCT FROM l.item_id
        OR mv.location_id IS DISTINCT FROM t.to_location_id OR mv.quantity_delta IS DISTINCT FROM NEW.received_quantity THEN
        RAISE EXCEPTION 'Receive settlement must reference its own TRANSFER_IN movement at the destination';
      END IF;
    END IF;
    IF NEW.excess_movement_id IS NOT NULL THEN
      SELECT movement_type, item_id, location_id, quantity_delta INTO mv FROM stock_movement WHERE id = NEW.excess_movement_id;
      IF mv.movement_type IS DISTINCT FROM 'TRANSFER_EXCESS_OUT' OR mv.item_id IS DISTINCT FROM l.item_id
        OR mv.location_id IS DISTINCT FROM t.from_location_id OR mv.quantity_delta IS DISTINCT FROM -NEW.excess_quantity THEN
        RAISE EXCEPTION 'Receive settlement must reference its own TRANSFER_EXCESS_OUT movement at the source';
      END IF;
    END IF;
  ELSE
    SELECT movement_type, item_id, location_id, quantity_delta INTO mv FROM stock_movement WHERE id = NEW.movement_id;
    IF mv.movement_type IS DISTINCT FROM 'TRANSFER_RETURN' OR mv.item_id IS DISTINCT FROM l.item_id
      OR mv.location_id IS DISTINCT FROM t.from_location_id OR mv.quantity_delta IS DISTINCT FROM l.sent_quantity THEN
      RAISE EXCEPTION 'Cancel settlement must reference its own TRANSFER_RETURN movement at the source';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- 4. Commit-time check: a TRANSFER_EXCESS_OUT never exists without the
-- receive settlement that owns it (same rule as the other transfer movements).
CREATE OR REPLACE FUNCTION inventory_check_transfer_movement_linked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.movement_type = 'TRANSFER_OUT' THEN
    IF NOT EXISTS (SELECT 1 FROM stock_transfer_line WHERE out_movement_id = NEW.id) THEN
      RAISE EXCEPTION 'TRANSFER_OUT movement % is not linked to a transfer line', NEW.id;
    END IF;
  ELSIF NEW.movement_type = 'TRANSFER_EXCESS_OUT' THEN
    IF NOT EXISTS (SELECT 1 FROM stock_transfer_settlement WHERE excess_movement_id = NEW.id AND kind = 'RECEIVE') THEN
      RAISE EXCEPTION 'TRANSFER_EXCESS_OUT movement % is not linked to a transfer settlement', NEW.id;
    END IF;
  ELSIF NOT EXISTS (
    SELECT 1 FROM stock_transfer_settlement WHERE movement_id = NEW.id
      AND kind = CASE NEW.movement_type WHEN 'TRANSFER_IN' THEN 'RECEIVE' ELSE 'CANCEL' END
  ) THEN
    RAISE EXCEPTION '% movement % is not linked to a transfer settlement', NEW.movement_type, NEW.id;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER stock_movement_transfer_linked ON stock_movement;
CREATE CONSTRAINT TRIGGER stock_movement_transfer_linked AFTER INSERT ON stock_movement
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
WHEN (NEW.movement_type IN ('TRANSFER_OUT', 'TRANSFER_IN', 'TRANSFER_RETURN', 'TRANSFER_EXCESS_OUT'))
EXECUTE FUNCTION inventory_check_transfer_movement_linked();

-- 5. Permission stock.negative.view (ADR-0018 D-03, catalog in
-- src/identity/domain/permissions.ts). The ADR names a three-part code, so the
-- code format check now allows more than one dot. Manager gets it by default
-- like every other grantable code (Owners always have every code).
ALTER TABLE role_permission DROP CONSTRAINT role_permission_permission_code_check;
ALTER TABLE role_permission ADD CONSTRAINT role_permission_permission_code_check
  CHECK (permission_code ~ '^[a-z_]+(\.[a-z_]+)+$');
ALTER TABLE user_permission_override DROP CONSTRAINT user_permission_override_permission_code_check;
ALTER TABLE user_permission_override ADD CONSTRAINT user_permission_override_permission_code_check
  CHECK (permission_code ~ '^[a-z_]+(\.[a-z_]+)+$');
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'stock.negative.view')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) while ADR-0018 data exists: excess ledger
-- rows, balances below zero, or per-user overrides of stock.negative.view
-- set by an Owner. Otherwise it restores the previous rules exactly and
-- removes the stock.negative.view role rows (the older code has no such code).
LOCK TABLE stock_movement IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM stock_movement WHERE movement_type = 'TRANSFER_EXCESS_OUT') THEN
    RAISE EXCEPTION 'Rollback of ADR-0018 refused: TRANSFER_EXCESS_OUT stock movements exist and stock history is never changed';
  END IF;
  IF EXISTS (SELECT 1 FROM stock_movement GROUP BY item_id, location_id HAVING sum(quantity_delta) < 0) THEN
    RAISE EXCEPTION 'Rollback of ADR-0018 refused: some stock balances are below zero; bring them back to zero or above first';
  END IF;
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code = 'stock.negative.view') THEN
    RAISE EXCEPTION 'Rollback of ADR-0018 refused: per-user overrides of stock.negative.view exist; an Owner must remove them first';
  END IF;
END $$;

DELETE FROM role_permission WHERE permission_code = 'stock.negative.view';
ALTER TABLE role_permission DROP CONSTRAINT role_permission_permission_code_check;
ALTER TABLE role_permission ADD CONSTRAINT role_permission_permission_code_check
  CHECK (permission_code ~ '^[a-z_]+\.[a-z_]+$');
ALTER TABLE user_permission_override DROP CONSTRAINT user_permission_override_permission_code_check;
ALTER TABLE user_permission_override ADD CONSTRAINT user_permission_override_permission_code_check
  CHECK (permission_code ~ '^[a-z_]+\.[a-z_]+$');

DROP TRIGGER stock_movement_transfer_linked ON stock_movement;
CREATE OR REPLACE FUNCTION inventory_check_transfer_movement_linked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.movement_type = 'TRANSFER_OUT' THEN
    IF NOT EXISTS (SELECT 1 FROM stock_transfer_line WHERE out_movement_id = NEW.id) THEN
      RAISE EXCEPTION 'TRANSFER_OUT movement % is not linked to a transfer line', NEW.id;
    END IF;
  ELSIF NOT EXISTS (
    SELECT 1 FROM stock_transfer_settlement WHERE movement_id = NEW.id
      AND kind = CASE NEW.movement_type WHEN 'TRANSFER_IN' THEN 'RECEIVE' ELSE 'CANCEL' END
  ) THEN
    RAISE EXCEPTION '% movement % is not linked to a transfer settlement', NEW.movement_type, NEW.id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER stock_movement_transfer_linked AFTER INSERT ON stock_movement
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
WHEN (NEW.movement_type IN ('TRANSFER_OUT', 'TRANSFER_IN', 'TRANSFER_RETURN'))
EXECUTE FUNCTION inventory_check_transfer_movement_linked();

CREATE OR REPLACE FUNCTION inventory_validate_stock_transfer_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE l record; t record; mv record;
BEGIN
  SELECT id, stock_transfer_id, item_id, sent_quantity INTO l FROM stock_transfer_line WHERE id = NEW.stock_transfer_line_id;
  IF l.id IS NULL THEN
    RAISE EXCEPTION 'Settlement must reference an existing transfer line';
  END IF;
  SELECT id, status, from_location_id, to_location_id INTO t FROM stock_transfer WHERE id = l.stock_transfer_id FOR UPDATE;
  IF t.status <> 'SENT' THEN
    RAISE EXCEPTION 'Only a SENT transfer can be received or cancelled';
  END IF;
  IF EXISTS (
    SELECT 1 FROM stock_transfer_settlement s JOIN stock_transfer_line x ON x.id = s.stock_transfer_line_id
    WHERE x.stock_transfer_id = t.id AND s.kind <> NEW.kind
  ) THEN
    RAISE EXCEPTION 'A transfer is either received or cancelled, never both';
  END IF;
  IF NEW.kind = 'RECEIVE' THEN
    IF NEW.received_quantity > l.sent_quantity OR NEW.received_quantity + NEW.variance_quantity <> l.sent_quantity THEN
      RAISE EXCEPTION 'Received quantity must be between 0 and the sent quantity, and variance = sent - received';
    END IF;
    IF NEW.movement_id IS NOT NULL THEN
      SELECT movement_type, item_id, location_id, quantity_delta INTO mv FROM stock_movement WHERE id = NEW.movement_id;
      IF mv.movement_type IS DISTINCT FROM 'TRANSFER_IN' OR mv.item_id IS DISTINCT FROM l.item_id
        OR mv.location_id IS DISTINCT FROM t.to_location_id OR mv.quantity_delta IS DISTINCT FROM NEW.received_quantity THEN
        RAISE EXCEPTION 'Receive settlement must reference its own TRANSFER_IN movement at the destination';
      END IF;
    END IF;
  ELSE
    SELECT movement_type, item_id, location_id, quantity_delta INTO mv FROM stock_movement WHERE id = NEW.movement_id;
    IF mv.movement_type IS DISTINCT FROM 'TRANSFER_RETURN' OR mv.item_id IS DISTINCT FROM l.item_id
      OR mv.location_id IS DISTINCT FROM t.from_location_id OR mv.quantity_delta IS DISTINCT FROM l.sent_quantity THEN
      RAISE EXCEPTION 'Cancel settlement must reference its own TRANSFER_RETURN movement at the source';
    END IF;
  END IF;
  RETURN NEW;
END $$;
ALTER TABLE stock_transfer_settlement DROP CONSTRAINT stock_transfer_settlement_check;
ALTER TABLE stock_transfer_settlement ADD CONSTRAINT stock_transfer_settlement_check
  CHECK ((kind = 'RECEIVE' AND received_quantity IS NOT NULL AND variance_quantity IS NOT NULL
          AND (variance_quantity > 0) = (variance_reason IS NOT NULL)
          AND (received_quantity > 0) = (movement_id IS NOT NULL))
      OR (kind = 'CANCEL' AND received_quantity IS NULL AND variance_quantity IS NULL
          AND variance_reason IS NULL AND movement_id IS NOT NULL));
-- Both columns are NULL on every row here: no TRANSFER_EXCESS_OUT exists (checked above).
ALTER TABLE stock_transfer_settlement DROP COLUMN excess_movement_id, DROP COLUMN excess_quantity;

CREATE OR REPLACE FUNCTION inventory_validate_stock_movement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE item_branch text; location_branch text; current_balance numeric; has_history boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.item_id::text || ':' || NEW.location_id::text, 0));
  SELECT branch_id INTO item_branch FROM item_master WHERE id = NEW.item_id;
  SELECT branch_id INTO location_branch FROM stock_location WHERE id = NEW.location_id;
  IF item_branch IS DISTINCT FROM location_branch THEN
    RAISE EXCEPTION 'Stock movement item and location must belong to the same branch';
  END IF;
  SELECT EXISTS (SELECT 1 FROM stock_movement WHERE item_id = NEW.item_id AND location_id = NEW.location_id) INTO has_history;
  IF NEW.movement_type = 'OPENING' AND has_history THEN
    RAISE EXCEPTION 'Opening stock must be the first entry for an item and location';
  END IF;
  IF NEW.movement_type = 'ADJUSTMENT' AND NOT has_history THEN
    RAISE EXCEPTION 'An adjustment requires an existing opening or receipt entry for the same item and location';
  END IF;
  SELECT COALESCE(sum(quantity_delta), 0) INTO current_balance
    FROM stock_movement WHERE item_id = NEW.item_id AND location_id = NEW.location_id;
  IF current_balance + NEW.quantity_delta < 0 THEN
    RAISE EXCEPTION 'Stock balance cannot go below zero';
  END IF;
  RETURN NEW;
END $$;
ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_check;
ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_check
  CHECK ((movement_type = 'OPENING' AND quantity_delta > 0 AND reason IS NULL)
      OR (movement_type = 'ADJUSTMENT' AND reason IS NOT NULL)
      OR (movement_type IN ('RECEIPT', 'TRANSFER_IN', 'TRANSFER_RETURN') AND quantity_delta > 0 AND reason IS NULL)
      OR (movement_type = 'TRANSFER_OUT' AND quantity_delta < 0 AND reason IS NULL));
ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_movement_type_check;
ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_movement_type_check
  CHECK (movement_type IN ('OPENING', 'ADJUSTMENT', 'RECEIPT', 'TRANSFER_OUT', 'TRANSFER_IN', 'TRANSFER_RETURN'));
