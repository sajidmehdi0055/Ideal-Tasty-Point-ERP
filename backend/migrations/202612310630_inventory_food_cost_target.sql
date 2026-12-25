-- Mahir slice 6.5 Food cost and margin (docs/engineering/mahir-6.5-food-cost-contract.md 2, 3).
-- 1. food_cost_target (Inventory): the target food cost % of a POS department (PKQ-183). Insert-only: the newest row
--    (highest id) of a department is its target, NULL = emptied, no row = never set. The rows are the history.
--    The trigger stamps role and time and lets only an Owner or a Manager in (PKQ-210).
-- 2. pos_menu_price_read, pos_department_read (POS-owned read contracts for Inventory, MODULE-BOUNDARIES.md): the price
--    of every food size per order type by POS's own rule pos_group_price() (3.6b), and the department list.
-- Additive: no existing row is read or changed, nothing is seeded.
-- Up Migration
CREATE TABLE food_cost_target (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  department_id uuid NOT NULL,
  target_pct numeric(4,1) CONSTRAINT food_cost_target_range CHECK (target_pct > 0 AND target_pct <= 100),
  actor_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  actor_role text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT food_cost_target_department FOREIGN KEY (department_id, branch_id)
    REFERENCES pos_department (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX food_cost_target_current_idx ON food_cost_target (department_id, id DESC);

CREATE FUNCTION inventory_validate_food_cost_target() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_pct numeric(4,1);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('food_cost_target:' || NEW.department_id, 0));
  NEW.actor_role := inventory_actor_role(NEW.actor_id, NEW.branch_id);
  IF NEW.actor_role NOT IN ('OWNER', 'MANAGER') THEN
    RAISE EXCEPTION 'FOOD_COST_TARGET_OWNER_MANAGER_ONLY: only an Owner or a Manager sets a target food cost';
  END IF;
  NEW.created_at := clock_timestamp();
  SELECT target_pct INTO current_pct FROM food_cost_target
   WHERE department_id = NEW.department_id ORDER BY id DESC LIMIT 1;
  IF NEW.target_pct IS NOT DISTINCT FROM current_pct THEN
    RAISE EXCEPTION 'FOOD_COST_TARGET_UNCHANGED: the department already has this target';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER food_cost_target_validate BEFORE INSERT ON food_cost_target
FOR EACH ROW EXECUTE FUNCTION inventory_validate_food_cost_target();
CREATE TRIGGER food_cost_target_immutable BEFORE UPDATE OR DELETE ON food_cost_target
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER food_cost_target_no_truncate BEFORE TRUNCATE ON food_cost_target
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

CREATE VIEW pos_menu_price_read AS
  SELECT s.id AS menu_item_size_id, s.branch_id, i.category_id, t.order_type,
         COALESCE(pos_group_price(s.id, t.order_type), s.price)::numeric(14,2) AS price,
         (i.active AND s.active AND c.active AND d.active) AS on_menu
  FROM menu_item_size s
  JOIN menu_item i ON i.id = s.menu_item_id
  JOIN menu_category c ON c.id = i.category_id
  JOIN pos_department d ON d.id = i.department_id
  CROSS JOIN (VALUES ('DINE_IN'), ('TAKEAWAY'), ('DELIVERY'), ('MARKET_DELIVERY'), ('CAR_SERVICE')) AS t(order_type)
  WHERE s.item_kind = 'ITEM';
CREATE VIEW pos_department_read AS
  SELECT id, branch_id, name, sort_order, active FROM pos_department;

-- Down Migration
LOCK TABLE food_cost_target IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM food_cost_target) THEN
    RAISE EXCEPTION 'Rollback of slice 6.5 refused: food cost targets were entered and are never deleted';
  END IF;
END $$;
DROP VIEW pos_department_read;
DROP VIEW pos_menu_price_read;
DROP TABLE food_cost_target;
DROP FUNCTION inventory_validate_food_cost_target();
