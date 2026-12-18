-- Up Migration
-- Mahir parity slice 1.5, remarks: ready notes and the order's kitchen and bill
-- remarks (docs/engineering/mahir-1.5-remarks-contract.md 4; PKQ-50, R-12,
-- R-139 (b), PKQ-58 recommendation). All additive or widening; no existing row
-- is rewritten. The line kitchen remark stays pos_order_line.instruction.
-- 1. pos_ready_note: the ready-note list (note text + optional Urdu text), a
--    POS setup list like pos_waiter (ADR-0026: branch on the new table);
--    switched off, never deleted. Nothing points to it (a tap copies the text, D-4).
-- 2. pos_order: kitchen_remark and bill_remark (each 1 … 140, one plain line).
-- 3. pos_guard_order_remarks(): both are written at insert and never change (D-8).
-- 4. menu_audit (the setup audit) takes READY_NOTE rows (no menu version).

-- 1. The ready-note list.
CREATE TABLE pos_ready_note (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  name_ur text CHECK (name_ur IS NULL OR (char_length(name_ur) BETWEEN 1 AND 40 AND name_ur = btrim(name_ur))),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_ready_note_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX pos_ready_note_branch_name_key_unique ON pos_ready_note (branch_id, pos_name_key(name));
CREATE INDEX pos_ready_note_list_idx ON pos_ready_note (branch_id, sort_order, lower(name), id);
CREATE TRIGGER pos_ready_note_guard_update BEFORE UPDATE ON pos_ready_note FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update();
CREATE TRIGGER pos_ready_note_no_delete BEFORE DELETE ON pos_ready_note FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_ready_note_no_truncate BEFORE TRUNCATE ON pos_ready_note FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 2. pos_order: the order's kitchen remark (every kitchen ticket) and bill remark (bill / receipt only) (D-6, D-7, D-11).
ALTER TABLE pos_order
  ADD COLUMN kitchen_remark text,
  ADD COLUMN bill_remark text,
  ADD CONSTRAINT pos_order_kitchen_remark_text CHECK (kitchen_remark IS NULL OR (char_length(kitchen_remark) BETWEEN 1 AND 140
    AND kitchen_remark = btrim(kitchen_remark) AND kitchen_remark !~ '[[:cntrl:]]')),
  ADD CONSTRAINT pos_order_bill_remark_text CHECK (bill_remark IS NULL OR (char_length(bill_remark) BETWEEN 1 AND 140
    AND bill_remark = btrim(bill_remark) AND bill_remark !~ '[[:cntrl:]]'));

-- 3. The order remarks are written when the order is sent and never change (D-8). The runtime role has no UPDATE
-- grant on them; this guards owner-role writes. pos_guard_order() is not replaced.
CREATE FUNCTION pos_guard_order_remarks() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kitchen_remark IS DISTINCT FROM OLD.kitchen_remark OR NEW.bill_remark IS DISTINCT FROM OLD.bill_remark THEN
    RAISE EXCEPTION 'Order remarks are written when the order is sent and never change (Mahir 1.5 D-8)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_order_remarks_guard BEFORE UPDATE OF kitchen_remark, bill_remark ON pos_order
FOR EACH ROW EXECUTE FUNCTION pos_guard_order_remarks();

-- 4. The setup audit takes ready notes (no menu version, as counters, tables and waiters).
ALTER TABLE menu_audit
  DROP CONSTRAINT menu_audit_entity_type_check,
  ADD CONSTRAINT menu_audit_entity_type_check CHECK (entity_type IN ('DEPARTMENT', 'COUNTER', 'TABLE', 'WAITER', 'READY_NOTE', 'CATEGORY',
    'ITEM', 'SIZE', 'ADDON_GROUP', 'ADDON', 'PRICES', 'IMPORT')),
  DROP CONSTRAINT menu_audit_version,
  ADD CONSTRAINT menu_audit_version CHECK ((entity_type IN ('COUNTER', 'TABLE', 'WAITER', 'READY_NOTE')) = (menu_version IS NULL));

-- Down Migration
-- Refuses (and changes nothing) once any slice 1.5 data exists: a ready note,
-- an order with a kitchen or bill remark, or a READY_NOTE setup audit row
-- (audit is never deleted, so the narrower check could not come back).
-- Otherwise it removes the 1.5 objects and restores the two menu_audit checks
-- exactly as in 202612250010 Up.
LOCK TABLE pos_order, pos_ready_note, menu_audit IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_ready_note)
     OR EXISTS (SELECT 1 FROM pos_order WHERE kitchen_remark IS NOT NULL OR bill_remark IS NOT NULL)
     OR EXISTS (SELECT 1 FROM menu_audit WHERE entity_type = 'READY_NOTE') THEN
    RAISE EXCEPTION 'Rollback of slice 1.5 refused: ready notes, orders with a kitchen or bill remark or ready-note audit rows exist';
  END IF;
END $$;

ALTER TABLE menu_audit
  DROP CONSTRAINT menu_audit_version,
  ADD CONSTRAINT menu_audit_version CHECK ((entity_type IN ('COUNTER', 'TABLE', 'WAITER')) = (menu_version IS NULL)),
  DROP CONSTRAINT menu_audit_entity_type_check,
  ADD CONSTRAINT menu_audit_entity_type_check CHECK (entity_type IN ('DEPARTMENT', 'COUNTER', 'TABLE', 'WAITER', 'CATEGORY', 'ITEM', 'SIZE',
    'ADDON_GROUP', 'ADDON', 'PRICES', 'IMPORT'));

DROP TRIGGER pos_order_remarks_guard ON pos_order;
DROP FUNCTION pos_guard_order_remarks();

ALTER TABLE pos_order
  DROP CONSTRAINT pos_order_bill_remark_text,
  DROP CONSTRAINT pos_order_kitchen_remark_text,
  DROP COLUMN bill_remark,
  DROP COLUMN kitchen_remark;

DROP TABLE pos_ready_note;
