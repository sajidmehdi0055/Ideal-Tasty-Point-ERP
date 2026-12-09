-- Up Migration
-- ADR-0019 D-04 (slice S3, docs/engineering/phase4-kitchen-demand-count-design.md
-- 1.5, 1.6, 2, 5): physical stock count. A counter starts a count for one
-- location (all items with a stock record there, or chosen items, OQ-10),
-- enters counted quantities and submits; a finaliser (Manager / Owner) reviews
-- the differences and finalises, which writes one ADJUSTMENT per non-zero
-- difference with the reason "Stock count CNT-…". Until then nothing in stock
-- changes. The book balance at the moment each line is counted is taken by the
-- database under the item + location lock, and a ledger sequence number drawn
-- after that lock makes the cut-off exact (OQ-7).
-- Additive: one new nullable column and trigger on stock_movement, new
-- tables, sequences, triggers and permission seeds. No existing row changes.

-- 1. Ledger sequence number (exact cut-off). Drawn after the item + location
-- advisory lock that every ledger writer holds until commit, so for one pair
-- a higher number always means "entered later". Rows written before this
-- migration keep NULL: they all lie before any count.
CREATE SEQUENCE stock_movement_ledger_seq AS bigint START WITH 1 NO CYCLE;
ALTER TABLE stock_movement ADD COLUMN ledger_seq bigint CONSTRAINT stock_movement_ledger_seq_key UNIQUE;
CREATE INDEX stock_movement_pair_seq_idx ON stock_movement (item_id, location_id, ledger_seq);

CREATE FUNCTION inventory_stamp_ledger_seq() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Same key as inventory_validate_stock_movement; re-entrant, so harmless when already held.
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.item_id::text || ':' || NEW.location_id::text, 0));
  NEW.ledger_seq := nextval('stock_movement_ledger_seq');   -- always overrides any value sent
  RETURN NEW;
END $$;
-- Name sorts after stock_movement_validate (ADR-0018), so it fires after it.
CREATE TRIGGER stock_movement_zz_ledger_seq BEFORE INSERT ON stock_movement
FOR EACH ROW EXECUTE FUNCTION inventory_stamp_ledger_seq();

-- 2. Count header. No branch_id column: the branch comes from the location.
CREATE SEQUENCE stock_count_no_seq AS bigint START WITH 1 NO CYCLE;

CREATE TABLE stock_count (
  id uuid PRIMARY KEY,
  count_number text NOT NULL UNIQUE,
  location_id uuid NOT NULL REFERENCES stock_location(id) ON DELETE RESTRICT,
  scope text NOT NULL CHECK (scope IN ('ALL', 'SELECTED')),
  status text NOT NULL DEFAULT 'COUNTING' CHECK (status IN ('COUNTING', 'SUBMITTED', 'FINALISED', 'CANCELLED')),
  round integer NOT NULL DEFAULT 1 CHECK (round > 0),
  status_reason text CHECK (status_reason IS NULL OR (length(btrim(status_reason)) > 0 AND length(status_reason) <= 500)),
  -- Reason of the latest "send back for recount" (shown to the counter; free text, no quantities).
  recount_reason text CHECK (recount_reason IS NULL OR (length(btrim(recount_reason)) > 0 AND length(recount_reason) <= 500)),
  note text CHECK (note IS NULL OR (length(btrim(note)) > 0 AND length(note) <= 500)),
  started_by text NOT NULL CHECK (length(btrim(started_by)) > 0),
  submitted_by text CHECK (submitted_by IS NULL OR length(btrim(submitted_by)) > 0),
  submitted_at timestamptz,
  finalised_by text CHECK (finalised_by IS NULL OR length(btrim(finalised_by)) > 0),
  finalised_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((status = 'CANCELLED') = (status_reason IS NOT NULL)),
  CHECK ((status = 'FINALISED') = (finalised_at IS NOT NULL)),
  CHECK ((finalised_at IS NULL) = (finalised_by IS NULL)),
  CHECK ((submitted_at IS NULL) = (submitted_by IS NULL))
);
CREATE UNIQUE INDEX stock_count_one_open_per_location ON stock_count (location_id) WHERE status IN ('COUNTING', 'SUBMITTED');
CREATE INDEX stock_count_location_idx ON stock_count (location_id, created_at DESC);

CREATE FUNCTION inventory_validate_stock_count_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE loc record; sequence_value text;
BEGIN
  IF NEW.count_number IS NOT NULL THEN
    RAISE EXCEPTION 'Count number must be system generated';
  END IF;
  IF NEW.status <> 'COUNTING' OR NEW.round <> 1 OR NEW.status_reason IS NOT NULL OR NEW.recount_reason IS NOT NULL
    OR NEW.submitted_by IS NOT NULL OR NEW.submitted_at IS NOT NULL OR NEW.finalised_by IS NOT NULL OR NEW.finalised_at IS NOT NULL THEN
    RAISE EXCEPTION 'A new stock count starts as COUNTING in round 1';
  END IF;
  SELECT id, active INTO loc FROM stock_location WHERE id = NEW.location_id;
  IF loc.id IS NULL OR NOT loc.active THEN
    RAISE EXCEPTION 'A stock count needs an active location';
  END IF;
  sequence_value := nextval('stock_count_no_seq')::text;
  NEW.count_number := 'CNT-' || lpad(sequence_value, greatest(6, length(sequence_value)), '0');
  RETURN NEW;
END $$;
CREATE TRIGGER stock_count_validate_insert BEFORE INSERT ON stock_count
FOR EACH ROW EXECUTE FUNCTION inventory_validate_stock_count_insert();

-- Allowed: COUNTING -> SUBMITTED (every line counted), SUBMITTED -> COUNTING
-- (round + 1, with a reason), SUBMITTED -> FINALISED, COUNTING / SUBMITTED ->
-- CANCELLED (reason). FINALISED and CANCELLED are frozen; identity is fixed.
CREATE FUNCTION inventory_guard_stock_count_update() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE TRIGGER stock_count_guard_update BEFORE UPDATE ON stock_count
FOR EACH ROW EXECUTE FUNCTION inventory_guard_stock_count_update();
CREATE TRIGGER stock_count_no_delete BEFORE DELETE ON stock_count
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_count_no_truncate BEFORE TRUNCATE ON stock_count
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 3. Count lines. counted_quantity / counted_by / note come from the API;
-- book_at_count, ledger_seq_at_count and counted_at only from the trigger
-- (no column grant). Updatable only while the count is COUNTING.
CREATE TABLE stock_count_line (
  id uuid PRIMARY KEY,
  stock_count_id uuid NOT NULL REFERENCES stock_count(id) ON DELETE RESTRICT,
  line_no integer NOT NULL CHECK (line_no > 0),
  item_id uuid NOT NULL REFERENCES item_master(id) ON DELETE RESTRICT,
  counted_quantity numeric(18,6) CHECK (counted_quantity >= 0),
  book_at_count numeric(18,6),
  ledger_seq_at_count bigint,
  counted_at timestamptz,
  counted_by text CHECK (counted_by IS NULL OR length(btrim(counted_by)) > 0),
  note text CHECK (note IS NULL OR (length(btrim(note)) > 0 AND length(note) <= 200)),
  -- The round in which the finaliser chose this line for recount (NULL = never).
  recount_round integer CHECK (recount_round IS NULL OR recount_round > 1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (stock_count_id, line_no),
  UNIQUE (stock_count_id, item_id),
  CHECK ((counted_quantity IS NULL) = (counted_at IS NULL)
     AND (counted_quantity IS NULL) = (book_at_count IS NULL)
     AND (counted_quantity IS NULL) = (ledger_seq_at_count IS NULL)
     AND (counted_quantity IS NULL) = (counted_by IS NULL))
);
CREATE INDEX stock_count_line_item_idx ON stock_count_line (item_id);

-- Insert: locks the count header itself; COUNTING only; the item belongs to
-- the location's branch and already has a ledger entry there (an adjustment
-- needs one, ADR-0008 D-03); a new line is never counted yet.
CREATE FUNCTION inventory_validate_stock_count_line_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c record; item_branch text;
BEGIN
  SELECT sc.id, sc.status, sc.location_id, sl.branch_id INTO c
    FROM stock_count sc JOIN stock_location sl ON sl.id = sc.location_id
    WHERE sc.id = NEW.stock_count_id FOR UPDATE OF sc;
  IF c.id IS NULL OR c.status <> 'COUNTING' THEN
    RAISE EXCEPTION 'Count lines can only be added while the count is COUNTING';
  END IF;
  SELECT branch_id INTO item_branch FROM item_master WHERE id = NEW.item_id;
  IF item_branch IS DISTINCT FROM c.branch_id THEN
    RAISE EXCEPTION 'Count line item must belong to the branch of the counted location';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM stock_movement WHERE item_id = NEW.item_id AND location_id = c.location_id) THEN
    RAISE EXCEPTION 'NO_STOCK_RECORD: the item has no stock entry at the counted location';
  END IF;
  IF NEW.counted_quantity IS NOT NULL OR NEW.counted_by IS NOT NULL OR NEW.recount_round IS NOT NULL THEN
    RAISE EXCEPTION 'A new count line starts empty';
  END IF;
  NEW.book_at_count := NULL;
  NEW.ledger_seq_at_count := NULL;
  NEW.counted_at := NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_count_line_validate_insert BEFORE INSERT ON stock_count_line
FOR EACH ROW EXECUTE FUNCTION inventory_validate_stock_count_line_insert();

-- Update: locks the count header itself; COUNTING only; identity fixed. When
-- counted_quantity changes to a value, takes the item + location advisory lock
-- and then, in a later statement (fresh snapshot: sees everything committed
-- while it waited), records the book balance and the last ledger number it
-- includes. Clearing the quantity clears all count fields. Re-saving the same
-- quantity keeps the earlier values. Values sent by a client are overridden.
CREATE FUNCTION inventory_stock_count_line_update() RETURNS trigger LANGUAGE plpgsql VOLATILE AS $$
DECLARE c record; book numeric; seq bigint;
BEGIN
  SELECT id, status, location_id, round INTO c FROM stock_count WHERE id = OLD.stock_count_id FOR UPDATE;
  IF c.status <> 'COUNTING' THEN
    RAISE EXCEPTION 'Count lines can only be changed while the count is COUNTING';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.stock_count_id IS DISTINCT FROM OLD.stock_count_id
    OR NEW.line_no IS DISTINCT FROM OLD.line_no OR NEW.item_id IS DISTINCT FROM OLD.item_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Count line identity, item and creation time are immutable';
  END IF;
  IF NEW.recount_round IS DISTINCT FROM OLD.recount_round
    AND (NEW.recount_round IS DISTINCT FROM c.round OR NEW.counted_quantity IS NOT NULL) THEN
    RAISE EXCEPTION 'A line is marked for recount only in the current round, and is emptied';
  END IF;
  IF NEW.counted_quantity IS NULL THEN
    NEW.book_at_count := NULL;
    NEW.ledger_seq_at_count := NULL;
    NEW.counted_at := NULL;
    NEW.counted_by := NULL;
  ELSIF NEW.counted_quantity IS DISTINCT FROM OLD.counted_quantity THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.item_id::text || ':' || c.location_id::text, 0));
    SELECT COALESCE(sum(quantity_delta), 0), COALESCE(max(ledger_seq), 0) INTO book, seq
      FROM stock_movement WHERE item_id = NEW.item_id AND location_id = c.location_id;
    NEW.book_at_count := book;
    NEW.ledger_seq_at_count := seq;
    NEW.counted_at := clock_timestamp();
  ELSE
    NEW.book_at_count := OLD.book_at_count;
    NEW.ledger_seq_at_count := OLD.ledger_seq_at_count;
    NEW.counted_at := OLD.counted_at;
    NEW.counted_by := OLD.counted_by;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_count_line_guard_update BEFORE UPDATE ON stock_count_line
FOR EACH ROW EXECUTE FUNCTION inventory_stock_count_line_update();
CREATE TRIGGER stock_count_line_no_delete BEFORE DELETE ON stock_count_line
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_count_line_no_truncate BEFORE TRUNCATE ON stock_count_line
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 4. One result per line, written only by finalise. Insert-only.
CREATE TABLE stock_count_result (
  id uuid PRIMARY KEY,
  stock_count_line_id uuid NOT NULL UNIQUE REFERENCES stock_count_line(id) ON DELETE RESTRICT,
  counted_quantity numeric(18,6) NOT NULL CHECK (counted_quantity >= 0),
  book_at_count numeric(18,6) NOT NULL,
  ledger_seq_at_count bigint NOT NULL,
  book_at_finalise numeric(18,6) NOT NULL,
  difference_quantity numeric(18,6) NOT NULL,
  adjustment_movement_id uuid UNIQUE REFERENCES stock_movement(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((difference_quantity <> 0) = (adjustment_movement_id IS NOT NULL))
);

CREATE FUNCTION inventory_validate_stock_count_result() RETURNS trigger LANGUAGE plpgsql VOLATILE AS $$
DECLARE l record; c record; mv record; total numeric; since numeric;
BEGIN
  SELECT id, stock_count_id, item_id, counted_quantity, book_at_count, ledger_seq_at_count INTO l
    FROM stock_count_line WHERE id = NEW.stock_count_line_id;
  IF l.id IS NULL THEN
    RAISE EXCEPTION 'Count result must reference an existing count line';
  END IF;
  SELECT id, status, location_id, count_number INTO c FROM stock_count WHERE id = l.stock_count_id FOR UPDATE;
  IF c.status <> 'SUBMITTED' THEN
    RAISE EXCEPTION 'Count results are written only when a SUBMITTED count is finalised';
  END IF;
  IF l.counted_quantity IS NULL OR NEW.counted_quantity <> l.counted_quantity OR NEW.book_at_count <> l.book_at_count
    OR NEW.ledger_seq_at_count <> l.ledger_seq_at_count THEN
    RAISE EXCEPTION 'Count result must repeat the counted line';
  END IF;
  IF NEW.difference_quantity <> NEW.counted_quantity - NEW.book_at_count THEN
    RAISE EXCEPTION 'Count difference must be counted - book at count';
  END IF;
  IF NEW.adjustment_movement_id IS NOT NULL THEN
    SELECT movement_type, item_id, location_id, quantity_delta, reason INTO mv FROM stock_movement WHERE id = NEW.adjustment_movement_id;
    IF mv.movement_type IS DISTINCT FROM 'ADJUSTMENT' OR mv.item_id IS DISTINCT FROM l.item_id
      OR mv.location_id IS DISTINCT FROM c.location_id OR mv.quantity_delta IS DISTINCT FROM NEW.difference_quantity
      OR mv.reason IS DISTINCT FROM 'Stock count ' || c.count_number THEN
      RAISE EXCEPTION 'Count result must reference its own ADJUSTMENT of the difference with the count reason';
    END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(l.item_id::text || ':' || c.location_id::text, 0));
  SELECT COALESCE(sum(quantity_delta), 0) INTO total FROM stock_movement
    WHERE item_id = l.item_id AND location_id = c.location_id AND id IS DISTINCT FROM NEW.adjustment_movement_id;
  SELECT COALESCE(sum(quantity_delta), 0) INTO since FROM stock_movement
    WHERE item_id = l.item_id AND location_id = c.location_id AND ledger_seq > NEW.ledger_seq_at_count
      AND id IS DISTINCT FROM NEW.adjustment_movement_id;
  IF NEW.book_at_finalise <> total OR NEW.book_at_finalise <> NEW.book_at_count + since THEN
    RAISE EXCEPTION 'Book at finalise must be the balance without the adjustment and book at count plus the movements since';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_count_result_validate BEFORE INSERT ON stock_count_result
FOR EACH ROW EXECUTE FUNCTION inventory_validate_stock_count_result();
CREATE TRIGGER stock_count_result_no_update BEFORE UPDATE ON stock_count_result
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_count_result_no_delete BEFORE DELETE ON stock_count_result
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_count_result_no_truncate BEFORE TRUNCATE ON stock_count_result
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 5. Commit-time checks.
-- A count has at least one line.
CREATE FUNCTION inventory_check_stock_count_has_lines() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM stock_count_line WHERE stock_count_id = NEW.id) THEN
    RAISE EXCEPTION 'Stock count % has no lines', NEW.id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER stock_count_has_lines AFTER INSERT ON stock_count
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_stock_count_has_lines();

-- Every line of a FINALISED count has a result; results exist only on a FINALISED count.
CREATE FUNCTION inventory_check_stock_count_results() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE count_id uuid; count_status text;
BEGIN
  IF TG_TABLE_NAME = 'stock_count' THEN
    count_id := NEW.id;
  ELSE
    SELECT stock_count_id INTO count_id FROM stock_count_line WHERE id = NEW.stock_count_line_id;
  END IF;
  SELECT status INTO count_status FROM stock_count WHERE id = count_id;
  IF count_status = 'FINALISED' THEN
    IF EXISTS (SELECT 1 FROM stock_count_line l LEFT JOIN stock_count_result r ON r.stock_count_line_id = l.id
               WHERE l.stock_count_id = count_id AND r.id IS NULL) THEN
      RAISE EXCEPTION 'Every line of finalised stock count % needs a result', count_id;
    END IF;
  ELSIF EXISTS (SELECT 1 FROM stock_count_result r JOIN stock_count_line l ON l.id = r.stock_count_line_id
                WHERE l.stock_count_id = count_id) THEN
    RAISE EXCEPTION 'Count results exist only on a finalised stock count (%)', count_id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER stock_count_results_complete AFTER UPDATE ON stock_count
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_stock_count_results();
CREATE CONSTRAINT TRIGGER stock_count_result_finalised AFTER INSERT ON stock_count_result
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_stock_count_results();

-- An ADJUSTMENT whose reason looks like a count reason must belong to a count
-- result, so nobody can fake one (the manual adjustment API also refuses it,
-- 400 RESERVED_REASON).
CREATE FUNCTION inventory_check_count_adjustment_linked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM stock_count_result WHERE adjustment_movement_id = NEW.id) THEN
    RAISE EXCEPTION 'An adjustment with a stock count reason must belong to a finalised stock count';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER stock_movement_count_reason AFTER INSERT ON stock_movement
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
WHEN (NEW.movement_type = 'ADJUSTMENT' AND btrim(NEW.reason) ILIKE 'stock count cnt-%')
EXECUTE FUNCTION inventory_check_count_adjustment_linked();

-- 6. Audit: full before/after snapshots (they hold book values; no API reads them).
CREATE TABLE stock_count_audit (
  id uuid PRIMARY KEY,
  stock_count_id uuid NOT NULL REFERENCES stock_count(id) ON DELETE RESTRICT,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  actor_id text NOT NULL CHECK (length(btrim(actor_id)) > 0),
  actor_role text NOT NULL CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN')),
  action text NOT NULL CHECK (action IN ('START', 'ADD_LINES', 'SAVE', 'SUBMIT', 'SEND_BACK', 'FINALISE', 'CANCEL')),
  before_data jsonb,
  after_data jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((action = 'START') = (before_data IS NULL))
);
CREATE INDEX stock_count_audit_count_idx ON stock_count_audit (stock_count_id, occurred_at);
CREATE TRIGGER stock_count_audit_immutable BEFORE UPDATE OR DELETE ON stock_count_audit
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER stock_count_audit_no_truncate BEFORE TRUNCATE ON stock_count_audit
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 7. A location with an open count cannot be deactivated (API: 409 LOCATION_HAS_OPEN_COUNT).
CREATE FUNCTION inventory_block_deactivation_with_open_count() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM stock_count WHERE location_id = NEW.id AND status IN ('COUNTING', 'SUBMITTED')) THEN
    RAISE EXCEPTION 'A location with an open stock count cannot be deactivated';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_location_open_count BEFORE UPDATE ON stock_location
FOR EACH ROW WHEN (OLD.active AND NOT NEW.active)
EXECUTE FUNCTION inventory_block_deactivation_with_open_count();

-- 8. Permissions (design section 2, OQ-5). Manager gets every new code
-- (ADR-0015: Manager has every grantable code). Store Keeper gets the closed
-- set: view and enter counts, plus what they require (view items, view
-- locations). Kitchen gets none (an Owner may grant them; counts are then
-- limited to the kitchen set). ON CONFLICT: an Owner's earlier choice stays.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'count.view'), ('MANAGER', 'count.enter'), ('MANAGER', 'count.finalise'),
  ('STORE_KEEPER', 'item.view'), ('STORE_KEEPER', 'location.view'),
  ('STORE_KEEPER', 'count.view'), ('STORE_KEEPER', 'count.enter')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) while any stock count exists (counts, their
-- results and the count adjustments are history) or a per-user override of a
-- count code exists. Otherwise it removes the count objects and the count.*
-- role rows, and drops the ledger sequence number (a technical ordering
-- number that only counts read, not business history). The item.view /
-- location.view rows given to the Store Keeper stay: they are valid codes an
-- Owner may also have chosen, and removing them could take away access.
LOCK TABLE stock_movement IN SHARE MODE;
LOCK TABLE stock_count IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM stock_count) THEN
    RAISE EXCEPTION 'Rollback of the stock count refused: stock counts exist and their history is never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code LIKE 'count.%') THEN
    RAISE EXCEPTION 'Rollback of the stock count refused: per-user overrides of count permissions exist; an Owner must remove them first';
  END IF;
END $$;

DELETE FROM role_permission WHERE permission_code IN ('count.view', 'count.enter', 'count.finalise');

DROP TRIGGER stock_location_open_count ON stock_location;
DROP FUNCTION inventory_block_deactivation_with_open_count();
DROP TRIGGER stock_movement_count_reason ON stock_movement;
DROP FUNCTION inventory_check_count_adjustment_linked();
DROP TABLE stock_count_audit;
DROP TABLE stock_count_result;
DROP TABLE stock_count_line;
DROP TABLE stock_count;
DROP FUNCTION inventory_check_stock_count_results();
DROP FUNCTION inventory_check_stock_count_has_lines();
DROP FUNCTION inventory_validate_stock_count_result();
DROP FUNCTION inventory_stock_count_line_update();
DROP FUNCTION inventory_validate_stock_count_line_insert();
DROP FUNCTION inventory_guard_stock_count_update();
DROP FUNCTION inventory_validate_stock_count_insert();
DROP SEQUENCE stock_count_no_seq;

DROP TRIGGER stock_movement_zz_ledger_seq ON stock_movement;
DROP FUNCTION inventory_stamp_ledger_seq();
DROP INDEX stock_movement_pair_seq_idx;
ALTER TABLE stock_movement DROP COLUMN ledger_seq;
DROP SEQUENCE stock_movement_ledger_seq;
