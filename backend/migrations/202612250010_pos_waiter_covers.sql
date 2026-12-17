-- Up Migration
-- Mahir parity slice 1.4, waiter and covers; the table optional on Dine-in
-- (docs/engineering/mahir-1.4-waiter-covers-contract.md 4; PKQ-46, R-135,
-- PKQ-53 / PKQ-105). All additive or widening; no existing row is rewritten.
-- 1. pos_waiter: the waiter list (names only, no login), a POS setup list like
--    pos_table (ADR-0026: branch on the new table); switched off, never deleted.
-- 2. pos_order: waiter_id and covers (dine-in only, 1 … 99); the table is
--    optional on Dine-in, and a Dine-in order without a table draws the day's
--    token (the token rule is re-added).
-- 3. pos_guard_order_waiter(): only an active waiter is named; a paid order
--    keeps its waiter and covers (D-7).
-- 4. menu_audit (the setup audit) takes WAITER rows (no menu version).

-- 1. The waiter list.
CREATE TABLE pos_waiter (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_waiter_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX pos_waiter_branch_name_key_unique ON pos_waiter (branch_id, pos_name_key(name));
CREATE INDEX pos_waiter_list_idx ON pos_waiter (branch_id, sort_order, lower(name), id);
CREATE TRIGGER pos_waiter_guard_update BEFORE UPDATE ON pos_waiter FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update();
CREATE TRIGGER pos_waiter_no_delete BEFORE DELETE ON pos_waiter FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_waiter_no_truncate BEFORE TRUNCATE ON pos_waiter FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 2. pos_order: waiter and covers (dine-in only); the table optional on Dine-in, which then has the day's token (D-2).
ALTER TABLE pos_order
  ADD COLUMN waiter_id uuid,
  ADD COLUMN covers smallint,
  ADD CONSTRAINT pos_order_waiter FOREIGN KEY (waiter_id, branch_id) REFERENCES pos_waiter (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_order_covers_range CHECK (covers IS NULL OR covers BETWEEN 1 AND 99),
  ADD CONSTRAINT pos_order_dine_in_extras CHECK (order_type = 'DINE_IN' OR (waiter_id IS NULL AND covers IS NULL)),
  DROP CONSTRAINT pos_order_type_fields,
  ADD CONSTRAINT pos_order_type_fields CHECK (CASE
    WHEN order_type = 'DINE_IN' THEN customer_name IS NULL AND customer_phone IS NULL AND delivery_address IS NULL
    WHEN pos_order_delivery_like(order_type) THEN pos_table_id IS NULL AND customer_name IS NOT NULL AND customer_phone IS NOT NULL
      AND delivery_address IS NOT NULL
    ELSE pos_table_id IS NULL AND delivery_address IS NULL END),
  DROP CONSTRAINT pos_order_token_by_type,
  ADD CONSTRAINT pos_order_token_by_type CHECK ((order_type <> 'DINE_IN' OR pos_table_id IS NULL) = (token_no IS NOT NULL));

-- 3. Only an active waiter of the order's branch is named (an unknown or another branch's id is left to the
-- foreign key); a paid order keeps its waiter and covers (D-7). A Done order is refused by pos_guard_order().
-- Plain read, no lock: a switch-off racing an order a moment earlier is harmless (the list only gates new choices).
CREATE FUNCTION pos_guard_order_waiter() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  waiter_active boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.waiter_id IS NOT DISTINCT FROM OLD.waiter_id AND NEW.covers IS NOT DISTINCT FROM OLD.covers THEN
      RETURN NEW;
    END IF;
    IF OLD.paid_at IS NOT NULL THEN
      RAISE EXCEPTION 'A paid order keeps its waiter and covers';
    END IF;
    IF NEW.waiter_id IS NOT DISTINCT FROM OLD.waiter_id THEN
      RETURN NEW;
    END IF;
  END IF;
  IF NEW.waiter_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT w.active INTO waiter_active FROM pos_waiter w WHERE w.id = NEW.waiter_id AND w.branch_id = NEW.branch_id;
  IF FOUND AND NOT waiter_active THEN
    RAISE EXCEPTION 'WAITER_INACTIVE: a dine-in order names an active waiter' USING DETAIL = NEW.waiter_id::text;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_order_waiter_guard BEFORE INSERT OR UPDATE OF waiter_id, covers ON pos_order
FOR EACH ROW EXECUTE FUNCTION pos_guard_order_waiter();

-- 4. The setup audit takes waiters (no menu version, as counters and tables).
ALTER TABLE menu_audit
  DROP CONSTRAINT menu_audit_entity_type_check,
  ADD CONSTRAINT menu_audit_entity_type_check CHECK (entity_type IN ('DEPARTMENT', 'COUNTER', 'TABLE', 'WAITER', 'CATEGORY', 'ITEM', 'SIZE',
    'ADDON_GROUP', 'ADDON', 'PRICES', 'IMPORT')),
  DROP CONSTRAINT menu_audit_version,
  ADD CONSTRAINT menu_audit_version CHECK ((entity_type IN ('COUNTER', 'TABLE', 'WAITER')) = (menu_version IS NULL));

-- Down Migration
-- Refuses (and changes nothing) once any slice 1.4 data exists: a waiter, an
-- order with a waiter or covers, a Dine-in order without a table (it has a
-- token), or a WAITER setup audit row (audit is never deleted, so the narrower
-- check could not come back). Otherwise it removes the 1.4 objects and
-- restores the two pos_order checks (202612240010 Up) and the two menu_audit
-- checks (202612120010) exactly as before.
LOCK TABLE pos_order, pos_waiter, menu_audit IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_waiter)
     OR EXISTS (SELECT 1 FROM pos_order WHERE waiter_id IS NOT NULL OR covers IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_order WHERE order_type = 'DINE_IN' AND pos_table_id IS NULL)
     OR EXISTS (SELECT 1 FROM menu_audit WHERE entity_type = 'WAITER') THEN
    RAISE EXCEPTION 'Rollback of slice 1.4 refused: waiters, orders with a waiter or covers, dine-in orders without a table or waiter audit rows exist';
  END IF;
END $$;

ALTER TABLE menu_audit
  DROP CONSTRAINT menu_audit_version,
  ADD CONSTRAINT menu_audit_version CHECK ((entity_type IN ('COUNTER', 'TABLE')) = (menu_version IS NULL)),
  DROP CONSTRAINT menu_audit_entity_type_check,
  ADD CONSTRAINT menu_audit_entity_type_check CHECK (entity_type IN ('DEPARTMENT', 'COUNTER', 'TABLE', 'CATEGORY', 'ITEM', 'SIZE',
    'ADDON_GROUP', 'ADDON', 'PRICES', 'IMPORT'));

DROP TRIGGER pos_order_waiter_guard ON pos_order;
DROP FUNCTION pos_guard_order_waiter();

ALTER TABLE pos_order
  DROP CONSTRAINT pos_order_token_by_type,
  ADD CONSTRAINT pos_order_token_by_type CHECK ((order_type <> 'DINE_IN') = (token_no IS NOT NULL)),
  DROP CONSTRAINT pos_order_type_fields,
  ADD CONSTRAINT pos_order_type_fields CHECK (CASE
    WHEN order_type = 'DINE_IN' THEN pos_table_id IS NOT NULL AND customer_name IS NULL AND customer_phone IS NULL AND delivery_address IS NULL
    WHEN pos_order_delivery_like(order_type) THEN pos_table_id IS NULL AND customer_name IS NOT NULL AND customer_phone IS NOT NULL
      AND delivery_address IS NOT NULL
    ELSE pos_table_id IS NULL AND delivery_address IS NULL END),
  DROP CONSTRAINT pos_order_dine_in_extras,
  DROP CONSTRAINT pos_order_covers_range,
  DROP CONSTRAINT pos_order_waiter,
  DROP COLUMN covers,
  DROP COLUMN waiter_id;

DROP TABLE pos_waiter;
