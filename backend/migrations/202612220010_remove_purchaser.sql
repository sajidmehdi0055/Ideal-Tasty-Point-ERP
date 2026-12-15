-- Up Migration
-- Remove the Purchaser module (owner decision 2026-12-15, "Sab kuch, tables bhi
-- delete"): PUR-1 (purchaser phone app, assigned purchase orders, purchases
-- with bill photos) and PUR-2 (purchaser cash account, advances, settlement,
-- matching) are taken out completely, with their tables and data.
-- Dropped: every purchaser_* table, sequence, function and trigger; the Inventory
-- read functions inventory_po_line_received / inventory_po_line_details (used
-- only by the Purchaser module); purchase_order.assigned_purchaser_id /
-- assigned_at / assigned_by / live_version (live_version was bumped only for
-- the PURCHASER_PO live row) with their check, index, trigger and function, and
-- the purchase order guard goes back to its pre-PUR-1 text; data_change.user_id
-- (only the user-scoped purchaser live types used it) with its checks and guard,
-- and the PURCHASER_* live rows themselves (data_change is the latest state of a
-- list row, not history); the role grants and per-user overrides of the
-- purchaser permission codes and of po.assign, and every role grant of PURCHASER.
-- Kept on purpose:
-- * every shared value list stays as wide as it is (roles incl. PURCHASER, actor
--   roles, PO audit actions ASSIGN / UNASSIGN, data_change / outbox /
--   notification entity types): value lists are only widened, never narrowed;
-- * app_user rows with role PURCHASER (users are never deleted, ADR-0014); the
--   API gives such a user no permission;
-- * item_master.name_ur (a general item field, edited on the item screen);
-- * history: purchase_order_audit (incl. ASSIGN / UNASSIGN rows and snapshots),
--   identity_audit, outbox_event and notification rows are append-only and stay;
-- * POS money: the pos_cash_entry CASH_OUT rows a drawer advance wrote stay as
--   ordinary cash outs of their shift (only the purchaser side is dropped).
-- Bill photo FILES on disk are not touched by this migration; the deploy
-- scripts no longer manage the old folder (it can be removed by hand).
-- The Down recreates the dropped objects EMPTY (schema and starting
-- permissions only); the dropped data cannot come back except from a backup.

-- 1. PUR-2: cash account, settlements, matching, retry identities.
DROP FUNCTION inventory_po_line_details(text, uuid[]);
DROP FUNCTION inventory_po_line_received(text, date, date);
DROP TRIGGER data_change_purchaser_pur2 ON data_change;
DROP FUNCTION purchaser_guard_data_change_pur2();
DROP TRIGGER purchaser_purchase_cash_entries ON purchaser_purchase;
DROP FUNCTION purchaser_check_purchase_cash();
DROP TABLE purchaser_money_request;
DROP TABLE purchaser_match_review;
DROP TABLE purchaser_cash_entry;
DROP TABLE purchaser_settlement;
DROP TABLE purchaser_account;
DROP SEQUENCE purchaser_settlement_no_seq;
DROP FUNCTION purchaser_guard_match_review();
DROP FUNCTION purchaser_guard_cash_entry();
DROP FUNCTION purchaser_check_settlement_entry();
DROP FUNCTION purchaser_check_settlement();
DROP FUNCTION purchaser_guard_account();

-- 2. Live data: the purchaser rows (latest state only, not history; the
-- no-delete guard is suspended for this one statement), then the user scope.
ALTER TABLE data_change DISABLE TRIGGER data_change_no_delete;
DELETE FROM data_change
 WHERE entity_type IN ('PURCHASER_PO', 'PURCHASER_PURCHASE', 'PURCHASER_ACCOUNT', 'PURCHASER_MATCH') OR user_id IS NOT NULL;
ALTER TABLE data_change ENABLE TRIGGER data_change_no_delete;
DROP TRIGGER data_change_user_fixed ON data_change;
DROP FUNCTION platform_guard_data_change_user();
ALTER TABLE data_change DROP CONSTRAINT data_change_purchaser_purchase_permission;
ALTER TABLE data_change DROP CONSTRAINT data_change_purchaser_po_permission;
ALTER TABLE data_change DROP CONSTRAINT data_change_user_scope;
ALTER TABLE data_change DROP COLUMN user_id;

-- 3. PUR-1: purchases, lines, bill photo records, retry identities, audit.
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

-- 4. Purchase order assignment and live_version; the guard as before PUR-1
-- (202609270002_inventory_s06_purchase_order).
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
DROP TRIGGER purchase_order_validate_assignment ON purchase_order;
DROP FUNCTION inventory_validate_po_assignment();
DROP INDEX purchase_order_assigned_idx;
ALTER TABLE purchase_order DROP CONSTRAINT purchase_order_assignment_complete;
ALTER TABLE purchase_order DROP COLUMN live_version;
ALTER TABLE purchase_order DROP COLUMN assigned_by;
ALTER TABLE purchase_order DROP COLUMN assigned_at;
ALTER TABLE purchase_order DROP COLUMN assigned_purchaser_id;

-- 5. Permissions: the purchaser codes and po.assign leave the catalog; the
-- PURCHASER role keeps no grant. Owner-made choices for these codes go too.
DELETE FROM user_permission_override WHERE permission_code IN (
  'po.assign', 'purchaser.po.view', 'purchaser.purchase.record', 'purchaser.price.view', 'purchaser.stock.view',
  'purchaser.purchase.view_all', 'purchaser.purchase.manage', 'purchaser.account.own', 'purchaser.expense.record',
  'purchaser.account.view_all', 'purchaser.advance.give', 'purchaser.account.settle', 'purchaser.match.view',
  'purchaser.match.review', 'purchaser.advance.drawer'
);
DELETE FROM role_permission WHERE role = 'PURCHASER' OR permission_code IN (
  'po.assign', 'purchaser.po.view', 'purchaser.purchase.record', 'purchaser.price.view', 'purchaser.stock.view',
  'purchaser.purchase.view_all', 'purchaser.purchase.manage', 'purchaser.account.own', 'purchaser.expense.record',
  'purchaser.account.view_all', 'purchaser.advance.give', 'purchaser.account.settle', 'purchaser.match.view',
  'purchaser.match.review', 'purchaser.advance.drawer'
);

-- Down Migration
-- Recreates every object the Up dropped, EMPTY, exactly as PUR-1
-- (202612170010, sections 2 - 8 without 2b) and PUR-2 (202612190010, sections
-- 2 - 6 and 8 - 11, without the backfill) created them, plus their starting
-- role permissions. Purchases, photos, cash entries, settlements, reviews,
-- assignments, live rows and Owner overrides are NOT restored (only a backup
-- has them). Value lists, item_master.name_ur and history were never touched.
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


-- 2. Accounts. One row per Purchaser user (created here for every existing one
-- and by the service on first use); no amount: the balance is the sum of the
-- entries. The row is the account's lock (FOR UPDATE, contract 2.4) and holds
-- the PURCHASER_ACCOUNT live version.
CREATE TABLE purchaser_account (
  purchaser_id uuid PRIMARY KEY REFERENCES app_user (id) ON DELETE RESTRICT,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  live_version bigint NOT NULL DEFAULT 0 CHECK (live_version >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- 3. Settlements (R-95): cash returned by the purchaser or a shortfall paid to
-- him, never more than the balance; the rest carries forward. balance_before is
-- the sum at the moment (checked under the account lock); exactly one of
-- returned / paid is positive; one linked cash entry (deferred check).
CREATE SEQUENCE purchaser_settlement_no_seq AS bigint START WITH 1 NO CYCLE;
CREATE TABLE purchaser_settlement (
  id uuid PRIMARY KEY,
  settlement_number text NOT NULL UNIQUE,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  purchaser_id uuid NOT NULL REFERENCES purchaser_account (purchaser_id) ON DELETE RESTRICT,
  balance_before numeric(14,2) NOT NULL,
  returned_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (returned_amount >= 0),
  paid_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  balance_after numeric(14,2) NOT NULL,
  note text CHECK (note IS NULL OR (note = btrim(note) AND char_length(note) BETWEEN 1 AND 300)),
  settled_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT purchaser_settlement_plain_text CHECK (COALESCE(note, '') !~ '[\x01-\x1f\x7f-\x9f؜  ‪-‮⁦-⁩]'),
  CONSTRAINT purchaser_settlement_one_direction CHECK ((returned_amount > 0) <> (paid_amount > 0)),
  CONSTRAINT purchaser_settlement_within_balance CHECK (returned_amount <= greatest(balance_before, 0)
    AND paid_amount <= greatest(-balance_before, 0)),
  CONSTRAINT purchaser_settlement_after CHECK (balance_after = balance_before - returned_amount + paid_amount),
  CONSTRAINT purchaser_settlement_not_own CHECK (settled_by <> purchaser_id)
);
CREATE INDEX purchaser_settlement_account_idx ON purchaser_settlement (purchaser_id, created_at DESC, id DESC);

-- 4. Cash entries: append-only, signed (contract 2.1). origin MIGRATION only
-- for the rows of section 7. The rules by kind are here; the cross-table rules
-- are in the insert guard (section 8).
CREATE TABLE purchaser_cash_entry (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  purchaser_id uuid NOT NULL REFERENCES purchaser_account (purchaser_id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('ADVANCE', 'PURCHASE', 'PURCHASE_CANCELLED', 'EXPENSE', 'RETURNED', 'PAID_TO_PURCHASER',
    'ADJUSTMENT')),
  amount numeric(14,2) NOT NULL CHECK (amount <> 0),
  entry_date date NOT NULL,
  -- PKQ-15 / PKQ-83: where the advance's cash came from.
  source text CHECK (source IN ('HAND', 'POS_DRAWER')),
  pos_cash_entry_id uuid UNIQUE REFERENCES pos_cash_entry (id) ON DELETE RESTRICT,
  purchase_id uuid REFERENCES purchaser_purchase (id) ON DELETE RESTRICT,
  settlement_id uuid UNIQUE REFERENCES purchaser_settlement (id) ON DELETE RESTRICT,
  purchase_order_line_id uuid REFERENCES purchase_order_line (id) ON DELETE RESTRICT,
  reason text CHECK (reason IS NULL OR (reason = btrim(reason) AND char_length(reason) BETWEEN 3 AND 300)),
  origin text NOT NULL DEFAULT 'APP' CHECK (origin IN ('APP', 'MIGRATION')),
  recorded_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  recorded_role text NOT NULL CHECK (recorded_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'PURCHASER')),
  session_id text CHECK (session_id IS NULL OR length(session_id) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT purchaser_cash_entry_plain_text CHECK (COALESCE(reason, '') !~ '[\x01-\x1f\x7f-\x9f؜  ‪-‮⁦-⁩]'),
  CONSTRAINT purchaser_cash_entry_by_kind CHECK (CASE kind
    WHEN 'ADVANCE' THEN amount > 0 AND source IS NOT NULL AND (source = 'POS_DRAWER') = (pos_cash_entry_id IS NOT NULL)
      AND num_nonnulls(purchase_id, settlement_id, purchase_order_line_id) = 0 AND recorded_by <> purchaser_id
    WHEN 'PURCHASE' THEN amount < 0 AND purchase_id IS NOT NULL AND recorded_by = purchaser_id
      AND num_nonnulls(source, pos_cash_entry_id, settlement_id, purchase_order_line_id, reason) = 0
    WHEN 'PURCHASE_CANCELLED' THEN amount > 0 AND purchase_id IS NOT NULL
      AND num_nonnulls(source, pos_cash_entry_id, settlement_id, purchase_order_line_id, reason) = 0
    WHEN 'EXPENSE' THEN amount < 0 AND reason IS NOT NULL AND recorded_by = purchaser_id
      AND num_nonnulls(source, pos_cash_entry_id, purchase_id, settlement_id, purchase_order_line_id) = 0
    WHEN 'RETURNED' THEN amount < 0 AND settlement_id IS NOT NULL AND recorded_by <> purchaser_id
      AND num_nonnulls(source, pos_cash_entry_id, purchase_id, purchase_order_line_id, reason) = 0
    WHEN 'PAID_TO_PURCHASER' THEN amount > 0 AND settlement_id IS NOT NULL AND recorded_by <> purchaser_id
      AND num_nonnulls(source, pos_cash_entry_id, purchase_id, purchase_order_line_id, reason) = 0
    ELSE reason IS NOT NULL AND recorded_by <> purchaser_id
      AND num_nonnulls(source, pos_cash_entry_id, purchase_id, settlement_id) = 0
  END)
);
CREATE INDEX purchaser_cash_entry_account_idx ON purchaser_cash_entry (purchaser_id, created_at DESC, id DESC);
CREATE UNIQUE INDEX purchaser_cash_entry_one_purchase ON purchaser_cash_entry (purchase_id) WHERE kind = 'PURCHASE';
CREATE UNIQUE INDEX purchaser_cash_entry_one_cancel ON purchaser_cash_entry (purchase_id) WHERE kind = 'PURCHASE_CANCELLED';
CREATE INDEX purchaser_cash_entry_po_line_idx ON purchaser_cash_entry (purchase_order_line_id) WHERE purchase_order_line_id IS NOT NULL;

-- 5. Match reviews (PKQ-16): append-only; the latest review of
-- a PO line counts. The figures are those the reviewer saw (a record of the
-- decision); matching itself is derived, never stored (contract 6.4).
CREATE TABLE purchaser_match_review (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  purchase_order_id uuid NOT NULL REFERENCES purchase_order (id) ON DELETE RESTRICT,
  purchase_order_line_id uuid NOT NULL REFERENCES purchase_order_line (id) ON DELETE RESTRICT,
  outcome text NOT NULL CHECK (outcome IN ('ACCEPTED', 'ADJUSTED')),
  ordered_quantity numeric(18,6) NOT NULL CHECK (ordered_quantity > 0),
  bought_quantity numeric(18,6) NOT NULL CHECK (bought_quantity >= 0),
  received_quantity numeric(18,6) NOT NULL CHECK (received_quantity >= 0),
  purchaser_amount numeric(14,2) NOT NULL CHECK (purchaser_amount >= 0),
  store_amount numeric(14,2) NOT NULL CHECK (store_amount >= 0),
  note text CHECK (note IS NULL OR (note = btrim(note) AND char_length(note) BETWEEN 1 AND 300)),
  cash_entry_id uuid UNIQUE REFERENCES purchaser_cash_entry (id) ON DELETE RESTRICT,
  reviewed_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  reviewed_role text NOT NULL CHECK (reviewed_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'PURCHASER')),
  session_id text CHECK (session_id IS NULL OR length(session_id) BETWEEN 1 AND 100),
  reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT purchaser_match_review_plain_text CHECK (COALESCE(note, '') !~ '[\x01-\x1f\x7f-\x9f؜  ‪-‮⁦-⁩]'),
  CONSTRAINT purchaser_match_review_entry CHECK ((outcome = 'ADJUSTED') = (cash_entry_id IS NOT NULL))
);
CREATE INDEX purchaser_match_review_line_idx ON purchaser_match_review (purchase_order_line_id, reviewed_at DESC, id DESC);

-- 6. Retry identity of every money POST (C.0.5; the purchaser_purchase_request pattern).
CREATE TABLE purchaser_money_request (
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  action text NOT NULL CHECK (action IN ('ADVANCE', 'EXPENSE', 'SETTLEMENT', 'ADJUSTMENT', 'MATCH_REVIEW')),
  result_id uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (branch_id, actor_id, request_key)
);

-- 8. Guards (created after the backfill).
-- 8a. Account: inserted only for a Purchaser of its branch; afterwards only a
-- live_version bump; never deleted.
CREATE FUNCTION purchaser_guard_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.live_version <> 0 OR NOT EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.purchaser_id AND u.role = 'PURCHASER'
                                            AND u.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'A purchaser account belongs to a Purchaser of its branch';
    END IF;
    NEW.created_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.live_version <= OLD.live_version
     OR (to_jsonb(NEW) - 'live_version') IS DISTINCT FROM (to_jsonb(OLD) - 'live_version') THEN
    RAISE EXCEPTION 'A purchaser account only bumps its live_version';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchaser_account_guard BEFORE INSERT OR UPDATE ON purchaser_account
FOR EACH ROW EXECUTE FUNCTION purchaser_guard_account();
CREATE TRIGGER purchaser_account_no_delete BEFORE DELETE ON purchaser_account
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_account_no_truncate BEFORE TRUNCATE ON purchaser_account
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();

-- 8b. Settlement insert: account locked FOR UPDATE; balance_before = the sum
-- now; the settler is a non-Purchaser user of the branch (contract 3); number
-- from the sequence; time stamped.
CREATE FUNCTION purchaser_check_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE acct record; balance numeric(14,2); sequence_value text;
BEGIN
  IF NEW.settlement_number IS NOT NULL THEN
    RAISE EXCEPTION 'Settlement number must be system generated';
  END IF;
  SELECT branch_id INTO acct FROM purchaser_account WHERE purchaser_id = NEW.purchaser_id FOR UPDATE;
  IF acct.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'A settlement belongs to the branch of its account';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.settled_by AND u.branch_id = NEW.branch_id
                 AND u.role NOT IN ('PURCHASER', 'STATION')) THEN
    RAISE EXCEPTION 'A settlement is recorded by a user of the branch who is not a Purchaser';
  END IF;
  SELECT COALESCE(sum(amount), 0) INTO balance FROM purchaser_cash_entry WHERE purchaser_id = NEW.purchaser_id;
  IF NEW.balance_before IS DISTINCT FROM balance THEN
    RAISE EXCEPTION 'The balance before a settlement is the account balance (%)', balance;
  END IF;
  sequence_value := nextval('purchaser_settlement_no_seq')::text;
  NEW.settlement_number := 'SET-' || lpad(sequence_value, greatest(6, length(sequence_value)), '0');
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER purchaser_settlement_check BEFORE INSERT ON purchaser_settlement
FOR EACH ROW EXECUTE FUNCTION purchaser_check_settlement();
CREATE TRIGGER purchaser_settlement_immutable BEFORE UPDATE OR DELETE ON purchaser_settlement
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_settlement_no_truncate BEFORE TRUNCATE ON purchaser_settlement
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();
-- At commit: a settlement has its one cash entry.
CREATE FUNCTION purchaser_check_settlement_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM purchaser_cash_entry e WHERE e.settlement_id = NEW.id) THEN
    RAISE EXCEPTION 'Settlement % has no cash entry', NEW.settlement_number;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER purchaser_settlement_has_entry AFTER INSERT ON purchaser_settlement
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION purchaser_check_settlement_entry();

-- 8c. Cash entry insert: account locked FOR UPDATE (the same lock as every
-- money action); role stamped from app_user; a Purchaser never records an
-- advance, settlement or adjustment (contract 3, DEFAULT: for any account);
-- dates stamped (Asia/Karachi) except a purchase's own date and an expense's
-- chosen date (today - 2 ... today); the links agree with their records.
CREATE FUNCTION purchaser_guard_cash_entry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  acct record; actor record; holder record; p record; s record;
  today date := (now() AT TIME ZONE 'Asia/Karachi')::date;
BEGIN
  IF NEW.origin IS DISTINCT FROM 'APP' THEN
    RAISE EXCEPTION 'Only the PUR-2 migration wrote MIGRATION entries';
  END IF;
  SELECT branch_id INTO acct FROM purchaser_account WHERE purchaser_id = NEW.purchaser_id FOR UPDATE;
  IF acct.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'A cash entry belongs to the branch of its account';
  END IF;
  SELECT role, branch_id INTO actor FROM app_user WHERE id = NEW.recorded_by;
  IF actor.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'A cash entry is recorded by a user of its branch';
  END IF;
  NEW.recorded_role := actor.role;
  IF NEW.kind IN ('ADVANCE', 'RETURNED', 'PAID_TO_PURCHASER', 'ADJUSTMENT') THEN
    IF actor.role = 'PURCHASER' THEN
      RAISE EXCEPTION 'A Purchaser never records an advance, a settlement or an adjustment';
    END IF;
    NEW.entry_date := today;
  END IF;
  IF NEW.kind = 'ADVANCE' THEN
    -- PKQ-15 / PKQ-83: hand advance by Owner / Manager; drawer advance by
    -- Owner / Manager / Cashier, whatever the matrix says (contract 3, 16 O-7).
    -- The drawer check reads pos_cash_entry (read only; MODULE-BOUNDARIES B-1).
    IF NOT (actor.role IN ('OWNER', 'MANAGER') OR (actor.role = 'CASHIER' AND NEW.source = 'POS_DRAWER')) THEN
      RAISE EXCEPTION 'A hand advance is given by an Owner or Manager; a drawer advance also by a Cashier';
    END IF;
    SELECT active, role INTO holder FROM app_user WHERE id = NEW.purchaser_id;
    IF holder.active IS DISTINCT FROM true OR holder.role IS DISTINCT FROM 'PURCHASER' THEN
      RAISE EXCEPTION 'An advance is given only to an active Purchaser';
    END IF;
    IF NEW.source = 'POS_DRAWER' AND NOT EXISTS (
         SELECT 1 FROM pos_cash_entry c WHERE c.id = NEW.pos_cash_entry_id AND c.kind = 'CASH_OUT' AND c.amount = -NEW.amount
           AND c.created_by = NEW.recorded_by AND c.branch_id = NEW.branch_id
           AND c.request_key = 'pur-adv-' || NEW.id::text) THEN
      RAISE EXCEPTION 'A drawer advance is the CASH_OUT of the giver''s own shift written for this entry, at its amount';
    END IF;
  ELSIF NEW.kind IN ('PURCHASE', 'PURCHASE_CANCELLED') THEN
    SELECT purchaser_id, branch_id, status, payment, total, purchased_on, submitted_at INTO p
      FROM purchaser_purchase WHERE id = NEW.purchase_id;
    IF p.purchaser_id IS DISTINCT FROM NEW.purchaser_id OR p.branch_id IS DISTINCT FROM NEW.branch_id
       OR p.payment IS DISTINCT FROM 'CASH' OR p.submitted_at IS NULL THEN
      RAISE EXCEPTION 'A purchase entry is a submitted cash purchase of this purchaser';
    END IF;
    IF NEW.kind = 'PURCHASE' AND (p.status IS DISTINCT FROM 'SUBMITTED' OR NEW.amount <> -p.total
                                  OR NEW.entry_date IS DISTINCT FROM p.purchased_on) THEN
      RAISE EXCEPTION 'A PURCHASE entry is written at submit, for minus the total, on the purchase date';
    END IF;
    IF NEW.kind = 'PURCHASE_CANCELLED' THEN
      IF p.status IS DISTINCT FROM 'CANCELLED' OR NEW.amount <> p.total
         OR NOT EXISTS (SELECT 1 FROM purchaser_cash_entry e WHERE e.purchase_id = NEW.purchase_id AND e.kind = 'PURCHASE') THEN
        RAISE EXCEPTION 'A PURCHASE_CANCELLED entry gives back the PURCHASE entry of a cancelled purchase';
      END IF;
      NEW.entry_date := today;
    END IF;
  ELSIF NEW.kind = 'EXPENSE' THEN
    IF NEW.entry_date < today - 2 OR NEW.entry_date > today THEN
      RAISE EXCEPTION 'An expense is dated from today - 2 to today';
    END IF;
  ELSIF NEW.kind IN ('RETURNED', 'PAID_TO_PURCHASER') THEN
    SELECT purchaser_id, returned_amount, paid_amount, settled_by INTO s FROM purchaser_settlement WHERE id = NEW.settlement_id;
    IF s.purchaser_id IS DISTINCT FROM NEW.purchaser_id OR s.settled_by IS DISTINCT FROM NEW.recorded_by
       OR (NEW.kind = 'RETURNED' AND NEW.amount <> -s.returned_amount)
       OR (NEW.kind = 'PAID_TO_PURCHASER' AND NEW.amount <> s.paid_amount) THEN
      RAISE EXCEPTION 'A settlement entry carries its settlement''s amount, purchaser and settler';
    END IF;
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER purchaser_cash_entry_guard BEFORE INSERT ON purchaser_cash_entry
FOR EACH ROW EXECUTE FUNCTION purchaser_guard_cash_entry();
CREATE TRIGGER purchaser_cash_entry_immutable BEFORE UPDATE OR DELETE ON purchaser_cash_entry
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_cash_entry_no_truncate BEFORE TRUNCATE ON purchaser_cash_entry
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();

-- 8d. At commit: every purchase has exactly its cash entries (R-100): one
-- PURCHASE for a submitted cash purchase with a total, one PURCHASE_CANCELLED
-- more when it was cancelled after submit; none for credit or drafts.
CREATE FUNCTION purchaser_check_purchase_cash() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p record; bought integer; undone integer; counts boolean;
BEGIN
  SELECT status, payment, submitted_at, total INTO p FROM purchaser_purchase WHERE id = NEW.id;
  counts := p.payment = 'CASH' AND p.submitted_at IS NOT NULL AND p.total > 0;
  SELECT count(*) FILTER (WHERE kind = 'PURCHASE'), count(*) FILTER (WHERE kind = 'PURCHASE_CANCELLED')
    INTO bought, undone FROM purchaser_cash_entry WHERE purchase_id = NEW.id;
  IF bought <> (CASE WHEN counts THEN 1 ELSE 0 END)
     OR undone <> (CASE WHEN counts AND p.status = 'CANCELLED' THEN 1 ELSE 0 END) THEN
    RAISE EXCEPTION 'Purchase % does not have exactly its cash entries', NEW.id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER purchaser_purchase_cash_entries AFTER INSERT OR UPDATE ON purchaser_purchase
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION purchaser_check_purchase_cash();

-- 8e. Match review insert: the line's lock (the API takes it first); the line
-- belongs to the PO and branch; the reviewer is a non-Purchaser of the branch
-- (role stamped); an ADJUSTED review links the reviewer's own ADJUSTMENT entry
-- for this line.
CREATE FUNCTION purchaser_guard_match_review() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor record; e record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('purchaser_match:' || NEW.purchase_order_line_id::text, 0));
  IF NOT EXISTS (SELECT 1 FROM purchase_order_line l JOIN purchase_order po ON po.id = l.purchase_order_id
                 WHERE l.id = NEW.purchase_order_line_id AND po.id = NEW.purchase_order_id AND po.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'A match review is on a line of a purchase order of its branch';
  END IF;
  SELECT role, branch_id INTO actor FROM app_user WHERE id = NEW.reviewed_by;
  IF actor.branch_id IS DISTINCT FROM NEW.branch_id OR actor.role = 'PURCHASER' THEN
    RAISE EXCEPTION 'A match review is recorded by a user of the branch who is not a Purchaser';
  END IF;
  NEW.reviewed_role := actor.role;
  IF NEW.cash_entry_id IS NOT NULL THEN
    SELECT kind, recorded_by, purchase_order_line_id INTO e FROM purchaser_cash_entry WHERE id = NEW.cash_entry_id;
    IF e.kind IS DISTINCT FROM 'ADJUSTMENT' OR e.recorded_by IS DISTINCT FROM NEW.reviewed_by
       OR e.purchase_order_line_id IS DISTINCT FROM NEW.purchase_order_line_id THEN
      RAISE EXCEPTION 'An ADJUSTED review links the reviewer''s adjustment of this line';
    END IF;
  END IF;
  NEW.reviewed_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER purchaser_match_review_guard BEFORE INSERT ON purchaser_match_review
FOR EACH ROW EXECUTE FUNCTION purchaser_guard_match_review();
CREATE TRIGGER purchaser_match_review_immutable BEFORE UPDATE OR DELETE ON purchaser_match_review
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_match_review_no_truncate BEFORE TRUNCATE ON purchaser_match_review
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();

CREATE TRIGGER purchaser_money_request_immutable BEFORE UPDATE OR DELETE ON purchaser_money_request
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_money_request_no_truncate BEFORE TRUNCATE ON purchaser_money_request
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();

-- 9. Live data (contract 10): PURCHASER_ACCOUNT is user-scoped (the account
-- holder) like the PUR-1 types; PURCHASER_MATCH is branch-wide. Neither carries
-- an amount or a quantity: exactly the keys below, scalars only.
ALTER TABLE data_change DROP CONSTRAINT data_change_user_scope;
ALTER TABLE data_change ADD CONSTRAINT data_change_user_scope
  CHECK ((entity_type IN ('PURCHASER_PO', 'PURCHASER_PURCHASE', 'PURCHASER_ACCOUNT')) = (user_id IS NOT NULL));
CREATE FUNCTION purchaser_guard_data_change_pur2() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE keys text[];
BEGIN
  IF NEW.entity_type = 'PURCHASER_ACCOUNT' THEN
    IF NEW.entity_id IS NULL OR NEW.user_id IS DISTINCT FROM NEW.entity_id OR NEW.entity_key IS DISTINCT FROM NEW.entity_id::text
       OR NEW.view_permission IS DISTINCT FROM 'purchaser.account.view_all'
       OR NOT EXISTS (SELECT 1 FROM purchaser_account a WHERE a.purchaser_id = NEW.entity_id AND a.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'A PURCHASER_ACCOUNT data change is keyed and scoped by its purchaser';
    END IF;
    keys := ARRAY['purchaser_id', 'purchaser_name', 'entry_count', 'last_entry_at', 'live_version'];
  ELSIF NEW.entity_type = 'PURCHASER_MATCH' THEN
    IF NEW.entity_id IS NULL OR NEW.entity_key IS DISTINCT FROM NEW.entity_id::text
       OR NEW.view_permission IS DISTINCT FROM 'purchaser.match.view'
       OR NOT EXISTS (SELECT 1 FROM purchaser_match_review r WHERE r.purchase_order_line_id = NEW.entity_id
                      AND r.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'A PURCHASER_MATCH data change is keyed by a reviewed purchase order line';
    END IF;
    keys := ARRAY['purchase_order_line_id', 'purchase_order_id', 'last_review_id', 'live_version'];
  ELSE
    RETURN NEW;
  END IF;
  IF NOT NEW.fields ?& keys OR (NEW.fields - keys) <> '{}'::jsonb
     OR EXISTS (SELECT 1 FROM jsonb_each(NEW.fields) AS f WHERE jsonb_typeof(f.value) IN ('object', 'array')) THEN
    RAISE EXCEPTION 'A % data change carries exactly the fields of contract 10.1, scalars only', NEW.entity_type;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER data_change_purchaser_pur2 BEFORE INSERT OR UPDATE ON data_change
FOR EACH ROW EXECUTE FUNCTION purchaser_guard_data_change_pur2();

-- 10. Permissions (contract 4). Manager starts with every new code (ADR-0015);
-- Purchaser with his own account and expenses (plan C.0.3; PKQ-15); Cashier with
-- the drawer advance only (PKQ-83); others with none. ON CONFLICT: an Owner's earlier choice stays.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'purchaser.account.own'), ('MANAGER', 'purchaser.expense.record'),
  ('MANAGER', 'purchaser.account.view_all'), ('MANAGER', 'purchaser.advance.give'), ('MANAGER', 'purchaser.account.settle'),
  ('MANAGER', 'purchaser.match.view'), ('MANAGER', 'purchaser.match.review'), ('MANAGER', 'purchaser.advance.drawer'),
  ('PURCHASER', 'purchaser.account.own'), ('PURCHASER', 'purchaser.expense.record'),
  ('CASHIER', 'purchaser.advance.drawer')
ON CONFLICT (role, permission_code) DO NOTHING;

-- 11. Inventory read contract 5b at SQL level (B-2 extension, accepted by the
-- Master 2026-12-14; contract 5.1 5b, 14.4). OWNED BY INVENTORY: Inventory
-- defines what these return; Purchaser SQL calls them and never names an
-- Inventory table. Read-only (STABLE, invoker rights, no writes). SQL-standard
-- bodies (BEGIN ATOMIC): the names are bound to this schema at creation (no
-- search_path lookup at run time) and the planner inlines the body into the
-- caller's statement (14.4). EXECUTE revoked from PUBLIC and granted to the
-- runtime role in scripts/runtime-grants.sql. No stock, no movements, no
-- Purchaser data.
-- 11a. Per CURRENT line of the branch's POs with an order date in the window
-- [p_order_date_from, p_order_date_to]: the figures of 5b (ordered quantity;
-- received_quantity = sum of receipt pack quantities, received_value = sum of
-- round(pack quantity x rate, 2) over the receipt lines of that PO line). A PO
-- receipt line always references a current line of its receipt's PO
-- (inventory_validate_goods_receipt_line_po). Plain parameters (no array of
-- ids) so the caller's planner inlines it with one receipt aggregate.
CREATE FUNCTION inventory_po_line_received(p_branch_id text, p_order_date_from date, p_order_date_to date)
RETURNS TABLE (purchase_order_id uuid, po_number text, order_date date, purchase_order_line_id uuid, line_no integer,
               pack_variant_id uuid, ordered_quantity numeric, received_quantity numeric, received_value numeric)
LANGUAGE sql STABLE
BEGIN ATOMIC
  SELECT po.id, po.po_number, po.order_date, l.id, l.line_no, l.pack_variant_id, l.ordered_quantity,
         COALESCE(r.received, 0), COALESCE(r.received_value, 0)::numeric(14,2)
  FROM purchase_order po
  JOIN purchase_order_line l ON l.purchase_order_id = po.id AND l.revision = po.revision
  LEFT JOIN (SELECT grl.purchase_order_line_id AS id, sum(grl.pack_quantity) AS received,
                    sum(round(grl.pack_quantity * grl.rate, 2)) AS received_value
             FROM purchase_order rpo
             JOIN goods_receipt gr ON gr.purchase_order_id = rpo.id
             JOIN goods_receipt_line grl ON grl.goods_receipt_id = gr.id
             WHERE rpo.branch_id = p_branch_id AND rpo.order_date >= p_order_date_from AND rpo.order_date <= p_order_date_to
               AND grl.purchase_order_line_id IS NOT NULL
             GROUP BY grl.purchase_order_line_id) r ON r.id = l.id
  WHERE po.branch_id = p_branch_id AND po.order_date >= p_order_date_from AND po.order_date <= p_order_date_to;
END;
-- 11b. The given CURRENT PO lines of the branch (a page of the list): the
-- labels contract 5b returns (PO header, item, brand, pack, PO rate) and the
-- same figures as 11a.
CREATE FUNCTION inventory_po_line_details(p_branch_id text, p_purchase_order_line_ids uuid[])
RETURNS TABLE (purchase_order_line_id uuid, purchase_order_id uuid, status text, supplier_name text, item_id uuid, item_name text,
               item_name_ur text, item_code text, brand_name text, pack_label text, po_rate numeric, ordered_quantity numeric,
               received_quantity numeric, received_value numeric)
LANGUAGE sql STABLE
BEGIN ATOMIC
  SELECT l.id, po.id, po.status, sm.name, i.id, i.item_name, i.name_ur, i.item_code, b.name,
         pu.name || ' of ' || trim_scale(pv.conversion_factor)::text || ' ' || u.name, l.rate, l.ordered_quantity,
         COALESCE(r.received, 0), COALESCE(r.received_value, 0)::numeric(14,2)
  FROM purchase_order_line l
  JOIN purchase_order po ON po.id = l.purchase_order_id AND po.revision = l.revision
  JOIN supplier_master sm ON sm.id = po.supplier_id
  JOIN item_master i ON i.id = l.item_id
  JOIN uom_master u ON u.id = i.base_uom_id
  JOIN brand_master b ON b.id = l.brand_id
  JOIN pack_variant pv ON pv.id = l.pack_variant_id
  JOIN uom_master pu ON pu.id = pv.pack_uom_id
  LEFT JOIN LATERAL (SELECT sum(grl.pack_quantity) AS received, sum(round(grl.pack_quantity * grl.rate, 2)) AS received_value
                     FROM goods_receipt_line grl WHERE grl.purchase_order_line_id = l.id) r ON true
  WHERE l.id = ANY (p_purchase_order_line_ids) AND po.branch_id = p_branch_id;
END;
REVOKE ALL ON FUNCTION inventory_po_line_received(text, date, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION inventory_po_line_details(text, uuid[]) FROM PUBLIC;
