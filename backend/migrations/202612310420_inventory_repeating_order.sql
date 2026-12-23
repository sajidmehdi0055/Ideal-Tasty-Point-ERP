-- Up Migration
-- Mahir parity slice 4.4 Part C, repeating order ("kacha order"): docs/engineering/mahir-4.4c-repeating-order-contract.md.
-- Owner answer PKQ-161: a saved order per supplier with weekdays makes a DRAFT purchase order on those days; nothing
-- goes to the supplier by itself; whoever creates POs today confirms (existing po.manage). Business day = Asia/Karachi
-- calendar day (PKQ-164). Design: docs/design/mahir-4.4/Repeat.dc.html.
-- Additive: no existing row, table or constraint is changed; no permission code is added (Phase 7 owns permissions).
-- Everything is insert-only: an edit or a stop is a new version; a draft is decided once (confirm or skip).
-- All writers of one order take the same transaction lock ('repeat_order:<id>', Part A's lock function, READ COMMITTED).

-- 1. Repeating order (identity only). One order that is not stopped per branch + supplier (guard, supplier lock).
CREATE TABLE repeat_order (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  supplier_id uuid NOT NULL REFERENCES supplier_master (id) ON DELETE RESTRICT,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX repeat_order_supplier_idx ON repeat_order (branch_id, supplier_id);

-- 2. Versions. days_mask: bit (isodow - 1), Pir = 1 ... Itwar = 64; 0 only for a stop. A stop is final (DEFAULT D-5).
--    Stamped by the guard (no grant): created_role, created_at. version_no is sent (expected + 1), checked under lock.
CREATE TABLE repeat_order_version (
  id uuid PRIMARY KEY,
  repeat_order_id uuid NOT NULL REFERENCES repeat_order (id) ON DELETE RESTRICT,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  version_no integer NOT NULL CHECK (version_no > 0),
  stopped boolean NOT NULL DEFAULT false,
  days_mask smallint NOT NULL CHECK (days_mask BETWEEN 0 AND 127),
  reason text CHECK (reason IS NULL OR (char_length(reason) BETWEEN 1 AND 500 AND reason ~ '\S')),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_role text NOT NULL,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT repeat_order_version_unique UNIQUE (repeat_order_id, version_no),
  CONSTRAINT repeat_order_version_request_unique UNIQUE (branch_id, created_by, request_key),
  CONSTRAINT repeat_order_version_days CHECK (stopped = (days_mask = 0)),
  CONSTRAINT repeat_order_version_first_not_stop CHECK (NOT stopped OR version_no > 1),
  CONSTRAINT repeat_order_version_reason_on_stop CHECK (stopped OR reason IS NULL)
);

-- 3. Lines of a version (only in the version's own transaction). Stamped (no grant): item_id, brand_id, created_at.
CREATE TABLE repeat_order_line (
  id uuid PRIMARY KEY,
  version_id uuid NOT NULL REFERENCES repeat_order_version (id) ON DELETE RESTRICT,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  line_no integer NOT NULL CHECK (line_no BETWEEN 1 AND 100),
  item_id uuid NOT NULL REFERENCES item_master (id) ON DELETE RESTRICT,
  brand_id uuid NOT NULL REFERENCES brand_master (id) ON DELETE RESTRICT,
  pack_variant_id uuid NOT NULL REFERENCES pack_variant (id) ON DELETE RESTRICT,
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0),
  rate numeric(18,6) CHECK (rate IS NULL OR rate > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT repeat_order_line_no_unique UNIQUE (version_id, line_no),
  CONSTRAINT repeat_order_line_pack_unique UNIQUE (version_id, pack_variant_id)
);

-- 4. The newest version of each order (one source for "current").
CREATE VIEW repeat_order_current AS
SELECT DISTINCT ON (o.id) o.id AS repeat_order_id, o.branch_id, o.supplier_id, o.created_by, o.created_at,
       v.id AS version_id, v.version_no, v.stopped, v.days_mask, v.reason, v.created_by AS changed_by, v.created_role AS changed_role,
       v.created_at AS changed_at
FROM repeat_order o JOIN repeat_order_version v ON v.repeat_order_id = o.id
ORDER BY o.id, v.version_no DESC;

-- 5. Why order X makes no draft on day D (NULL = a draft can be made). Single source for the guard, the maker and the API.
CREATE FUNCTION inventory_repeat_order_block(p_order uuid, p_date date) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE c record;
BEGIN
  SELECT * INTO c FROM repeat_order_current WHERE repeat_order_id = p_order;
  IF c.repeat_order_id IS NULL THEN RETURN 'NOT_FOUND'; END IF;
  IF c.stopped THEN RETURN 'STOPPED'; END IF;
  IF c.days_mask & (1 << (extract(isodow FROM p_date)::int - 1)) = 0 THEN RETURN 'NOT_DUE'; END IF;
  IF NOT (SELECT active FROM supplier_master WHERE id = c.supplier_id) THEN RETURN 'SUPPLIER_INACTIVE'; END IF;
  IF NOT EXISTS (SELECT 1 FROM repeat_order_line l JOIN item_master im ON im.id = l.item_id JOIN pack_variant pv ON pv.id = l.pack_variant_id
                 WHERE l.version_id = c.version_id AND im.active AND pv.active) THEN
    RETURN 'NO_ACTIVE_LINE';
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION inventory_guard_repeat_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM inventory_lock_supplier_ledger('repeat_order_supplier:' || NEW.branch_id || ':' || NEW.supplier_id::text);
  PERFORM inventory_actor_role(NEW.created_by, NEW.branch_id);
  NEW.created_at := clock_timestamp();
  IF NOT EXISTS (SELECT 1 FROM supplier_master WHERE id = NEW.supplier_id) THEN
    RAISE EXCEPTION 'SUPPLIER_NOT_FOUND: unknown supplier';
  END IF;
  IF NOT (SELECT active FROM supplier_master WHERE id = NEW.supplier_id) THEN
    RAISE EXCEPTION 'SUPPLIER_INACTIVE: an inactive supplier gets no repeating order';
  END IF;
  IF EXISTS (SELECT 1 FROM repeat_order_current c WHERE c.branch_id = NEW.branch_id AND c.supplier_id = NEW.supplier_id AND NOT c.stopped) THEN
    RAISE EXCEPTION 'REPEAT_ORDER_EXISTS: this supplier already has a repeating order';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER repeat_order_guard BEFORE INSERT ON repeat_order FOR EACH ROW EXECUTE FUNCTION inventory_guard_repeat_order();

CREATE FUNCTION inventory_guard_repeat_order_version() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o record; prev record;
BEGIN
  PERFORM inventory_lock_supplier_ledger('repeat_order:' || NEW.repeat_order_id::text);
  SELECT id, branch_id, supplier_id INTO o FROM repeat_order WHERE id = NEW.repeat_order_id;
  IF o.id IS NULL OR o.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'REPEAT_ORDER_NOT_FOUND: the repeating order must be of the branch';
  END IF;
  NEW.created_role := inventory_actor_role(NEW.created_by, NEW.branch_id);
  NEW.created_at := clock_timestamp();
  SELECT version_no, stopped INTO prev FROM repeat_order_current WHERE repeat_order_id = NEW.repeat_order_id;
  IF prev.stopped THEN RAISE EXCEPTION 'REPEAT_ORDER_STOPPED: a stopped repeating order is not changed'; END IF;
  IF NEW.version_no IS DISTINCT FROM COALESCE(prev.version_no, 0) + 1 THEN
    RAISE EXCEPTION 'REPEAT_ORDER_CHANGED: the repeating order was changed meanwhile (version % now)', COALESCE(prev.version_no, 0);
  END IF;
  IF NOT NEW.stopped AND NOT (SELECT active FROM supplier_master WHERE id = o.supplier_id) THEN
    RAISE EXCEPTION 'SUPPLIER_INACTIVE: an inactive supplier''s repeating order can only be stopped';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER repeat_order_version_guard BEFORE INSERT ON repeat_order_version FOR EACH ROW EXECUTE FUNCTION inventory_guard_repeat_order_version();

CREATE FUNCTION inventory_guard_repeat_order_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v record; pv record;
BEGIN
  SELECT id, branch_id, stopped, xmin INTO v FROM repeat_order_version WHERE id = NEW.version_id;
  IF v.id IS NULL OR v.xmin <> pg_current_xact_id()::xid THEN
    RAISE EXCEPTION 'Repeating order lines are written only with their version';
  END IF;
  IF v.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'Repeating order line: the branch must be the version''s'; END IF;
  IF v.stopped THEN RAISE EXCEPTION 'Repeating order line: a stop has no lines'; END IF;
  SELECT p.item_id, p.brand_id, p.active AS pack_active, im.branch_id, im.active AS item_active INTO pv
    FROM pack_variant p JOIN item_master im ON im.id = p.item_id WHERE p.id = NEW.pack_variant_id;
  IF pv.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'PACK_VARIANT_NOT_FOUND: the pack must be of an item of the branch';
  END IF;
  IF NOT pv.pack_active OR NOT pv.item_active THEN RAISE EXCEPTION 'PACK_INACTIVE: an inactive item or pack is not put on a repeating order'; END IF;
  NEW.item_id := pv.item_id;
  NEW.brand_id := pv.brand_id;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER repeat_order_line_guard BEFORE INSERT ON repeat_order_line FOR EACH ROW EXECUTE FUNCTION inventory_guard_repeat_order_line();

-- At commit: an order has its first version; a version that is not a stop has at least one line.
CREATE FUNCTION inventory_check_repeat_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM repeat_order_version WHERE repeat_order_id = NEW.id AND version_no = 1) THEN
    RAISE EXCEPTION 'Repeating order % has no version', NEW.id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER repeat_order_has_version AFTER INSERT ON repeat_order
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_repeat_order();
CREATE FUNCTION inventory_check_repeat_order_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT NEW.stopped AND NOT EXISTS (SELECT 1 FROM repeat_order_line WHERE version_id = NEW.id) THEN
    RAISE EXCEPTION 'Repeating order version % has no line', NEW.id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER repeat_order_version_has_lines AFTER INSERT ON repeat_order_version
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_repeat_order_version();

-- 6. Draft ("kacha order"): exactly one per order and business day (unique key). Stamped (no grant): version_id
--    (current version), business_date (Asia/Karachi today), created_at. No back-fill: only today's draft is made.
CREATE TABLE repeat_order_draft (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  repeat_order_id uuid NOT NULL REFERENCES repeat_order (id) ON DELETE RESTRICT,
  version_id uuid NOT NULL REFERENCES repeat_order_version (id) ON DELETE RESTRICT,
  business_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT repeat_order_draft_one_a_day UNIQUE (repeat_order_id, business_date)
);
CREATE INDEX repeat_order_draft_day_idx ON repeat_order_draft (branch_id, business_date);

CREATE FUNCTION inventory_guard_repeat_order_draft() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o record; why text;
BEGIN
  PERFORM inventory_lock_supplier_ledger('repeat_order:' || NEW.repeat_order_id::text);
  SELECT c.branch_id, c.version_id INTO o FROM repeat_order_current c WHERE c.repeat_order_id = NEW.repeat_order_id;
  IF o.branch_id IS NULL OR o.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'REPEAT_ORDER_NOT_FOUND: the repeating order must be of the branch';
  END IF;
  NEW.created_at := clock_timestamp();
  NEW.business_date := (NEW.created_at AT TIME ZONE 'Asia/Karachi')::date;
  NEW.version_id := o.version_id;
  why := inventory_repeat_order_block(NEW.repeat_order_id, NEW.business_date);
  IF why IS NOT NULL THEN RAISE EXCEPTION 'REPEAT_DRAFT_NOT_POSSIBLE: no draft today (%)', why; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER repeat_order_draft_guard BEFORE INSERT ON repeat_order_draft FOR EACH ROW EXECUTE FUNCTION inventory_guard_repeat_order_draft();

-- The maker: called by the API before every repeating-order / draft read of the branch. Idempotent and race-safe
-- (per-order lock, then the block check on a fresh snapshot, then ON CONFLICT on the one-a-day key). Returns drafts made.
CREATE FUNCTION inventory_make_repeat_drafts(p_branch_id text) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE r record; made integer := 0; n integer; today date := (clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date;
BEGIN
  FOR r IN SELECT c.repeat_order_id FROM repeat_order_current c
           WHERE c.branch_id = p_branch_id AND NOT c.stopped AND c.days_mask & (1 << (extract(isodow FROM today)::int - 1)) <> 0
             AND NOT EXISTS (SELECT 1 FROM repeat_order_draft d WHERE d.repeat_order_id = c.repeat_order_id AND d.business_date = today)
           ORDER BY c.repeat_order_id
  LOOP
    PERFORM inventory_lock_supplier_ledger('repeat_order:' || r.repeat_order_id::text);
    IF inventory_repeat_order_block(r.repeat_order_id, today) IS NULL THEN
      -- The guard stamps its own date and re-checks: midnight passing, or a supplier / item / pack switched off (no
      -- order lock) between the check and the insert, makes it refuse. Then this order gets no draft now; the read goes on.
      BEGIN
        INSERT INTO repeat_order_draft (id, branch_id, repeat_order_id) VALUES (gen_random_uuid(), p_branch_id, r.repeat_order_id)
        ON CONFLICT ON CONSTRAINT repeat_order_draft_one_a_day DO NOTHING;
        GET DIAGNOSTICS n = ROW_COUNT;
        made := made + n;
      EXCEPTION WHEN raise_exception THEN
        IF SQLERRM NOT LIKE 'REPEAT_DRAFT_NOT_POSSIBLE:%' THEN RAISE; END IF;
      END;
    END IF;
  END LOOP;
  RETURN made;
END $$;

-- 7. Draft lines (derived, never stored): the draft's version lines on its day. rate = agreed rate in force that day
--    (Part B view) else the typed rate; skip_reason marks a line whose item or pack is inactive now (not prefilled).
CREATE VIEW repeat_order_draft_line AS
SELECT d.id AS draft_id, d.branch_id, l.line_no, l.item_id, l.brand_id, l.pack_variant_id, l.quantity,
       l.rate AS typed_rate, p.rate AS agreed_rate, COALESCE(p.rate, l.rate) AS rate,
       CASE WHEN p.rate IS NOT NULL THEN 'AGREED' WHEN l.rate IS NOT NULL THEN 'TYPED' ELSE 'NONE' END AS rate_source,
       CASE WHEN NOT im.active THEN 'ITEM_INACTIVE' WHEN NOT pv.active THEN 'PACK_INACTIVE' END AS skip_reason
FROM repeat_order_draft d
JOIN repeat_order o ON o.id = d.repeat_order_id
JOIN repeat_order_line l ON l.version_id = d.version_id
JOIN item_master im ON im.id = l.item_id
JOIN pack_variant pv ON pv.id = l.pack_variant_id
LEFT JOIN supplier_price_period p ON p.branch_id = d.branch_id AND p.supplier_id = o.supplier_id AND p.pack_variant_id = l.pack_variant_id
  AND NOT p.replaced AND p.start_date <= d.business_date AND (p.end_date IS NULL OR d.business_date < p.end_date);

-- 8. Decision (insert-only, one per draft = primary key). CONFIRMED is written by the PO create path in the PO's own
--    transaction; SKIPPED by "Is dafa nahi". Only an OPEN draft (today's, order not stopped) is decided.
--    Stamped (no grant): created_role, created_at.
CREATE TABLE repeat_order_draft_decision (
  draft_id uuid PRIMARY KEY REFERENCES repeat_order_draft (id) ON DELETE RESTRICT,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  decision text NOT NULL CHECK (decision IN ('CONFIRMED', 'SKIPPED')),
  purchase_order_id uuid REFERENCES purchase_order (id) ON DELETE RESTRICT,
  reason text CHECK (reason IS NULL OR (char_length(reason) BETWEEN 1 AND 500 AND reason ~ '\S')),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_role text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT repeat_order_decision_po_unique UNIQUE (purchase_order_id),
  CONSTRAINT repeat_order_decision_po CHECK ((decision = 'CONFIRMED') = (purchase_order_id IS NOT NULL)),
  CONSTRAINT repeat_order_decision_reason CHECK (decision = 'SKIPPED' OR reason IS NULL)
);

CREATE VIEW repeat_order_draft_state AS
SELECT d.id AS draft_id, d.branch_id, d.repeat_order_id, c.supplier_id, d.version_id, d.business_date, d.created_at,
       x.decision, x.purchase_order_id, x.reason, x.created_by AS decided_by, x.created_role AS decided_role, x.created_at AS decided_at,
       CASE WHEN x.decision IS NOT NULL THEN x.decision
            WHEN d.business_date = (clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date AND NOT c.stopped THEN 'OPEN'
            ELSE 'LAPSED' END AS state
FROM repeat_order_draft d
JOIN repeat_order_current c ON c.repeat_order_id = d.repeat_order_id
LEFT JOIN repeat_order_draft_decision x ON x.draft_id = d.id;

CREATE FUNCTION inventory_guard_repeat_order_decision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d record; po record;
BEGIN
  SELECT repeat_order_id INTO d FROM repeat_order_draft WHERE id = NEW.draft_id;
  IF d.repeat_order_id IS NOT NULL THEN PERFORM inventory_lock_supplier_ledger('repeat_order:' || d.repeat_order_id::text); END IF;
  SELECT * INTO d FROM repeat_order_draft_state WHERE draft_id = NEW.draft_id;
  IF d.draft_id IS NULL OR d.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'REPEAT_DRAFT_NOT_FOUND: the draft must be of the branch';
  END IF;
  NEW.created_role := inventory_actor_role(NEW.created_by, NEW.branch_id);
  NEW.created_at := clock_timestamp();
  IF d.decision IS NOT NULL THEN RAISE EXCEPTION 'REPEAT_DRAFT_DECIDED: this draft was already %', lower(d.decision); END IF;
  IF d.state <> 'OPEN' THEN RAISE EXCEPTION 'REPEAT_DRAFT_NOT_OPEN: only today''s draft of a running repeating order is decided'; END IF;
  IF NEW.decision = 'CONFIRMED' THEN
    SELECT id, branch_id, supplier_id, xmin INTO po FROM purchase_order WHERE id = NEW.purchase_order_id;
    IF po.id IS NULL OR po.branch_id IS DISTINCT FROM NEW.branch_id OR po.xmin <> pg_current_xact_id()::xid THEN
      RAISE EXCEPTION 'A draft is confirmed only together with the purchase order it creates';
    END IF;
    IF po.supplier_id IS DISTINCT FROM d.supplier_id THEN
      RAISE EXCEPTION 'REPEAT_DRAFT_SUPPLIER_MISMATCH: the purchase order must be for the draft''s supplier';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER repeat_order_decision_guard BEFORE INSERT ON repeat_order_draft_decision
FOR EACH ROW EXECUTE FUNCTION inventory_guard_repeat_order_decision();

-- 9. Audit (append-only), written by the database in the same transaction; the runtime role has no right on it.
--    Versions are audited at commit (deferred) so after_data carries the lines; before_data = previous version + lines.
CREATE TABLE repeat_order_audit (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  repeat_order_id uuid NOT NULL REFERENCES repeat_order (id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('REPEAT_CREATE', 'REPEAT_CHANGE', 'REPEAT_STOP', 'DRAFT_CONFIRM', 'DRAFT_SKIP')),
  entity_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  actor_role text NOT NULL,
  before_data jsonb CHECK (before_data IS NULL OR jsonb_typeof(before_data) = 'object'),
  after_data jsonb NOT NULL CHECK (jsonb_typeof(after_data) = 'object'),
  occurred_at timestamptz NOT NULL,
  CONSTRAINT repeat_order_audit_one UNIQUE (entity_id),
  CONSTRAINT repeat_order_audit_before CHECK ((action IN ('REPEAT_CHANGE', 'REPEAT_STOP')) = (before_data IS NOT NULL))
);
CREATE INDEX repeat_order_audit_order_idx ON repeat_order_audit (branch_id, repeat_order_id, occurred_at);

CREATE FUNCTION inventory_repeat_version_json(p_version uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT to_jsonb(v) - ARRAY['request_key', 'request_hash'] || jsonb_build_object('lines', COALESCE(
           (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.line_no) FROM repeat_order_line l WHERE l.version_id = v.id), '[]'::jsonb))
  FROM repeat_order_version v WHERE v.id = p_version
$$;

CREATE FUNCTION inventory_write_repeat_version_audit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE prev uuid;
BEGIN
  SELECT id INTO prev FROM repeat_order_version WHERE repeat_order_id = NEW.repeat_order_id AND version_no = NEW.version_no - 1;
  INSERT INTO repeat_order_audit (id, branch_id, repeat_order_id, action, entity_id, actor_id, actor_role, before_data, after_data, occurred_at)
  VALUES (gen_random_uuid(), NEW.branch_id, NEW.repeat_order_id,
          CASE WHEN prev IS NULL THEN 'REPEAT_CREATE' WHEN NEW.stopped THEN 'REPEAT_STOP' ELSE 'REPEAT_CHANGE' END,
          NEW.id, NEW.created_by, NEW.created_role,
          CASE WHEN prev IS NULL THEN NULL ELSE inventory_repeat_version_json(prev) END,
          inventory_repeat_version_json(NEW.id), NEW.created_at);
  RETURN NULL;
END $$;
CREATE FUNCTION inventory_write_repeat_decision_audit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  INSERT INTO repeat_order_audit (id, branch_id, repeat_order_id, action, entity_id, actor_id, actor_role, before_data, after_data, occurred_at)
  SELECT gen_random_uuid(), NEW.branch_id, d.repeat_order_id,
         CASE NEW.decision WHEN 'CONFIRMED' THEN 'DRAFT_CONFIRM' ELSE 'DRAFT_SKIP' END,
         NEW.draft_id, NEW.created_by, NEW.created_role, NULL, to_jsonb(NEW) || jsonb_build_object('business_date', d.business_date),
         NEW.created_at
  FROM repeat_order_draft d WHERE d.id = NEW.draft_id;
  RETURN NULL;
END $$;
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION inventory_write_repeat_version_audit() SET search_path = %I, pg_temp', current_schema());
  EXECUTE format('ALTER FUNCTION inventory_write_repeat_decision_audit() SET search_path = %I, pg_temp', current_schema());
END $$;
REVOKE ALL ON FUNCTION inventory_write_repeat_version_audit(), inventory_write_repeat_decision_audit() FROM PUBLIC;

CREATE CONSTRAINT TRIGGER repeat_order_version_write_audit AFTER INSERT ON repeat_order_version
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_write_repeat_version_audit();
CREATE TRIGGER repeat_order_decision_write_audit AFTER INSERT ON repeat_order_draft_decision
FOR EACH ROW EXECUTE FUNCTION inventory_write_repeat_decision_audit();

CREATE TRIGGER repeat_order_immutable BEFORE UPDATE OR DELETE ON repeat_order FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER repeat_order_no_truncate BEFORE TRUNCATE ON repeat_order FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER repeat_order_version_immutable BEFORE UPDATE OR DELETE ON repeat_order_version FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER repeat_order_version_no_truncate BEFORE TRUNCATE ON repeat_order_version FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER repeat_order_line_immutable BEFORE UPDATE OR DELETE ON repeat_order_line FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER repeat_order_line_no_truncate BEFORE TRUNCATE ON repeat_order_line FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER repeat_order_draft_immutable BEFORE UPDATE OR DELETE ON repeat_order_draft FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER repeat_order_draft_no_truncate BEFORE TRUNCATE ON repeat_order_draft FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER repeat_order_decision_immutable BEFORE UPDATE OR DELETE ON repeat_order_draft_decision FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER repeat_order_decision_no_truncate BEFORE TRUNCATE ON repeat_order_draft_decision FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER repeat_order_audit_immutable BEFORE UPDATE OR DELETE ON repeat_order_audit FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER repeat_order_audit_no_truncate BEFORE TRUNCATE ON repeat_order_audit FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- Down Migration
-- Refuses (and changes nothing) once any repeating order exists: history is never deleted.
LOCK TABLE repeat_order, repeat_order_version, repeat_order_line, repeat_order_draft, repeat_order_draft_decision, repeat_order_audit IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM repeat_order) OR EXISTS (SELECT 1 FROM repeat_order_version) OR EXISTS (SELECT 1 FROM repeat_order_draft)
     OR EXISTS (SELECT 1 FROM repeat_order_draft_decision) OR EXISTS (SELECT 1 FROM repeat_order_audit) THEN
    RAISE EXCEPTION 'Rollback of slice 4.4 Part C refused: repeating orders exist and are never deleted';
  END IF;
END $$;
DROP VIEW repeat_order_draft_state;
DROP VIEW repeat_order_draft_line;
DROP TABLE repeat_order_audit;
DROP TABLE repeat_order_draft_decision;
DROP TABLE repeat_order_draft;
DROP FUNCTION inventory_make_repeat_drafts(text);
DROP FUNCTION inventory_repeat_order_block(uuid, date);
DROP VIEW repeat_order_current;
DROP TABLE repeat_order_line;
DROP TABLE repeat_order_version;
DROP TABLE repeat_order;
DROP FUNCTION inventory_write_repeat_decision_audit();
DROP FUNCTION inventory_write_repeat_version_audit();
DROP FUNCTION inventory_repeat_version_json(uuid);
DROP FUNCTION inventory_guard_repeat_order_decision();
DROP FUNCTION inventory_guard_repeat_order_draft();
DROP FUNCTION inventory_check_repeat_order_version();
DROP FUNCTION inventory_check_repeat_order();
DROP FUNCTION inventory_guard_repeat_order_line();
DROP FUNCTION inventory_guard_repeat_order_version();
DROP FUNCTION inventory_guard_repeat_order();
