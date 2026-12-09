-- Up Migration
-- Live data events, slice L1 (ADR-0021 D-02; design
-- docs/engineering/live-data-events-design.md 3, 4.1, 13.1): a live_version
-- per document header (drawn from the P1a sequence outbox_entity_seq under the
-- record's lock), the three header guards with a "bump only" first block, and
-- data_change (one row per entity, its latest list row) ordered per branch by
-- data_change_cursor. Additive: new columns with constant defaults (no table
-- rewrite), new tables; the three guard functions are re-created with every
-- existing check unchanged after the new first block.

ALTER TABLE stock_transfer    ADD COLUMN live_version bigint NOT NULL DEFAULT 0 CHECK (live_version >= 0);
ALTER TABLE stock_requisition ADD COLUMN live_version bigint NOT NULL DEFAULT 0 CHECK (live_version >= 0);
ALTER TABLE stock_count       ADD COLUMN live_version bigint NOT NULL DEFAULT 0 CHECK (live_version >= 0);

CREATE OR REPLACE FUNCTION inventory_guard_stock_transfer_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $$
DECLARE needed_kind text;
BEGIN
  -- Live data (ADR-0021 D-02, design 3.1): a version bump is its own kind of
  -- update. Only live_version may change, only upward; the whole rest of the
  -- row must be identical, so nothing can ride along past the checks below.
  IF NEW.live_version IS DISTINCT FROM OLD.live_version THEN
    IF NEW.live_version <= OLD.live_version THEN
      RAISE EXCEPTION 'live_version only grows';
    END IF;
    IF (to_jsonb(NEW) - 'live_version') IS DISTINCT FROM (to_jsonb(OLD) - 'live_version') THEN
      RAISE EXCEPTION 'A live_version bump changes nothing else';
    END IF;
    RETURN NEW;
  END IF;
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

CREATE OR REPLACE FUNCTION inventory_guard_stock_requisition_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $$
BEGIN
  -- Live data (ADR-0021 D-02, design 3.1): a version bump is its own kind of
  -- update. Only live_version may change, only upward; the whole rest of the
  -- row must be identical, so nothing can ride along past the checks below.
  IF NEW.live_version IS DISTINCT FROM OLD.live_version THEN
    IF NEW.live_version <= OLD.live_version THEN
      RAISE EXCEPTION 'live_version only grows';
    END IF;
    IF (to_jsonb(NEW) - 'live_version') IS DISTINCT FROM (to_jsonb(OLD) - 'live_version') THEN
      RAISE EXCEPTION 'A live_version bump changes nothing else';
    END IF;
    RETURN NEW;
  END IF;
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

CREATE OR REPLACE FUNCTION inventory_guard_stock_count_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $$
BEGIN
  -- Live data (ADR-0021 D-02, design 3.1): a version bump is its own kind of
  -- update. Only live_version may change, only upward; the whole rest of the
  -- row must be identical, so nothing can ride along past the checks below.
  IF NEW.live_version IS DISTINCT FROM OLD.live_version THEN
    IF NEW.live_version <= OLD.live_version THEN
      RAISE EXCEPTION 'live_version only grows';
    END IF;
    IF (to_jsonb(NEW) - 'live_version') IS DISTINCT FROM (to_jsonb(OLD) - 'live_version') THEN
      RAISE EXCEPTION 'A live_version bump changes nothing else';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.count_number IS DISTINCT FROM OLD.count_number
    OR NEW.location_id IS DISTINCT FROM OLD.location_id OR NEW.scope IS DISTINCT FROM OLD.scope
    OR NEW.note IS DISTINCT FROM OLD.note OR NEW.started_by IS DISTINCT FROM OLD.started_by
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Stock count identity, location, scope, note, starter and creation time are immutable';
  END IF;
  IF OLD.status IN ('FINALISED', 'CANCELLED') THEN
    RAISE EXCEPTION 'A % stock count is final and cannot be changed', OLD.status;
  END IF;
  IF NEW.status = OLD.status THEN
    IF NEW.round IS DISTINCT FROM OLD.round OR NEW.status_reason IS DISTINCT FROM OLD.status_reason
      OR NEW.recount_reason IS DISTINCT FROM OLD.recount_reason
      OR NEW.submitted_by IS DISTINCT FROM OLD.submitted_by OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
      OR NEW.finalised_by IS DISTINCT FROM OLD.finalised_by OR NEW.finalised_at IS DISTINCT FROM OLD.finalised_at THEN
      RAISE EXCEPTION 'A stock count changes only through its status transitions';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'COUNTING' AND NEW.status = 'SUBMITTED' THEN
    IF NEW.round <> OLD.round OR NEW.submitted_by IS NULL OR NEW.recount_reason IS DISTINCT FROM OLD.recount_reason THEN
      RAISE EXCEPTION 'Submit keeps the round and records who submitted';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM stock_count_line WHERE stock_count_id = NEW.id)
      OR EXISTS (SELECT 1 FROM stock_count_line WHERE stock_count_id = NEW.id AND counted_quantity IS NULL) THEN
      RAISE EXCEPTION 'Every line of a stock count needs a counted quantity before it is submitted';
    END IF;
  ELSIF OLD.status = 'SUBMITTED' AND NEW.status = 'COUNTING' THEN
    IF NEW.round <> OLD.round + 1 OR NEW.recount_reason IS NULL OR NEW.submitted_by IS NOT NULL THEN
      RAISE EXCEPTION 'Sending a count back for recount starts the next round with a reason';
    END IF;
  ELSIF OLD.status = 'SUBMITTED' AND NEW.status = 'FINALISED' THEN
    IF NEW.round <> OLD.round OR NEW.recount_reason IS DISTINCT FROM OLD.recount_reason
      OR NEW.submitted_by IS DISTINCT FROM OLD.submitted_by OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at THEN
      RAISE EXCEPTION 'Finalise keeps the reviewed round';
    END IF;
  ELSIF NEW.status = 'CANCELLED' THEN
    IF NEW.round <> OLD.round OR NEW.recount_reason IS DISTINCT FROM OLD.recount_reason THEN
      RAISE EXCEPTION 'Cancel keeps the round';
    END IF;
  ELSE
    RAISE EXCEPTION 'A % stock count cannot become %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;


-- Per-branch data seq: gap-free and in commit order (drawn last, held to COMMIT).
CREATE TABLE data_change_cursor (
  branch_id text PRIMARY KEY CHECK (length(btrim(branch_id)) > 0),
  last_seq bigint NOT NULL DEFAULT 0 CHECK (last_seq >= 0)
);
CREATE FUNCTION platform_guard_data_change_cursor_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
    RAISE EXCEPTION 'A data change cursor belongs to one branch';
  END IF;
  IF NEW.last_seq < OLD.last_seq THEN
    RAISE EXCEPTION 'A data change cursor only grows';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER data_change_cursor_guard_update BEFORE UPDATE ON data_change_cursor
FOR EACH ROW EXECUTE FUNCTION platform_guard_data_change_cursor_update();
CREATE TRIGGER data_change_cursor_no_delete BEFORE DELETE ON data_change_cursor
FOR EACH ROW EXECUTE FUNCTION platform_reject_history_mutation();
CREATE TRIGGER data_change_cursor_no_truncate BEFORE TRUNCATE ON data_change_cursor
FOR EACH STATEMENT EXECUTE FUNCTION platform_reject_history_mutation();

-- One row per entity: its latest state as the list row of the screen. Not
-- history (the records and their audits are): overwritten by every change.
CREATE TABLE data_change (
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  entity_type text NOT NULL CHECK (entity_type IN ('TRANSFER', 'REQUISITION', 'COUNT', 'STOCK_POSITION', 'BULK')),
  entity_key text NOT NULL CHECK (length(entity_key) BETWEEN 1 AND 100),
  entity_id uuid,
  location_ids uuid[] NOT NULL,
  view_permission text NOT NULL CHECK (length(view_permission) BETWEEN 1 AND 60),
  live_version bigint NOT NULL CHECK (live_version >= 0),
  seq bigint NOT NULL CHECK (seq > 0),
  op text NOT NULL CHECK (op IN ('UPSERT', 'BULK')),
  fields jsonb NOT NULL CHECK (jsonb_typeof(fields) = 'object' AND octet_length(fields::text) <= 1024),
  home_node text NOT NULL CHECK (length(home_node) BETWEEN 1 AND 40),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (branch_id, entity_type, entity_key),
  UNIQUE (branch_id, seq)
);
-- Key columns fixed; seq and live_version only grow.
CREATE FUNCTION platform_guard_data_change_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.entity_type IS DISTINCT FROM OLD.entity_type
     OR NEW.entity_key IS DISTINCT FROM OLD.entity_key THEN
    RAISE EXCEPTION 'A data change keeps its branch, type and key';
  END IF;
  IF NEW.seq <= OLD.seq THEN
    RAISE EXCEPTION 'The seq of a data change only grows';
  END IF;
  IF NEW.live_version < OLD.live_version THEN
    RAISE EXCEPTION 'The live_version of a data change never goes down';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER data_change_guard_update BEFORE UPDATE ON data_change
FOR EACH ROW EXECUTE FUNCTION platform_guard_data_change_update();
CREATE TRIGGER data_change_no_delete BEFORE DELETE ON data_change
FOR EACH ROW EXECUTE FUNCTION platform_reject_history_mutation();
CREATE TRIGGER data_change_no_truncate BEFORE TRUNCATE ON data_change
FOR EACH STATEMENT EXECUTE FUNCTION platform_reject_history_mutation();

-- Down Migration
-- Refuses (and changes nothing) while any data change exists or any header
-- has a live_version; otherwise restores the three guards exactly and drops
-- the columns and tables.
LOCK TABLE data_change, data_change_cursor, stock_transfer, stock_requisition, stock_count IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM data_change) OR EXISTS (SELECT 1 FROM data_change_cursor WHERE last_seq > 0)
     OR EXISTS (SELECT 1 FROM stock_transfer WHERE live_version > 0)
     OR EXISTS (SELECT 1 FROM stock_requisition WHERE live_version > 0)
     OR EXISTS (SELECT 1 FROM stock_count WHERE live_version > 0) THEN
    RAISE EXCEPTION 'Rollback of live data refused: data changes or live versions exist';
  END IF;
END $$;
DROP TABLE data_change;
DROP FUNCTION platform_guard_data_change_update();
DROP TABLE data_change_cursor;
DROP FUNCTION platform_guard_data_change_cursor_update();

CREATE OR REPLACE FUNCTION inventory_guard_stock_transfer_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $$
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

CREATE OR REPLACE FUNCTION inventory_guard_stock_requisition_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $$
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

CREATE OR REPLACE FUNCTION inventory_guard_stock_count_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.count_number IS DISTINCT FROM OLD.count_number
    OR NEW.location_id IS DISTINCT FROM OLD.location_id OR NEW.scope IS DISTINCT FROM OLD.scope
    OR NEW.note IS DISTINCT FROM OLD.note OR NEW.started_by IS DISTINCT FROM OLD.started_by
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Stock count identity, location, scope, note, starter and creation time are immutable';
  END IF;
  IF OLD.status IN ('FINALISED', 'CANCELLED') THEN
    RAISE EXCEPTION 'A % stock count is final and cannot be changed', OLD.status;
  END IF;
  IF NEW.status = OLD.status THEN
    IF NEW.round IS DISTINCT FROM OLD.round OR NEW.status_reason IS DISTINCT FROM OLD.status_reason
      OR NEW.recount_reason IS DISTINCT FROM OLD.recount_reason
      OR NEW.submitted_by IS DISTINCT FROM OLD.submitted_by OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
      OR NEW.finalised_by IS DISTINCT FROM OLD.finalised_by OR NEW.finalised_at IS DISTINCT FROM OLD.finalised_at THEN
      RAISE EXCEPTION 'A stock count changes only through its status transitions';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'COUNTING' AND NEW.status = 'SUBMITTED' THEN
    IF NEW.round <> OLD.round OR NEW.submitted_by IS NULL OR NEW.recount_reason IS DISTINCT FROM OLD.recount_reason THEN
      RAISE EXCEPTION 'Submit keeps the round and records who submitted';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM stock_count_line WHERE stock_count_id = NEW.id)
      OR EXISTS (SELECT 1 FROM stock_count_line WHERE stock_count_id = NEW.id AND counted_quantity IS NULL) THEN
      RAISE EXCEPTION 'Every line of a stock count needs a counted quantity before it is submitted';
    END IF;
  ELSIF OLD.status = 'SUBMITTED' AND NEW.status = 'COUNTING' THEN
    IF NEW.round <> OLD.round + 1 OR NEW.recount_reason IS NULL OR NEW.submitted_by IS NOT NULL THEN
      RAISE EXCEPTION 'Sending a count back for recount starts the next round with a reason';
    END IF;
  ELSIF OLD.status = 'SUBMITTED' AND NEW.status = 'FINALISED' THEN
    IF NEW.round <> OLD.round OR NEW.recount_reason IS DISTINCT FROM OLD.recount_reason
      OR NEW.submitted_by IS DISTINCT FROM OLD.submitted_by OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at THEN
      RAISE EXCEPTION 'Finalise keeps the reviewed round';
    END IF;
  ELSIF NEW.status = 'CANCELLED' THEN
    IF NEW.round <> OLD.round OR NEW.recount_reason IS DISTINCT FROM OLD.recount_reason THEN
      RAISE EXCEPTION 'Cancel keeps the round';
    END IF;
  ELSE
    RAISE EXCEPTION 'A % stock count cannot become %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE stock_count DROP COLUMN live_version;
ALTER TABLE stock_requisition DROP COLUMN live_version;
ALTER TABLE stock_transfer DROP COLUMN live_version;
