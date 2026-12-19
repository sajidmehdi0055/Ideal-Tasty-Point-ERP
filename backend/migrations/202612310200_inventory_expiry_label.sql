-- Up Migration
-- Mahir parity slice 5.6, expiry labels (docs/engineering/mahir-5.6-expiry-label-contract.md 3; PKQ-112).
-- Additive only; no row is written or rewritten.
-- 1. Shelf life of an item (nullable; value and unit together). Ranges DEFAULT (Master): 1 … 720 hours, 1 … 365 days.
ALTER TABLE item_master
  ADD COLUMN shelf_life_value smallint,
  ADD COLUMN shelf_life_unit text,
  ADD CONSTRAINT item_master_shelf_life CHECK ((shelf_life_value IS NULL) = (shelf_life_unit IS NULL) AND (shelf_life_unit IS NULL
    OR (shelf_life_unit = 'HOURS' AND shelf_life_value BETWEEN 1 AND 720)
    OR (shelf_life_unit = 'DAYS' AND shelf_life_value BETWEEN 1 AND 365)));

-- 2. Inventory settings: one row per branch, made on the first change; no row = every default (label OFF).
CREATE TABLE inventory_setting (
  branch_id text PRIMARY KEY CHECK (length(btrim(branch_id)) > 0),
  expiry_label_enabled boolean NOT NULL DEFAULT false,
  updated_by uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION inventory_stamp_setting() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
    RAISE EXCEPTION 'An inventory setting row belongs to one branch';
  END IF;
  PERFORM inventory_actor_role(NEW.updated_by, NEW.branch_id);
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER inventory_setting_stamp BEFORE INSERT OR UPDATE ON inventory_setting
FOR EACH ROW EXECUTE FUNCTION inventory_stamp_setting();
CREATE TRIGGER inventory_setting_no_delete BEFORE DELETE ON inventory_setting
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER inventory_setting_no_truncate BEFORE TRUNCATE ON inventory_setting
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 3. Audit (append-only): one row per change, the changed keys only; actor role stamped.
CREATE TABLE inventory_setting_audit (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL REFERENCES inventory_setting(branch_id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  actor_role text NOT NULL,
  session_id uuid,
  before_data jsonb NOT NULL CHECK (jsonb_typeof(before_data) = 'object'),
  after_data jsonb NOT NULL CHECK (jsonb_typeof(after_data) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX inventory_setting_audit_branch_idx ON inventory_setting_audit (branch_id, occurred_at DESC);
CREATE FUNCTION inventory_stamp_setting_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.actor_id IS DISTINCT FROM (SELECT updated_by FROM inventory_setting WHERE branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'An inventory setting audit row names the user of the change';
  END IF;
  NEW.actor_role := inventory_actor_role(NEW.actor_id, NEW.branch_id);
  NEW.occurred_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER inventory_setting_audit_stamp BEFORE INSERT ON inventory_setting_audit
FOR EACH ROW EXECUTE FUNCTION inventory_stamp_setting_audit();
CREATE TRIGGER inventory_setting_audit_immutable BEFORE UPDATE OR DELETE ON inventory_setting_audit
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER inventory_setting_audit_no_truncate BEFORE TRUNCATE ON inventory_setting_audit
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- Down Migration
-- Refuses (and changes nothing) once a setting was changed or any item has a shelf life: both are owner data
-- with an audit trail. Otherwise everything added above is empty and is removed.
LOCK TABLE item_master, inventory_setting IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM inventory_setting) OR EXISTS (SELECT 1 FROM item_master WHERE shelf_life_value IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of slice 5.6 refused: inventory settings or item shelf life values exist';
  END IF;
END $$;
DROP TABLE inventory_setting_audit;
DROP FUNCTION inventory_stamp_setting_audit();
DROP TABLE inventory_setting;
DROP FUNCTION inventory_stamp_setting();
ALTER TABLE item_master DROP CONSTRAINT item_master_shelf_life, DROP COLUMN shelf_life_unit, DROP COLUMN shelf_life_value;
