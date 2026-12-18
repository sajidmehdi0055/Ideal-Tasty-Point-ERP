-- Up Migration
-- Mahir parity slice 4.1, ingredient prices, weighted average cost and stock levels
-- (docs/engineering/mahir-4.1-prices-levels-contract.md 4; PKQ-109 CONFIRMED weighted average; Q-2..Q-8 DEFAULTs).
-- Additive only; no existing row is rewritten (the new item_master columns start NULL).
-- 1. item_category (+ audit): a branch list of item categories (D-12), switched off, never deleted.
-- 2. item_master: one optional category, a default price and three stock levels (D-6), all optional.
-- 3. item_cost (current average per item and base unit) + item_cost_history (append-only), written only by
--    goods receipt lines (D-2); START rows seeded here from the latest purchase record (D-4).
-- 4. item_stock_alert: the "below the alert level" state per item for the stock-low notification (D-11).
-- 5. Two permissions for the Manager (D-8).

-- 1. Item categories (ADR-0026: branch on the new table).
CREATE TABLE item_category (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60 AND name = btrim(name) AND name !~ '[[:cntrl:]]'),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT item_category_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX item_category_name_unique ON item_category (branch_id, lower(name));
CREATE INDEX item_category_list_idx ON item_category (branch_id, lower(name), id);

CREATE FUNCTION inventory_guard_item_category_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Item category identity, branch and creation time are immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER item_category_identity_immutable BEFORE UPDATE ON item_category
FOR EACH ROW EXECUTE FUNCTION inventory_guard_item_category_update();
CREATE TRIGGER item_category_no_delete BEFORE DELETE ON item_category
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER item_category_no_truncate BEFORE TRUNCATE ON item_category
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

CREATE TABLE item_category_audit (
  id uuid PRIMARY KEY,
  category_id uuid NOT NULL,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  actor_id text NOT NULL CHECK (length(btrim(actor_id)) > 0),
  actor_role text NOT NULL CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'PURCHASER')),
  action text NOT NULL CHECK (action IN ('CREATE', 'UPDATE')),
  before_data jsonb,
  after_data jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT item_category_audit_category FOREIGN KEY (category_id, branch_id) REFERENCES item_category (id, branch_id) ON DELETE RESTRICT,
  CHECK ((action = 'CREATE' AND before_data IS NULL) OR (action = 'UPDATE' AND before_data IS NOT NULL))
);
CREATE INDEX item_category_audit_category_idx ON item_category_audit (category_id, occurred_at);
CREATE TRIGGER item_category_audit_immutable BEFORE UPDATE OR DELETE ON item_category_audit
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER item_category_audit_no_truncate BEFORE TRUNCATE ON item_category_audit
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 2. Item columns (widening). Levels are in the item's base unit; the default price is Rs per base unit.
ALTER TABLE item_master ADD CONSTRAINT item_master_id_branch_unique UNIQUE (id, branch_id);
ALTER TABLE item_master
  ADD COLUMN category_id uuid,
  ADD COLUMN default_price numeric(18,6) CONSTRAINT item_master_default_price_positive CHECK (default_price IS NULL OR default_price > 0),
  ADD COLUMN alert_qty numeric(18,6) CONSTRAINT item_master_alert_qty_check CHECK (alert_qty IS NULL OR alert_qty >= 0),
  ADD COLUMN reorder_qty numeric(18,6) CONSTRAINT item_master_reorder_qty_check CHECK (reorder_qty IS NULL OR reorder_qty >= 0),
  ADD COLUMN max_qty numeric(18,6) CONSTRAINT item_master_max_qty_check CHECK (max_qty IS NULL OR max_qty >= 0),
  ADD CONSTRAINT item_master_category_same_branch FOREIGN KEY (category_id, branch_id) REFERENCES item_category (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT item_master_levels_order CHECK (max_qty IS NULL OR ((reorder_qty IS NULL OR max_qty >= reorder_qty)
    AND (alert_qty IS NULL OR max_qty >= alert_qty)));
CREATE INDEX item_master_category_idx ON item_master (branch_id, category_id);

-- 3. Average cost. History first: the current row must point at a history row with the same average.
CREATE TABLE item_cost_history (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  item_id uuid NOT NULL,
  source text NOT NULL CHECK (source IN ('START', 'RECEIPT')),
  goods_receipt_line_id uuid UNIQUE REFERENCES goods_receipt_line (id) ON DELETE RESTRICT,
  purchase_record_id uuid REFERENCES purchase_record (id) ON DELETE RESTRICT,
  stock_before numeric(18,6),
  avg_before numeric(18,6),
  quantity numeric(18,6),
  line_value numeric(18,6),
  avg_after numeric(18,6) NOT NULL CHECK (avg_after > 0),
  actor_id text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT item_cost_history_item FOREIGN KEY (item_id, branch_id) REFERENCES item_master (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT item_cost_history_receipt_line CHECK ((source = 'RECEIPT') = (goods_receipt_line_id IS NOT NULL)),
  CONSTRAINT item_cost_history_start_record CHECK (source <> 'START' OR purchase_record_id IS NOT NULL)
);
CREATE INDEX item_cost_history_item_idx ON item_cost_history (branch_id, item_id, created_at DESC, id DESC);
CREATE INDEX item_cost_history_record_idx ON item_cost_history (purchase_record_id);

-- A RECEIPT row belongs to its receipt line: same item and the line's purchase record.
CREATE FUNCTION inventory_guard_item_cost_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.source = 'RECEIPT' AND NOT EXISTS (
    SELECT 1 FROM goods_receipt_line l
    WHERE l.id = NEW.goods_receipt_line_id AND l.item_id = NEW.item_id AND l.purchase_record_id IS NOT DISTINCT FROM NEW.purchase_record_id
  ) THEN
    RAISE EXCEPTION 'A RECEIPT cost row must match its receipt line (item and purchase record)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER item_cost_history_guard BEFORE INSERT ON item_cost_history
FOR EACH ROW EXECUTE FUNCTION inventory_guard_item_cost_history();
CREATE TRIGGER item_cost_history_immutable BEFORE UPDATE OR DELETE ON item_cost_history
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER item_cost_history_no_truncate BEFORE TRUNCATE ON item_cost_history
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

CREATE TABLE item_cost (
  item_id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  avg_cost numeric(18,6) NOT NULL CHECK (avg_cost > 0),
  last_history_id uuid NOT NULL UNIQUE REFERENCES item_cost_history (id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT item_cost_item FOREIGN KEY (item_id, branch_id) REFERENCES item_master (id, branch_id) ON DELETE RESTRICT
);

CREATE FUNCTION inventory_guard_item_cost() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.item_id IS DISTINCT FROM OLD.item_id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id) THEN
    RAISE EXCEPTION 'The item and branch of a current cost are immutable';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM item_cost_history h
    WHERE h.id = NEW.last_history_id AND h.item_id = NEW.item_id AND h.branch_id = NEW.branch_id AND h.avg_after = NEW.avg_cost
  ) THEN
    RAISE EXCEPTION 'A current cost must match its latest history row (item and average)';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER item_cost_guard BEFORE INSERT OR UPDATE ON item_cost
FOR EACH ROW EXECUTE FUNCTION inventory_guard_item_cost();
CREATE TRIGGER item_cost_no_delete BEFORE DELETE ON item_cost
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER item_cost_no_truncate BEFORE TRUNCATE ON item_cost
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- Open in-transit quantity of an item (D-1, D-13: branch stock includes goods in transit between locations), in its
-- base unit: the sent quantity of every line of a transfer still SENT. Exact: a settlement (receive with variance or
-- excess, or cancel) exists only together with the final status RECEIVED / CANCELLED (S-07, ADR-0018), so a SENT
-- line is wholly in transit and a settled one not at all. The single definition, used by the receipt costing, the
-- levels query (branch stock and stock value) and the start rows below.
CREATE FUNCTION inventory_item_in_transit(p_item_id uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE(sum(l.sent_quantity), 0) FROM stock_transfer_line l
  JOIN stock_transfer t ON t.id = l.stock_transfer_id
  WHERE l.item_id = p_item_id AND t.status = 'SENT'
$$;
REVOKE ALL ON FUNCTION inventory_item_in_transit(uuid) FROM PUBLIC;

-- Start rows (D-4): avg = the latest purchase record's rate / pack factor (the receipt line's snapshot factor;
-- for a standalone record the pack's current factor); latest = purchase_date, created_at, id, newest first.
-- stock_before = the item's branch stock now, in transit included (information). A rate that rounds to 0 at 6 decimals gets no
-- start row (the item shows "No price" until a receipt or a default price).
WITH latest AS (
  SELECT DISTINCT ON (pr.item_id) pr.item_id, pr.id AS purchase_record_id, im.branch_id,
         round(pr.rate / COALESCE(l.conversion_factor, pv.conversion_factor), 6) AS unit_rate
  FROM purchase_record pr
  JOIN item_master im ON im.id = pr.item_id
  JOIN pack_variant pv ON pv.id = pr.pack_variant_id
  LEFT JOIN goods_receipt_line l ON l.purchase_record_id = pr.id
  ORDER BY pr.item_id, pr.purchase_date DESC, pr.created_at DESC, pr.id DESC
)
INSERT INTO item_cost_history (id, branch_id, item_id, source, purchase_record_id, stock_before, avg_after)
SELECT gen_random_uuid(), latest.branch_id, latest.item_id, 'START', latest.purchase_record_id,
       (SELECT COALESCE(sum(sm.quantity_delta), 0) FROM stock_movement sm WHERE sm.item_id = latest.item_id)
         + inventory_item_in_transit(latest.item_id),
       latest.unit_rate
FROM latest WHERE latest.unit_rate > 0;
INSERT INTO item_cost (item_id, branch_id, avg_cost, last_history_id)
SELECT h.item_id, h.branch_id, h.avg_after, h.id FROM item_cost_history h WHERE h.source = 'START';

-- 4. Stock-low state (D-11): state only, not history.
CREATE TABLE item_stock_alert (
  item_id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  below_alert boolean NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT item_stock_alert_item FOREIGN KEY (item_id, branch_id) REFERENCES item_master (id, branch_id) ON DELETE RESTRICT
);
CREATE FUNCTION inventory_guard_item_stock_alert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.item_id IS DISTINCT FROM OLD.item_id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
    RAISE EXCEPTION 'The item and branch of a stock alert state are immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER item_stock_alert_identity_immutable BEFORE UPDATE ON item_stock_alert
FOR EACH ROW EXECUTE FUNCTION inventory_guard_item_stock_alert();
CREATE TRIGGER item_stock_alert_no_delete BEFORE DELETE ON item_stock_alert
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER item_stock_alert_no_truncate BEFORE TRUNCATE ON item_stock_alert
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 5. Permissions (D-8): the Manager starts with both; Owners have every code.
INSERT INTO role_permission (role, permission_code) VALUES ('MANAGER', 'item.cost.view'), ('MANAGER', 'stock.level.alert')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once any slice 4.1 data exists: a category, an item with a category, default
-- price or level, a cost row written by a receipt, a per-user override of a 4.1 code or a stock-low event.
-- Otherwise it removes the 4.1 objects: START rows are derived from purchase records and reproducible;
-- item_stock_alert is state only.
LOCK TABLE item_category, item_category_audit, item_cost, item_cost_history, item_stock_alert, item_master,
  user_permission_override, outbox_event, notification IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM item_category) THEN
    RAISE EXCEPTION 'Rollback of slice 4.1 refused: item categories exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM item_master WHERE category_id IS NOT NULL OR default_price IS NOT NULL OR alert_qty IS NOT NULL
       OR reorder_qty IS NOT NULL OR max_qty IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of slice 4.1 refused: items have a category, default price or stock level';
  END IF;
  IF EXISTS (SELECT 1 FROM item_cost_history WHERE source <> 'START') THEN
    RAISE EXCEPTION 'Rollback of slice 4.1 refused: average cost history written by receipts exists';
  END IF;
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('item.cost.view', 'stock.level.alert')) THEN
    RAISE EXCEPTION 'Rollback of slice 4.1 refused: per-user overrides of 4.1 permissions exist; an Owner must remove them first';
  END IF;
  IF EXISTS (SELECT 1 FROM outbox_event WHERE event_type = 'stock.below_alert')
     OR EXISTS (SELECT 1 FROM notification WHERE event_type = 'stock.below_alert') THEN
    RAISE EXCEPTION 'Rollback of slice 4.1 refused: stock-low notifications exist';
  END IF;
END $$;

DELETE FROM role_permission WHERE permission_code IN ('item.cost.view', 'stock.level.alert');

DROP TABLE item_stock_alert;
DROP FUNCTION inventory_guard_item_stock_alert();
DROP TABLE item_cost;
DROP FUNCTION inventory_guard_item_cost();
DROP TABLE item_cost_history;
DROP FUNCTION inventory_guard_item_cost_history();
DROP FUNCTION inventory_item_in_transit(uuid);
DROP INDEX item_master_category_idx;
ALTER TABLE item_master
  DROP CONSTRAINT item_master_levels_order,
  DROP CONSTRAINT item_master_category_same_branch,
  DROP COLUMN max_qty, DROP COLUMN reorder_qty, DROP COLUMN alert_qty, DROP COLUMN default_price, DROP COLUMN category_id;
ALTER TABLE item_master DROP CONSTRAINT item_master_id_branch_unique;
DROP TABLE item_category_audit;
DROP TABLE item_category;
DROP FUNCTION inventory_guard_item_category_update();
