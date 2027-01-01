-- Up Migration
-- UI Counter 8, the rider's return without the payment (docs/engineering/ui-counter-8-rider-return-contract.md; owner PKQ-379).
-- Additive: two columns, one CHECK, one small guard. No money, status, view or existing row changes, and the big hand-over guard
-- (0820) is not re-created: as 0850 did for Due, its trigger no longer sees the one new step, which has a guard of its own.

-- 1. When the rider came back with this order's bag and who wrote it; NULL = not written (then settled_at is his return, as before).
ALTER TABLE pos_rider_handover
  ADD COLUMN returned_at timestamptz,
  ADD COLUMN returned_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  -- Not before he left and not before "Delivered": so "Delivered" ends at the return, as it ends at the receipt.
  ADD CONSTRAINT pos_rider_handover_returned CHECK ((returned_at IS NULL) = (returned_by IS NULL)
    AND (returned_at IS NULL OR (returned_at - due_at >= - (return_minutes * interval '1 minute') AND (delivered_at IS NULL OR delivered_at <= returned_at))));

-- 2. The step: once, only while the hand-over is OUT, and nothing else of the row with it. The time is the database's, and the
--    statement's (not clock_timestamp()): every hand-over of one press gets the same one.
CREATE FUNCTION pos_guard_handover_returned() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'OUT' OR OLD.returned_by IS NOT NULL OR NEW.returned_by IS NULL
     OR (to_jsonb(NEW) - ARRAY['returned_at', 'returned_by']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['returned_at', 'returned_by']) THEN
    RAISE EXCEPTION 'The return of a rider is written once, on a hand-over that is out, and changes nothing else of it';
  END IF;
  -- A server clock that was set back must not stop the press, or the next hand-over: never before he left or before "Delivered".
  NEW.returned_at := GREATEST(statement_timestamp(), OLD.due_at - OLD.return_minutes * interval '1 minute', OLD.delivered_at);
  RETURN NEW;
END $$;

-- 3. Every UPDATE meets exactly the guard of its step; one that mixes two steps meets a guard that refuses it.
DROP TRIGGER pos_rider_handover_guard ON pos_rider_handover;
CREATE TRIGGER pos_rider_handover_guard BEFORE INSERT ON pos_rider_handover
FOR EACH ROW WHEN (NEW.status <> 'DUE') EXECUTE FUNCTION pos_guard_rider_handover();
CREATE TRIGGER pos_rider_handover_update_guard BEFORE UPDATE ON pos_rider_handover
FOR EACH ROW WHEN (NEW.status <> 'DUE' AND (NEW.returned_at, NEW.returned_by) IS NOT DISTINCT FROM (OLD.returned_at, OLD.returned_by))
EXECUTE FUNCTION pos_guard_rider_handover();
CREATE TRIGGER pos_rider_handover_return_guard BEFORE UPDATE ON pos_rider_handover
FOR EACH ROW WHEN ((NEW.returned_at, NEW.returned_by) IS DISTINCT FROM (OLD.returned_at, OLD.returned_by))
EXECUTE FUNCTION pos_guard_handover_returned();
-- A hand-over starts without a return.
CREATE TRIGGER pos_rider_handover_starts_out BEFORE INSERT ON pos_rider_handover
FOR EACH ROW WHEN (NEW.returned_at IS NOT NULL OR NEW.returned_by IS NOT NULL) EXECUTE FUNCTION pos_reject_mutation();

-- 4. The new function names its schema, as 0820's and 0850's do.
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION pos_guard_handover_returned() SET search_path = %I, pg_temp', current_schema());
END $$;

-- Down Migration
-- Refuses (and changes nothing) once a return was written: it is never deleted. With data: go forward with a new migration.
LOCK TABLE pos_rider_handover IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pos_rider_handover WHERE returned_by IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of UI Counter 8 refused: the return of a rider is written and is never deleted';
  END IF;
END $$;
DROP TRIGGER pos_rider_handover_starts_out ON pos_rider_handover;
DROP TRIGGER pos_rider_handover_return_guard ON pos_rider_handover;
DROP TRIGGER pos_rider_handover_update_guard ON pos_rider_handover;
DROP TRIGGER pos_rider_handover_guard ON pos_rider_handover;
CREATE TRIGGER pos_rider_handover_guard BEFORE INSERT OR UPDATE ON pos_rider_handover
FOR EACH ROW WHEN (NEW.status <> 'DUE') EXECUTE FUNCTION pos_guard_rider_handover();
DROP FUNCTION pos_guard_handover_returned();
ALTER TABLE pos_rider_handover DROP CONSTRAINT pos_rider_handover_returned, DROP COLUMN returned_by, DROP COLUMN returned_at;
