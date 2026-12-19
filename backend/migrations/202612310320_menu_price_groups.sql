-- Up Migration
-- Mahir parity slice 3.6b, selling price groups
-- (docs/engineering/mahir-3.6b-price-groups-contract.md 2; owner OK PKQ-109).
-- Additive or widening; no existing row changes and nothing is back-filled: no
-- group exists afterwards, so every order keeps the normal price (G-2).
-- 1. menu_price_group: name, order types (0 … 5 of the order-type list), on /
--    off; per branch, never deleted, a MENU record (raises the menu version).
--    An order type is in at most one active group of a branch (G-3, deferred).
-- 2. menu_price_group_price: a group's price per size (NULL = empty = the
--    size's normal price), never deleted, a MENU record.
-- 3. pos_group_prices(size) / pos_group_price(size, order type): the one rule
--    in SQL (active groups, non-empty prices).
-- 4. menu_price_history takes a fourth target, the group price; new_price may
--    be NULL only for it (emptied); the backstop covers group prices.
-- 5. menu_audit takes PRICE_GROUP rows (create / update of a group).
-- 6. pos_guard_order_line(): an ITEM / DEAL line is sold at its size's price
--    for the order's type (the group price, else the size's price).

-- 1. Price groups.
CREATE FUNCTION pos_price_group_types_ok(p_types text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT p_types IS NOT NULL AND (cardinality(p_types) = 0 OR (
    array_ndims(p_types) = 1 AND array_lower(p_types, 1) = 1
    AND cardinality(p_types) <= 5
    AND array_position(p_types, NULL) IS NULL
    AND p_types <@ ARRAY['DINE_IN', 'TAKEAWAY', 'DELIVERY', 'MARKET_DELIVERY', 'CAR_SERVICE']::text[]
    AND NOT EXISTS (SELECT 1 FROM generate_series(2, cardinality(p_types)) AS i
                    WHERE NOT (p_types[i - 1] COLLATE "C" < p_types[i] COLLATE "C"))))
$$;
COMMENT ON FUNCTION pos_price_group_types_ok(text[]) IS
  'Mahir 3.6b: a price group''s order types: 0 … 5 distinct POS order types, sorted ("C" order). Widened only with pos_order_order_type_check.';

CREATE TABLE menu_price_group (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  name_ur text CHECK (name_ur IS NULL OR (char_length(name_ur) BETWEEN 1 AND 40 AND name_ur = btrim(name_ur))),
  order_types text[] NOT NULL DEFAULT '{}' CONSTRAINT menu_price_group_order_types CHECK (pos_price_group_types_ok(order_types)),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT menu_price_group_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX menu_price_group_branch_name_key_unique ON menu_price_group (branch_id, pos_name_key(name));
CREATE INDEX menu_price_group_list_idx ON menu_price_group (branch_id, sort_order, lower(name), id);
CREATE TRIGGER menu_price_group_guard_update BEFORE UPDATE ON menu_price_group FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update();
CREATE TRIGGER menu_price_group_no_delete BEFORE DELETE ON menu_price_group FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER menu_price_group_no_truncate BEFORE TRUNCATE ON menu_price_group FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();
CREATE CONSTRAINT TRIGGER menu_price_group_menu_version AFTER INSERT OR UPDATE ON menu_price_group DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION pos_check_menu_version_raised();

-- G-3: an order type is in at most one active group of the branch (checked at COMMIT; every group write raised the
-- branch's menu version first, the lock that orders all menu writes of a branch, so two writers cannot both pass).
CREATE FUNCTION pos_check_price_group_types() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  taken text;
BEGIN
  SELECT t.order_type INTO taken
  FROM menu_price_group g CROSS JOIN LATERAL unnest(g.order_types) AS t(order_type)
  WHERE g.branch_id = NEW.branch_id AND g.active
  GROUP BY t.order_type HAVING count(*) > 1 LIMIT 1;
  IF taken IS NOT NULL THEN
    RAISE EXCEPTION 'PRICE_GROUP_TYPE_TAKEN: order type % is in two active price groups', taken;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER menu_price_group_types AFTER INSERT OR UPDATE OF order_types, active ON menu_price_group
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_price_group_types();

-- 2. A group's price per size (NULL = empty: the size's normal price).
CREATE TABLE menu_price_group_price (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  price_group_id uuid NOT NULL,
  menu_item_size_id uuid NOT NULL,
  price numeric(14,2) CHECK (price IS NULL OR (price >= 0 AND price <= 9999999.99)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT menu_price_group_price_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT menu_price_group_price_one UNIQUE (price_group_id, menu_item_size_id),
  CONSTRAINT menu_price_group_price_group FOREIGN KEY (price_group_id, branch_id) REFERENCES menu_price_group (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT menu_price_group_price_size FOREIGN KEY (menu_item_size_id, branch_id) REFERENCES menu_item_size (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX menu_price_group_price_size_idx ON menu_price_group_price (menu_item_size_id) WHERE price IS NOT NULL;
CREATE TRIGGER menu_price_group_price_guard_update BEFORE UPDATE ON menu_price_group_price
FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update('price_group_id', 'menu_item_size_id');
CREATE TRIGGER menu_price_group_price_no_delete BEFORE DELETE ON menu_price_group_price FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER menu_price_group_price_no_truncate BEFORE TRUNCATE ON menu_price_group_price FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();
CREATE CONSTRAINT TRIGGER menu_price_group_price_menu_version AFTER INSERT OR UPDATE ON menu_price_group_price DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION pos_check_menu_version_raised();

-- 3. The one rule in SQL: the size's prices of the active groups by order type, and one type's price (NULL = none).
CREATE FUNCTION pos_group_prices(p_size_id uuid) RETURNS jsonb LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT jsonb_object_agg(t.order_type, gp.price::text ORDER BY t.order_type)
  FROM menu_price_group_price gp
  JOIN menu_price_group g ON g.id = gp.price_group_id AND g.active
  CROSS JOIN LATERAL unnest(g.order_types) AS t(order_type)
  WHERE gp.menu_item_size_id = p_size_id AND gp.price IS NOT NULL
$$;
CREATE FUNCTION pos_group_price(p_size_id uuid, p_order_type text) RETURNS numeric LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT (pos_group_prices(p_size_id) ->> p_order_type)::numeric(14,2)
$$;
COMMENT ON FUNCTION pos_group_price(uuid, text) IS
  'Mahir 3.6b: the price of a size for an order type from its active price group (NULL: the size''s own price applies).';

-- 4. Price history of a group price (old NULL = was empty or first; new NULL = emptied).
ALTER TABLE menu_price_history
  ADD COLUMN menu_price_group_price_id uuid,
  ADD CONSTRAINT menu_price_history_group_price FOREIGN KEY (menu_price_group_price_id, branch_id)
    REFERENCES menu_price_group_price (id, branch_id) ON DELETE RESTRICT,
  DROP CONSTRAINT menu_price_history_one_target,
  ADD CONSTRAINT menu_price_history_one_target
    CHECK (num_nonnulls(menu_item_size_id, menu_addon_id, menu_deal_part_option_id, menu_price_group_price_id) = 1),
  ALTER COLUMN new_price DROP NOT NULL,
  ADD CONSTRAINT menu_price_history_new_price CHECK (new_price IS NOT NULL OR menu_price_group_price_id IS NOT NULL);
CREATE INDEX menu_price_history_group_price_idx ON menu_price_history (menu_price_group_price_id, changed_at DESC, id DESC)
  WHERE menu_price_group_price_id IS NOT NULL;

CREATE FUNCTION pos_check_group_price_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  old_value numeric(14,2);
BEGIN
  IF TG_OP = 'UPDATE' THEN old_value := OLD.price; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM menu_price_history h
    WHERE h.tx_id = pg_current_xact_id() AND h.menu_price_group_price_id = NEW.id
      AND h.new_price IS NOT DISTINCT FROM NEW.price AND h.old_price IS NOT DISTINCT FROM old_value) THEN
    RAISE EXCEPTION 'A price of menu_price_group_price must be recorded in menu_price_history in the same transaction';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER menu_price_group_price_created AFTER INSERT ON menu_price_group_price
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.price IS NOT NULL)
EXECUTE FUNCTION pos_check_group_price_history();
CREATE CONSTRAINT TRIGGER menu_price_group_price_changed AFTER UPDATE OF price ON menu_price_group_price
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.price IS DISTINCT FROM NEW.price)
EXECUTE FUNCTION pos_check_group_price_history();

-- 5. Audit of a group's create / update (entity id = the group).
ALTER TABLE menu_audit
  DROP CONSTRAINT menu_audit_entity_type_check,
  ADD CONSTRAINT menu_audit_entity_type_check CHECK (entity_type IN ('DEPARTMENT', 'COUNTER', 'TABLE', 'WAITER', 'READY_NOTE', 'CATEGORY',
    'ITEM', 'SIZE', 'ADDON_GROUP', 'ADDON', 'PRICES', 'IMPORT', 'VARIANT', 'SIZE_LINK', 'CATEGORY_ORDER', 'BULK_EDIT', 'PRICE_GROUP'));

-- 6. The order-line guard (202612200010) with the group price.
CREATE OR REPLACE FUNCTION pos_guard_order_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  item record;
  size_price numeric(14,2);
  line_order_type text;
  parent record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pos_check_batch_open(NEW.order_id, NEW.batch_no);
    IF NEW.ready_seq <> 0 OR NEW.ready_at IS NOT NULL OR NEW.status IS DISTINCT FROM (CASE WHEN NEW.line_kind = 'DEAL' THEN NULL ELSE 'NEW' END) THEN
      RAISE EXCEPTION 'A ticket line starts NEW (a deal line has no kitchen status)';
    END IF;
    SELECT i.kind, i.active, i.available, i.department_id, d.active AS department_active
      INTO item FROM menu_item i LEFT JOIN pos_department d ON d.id = i.department_id WHERE i.id = NEW.menu_item_id;
    IF NOT item.active OR NOT item.available OR (item.kind = 'ITEM' AND NOT item.department_active) THEN
      RAISE EXCEPTION 'A line needs an active, available menu item of an active department';
    END IF;
    IF item.kind <> (CASE WHEN NEW.line_kind = 'DEAL' THEN 'DEAL' ELSE 'ITEM' END) THEN
      RAISE EXCEPTION 'A % line needs a menu item of kind %', NEW.line_kind, CASE WHEN NEW.line_kind = 'DEAL' THEN 'DEAL' ELSE 'ITEM' END;
    END IF;
    SELECT price INTO size_price FROM menu_item_size WHERE id = NEW.menu_item_size_id AND menu_item_id = NEW.menu_item_id AND active;
    IF size_price IS NULL THEN
      RAISE EXCEPTION 'A line needs an active size of its menu item';
    END IF;
    IF NEW.line_kind <> 'DEAL' AND NEW.department_id IS DISTINCT FROM item.department_id THEN
      RAISE EXCEPTION 'A line goes to its menu item''s department';
    END IF;
    -- Mahir 3.6b (contract 2, S-2): an ITEM / DEAL line is sold at its size's price for the order's type: the active
    -- price group's price of the size, else the size's own price.
    IF NEW.line_kind <> 'DEAL_PART' THEN
      SELECT o.order_type INTO line_order_type FROM pos_order o WHERE o.id = NEW.order_id;
      size_price := COALESCE(pos_group_price(NEW.menu_item_size_id, line_order_type), size_price);
    END IF;
    IF NEW.line_kind <> 'DEAL_PART' AND NEW.unit_price <> size_price THEN
      RAISE EXCEPTION 'A line is sold at its size''s menu price';
    END IF;
    IF NEW.line_kind = 'DEAL_PART' THEN
      SELECT p.menu_item_id, p.batch_no INTO parent FROM pos_order_line p WHERE p.id = NEW.parent_line_id;
      IF parent.batch_no IS DISTINCT FROM NEW.batch_no OR NOT EXISTS (
        SELECT 1 FROM menu_deal_part dp JOIN menu_deal_part_option o ON o.deal_part_id = dp.id AND o.active
        WHERE dp.id = NEW.deal_part_id AND dp.active AND dp.deal_item_id = parent.menu_item_id
          AND o.menu_item_size_id = NEW.menu_item_size_id) THEN
        RAISE EXCEPTION 'A deal part line is an active option of an active part of its deal, in the deal line''s batch';
      END IF;
    END IF;
    NEW.created_at := clock_timestamp();
    NEW.updated_at := NEW.created_at;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'ready_seq', 'ready_at', 'ready_by', 'updated_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'ready_seq', 'ready_at', 'ready_by', 'updated_at']) THEN
    RAISE EXCEPTION 'An order line keeps what was sold; only its kitchen status changes';
  END IF;
  IF OLD.line_kind = 'DEAL' THEN
    RAISE EXCEPTION 'A deal line has no kitchen status';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_order WHERE id = NEW.order_id AND kitchen_status = 'DONE') THEN
    RAISE EXCEPTION 'A line of a Done order cannot change';
  END IF;
  IF OLD.status = 'NEW' AND NEW.status = 'READY' THEN
    IF NEW.ready_seq <> OLD.ready_seq + 1 THEN
      RAISE EXCEPTION 'Each Ready raises ready_seq by one';
    END IF;
  ELSIF OLD.status = 'READY' AND NEW.status = 'NEW' THEN
    IF NEW.ready_seq <> OLD.ready_seq THEN
      RAISE EXCEPTION 'Taking a Ready back keeps ready_seq';
    END IF;
    -- POS-5 revision 3 (Master decision, RCP-1 re-check): no take-back of a Ready
    -- whose food is now a spare (part of the line cancelled after Ready) or came
    -- from one (this Ready is a spare use): the stock deduction of that Ready
    -- stands (POS-6), so a take-back and a new Ready would count it twice.
    IF EXISTS (SELECT 1 FROM pos_spare sp JOIN pos_cancellation_line cl ON cl.id = sp.cancellation_line_id WHERE cl.line_id = NEW.id)
       OR EXISTS (SELECT 1 FROM pos_spare_use u WHERE u.line_id = NEW.id AND u.ready_seq = OLD.ready_seq) THEN
      RAISE EXCEPTION 'A Ready is not taken back once its food became a spare or came from one';
    END IF;
  ELSIF OLD.status IN ('NEW', 'READY') AND NEW.status = 'CANCELLED' THEN
    -- POS-5: all of the line is cancelled by a cancellation of this transaction.
    IF NEW.ready_seq <> OLD.ready_seq OR NEW.ready_at IS DISTINCT FROM OLD.ready_at OR NEW.ready_by IS DISTINCT FROM OLD.ready_by
       OR pos_line_cancelled_quantity(NEW.id) <> NEW.quantity OR NOT EXISTS (
         SELECT 1 FROM pos_cancellation_line cl JOIN pos_cancellation c ON c.id = cl.cancellation_id
         WHERE cl.line_id = NEW.id AND c.created_tx = pg_current_xact_id()) THEN
      RAISE EXCEPTION 'A line is CANCELLED only when a cancellation of this transaction has cancelled all of it';
    END IF;
  ELSE
    RAISE EXCEPTION 'An order line cannot go from % to %', OLD.status, NEW.status;
  END IF;
  PERFORM pos_check_station_department(NEW.ready_by, OLD.ready_by, NEW.department_id);
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;

-- Down Migration
-- Refuses (and changes nothing) once any price group or PRICE_GROUP audit row
-- exists: groups, their prices and price history are never deleted (and a
-- line sold at a group price would no longer pass the old guard). Otherwise it
-- restores pos_guard_order_line() exactly as in 202612200010 Up, the
-- menu_audit entity check exactly as in 202612310250 Up and menu_price_history
-- as in 202612310010 Up, and drops the 3.6b objects.
LOCK TABLE menu_price_group, menu_price_group_price, menu_price_history, menu_audit IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM menu_price_group) OR EXISTS (SELECT 1 FROM menu_price_group_price)
     OR EXISTS (SELECT 1 FROM menu_price_history WHERE menu_price_group_price_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM menu_audit WHERE entity_type = 'PRICE_GROUP') THEN
    RAISE EXCEPTION 'Rollback of slice 3.6b refused: price groups, their prices or their history exist';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION pos_guard_order_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  item record;
  size_price numeric(14,2);
  parent record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pos_check_batch_open(NEW.order_id, NEW.batch_no);
    IF NEW.ready_seq <> 0 OR NEW.ready_at IS NOT NULL OR NEW.status IS DISTINCT FROM (CASE WHEN NEW.line_kind = 'DEAL' THEN NULL ELSE 'NEW' END) THEN
      RAISE EXCEPTION 'A ticket line starts NEW (a deal line has no kitchen status)';
    END IF;
    SELECT i.kind, i.active, i.available, i.department_id, d.active AS department_active
      INTO item FROM menu_item i LEFT JOIN pos_department d ON d.id = i.department_id WHERE i.id = NEW.menu_item_id;
    IF NOT item.active OR NOT item.available OR (item.kind = 'ITEM' AND NOT item.department_active) THEN
      RAISE EXCEPTION 'A line needs an active, available menu item of an active department';
    END IF;
    IF item.kind <> (CASE WHEN NEW.line_kind = 'DEAL' THEN 'DEAL' ELSE 'ITEM' END) THEN
      RAISE EXCEPTION 'A % line needs a menu item of kind %', NEW.line_kind, CASE WHEN NEW.line_kind = 'DEAL' THEN 'DEAL' ELSE 'ITEM' END;
    END IF;
    SELECT price INTO size_price FROM menu_item_size WHERE id = NEW.menu_item_size_id AND menu_item_id = NEW.menu_item_id AND active;
    IF size_price IS NULL THEN
      RAISE EXCEPTION 'A line needs an active size of its menu item';
    END IF;
    IF NEW.line_kind <> 'DEAL' AND NEW.department_id IS DISTINCT FROM item.department_id THEN
      RAISE EXCEPTION 'A line goes to its menu item''s department';
    END IF;
    IF NEW.line_kind <> 'DEAL_PART' AND NEW.unit_price <> size_price THEN
      RAISE EXCEPTION 'A line is sold at its size''s menu price';
    END IF;
    IF NEW.line_kind = 'DEAL_PART' THEN
      SELECT p.menu_item_id, p.batch_no INTO parent FROM pos_order_line p WHERE p.id = NEW.parent_line_id;
      IF parent.batch_no IS DISTINCT FROM NEW.batch_no OR NOT EXISTS (
        SELECT 1 FROM menu_deal_part dp JOIN menu_deal_part_option o ON o.deal_part_id = dp.id AND o.active
        WHERE dp.id = NEW.deal_part_id AND dp.active AND dp.deal_item_id = parent.menu_item_id
          AND o.menu_item_size_id = NEW.menu_item_size_id) THEN
        RAISE EXCEPTION 'A deal part line is an active option of an active part of its deal, in the deal line''s batch';
      END IF;
    END IF;
    NEW.created_at := clock_timestamp();
    NEW.updated_at := NEW.created_at;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'ready_seq', 'ready_at', 'ready_by', 'updated_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'ready_seq', 'ready_at', 'ready_by', 'updated_at']) THEN
    RAISE EXCEPTION 'An order line keeps what was sold; only its kitchen status changes';
  END IF;
  IF OLD.line_kind = 'DEAL' THEN
    RAISE EXCEPTION 'A deal line has no kitchen status';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_order WHERE id = NEW.order_id AND kitchen_status = 'DONE') THEN
    RAISE EXCEPTION 'A line of a Done order cannot change';
  END IF;
  IF OLD.status = 'NEW' AND NEW.status = 'READY' THEN
    IF NEW.ready_seq <> OLD.ready_seq + 1 THEN
      RAISE EXCEPTION 'Each Ready raises ready_seq by one';
    END IF;
  ELSIF OLD.status = 'READY' AND NEW.status = 'NEW' THEN
    IF NEW.ready_seq <> OLD.ready_seq THEN
      RAISE EXCEPTION 'Taking a Ready back keeps ready_seq';
    END IF;
    -- POS-5 revision 3 (Master decision, RCP-1 re-check): no take-back of a Ready
    -- whose food is now a spare (part of the line cancelled after Ready) or came
    -- from one (this Ready is a spare use): the stock deduction of that Ready
    -- stands (POS-6), so a take-back and a new Ready would count it twice.
    IF EXISTS (SELECT 1 FROM pos_spare sp JOIN pos_cancellation_line cl ON cl.id = sp.cancellation_line_id WHERE cl.line_id = NEW.id)
       OR EXISTS (SELECT 1 FROM pos_spare_use u WHERE u.line_id = NEW.id AND u.ready_seq = OLD.ready_seq) THEN
      RAISE EXCEPTION 'A Ready is not taken back once its food became a spare or came from one';
    END IF;
  ELSIF OLD.status IN ('NEW', 'READY') AND NEW.status = 'CANCELLED' THEN
    -- POS-5: all of the line is cancelled by a cancellation of this transaction.
    IF NEW.ready_seq <> OLD.ready_seq OR NEW.ready_at IS DISTINCT FROM OLD.ready_at OR NEW.ready_by IS DISTINCT FROM OLD.ready_by
       OR pos_line_cancelled_quantity(NEW.id) <> NEW.quantity OR NOT EXISTS (
         SELECT 1 FROM pos_cancellation_line cl JOIN pos_cancellation c ON c.id = cl.cancellation_id
         WHERE cl.line_id = NEW.id AND c.created_tx = pg_current_xact_id()) THEN
      RAISE EXCEPTION 'A line is CANCELLED only when a cancellation of this transaction has cancelled all of it';
    END IF;
  ELSE
    RAISE EXCEPTION 'An order line cannot go from % to %', OLD.status, NEW.status;
  END IF;
  PERFORM pos_check_station_department(NEW.ready_by, OLD.ready_by, NEW.department_id);
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;

ALTER TABLE menu_audit
  DROP CONSTRAINT menu_audit_entity_type_check,
  ADD CONSTRAINT menu_audit_entity_type_check CHECK (entity_type IN ('DEPARTMENT', 'COUNTER', 'TABLE', 'WAITER', 'READY_NOTE', 'CATEGORY',
    'ITEM', 'SIZE', 'ADDON_GROUP', 'ADDON', 'PRICES', 'IMPORT', 'VARIANT', 'SIZE_LINK', 'CATEGORY_ORDER', 'BULK_EDIT'));

DROP TRIGGER menu_price_group_price_changed ON menu_price_group_price;
DROP TRIGGER menu_price_group_price_created ON menu_price_group_price;
DROP FUNCTION pos_check_group_price_history();
DROP INDEX menu_price_history_group_price_idx;
ALTER TABLE menu_price_history
  DROP CONSTRAINT menu_price_history_new_price,
  ALTER COLUMN new_price SET NOT NULL,
  DROP CONSTRAINT menu_price_history_one_target,
  ADD CONSTRAINT menu_price_history_one_target CHECK (num_nonnulls(menu_item_size_id, menu_addon_id, menu_deal_part_option_id) = 1),
  DROP CONSTRAINT menu_price_history_group_price,
  DROP COLUMN menu_price_group_price_id;

DROP FUNCTION pos_group_price(uuid, text);
DROP FUNCTION pos_group_prices(uuid);
DROP TABLE menu_price_group_price;
DROP TABLE menu_price_group;
DROP FUNCTION pos_check_price_group_types();
DROP FUNCTION pos_price_group_types_ok(text[]);
