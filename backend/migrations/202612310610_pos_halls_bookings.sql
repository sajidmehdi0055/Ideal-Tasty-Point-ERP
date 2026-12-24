-- Up Migration
-- Mahir parity slice 9.2, halls, floor and bookings (docs/engineering/mahir-9.2-halls-bookings-contract.md 5, 6; PKQ-235,
-- PKQ-236; ADR-0026 branch on new tables). Additive only; no existing row is rewritten and nothing here is money.
-- 1. pos_hall (setup list like pos_waiter); pos_table gets hall_id and seats (NULL on every existing table).
-- 2. pos_waiter_hall: which halls a waiter serves; switched, never deleted.
-- 3. pos_booking, pos_booking_table (what is held, when) and the insert-only history pos_booking_event. The database itself
--    refuses two holds of one table at overlapping times (pos_booking_table_no_double), without an extension.
-- 4. menu_audit takes HALL rows (no menu version, as TABLE). 5. The two permission codes for MANAGER and CASHIER.

-- 1. Halls, and hall + seats on a table.
CREATE TABLE pos_hall (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_hall_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX pos_hall_branch_name_key_unique ON pos_hall (branch_id, pos_name_key(name));
CREATE INDEX pos_hall_list_idx ON pos_hall (branch_id, sort_order, lower(name), id);
CREATE TRIGGER pos_hall_guard_update BEFORE UPDATE ON pos_hall FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update();
CREATE TRIGGER pos_hall_no_delete BEFORE DELETE ON pos_hall FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_hall_no_truncate BEFORE TRUNCATE ON pos_hall FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

ALTER TABLE pos_table
  ADD COLUMN hall_id uuid,
  ADD COLUMN seats smallint,
  ADD CONSTRAINT pos_table_hall FOREIGN KEY (hall_id, branch_id) REFERENCES pos_hall (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_table_seats_range CHECK (seats BETWEEN 1 AND 99);
CREATE INDEX pos_table_hall_idx ON pos_table (branch_id, hall_id, sort_order);

-- H-2: a hall with active tables stays on. The table side reads the hall FOR SHARE, so the two cannot pass each other.
CREATE FUNCTION pos_guard_hall_switch_off() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_table t WHERE t.branch_id = NEW.branch_id AND t.hall_id = NEW.id AND t.active) THEN
    RAISE EXCEPTION 'HALL_HAS_TABLES: a hall with active tables cannot be switched off';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_hall_switch_off BEFORE UPDATE ON pos_hall
FOR EACH ROW WHEN (OLD.active AND NOT NEW.active) EXECUTE FUNCTION pos_guard_hall_switch_off();

-- A table joins only an active hall, and is switched on only in one (an unknown or another branch's id is left to the foreign key).
CREATE FUNCTION pos_guard_table_hall() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  hall_active boolean;
BEGIN
  IF NEW.hall_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.hall_id IS NOT DISTINCT FROM OLD.hall_id AND (OLD.active OR NOT NEW.active)) THEN
    RETURN NEW;
  END IF;
  SELECT h.active INTO hall_active FROM pos_hall h WHERE h.id = NEW.hall_id AND h.branch_id = NEW.branch_id FOR SHARE;
  IF FOUND AND NOT hall_active THEN
    RAISE EXCEPTION 'HALL_INVALID: a table is only in an active hall';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_table_hall_guard BEFORE INSERT OR UPDATE ON pos_table FOR EACH ROW EXECUTE FUNCTION pos_guard_table_hall();

-- 2. A waiter's halls.
CREATE TABLE pos_waiter_hall (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  waiter_id uuid NOT NULL,
  hall_id uuid NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_waiter_hall_once UNIQUE (waiter_id, hall_id),
  CONSTRAINT pos_waiter_hall_waiter FOREIGN KEY (waiter_id, branch_id) REFERENCES pos_waiter (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_waiter_hall_hall FOREIGN KEY (hall_id, branch_id) REFERENCES pos_hall (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX pos_waiter_hall_hall_idx ON pos_waiter_hall (hall_id);
CREATE TRIGGER pos_waiter_hall_guard_update BEFORE UPDATE ON pos_waiter_hall
FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update('waiter_id', 'hall_id');
CREATE TRIGGER pos_waiter_hall_no_delete BEFORE DELETE ON pos_waiter_hall FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_waiter_hall_no_truncate BEFORE TRUNCATE ON pos_waiter_hall FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 3. Bookings.
CREATE TABLE pos_booking (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  status text NOT NULL CHECK (status IN ('WAITING', 'BOOKED', 'SEATED', 'DONE', 'CANCELLED', 'NO_SHOW')),
  starts_at timestamptz NOT NULL,
  stay_minutes smallint NOT NULL CHECK (stay_minutes BETWEEN 30 AND 720),
  ends_at timestamptz NOT NULL,
  guests smallint NOT NULL CHECK (guests BETWEEN 1 AND 500),
  guest_name text NOT NULL CHECK (char_length(guest_name) BETWEEN 1 AND 60 AND guest_name = btrim(guest_name) AND guest_name !~ '[\x01-\x1f\x7f-\x9f]'),
  guest_phone text NOT NULL CHECK (guest_phone ~ '^[+]?[0-9][0-9 -]{5,18}[0-9]$'),
  customer_id uuid,
  kind text NOT NULL CHECK (kind IN ('REGULAR', 'HI_TEA', 'BUFFET', 'EVENT')),
  request text CHECK (request IS NULL OR (char_length(request) BETWEEN 1 AND 500 AND request = btrim(request) AND request !~ '[\x01-\x1f\x7f-\x9f]')),
  seated_at timestamptz,
  released_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_booking_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_booking_request UNIQUE (branch_id, created_by, request_key),
  CONSTRAINT pos_booking_customer FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_booking_released CHECK (released_at IS NULL OR status = 'BOOKED')
);
CREATE INDEX pos_booking_list_idx ON pos_booking (branch_id, starts_at, id);
CREATE INDEX pos_booking_customer_idx ON pos_booking (customer_id) WHERE customer_id IS NOT NULL;
COMMENT ON TABLE pos_booking IS 'Table bookings (slice 9.2): a change raises version by one and has its row in pos_booking_event. LAPSED (15 minutes after the start) and DONE after the planned end are computed on reading.';

-- B-2, B-5, B-6, B-7, B-10 at the moment of the write. Stamped here: ends_at, seated_at, released_at, created_at, updated_at.
CREATE FUNCTION pos_guard_booking() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  changing constant text[] := ARRAY['status', 'starts_at', 'stay_minutes', 'ends_at', 'guests', 'guest_name', 'guest_phone', 'customer_id',
    'kind', 'request', 'seated_at', 'released_at', 'version', 'updated_at'];
  moment constant timestamptz := clock_timestamp();
  fields_change boolean := false;
  lapsed boolean;
BEGIN
  NEW.ends_at := NEW.starts_at + NEW.stay_minutes * interval '1 minute';
  IF (TG_OP = 'INSERT' OR NEW.starts_at IS DISTINCT FROM OLD.starts_at) AND NOT (NEW.starts_at > moment AND NEW.starts_at <= moment + interval '365 days') THEN
    RAISE EXCEPTION 'BOOKING_TIME_INVALID: a booking starts in the future, at most 365 days ahead';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('WAITING', 'BOOKED') OR NEW.version <> 1 OR NEW.seated_at IS NOT NULL OR NEW.released_at IS NOT NULL THEN
      RAISE EXCEPTION 'A booking starts WAITING or BOOKED at version 1';
    END IF;
    NEW.created_at := moment;
    NEW.updated_at := moment;
    RETURN NEW;
  END IF;
  IF to_jsonb(NEW) - changing IS DISTINCT FROM to_jsonb(OLD) - changing THEN
    RAISE EXCEPTION 'Branch, creator and request of a booking do not change';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'A change raises the version of a booking by one';
  END IF;
  fields_change := (NEW.starts_at, NEW.stay_minutes, NEW.guests, NEW.guest_name, NEW.guest_phone, NEW.customer_id, NEW.kind, NEW.request)
    IS DISTINCT FROM (OLD.starts_at, OLD.stay_minutes, OLD.guests, OLD.guest_name, OLD.guest_phone, OLD.customer_id, OLD.kind, OLD.request);
  lapsed := OLD.status IN ('WAITING', 'BOOKED') AND moment >= OLD.starts_at + interval '15 minutes';
  IF NOT (CASE OLD.status
      WHEN 'WAITING' THEN NEW.status IN ('WAITING', 'BOOKED', 'SEATED', 'CANCELLED', 'NO_SHOW')
      WHEN 'BOOKED' THEN NEW.status IN ('BOOKED', 'WAITING', 'SEATED', 'CANCELLED', 'NO_SHOW')
      WHEN 'SEATED' THEN NEW.status IN ('SEATED', 'DONE', 'BOOKED')
      WHEN 'NO_SHOW' THEN NEW.status = 'SEATED'
      ELSE false END) THEN
    RAISE EXCEPTION 'BOOKING_STATUS_INVALID: a booking cannot go from % to %', OLD.status, NEW.status;
  END IF;
  IF fields_change AND NOT (OLD.status IN ('WAITING', 'BOOKED') AND NEW.status IN ('WAITING', 'BOOKED')) THEN
    RAISE EXCEPTION 'BOOKING_STATUS_INVALID: the details of this booking do not change any more';
  END IF;
  -- B-6: the tables of a lapsed booking are given free.
  IF NEW.released_at IS NOT NULL AND OLD.released_at IS NULL THEN
    IF NOT lapsed OR OLD.status <> 'BOOKED' OR NEW.status <> 'BOOKED' OR fields_change THEN
      RAISE EXCEPTION 'Only a lapsed booking gives its tables free by itself';
    END IF;
    NEW.released_at := moment;
  ELSIF NEW.released_at IS NOT NULL AND NEW.released_at IS DISTINCT FROM OLD.released_at THEN
    RAISE EXCEPTION 'The moment of a release does not change';
  -- B-10: anything else on a lapsed booking that stays WAITING or BOOKED needs a new time; giving the tables up does not.
  ELSIF lapsed AND NEW.starts_at IS NOT DISTINCT FROM OLD.starts_at
     AND (NEW.status = 'BOOKED' OR (NEW.status = 'WAITING' AND (OLD.status = 'WAITING' OR fields_change))) THEN
    RAISE EXCEPTION 'BOOKING_TIME_INVALID: the time of this booking has passed; give a new time';
  END IF;
  IF NEW.status = 'SEATED' AND OLD.status <> 'SEATED' THEN
    IF moment < NEW.starts_at - interval '2 hours' THEN
      RAISE EXCEPTION 'BOOKING_TOO_EARLY: guests are seated at the earliest 2 hours before the start';
    END IF;
    NEW.seated_at := moment;
  ELSIF NEW.status IN ('WAITING', 'BOOKED') THEN
    NEW.seated_at := NULL;
  ELSE
    NEW.seated_at := OLD.seated_at;
  END IF;
  IF (NEW.status = 'SEATED' OR OLD.status = 'SEATED' AND NEW.status = 'BOOKED') AND moment >= NEW.ends_at THEN
    RAISE EXCEPTION 'BOOKING_OVER: the planned end of this booking has passed';
  END IF;
  IF NEW.status = 'NO_SHOW' AND moment < NEW.starts_at THEN
    RAISE EXCEPTION 'BOOKING_TOO_EARLY: a guest is a no-show only from the start on';
  END IF;
  NEW.updated_at := moment;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_booking_guard BEFORE INSERT OR UPDATE ON pos_booking FOR EACH ROW EXECUTE FUNCTION pos_guard_booking();
CREATE TRIGGER pos_booking_no_delete BEFORE DELETE ON pos_booking FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_booking_no_truncate BEFORE TRUNCATE ON pos_booking FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- The tables of a booking. Moments sort by table, then time, so two holds overlap only on the same table at overlapping times;
-- back to back fits. A table taken off stays with chosen = false.
CREATE TYPE pos_table_moment AS (pos_table_id uuid, at timestamptz);
CREATE TYPE pos_table_hold AS RANGE (subtype = pos_table_moment);
CREATE TABLE pos_booking_table (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  booking_id uuid NOT NULL,
  pos_table_id uuid NOT NULL,
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 20),
  chosen boolean NOT NULL DEFAULT true,
  held boolean NOT NULL DEFAULT true,
  hold_from timestamptz NOT NULL,
  hold_until timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_booking_table_once UNIQUE (booking_id, pos_table_id),
  CONSTRAINT pos_booking_table_booking FOREIGN KEY (booking_id, branch_id) REFERENCES pos_booking (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_booking_table_table FOREIGN KEY (pos_table_id, branch_id) REFERENCES pos_table (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_booking_table_held_chosen CHECK (chosen OR NOT held),
  CONSTRAINT pos_booking_table_period CHECK (hold_from < hold_until),
  CONSTRAINT pos_booking_table_no_double EXCLUDE USING gist (
    pos_table_hold(ROW(pos_table_id, hold_from)::pos_table_moment,
                   ROW(pos_table_id, hold_until)::pos_table_moment) WITH &&) WHERE (held)
);
CREATE INDEX pos_booking_table_held_idx ON pos_booking_table (pos_table_id, hold_until) WHERE held;
CREATE FUNCTION pos_guard_booking_table() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- FOR SHARE: waits for a switch-off of the table (and makes it wait), see pos_guard_table_switch_off().
  IF NEW.held AND (TG_OP = 'INSERT' OR NOT OLD.held) THEN
    PERFORM 1 FROM pos_table t WHERE t.id = NEW.pos_table_id AND t.branch_id = NEW.branch_id AND t.active FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'BOOKING_TABLE_INVALID: a booking holds only active tables of its branch';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pos_booking b WHERE b.id = NEW.booking_id AND b.branch_id = NEW.branch_id AND b.status IN ('BOOKED', 'SEATED')) THEN
      RAISE EXCEPTION 'Only a booked or seated booking holds a table';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_booking_table_guard BEFORE INSERT OR UPDATE ON pos_booking_table FOR EACH ROW EXECUTE FUNCTION pos_guard_booking_table();
CREATE TRIGGER pos_booking_table_guard_update BEFORE UPDATE ON pos_booking_table
FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update('booking_id', 'pos_table_id');
CREATE TRIGGER pos_booking_table_no_delete BEFORE DELETE ON pos_booking_table FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_booking_table_no_truncate BEFORE TRUNCATE ON pos_booking_table FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- H-2: a table that a booking holds now or later stays on; a lapsed booking holds nothing (B-6).
CREATE FUNCTION pos_guard_table_switch_off() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_booking_table bt JOIN pos_booking b ON b.id = bt.booking_id
             WHERE bt.pos_table_id = NEW.id AND bt.held AND bt.hold_until > clock_timestamp()
               AND NOT (b.status = 'BOOKED' AND clock_timestamp() >= b.starts_at + interval '15 minutes')) THEN
    RAISE EXCEPTION 'TABLE_HAS_BOOKINGS: a table that a booking holds cannot be switched off';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_table_switch_off BEFORE UPDATE ON pos_table
FOR EACH ROW WHEN (OLD.active AND NOT NEW.active) EXECUTE FUNCTION pos_guard_table_switch_off();

-- The whole state of a booking with the names of its tables: what the history keeps.
CREATE FUNCTION pos_booking_state_json(p_booking_id uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('status', b.status, 'starts_at', to_char(b.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'ends_at', to_char(b.ends_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'stay_minutes', b.stay_minutes, 'guests', b.guests,
    'guest_name', b.guest_name, 'guest_phone', b.guest_phone, 'customer_id', b.customer_id, 'kind', b.kind, 'request', b.request,
    'released', b.released_at IS NOT NULL,
    'tables', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'held', bt.held,
        'hold_from', to_char(bt.hold_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'hold_until', to_char(bt.hold_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) ORDER BY bt.position, t.id)
      FROM pos_booking_table bt JOIN pos_table t ON t.id = bt.pos_table_id WHERE bt.booking_id = b.id AND bt.chosen), '[]'::jsonb))
  FROM pos_booking b WHERE b.id = p_booking_id
$$;

-- The same without the names: a table renamed between the history row and COMMIT is no other state of the booking.
CREATE FUNCTION pos_booking_state_key(p_state jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT p_state || jsonb_build_object('tables', COALESCE((SELECT jsonb_agg(x.t - 'name' ORDER BY x.ord)
    FROM jsonb_array_elements(p_state -> 'tables') WITH ORDINALITY AS x(t, ord)), '[]'::jsonb))
$$;

-- History: insert-only; after_data is written by the guard, never by the caller.
CREATE TABLE pos_booking_event (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  booking_id uuid NOT NULL,
  event_no integer NOT NULL CHECK (event_no > 0),
  action text NOT NULL CHECK (action IN ('CREATED', 'CHANGED', 'BOOKED', 'WAITING', 'SEATED', 'DONE', 'CANCELLED', 'NO_SHOW', 'RELEASED')),
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 500 AND note = btrim(note) AND note !~ '[\x01-\x1f\x7f-\x9f]')),
  after_data jsonb NOT NULL,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_booking_event_no_unique UNIQUE (booking_id, event_no),
  CONSTRAINT pos_booking_event_booking FOREIGN KEY (booking_id, branch_id) REFERENCES pos_booking (id, branch_id) ON DELETE RESTRICT
);
CREATE FUNCTION pos_guard_booking_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  b record;
  earlier jsonb;
  expected text;
BEGIN
  SELECT version, status, released_at, created_by INTO b FROM pos_booking WHERE id = NEW.booking_id AND branch_id = NEW.branch_id;
  IF NOT FOUND OR NEW.event_no <> b.version THEN
    RAISE EXCEPTION 'A booking event has the version of its booking';
  END IF;
  SELECT e.after_data INTO earlier FROM pos_booking_event e WHERE e.booking_id = NEW.booking_id AND e.event_no = NEW.event_no - 1;
  expected := CASE WHEN NEW.event_no = 1 THEN 'CREATED'
    WHEN b.status IS DISTINCT FROM earlier ->> 'status' THEN b.status
    WHEN b.released_at IS NOT NULL AND NOT (earlier ->> 'released')::boolean THEN 'RELEASED'
    ELSE 'CHANGED' END;
  IF NEW.action <> expected THEN
    RAISE EXCEPTION 'The event of this change of a booking is %, not %', expected, NEW.action;
  END IF;
  IF NEW.note IS NULL AND (NEW.action = 'CANCELLED' OR (NEW.action = 'BOOKED' AND earlier ->> 'status' = 'SEATED')) THEN
    RAISE EXCEPTION 'BOOKING_NOTE_REQUIRED: cancelling and taking a seating back need a note';
  END IF;
  -- Who writes: an active user of the branch, never a department screen; the first row is the creator's.
  IF NOT EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.created_by AND u.active AND u.branch_id = NEW.branch_id AND u.role <> 'STATION')
     OR (NEW.event_no = 1 AND NEW.created_by <> b.created_by) THEN
    RAISE EXCEPTION 'A booking is written by an active user of its branch, not a department screen';
  END IF;
  NEW.after_data := pos_booking_state_json(NEW.booking_id);
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_booking_event_guard BEFORE INSERT ON pos_booking_event FOR EACH ROW EXECUTE FUNCTION pos_guard_booking_event();
CREATE TRIGGER pos_booking_event_no_delete BEFORE DELETE ON pos_booking_event FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_booking_event_no_truncate BEFORE TRUNCATE ON pos_booking_event FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_booking_event_immutable BEFORE UPDATE ON pos_booking_event FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();

-- At COMMIT: every version has its event, the last one tells the state as it is, and the holds fit the status.
CREATE FUNCTION pos_check_booking() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  b pos_booking%ROWTYPE;
  chosen_count integer;
  held_count integer;
  wrong_count integer;
BEGIN
  IF TG_TABLE_NAME = 'pos_booking' THEN
    SELECT * INTO b FROM pos_booking WHERE id = NEW.id;
  ELSE
    SELECT * INTO b FROM pos_booking WHERE id = NEW.booking_id;
  END IF;
  IF (SELECT count(*) FROM pos_booking_event e WHERE e.booking_id = b.id) <> b.version
     OR (SELECT pos_booking_state_key(e.after_data) FROM pos_booking_event e WHERE e.booking_id = b.id AND e.event_no = b.version)
        IS DISTINCT FROM pos_booking_state_key(pos_booking_state_json(b.id)) THEN
    RAISE EXCEPTION 'Version % of a booking has no history row of its state', b.version;
  END IF;
  SELECT count(*) FILTER (WHERE bt.chosen), count(*) FILTER (WHERE bt.held),
         count(*) FILTER (WHERE bt.held AND (bt.hold_until <> b.ends_at OR bt.hold_from > GREATEST(clock_timestamp(), b.starts_at)
           OR (b.status = 'BOOKED' AND bt.hold_from < b.starts_at) OR (b.status = 'SEATED' AND bt.hold_from > clock_timestamp())))
    INTO chosen_count, held_count, wrong_count FROM pos_booking_table bt WHERE bt.booking_id = b.id;
  IF b.status = 'SEATED' OR (b.status = 'BOOKED' AND b.released_at IS NULL) THEN
    IF chosen_count = 0 OR held_count <> chosen_count OR wrong_count > 0 THEN
      RAISE EXCEPTION 'A % booking holds exactly its chosen tables for its time', b.status;
    END IF;
  ELSIF held_count > 0 OR (b.status = 'WAITING' AND chosen_count > 0) THEN
    RAISE EXCEPTION 'A % booking holds no table', b.status;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_booking_complete AFTER INSERT OR UPDATE ON pos_booking
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_booking();
CREATE CONSTRAINT TRIGGER pos_booking_table_complete AFTER INSERT OR UPDATE ON pos_booking_table
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_booking();

-- 4. The setup audit takes halls. The two checks are extended in their present form, whatever other slices added to their lists;
-- any other form is refused (as the list helper of 202612310600).
CREATE OR REPLACE FUNCTION pg_temp.mahir92_set_values(p_constraint text, p_shape text, p_add text[], p_remove text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  def text;
  current_values text[];
  wanted text[];
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c WHERE c.conrelid = 'menu_audit'::regclass AND c.conname = p_constraint;
  SELECT array_agg(r.m[1] ORDER BY r.ord) INTO current_values FROM regexp_matches(def, '''([A-Z_]+)''', 'g') WITH ORDINALITY AS r(m, ord);
  IF current_values IS NULL OR def IS DISTINCT FROM format(p_shape,
       (SELECT string_agg(quote_literal(x.v) || '::text', ', ' ORDER BY x.o) FROM unnest(current_values) WITH ORDINALITY AS x(v, o))) THEN
    RAISE EXCEPTION 'Constraint % of menu_audit does not have the expected form; refused: %', p_constraint, def;
  END IF;
  SELECT array_agg(v ORDER BY o) INTO wanted FROM (
    SELECT v, o FROM unnest(current_values) WITH ORDINALITY AS x(v, o) WHERE NOT (v = ANY (p_remove))
    UNION ALL
    SELECT v, 100000 + o FROM unnest(p_add) WITH ORDINALITY AS y(v, o) WHERE NOT (v = ANY (current_values))) z;
  EXECUTE format('ALTER TABLE menu_audit DROP CONSTRAINT %I', p_constraint);
  EXECUTE format('ALTER TABLE menu_audit ADD CONSTRAINT %I ', p_constraint)
    || format(p_shape, (SELECT string_agg(quote_literal(x.v) || '::text', ', ' ORDER BY x.o) FROM unnest(wanted) WITH ORDINALITY AS x(v, o)));
END $$;
SELECT pg_temp.mahir92_set_values('menu_audit_entity_type_check', 'CHECK ((entity_type = ANY (ARRAY[%s])))', ARRAY['HALL'], ARRAY[]::text[]);
SELECT pg_temp.mahir92_set_values('menu_audit_version', 'CHECK (((entity_type = ANY (ARRAY[%s])) = (menu_version IS NULL)))', ARRAY['HALL'], ARRAY[]::text[]);

-- 5. Permissions (contract 6). Custom roles do not get them by themselves (ADR-0015, 7.1): an Owner ticks them.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'booking.view'), ('MANAGER', 'booking.manage'), ('CASHIER', 'booking.view'), ('CASHIER', 'booking.manage')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once a hall, a booking, a waiter's hall, a table with hall or seats or a HALL audit row exists,
-- or an Owner gave or blocked one of the new codes for a person or put it in a custom role. With data, recovery is by restoring
-- a backup.
LOCK TABLE pos_hall, pos_waiter_hall, pos_booking, pos_booking_table, pos_booking_event, pos_table, menu_audit, user_permission_override,
  custom_role_permission IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_hall) OR EXISTS (SELECT 1 FROM pos_booking) OR EXISTS (SELECT 1 FROM pos_waiter_hall)
     OR EXISTS (SELECT 1 FROM pos_table WHERE hall_id IS NOT NULL OR seats IS NOT NULL)
     OR EXISTS (SELECT 1 FROM menu_audit WHERE entity_type = 'HALL')
     OR EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('booking.view', 'booking.manage'))
     OR EXISTS (SELECT 1 FROM custom_role_permission WHERE permission_code IN ('booking.view', 'booking.manage')) THEN
    RAISE EXCEPTION 'Rollback of slice 9.2 refused: halls, bookings, seats or permission settings of them exist';
  END IF;
END $$;
DELETE FROM role_permission WHERE permission_code IN ('booking.view', 'booking.manage');

-- The same list helper as in Up.
CREATE OR REPLACE FUNCTION pg_temp.mahir92_set_values(p_constraint text, p_shape text, p_add text[], p_remove text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  def text;
  current_values text[];
  wanted text[];
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c WHERE c.conrelid = 'menu_audit'::regclass AND c.conname = p_constraint;
  SELECT array_agg(r.m[1] ORDER BY r.ord) INTO current_values FROM regexp_matches(def, '''([A-Z_]+)''', 'g') WITH ORDINALITY AS r(m, ord);
  IF current_values IS NULL OR def IS DISTINCT FROM format(p_shape,
       (SELECT string_agg(quote_literal(x.v) || '::text', ', ' ORDER BY x.o) FROM unnest(current_values) WITH ORDINALITY AS x(v, o))) THEN
    RAISE EXCEPTION 'Constraint % of menu_audit does not have the expected form; refused: %', p_constraint, def;
  END IF;
  SELECT array_agg(v ORDER BY o) INTO wanted FROM (
    SELECT v, o FROM unnest(current_values) WITH ORDINALITY AS x(v, o) WHERE NOT (v = ANY (p_remove))
    UNION ALL
    SELECT v, 100000 + o FROM unnest(p_add) WITH ORDINALITY AS y(v, o) WHERE NOT (v = ANY (current_values))) z;
  EXECUTE format('ALTER TABLE menu_audit DROP CONSTRAINT %I', p_constraint);
  EXECUTE format('ALTER TABLE menu_audit ADD CONSTRAINT %I ', p_constraint)
    || format(p_shape, (SELECT string_agg(quote_literal(x.v) || '::text', ', ' ORDER BY x.o) FROM unnest(wanted) WITH ORDINALITY AS x(v, o)));
END $$;
SELECT pg_temp.mahir92_set_values('menu_audit_version', 'CHECK (((entity_type = ANY (ARRAY[%s])) = (menu_version IS NULL)))', ARRAY[]::text[], ARRAY['HALL']);
SELECT pg_temp.mahir92_set_values('menu_audit_entity_type_check', 'CHECK ((entity_type = ANY (ARRAY[%s])))', ARRAY[]::text[], ARRAY['HALL']);
DROP TRIGGER pos_table_switch_off ON pos_table;
DROP TRIGGER pos_table_hall_guard ON pos_table;
DROP TABLE pos_booking_event;
DROP TABLE pos_booking_table;
DROP TABLE pos_booking;
DROP TABLE pos_waiter_hall;
DROP INDEX pos_table_hall_idx;
ALTER TABLE pos_table
  DROP CONSTRAINT pos_table_seats_range,
  DROP CONSTRAINT pos_table_hall,
  DROP COLUMN seats,
  DROP COLUMN hall_id;
DROP TABLE pos_hall;
DROP FUNCTION pos_check_booking();
DROP FUNCTION pos_guard_booking_event();
DROP FUNCTION pos_booking_state_key(jsonb);
DROP FUNCTION pos_booking_state_json(uuid);
DROP FUNCTION pos_guard_table_switch_off();
DROP FUNCTION pos_guard_booking_table();
DROP FUNCTION pos_guard_booking();
DROP FUNCTION pos_guard_table_hall();
DROP FUNCTION pos_guard_hall_switch_off();
DROP TYPE pos_table_hold;
DROP TYPE pos_table_moment;
