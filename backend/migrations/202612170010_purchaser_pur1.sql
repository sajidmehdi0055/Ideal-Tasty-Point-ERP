-- Up Migration
-- PUR-1 (docs/engineering/pur-1-contract.md; plan docs/engineering/pos-kds-purchaser-plan.md
-- B.9 R-90 ... R-106, C.0, PUR-1, approved by the owner 2026-12-10; PKQ-12 ... PKQ-14
-- answered 2026-12-11; PKQ-77 ... PKQ-79 (PUR-1 O-1 ... O-3) answered 2026-12-13;
-- ADR-0020 D-05 and its update 2026-12-10; Security design review of 734701a
-- applied, contract 17; re-check of 084c1bd applied, contract 19):
-- role PURCHASER, the purchase order assignment (Inventory, additive), the
-- item's Urdu name (Inventory, additive, PKQ-78), purchaser purchases with
-- revisioned lines and bill photos, retry identities, audit, the live types
-- PURCHASER_PO and PURCHASER_PURCHASE (user scope; fail closed), the outbox /
-- notification entity types PURCHASE_ORDER and PURCHASER_PURCHASE, and the
-- starting permissions. No stock effect and no purchase record (R-82): only the
-- Store Keeper's goods receipt writes either; a purchase is RECEIVED only when a
-- goods receipt links it.
-- Additive: new tables, columns, functions and triggers; existing CHECKs are
-- widened (role and actor_role lists, PO audit actions, data_change and outbox
-- entity types); inventory_guard_purchase_order_update is re-created with every
-- existing rule unchanged after a new "live_version bump only" first block. No
-- existing row changes (new columns have constant defaults or are NULL).
-- Order: numbered after POS-4 (202612150010), POS-5 (202612160010) and RCP-1
-- (202612160030).
-- node-pg-migrate refuses a not-yet-run migration older than one already run,
-- and --check-order false is never used, so whichever slice lands second
-- renumbers above main's highest migration at merge time (contract 2.2).
-- Free text (PKQ-78, review MINOR-10): every stored free-text column refuses the
-- control characters, the line / paragraph separators and the bidi controls
-- (U+061C, U+202A-202E, U+2066-2069) in a CHECK; the API applies the full POS
-- text rules first (contract 3).

-- 1. Value lists widened in place (role PURCHASER; PO audit actions ASSIGN /
-- UNASSIGN; the new live, outbox and notification entity types). Each list is
-- read from the constraint as it is now and the new values are appended, so a
-- migration that ran before this one and widened the same list (POS-4's
-- POS_RIDER and POS_RIDER_HANDOVER, POS-5's values) keeps its values; a list is
-- never re-written from a fixed text here. Only this schema (current_schema())
-- is touched.
-- A Purchaser may act wherever an Owner grants him a permission (ADR-0015), so
-- every role list that accepts a Cashier accepts him too: every single-column
-- CHECK on a column whose name ends in _role (actor_role, proposed_role,
-- decided_role, recorded_role ...) that contains CASHIER, whichever migration
-- created it (re-check X-1). Each must be a plain value list, else this refuses.
DO $$
DECLARE
  c record;
  vals text[];
  v text;
  named integer := 0;
  audits integer := 0;
BEGIN
  FOR c IN
    SELECT con.oid, con.conrelid::regclass AS tbl, con.conname, x.col, x.add_values, true AS is_named
    FROM pg_constraint con
    JOIN (VALUES
      ('app_user_role_check', 'role', ARRAY['PURCHASER']),
      ('role_permission_role_check', 'role', ARRAY['PURCHASER']),
      ('purchase_order_audit_action_check', 'action', ARRAY['ASSIGN', 'UNASSIGN']),
      ('data_change_entity_type_check', 'entity_type', ARRAY['PURCHASER_PO', 'PURCHASER_PURCHASE']),
      ('outbox_event_entity_type_check', 'entity_type', ARRAY['PURCHASE_ORDER', 'PURCHASER_PURCHASE']),
      ('notification_entity_type_check', 'entity_type', ARRAY['PURCHASE_ORDER', 'PURCHASER_PURCHASE']),
      ('notification_action_entity_type_check', 'entity_type', ARRAY['PURCHASE_ORDER', 'PURCHASER_PURCHASE'])
    ) AS x(conname, col, add_values) ON x.conname = con.conname
    WHERE con.connamespace = current_schema()::regnamespace AND con.contype = 'c'
    UNION ALL
    SELECT con.oid, con.conrelid::regclass, con.conname, a.attname::text, ARRAY['PURCHASER'], false
    FROM pg_constraint con
    JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
    WHERE con.connamespace = current_schema()::regnamespace AND con.contype = 'c'
      AND cardinality(con.conkey) = 1 AND a.attname LIKE '%\_role'
      AND pg_get_constraintdef(con.oid) LIKE '%''CASHIER''%'
    ORDER BY 3
  LOOP
    IF pg_get_constraintdef(c.oid) !~ ('^CHECK \(\(' || c.col || ' = ANY \(ARRAY\[[^]]*\]\)\)\)$') THEN
      RAISE EXCEPTION 'Constraint % is not a plain value list: %', c.conname, pg_get_constraintdef(c.oid);
    END IF;
    SELECT array_agg(m.v[1] ORDER BY m.n) INTO vals
      FROM regexp_matches(pg_get_constraintdef(c.oid), '''([^'']+)''::text', 'g') WITH ORDINALITY AS m(v, n);
    FOREACH v IN ARRAY c.add_values LOOP
      IF v = ANY (vals) THEN
        RAISE EXCEPTION 'Constraint % already allows %', c.conname, v;
      END IF;
      vals := vals || v;
    END LOOP;
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK (%I IN (%s))', c.tbl, c.conname, c.conname, c.col,
      (SELECT string_agg(quote_literal(u.v), ', ' ORDER BY u.n) FROM unnest(vals) WITH ORDINALITY AS u(v, n)));
    IF c.is_named THEN named := named + 1; ELSE audits := audits + 1; END IF;
  END LOOP;
  IF named <> 7 THEN
    RAISE EXCEPTION 'Expected 7 value-list constraints to widen, found %', named;
  END IF;
  IF audits < 20 THEN
    RAISE EXCEPTION 'Expected at least 20 role lists with CASHIER, found %', audits;
  END IF;
END $$;

-- 2. Purchase order assignment (Inventory owns it; plan C.0.1, R-97). One
-- purchaser per PO; set, changed or removed only while the PO is open (the
-- existing guard refuses any change of a final PO). Audited as ASSIGN /
-- UNASSIGN. live_version: the PURCHASER_PO live row (section 6).
ALTER TABLE purchase_order ADD COLUMN assigned_purchaser_id uuid REFERENCES app_user (id) ON DELETE RESTRICT;
ALTER TABLE purchase_order ADD COLUMN assigned_at timestamptz;
ALTER TABLE purchase_order ADD COLUMN assigned_by uuid REFERENCES app_user (id) ON DELETE RESTRICT;
ALTER TABLE purchase_order ADD COLUMN live_version bigint NOT NULL DEFAULT 0 CHECK (live_version >= 0);
ALTER TABLE purchase_order ADD CONSTRAINT purchase_order_assignment_complete
  CHECK (num_nonnulls(assigned_purchaser_id, assigned_at, assigned_by) IN (0, 3));
CREATE INDEX purchase_order_assigned_idx ON purchase_order (assigned_purchaser_id, status) WHERE assigned_purchaser_id IS NOT NULL;


-- The assignee is an active PURCHASER of the PO's branch (API: 409
-- PURCHASER_NOT_ASSIGNABLE first; this is the backstop). assigned_at is
-- stamped here. Checked on insert and whenever the assignee changes.
CREATE FUNCTION inventory_validate_po_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.assigned_purchaser_id IS NOT DISTINCT FROM OLD.assigned_purchaser_id
     AND NEW.assigned_by IS NOT DISTINCT FROM OLD.assigned_by THEN
    NEW.assigned_at := OLD.assigned_at;
    RETURN NEW;
  END IF;
  IF NEW.assigned_purchaser_id IS NULL THEN
    NEW.assigned_at := NULL;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.assigned_purchaser_id AND u.active
                 AND u.role = 'PURCHASER' AND u.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'A purchase order can only be assigned to an active Purchaser of its branch';
  END IF;
  IF NEW.assigned_by IS NULL THEN
    RAISE EXCEPTION 'An assignment records who made it';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.assigned_by AND u.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'The user who assigns a purchase order must belong to its branch';
  END IF;
  NEW.assigned_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_order_validate_assignment BEFORE INSERT OR UPDATE OF assigned_purchaser_id, assigned_by, assigned_at
ON purchase_order FOR EACH ROW EXECUTE FUNCTION inventory_validate_po_assignment();

-- Re-created: a new first block (a live_version bump changes nothing else and
-- is allowed on a final PO too, like the L1 guards); every other rule exactly
-- as in 202609270002_inventory_s06_purchase_order.
CREATE OR REPLACE FUNCTION inventory_guard_purchase_order_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE has_receipts boolean; all_received boolean;
BEGIN
  IF NEW.live_version IS DISTINCT FROM OLD.live_version THEN
    IF NEW.live_version <= OLD.live_version THEN
      RAISE EXCEPTION 'live_version only grows';
    END IF;
    IF (to_jsonb(NEW) - 'live_version') IS DISTINCT FROM (to_jsonb(OLD) - 'live_version') THEN
      RAISE EXCEPTION 'A live_version bump changes nothing else';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.po_number IS DISTINCT FROM OLD.po_number
     OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Purchase order identity, branch and creation time are immutable';
  END IF;
  IF OLD.status IN ('RECEIVED', 'CLOSED', 'CANCELLED') THEN
    RAISE EXCEPTION 'A % purchase order is final and cannot be changed', OLD.status;
  END IF;
  IF OLD.status <> 'ISSUED' AND (NEW.supplier_id IS DISTINCT FROM OLD.supplier_id
       OR NEW.order_date IS DISTINCT FROM OLD.order_date OR NEW.revision IS DISTINCT FROM OLD.revision) THEN
    RAISE EXCEPTION 'A purchase order with receipts cannot be edited';
  END IF;
  IF NEW.revision IS DISTINCT FROM OLD.revision AND NEW.revision <> OLD.revision + 1 THEN
    RAISE EXCEPTION 'Purchase order revision can only advance by one';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'ISSUED' AND NEW.status IN ('PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED'))
    OR (OLD.status = 'PARTIALLY_RECEIVED' AND NEW.status IN ('RECEIVED', 'CLOSED'))) THEN
    RAISE EXCEPTION 'Invalid purchase order status change from % to %', OLD.status, NEW.status;
  END IF;
  SELECT EXISTS (SELECT 1 FROM goods_receipt WHERE purchase_order_id = NEW.id) INTO has_receipts;
  IF (NEW.status IN ('ISSUED', 'CANCELLED')) = has_receipts THEN
    RAISE EXCEPTION 'Purchase order status % does not match its receipts', NEW.status;
  END IF;
  IF NEW.status IN ('PARTIALLY_RECEIVED', 'RECEIVED') THEN
    SELECT bool_and(COALESCE(r.received, 0) >= l.ordered_quantity) INTO all_received
      FROM purchase_order_line l
      LEFT JOIN LATERAL (SELECT sum(grl.pack_quantity) AS received FROM goods_receipt_line grl
                         WHERE grl.purchase_order_line_id = l.id) r ON true
     WHERE l.purchase_order_id = NEW.id AND l.revision = NEW.revision;
    IF (NEW.status = 'RECEIVED') IS DISTINCT FROM COALESCE(all_received, false) THEN
      RAISE EXCEPTION 'Purchase order status % does not match its received quantities', NEW.status;
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- 2b. The item's Urdu name (Inventory owns it; PKQ-78 / PUR-1 O-2, owner 2026-12-13:
-- "English, item ke Urdu naam ke saath"). Optional; trimmed, 1 ... 120
-- characters, no control or bidi control character (the API applies the POS
-- Urdu-name rules first). Edited on the item screen with item.create /
-- item.edit; shown to the purchaser through read contracts 1b and 1c.
ALTER TABLE item_master ADD COLUMN name_ur text;
ALTER TABLE item_master ADD CONSTRAINT item_master_name_ur_text CHECK (name_ur IS NULL OR (name_ur = btrim(name_ur)
  AND char_length(name_ur) BETWEEN 1 AND 120 AND name_ur !~ '[\x01-\x1f\x7f-\x9f؜  ‪-‮⁦-⁩]'));

-- 3. Purchaser purchases (Purchaser module, backend/src/purchaser). One row
-- per shop bill. Status DRAFT -> SUBMITTED -> RECEIVED, or -> CANCELLED from
-- DRAFT or SUBMITTED. A draft save inserts a complete new line and photo set
-- with the next revision (lines and photo links are insert-only); the current
-- set is the header's revision. Never deleted.
CREATE FUNCTION purchaser_reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Purchaser records are never deleted and their history is never changed (% on %)', TG_OP, TG_TABLE_NAME;
END $$;

CREATE SEQUENCE purchaser_purchase_no_seq AS bigint START WITH 1 NO CYCLE;

CREATE TABLE purchaser_purchase (
  id uuid PRIMARY KEY,
  purchase_number text NOT NULL UNIQUE,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  purchase_order_id uuid NOT NULL REFERENCES purchase_order (id) ON DELETE RESTRICT,
  purchaser_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED', 'RECEIVED', 'CANCELLED')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  -- PKQ-13: a shop from the supplier list, or a typed name (kept as typed; no supplier is created).
  supplier_id uuid REFERENCES supplier_master (id) ON DELETE RESTRICT,
  shop_name text CHECK (shop_name IS NULL OR (shop_name = btrim(shop_name) AND char_length(shop_name) BETWEEN 2 AND 100)),
  bill_no text CHECK (bill_no IS NULL OR (bill_no = btrim(bill_no) AND char_length(bill_no) BETWEEN 1 AND 60)),
  purchased_on date NOT NULL,
  -- R-100 (PUR-2 hook): a purchase on credit at the shop does not reduce the advance.
  payment text NOT NULL DEFAULT 'CASH' CHECK (payment IN ('CASH', 'CREDIT')),
  -- PKQ-14: "Bill nahi mila" with a reason instead of a bill photo.
  no_bill boolean NOT NULL DEFAULT false,
  no_bill_reason text CHECK (no_bill_reason IS NULL OR (no_bill_reason = btrim(no_bill_reason) AND char_length(no_bill_reason) BETWEEN 3 AND 300)),
  -- R-99: another brand or pack than the PO line, or anything the store should know.
  note text CHECK (note IS NULL OR (note = btrim(note) AND char_length(note) BETWEEN 1 AND 500)),
  total numeric(14,2) NOT NULL DEFAULT 0 CHECK (total >= 0),
  submitted_at timestamptz,
  received_goods_receipt_id uuid REFERENCES goods_receipt (id) ON DELETE RESTRICT,
  received_at timestamptz,
  received_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  receive_source text CHECK (receive_source IN ('RECEIPT', 'MANAGER_LINK')),
  cancelled_at timestamptz,
  cancelled_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  cancel_reason text CHECK (cancel_reason IS NULL OR (cancel_reason = btrim(cancel_reason) AND char_length(cancel_reason) BETWEEN 3 AND 300)),
  live_version bigint NOT NULL DEFAULT 0 CHECK (live_version >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Review MINOR-10: no control, separator or bidi control character in any free text.
  CONSTRAINT purchaser_purchase_plain_text CHECK (
    concat_ws(' ', shop_name, bill_no, no_bill_reason, note, cancel_reason) !~ '[\x01-\x1f\x7f-\x9f؜  ‪-‮⁦-⁩]'),
  CONSTRAINT purchaser_purchase_one_shop CHECK (num_nonnulls(supplier_id, shop_name) <= 1),
  CONSTRAINT purchaser_purchase_submitted_shop CHECK (submitted_at IS NULL OR num_nonnulls(supplier_id, shop_name) = 1),
  CONSTRAINT purchaser_purchase_no_bill_reason CHECK (no_bill OR no_bill_reason IS NULL),
  CONSTRAINT purchaser_purchase_submitted_no_bill CHECK (submitted_at IS NULL OR NOT no_bill OR no_bill_reason IS NOT NULL),
  CONSTRAINT purchaser_purchase_state CHECK (CASE status
    WHEN 'DRAFT' THEN submitted_at IS NULL
      AND num_nonnulls(received_goods_receipt_id, received_at, received_by, receive_source, cancelled_at, cancelled_by, cancel_reason) = 0
    WHEN 'SUBMITTED' THEN submitted_at IS NOT NULL
      AND num_nonnulls(received_goods_receipt_id, received_at, received_by, receive_source, cancelled_at, cancelled_by, cancel_reason) = 0
    WHEN 'RECEIVED' THEN submitted_at IS NOT NULL
      AND num_nonnulls(received_goods_receipt_id, received_at, received_by, receive_source) = 4
      AND num_nonnulls(cancelled_at, cancelled_by, cancel_reason) = 0
    WHEN 'CANCELLED' THEN cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL
      AND num_nonnulls(received_goods_receipt_id, received_at, received_by, receive_source) = 0
      AND (submitted_at IS NULL OR cancel_reason IS NOT NULL)
  END)
);
CREATE INDEX purchaser_purchase_mine_idx ON purchaser_purchase (purchaser_id, created_at DESC, id DESC);
CREATE INDEX purchaser_purchase_po_idx ON purchaser_purchase (purchase_order_id) WHERE status IN ('SUBMITTED', 'RECEIVED');
CREATE INDEX purchaser_purchase_list_idx ON purchaser_purchase (branch_id, submitted_at DESC, id DESC) WHERE submitted_at IS NOT NULL;
CREATE INDEX purchaser_purchase_no_bill_idx ON purchaser_purchase (branch_id, submitted_at DESC, id DESC) WHERE no_bill AND submitted_at IS NOT NULL;
CREATE INDEX purchaser_purchase_receipt_idx ON purchaser_purchase (received_goods_receipt_id) WHERE received_goods_receipt_id IS NOT NULL;

-- Insert: always a DRAFT, revision 1, number from the sequence, on an open PO
-- of the same branch assigned to this purchaser. Every read of the PO in these
-- triggers takes FOR SHARE (review MINOR-4): an Inventory write that changes
-- the PO (FOR UPDATE: edit, assign, cancel, close, receipt) waits for this
-- transaction or this one waits for it, so the check holds at commit.
CREATE FUNCTION purchaser_check_purchase_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE po record; sequence_value text;
BEGIN
  IF NEW.purchase_number IS NOT NULL THEN
    RAISE EXCEPTION 'Purchase number must be system generated';
  END IF;
  IF NEW.status <> 'DRAFT' OR NEW.revision <> 1 OR NEW.live_version <> 0 OR NEW.submitted_at IS NOT NULL THEN
    RAISE EXCEPTION 'A new purchaser purchase starts as DRAFT, revision 1';
  END IF;
  SELECT branch_id, status, assigned_purchaser_id INTO po FROM purchase_order WHERE id = NEW.purchase_order_id FOR SHARE;
  IF po.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'A purchaser purchase belongs to the branch of its purchase order';
  END IF;
  IF po.status NOT IN ('ISSUED', 'PARTIALLY_RECEIVED') THEN
    RAISE EXCEPTION 'Purchases are recorded only against an open purchase order';
  END IF;
  IF po.assigned_purchaser_id IS DISTINCT FROM NEW.purchaser_id THEN
    RAISE EXCEPTION 'Purchases are recorded only against a purchase order assigned to the purchaser';
  END IF;
  sequence_value := nextval('purchaser_purchase_no_seq')::text;
  NEW.purchase_number := 'PUR-' || lpad(sequence_value, greatest(6, length(sequence_value)), '0');
  NEW.created_at := clock_timestamp();
  NEW.updated_at := NEW.created_at;
  RETURN NEW;
END $$;
CREATE TRIGGER purchaser_purchase_check_insert BEFORE INSERT ON purchaser_purchase
FOR EACH ROW EXECUTE FUNCTION purchaser_check_purchase_insert();

-- Update: a bump of live_version alone; a draft save (revision + 1); submit;
-- receive (link to a goods receipt); cancel. The times are stamped here (no
-- column grant). A draft save needs the PO open and still assigned to the
-- purchaser (review MINOR-5). Submit checks the whole purchase (R-103, R-98)
-- and the purchase date (PKQ-79 / PUR-1 O-3, owner 2026-12-13: "Haan, sirf 1-2 din
-- purani"): from Asia/Karachi today - 2 to today, measured at submit, and never
-- before the PO's order date.
CREATE FUNCTION purchaser_guard_purchase_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  po record; receipt record; line_count integer; line_total numeric; stale_lines integer; photo_count integer;
  karachi_today date := (now() AT TIME ZONE 'Asia/Karachi')::date;
  fixed_on_status text[] := ARRAY['status', 'updated_at', 'submitted_at', 'received_goods_receipt_id', 'received_at', 'received_by',
                                  'receive_source', 'cancelled_at', 'cancelled_by', 'cancel_reason'];
BEGIN
  IF NEW.live_version IS DISTINCT FROM OLD.live_version THEN
    IF NEW.live_version <= OLD.live_version THEN
      RAISE EXCEPTION 'live_version only grows';
    END IF;
    IF (to_jsonb(NEW) - 'live_version') IS DISTINCT FROM (to_jsonb(OLD) - 'live_version') THEN
      RAISE EXCEPTION 'A live_version bump changes nothing else';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.purchase_number IS DISTINCT FROM OLD.purchase_number
     OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.purchase_order_id IS DISTINCT FROM OLD.purchase_order_id
     OR NEW.purchaser_id IS DISTINCT FROM OLD.purchaser_id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Purchase identity, branch, purchase order, purchaser and creation time are immutable';
  END IF;
  IF OLD.status IN ('RECEIVED', 'CANCELLED') THEN
    RAISE EXCEPTION 'A % purchaser purchase is final and cannot be changed', OLD.status;
  END IF;
  NEW.updated_at := clock_timestamp();

  IF OLD.status = 'DRAFT' AND NEW.status = 'DRAFT' THEN
    IF NEW.revision <> OLD.revision + 1 THEN
      RAISE EXCEPTION 'A draft save advances the revision by one';
    END IF;
    SELECT status, assigned_purchaser_id INTO po FROM purchase_order WHERE id = NEW.purchase_order_id FOR SHARE;
    IF po.status NOT IN ('ISSUED', 'PARTIALLY_RECEIVED') THEN
      RAISE EXCEPTION 'A draft is saved only against an open purchase order';
    END IF;
    IF po.assigned_purchaser_id IS DISTINCT FROM NEW.purchaser_id THEN
      RAISE EXCEPTION 'A draft is saved only against a purchase order assigned to the purchaser';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = OLD.status THEN
    RAISE EXCEPTION 'A submitted purchase changes only by being received or cancelled';
  END IF;
  -- Every status change keeps the content and the revision.
  IF (to_jsonb(NEW) - fixed_on_status) IS DISTINCT FROM (to_jsonb(OLD) - fixed_on_status) THEN
    RAISE EXCEPTION 'A status change of a purchaser purchase changes nothing else';
  END IF;

  IF OLD.status = 'DRAFT' AND NEW.status = 'SUBMITTED' THEN
    NEW.submitted_at := clock_timestamp();
    SELECT status, assigned_purchaser_id, revision, order_date INTO po FROM purchase_order WHERE id = NEW.purchase_order_id FOR SHARE;
    IF po.status NOT IN ('ISSUED', 'PARTIALLY_RECEIVED') THEN
      RAISE EXCEPTION 'A purchase is submitted only against an open purchase order';
    END IF;
    IF po.assigned_purchaser_id IS DISTINCT FROM NEW.purchaser_id THEN
      RAISE EXCEPTION 'A purchase is submitted only against a purchase order assigned to the purchaser';
    END IF;
    IF NEW.purchased_on NOT BETWEEN karachi_today - 2 AND karachi_today THEN
      RAISE EXCEPTION 'The purchase date must be today or at most 2 days ago (Asia/Karachi)';
    END IF;
    IF NEW.purchased_on < po.order_date THEN
      RAISE EXCEPTION 'The purchase date cannot be before the purchase order date';
    END IF;
    SELECT count(*), COALESCE(sum(l.amount), 0), count(*) FILTER (WHERE pol.revision <> po.revision)
      INTO line_count, line_total, stale_lines
      FROM purchaser_purchase_line l JOIN purchase_order_line pol ON pol.id = l.purchase_order_line_id
     WHERE l.purchase_id = NEW.id AND l.revision = NEW.revision;
    IF line_count = 0 THEN
      RAISE EXCEPTION 'A purchase needs at least one line';
    END IF;
    IF stale_lines > 0 THEN
      RAISE EXCEPTION 'The purchase order was changed: every line must be a current line of the purchase order';
    END IF;
    IF line_total <> NEW.total THEN
      RAISE EXCEPTION 'The purchase total must be the sum of its line amounts';
    END IF;
    SELECT count(*) INTO photo_count FROM purchaser_purchase_photo WHERE purchase_id = NEW.id AND revision = NEW.revision;
    IF NOT NEW.no_bill AND photo_count = 0 THEN
      RAISE EXCEPTION 'A purchase needs a bill photo, or "Bill nahi mila" with a reason';
    END IF;
  ELSIF OLD.status = 'SUBMITTED' AND NEW.status = 'RECEIVED' THEN
    NEW.received_at := clock_timestamp();
    SELECT gr.purchase_order_id, sl.branch_id INTO receipt
      FROM goods_receipt gr JOIN stock_location sl ON sl.id = gr.location_id WHERE gr.id = NEW.received_goods_receipt_id;
    IF receipt.branch_id IS DISTINCT FROM NEW.branch_id THEN
      RAISE EXCEPTION 'A purchase is received by a goods receipt of its own branch';
    END IF;
    IF NEW.receive_source = 'RECEIPT' AND receipt.purchase_order_id IS DISTINCT FROM NEW.purchase_order_id THEN
      RAISE EXCEPTION 'A goods receipt receives only purchases of its own purchase order';
    END IF;
    IF NEW.receive_source = 'MANAGER_LINK' AND receipt.purchase_order_id IS NOT NULL
       AND receipt.purchase_order_id IS DISTINCT FROM NEW.purchase_order_id THEN
      RAISE EXCEPTION 'A purchase is linked to a receipt of its own purchase order or to a direct receipt';
    END IF;
  ELSIF NEW.status = 'CANCELLED' THEN
    NEW.cancelled_at := clock_timestamp();
  ELSE
    RAISE EXCEPTION 'A % purchaser purchase cannot become %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchaser_purchase_guard_update BEFORE UPDATE ON purchaser_purchase
FOR EACH ROW EXECUTE FUNCTION purchaser_guard_purchase_update();
CREATE TRIGGER purchaser_purchase_no_delete BEFORE DELETE ON purchaser_purchase
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_purchase_no_truncate BEFORE TRUNCATE ON purchaser_purchase
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();

-- Re-check N-7 (Master decision): once a purchase against a PO is SUBMITTED
-- or RECEIVED, the PO's order date no longer changes, so a submitted purchase
-- is never dated before its PO (API: 409 PO_DATE_LOCKED first). A submit holds
-- the PO FOR SHARE and an Inventory edit FOR UPDATE, so the two never cross.
CREATE FUNCTION purchaser_lock_po_order_date() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.order_date IS DISTINCT FROM OLD.order_date
     AND EXISTS (SELECT 1 FROM purchaser_purchase p WHERE p.purchase_order_id = NEW.id AND p.status IN ('SUBMITTED', 'RECEIVED')) THEN
    RAISE EXCEPTION 'The order date of a purchase order with submitted purchaser purchases cannot change';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_order_purchaser_date_lock BEFORE UPDATE OF order_date ON purchase_order
FOR EACH ROW EXECUTE FUNCTION purchaser_lock_po_order_date();

-- Lines: quantity in the PO line's pack (R-98), rate per pack in rupees,
-- amount = round(quantity x rate, 2). Only PO lines (no extra items).
CREATE TABLE purchaser_purchase_line (
  id uuid PRIMARY KEY,
  purchase_id uuid NOT NULL REFERENCES purchaser_purchase (id) ON DELETE RESTRICT,
  revision integer NOT NULL CHECK (revision > 0),
  line_no integer NOT NULL CHECK (line_no BETWEEN 1 AND 100),
  purchase_order_line_id uuid NOT NULL REFERENCES purchase_order_line (id) ON DELETE RESTRICT,
  pack_variant_id uuid NOT NULL REFERENCES pack_variant (id) ON DELETE RESTRICT,
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0 AND quantity <= 1000000),
  rate numeric(14,2) NOT NULL CHECK (rate > 0 AND rate <= 100000000),
  amount numeric(14,2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT purchaser_purchase_line_amount CHECK (amount = round(quantity * rate, 2)),
  UNIQUE (purchase_id, revision, line_no),
  UNIQUE (purchase_id, revision, pack_variant_id)
);
CREATE INDEX purchaser_purchase_line_po_line_idx ON purchaser_purchase_line (purchase_order_line_id);

CREATE FUNCTION purchaser_check_purchase_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE header record; po_line record;
BEGIN
  SELECT status, revision, purchase_order_id INTO header FROM purchaser_purchase WHERE id = NEW.purchase_id;
  IF header.status IS DISTINCT FROM 'DRAFT' OR NEW.revision IS DISTINCT FROM header.revision THEN
    RAISE EXCEPTION 'Purchase lines are added only to the current revision of a draft';
  END IF;
  SELECT purchase_order_id, pack_variant_id INTO po_line FROM purchase_order_line WHERE id = NEW.purchase_order_line_id;
  IF po_line.purchase_order_id IS DISTINCT FROM header.purchase_order_id THEN
    RAISE EXCEPTION 'A purchase line must be a line of the purchase''s purchase order';
  END IF;
  IF po_line.pack_variant_id IS DISTINCT FROM NEW.pack_variant_id THEN
    RAISE EXCEPTION 'A purchase line keeps the pack variant of its purchase order line';
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER purchaser_purchase_line_check BEFORE INSERT ON purchaser_purchase_line
FOR EACH ROW EXECUTE FUNCTION purchaser_check_purchase_line();
CREATE TRIGGER purchaser_purchase_line_immutable BEFORE UPDATE OR DELETE ON purchaser_purchase_line
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_purchase_line_no_truncate BEFORE TRUNCATE ON purchaser_purchase_line
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();

-- Bill photos: the file is on the server disk under PURCHASER_PHOTO_DIR at
-- storage_path; this row is its record (who, when, type, size, checksum of the
-- stored bytes). purchase_id is set once, by the uploader, to his own draft;
-- a photo never moves to another purchase. Never deleted.
CREATE TABLE purchaser_photo (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  uploaded_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  media_type text NOT NULL CHECK (media_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  original_size_bytes integer NOT NULL CHECK (original_size_bytes BETWEEN 1 AND 5242880),
  width integer NOT NULL CHECK (width BETWEEN 1 AND 12000),
  height integer NOT NULL CHECK (height BETWEEN 1 AND 12000),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_path text NOT NULL UNIQUE CHECK (storage_path ~ '^[0-9]{4}/[0-9]{2}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'),
  purchase_id uuid REFERENCES purchaser_purchase (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT purchaser_photo_stripped_not_larger CHECK (size_bytes <= original_size_bytes),
  CONSTRAINT purchaser_photo_pixels CHECK (width::bigint * height::bigint <= 40000000),
  CONSTRAINT purchaser_photo_path_is_id CHECK (storage_path LIKE '%/' || id::text || '.%'),
  -- Review MINOR-3: the file extension is the stored type.
  CONSTRAINT purchaser_photo_extension_is_type CHECK ((media_type, substring(storage_path FROM '\.([a-z]+)$'))
    IN (('image/jpeg', 'jpg'), ('image/png', 'png'), ('image/webp', 'webp'))),
  UNIQUE (branch_id, uploaded_by, request_key)
);
CREATE INDEX purchaser_photo_purchase_idx ON purchaser_photo (purchase_id) WHERE purchase_id IS NOT NULL;
CREATE INDEX purchaser_photo_uploader_idx ON purchaser_photo (uploaded_by, created_at);

-- Disk caps (review MAJOR-1). Upload: at most 150 MiB of original bytes per
-- uploader in any 24 hours (the API checks the same sum first: 409
-- PHOTO_DAILY_LIMIT); the per-uploader transaction lock makes the sum exact
-- under concurrent uploads (the API takes the same lock before its own caps).
-- Attach: at most 8 photos ever attached to one purchase, over all its
-- revisions (draft saves cannot pile up photos); the purchase row is locked
-- FOR UPDATE so two attaches cannot both pass the count.
CREATE FUNCTION purchaser_guard_photo() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE header record; day_bytes bigint; attached integer;
BEGIN
  -- Re-check N-2: the sum and the count below must see what the transaction
  -- that held the lock before committed; under REPEATABLE READ or SERIALIZABLE
  -- they would read an older snapshot. Both branches.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Bill photos are uploaded and attached only in READ COMMITTED transactions (now %)', current_setting('transaction_isolation');
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.purchase_id IS NOT NULL THEN
      RAISE EXCEPTION 'A photo is uploaded first and attached to a purchase afterwards';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.uploaded_by AND u.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'A photo belongs to the branch of its uploader';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('purchaser_photo_uploader:' || NEW.uploaded_by::text, 0));
    NEW.created_at := clock_timestamp();
    SELECT COALESCE(sum(original_size_bytes), 0) INTO day_bytes FROM purchaser_photo
     WHERE uploaded_by = NEW.uploaded_by AND created_at > NEW.created_at - interval '24 hours';
    IF day_bytes + NEW.original_size_bytes > 157286400 THEN
      RAISE EXCEPTION 'An uploader stores at most 150 MiB of photos in 24 hours';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'purchase_id') IS DISTINCT FROM (to_jsonb(OLD) - 'purchase_id') THEN
    RAISE EXCEPTION 'A photo record is immutable';
  END IF;
  IF OLD.purchase_id IS NOT NULL OR NEW.purchase_id IS NULL THEN
    RAISE EXCEPTION 'A photo is attached once and never moves to another purchase';
  END IF;
  SELECT status, purchaser_id, branch_id INTO header FROM purchaser_purchase WHERE id = NEW.purchase_id FOR UPDATE;
  IF header.status IS DISTINCT FROM 'DRAFT' OR header.purchaser_id IS DISTINCT FROM NEW.uploaded_by
     OR header.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'A photo is attached only by its uploader to his own draft purchase';
  END IF;
  SELECT count(*) INTO attached FROM purchaser_photo WHERE purchase_id = NEW.purchase_id;
  IF attached >= 8 THEN
    RAISE EXCEPTION 'A purchase has at most 8 photos attached over all its drafts';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchaser_photo_guard BEFORE INSERT OR UPDATE ON purchaser_photo
FOR EACH ROW EXECUTE FUNCTION purchaser_guard_photo();
CREATE TRIGGER purchaser_photo_no_delete BEFORE DELETE ON purchaser_photo
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_photo_no_truncate BEFORE TRUNCATE ON purchaser_photo
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();

-- The photos of each revision (at most 4: position 1..4), insert-only.
CREATE TABLE purchaser_purchase_photo (
  purchase_id uuid NOT NULL REFERENCES purchaser_purchase (id) ON DELETE RESTRICT,
  revision integer NOT NULL CHECK (revision > 0),
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 4),
  photo_id uuid NOT NULL REFERENCES purchaser_photo (id) ON DELETE RESTRICT,
  PRIMARY KEY (purchase_id, revision, position),
  UNIQUE (purchase_id, revision, photo_id)
);
CREATE INDEX purchaser_purchase_photo_photo_idx ON purchaser_purchase_photo (photo_id);

CREATE FUNCTION purchaser_check_purchase_photo() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE header record;
BEGIN
  SELECT status, revision INTO header FROM purchaser_purchase WHERE id = NEW.purchase_id;
  IF header.status IS DISTINCT FROM 'DRAFT' OR NEW.revision IS DISTINCT FROM header.revision THEN
    RAISE EXCEPTION 'Photos are added only to the current revision of a draft';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM purchaser_photo p WHERE p.id = NEW.photo_id AND p.purchase_id = NEW.purchase_id) THEN
    RAISE EXCEPTION 'A photo must be attached to the purchase before it is listed on it';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchaser_purchase_photo_check BEFORE INSERT ON purchaser_purchase_photo
FOR EACH ROW EXECUTE FUNCTION purchaser_check_purchase_photo();
CREATE TRIGGER purchaser_purchase_photo_immutable BEFORE UPDATE OR DELETE ON purchaser_purchase_photo
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_purchase_photo_no_truncate BEFORE TRUNCATE ON purchaser_purchase_photo
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();

-- 4. Retry identity of "record a purchase" (C.0.5), the goods_receipt_request pattern.
CREATE TABLE purchaser_purchase_request (
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  purchase_id uuid NOT NULL UNIQUE REFERENCES purchaser_purchase (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (branch_id, actor_id, request_key)
);
CREATE TRIGGER purchaser_purchase_request_immutable BEFORE UPDATE OR DELETE ON purchaser_purchase_request
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_purchase_request_no_truncate BEFORE TRUNCATE ON purchaser_purchase_request
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();

-- 5. Audit, in the same transaction as each change (before / after snapshots).
CREATE TABLE purchaser_purchase_audit (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  purchase_id uuid NOT NULL REFERENCES purchaser_purchase (id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('CREATE', 'SAVE', 'SUBMIT', 'RECEIVE', 'LINK', 'CANCEL')),
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  actor_role text NOT NULL CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'PURCHASER')),
  session_id text CHECK (session_id IS NULL OR length(session_id) BETWEEN 1 AND 100),
  goods_receipt_id uuid REFERENCES goods_receipt (id) ON DELETE RESTRICT,
  before_data jsonb,
  after_data jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((action = 'CREATE') = (before_data IS NULL)),
  CHECK ((action IN ('RECEIVE', 'LINK')) = (goods_receipt_id IS NOT NULL))
);
CREATE INDEX purchaser_purchase_audit_purchase_idx ON purchaser_purchase_audit (purchase_id, occurred_at);
CREATE TRIGGER purchaser_purchase_audit_immutable BEFORE UPDATE OR DELETE ON purchaser_purchase_audit
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_purchase_audit_no_truncate BEFORE TRUNCATE ON purchaser_purchase_audit
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();

-- 6. Live data: PURCHASER_PO (one row per PO and purchaser: the assigned PO
-- row, no prices, no stock; "assigned": false tells a purchaser the PO left
-- his list) and PURCHASER_PURCHASE (the purchase row without amounts, seen by
-- its purchaser and by purchaser.purchase.view_all holders). Both carry the
-- user they are scoped to; fail closed: the stream shows a user-scoped row
-- only as the contract (11) says.
ALTER TABLE data_change ADD COLUMN user_id uuid REFERENCES app_user (id) ON DELETE RESTRICT;
ALTER TABLE data_change ADD CONSTRAINT data_change_user_scope
  CHECK ((entity_type IN ('PURCHASER_PO', 'PURCHASER_PURCHASE')) = (user_id IS NOT NULL));
ALTER TABLE data_change ADD CONSTRAINT data_change_purchaser_po_permission
  CHECK (entity_type <> 'PURCHASER_PO' OR view_permission = 'purchaser.po.view');
ALTER TABLE data_change ADD CONSTRAINT data_change_purchaser_purchase_permission
  CHECK (entity_type <> 'PURCHASER_PURCHASE' OR view_permission = 'purchaser.purchase.view_all');
-- The user of a key never changes; a PURCHASER_PO row is the PO of its key
-- and says "assigned" exactly when that user is the PO's assignee now (a row
-- for a former assignee carries nothing but the PO id: nothing else leaks to
-- him); a PURCHASER_PURCHASE row is a submitted purchase of that user.
CREATE FUNCTION platform_guard_data_change_user() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'A data change keeps its user';
  END IF;
  IF NEW.entity_type = 'PURCHASER_PO' THEN
    IF NEW.entity_id IS NULL OR NEW.entity_key IS DISTINCT FROM (NEW.entity_id::text || ':' || NEW.user_id::text)
       OR jsonb_typeof(NEW.fields -> 'assigned') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'A PURCHASER_PO data change is keyed by purchase order and user and says whether it is assigned';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM purchase_order po WHERE po.id = NEW.entity_id AND po.branch_id = NEW.branch_id
                   AND (NEW.fields ->> 'assigned')::boolean = (po.assigned_purchaser_id IS NOT DISTINCT FROM NEW.user_id)) THEN
      RAISE EXCEPTION 'A PURCHASER_PO data change says "assigned" exactly when its user is the assignee';
    END IF;
    -- Re-check N-6: each row carries exactly its field set (has every key, and nothing else).
    IF NOT (NEW.fields ->> 'assigned')::boolean
       AND (NOT NEW.fields ?& ARRAY['purchase_order_id', 'assigned', 'live_version']
            OR (NEW.fields - ARRAY['purchase_order_id', 'assigned', 'live_version']) <> '{}'::jsonb) THEN
      RAISE EXCEPTION 'A PURCHASER_PO data change for a user who is not the assignee carries only the purchase order id';
    END IF;
    IF (NEW.fields ->> 'assigned')::boolean
       AND (NOT NEW.fields ?& ARRAY['purchase_order_id', 'po_number', 'supplier_name', 'order_date', 'status', 'assigned',
                                    'line_count', 'open_line_count', 'assigned_at', 'live_version']
            OR (NEW.fields - ARRAY['purchase_order_id', 'po_number', 'supplier_name', 'order_date', 'status', 'assigned',
                                   'line_count', 'open_line_count', 'assigned_at', 'live_version']) <> '{}'::jsonb) THEN
      RAISE EXCEPTION 'A PURCHASER_PO data change for the assignee carries exactly the fields of contract 10.1';
    END IF;
  ELSIF NEW.entity_type = 'PURCHASER_PURCHASE' THEN
    IF NOT EXISTS (SELECT 1 FROM purchaser_purchase p WHERE p.id = NEW.entity_id AND p.id::text = NEW.entity_key
                   AND p.branch_id = NEW.branch_id AND p.purchaser_id = NEW.user_id AND p.submitted_at IS NOT NULL) THEN
      RAISE EXCEPTION 'A PURCHASER_PURCHASE data change is a submitted purchase of its user';
    END IF;
    -- Review MINOR-9, re-check N-6: exactly the fields of contract 10.1 (an
    -- allowlist), so no amount, rate or typed reason travels on the live stream.
    IF NOT NEW.fields ?& ARRAY['id', 'purchase_number', 'purchase_order_id', 'po_number', 'purchaser_id', 'purchaser_name',
                               'shop_name', 'shop_typed', 'purchased_on', 'back_dated', 'status', 'no_bill', 'line_count',
                               'photo_count', 'submitted_at', 'received_at', 'live_version']
       OR (NEW.fields - ARRAY['id', 'purchase_number', 'purchase_order_id', 'po_number', 'purchaser_id', 'purchaser_name',
                              'shop_name', 'shop_typed', 'purchased_on', 'back_dated', 'status', 'no_bill', 'line_count',
                              'photo_count', 'submitted_at', 'received_at', 'live_version']) <> '{}'::jsonb THEN
      RAISE EXCEPTION 'A PURCHASER_PURCHASE data change carries exactly the fields of contract 10.1 (no amount, rate or typed reason)';
    END IF;
  END IF;
  -- Re-check N-6: no nested object or array in either purchaser row.
  IF NEW.entity_type IN ('PURCHASER_PO', 'PURCHASER_PURCHASE')
     AND EXISTS (SELECT 1 FROM jsonb_each(NEW.fields) AS f WHERE jsonb_typeof(f.value) IN ('object', 'array')) THEN
    RAISE EXCEPTION 'A purchaser data change carries no nested object or array';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER data_change_user_fixed BEFORE INSERT OR UPDATE ON data_change
FOR EACH ROW EXECUTE FUNCTION platform_guard_data_change_user();

-- 7. Outbox and notifications: po.assigned (entity PURCHASE_ORDER, to the
-- named assignee) and purchaser.purchase_submitted (entity PURCHASER_PURCHASE).
-- Both entity types were added to the outbox, notification and action lists in
-- section 1; ASSIGN / UNASSIGN to the PO audit actions and the two live types
-- to data_change there too.

-- 8. Permissions (contract section 4). Manager starts with every new code
-- (ADR-0015); Purchaser with the four codes the owner's answer gives him
-- (2026-12-10: sees his POs, records purchases, sees stock and prices);
-- Store Keeper, Kitchen, Cashier and Station with none. ON CONFLICT: an
-- Owner's earlier choice stays.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'po.assign'), ('MANAGER', 'purchaser.po.view'), ('MANAGER', 'purchaser.purchase.record'),
  ('MANAGER', 'purchaser.price.view'), ('MANAGER', 'purchaser.stock.view'), ('MANAGER', 'purchaser.purchase.view_all'),
  ('MANAGER', 'purchaser.purchase.manage'),
  ('PURCHASER', 'purchaser.po.view'), ('PURCHASER', 'purchaser.purchase.record'),
  ('PURCHASER', 'purchaser.price.view'), ('PURCHASER', 'purchaser.stock.view')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once any PUR-1 record exists: a purchaser
-- purchase, photo, retry identity or audit row; a PO assignment, an ASSIGN /
-- UNASSIGN audit row or a PO live version; a PURCHASER user or a row written by
-- one; a PURCHASER_PO / PURCHASER_PURCHASE data change; an outbox, notification
-- or action row of the new entity types; a per-user override of a PUR-1 code;
-- an item's Urdu name.
-- Otherwise it removes the PUR-1 objects and seeds and restores every previous
-- check and the previous purchase order guard exactly. The columns checked for
-- rows written by a Purchaser are read from the database: every column of this
-- schema whose name ends in _role (review MINOR-11, re-check X-1) -- a superset
-- of the role lists section 1 widened, so a role column another migration added
-- or left without a CHECK is covered too.
LOCK TABLE app_user, identity_audit, role_permission, user_permission_override, data_change, purchase_order, purchase_order_audit,
  outbox_event, notification, notification_action, purchaser_purchase, purchaser_photo, item_master IN SHARE MODE;
DO $$
DECLARE
  rc record;
  role_columns integer := 0;
  found boolean;
BEGIN
  IF EXISTS (SELECT 1 FROM item_master WHERE name_ur IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of PUR-1 refused: items have Urdu names';
  END IF;
  IF EXISTS (SELECT 1 FROM purchaser_purchase) OR EXISTS (SELECT 1 FROM purchaser_photo) THEN
    RAISE EXCEPTION 'Rollback of PUR-1 refused: purchaser purchases or bill photos exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM purchase_order WHERE assigned_purchaser_id IS NOT NULL OR live_version > 0)
     OR EXISTS (SELECT 1 FROM purchase_order_audit WHERE action IN ('ASSIGN', 'UNASSIGN')) THEN
    RAISE EXCEPTION 'Rollback of PUR-1 refused: purchase orders have been assigned to purchasers';
  END IF;
  IF EXISTS (SELECT 1 FROM app_user WHERE role = 'PURCHASER') THEN
    RAISE EXCEPTION 'Rollback of PUR-1 refused: Purchaser users exist; users are never deleted (ADR-0014)';
  END IF;
  FOR rc IN
    SELECT c.oid::regclass AS tbl, a.attname AS col FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
     WHERE c.relnamespace = current_schema()::regnamespace AND c.relkind IN ('r', 'p')
       AND a.attname LIKE '%\_role' AND a.attnum > 0 AND NOT a.attisdropped
     ORDER BY c.relname, a.attname
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE %I::text = ''PURCHASER'')', rc.tbl, rc.col) INTO found;
    IF found THEN
      RAISE EXCEPTION 'Rollback of PUR-1 refused: %.% has rows written by a Purchaser', rc.tbl, rc.col;
    END IF;
    role_columns := role_columns + 1;
  END LOOP;
  IF role_columns < 20 THEN
    RAISE EXCEPTION 'Expected at least 20 columns named *_role, found %', role_columns;
  END IF;
  IF EXISTS (SELECT 1 FROM data_change WHERE entity_type IN ('PURCHASER_PO', 'PURCHASER_PURCHASE') OR user_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of PUR-1 refused: purchaser data changes exist';
  END IF;
  IF EXISTS (SELECT 1 FROM outbox_event WHERE entity_type IN ('PURCHASE_ORDER', 'PURCHASER_PURCHASE'))
     OR EXISTS (SELECT 1 FROM notification WHERE entity_type IN ('PURCHASE_ORDER', 'PURCHASER_PURCHASE'))
     OR EXISTS (SELECT 1 FROM notification_action WHERE entity_type IN ('PURCHASE_ORDER', 'PURCHASER_PURCHASE')) THEN
    RAISE EXCEPTION 'Rollback of PUR-1 refused: purchaser events or notifications exist';
  END IF;
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN
       ('po.assign', 'purchaser.po.view', 'purchaser.purchase.record', 'purchaser.price.view', 'purchaser.stock.view',
        'purchaser.purchase.view_all', 'purchaser.purchase.manage')) THEN
    RAISE EXCEPTION 'Rollback of PUR-1 refused: per-user overrides of PUR-1 permissions exist; an Owner must remove them first';
  END IF;
END $$;

DELETE FROM role_permission WHERE role = 'PURCHASER' OR permission_code IN
  ('po.assign', 'purchaser.po.view', 'purchaser.purchase.record', 'purchaser.price.view', 'purchaser.stock.view',
   'purchaser.purchase.view_all', 'purchaser.purchase.manage');

DROP TRIGGER data_change_user_fixed ON data_change;
DROP FUNCTION platform_guard_data_change_user();
ALTER TABLE data_change DROP CONSTRAINT data_change_purchaser_purchase_permission;
ALTER TABLE data_change DROP CONSTRAINT data_change_purchaser_po_permission;
ALTER TABLE data_change DROP CONSTRAINT data_change_user_scope;
ALTER TABLE data_change DROP COLUMN user_id;

DROP TRIGGER purchase_order_purchaser_date_lock ON purchase_order;
DROP FUNCTION purchaser_lock_po_order_date();
DROP TABLE purchaser_purchase_audit;
DROP TABLE purchaser_purchase_request;
DROP TABLE purchaser_purchase_photo;
DROP TABLE purchaser_photo;
DROP TABLE purchaser_purchase_line;
DROP TABLE purchaser_purchase;
DROP SEQUENCE purchaser_purchase_no_seq;
DROP FUNCTION purchaser_check_purchase_photo();
DROP FUNCTION purchaser_guard_photo();
DROP FUNCTION purchaser_check_purchase_line();
DROP FUNCTION purchaser_guard_purchase_update();
DROP FUNCTION purchaser_check_purchase_insert();
DROP FUNCTION purchaser_reject_mutation();

CREATE OR REPLACE FUNCTION inventory_guard_purchase_order_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE has_receipts boolean; all_received boolean;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.po_number IS DISTINCT FROM OLD.po_number
     OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Purchase order identity, branch and creation time are immutable';
  END IF;
  IF OLD.status IN ('RECEIVED', 'CLOSED', 'CANCELLED') THEN
    RAISE EXCEPTION 'A % purchase order is final and cannot be changed', OLD.status;
  END IF;
  IF OLD.status <> 'ISSUED' AND (NEW.supplier_id IS DISTINCT FROM OLD.supplier_id
       OR NEW.order_date IS DISTINCT FROM OLD.order_date OR NEW.revision IS DISTINCT FROM OLD.revision) THEN
    RAISE EXCEPTION 'A purchase order with receipts cannot be edited';
  END IF;
  IF NEW.revision IS DISTINCT FROM OLD.revision AND NEW.revision <> OLD.revision + 1 THEN
    RAISE EXCEPTION 'Purchase order revision can only advance by one';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'ISSUED' AND NEW.status IN ('PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED'))
    OR (OLD.status = 'PARTIALLY_RECEIVED' AND NEW.status IN ('RECEIVED', 'CLOSED'))) THEN
    RAISE EXCEPTION 'Invalid purchase order status change from % to %', OLD.status, NEW.status;
  END IF;
  SELECT EXISTS (SELECT 1 FROM goods_receipt WHERE purchase_order_id = NEW.id) INTO has_receipts;
  IF (NEW.status IN ('ISSUED', 'CANCELLED')) = has_receipts THEN
    RAISE EXCEPTION 'Purchase order status % does not match its receipts', NEW.status;
  END IF;
  IF NEW.status IN ('PARTIALLY_RECEIVED', 'RECEIVED') THEN
    SELECT bool_and(COALESCE(r.received, 0) >= l.ordered_quantity) INTO all_received
      FROM purchase_order_line l
      LEFT JOIN LATERAL (SELECT sum(grl.pack_quantity) AS received FROM goods_receipt_line grl
                         WHERE grl.purchase_order_line_id = l.id) r ON true
     WHERE l.purchase_order_id = NEW.id AND l.revision = NEW.revision;
    IF (NEW.status = 'RECEIVED') IS DISTINCT FROM COALESCE(all_received, false) THEN
      RAISE EXCEPTION 'Purchase order status % does not match its received quantities', NEW.status;
    END IF;
  END IF;
  RETURN NEW;
END $$;
ALTER TABLE item_master DROP CONSTRAINT item_master_name_ur_text;
ALTER TABLE item_master DROP COLUMN name_ur;
DROP TRIGGER purchase_order_validate_assignment ON purchase_order;
DROP FUNCTION inventory_validate_po_assignment();
DROP INDEX purchase_order_assigned_idx;
ALTER TABLE purchase_order DROP CONSTRAINT purchase_order_assignment_complete;
ALTER TABLE purchase_order DROP COLUMN live_version;
ALTER TABLE purchase_order DROP COLUMN assigned_by;
ALTER TABLE purchase_order DROP COLUMN assigned_at;
ALTER TABLE purchase_order DROP COLUMN assigned_purchaser_id;

-- The value lists lose exactly the values section 1 added (every other value,
-- also those of other migrations, stays in its order).
DO $$
DECLARE
  c record;
  vals text[];
  named integer := 0;
BEGIN
  FOR c IN
    SELECT con.oid, con.conrelid::regclass AS tbl, con.conname, x.col, x.remove_values, true AS is_named
    FROM pg_constraint con
    JOIN (VALUES
      ('app_user_role_check', 'role', ARRAY['PURCHASER']),
      ('role_permission_role_check', 'role', ARRAY['PURCHASER']),
      ('purchase_order_audit_action_check', 'action', ARRAY['ASSIGN', 'UNASSIGN']),
      ('data_change_entity_type_check', 'entity_type', ARRAY['PURCHASER_PO', 'PURCHASER_PURCHASE']),
      ('outbox_event_entity_type_check', 'entity_type', ARRAY['PURCHASE_ORDER', 'PURCHASER_PURCHASE']),
      ('notification_entity_type_check', 'entity_type', ARRAY['PURCHASE_ORDER', 'PURCHASER_PURCHASE']),
      ('notification_action_entity_type_check', 'entity_type', ARRAY['PURCHASE_ORDER', 'PURCHASER_PURCHASE'])
    ) AS x(conname, col, remove_values) ON x.conname = con.conname
    WHERE con.connamespace = current_schema()::regnamespace AND con.contype = 'c'
    UNION ALL
    SELECT con.oid, con.conrelid::regclass, con.conname, a.attname::text, ARRAY['PURCHASER'], false
    FROM pg_constraint con
    JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
    WHERE con.connamespace = current_schema()::regnamespace AND con.contype = 'c'
      AND cardinality(con.conkey) = 1 AND a.attname LIKE '%\_role'
      AND pg_get_constraintdef(con.oid) LIKE '%''PURCHASER''%'
    ORDER BY 3
  LOOP
    SELECT array_agg(m.v[1] ORDER BY m.n) INTO vals
      FROM regexp_matches(pg_get_constraintdef(c.oid), '''([^'']+)''::text', 'g') WITH ORDINALITY AS m(v, n)
     WHERE NOT (m.v[1] = ANY (c.remove_values));
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK (%I IN (%s))', c.tbl, c.conname, c.conname, c.col,
      (SELECT string_agg(quote_literal(u.v), ', ' ORDER BY u.n) FROM unnest(vals) WITH ORDINALITY AS u(v, n)));
    IF c.is_named THEN named := named + 1; END IF;
  END LOOP;
  IF named <> 7 THEN
    RAISE EXCEPTION 'Expected 7 value-list constraints to narrow, found %', named;
  END IF;
END $$;
