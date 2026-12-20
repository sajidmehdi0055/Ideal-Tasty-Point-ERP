-- Up Migration
-- Mahir parity slice 3.6c, add-on prices in price groups
-- (docs/engineering/mahir-3.6b-price-groups-contract.md 10; owner PKQ-135
-- 2026-12-20, "Haan, add-ons bhi alag"). Additive; no existing row changes and
-- nothing is back-filled: no group has an add-on price afterwards, so every
-- add-on keeps its normal price until the Owner types one.
-- 1. menu_price_group_price also holds a group's price of an add-on (exactly
--    one of size / add-on; NULL price = empty = the add-on's normal price).
--    The 3.6b rules of the table apply unchanged (branch, never deleted, a
--    MENU record, history required through menu_price_history's group price
--    target, which needs no new column).
-- 2. pos_group_addon_prices(add-on) / pos_group_addon_price(add-on, order
--    type): the one rule in SQL for add-ons (active groups, non-empty prices).
-- 3. pos_guard_order_line_addon(): an add-on is sold at its price for the
--    order's type (the group price, else the add-on's price). Deal choice
--    extras are unchanged (DEFAULT (Master)).

-- 1. A group's price of an add-on.
ALTER TABLE menu_price_group_price
  ADD COLUMN menu_addon_id uuid,
  ALTER COLUMN menu_item_size_id DROP NOT NULL,
  ADD CONSTRAINT menu_price_group_price_one_target CHECK (num_nonnulls(menu_item_size_id, menu_addon_id) = 1),
  ADD CONSTRAINT menu_price_group_price_addon_one UNIQUE (price_group_id, menu_addon_id),
  ADD CONSTRAINT menu_price_group_price_addon FOREIGN KEY (menu_addon_id, branch_id) REFERENCES menu_addon (id, branch_id) ON DELETE RESTRICT;
CREATE INDEX menu_price_group_price_addon_idx ON menu_price_group_price (menu_addon_id) WHERE price IS NOT NULL;
DROP TRIGGER menu_price_group_price_guard_update ON menu_price_group_price;
CREATE TRIGGER menu_price_group_price_guard_update BEFORE UPDATE ON menu_price_group_price
FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update('price_group_id', 'menu_item_size_id', 'menu_addon_id');

-- 2. The one rule in SQL for add-ons: the add-on's prices of the active groups by order type, and one type's price.
CREATE FUNCTION pos_group_addon_prices(p_addon_id uuid) RETURNS jsonb LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT jsonb_object_agg(t.order_type, gp.price::text ORDER BY t.order_type)
  FROM menu_price_group_price gp
  JOIN menu_price_group g ON g.id = gp.price_group_id AND g.active
  CROSS JOIN LATERAL unnest(g.order_types) AS t(order_type)
  WHERE gp.menu_addon_id = p_addon_id AND gp.price IS NOT NULL
$$;
CREATE FUNCTION pos_group_addon_price(p_addon_id uuid, p_order_type text) RETURNS numeric LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT (pos_group_addon_prices(p_addon_id) ->> p_order_type)::numeric(14,2)
$$;
COMMENT ON FUNCTION pos_group_addon_price(uuid, text) IS
  'Mahir 3.6c: the price of an add-on for an order type from its active price group (NULL: the add-on''s own price applies).';

-- 3. The add-on guard (202612130010) with the group price.
CREATE OR REPLACE FUNCTION pos_guard_order_line_addon() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  line record;
  line_order_type text;
BEGIN
  SELECT l.order_id, l.batch_no, l.line_kind, l.menu_item_id INTO line FROM pos_order_line l WHERE l.id = NEW.line_id;
  PERFORM pos_check_batch_open(line.order_id, line.batch_no);
  IF line.line_kind = 'DEAL' THEN
    RAISE EXCEPTION 'Add-ons go on the deal''s parts, not on the deal line';
  END IF;
  -- Mahir 3.6c: an add-on is sold at its price for the order's type: the active price group's price of the add-on,
  -- else the add-on's own price.
  SELECT o.order_type INTO line_order_type FROM pos_order o WHERE o.id = line.order_id;
  IF NOT EXISTS (
    SELECT 1 FROM menu_addon a
    JOIN menu_addon_group g ON g.id = a.addon_group_id AND g.active
    JOIN menu_item_addon_group l ON l.addon_group_id = g.id AND l.active AND l.menu_item_id = line.menu_item_id
    WHERE a.id = NEW.addon_id AND a.active AND COALESCE(pos_group_addon_price(a.id, line_order_type), a.price) = NEW.unit_price) THEN
    RAISE EXCEPTION 'An add-on is one the item offers now, at its menu price';
  END IF;
  RETURN NEW;
END $$;

-- Down Migration
-- Refuses (and changes nothing) once any group add-on price row exists: group
-- prices and their history are never deleted (and an add-on sold at a group
-- price would no longer pass the old guard). Otherwise it restores
-- pos_guard_order_line_addon() exactly as in 202612130010 Up and
-- menu_price_group_price exactly as in 202612310320 Up.
LOCK TABLE menu_price_group_price IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM menu_price_group_price WHERE menu_addon_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of slice 3.6c refused: add-on prices of price groups exist';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION pos_guard_order_line_addon() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  line record;
BEGIN
  SELECT l.order_id, l.batch_no, l.line_kind, l.menu_item_id INTO line FROM pos_order_line l WHERE l.id = NEW.line_id;
  PERFORM pos_check_batch_open(line.order_id, line.batch_no);
  IF line.line_kind = 'DEAL' THEN
    RAISE EXCEPTION 'Add-ons go on the deal''s parts, not on the deal line';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM menu_addon a
    JOIN menu_addon_group g ON g.id = a.addon_group_id AND g.active
    JOIN menu_item_addon_group l ON l.addon_group_id = g.id AND l.active AND l.menu_item_id = line.menu_item_id
    WHERE a.id = NEW.addon_id AND a.active AND a.price = NEW.unit_price) THEN
    RAISE EXCEPTION 'An add-on is one the item offers now, at its menu price';
  END IF;
  RETURN NEW;
END $$;

DROP FUNCTION pos_group_addon_price(uuid, text);
DROP FUNCTION pos_group_addon_prices(uuid);

DROP TRIGGER menu_price_group_price_guard_update ON menu_price_group_price;
CREATE TRIGGER menu_price_group_price_guard_update BEFORE UPDATE ON menu_price_group_price
FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update('price_group_id', 'menu_item_size_id');
DROP INDEX menu_price_group_price_addon_idx;
ALTER TABLE menu_price_group_price
  DROP CONSTRAINT menu_price_group_price_addon,
  DROP CONSTRAINT menu_price_group_price_addon_one,
  DROP CONSTRAINT menu_price_group_price_one_target,
  ALTER COLUMN menu_item_size_id SET NOT NULL,
  DROP COLUMN menu_addon_id;
