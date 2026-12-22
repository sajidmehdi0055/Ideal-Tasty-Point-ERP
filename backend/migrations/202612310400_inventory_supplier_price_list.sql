-- Up Migration
-- Mahir parity slice 4.4 Part B, supplier price list: one agreed rate per supplier and pack (the pack fixes item and
-- brand), with a start date; docs/engineering/mahir-4.4b-price-list-contract.md. Owner answer PKQ-160 (agreed rates;
-- the software says when the bill rate is different, never blocks). Design: docs/design/mahir-4.4/PriceList.dc.html,
-- Accountant.dc.html ("Price list ka rate badalna": Owner and Manager; "Price list aur rate ka muqabla": + Accountant).
-- Additive: no existing row or constraint is written or changed. Rates are insert-only versions; a change is a new
-- version from a new date, the old ones stay. The rate in force on a day is derived in one view only.

-- 1. Agreed rate versions. rate NULL = "stopped from this date" (no agreed rate, nothing new). Stamped by the guard (no
--    grant): item_id (from the pack), created_role, created_at. version_no is sent by the application (expected + 1)
--    and checked under the key's lock, so a stale screen is refused (SUPPLIER_PRICE_CHANGED).
CREATE TABLE supplier_price (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  supplier_id uuid NOT NULL REFERENCES supplier_master (id) ON DELETE RESTRICT,
  item_id uuid NOT NULL REFERENCES item_master (id) ON DELETE RESTRICT,
  pack_variant_id uuid NOT NULL REFERENCES pack_variant (id) ON DELETE RESTRICT,
  version_no integer NOT NULL CHECK (version_no > 0),
  rate numeric(18,6) CHECK (rate IS NULL OR rate > 0),
  start_date date NOT NULL,
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 500 AND note ~ '\S')),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_role text NOT NULL CONSTRAINT supplier_price_owner_manager CHECK (created_role IN ('OWNER', 'MANAGER')),
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT supplier_price_version_unique UNIQUE (branch_id, supplier_id, pack_variant_id, version_no),
  CONSTRAINT supplier_price_request_unique UNIQUE (branch_id, created_by, request_key)
);
CREATE INDEX supplier_price_pack_idx ON supplier_price (branch_id, pack_variant_id, start_date);
CREATE INDEX supplier_price_item_idx ON supplier_price (branch_id, item_id);

-- 2. The one source of "which rate when". A version is replaced when a later version of the same key has the same
--    start date (a correction before or on that day). The others follow each other by start date: end_date is the
--    next one's start date (exclusive), NULL = open. In force on day D: NOT replaced AND start_date <= D
--    AND (end_date IS NULL OR D < end_date); with rate NULL there is no agreed rate on D.
CREATE VIEW supplier_price_period AS
WITH v AS (
  SELECT p.id, p.branch_id, p.supplier_id, p.item_id, p.pack_variant_id, p.version_no, p.rate, p.start_date, p.note,
         p.created_by, p.created_role, p.created_at,
         EXISTS (SELECT 1 FROM supplier_price n WHERE n.branch_id = p.branch_id AND n.supplier_id = p.supplier_id
                   AND n.pack_variant_id = p.pack_variant_id AND n.start_date = p.start_date AND n.version_no > p.version_no) AS replaced
  FROM supplier_price p)
SELECT v.id, v.branch_id, v.supplier_id, v.item_id, v.pack_variant_id, v.version_no, v.rate, v.start_date, v.note,
       v.created_by, v.created_role, v.created_at, v.replaced,
       CASE WHEN v.replaced THEN NULL
            ELSE lead(v.start_date) OVER (PARTITION BY v.branch_id, v.supplier_id, v.pack_variant_id, v.replaced ORDER BY v.start_date) END AS end_date
FROM v;

-- 3. Guard (BEFORE INSERT). One transaction lock per key (4.4 Part A's lock function: READ COMMITTED only). Codes
--    are raised as a message prefix; the service checks first and maps the prefix, the guard is the backstop.
CREATE FUNCTION inventory_guard_supplier_price() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pack record; supplier_active boolean; next_version integer; today date;
BEGIN
  PERFORM inventory_lock_supplier_ledger('supplier_price:' || NEW.branch_id || ':' || NEW.supplier_id::text || ':' || NEW.pack_variant_id::text);
  NEW.created_role := inventory_actor_role(NEW.created_by, NEW.branch_id);
  IF NEW.created_role NOT IN ('OWNER', 'MANAGER') THEN
    RAISE EXCEPTION 'SUPPLIER_PRICE_OWNER_MANAGER_ONLY: only an Owner or a Manager writes an agreed rate';
  END IF;
  NEW.created_at := clock_timestamp();
  today := (NEW.created_at AT TIME ZONE 'Asia/Karachi')::date;
  SELECT pv.item_id, pv.active AS pack_active, im.branch_id, im.active AS item_active INTO pack
    FROM pack_variant pv JOIN item_master im ON im.id = pv.item_id WHERE pv.id = NEW.pack_variant_id;
  IF pack.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'PACK_VARIANT_NOT_FOUND: the pack must be of an item of the branch';
  END IF;
  NEW.item_id := pack.item_id;
  IF NEW.start_date < today THEN RAISE EXCEPTION 'SUPPLIER_PRICE_DATE_IN_PAST: the start date cannot be before today'; END IF;
  IF NEW.start_date > today + 366 THEN RAISE EXCEPTION 'SUPPLIER_PRICE_DATE_TOO_FAR: the start date is at most a year ahead'; END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_version FROM supplier_price
    WHERE branch_id = NEW.branch_id AND supplier_id = NEW.supplier_id AND pack_variant_id = NEW.pack_variant_id;
  IF NEW.version_no IS DISTINCT FROM next_version THEN
    RAISE EXCEPTION 'SUPPLIER_PRICE_CHANGED: the rate was changed meanwhile (version % now)', next_version - 1;
  END IF;
  IF NEW.rate IS NOT NULL THEN
    SELECT active INTO supplier_active FROM supplier_master WHERE id = NEW.supplier_id;
    IF NOT supplier_active THEN RAISE EXCEPTION 'SUPPLIER_INACTIVE: an inactive supplier gets no new rate'; END IF;
    IF NOT pack.pack_active OR NOT pack.item_active THEN RAISE EXCEPTION 'PACK_INACTIVE: an inactive item or pack gets no new rate'; END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM supplier_price_period p WHERE p.branch_id = NEW.branch_id AND p.supplier_id = NEW.supplier_id
                      AND p.pack_variant_id = NEW.pack_variant_id AND NOT p.replaced AND p.start_date <= NEW.start_date
                      AND (p.end_date IS NULL OR NEW.start_date < p.end_date) AND p.rate IS NOT NULL) THEN
    RAISE EXCEPTION 'SUPPLIER_PRICE_NOT_IN_FORCE: no agreed rate is in force on that date, nothing to stop';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER supplier_price_guard BEFORE INSERT ON supplier_price FOR EACH ROW EXECUTE FUNCTION inventory_guard_supplier_price();

-- 4. Audit (append-only), written by the database itself with every version, in the same transaction; the runtime
--    role has no right on it. before_data = the previous version of the same key (NULL for the first).
CREATE TABLE supplier_price_audit (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  supplier_id uuid NOT NULL REFERENCES supplier_master (id) ON DELETE RESTRICT,
  pack_variant_id uuid NOT NULL REFERENCES pack_variant (id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('PRICE_SET', 'PRICE_CHANGE', 'PRICE_STOP')),
  entity_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  actor_role text NOT NULL,
  before_data jsonb CHECK (before_data IS NULL OR jsonb_typeof(before_data) = 'object'),
  after_data jsonb NOT NULL CHECK (jsonb_typeof(after_data) = 'object'),
  occurred_at timestamptz NOT NULL,
  CONSTRAINT supplier_price_audit_one UNIQUE (entity_id),
  CONSTRAINT supplier_price_audit_before CHECK ((action = 'PRICE_SET') = (before_data IS NULL))
);
CREATE INDEX supplier_price_audit_key_idx ON supplier_price_audit (branch_id, supplier_id, pack_variant_id, occurred_at);
CREATE FUNCTION inventory_write_supplier_price_audit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE before_row jsonb; after_row jsonb := to_jsonb(NEW) - ARRAY['request_key', 'request_hash'];
BEGIN
  SELECT to_jsonb(o) - ARRAY['request_key', 'request_hash'] INTO before_row FROM supplier_price o
  WHERE o.branch_id = NEW.branch_id AND o.supplier_id = NEW.supplier_id AND o.pack_variant_id = NEW.pack_variant_id
    AND o.version_no = NEW.version_no - 1;
  INSERT INTO supplier_price_audit (id, branch_id, supplier_id, pack_variant_id, action, entity_id, actor_id, actor_role, before_data, after_data, occurred_at)
  VALUES (gen_random_uuid(), NEW.branch_id, NEW.supplier_id, NEW.pack_variant_id,
          CASE WHEN before_row IS NULL THEN 'PRICE_SET' WHEN NEW.rate IS NULL THEN 'PRICE_STOP' ELSE 'PRICE_CHANGE' END,
          NEW.id, NEW.created_by, NEW.created_role, before_row, after_row, NEW.created_at);
  RETURN NULL;
END $$;
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION inventory_write_supplier_price_audit() SET search_path = %I, pg_temp', current_schema());
END $$;
REVOKE ALL ON FUNCTION inventory_write_supplier_price_audit() FROM PUBLIC;

CREATE TRIGGER supplier_price_write_audit AFTER INSERT ON supplier_price FOR EACH ROW EXECUTE FUNCTION inventory_write_supplier_price_audit();
CREATE TRIGGER supplier_price_immutable BEFORE UPDATE OR DELETE ON supplier_price FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER supplier_price_no_truncate BEFORE TRUNCATE ON supplier_price FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER supplier_price_audit_immutable BEFORE UPDATE OR DELETE ON supplier_price_audit FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER supplier_price_audit_no_truncate BEFORE TRUNCATE ON supplier_price_audit FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 5. Permissions (contract 6). supplier.price.manage is an Owner-and-Manager-only code (as purchase.return; the
--    column check above repeats it); supplier.price.view is an ordinary on / off code.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'supplier.price.view'), ('MANAGER', 'supplier.price.manage'), ('ACCOUNTANT', 'supplier.price.view')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once any agreed rate exists or a per-user override of the new codes was set.
LOCK TABLE supplier_price, supplier_price_audit, user_permission_override IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM supplier_price) OR EXISTS (SELECT 1 FROM supplier_price_audit)
     OR EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('supplier.price.view', 'supplier.price.manage')) THEN
    RAISE EXCEPTION 'Rollback of slice 4.4 Part B refused: agreed rates or permission overrides exist and are never deleted';
  END IF;
END $$;
-- The seeds and any later grant of the new codes (configuration; 4.4 Part A precedent).
DELETE FROM role_permission WHERE permission_code IN ('supplier.price.view', 'supplier.price.manage');
DROP VIEW supplier_price_period;
DROP TABLE supplier_price;
DROP TABLE supplier_price_audit;
DROP FUNCTION inventory_write_supplier_price_audit();
DROP FUNCTION inventory_guard_supplier_price();
