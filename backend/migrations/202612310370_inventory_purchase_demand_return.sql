-- Up Migration
-- Mahir parity slice 4.3, purchase demand, demand to PO, purchase return;
-- docs/engineering/mahir-4.3-purchase-demand-return-contract.md 4. Owner answers PKQ-140 (Store Keeper writes the
-- demand; Owner or Manager makes the PO or rejects with a reason), PKQ-141 (return from a saved receipt, part of a
-- line, at most received − already returned), PKQ-142 (the supplier balance goes down), PKQ-143 (value = line after
-- its discount share + its tax share; charges not refunded), PKQ-144 (goods leave at the receipt line's landed cost;
-- the average is recalculated), PKQ-145 (returns by Owner and Manager only). Additive: no existing row changes.
-- Changed existing objects: the document counter kinds, the ledger type list and its shape CHECK (one phrase,
-- replaced only when found exactly once), the item cost history sources, a new column and checks on it, and its
-- guard. inventory_validate_stock_movement is NOT changed: a PURCHASE_RETURN never takes a balance below zero.

-- 0. Helper (5.5's wst55_set_values, verbatim, renamed).
CREATE OR REPLACE FUNCTION pg_temp.pdr43_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  def text;
  current_values text[];
  wanted text[];
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c WHERE c.conrelid = p_table AND c.conname = p_constraint;
  IF def IS NULL THEN
    RAISE EXCEPTION 'Constraint % of % not found', p_constraint, p_table;
  END IF;
  SELECT array_agg(replace(r.m[1], '''''', '''') ORDER BY r.ord) INTO current_values
    FROM regexp_matches(def, '''((?:[^'']|'''')*)''', 'g') WITH ORDINALITY AS r(m, ord);
  IF current_values IS NULL OR def IS DISTINCT FROM format('CHECK ((%I = ANY (ARRAY[%s])))', p_column,
       (SELECT string_agg(quote_literal(x.v) || '::text', ', ' ORDER BY x.o) FROM unnest(current_values) WITH ORDINALITY AS x(v, o))) THEN
    RAISE EXCEPTION 'Constraint % of % is not a plain list of values; refused: %', p_constraint, p_table, def;
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_add) AS a(v) WHERE a.v IS NULL OR a.v = ANY (current_values))
     OR EXISTS (SELECT 1 FROM unnest(p_remove) AS d(v) WHERE d.v IS NULL OR NOT (d.v = ANY (current_values))) THEN
    RAISE EXCEPTION 'Constraint % of %: a value to add is already there, or a value to remove is not: %', p_constraint, p_table, def;
  END IF;
  SELECT array_agg(v ORDER BY o) INTO wanted FROM (
    SELECT v, o FROM unnest(current_values) WITH ORDINALITY AS x(v, o) WHERE NOT (v = ANY (p_remove))
    UNION ALL
    SELECT v, 100000 + o FROM unnest(p_add) WITH ORDINALITY AS y(v, o)) z;
  IF wanted IS NULL THEN
    RAISE EXCEPTION 'Constraint % of % would hold no value', p_constraint, p_table;
  END IF;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', p_table, p_constraint);
  EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (%I IN (%s))', p_table, p_constraint, p_column,
    (SELECT string_agg(quote_literal(v), ', ') FROM unnest(wanted) AS v));
END $$;

-- 1. Document numbers: DM-000001 (demand) and RT-000001 (return) per branch. 4.2 wrote a one-value CHECK
--    (PostgreSQL shows it as "doc_kind = 'PURCHASE_BILL'"), so the first widening is done by hand, shape-checked.
DO $$ DECLARE def text := pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'inventory_doc_counter_doc_kind_check'
    AND conrelid = 'inventory_doc_counter'::regclass));
BEGIN
  IF def IS DISTINCT FROM 'CHECK ((doc_kind = ''PURCHASE_BILL''::text))' THEN
    RAISE EXCEPTION 'inventory_doc_counter_doc_kind_check is not the expected shape; merge by hand: %', def;
  END IF;
  ALTER TABLE inventory_doc_counter DROP CONSTRAINT inventory_doc_counter_doc_kind_check,
    ADD CONSTRAINT inventory_doc_counter_doc_kind_check CHECK (doc_kind IN ('PURCHASE_BILL', 'PURCHASE_DEMAND', 'PURCHASE_RETURN'));
END $$;

-- 2. Ledger type PURCHASE_RETURN (−, reason NULL; the reason lives on the return line). Below zero refused by
--    inventory_validate_stock_movement (not in its NOT IN list; ADR-0008 D-04).
SELECT pg_temp.pdr43_set_values('stock_movement', 'stock_movement_movement_type_check', 'movement_type', ARRAY['PURCHASE_RETURN'], ARRAY[]::text[]);
DO $$ DECLARE def text := pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'stock_movement_check' AND conrelid = 'stock_movement'::regclass));
  old_phrase text := '''SALE''::text'; new_phrase text := '''SALE''::text, ''PURCHASE_RETURN''::text';
BEGIN
  IF def IS NULL OR (length(def) - length(replace(def, old_phrase, ''))) / length(old_phrase) <> 1 OR position('PURCHASE_RETURN' IN def) > 0 THEN
    RAISE EXCEPTION 'stock_movement_check is not the expected shape; merge by hand';
  END IF;
  EXECUTE 'ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_check, ADD CONSTRAINT stock_movement_check ' || replace(def, old_phrase, new_phrase);
END $$;

-- 3. Purchase demand (insert-only header). Stamped (no grant): created_role, created_at.
CREATE TABLE purchase_demand (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  demand_number bigint NOT NULL CHECK (demand_number > 0),
  location_id uuid NOT NULL REFERENCES stock_location (id) ON DELETE RESTRICT,
  needed_by date,
  note text CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 500),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_role text NOT NULL,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT purchase_demand_number_unique UNIQUE (branch_id, demand_number),
  CONSTRAINT purchase_demand_request_unique UNIQUE (branch_id, created_by, request_key)
);
CREATE INDEX purchase_demand_list_idx ON purchase_demand (branch_id, created_at DESC, id DESC);

-- The location is a store location of the branch (STORE, or FREEZER under a STORE); the role is the writer's.
CREATE FUNCTION inventory_guard_purchase_demand() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.created_role := inventory_actor_role(NEW.created_by, NEW.branch_id);
  NEW.created_at := clock_timestamp();
  IF NOT EXISTS (SELECT 1 FROM stock_location l LEFT JOIN stock_location p ON p.id = l.parent_id
                 WHERE l.id = NEW.location_id AND l.branch_id = NEW.branch_id
                   AND (l.location_type = 'STORE' OR (l.location_type = 'FREEZER' AND p.location_type = 'STORE'))) THEN
    RAISE EXCEPTION 'Purchase demand: the location must be a store location of the branch';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_demand_guard BEFORE INSERT ON purchase_demand FOR EACH ROW EXECUTE FUNCTION inventory_guard_purchase_demand();
CREATE TRIGGER purchase_demand_immutable BEFORE UPDATE OR DELETE ON purchase_demand FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER purchase_demand_no_truncate BEFORE TRUNCATE ON purchase_demand FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 4. Demand lines (insert-only, only in the demand's creating transaction). Stamped: created_at.
CREATE TABLE purchase_demand_line (
  id uuid PRIMARY KEY,
  purchase_demand_id uuid NOT NULL REFERENCES purchase_demand (id) ON DELETE RESTRICT,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  line_no integer NOT NULL CHECK (line_no BETWEEN 1 AND 100),
  item_id uuid NOT NULL REFERENCES item_master (id) ON DELETE RESTRICT,
  brand_id uuid REFERENCES brand_master (id) ON DELETE RESTRICT,
  pack_variant_id uuid REFERENCES pack_variant (id) ON DELETE RESTRICT,
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0),
  conversion_factor numeric(18,6) NOT NULL CHECK (conversion_factor > 0),
  quantity_base numeric(18,6) NOT NULL,
  note text CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT purchase_demand_line_no_unique UNIQUE (purchase_demand_id, line_no),
  CONSTRAINT purchase_demand_line_item_unique UNIQUE (purchase_demand_id, item_id),
  CONSTRAINT purchase_demand_line_base CHECK (quantity_base > 0 AND quantity_base = round(quantity * conversion_factor, 6)),
  CONSTRAINT purchase_demand_line_pack_brand CHECK ((pack_variant_id IS NULL) = (brand_id IS NULL)),
  CONSTRAINT purchase_demand_line_base_factor CHECK (pack_variant_id IS NOT NULL OR conversion_factor = 1)
);
CREATE INDEX purchase_demand_line_item_idx ON purchase_demand_line (item_id);

CREATE FUNCTION inventory_guard_purchase_demand_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d record; it record; pv record;
BEGIN
  SELECT id, branch_id, xmin INTO d FROM purchase_demand WHERE id = NEW.purchase_demand_id;
  IF d.id IS NULL OR d.xmin <> pg_current_xact_id()::xid THEN
    RAISE EXCEPTION 'Purchase demand lines are written only with their demand';
  END IF;
  IF d.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'Purchase demand line: the branch must be the demand''s'; END IF;
  SELECT branch_id, active INTO it FROM item_master WHERE id = NEW.item_id;
  IF it.branch_id IS DISTINCT FROM NEW.branch_id OR NOT it.active THEN
    RAISE EXCEPTION 'Purchase demand line: the item must be an active item of the branch';
  END IF;
  IF NEW.pack_variant_id IS NOT NULL THEN
    SELECT item_id, brand_id, conversion_factor, active INTO pv FROM pack_variant WHERE id = NEW.pack_variant_id;
    IF pv.item_id IS DISTINCT FROM NEW.item_id OR pv.brand_id IS DISTINCT FROM NEW.brand_id OR NOT pv.active
       OR pv.conversion_factor IS DISTINCT FROM NEW.conversion_factor THEN
      RAISE EXCEPTION 'Purchase demand line: the pack must be an active pack of the item and brand, with its current factor';
    END IF;
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_demand_line_guard BEFORE INSERT ON purchase_demand_line FOR EACH ROW EXECUTE FUNCTION inventory_guard_purchase_demand_line();
CREATE TRIGGER purchase_demand_line_immutable BEFORE UPDATE OR DELETE ON purchase_demand_line FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER purchase_demand_line_no_truncate BEFORE TRUNCATE ON purchase_demand_line FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- A demand has at least one line (at commit).
CREATE FUNCTION inventory_check_purchase_demand_lines() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM purchase_demand_line WHERE purchase_demand_id = NEW.id) THEN
    RAISE EXCEPTION 'Purchase demand % has no line', NEW.demand_number;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER purchase_demand_has_lines AFTER INSERT ON purchase_demand
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_purchase_demand_lines();

-- 5. Cancel, rejection, PO link (insert-only).
CREATE TABLE purchase_demand_cancel (
  purchase_demand_id uuid PRIMARY KEY REFERENCES purchase_demand (id) ON DELETE RESTRICT,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  cancelled_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  cancelled_role text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE purchase_demand_line_rejection (
  id uuid PRIMARY KEY,
  demand_line_id uuid NOT NULL REFERENCES purchase_demand_line (id) ON DELETE RESTRICT,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  rejected_quantity_base numeric(18,6) NOT NULL CHECK (rejected_quantity_base > 0),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  rejected_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  rejected_role text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX purchase_demand_line_rejection_line_idx ON purchase_demand_line_rejection (demand_line_id);

CREATE TABLE purchase_demand_order_link (
  id uuid PRIMARY KEY,
  demand_line_id uuid NOT NULL REFERENCES purchase_demand_line (id) ON DELETE RESTRICT,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  purchase_order_id uuid NOT NULL REFERENCES purchase_order (id) ON DELETE RESTRICT,
  purchase_order_line_id uuid NOT NULL REFERENCES purchase_order_line (id) ON DELETE RESTRICT,
  quantity_base numeric(18,6) NOT NULL CHECK (quantity_base > 0),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT purchase_demand_order_link_unique UNIQUE (demand_line_id, purchase_order_id)
);
CREATE INDEX purchase_demand_order_link_po_idx ON purchase_demand_order_link (purchase_order_id);

-- The one definition of a demand line's progress (D-5): links of CANCELLED purchase orders free their quantity.
CREATE VIEW purchase_demand_line_progress AS
SELECT l.id AS demand_line_id, l.purchase_demand_id, l.branch_id, l.quantity_base,
       COALESCE(o.ordered, 0)::numeric(18,6) AS ordered_base, COALESCE(r.rejected, 0)::numeric(18,6) AS rejected_base,
       greatest(0, l.quantity_base - COALESCE(o.ordered, 0) - COALESCE(r.rejected, 0))::numeric(18,6) AS open_base
FROM purchase_demand_line l
LEFT JOIN LATERAL (SELECT sum(k.quantity_base) AS ordered FROM purchase_demand_order_link k
                   JOIN purchase_order po ON po.id = k.purchase_order_id
                   WHERE k.demand_line_id = l.id AND po.status <> 'CANCELLED') o ON true
LEFT JOIN LATERAL (SELECT sum(x.rejected_quantity_base) AS rejected FROM purchase_demand_line_rejection x
                   WHERE x.demand_line_id = l.id) r ON true;

-- The demand lock (the header has no updatable column, so a transaction advisory lock replaces FOR UPDATE):
-- every cancel, rejection and link of a demand takes it; READ COMMITTED so the next statement sees the last holder.
CREATE FUNCTION inventory_lock_purchase_demand(p_demand_id uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Purchase demands are changed only in READ COMMITTED transactions (now %)', current_setting('transaction_isolation');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('purchase_demand:' || p_demand_id::text, 0));
END $$;

-- Cancel: nothing ordered (on a PO that is not cancelled) and nothing rejected.
CREATE FUNCTION inventory_guard_purchase_demand_cancel() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM inventory_lock_purchase_demand(NEW.purchase_demand_id);
  IF NOT EXISTS (SELECT 1 FROM purchase_demand WHERE id = NEW.purchase_demand_id AND branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'Purchase demand cancel: the branch must be the demand''s';
  END IF;
  IF EXISTS (SELECT 1 FROM purchase_demand_line_progress WHERE purchase_demand_id = NEW.purchase_demand_id AND (ordered_base > 0 OR rejected_base > 0)) THEN
    RAISE EXCEPTION 'DEMAND_NOT_CANCELLABLE: a demand with ordered or rejected lines cannot be cancelled';
  END IF;
  NEW.cancelled_role := inventory_actor_role(NEW.cancelled_by, NEW.branch_id);
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_demand_cancel_guard BEFORE INSERT ON purchase_demand_cancel FOR EACH ROW EXECUTE FUNCTION inventory_guard_purchase_demand_cancel();
CREATE TRIGGER purchase_demand_cancel_immutable BEFORE UPDATE OR DELETE ON purchase_demand_cancel FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER purchase_demand_cancel_no_truncate BEFORE TRUNCATE ON purchase_demand_cancel FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- Rejection (D-6): the demand is not cancelled; the quantity is stamped = the line's whole open remainder (> 0).
CREATE FUNCTION inventory_guard_purchase_demand_rejection() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p record;
BEGIN
  SELECT demand_line_id, purchase_demand_id, branch_id INTO p FROM purchase_demand_line_progress WHERE demand_line_id = NEW.demand_line_id;
  IF p.demand_line_id IS NULL OR p.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'Purchase demand rejection: the line must be a demand line of the branch';
  END IF;
  PERFORM inventory_lock_purchase_demand(p.purchase_demand_id);
  IF EXISTS (SELECT 1 FROM purchase_demand_cancel WHERE purchase_demand_id = p.purchase_demand_id) THEN
    RAISE EXCEPTION 'DEMAND_CANCELLED: the demand was cancelled';
  END IF;
  SELECT open_base INTO NEW.rejected_quantity_base FROM purchase_demand_line_progress WHERE demand_line_id = NEW.demand_line_id;
  IF NEW.rejected_quantity_base <= 0 THEN
    RAISE EXCEPTION 'DEMAND_LINE_NOT_OPEN: nothing of this demand line is open';
  END IF;
  NEW.rejected_role := inventory_actor_role(NEW.rejected_by, NEW.branch_id);
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_demand_rejection_guard BEFORE INSERT ON purchase_demand_line_rejection
FOR EACH ROW EXECUTE FUNCTION inventory_guard_purchase_demand_rejection();
CREATE TRIGGER purchase_demand_rejection_immutable BEFORE UPDATE OR DELETE ON purchase_demand_line_rejection
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER purchase_demand_rejection_no_truncate BEFORE TRUNCATE ON purchase_demand_line_rejection
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- Link (D-4, D-5): only in the PO's creating transaction, to a first-revision line of that PO with the same item,
-- same branch; the demand is not cancelled and the line still has something open.
CREATE FUNCTION inventory_guard_purchase_demand_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p record; po record; pol record;
BEGIN
  SELECT pr.demand_line_id, pr.purchase_demand_id, pr.branch_id, l.item_id INTO p
  FROM purchase_demand_line_progress pr JOIN purchase_demand_line l ON l.id = pr.demand_line_id WHERE pr.demand_line_id = NEW.demand_line_id;
  SELECT id, branch_id, xmin INTO po FROM purchase_order WHERE id = NEW.purchase_order_id;
  SELECT purchase_order_id, revision, item_id INTO pol FROM purchase_order_line WHERE id = NEW.purchase_order_line_id;
  IF p.demand_line_id IS NULL OR po.id IS NULL OR p.branch_id IS DISTINCT FROM NEW.branch_id OR po.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'Purchase demand link: demand line and purchase order must be of the branch';
  END IF;
  IF po.xmin <> pg_current_xact_id()::xid THEN
    RAISE EXCEPTION 'Purchase demand link: links are written only with their purchase order';
  END IF;
  IF pol.purchase_order_id IS DISTINCT FROM NEW.purchase_order_id OR pol.revision <> 1 OR pol.item_id IS DISTINCT FROM p.item_id THEN
    RAISE EXCEPTION 'DEMAND_LINE_ITEM_MISMATCH: the purchase order line must be a first-revision line of the order with the demand line''s item';
  END IF;
  PERFORM inventory_lock_purchase_demand(p.purchase_demand_id);
  IF EXISTS (SELECT 1 FROM purchase_demand_cancel WHERE purchase_demand_id = p.purchase_demand_id) THEN
    RAISE EXCEPTION 'DEMAND_CANCELLED: the demand was cancelled';
  END IF;
  IF (SELECT open_base FROM purchase_demand_line_progress WHERE demand_line_id = NEW.demand_line_id) <= 0 THEN
    RAISE EXCEPTION 'DEMAND_LINE_NOT_OPEN: nothing of this demand line is open';
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_demand_link_guard BEFORE INSERT ON purchase_demand_order_link FOR EACH ROW EXECUTE FUNCTION inventory_guard_purchase_demand_link();
CREATE TRIGGER purchase_demand_link_immutable BEFORE UPDATE OR DELETE ON purchase_demand_order_link FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER purchase_demand_link_no_truncate BEFORE TRUNCATE ON purchase_demand_order_link FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 6. Purchase return (immutable header). Stamped (no grant): created_role (Owner or Manager only, PKQ-145),
--    return_date (today's business date, Asia/Karachi; O-5), created_at.
CREATE TABLE purchase_return (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  return_number bigint NOT NULL CHECK (return_number > 0),
  goods_receipt_id uuid NOT NULL REFERENCES goods_receipt (id) ON DELETE RESTRICT,
  purchase_bill_id uuid NOT NULL REFERENCES purchase_bill (id) ON DELETE RESTRICT,
  supplier_id uuid NOT NULL REFERENCES supplier_master (id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES stock_location (id) ON DELETE RESTRICT,
  return_date date NOT NULL,
  goods_amount numeric(18,2) NOT NULL CHECK (goods_amount >= 0),
  discount_amount numeric(18,2) NOT NULL CHECK (discount_amount >= 0),
  tax_amount numeric(18,2) NOT NULL CHECK (tax_amount >= 0),
  return_value numeric(18,2) NOT NULL,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_role text NOT NULL CONSTRAINT purchase_return_role_owner_manager CHECK (created_role IN ('OWNER', 'MANAGER')),
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT purchase_return_number_unique UNIQUE (branch_id, return_number),
  CONSTRAINT purchase_return_request_unique UNIQUE (branch_id, created_by, request_key),
  CONSTRAINT purchase_return_value CHECK (return_value >= 0 AND return_value = goods_amount - discount_amount + tax_amount)
);
CREATE INDEX purchase_return_list_idx ON purchase_return (branch_id, return_date DESC, created_at DESC, id DESC);
CREATE INDEX purchase_return_supplier_idx ON purchase_return (branch_id, supplier_id);
CREATE INDEX purchase_return_bill_idx ON purchase_return (purchase_bill_id);

CREATE FUNCTION inventory_guard_purchase_return() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  SELECT gr.supplier_id, gr.location_id, gr.receipt_date, sl.branch_id, b.id AS bill_id INTO r
  FROM goods_receipt gr JOIN stock_location sl ON sl.id = gr.location_id
  LEFT JOIN purchase_bill b ON b.goods_receipt_id = gr.id
  WHERE gr.id = NEW.goods_receipt_id;
  IF r.branch_id IS NULL OR r.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'Purchase return: the receipt must be of the branch';
  END IF;
  IF r.bill_id IS DISTINCT FROM NEW.purchase_bill_id THEN
    RAISE EXCEPTION 'Purchase return: the bill must be the receipt''s bill';
  END IF;
  IF NEW.supplier_id IS DISTINCT FROM r.supplier_id OR NEW.location_id IS DISTINCT FROM r.location_id THEN
    RAISE EXCEPTION 'Purchase return: supplier and location must be the receipt''s';
  END IF;
  NEW.created_role := inventory_actor_role(NEW.created_by, NEW.branch_id);
  IF NEW.created_role NOT IN ('OWNER', 'MANAGER') THEN
    RAISE EXCEPTION 'PURCHASE_RETURN_OWNER_MANAGER_ONLY: only an Owner or Manager returns goods to a supplier (PKQ-145)';
  END IF;
  NEW.return_date := (now() AT TIME ZONE 'Asia/Karachi')::date;
  IF NEW.return_date < r.receipt_date THEN
    RAISE EXCEPTION 'Purchase return: the return date cannot be before the receipt date';
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_return_guard BEFORE INSERT ON purchase_return FOR EACH ROW EXECUTE FUNCTION inventory_guard_purchase_return();
CREATE TRIGGER purchase_return_immutable BEFORE UPDATE OR DELETE ON purchase_return FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER purchase_return_no_truncate BEFORE TRUNCATE ON purchase_return FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 7. Return lines (immutable). Stamped: base_quantity, created_at.
CREATE TABLE purchase_return_line (
  id uuid PRIMARY KEY,
  purchase_return_id uuid NOT NULL REFERENCES purchase_return (id) ON DELETE RESTRICT,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  line_no integer NOT NULL CHECK (line_no BETWEEN 1 AND 100),
  goods_receipt_line_id uuid NOT NULL REFERENCES goods_receipt_line (id) ON DELETE RESTRICT,
  item_id uuid NOT NULL REFERENCES item_master (id) ON DELETE RESTRICT,
  pack_quantity numeric(18,6) NOT NULL CHECK (pack_quantity > 0),
  base_quantity numeric(18,6) NOT NULL CHECK (base_quantity > 0),
  goods_amount numeric(18,2) NOT NULL CHECK (goods_amount >= 0),
  discount_amount numeric(18,2) NOT NULL CHECK (discount_amount >= 0),
  tax_amount numeric(18,2) NOT NULL CHECK (tax_amount >= 0),
  return_value numeric(18,2) NOT NULL,
  cost_value numeric(18,6) NOT NULL CHECK (cost_value > 0),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  stock_movement_id uuid NOT NULL UNIQUE REFERENCES stock_movement (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT purchase_return_line_no_unique UNIQUE (purchase_return_id, line_no),
  CONSTRAINT purchase_return_line_receipt_line_unique UNIQUE (purchase_return_id, goods_receipt_line_id),
  CONSTRAINT purchase_return_line_value CHECK (return_value >= 0 AND return_value = goods_amount - discount_amount + tax_amount)
);
CREATE INDEX purchase_return_line_receipt_line_idx ON purchase_return_line (goods_receipt_line_id);

-- The receipt line is of the header's receipt; base = round(packs × the receipt line's factor, 6); what is returned
-- of the line (this one included) is at most what was received (packs and base), and its money and cost at most the bill line's
-- figures (goods: the line amount in rupees and paisa), all of them exactly once the line is fully returned; the
-- movement is this line's own PURCHASE_RETURN. A transaction lock per receipt line makes the sums exact.
CREATE FUNCTION inventory_guard_purchase_return_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h record; gl record; bl record; s record; mv record;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Purchase returns are written only in READ COMMITTED transactions (now %)', current_setting('transaction_isolation');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('purchase_return:' || NEW.goods_receipt_line_id::text, 0));
  SELECT branch_id, goods_receipt_id, purchase_bill_id, location_id INTO h FROM purchase_return WHERE id = NEW.purchase_return_id;
  IF h.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'Purchase return line: the branch must be the return''s'; END IF;
  SELECT goods_receipt_id, item_id, conversion_factor, pack_quantity, base_quantity INTO gl FROM goods_receipt_line WHERE id = NEW.goods_receipt_line_id;
  IF gl.goods_receipt_id IS DISTINCT FROM h.goods_receipt_id OR gl.item_id IS DISTINCT FROM NEW.item_id THEN
    RAISE EXCEPTION 'Purchase return line: the receipt line must be of the return''s receipt, with its item';
  END IF;
  NEW.base_quantity := round(NEW.pack_quantity * gl.conversion_factor, 6);
  SELECT round(line_amount, 2) AS goods, discount_share, tax_share, landed_amount INTO bl
  FROM purchase_bill_line WHERE goods_receipt_line_id = NEW.goods_receipt_line_id AND purchase_bill_id = h.purchase_bill_id;
  IF bl.goods IS NULL THEN RAISE EXCEPTION 'Purchase return line: the receipt line has no bill line'; END IF;
  SELECT COALESCE(sum(base_quantity), 0) + NEW.base_quantity AS base, COALESCE(sum(pack_quantity), 0) + NEW.pack_quantity AS packs,
         COALESCE(sum(goods_amount), 0) + NEW.goods_amount AS goods,
         COALESCE(sum(discount_amount), 0) + NEW.discount_amount AS discount, COALESCE(sum(tax_amount), 0) + NEW.tax_amount AS tax,
         COALESCE(sum(cost_value), 0) + NEW.cost_value AS cost
  INTO s FROM purchase_return_line WHERE goods_receipt_line_id = NEW.goods_receipt_line_id;
  IF s.base > gl.base_quantity OR s.packs > gl.pack_quantity THEN
    RAISE EXCEPTION 'PURCHASE_RETURN_OVER_RECEIVED: more would be returned than was received on this line';
  END IF;
  IF s.goods > bl.goods OR s.discount > bl.discount_share OR s.tax > bl.tax_share OR s.cost > bl.landed_amount
     OR ((s.base = gl.base_quantity OR s.packs = gl.pack_quantity) AND (s.goods <> bl.goods OR s.discount <> bl.discount_share OR s.tax <> bl.tax_share
                                         OR s.cost <> bl.landed_amount)) THEN
    RAISE EXCEPTION 'Purchase return line: the returned money and cost must stay within the bill line and equal it once fully returned';
  END IF;
  SELECT movement_type, item_id, location_id, quantity_delta INTO mv FROM stock_movement WHERE id = NEW.stock_movement_id;
  IF mv.movement_type IS DISTINCT FROM 'PURCHASE_RETURN' OR mv.item_id IS DISTINCT FROM NEW.item_id
     OR mv.location_id IS DISTINCT FROM h.location_id OR mv.quantity_delta <> -NEW.base_quantity THEN
    RAISE EXCEPTION 'Purchase return line: the movement must be its own PURCHASE_RETURN (item, receipt location, quantity)';
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_return_line_guard BEFORE INSERT ON purchase_return_line FOR EACH ROW EXECUTE FUNCTION inventory_guard_purchase_return_line();
CREATE TRIGGER purchase_return_line_immutable BEFORE UPDATE OR DELETE ON purchase_return_line FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER purchase_return_line_no_truncate BEFORE TRUNCATE ON purchase_return_line FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 8. Item cost history: the return path (B-3). Source PURCHASE_RETURN names its return line; quantity and value
--    are negative (goods leave at the receipt line's landed cost).
SELECT pg_temp.pdr43_set_values('item_cost_history', 'item_cost_history_source_check', 'source', ARRAY['PURCHASE_RETURN'], ARRAY[]::text[]);
ALTER TABLE item_cost_history ADD COLUMN purchase_return_line_id uuid UNIQUE REFERENCES purchase_return_line (id) ON DELETE RESTRICT,
  ADD CONSTRAINT item_cost_history_return_line CHECK ((source = 'PURCHASE_RETURN') = (purchase_return_line_id IS NOT NULL)),
  ADD CONSTRAINT item_cost_history_return_out CHECK (source <> 'PURCHASE_RETURN' OR (quantity < 0 AND line_value < 0));
CREATE OR REPLACE FUNCTION inventory_guard_item_cost_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.source = 'RECEIPT' AND NOT EXISTS (
    SELECT 1 FROM goods_receipt_line l
    WHERE l.id = NEW.goods_receipt_line_id AND l.item_id = NEW.item_id AND l.purchase_record_id IS NOT DISTINCT FROM NEW.purchase_record_id
  ) THEN
    RAISE EXCEPTION 'A RECEIPT cost row must match its receipt line (item and purchase record)';
  END IF;
  IF NEW.source = 'PURCHASE_RETURN' AND NOT EXISTS (
    SELECT 1 FROM purchase_return_line l
    WHERE l.id = NEW.purchase_return_line_id AND l.item_id = NEW.item_id AND NEW.quantity = -l.base_quantity AND NEW.line_value = -l.cost_value
  ) THEN
    RAISE EXCEPTION 'A PURCHASE_RETURN cost row must match its return line (item, quantity and cost)';
  END IF;
  RETURN NEW;
END $$;

-- 9. Deferred checks (at commit).
-- 9a. A return has lines adding up to its amounts, and each line its cost history row.
CREATE FUNCTION inventory_check_purchase_return_lines() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s record;
BEGIN
  SELECT count(*) AS n, COALESCE(sum(goods_amount), 0) AS goods, COALESCE(sum(discount_amount), 0) AS discount,
         COALESCE(sum(tax_amount), 0) AS tax, COALESCE(sum(return_value), 0) AS value,
         count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM item_cost_history ich WHERE ich.purchase_return_line_id = l.id)) AS uncosted
  INTO s FROM purchase_return_line l WHERE l.purchase_return_id = NEW.id;
  IF s.n = 0 OR s.goods <> NEW.goods_amount OR s.discount <> NEW.discount_amount OR s.tax <> NEW.tax_amount OR s.value <> NEW.return_value THEN
    RAISE EXCEPTION 'Purchase return %: it needs lines that add up to its amounts', NEW.return_number;
  END IF;
  IF s.uncosted > 0 THEN
    RAISE EXCEPTION 'Purchase return %: every line needs its item cost row', NEW.return_number;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER purchase_return_lines_complete AFTER INSERT ON purchase_return
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_purchase_return_lines();

-- 9b. Every PURCHASE_RETURN movement belongs to a return line.
CREATE FUNCTION inventory_check_purchase_return_movement_linked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM purchase_return_line WHERE stock_movement_id = NEW.id) THEN
    RAISE EXCEPTION 'PURCHASE_RETURN movement % is not linked to a purchase return line', NEW.id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER stock_movement_purchase_return_linked AFTER INSERT ON stock_movement DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW.movement_type = 'PURCHASE_RETURN') EXECUTE FUNCTION inventory_check_purchase_return_movement_linked();

-- 10. Audit (append-only). Stamped: actor_role, occurred_at.
CREATE TABLE purchase_demand_audit (
  id uuid PRIMARY KEY,
  purchase_demand_id uuid NOT NULL REFERENCES purchase_demand (id) ON DELETE RESTRICT,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  actor_role text NOT NULL,
  action text NOT NULL CHECK (action IN ('CREATE', 'CANCEL', 'REJECT')),
  demand_line_id uuid REFERENCES purchase_demand_line (id) ON DELETE RESTRICT,
  after_data jsonb NOT NULL CHECK (jsonb_typeof(after_data) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT purchase_demand_audit_line CHECK ((action = 'REJECT') = (demand_line_id IS NOT NULL))
);
CREATE INDEX purchase_demand_audit_demand_idx ON purchase_demand_audit (purchase_demand_id, occurred_at);
CREATE TABLE purchase_return_audit (
  id uuid PRIMARY KEY,
  purchase_return_id uuid NOT NULL REFERENCES purchase_return (id) ON DELETE RESTRICT,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  actor_role text NOT NULL CHECK (actor_role IN ('OWNER', 'MANAGER')),
  action text NOT NULL CHECK (action = 'CREATE'),
  after_data jsonb NOT NULL CHECK (jsonb_typeof(after_data) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT purchase_return_audit_one UNIQUE (purchase_return_id)
);
CREATE FUNCTION inventory_stamp_purchase_43_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.actor_role := inventory_actor_role(NEW.actor_id, NEW.branch_id);
  NEW.occurred_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_demand_audit_stamp BEFORE INSERT ON purchase_demand_audit FOR EACH ROW EXECUTE FUNCTION inventory_stamp_purchase_43_audit();
CREATE TRIGGER purchase_demand_audit_immutable BEFORE UPDATE OR DELETE ON purchase_demand_audit FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER purchase_demand_audit_no_truncate BEFORE TRUNCATE ON purchase_demand_audit FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER purchase_return_audit_stamp BEFORE INSERT ON purchase_return_audit FOR EACH ROW EXECUTE FUNCTION inventory_stamp_purchase_43_audit();
CREATE TRIGGER purchase_return_audit_immutable BEFORE UPDATE OR DELETE ON purchase_return_audit FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER purchase_return_audit_no_truncate BEFORE TRUNCATE ON purchase_return_audit FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 11. Permissions (PKQ-140, PKQ-145; ADR-0015: the Owner has every code). Store Keeper and Manager write demands;
--     purchase.return is seeded to the Manager only and is never effective for another role (permissions.ts O-14).
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'purchase.demand.view'), ('MANAGER', 'purchase.demand.create'), ('MANAGER', 'purchase.return'),
  ('STORE_KEEPER', 'purchase.demand.view'), ('STORE_KEEPER', 'purchase.demand.create')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
CREATE OR REPLACE FUNCTION pg_temp.pdr43_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  def text;
  current_values text[];
  wanted text[];
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c WHERE c.conrelid = p_table AND c.conname = p_constraint;
  IF def IS NULL THEN
    RAISE EXCEPTION 'Constraint % of % not found', p_constraint, p_table;
  END IF;
  SELECT array_agg(replace(r.m[1], '''''', '''') ORDER BY r.ord) INTO current_values
    FROM regexp_matches(def, '''((?:[^'']|'''')*)''', 'g') WITH ORDINALITY AS r(m, ord);
  IF current_values IS NULL OR def IS DISTINCT FROM format('CHECK ((%I = ANY (ARRAY[%s])))', p_column,
       (SELECT string_agg(quote_literal(x.v) || '::text', ', ' ORDER BY x.o) FROM unnest(current_values) WITH ORDINALITY AS x(v, o))) THEN
    RAISE EXCEPTION 'Constraint % of % is not a plain list of values; refused: %', p_constraint, p_table, def;
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_add) AS a(v) WHERE a.v IS NULL OR a.v = ANY (current_values))
     OR EXISTS (SELECT 1 FROM unnest(p_remove) AS d(v) WHERE d.v IS NULL OR NOT (d.v = ANY (current_values))) THEN
    RAISE EXCEPTION 'Constraint % of %: a value to add is already there, or a value to remove is not: %', p_constraint, p_table, def;
  END IF;
  SELECT array_agg(v ORDER BY o) INTO wanted FROM (
    SELECT v, o FROM unnest(current_values) WITH ORDINALITY AS x(v, o) WHERE NOT (v = ANY (p_remove))
    UNION ALL
    SELECT v, 100000 + o FROM unnest(p_add) WITH ORDINALITY AS y(v, o)) z;
  IF wanted IS NULL THEN
    RAISE EXCEPTION 'Constraint % of % would hold no value', p_constraint, p_table;
  END IF;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', p_table, p_constraint);
  EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (%I IN (%s))', p_table, p_constraint, p_column,
    (SELECT string_agg(quote_literal(v), ', ') FROM unnest(wanted) AS v));
END $$;
-- Refuses (and changes nothing) once any 4.3 history exists: a demand (with its lines, cancels, rejections, links),
-- a return, a PURCHASE_RETURN movement or cost row, a DM / RT number given out, or a per-user override of the three
-- codes. Otherwise removes, in reverse order, every object and value 4.3 added and restores the changed ones.
LOCK TABLE purchase_demand, purchase_demand_line, purchase_demand_cancel, purchase_demand_line_rejection, purchase_demand_order_link,
  purchase_demand_audit, purchase_return, purchase_return_line, purchase_return_audit, stock_movement, item_cost_history,
  inventory_doc_counter, user_permission_override IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM purchase_demand) OR EXISTS (SELECT 1 FROM purchase_return)
     OR EXISTS (SELECT 1 FROM stock_movement WHERE movement_type = 'PURCHASE_RETURN')
     OR EXISTS (SELECT 1 FROM item_cost_history WHERE source = 'PURCHASE_RETURN')
     OR EXISTS (SELECT 1 FROM inventory_doc_counter WHERE doc_kind IN ('PURCHASE_DEMAND', 'PURCHASE_RETURN'))
     OR EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('purchase.demand.view', 'purchase.demand.create', 'purchase.return')) THEN
    RAISE EXCEPTION 'Rollback of slice 4.3 refused: purchase demands, returns, their numbers or permission overrides exist and are never deleted';
  END IF;
END $$;
-- The seeds, and any later grant of the three codes to a role (configuration; 5.5 precedent).
DELETE FROM role_permission WHERE permission_code IN ('purchase.demand.view', 'purchase.demand.create', 'purchase.return');
DROP TRIGGER stock_movement_purchase_return_linked ON stock_movement;
DROP FUNCTION inventory_check_purchase_return_movement_linked();
CREATE OR REPLACE FUNCTION inventory_guard_item_cost_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.source = 'RECEIPT' AND NOT EXISTS (
    SELECT 1 FROM goods_receipt_line l
    WHERE l.id = NEW.goods_receipt_line_id AND l.item_id = NEW.item_id AND l.purchase_record_id IS NOT DISTINCT FROM NEW.purchase_record_id
  ) THEN
    RAISE EXCEPTION 'A RECEIPT cost row must match its receipt line (item and purchase record)';
  END IF;
  RETURN NEW;
END $$;
ALTER TABLE item_cost_history DROP CONSTRAINT item_cost_history_return_out, DROP CONSTRAINT item_cost_history_return_line,
  DROP COLUMN purchase_return_line_id;
SELECT pg_temp.pdr43_set_values('item_cost_history', 'item_cost_history_source_check', 'source', ARRAY[]::text[], ARRAY['PURCHASE_RETURN']);
DROP TABLE purchase_return_audit;
DROP TABLE purchase_demand_audit;
DROP FUNCTION inventory_stamp_purchase_43_audit();
DROP TABLE purchase_return_line;
DROP FUNCTION inventory_guard_purchase_return_line();
DROP TABLE purchase_return;
DROP FUNCTION inventory_check_purchase_return_lines();
DROP FUNCTION inventory_guard_purchase_return();
DROP VIEW purchase_demand_line_progress;
DROP TABLE purchase_demand_order_link;
DROP FUNCTION inventory_guard_purchase_demand_link();
DROP TABLE purchase_demand_line_rejection;
DROP FUNCTION inventory_guard_purchase_demand_rejection();
DROP TABLE purchase_demand_cancel;
DROP FUNCTION inventory_guard_purchase_demand_cancel();
DROP FUNCTION inventory_lock_purchase_demand(uuid);
DROP TRIGGER purchase_demand_has_lines ON purchase_demand;
DROP FUNCTION inventory_check_purchase_demand_lines();
DROP TABLE purchase_demand_line;
DROP FUNCTION inventory_guard_purchase_demand_line();
DROP TABLE purchase_demand;
DROP FUNCTION inventory_guard_purchase_demand();
DO $$ DECLARE def text := pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'stock_movement_check' AND conrelid = 'stock_movement'::regclass));
  old_phrase text := '''SALE''::text, ''PURCHASE_RETURN''::text'; new_phrase text := '''SALE''::text';
BEGIN
  IF def IS NULL OR (length(def) - length(replace(def, old_phrase, ''))) / length(old_phrase) <> 1 THEN
    RAISE EXCEPTION 'stock_movement_check is not the expected shape; merge by hand';
  END IF;
  EXECUTE 'ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_check, ADD CONSTRAINT stock_movement_check ' || replace(def, old_phrase, new_phrase);
END $$;
SELECT pg_temp.pdr43_set_values('stock_movement', 'stock_movement_movement_type_check', 'movement_type', ARRAY[]::text[], ARRAY['PURCHASE_RETURN']);
ALTER TABLE inventory_doc_counter DROP CONSTRAINT inventory_doc_counter_doc_kind_check,
  ADD CONSTRAINT inventory_doc_counter_doc_kind_check CHECK (doc_kind IN ('PURCHASE_BILL'));
