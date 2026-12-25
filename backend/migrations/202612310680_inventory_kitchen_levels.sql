-- Up Migration
-- Mahir parity slice 6.9, levels per kitchen (docs/engineering/mahir-6.9-low-stock-demand-sheet-contract.md 3; PKQ-216, PKQ-219).
-- Additive only; no existing row changes. The stores keep their one level per item on item_master (4.1); a kitchen gets its
-- own optional alert, reorder and max per item here. below_alert is the "stock low" state of that kitchen (4a): state, not
-- history, so it is not audited; the levels themselves are audited in inventory_audit with the item.
CREATE TABLE item_kitchen_level (
  item_id uuid NOT NULL,
  location_id uuid NOT NULL,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  alert_qty numeric(18,6) CHECK (alert_qty IS NULL OR alert_qty >= 0),
  reorder_qty numeric(18,6) CHECK (reorder_qty IS NULL OR reorder_qty >= 0),
  max_qty numeric(18,6) CHECK (max_qty IS NULL OR max_qty >= 0),
  below_alert boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (item_id, location_id),
  CONSTRAINT item_kitchen_level_item_same_branch FOREIGN KEY (item_id, branch_id) REFERENCES item_master (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT item_kitchen_level_location_same_branch FOREIGN KEY (location_id, branch_id) REFERENCES stock_location (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT item_kitchen_level_order CHECK (max_qty IS NULL
    OR ((reorder_qty IS NULL OR max_qty >= reorder_qty) AND (alert_qty IS NULL OR max_qty >= alert_qty))),
  CONSTRAINT item_kitchen_level_state CHECK (alert_qty IS NOT NULL OR NOT below_alert)
);
CREATE INDEX item_kitchen_level_location_idx ON item_kitchen_level (location_id, item_id);

-- A level belongs to a KITCHEN (a store has its level on the item; a freezer counts with its kitchen). The type of a
-- location never changes. Item, kitchen, branch and creation time are fixed.
CREATE FUNCTION inventory_guard_item_kitchen_level() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.item_id IS DISTINCT FROM OLD.item_id OR NEW.location_id IS DISTINCT FROM OLD.location_id
       OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'The item, kitchen, branch and creation time of a kitchen level are immutable';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM stock_location l WHERE l.id = NEW.location_id AND l.location_type = 'KITCHEN') THEN
    RAISE EXCEPTION 'KITCHEN_LEVEL_LOCATION_INVALID: a kitchen level needs a location of type KITCHEN';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER item_kitchen_level_guard BEFORE INSERT OR UPDATE ON item_kitchen_level
FOR EACH ROW EXECUTE FUNCTION inventory_guard_item_kitchen_level();
CREATE TRIGGER item_kitchen_level_no_delete BEFORE DELETE ON item_kitchen_level
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER item_kitchen_level_no_truncate BEFORE TRUNCATE ON item_kitchen_level
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- Down Migration
-- Refuses (and changes nothing) while a kitchen has a level, or once a kitchen "stock low" notification was ever sent
-- (the older code cannot read its facts). Recovery then: go forward with a new migration, or restore a backup.
LOCK TABLE item_kitchen_level, outbox_event IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM item_kitchen_level WHERE alert_qty IS NOT NULL OR reorder_qty IS NOT NULL OR max_qty IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of slice 6.9 refused: kitchens have stock levels';
  END IF;
  IF EXISTS (SELECT 1 FROM outbox_event WHERE event_type = 'stock.below_alert' AND facts ? 'kitchen_name') THEN
    RAISE EXCEPTION 'Rollback of slice 6.9 refused: stock-low notifications of kitchens exist';
  END IF;
END $$;

DROP TABLE item_kitchen_level;
DROP FUNCTION inventory_guard_item_kitchen_level();
