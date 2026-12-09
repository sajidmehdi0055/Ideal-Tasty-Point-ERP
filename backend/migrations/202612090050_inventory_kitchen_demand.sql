-- Up Migration
-- ADR-0019 D-01 / D-03 (slice S2, docs/engineering/phase4-kitchen-demand-count-design.md
-- 1.2, 1.4, 1.4a, 1.6, 1.8, 2): the item setting "Needs approval before
-- sending to a kitchen", the kitchen demand (requisition) with per-line
-- approval, send-from-demand linked to ADR-0011 transfers, the approval guard
-- on transfers, receipts and excess receipts into a kitchen (Q-037, Q-038),
-- the requisition.* permission codes, and (Q-046) opening / positive
-- adjustment / count gain of an approval item at a kitchen for Owner / Manager only.
-- Numbered after 202612090040_inventory_stock_count (already on main) so a
-- database migrated at main upgrades; Down therefore runs before S3's Down.
-- Additive: one new column on item_master (false for every existing item, as
-- D-01 says), two nullable link columns on the transfer tables, new tables,
-- view, sequence and triggers; three ADR-0011 transfer functions replaced with
-- CREATE OR REPLACE keeping every old check. No existing row is changed.

-- 1. D-01: the item setting. Every change is audited through inventory_audit
-- (full item snapshot before / after).
ALTER TABLE item_master ADD COLUMN needs_kitchen_approval boolean NOT NULL DEFAULT false;

-- 2. Kitchen tests (OQ-1 as refined by the Master). One rule, used by the
-- triggers below and by the API (which calls these functions).
-- The kitchen of a location: itself for a KITCHEN, the parent for a FREEZER
-- under a KITCHEN, NULL otherwise. Locations never change type or parent.
CREATE FUNCTION inventory_kitchen_of(p_location_id uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN l.location_type = 'KITCHEN' THEN l.id
              WHEN l.location_type = 'FREEZER' AND p.location_type = 'KITCHEN' THEN p.id END
  FROM stock_location l LEFT JOIN stock_location p ON p.id = l.parent_id
  WHERE l.id = p_location_id
$$;
-- "Into a kitchen": the destination has a kitchen and the source is not in
-- that same kitchen (kitchen <-> its own freezer is internal).
CREATE FUNCTION inventory_is_into_kitchen(p_from_id uuid, p_to_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT inventory_kitchen_of(p_to_id) IS NOT NULL
     AND inventory_kitchen_of(p_from_id) IS DISTINCT FROM inventory_kitchen_of(p_to_id)
$$;

-- 3. D-03: demand header. The branch comes from the kitchen location.
CREATE SEQUENCE stock_requisition_no_seq AS bigint START WITH 1 NO CYCLE;

CREATE TABLE stock_requisition (
  id uuid PRIMARY KEY,
  requisition_number text NOT NULL UNIQUE,
  kitchen_location_id uuid NOT NULL REFERENCES stock_location(id) ON DELETE RESTRICT,
  needed_by timestamptz,
  note text CHECK (note IS NULL OR (length(btrim(note)) > 0 AND length(note) <= 500)),
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'PARTLY_SENT', 'SENT', 'CLOSED', 'CANCELLED')),
  status_reason text CHECK (status_reason IS NULL OR (length(btrim(status_reason)) > 0 AND length(status_reason) <= 500)),
  created_by text NOT NULL CHECK (length(btrim(created_by)) > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((status = 'CANCELLED') = (status_reason IS NOT NULL))
);
CREATE INDEX stock_requisition_kitchen_idx ON stock_requisition (kitchen_location_id, created_at DESC);
CREATE INDEX stock_requisition_open_idx ON stock_requisition (status) WHERE status IN ('OPEN', 'PARTLY_SENT');

CREATE FUNCTION inventory_validate_stock_requisition_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE kitchen_type text; sequence_value text;
BEGIN
  IF NEW.requisition_number IS NOT NULL THEN
    RAISE EXCEPTION 'Demand number must be system generated';
  END IF;
  IF NEW.status <> 'OPEN' OR NEW.status_reason IS NOT NULL THEN
    RAISE EXCEPTION 'A new demand starts as OPEN without a status reason';
  END IF;
  SELECT location_type INTO kitchen_type FROM stock_location WHERE id = NEW.kitchen_location_id;
  IF kitchen_type IS DISTINCT FROM 'KITCHEN' THEN
    RAISE EXCEPTION 'A demand is always for a KITCHEN location';
  END IF;
  sequence_value := nextval('stock_requisition_no_seq')::text;
  NEW.requisition_number := 'REQ-' || lpad(sequence_value, greatest(6, length(sequence_value)), '0');
  RETURN NEW;
END $$;
CREATE TRIGGER stock_requisition_validate_insert BEFORE INSERT ON stock_requisition
FOR EACH ROW EXECUTE FUNCTION inventory_validate_stock_requisition_insert();

-- Identity and content are fixed; CANCELLED is final; a change to CANCELLED
-- only from OPEN, with nothing sent (the reason is required by the CHECK).
-- Every other status value is checked against the lines at commit (section 9).
CREATE FUNCTION inventory_guard_stock_requisition_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.requisition_number IS DISTINCT FROM OLD.requisition_number
    OR NEW.kitchen_location_id IS DISTINCT FROM OLD.kitchen_location_id OR NEW.needed_by IS DISTINCT FROM OLD.needed_by
    OR NEW.note IS DISTINCT FROM OLD.note OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Demand identity, kitchen, needed-by time, note and creator are immutable';
  END IF;
  IF OLD.status = 'CANCELLED' THEN
    RAISE EXCEPTION 'A CANCELLED demand is final and cannot be changed';
  END IF;
  IF NEW.status = 'CANCELLED' THEN
    IF OLD.status <> 'OPEN' THEN
      RAISE EXCEPTION 'Only an OPEN demand (nothing sent) can be cancelled';
    END IF;
    IF EXISTS (SELECT 1 FROM stock_transfer WHERE stock_requisition_id = NEW.id AND status <> 'CANCELLED') THEN
      RAISE EXCEPTION 'A demand with stock sent against it cannot be cancelled';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_requisition_guard_update BEFORE UPDATE ON stock_requisition
FOR EACH ROW EXECUTE FUNCTION inventory_guard_stock_requisition_update();
CREATE TRIGGER stock_requisition_no_delete BEFORE DELETE ON stock_requisition
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_requisition_no_truncate BEFORE TRUNCATE ON stock_requisition
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 4. Lines: insert-only, only in the transaction that created the header.
-- needs_approval is the item's setting at creation, set here whatever the
-- client sends (the runtime role has no grant on the column either).
CREATE TABLE stock_requisition_line (
  id uuid PRIMARY KEY,
  stock_requisition_id uuid NOT NULL REFERENCES stock_requisition(id) ON DELETE RESTRICT,
  line_no integer NOT NULL CHECK (line_no > 0),
  item_id uuid NOT NULL REFERENCES item_master(id) ON DELETE RESTRICT,
  requested_quantity numeric(18,6) NOT NULL CHECK (requested_quantity > 0),
  needs_approval boolean NOT NULL,
  note text CHECK (note IS NULL OR (length(btrim(note)) > 0 AND length(note) <= 200)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (stock_requisition_id, line_no),
  UNIQUE (stock_requisition_id, item_id)
);
CREATE INDEX stock_requisition_line_item_idx ON stock_requisition_line (item_id);

CREATE FUNCTION inventory_validate_stock_requisition_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record; item record;
BEGIN
  SELECT q.id, q.status, q.xmin, k.branch_id INTO r
    FROM stock_requisition q JOIN stock_location k ON k.id = q.kitchen_location_id WHERE q.id = NEW.stock_requisition_id;
  IF r.id IS NULL OR r.status <> 'OPEN' OR r.xmin <> pg_current_xact_id()::xid THEN
    RAISE EXCEPTION 'Demand lines can only be added while creating the demand';
  END IF;
  SELECT branch_id, needs_kitchen_approval INTO item FROM item_master WHERE id = NEW.item_id;
  IF item.branch_id IS DISTINCT FROM r.branch_id THEN
    RAISE EXCEPTION 'Demand line item must belong to the branch of the kitchen';
  END IF;
  NEW.needs_approval := item.needs_kitchen_approval;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_requisition_line_validate BEFORE INSERT ON stock_requisition_line
FOR EACH ROW EXECUTE FUNCTION inventory_validate_stock_requisition_line();
CREATE TRIGGER stock_requisition_line_no_update BEFORE UPDATE ON stock_requisition_line
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_requisition_line_no_delete BEFORE DELETE ON stock_requisition_line
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_requisition_line_no_truncate BEFORE TRUNCATE ON stock_requisition_line
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 5. One decision per line, final (OQ-11); only for lines that need approval.
CREATE TABLE stock_requisition_decision (
  id uuid PRIMARY KEY,
  stock_requisition_line_id uuid NOT NULL UNIQUE REFERENCES stock_requisition_line(id) ON DELETE RESTRICT,
  decision text NOT NULL CHECK (decision IN ('APPROVE', 'REJECT')),
  approved_quantity numeric(18,6),
  reason text CHECK (reason IS NULL OR (length(btrim(reason)) > 0 AND length(reason) <= 500)),
  decided_by text NOT NULL CHECK (length(btrim(decided_by)) > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((decision = 'APPROVE' AND approved_quantity > 0)
      OR (decision = 'REJECT' AND approved_quantity IS NULL AND reason IS NOT NULL))
);

-- 6. Closing an open remainder ("the rest is not coming"), with a reason.
-- Each closure is final and closes everything open at that moment. Q-047:
-- when a transfer from the line is cancelled later, the cancelled quantity is
-- open again and may be closed by a further closure record, so a line may
-- have several (the closed quantity is their sum).
CREATE TABLE stock_requisition_line_closure (
  id uuid PRIMARY KEY,
  stock_requisition_line_id uuid NOT NULL REFERENCES stock_requisition_line(id) ON DELETE RESTRICT,
  closed_quantity numeric(18,6) NOT NULL CHECK (closed_quantity > 0),
  reason text NOT NULL CHECK (length(btrim(reason)) > 0 AND length(reason) <= 500),
  closed_by text NOT NULL CHECK (length(btrim(closed_by)) > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX stock_requisition_line_closure_line_idx ON stock_requisition_line_closure (stock_requisition_line_id, created_at);

-- 7. Link to ADR-0011 transfers. A transfer belongs to at most one demand and
-- then carries only lines of that demand.
ALTER TABLE stock_transfer ADD COLUMN stock_requisition_id uuid
  CONSTRAINT stock_transfer_stock_requisition_id_fkey REFERENCES stock_requisition(id) ON DELETE RESTRICT;
ALTER TABLE stock_transfer_line ADD COLUMN stock_requisition_line_id uuid
  CONSTRAINT stock_transfer_line_stock_requisition_line_id_fkey REFERENCES stock_requisition_line(id) ON DELETE RESTRICT;
CREATE INDEX stock_transfer_requisition_idx ON stock_transfer (stock_requisition_id) WHERE stock_requisition_id IS NOT NULL;
CREATE INDEX stock_transfer_line_requisition_line_idx ON stock_transfer_line (stock_requisition_line_id) WHERE stock_requisition_line_id IS NOT NULL;

-- 8. Line progress: derived, never stored. A cancelled transfer gives its
-- quantity back (OQ-3), also after a remainder was closed (Q-047: the closed
-- quantity stays closed, the cancelled quantity is open again); a short
-- receipt does not (OQ-4). approval_needed is the line's snapshot OR the
-- item's current setting (OQ-2). closed = something was closed and nothing
-- is open now.
CREATE VIEW stock_requisition_line_progress AS
SELECT x.line_id, x.stock_requisition_id, x.item_id, x.requested_quantity, x.approval_needed, x.approval_state,
  x.allowed_quantity, x.sent_quantity, x.closed_quantity,
  x.closed_quantity > 0 AND o.open_quantity = 0 AS closed,
  CASE WHEN x.approval_state IN ('WAITING', 'REJECTED') THEN 0
       ELSE GREATEST(x.allowed_quantity - x.sent_quantity - x.closed_quantity, 0) END AS can_send_quantity,
  o.open_quantity
FROM (
  SELECT l.id AS line_id, l.stock_requisition_id, l.item_id, l.requested_quantity,
    (l.needs_approval OR im.needs_kitchen_approval) AS approval_needed,
    CASE WHEN d.decision = 'APPROVE' THEN 'APPROVED' WHEN d.decision = 'REJECT' THEN 'REJECTED'
         WHEN l.needs_approval OR im.needs_kitchen_approval THEN 'WAITING' ELSE 'NOT_NEEDED' END AS approval_state,
    CASE WHEN d.decision = 'APPROVE' THEN d.approved_quantity WHEN d.decision = 'REJECT' THEN 0
         WHEN l.needs_approval OR im.needs_kitchen_approval THEN 0 ELSE l.requested_quantity END AS allowed_quantity,
    COALESCE(s.sent, 0) AS sent_quantity,
    COALESCE(c.closed, 0) AS closed_quantity
  FROM stock_requisition_line l
  JOIN item_master im ON im.id = l.item_id
  LEFT JOIN stock_requisition_decision d ON d.stock_requisition_line_id = l.id
  LEFT JOIN (SELECT stock_requisition_line_id, sum(closed_quantity) AS closed
             FROM stock_requisition_line_closure GROUP BY stock_requisition_line_id) c ON c.stock_requisition_line_id = l.id
  LEFT JOIN (SELECT tl.stock_requisition_line_id, sum(tl.sent_quantity) AS sent
             FROM stock_transfer_line tl JOIN stock_transfer t ON t.id = tl.stock_transfer_id
             WHERE t.status <> 'CANCELLED' AND tl.stock_requisition_line_id IS NOT NULL
             GROUP BY tl.stock_requisition_line_id) s ON s.stock_requisition_line_id = l.id
) x
CROSS JOIN LATERAL (SELECT CASE
  WHEN x.approval_state = 'REJECTED' THEN 0
  WHEN x.approval_state = 'WAITING' THEN GREATEST(x.requested_quantity - x.sent_quantity - x.closed_quantity, 0)
  ELSE GREATEST(x.allowed_quantity - x.sent_quantity - x.closed_quantity, 0) END AS open_quantity) o;

-- Demand status derived from its lines (CANCELLED is stored only). NULL when
-- the demand has no lines.
CREATE FUNCTION inventory_requisition_derived_status(p_id uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN count(*) = 0 THEN NULL
    WHEN bool_or(open_quantity > 0) THEN CASE WHEN bool_or(sent_quantity > 0) THEN 'PARTLY_SENT' ELSE 'OPEN' END
    WHEN bool_and(sent_quantity = requested_quantity) THEN 'SENT'
    ELSE 'CLOSED' END
  FROM stock_requisition_line_progress WHERE stock_requisition_id = p_id
$$;

-- Stores the derived status (a CANCELLED demand stays CANCELLED). The caller
-- holds, or here takes, the demand row lock.
CREATE FUNCTION inventory_refresh_requisition_status(p_id uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE current_status text; derived text;
BEGIN
  SELECT status INTO current_status FROM stock_requisition WHERE id = p_id FOR UPDATE;
  IF current_status IS NULL OR current_status = 'CANCELLED' THEN
    RETURN current_status;
  END IF;
  derived := inventory_requisition_derived_status(p_id);
  IF derived IS DISTINCT FROM current_status THEN
    UPDATE stock_requisition SET status = derived, updated_at = clock_timestamp() WHERE id = p_id;
  END IF;
  RETURN derived;
END $$;

-- 9. Decision and closure backstops. Both take the demand row lock first.
CREATE FUNCTION inventory_validate_stock_requisition_decision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p record; header_status text;
BEGIN
  SELECT * INTO p FROM stock_requisition_line_progress WHERE line_id = NEW.stock_requisition_line_id;
  IF p.line_id IS NULL THEN
    RAISE EXCEPTION 'Decision must reference an existing demand line';
  END IF;
  SELECT status INTO header_status FROM stock_requisition WHERE id = p.stock_requisition_id FOR UPDATE;
  -- Re-read under the lock.
  SELECT * INTO p FROM stock_requisition_line_progress WHERE line_id = NEW.stock_requisition_line_id;
  IF header_status NOT IN ('OPEN', 'PARTLY_SENT') THEN
    RAISE EXCEPTION 'Lines can only be decided on an OPEN or PARTLY_SENT demand';
  END IF;
  IF NOT p.approval_needed THEN
    RAISE EXCEPTION 'This demand line does not need approval';
  END IF;
  IF p.closed THEN
    RAISE EXCEPTION 'A closed demand line cannot be decided';
  END IF;
  IF NEW.decision = 'APPROVE' AND (NEW.approved_quantity < p.sent_quantity OR NEW.approved_quantity > p.requested_quantity) THEN
    RAISE EXCEPTION 'Approved quantity must be between the quantity already sent and the requested quantity';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_requisition_decision_validate BEFORE INSERT ON stock_requisition_decision
FOR EACH ROW EXECUTE FUNCTION inventory_validate_stock_requisition_decision();
CREATE TRIGGER stock_requisition_decision_no_update BEFORE UPDATE ON stock_requisition_decision
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_requisition_decision_no_delete BEFORE DELETE ON stock_requisition_decision
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_requisition_decision_no_truncate BEFORE TRUNCATE ON stock_requisition_decision
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

CREATE FUNCTION inventory_validate_stock_requisition_line_closure() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p record; header_status text;
BEGIN
  SELECT * INTO p FROM stock_requisition_line_progress WHERE line_id = NEW.stock_requisition_line_id;
  IF p.line_id IS NULL THEN
    RAISE EXCEPTION 'Closure must reference an existing demand line';
  END IF;
  SELECT status INTO header_status FROM stock_requisition WHERE id = p.stock_requisition_id FOR UPDATE;
  SELECT * INTO p FROM stock_requisition_line_progress WHERE line_id = NEW.stock_requisition_line_id;
  IF header_status NOT IN ('OPEN', 'PARTLY_SENT') THEN
    RAISE EXCEPTION 'Lines can only be closed on an OPEN or PARTLY_SENT demand';
  END IF;
  IF p.open_quantity <= 0 THEN
    RAISE EXCEPTION 'This demand line has nothing open to close';
  END IF;
  NEW.closed_quantity := p.open_quantity;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_requisition_line_closure_validate BEFORE INSERT ON stock_requisition_line_closure
FOR EACH ROW EXECUTE FUNCTION inventory_validate_stock_requisition_line_closure();
CREATE TRIGGER stock_requisition_line_closure_no_update BEFORE UPDATE ON stock_requisition_line_closure
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_requisition_line_closure_no_delete BEFORE DELETE ON stock_requisition_line_closure
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_requisition_line_closure_no_truncate BEFORE TRUNCATE ON stock_requisition_line_closure
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 10. Audit: full before/after snapshots of the demand (with lines and progress).
CREATE TABLE stock_requisition_audit (
  id uuid PRIMARY KEY,
  stock_requisition_id uuid NOT NULL REFERENCES stock_requisition(id) ON DELETE RESTRICT,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  actor_id text NOT NULL CHECK (length(btrim(actor_id)) > 0),
  actor_role text NOT NULL CONSTRAINT stock_requisition_audit_actor_role_check
    CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN')),
  action text NOT NULL CHECK (action IN ('CREATE', 'DECIDE', 'SEND', 'CLOSE_LINES', 'CANCEL', 'TRANSFER_CANCELLED')),
  before_data jsonb,
  after_data jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((action = 'CREATE') = (before_data IS NULL))
);
CREATE INDEX stock_requisition_audit_requisition_idx ON stock_requisition_audit (stock_requisition_id, occurred_at);
CREATE TRIGGER stock_requisition_audit_immutable BEFORE UPDATE OR DELETE ON stock_requisition_audit
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_requisition_audit_no_truncate BEFORE TRUNCATE ON stock_requisition_audit
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 11. Transfer header insert (replaces ADR-0011; every old check kept). A
-- transfer from a demand locks the demand, which must be OPEN / PARTLY_SENT;
-- its destination is the demand's kitchen or one of its own freezers, its
-- source is outside that kitchen.
CREATE OR REPLACE FUNCTION inventory_validate_stock_transfer_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE from_branch text; to_branch text; sequence_value text; req record;
BEGIN
  IF NEW.transfer_number IS NOT NULL THEN
    RAISE EXCEPTION 'Transfer number must be system generated';
  END IF;
  IF NEW.status <> 'SENT' OR NEW.status_reason IS NOT NULL THEN
    RAISE EXCEPTION 'A new stock transfer starts as SENT without a status reason';
  END IF;
  SELECT branch_id INTO from_branch FROM stock_location WHERE id = NEW.from_location_id;
  SELECT branch_id INTO to_branch FROM stock_location WHERE id = NEW.to_location_id;
  IF from_branch IS NULL OR from_branch IS DISTINCT FROM to_branch THEN
    RAISE EXCEPTION 'Transfer source and destination must be locations of the same branch';
  END IF;
  IF NEW.stock_requisition_id IS NOT NULL THEN
    SELECT r.id, r.status, r.kitchen_location_id, k.branch_id INTO req
      FROM stock_requisition r JOIN stock_location k ON k.id = r.kitchen_location_id
      WHERE r.id = NEW.stock_requisition_id FOR UPDATE OF r;
    IF req.status NOT IN ('OPEN', 'PARTLY_SENT') THEN
      RAISE EXCEPTION 'A transfer can only be sent from an OPEN or PARTLY_SENT demand';
    END IF;
    IF req.branch_id IS DISTINCT FROM from_branch THEN
      RAISE EXCEPTION 'A demand transfer must stay in the branch of the demand';
    END IF;
    IF inventory_kitchen_of(NEW.to_location_id) IS DISTINCT FROM req.kitchen_location_id THEN
      RAISE EXCEPTION 'A demand transfer goes to the demand''s kitchen or one of its own freezers';
    END IF;
    IF NOT inventory_is_into_kitchen(NEW.from_location_id, NEW.to_location_id) THEN
      RAISE EXCEPTION 'A demand transfer comes from outside the demand''s kitchen';
    END IF;
  END IF;
  sequence_value := nextval('stock_transfer_no_seq')::text;
  NEW.transfer_number := 'TRF-' || lpad(sequence_value, greatest(6, length(sequence_value)), '0');
  RETURN NEW;
END $$;

-- 12. Transfer header update (replaces ADR-0011; every old check kept). The
-- demand link is fixed. A linked transfer becoming CANCELLED locks its demand
-- (already held when the CANCEL settlements were written, section 14).
CREATE OR REPLACE FUNCTION inventory_guard_stock_transfer_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE needed_kind text;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.transfer_number IS DISTINCT FROM OLD.transfer_number
    OR NEW.from_location_id IS DISTINCT FROM OLD.from_location_id OR NEW.to_location_id IS DISTINCT FROM OLD.to_location_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Stock transfer identity, locations and creation time are immutable';
  END IF;
  IF NEW.stock_requisition_id IS DISTINCT FROM OLD.stock_requisition_id THEN
    RAISE EXCEPTION 'The demand of a stock transfer is immutable';
  END IF;
  IF OLD.status <> 'SENT' THEN
    RAISE EXCEPTION 'A % stock transfer is final and cannot be changed', OLD.status;
  END IF;
  IF NEW.status = 'RECEIVED' THEN needed_kind := 'RECEIVE';
  ELSIF NEW.status = 'CANCELLED' THEN needed_kind := 'CANCEL';
  ELSE RAISE EXCEPTION 'A SENT stock transfer can only become RECEIVED or CANCELLED';
  END IF;
  IF NEW.status = 'CANCELLED' AND NEW.stock_requisition_id IS NOT NULL THEN
    PERFORM 1 FROM stock_requisition WHERE id = NEW.stock_requisition_id FOR UPDATE;
  END IF;
  IF EXISTS (
    SELECT 1 FROM stock_transfer_line l
    LEFT JOIN stock_transfer_settlement s ON s.stock_transfer_line_id = l.id
    WHERE l.stock_transfer_id = NEW.id AND (s.id IS NULL OR s.kind <> needed_kind)
  ) THEN
    RAISE EXCEPTION 'Every line needs a % settlement before the transfer becomes %', needed_kind, NEW.status;
  END IF;
  RETURN NEW;
END $$;

-- After a linked transfer is cancelled its quantity is open again (OQ-3):
-- the demand status is brought up to date in the same statement, also for a
-- caller that skips the API.
CREATE FUNCTION inventory_refresh_requisition_after_transfer_cancel() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM inventory_refresh_requisition_status(NEW.stock_requisition_id);
  RETURN NULL;
END $$;
CREATE TRIGGER stock_transfer_requisition_refresh AFTER UPDATE ON stock_transfer
FOR EACH ROW WHEN (NEW.stock_requisition_id IS NOT NULL AND NEW.status = 'CANCELLED' AND OLD.status <> 'CANCELLED')
EXECUTE FUNCTION inventory_refresh_requisition_after_transfer_cancel();

-- 13. Transfer line insert (replaces ADR-0011; every old check kept).
-- A demand transfer line belongs to a line of that demand with the same item
-- and sends at most what may still be sent. Approval guard (D-01): an item
-- that needs approval goes into a kitchen only from a demand.
CREATE OR REPLACE FUNCTION inventory_validate_stock_transfer_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t record; item record; from_branch text; mv record; p record;
BEGIN
  SELECT id, status, from_location_id, to_location_id, stock_requisition_id, xmin INTO t
    FROM stock_transfer WHERE id = NEW.stock_transfer_id;
  IF t.id IS NULL OR t.status <> 'SENT' OR t.xmin <> pg_current_xact_id()::xid THEN
    RAISE EXCEPTION 'Transfer lines can only be added while creating the transfer';
  END IF;
  SELECT branch_id, needs_kitchen_approval INTO item FROM item_master WHERE id = NEW.item_id;
  SELECT branch_id INTO from_branch FROM stock_location WHERE id = t.from_location_id;
  IF item.branch_id IS DISTINCT FROM from_branch THEN
    RAISE EXCEPTION 'Transfer line item must belong to the transfer branch';
  END IF;
  SELECT movement_type, item_id, location_id, quantity_delta INTO mv FROM stock_movement WHERE id = NEW.out_movement_id;
  IF mv.movement_type IS DISTINCT FROM 'TRANSFER_OUT' OR mv.item_id IS DISTINCT FROM NEW.item_id
    OR mv.location_id IS DISTINCT FROM t.from_location_id OR mv.quantity_delta IS DISTINCT FROM -NEW.sent_quantity THEN
    RAISE EXCEPTION 'Transfer line must reference its own TRANSFER_OUT movement at the source location';
  END IF;
  IF t.stock_requisition_id IS NOT NULL THEN
    PERFORM 1 FROM stock_requisition WHERE id = t.stock_requisition_id FOR UPDATE;
    IF NEW.stock_requisition_line_id IS NULL THEN
      RAISE EXCEPTION 'A transfer from a demand carries only lines of that demand';
    END IF;
    SELECT * INTO p FROM stock_requisition_line_progress WHERE line_id = NEW.stock_requisition_line_id;
    IF p.line_id IS NULL OR p.stock_requisition_id IS DISTINCT FROM t.stock_requisition_id OR p.item_id IS DISTINCT FROM NEW.item_id THEN
      RAISE EXCEPTION 'Transfer line must reference a line of its demand with the same item';
    END IF;
    IF NEW.sent_quantity > p.can_send_quantity THEN
      RAISE EXCEPTION 'Transfer line sends more than the demand line allows (approval waiting or rejected, or quantity above what is still open)';
    END IF;
  ELSE
    IF NEW.stock_requisition_line_id IS NOT NULL THEN
      RAISE EXCEPTION 'Only a transfer from a demand may reference demand lines';
    END IF;
    IF item.needs_kitchen_approval AND inventory_is_into_kitchen(t.from_location_id, t.to_location_id) THEN
      RAISE EXCEPTION 'APPROVAL_REQUIRED: this item needs approval before it can be sent to a kitchen; send it from an approved demand';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- 14. Settlement triggers, next to ADR-0018's (whose function is not replaced).
-- PostgreSQL fires BEFORE triggers in name order: both of these sort before
-- stock_transfer_settlement_validate, which locks the transfer. A CANCEL of a
-- linked transfer therefore locks the demand first, then the transfer, the
-- same order the API uses, even for a caller that skips the API. A receive
-- takes no demand lock (it does not change the demand).
CREATE FUNCTION inventory_lock_requisition_for_transfer_cancel() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE req_id uuid;
BEGIN
  IF NEW.kind = 'CANCEL' THEN
    SELECT t.stock_requisition_id INTO req_id
      FROM stock_transfer_line l JOIN stock_transfer t ON t.id = l.stock_transfer_id WHERE l.id = NEW.stock_transfer_line_id;
    IF req_id IS NOT NULL THEN
      PERFORM 1 FROM stock_requisition WHERE id = req_id FOR UPDATE;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_transfer_settlement_a_lock_requisition BEFORE INSERT ON stock_transfer_settlement
FOR EACH ROW EXECUTE FUNCTION inventory_lock_requisition_for_transfer_cancel();

-- 1.4a / Q-038: for an item that needs approval, going into a kitchen, more
-- than was sent is refused for everyone (the item's current setting applies).
CREATE FUNCTION inventory_refuse_approval_item_excess() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  IF NEW.kind = 'RECEIVE' AND NEW.excess_quantity IS NOT NULL THEN
    SELECT im.needs_kitchen_approval, t.from_location_id, t.to_location_id INTO r
      FROM stock_transfer_line l JOIN stock_transfer t ON t.id = l.stock_transfer_id JOIN item_master im ON im.id = l.item_id
      WHERE l.id = NEW.stock_transfer_line_id;
    IF r.needs_kitchen_approval AND inventory_is_into_kitchen(r.from_location_id, r.to_location_id) THEN
      RAISE EXCEPTION 'EXCESS_NOT_ALLOWED_APPROVAL_ITEM: more than was sent cannot be received for an item that needs approval going into a kitchen';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_transfer_settlement_approval_excess BEFORE INSERT ON stock_transfer_settlement
FOR EACH ROW EXECUTE FUNCTION inventory_refuse_approval_item_excess();

-- 15. Q-037 (owner, OQ-12): a supplier delivery of an item that needs
-- approval is never received directly at a kitchen or a kitchen freezer.
CREATE FUNCTION inventory_refuse_approval_item_receipt_at_kitchen() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE receipt_location uuid; needs boolean;
BEGIN
  SELECT location_id INTO receipt_location FROM goods_receipt WHERE id = NEW.goods_receipt_id;
  SELECT needs_kitchen_approval INTO needs FROM item_master WHERE id = NEW.item_id;
  IF needs AND inventory_kitchen_of(receipt_location) IS NOT NULL THEN
    RAISE EXCEPTION 'APPROVAL_REQUIRED: an item that needs approval is received at a store and sent to a kitchen from an approved demand';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER goods_receipt_line_kitchen_approval BEFORE INSERT ON goods_receipt_line
FOR EACH ROW EXECUTE FUNCTION inventory_refuse_approval_item_receipt_at_kitchen();

-- 16. Commit-time checks (deferred): a demand has lines, and its stored
-- status equals the status derived from its lines (CANCELLED excepted).
CREATE FUNCTION inventory_check_requisition_status(p_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE stored text; derived text;
BEGIN
  SELECT status INTO stored FROM stock_requisition WHERE id = p_id;
  IF stored IS NULL THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM stock_requisition_line WHERE stock_requisition_id = p_id) THEN
    RAISE EXCEPTION 'Demand % has no lines', p_id;
  END IF;
  IF stored <> 'CANCELLED' THEN
    derived := inventory_requisition_derived_status(p_id);
    IF stored IS DISTINCT FROM derived THEN
      RAISE EXCEPTION 'Demand % is stored as % but its lines say %', p_id, stored, derived;
    END IF;
  END IF;
END $$;

CREATE FUNCTION inventory_check_requisition_status_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE req_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'stock_requisition' THEN
    req_id := NEW.id;
  ELSIF TG_TABLE_NAME = 'stock_transfer' THEN
    req_id := NEW.stock_requisition_id;
  ELSIF TG_TABLE_NAME = 'stock_transfer_line' THEN
    SELECT stock_requisition_id INTO req_id FROM stock_requisition_line WHERE id = NEW.stock_requisition_line_id;
  ELSE
    SELECT stock_requisition_id INTO req_id FROM stock_requisition_line WHERE id = NEW.stock_requisition_line_id;
  END IF;
  PERFORM inventory_check_requisition_status(req_id);
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER stock_requisition_derived_status AFTER INSERT OR UPDATE ON stock_requisition
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_requisition_status_trigger();
CREATE CONSTRAINT TRIGGER stock_requisition_decision_derived_status AFTER INSERT ON stock_requisition_decision
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_requisition_status_trigger();
CREATE CONSTRAINT TRIGGER stock_requisition_line_closure_derived_status AFTER INSERT ON stock_requisition_line_closure
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_requisition_status_trigger();
CREATE CONSTRAINT TRIGGER stock_transfer_line_requisition_derived_status AFTER INSERT ON stock_transfer_line
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.stock_requisition_line_id IS NOT NULL)
EXECUTE FUNCTION inventory_check_requisition_status_trigger();
CREATE CONSTRAINT TRIGGER stock_transfer_requisition_derived_status AFTER UPDATE ON stock_transfer
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.stock_requisition_id IS NOT NULL AND NEW.status = 'CANCELLED')
EXECUTE FUNCTION inventory_check_requisition_status_trigger();

-- 17. A kitchen with an OPEN or PARTLY_SENT demand cannot be deactivated
-- (API: 409 LOCATION_HAS_OPEN_REQUISITIONS).
CREATE FUNCTION inventory_block_deactivation_with_open_requisitions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM stock_requisition WHERE kitchen_location_id = NEW.id AND status IN ('OPEN', 'PARTLY_SENT')) THEN
    RAISE EXCEPTION 'A kitchen with open demands cannot be deactivated';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_location_open_requisitions BEFORE UPDATE ON stock_location
FOR EACH ROW WHEN (OLD.active AND NOT NEW.active)
EXECUTE FUNCTION inventory_block_deactivation_with_open_requisitions();

-- 17a. Consistency with ADR-0019 D-02 (S1 security review): the import log
-- accepts KITCHEN as actor role like every other audit table (data.import is
-- Owner-only, so no Kitchen row is expected).
ALTER TABLE import_batch DROP CONSTRAINT import_batch_actor_role_check;
ALTER TABLE import_batch ADD CONSTRAINT import_batch_actor_role_check
  CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN'));

-- 18. Permission codes (design section 2, src/identity/domain/permissions.ts).
-- Starting values: Manager every new code (ADR-0015); Kitchen view + create
-- (D-02); Store Keeper view + send from demand (OQ-5) with what they require.
-- A row is inserted only when every code it requires is already present for
-- that role, so a seeded role is always closed under `requires` (a matrix save
-- would otherwise fail with PERMISSION_REQUIRES). Rows are taken in order, so
-- a requirement listed earlier counts. Existing rows are kept (ON CONFLICT).
DO $$
DECLARE s record;
BEGIN
  FOR s IN SELECT * FROM (VALUES
    (1, 'MANAGER', 'requisition.view', ARRAY['location.view', 'item.view']),
    (2, 'MANAGER', 'requisition.create', ARRAY['requisition.view']),
    (3, 'MANAGER', 'requisition.approve', ARRAY['requisition.view']),
    (4, 'MANAGER', 'requisition.fulfil', ARRAY['requisition.view', 'transfer.send']),
    (5, 'MANAGER', 'requisition.cancel', ARRAY['requisition.view']),
    (10, 'KITCHEN', 'item.view', ARRAY[]::text[]),
    (11, 'KITCHEN', 'location.view', ARRAY[]::text[]),
    (12, 'KITCHEN', 'requisition.view', ARRAY['location.view', 'item.view']),
    (13, 'KITCHEN', 'requisition.create', ARRAY['requisition.view']),
    (20, 'STORE_KEEPER', 'item.view', ARRAY[]::text[]),
    (21, 'STORE_KEEPER', 'location.view', ARRAY[]::text[]),
    (22, 'STORE_KEEPER', 'transfer.view', ARRAY['location.view', 'item.view']),
    (23, 'STORE_KEEPER', 'transfer.send', ARRAY['transfer.view']),
    (24, 'STORE_KEEPER', 'requisition.view', ARRAY['location.view', 'item.view']),
    (25, 'STORE_KEEPER', 'requisition.fulfil', ARRAY['requisition.view', 'transfer.send'])
  ) AS v(n, role_name, code, requires) ORDER BY n LOOP
    IF NOT EXISTS (
      SELECT 1 FROM unnest(s.requires) AS r(code)
      WHERE NOT EXISTS (SELECT 1 FROM role_permission rp WHERE rp.role = s.role_name AND rp.permission_code = r.code)
    ) THEN
      INSERT INTO role_permission (role, permission_code) VALUES (s.role_name, s.code)
      ON CONFLICT (role, permission_code) DO NOTHING;
    END IF;
  END LOOP;
END $$;

-- 19. Q-046 (owner, 2026-12-09, ADR-0019 update 3, "Sirf Owner/Manager"):
-- opening stock, a positive adjustment or a stock-count gain (an adjustment
-- written by finalise) of an item that needs approval at a kitchen or a
-- freezer under a kitchen is for an Owner or Manager only, even if another
-- role holds stock.opening / stock.adjust / count.finalise (the API answers
-- 403 APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY first). The actor's role is
-- known to the database only on the movement's audit row, written in the same
-- transaction by every writer, so the check runs on that insert (the runtime
-- role may insert audit rows but never read them).
CREATE FUNCTION inventory_refuse_approval_item_kitchen_stock_up() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE mv record;
BEGIN
  IF NEW.actor_role IN ('OWNER', 'MANAGER') THEN
    RETURN NEW;
  END IF;
  SELECT m.movement_type, m.location_id, m.quantity_delta, m.reason, im.needs_kitchen_approval INTO mv
    FROM stock_movement m JOIN item_master im ON im.id = m.item_id WHERE m.id = NEW.stock_movement_id;
  IF mv.needs_kitchen_approval AND mv.quantity_delta > 0
    AND mv.movement_type IN ('OPENING', 'ADJUSTMENT')
    AND inventory_kitchen_of(mv.location_id) IS NOT NULL THEN
    RAISE EXCEPTION 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY: only an Owner or Manager can add stock of an item that needs approval at a kitchen or a kitchen freezer';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_movement_audit_approval_kitchen_stock_up BEFORE INSERT ON stock_movement_audit
FOR EACH ROW EXECUTE FUNCTION inventory_refuse_approval_item_kitchen_stock_up();

-- 20. Ledger-level backstops (security review of S2). The database catches
-- application bugs, not stolen credentials: someone holding the runtime
-- credential can still write an audit row with a forged actor_role; that is
-- out of scope here.
-- 20a. Q-037 on the ledger itself: no RECEIPT of an approval item at a
-- kitchen or a kitchen freezer, whatever wrote it.
CREATE FUNCTION inventory_refuse_approval_item_receipt_movement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT needs_kitchen_approval FROM item_master WHERE id = NEW.item_id)
    AND inventory_kitchen_of(NEW.location_id) IS NOT NULL THEN
    RAISE EXCEPTION 'APPROVAL_REQUIRED: an item that needs approval is received at a store and sent to a kitchen from an approved demand';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_movement_receipt_kitchen_approval BEFORE INSERT ON stock_movement
FOR EACH ROW WHEN (NEW.movement_type = 'RECEIPT')
EXECUTE FUNCTION inventory_refuse_approval_item_receipt_movement();

-- 20b. Every RECEIPT movement belongs to a goods receipt line (S-05 writes
-- the movement first, then the line that references it; checked at commit).
CREATE FUNCTION inventory_check_receipt_movement_linked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM goods_receipt_line WHERE stock_movement_id = NEW.id) THEN
    RAISE EXCEPTION 'RECEIPT_NOT_LINKED: a RECEIPT stock movement must belong to a goods receipt line';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER stock_movement_receipt_linked AFTER INSERT ON stock_movement
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.movement_type = 'RECEIPT')
EXECUTE FUNCTION inventory_check_receipt_movement_linked();

-- 20c. Q-046 at the ledger: at commit, every OPENING or positive ADJUSTMENT
-- (count adjustments included) of an approval item at a kitchen or kitchen
-- freezer has an audit row by an Owner or Manager. A movement with no audit
-- row at all is refused too (section 19 checks the role only when an audit
-- row is written). SECURITY DEFINER because the runtime role may never read
-- audit tables; owned by the migration owner, with a fixed search_path (this
-- schema, then pg_temp) set below, and no EXECUTE for PUBLIC.
CREATE FUNCTION inventory_check_approval_item_kitchen_stock_up_audited() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  IF (SELECT needs_kitchen_approval FROM item_master WHERE id = NEW.item_id)
    AND inventory_kitchen_of(NEW.location_id) IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM stock_movement_audit
                    WHERE stock_movement_id = NEW.id AND actor_role IN ('OWNER', 'MANAGER')) THEN
    RAISE EXCEPTION 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY: stock of an item that needs approval at a kitchen or a kitchen freezer was added without an audit row by an Owner or Manager';
  END IF;
  RETURN NULL;
END $$;
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION inventory_check_approval_item_kitchen_stock_up_audited() SET search_path = %I, pg_temp', current_schema());
END $$;
REVOKE ALL ON FUNCTION inventory_check_approval_item_kitchen_stock_up_audited() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER stock_movement_approval_kitchen_stock_up_audited AFTER INSERT ON stock_movement
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
WHEN (NEW.movement_type = 'OPENING' OR (NEW.movement_type = 'ADJUSTMENT' AND NEW.quantity_delta > 0))
EXECUTE FUNCTION inventory_check_approval_item_kitchen_stock_up_audited();

-- Down Migration
-- Refuses (and changes nothing) while S2 data exists: a demand, an item with
-- the approval setting on, an import log row by a Kitchen user, or a per-user
-- override of a requisition.* code.
-- Otherwise it drops the S2 objects, restores the three ADR-0011 transfer
-- functions exactly, and removes the requisition.* role rows. The other codes
-- the Up seeded for Kitchen / Store Keeper (item.view, location.view,
-- transfer.view, transfer.send) are kept: they exist without S2 and an Owner
-- may have chosen them since.
LOCK TABLE item_master IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM stock_requisition) THEN
    RAISE EXCEPTION 'Rollback of kitchen demands refused: demands exist and their history is never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM item_master WHERE needs_kitchen_approval) THEN
    RAISE EXCEPTION 'Rollback of kitchen demands refused: some items need approval before sending to a kitchen; switch the setting off first';
  END IF;
  IF EXISTS (SELECT 1 FROM import_batch WHERE actor_role = 'KITCHEN') THEN
    RAISE EXCEPTION 'Rollback of kitchen demands refused: the import log has rows written by a Kitchen user';
  END IF;
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code LIKE 'requisition.%') THEN
    RAISE EXCEPTION 'Rollback of kitchen demands refused: per-user overrides of requisition codes exist; an Owner must remove them first';
  END IF;
END $$;

DELETE FROM role_permission WHERE permission_code LIKE 'requisition.%';
DROP TRIGGER stock_movement_approval_kitchen_stock_up_audited ON stock_movement;
DROP FUNCTION inventory_check_approval_item_kitchen_stock_up_audited();
DROP TRIGGER stock_movement_receipt_linked ON stock_movement;
DROP FUNCTION inventory_check_receipt_movement_linked();
DROP TRIGGER stock_movement_receipt_kitchen_approval ON stock_movement;
DROP FUNCTION inventory_refuse_approval_item_receipt_movement();
DROP TRIGGER stock_movement_audit_approval_kitchen_stock_up ON stock_movement_audit;
DROP FUNCTION inventory_refuse_approval_item_kitchen_stock_up();
ALTER TABLE import_batch DROP CONSTRAINT import_batch_actor_role_check;
ALTER TABLE import_batch ADD CONSTRAINT import_batch_actor_role_check
  CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER'));

DROP TRIGGER stock_location_open_requisitions ON stock_location;
DROP FUNCTION inventory_block_deactivation_with_open_requisitions();
DROP TRIGGER stock_transfer_requisition_derived_status ON stock_transfer;
DROP TRIGGER stock_transfer_line_requisition_derived_status ON stock_transfer_line;
DROP TRIGGER stock_transfer_requisition_refresh ON stock_transfer;
DROP FUNCTION inventory_refresh_requisition_after_transfer_cancel();
DROP TRIGGER goods_receipt_line_kitchen_approval ON goods_receipt_line;
DROP FUNCTION inventory_refuse_approval_item_receipt_at_kitchen();
DROP TRIGGER stock_transfer_settlement_approval_excess ON stock_transfer_settlement;
DROP FUNCTION inventory_refuse_approval_item_excess();
DROP TRIGGER stock_transfer_settlement_a_lock_requisition ON stock_transfer_settlement;
DROP FUNCTION inventory_lock_requisition_for_transfer_cancel();

CREATE OR REPLACE FUNCTION inventory_validate_stock_transfer_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE from_branch text; to_branch text; sequence_value text;
BEGIN
  IF NEW.transfer_number IS NOT NULL THEN
    RAISE EXCEPTION 'Transfer number must be system generated';
  END IF;
  IF NEW.status <> 'SENT' OR NEW.status_reason IS NOT NULL THEN
    RAISE EXCEPTION 'A new stock transfer starts as SENT without a status reason';
  END IF;
  SELECT branch_id INTO from_branch FROM stock_location WHERE id = NEW.from_location_id;
  SELECT branch_id INTO to_branch FROM stock_location WHERE id = NEW.to_location_id;
  IF from_branch IS NULL OR from_branch IS DISTINCT FROM to_branch THEN
    RAISE EXCEPTION 'Transfer source and destination must be locations of the same branch';
  END IF;
  sequence_value := nextval('stock_transfer_no_seq')::text;
  NEW.transfer_number := 'TRF-' || lpad(sequence_value, greatest(6, length(sequence_value)), '0');
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION inventory_guard_stock_transfer_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE needed_kind text;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.transfer_number IS DISTINCT FROM OLD.transfer_number
    OR NEW.from_location_id IS DISTINCT FROM OLD.from_location_id OR NEW.to_location_id IS DISTINCT FROM OLD.to_location_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Stock transfer identity, locations and creation time are immutable';
  END IF;
  IF OLD.status <> 'SENT' THEN
    RAISE EXCEPTION 'A % stock transfer is final and cannot be changed', OLD.status;
  END IF;
  IF NEW.status = 'RECEIVED' THEN needed_kind := 'RECEIVE';
  ELSIF NEW.status = 'CANCELLED' THEN needed_kind := 'CANCEL';
  ELSE RAISE EXCEPTION 'A SENT stock transfer can only become RECEIVED or CANCELLED';
  END IF;
  IF EXISTS (
    SELECT 1 FROM stock_transfer_line l
    LEFT JOIN stock_transfer_settlement s ON s.stock_transfer_line_id = l.id
    WHERE l.stock_transfer_id = NEW.id AND (s.id IS NULL OR s.kind <> needed_kind)
  ) THEN
    RAISE EXCEPTION 'Every line needs a % settlement before the transfer becomes %', needed_kind, NEW.status;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION inventory_validate_stock_transfer_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t record; item_branch text; from_branch text; mv record;
BEGIN
  SELECT id, status, from_location_id, xmin INTO t FROM stock_transfer WHERE id = NEW.stock_transfer_id;
  IF t.id IS NULL OR t.status <> 'SENT' OR t.xmin <> pg_current_xact_id()::xid THEN
    RAISE EXCEPTION 'Transfer lines can only be added while creating the transfer';
  END IF;
  SELECT branch_id INTO item_branch FROM item_master WHERE id = NEW.item_id;
  SELECT branch_id INTO from_branch FROM stock_location WHERE id = t.from_location_id;
  IF item_branch IS DISTINCT FROM from_branch THEN
    RAISE EXCEPTION 'Transfer line item must belong to the transfer branch';
  END IF;
  SELECT movement_type, item_id, location_id, quantity_delta INTO mv FROM stock_movement WHERE id = NEW.out_movement_id;
  IF mv.movement_type IS DISTINCT FROM 'TRANSFER_OUT' OR mv.item_id IS DISTINCT FROM NEW.item_id
    OR mv.location_id IS DISTINCT FROM t.from_location_id OR mv.quantity_delta IS DISTINCT FROM -NEW.sent_quantity THEN
    RAISE EXCEPTION 'Transfer line must reference its own TRANSFER_OUT movement at the source location';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER stock_requisition_derived_status ON stock_requisition;
DROP TRIGGER stock_requisition_decision_derived_status ON stock_requisition_decision;
DROP TRIGGER stock_requisition_line_closure_derived_status ON stock_requisition_line_closure;
DROP FUNCTION inventory_check_requisition_status_trigger();
DROP FUNCTION inventory_check_requisition_status(uuid);

DROP FUNCTION inventory_refresh_requisition_status(uuid);
DROP FUNCTION inventory_requisition_derived_status(uuid);
DROP VIEW stock_requisition_line_progress;

-- Both link columns are NULL on every row here: no demand exists (checked above).
DROP INDEX stock_transfer_line_requisition_line_idx;
DROP INDEX stock_transfer_requisition_idx;
ALTER TABLE stock_transfer_line DROP COLUMN stock_requisition_line_id;
ALTER TABLE stock_transfer DROP COLUMN stock_requisition_id;

DROP TABLE stock_requisition_audit;
DROP TABLE stock_requisition_line_closure;
DROP FUNCTION inventory_validate_stock_requisition_line_closure();
DROP TABLE stock_requisition_decision;
DROP FUNCTION inventory_validate_stock_requisition_decision();
DROP TABLE stock_requisition_line;
DROP FUNCTION inventory_validate_stock_requisition_line();
DROP TABLE stock_requisition;
DROP FUNCTION inventory_guard_stock_requisition_update();
DROP FUNCTION inventory_validate_stock_requisition_insert();
DROP SEQUENCE stock_requisition_no_seq;
DROP FUNCTION inventory_is_into_kitchen(uuid, uuid);
DROP FUNCTION inventory_kitchen_of(uuid);
-- Every item has the setting off here (checked above).
ALTER TABLE item_master DROP COLUMN needs_kitchen_approval;
