-- Up Migration
-- Mahir parity slice 11.5, staff record (docs/engineering/mahir-11.5-staff-contract.md; owner PKQ-385 to PKQ-389). Module Staff.
-- Additive: three tables (positions, staff, their audit), their guards, one more part of the view activity_log (11.1), the
-- notification entity type STAFF, the codes staff.view and staff.manage for the Manager. No existing row, login, rider or waiter
-- changes, and none is linked here: they are taken in one by one on the screen.

-- 0. Helper (202612310450 section 0, verbatim, renamed): a value list of a CHECK is widened relative to what it holds now.
CREATE OR REPLACE FUNCTION pg_temp.staff115_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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

-- 1. Notification entity type ("Ali Raza chhor gaya, login band karein").
SELECT pg_temp.staff115_set_values('outbox_event', 'outbox_event_entity_type_check', 'entity_type', ARRAY['STAFF'], ARRAY[]::text[]);
SELECT pg_temp.staff115_set_values('notification', 'notification_entity_type_check', 'entity_type', ARRAY['STAFF'], ARRAY[]::text[]);
SELECT pg_temp.staff115_set_values('notification_action', 'notification_action_entity_type_check', 'entity_type', ARRAY['STAFF'], ARRAY[]::text[]);

-- 2. Positions (PKQ-389): a word, never a right. A starting name has no creator. Renamed, closed and opened; never deleted.
CREATE TABLE staff_position (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name) AND name !~ '[[:cntrl:]]'),
  sort_order integer NOT NULL DEFAULT 1000 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT staff_position_id_branch UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX staff_position_name_unique ON staff_position (branch_id, lower(name));

-- 3. Staff (PKQ-385). left_on NULL = at work. The three links: at most one each, and each login, rider or waiter belongs to at
-- most one staff member, also after he left. department is a word, not a link (contract 2). phone and joined_on NULL = not known
-- (Master's decision on the contract: a cleaner may have no phone, an old hand no known date).
CREATE TABLE staff_member (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100 AND name = btrim(name) AND name !~ '[[:cntrl:]]'),
  phone text CHECK (phone ~ '^[+]?[0-9][0-9 -]{5,18}[0-9]$'),
  position_id uuid NOT NULL,
  department text CHECK (char_length(department) BETWEEN 1 AND 40 AND department = btrim(department) AND department !~ '[[:cntrl:]]'),
  joined_on date CHECK (joined_on >= DATE '1950-01-01'),
  left_on date CHECK (left_on >= DATE '1950-01-01'),
  note text CHECK (char_length(note) BETWEEN 1 AND 300 AND note = btrim(note) AND note !~ '[[:cntrl:]]'),
  user_id uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  rider_id uuid,
  waiter_id uuid,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  updated_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT staff_member_dates CHECK (left_on >= joined_on),
  CONSTRAINT staff_member_position FOREIGN KEY (position_id, branch_id) REFERENCES staff_position (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT staff_member_rider FOREIGN KEY (rider_id, branch_id) REFERENCES pos_rider (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT staff_member_waiter FOREIGN KEY (waiter_id, branch_id) REFERENCES pos_waiter (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT staff_member_user_unique UNIQUE (user_id),
  CONSTRAINT staff_member_rider_unique UNIQUE (rider_id),
  CONSTRAINT staff_member_waiter_unique UNIQUE (waiter_id),
  CONSTRAINT staff_member_request UNIQUE (branch_id, created_by, request_key)
);
CREATE INDEX staff_member_list_idx ON staff_member (branch_id, lower(name), id);
CREATE INDEX staff_member_position_idx ON staff_member (position_id);

-- 4. Audit: written by the database with the row, so no write can miss it and the runtime role cannot write or read it.
CREATE TABLE staff_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id text NOT NULL,
  entity_type text NOT NULL CHECK (entity_type IN ('STAFF', 'STAFF_POSITION')),
  entity_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('CREATE', 'UPDATE', 'LEFT', 'BACK')),
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  actor_role text NOT NULL,
  before_data jsonb,
  after_data jsonb NOT NULL CHECK (jsonb_typeof(after_data) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT staff_audit_before CHECK ((action = 'CREATE') = (before_data IS NULL)),
  CONSTRAINT staff_audit_position_action CHECK (entity_type = 'STAFF' OR action IN ('CREATE', 'UPDATE'))
);
CREATE INDEX staff_audit_branch_time_idx ON staff_audit (branch_id, occurred_at DESC, id DESC);

CREATE FUNCTION staff_reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is refused: staff records and their history are never deleted or rewritten', TG_OP, TG_TABLE_NAME;
END $$;

-- 5. Guards: the rules that must hold whatever code writes. The base role decides, so a custom role made on another base cannot.
CREATE FUNCTION staff_actor_role(p_user_id uuid, p_branch_id text) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE v_role text;
BEGIN
  SELECT u.role INTO v_role FROM app_user u WHERE u.id = p_user_id AND u.branch_id = p_branch_id AND u.active;
  IF v_role IS NULL OR v_role NOT IN ('OWNER', 'MANAGER') THEN
    RAISE EXCEPTION 'STAFF_ACTOR: only an active Owner or Manager of the branch writes staff records';
  END IF;
  RETURN v_role;
END $$;

-- Runs before the guards, and only when the statement names updated_by: it stamps updated_at, which the runtime role cannot
-- write. A guard that finds no stamp refuses, so no change is ever put on whoever made the one before.
CREATE FUNCTION staff_name_actor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := greatest(clock_timestamp(), OLD.updated_at + interval '1 microsecond');
  RETURN NEW;
END $$;

CREATE FUNCTION staff_guard_position() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- A starting name has no creator: only staff_seed_positions() writes one, which runs as the owner of the table.
    IF NEW.created_by IS NOT NULL OR current_user <> (SELECT pg_get_userbyid(c.relowner) FROM pg_class c WHERE c.oid = TG_RELID) THEN
      PERFORM staff_actor_role(NEW.created_by, NEW.branch_id);
    END IF;
    NEW.updated_by := NEW.created_by;
    NEW.created_at := clock_timestamp();
    NEW.updated_at := NEW.created_at;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.branch_id, NEW.created_by, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.branch_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'A position keeps its id, branch and creation';
  END IF;
  IF NEW.updated_at = OLD.updated_at THEN RAISE EXCEPTION 'STAFF_ACTOR: a change names who made it'; END IF;
  PERFORM staff_actor_role(NEW.updated_by, NEW.branch_id);
  RETURN NEW;
END $$;

CREATE FUNCTION staff_guard_member() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_role text;
  v_today date := (clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date;
  v_open boolean;
  v_login record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.updated_by := NEW.created_by;
    NEW.created_at := clock_timestamp();
    NEW.updated_at := NEW.created_at;
    NEW.version := 1;
    IF NEW.left_on IS NOT NULL THEN
      RAISE EXCEPTION 'STAFF_STARTS_AT_WORK: a new staff record starts at work';
    END IF;
  ELSE
    IF (NEW.id, NEW.branch_id, NEW.request_key, NEW.request_hash, NEW.created_by, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.branch_id, OLD.request_key, OLD.request_hash, OLD.created_by, OLD.created_at) THEN
      RAISE EXCEPTION 'A staff record keeps its id, branch and creation';
    END IF;
    IF NEW.updated_at = OLD.updated_at THEN RAISE EXCEPTION 'STAFF_ACTOR: a change names who made it'; END IF;
    NEW.version := OLD.version + 1;
  END IF;
  v_role := staff_actor_role(NEW.updated_by, NEW.branch_id);

  IF NEW.joined_on > v_today OR NEW.left_on > v_today THEN
    RAISE EXCEPTION 'STAFF_DATE_FUTURE: a joining or leaving date is not after today';
  END IF;

  IF TG_OP = 'INSERT' OR NEW.position_id <> OLD.position_id THEN
    -- FOR SHARE: a position being closed at the same time is waited for.
    SELECT p.active INTO v_open FROM staff_position p WHERE p.id = NEW.position_id AND p.branch_id = NEW.branch_id FOR SHARE;
    IF v_open IS NOT TRUE THEN
      RAISE EXCEPTION 'STAFF_POSITION_CLOSED: choose an open position of this branch';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND (NEW.left_on IS NOT NULL OR OLD.left_on IS NOT NULL)
     AND (NEW.user_id, NEW.rider_id, NEW.waiter_id) IS DISTINCT FROM (OLD.user_id, OLD.rider_id, OLD.waiter_id) THEN
    RAISE EXCEPTION 'STAFF_LEFT_LINKS: the login, rider and waiter of someone who left stay as they are';
  END IF;

  -- PKQ-386: a login is linked, and taken off, by an Owner only. A department screen is not a person.
  IF NEW.user_id IS DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.user_id END) THEN
    IF v_role <> 'OWNER' THEN
      RAISE EXCEPTION 'STAFF_LOGIN_OWNER_ONLY: only an Owner links a login';
    END IF;
    IF NEW.user_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.user_id AND u.branch_id = NEW.branch_id AND u.role <> 'STATION') THEN
      RAISE EXCEPTION 'STAFF_LOGIN_INVALID: the login of a person of this branch, not a department screen';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.left_on IS DISTINCT FROM OLD.left_on AND NEW.user_id IS NOT NULL THEN
    IF NEW.user_id = NEW.updated_by THEN
      RAISE EXCEPTION 'STAFF_SELF: nobody marks himself as left or back';
    END IF;
    SELECT u.role INTO v_login FROM app_user u WHERE u.id = NEW.user_id;
    IF v_login.role = 'OWNER' AND v_role <> 'OWNER' THEN
      RAISE EXCEPTION 'STAFF_OWNER_RECORD: only an Owner marks an Owner as left or back';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- At COMMIT: whoever was marked as left in this transaction has his rider and waiter switched off in the same one (PKQ-387).
-- The switching itself is done by POS with POS's rules; this only refuses a record that says "left" without it.
CREATE FUNCTION staff_check_left() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM staff_member m WHERE m.id = NEW.id AND m.left_on IS NOT NULL
     AND (EXISTS (SELECT 1 FROM pos_rider r WHERE r.id = m.rider_id AND r.active)
       OR EXISTS (SELECT 1 FROM pos_waiter w WHERE w.id = m.waiter_id AND w.active))) THEN
    RAISE EXCEPTION 'STAFF_LEFT_STILL_ON: the rider and waiter of someone who left are switched off in the same step';
  END IF;
  RETURN NULL;
END $$;

-- The names are kept as they were, so the activity log needs no look-up.
CREATE FUNCTION staff_write_audit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_skip text[] := ARRAY['version', 'request_key', 'request_hash', 'created_by', 'updated_by', 'created_at', 'updated_at', 'branch_id'];
  v_after jsonb := to_jsonb(NEW) - v_skip;
  v_before jsonb;
  v_action text := 'CREATE';
BEGIN
  IF NEW.updated_by IS NULL THEN RETURN NULL; END IF; -- a starting position
  IF TG_OP = 'UPDATE' THEN
    v_before := to_jsonb(OLD) - v_skip;
    IF v_before = v_after THEN RETURN NULL; END IF;
    v_action := 'UPDATE';
  END IF;
  IF TG_TABLE_NAME = 'staff_member' THEN
    IF v_action = 'UPDATE' AND (v_before ->> 'left_on' IS NULL) <> (v_after ->> 'left_on' IS NULL) THEN
      v_action := CASE WHEN v_after ->> 'left_on' IS NULL THEN 'BACK' ELSE 'LEFT' END;
    END IF;
    -- The activity hides every phone, on both sides alike: this says that it changed, never to what.
    IF v_action <> 'CREATE' AND v_before ->> 'phone' IS DISTINCT FROM v_after ->> 'phone' THEN v_after := v_after || '{"phone_changed": true}'; END IF;
    v_after := v_after || staff_audit_names(v_after);
    v_before := v_before || staff_audit_names(v_before);
  END IF;
  INSERT INTO staff_audit (branch_id, entity_type, entity_id, action, actor_id, actor_role, before_data, after_data)
  VALUES (NEW.branch_id, CASE TG_TABLE_NAME WHEN 'staff_member' THEN 'STAFF' ELSE 'STAFF_POSITION' END, NEW.id, v_action, NEW.updated_by,
    (SELECT u.role FROM app_user u WHERE u.id = NEW.updated_by), v_before, v_after);
  RETURN NULL;
END $$;
CREATE FUNCTION staff_audit_names(p_row jsonb) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'position_name', (SELECT p.name FROM staff_position p WHERE p.id = (p_row ->> 'position_id')::uuid),
    'login_name', (SELECT u.display_name FROM app_user u WHERE u.id = (p_row ->> 'user_id')::uuid),
    'rider_name', (SELECT r.name FROM pos_rider r WHERE r.id = (p_row ->> 'rider_id')::uuid),
    'waiter_name', (SELECT w.name FROM pos_waiter w WHERE w.id = (p_row ->> 'waiter_id')::uuid))
$$;

-- 6. The eleven starting names (PKQ-389), once per branch: here for every branch that has users, later by the service before a
-- branch's first read (as inventory_seed_adjustment_reasons).
CREATE FUNCTION staff_seed_positions(p_branch_id text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  IF p_branch_id IS NULL OR length(btrim(p_branch_id)) = 0 THEN RAISE EXCEPTION 'A branch is required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('staff-position-seed:' || p_branch_id, 0));
  IF EXISTS (SELECT 1 FROM staff_position WHERE branch_id = p_branch_id) THEN RETURN; END IF;
  INSERT INTO staff_position (id, branch_id, name, sort_order)
  SELECT gen_random_uuid(), p_branch_id, s.name, s.ord * 10
  FROM unnest(ARRAY['Manager', 'Cashier', 'Waiter', 'Rider', 'Cook', 'Helper', 'Store Keeper', 'Purchaser', 'Accountant', 'Safai', 'Guard'])
    WITH ORDINALITY AS s(name, ord);
END $$;

DO $$ DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['staff_reject_mutation()', 'staff_name_actor()', 'staff_actor_role(uuid, text)', 'staff_guard_position()', 'staff_guard_member()',
    'staff_check_left()', 'staff_write_audit()', 'staff_audit_names(jsonb)', 'staff_seed_positions(text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %I, pg_temp', f, current_schema());
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION staff_write_audit(), staff_audit_names(jsonb), staff_seed_positions(text) FROM PUBLIC;

CREATE TRIGGER staff_position_actor BEFORE UPDATE OF updated_by ON staff_position FOR EACH ROW EXECUTE FUNCTION staff_name_actor();
CREATE TRIGGER staff_position_guard BEFORE INSERT OR UPDATE ON staff_position FOR EACH ROW EXECUTE FUNCTION staff_guard_position();
CREATE TRIGGER staff_position_audit AFTER INSERT OR UPDATE ON staff_position FOR EACH ROW EXECUTE FUNCTION staff_write_audit();
CREATE TRIGGER staff_position_no_delete BEFORE DELETE ON staff_position FOR EACH ROW EXECUTE FUNCTION staff_reject_mutation();
CREATE TRIGGER staff_position_no_truncate BEFORE TRUNCATE ON staff_position FOR EACH STATEMENT EXECUTE FUNCTION staff_reject_mutation();
CREATE TRIGGER staff_member_actor BEFORE UPDATE OF updated_by ON staff_member FOR EACH ROW EXECUTE FUNCTION staff_name_actor();
CREATE TRIGGER staff_member_guard BEFORE INSERT OR UPDATE ON staff_member FOR EACH ROW EXECUTE FUNCTION staff_guard_member();
CREATE TRIGGER staff_member_audit AFTER INSERT OR UPDATE ON staff_member FOR EACH ROW EXECUTE FUNCTION staff_write_audit();
CREATE CONSTRAINT TRIGGER staff_member_left_check AFTER UPDATE ON staff_member DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.left_on IS NULL AND NEW.left_on IS NOT NULL) EXECUTE FUNCTION staff_check_left();
CREATE TRIGGER staff_member_no_delete BEFORE DELETE ON staff_member FOR EACH ROW EXECUTE FUNCTION staff_reject_mutation();
CREATE TRIGGER staff_member_no_truncate BEFORE TRUNCATE ON staff_member FOR EACH STATEMENT EXECUTE FUNCTION staff_reject_mutation();
CREATE TRIGGER staff_audit_immutable BEFORE UPDATE OR DELETE ON staff_audit FOR EACH ROW EXECUTE FUNCTION staff_reject_mutation();
CREATE TRIGGER staff_audit_no_truncate BEFORE TRUNCATE ON staff_audit FOR EACH STATEMENT EXECUTE FUNCTION staff_reject_mutation();

SELECT staff_seed_positions(b.branch_id) FROM (SELECT DISTINCT branch_id FROM app_user) b;

-- 7. Activity (11.1): one more part, added at the end of the view as it is now, so a change of it by another migration that ran
-- before this one is kept. The Down takes exactly this part away again. The phone is hidden by activity_hide(), as everywhere.
DO $$ BEGIN
  EXECUTE 'CREATE OR REPLACE VIEW activity_log AS ' || rtrim(pg_get_viewdef('activity_log'::regclass), E'; \n') || $view$
UNION ALL
SELECT 'staff_audit', a.id, a.branch_id, a.occurred_at, 'USERS', CASE a.action WHEN 'CREATE' THEN 'CREATE' ELSE 'CHANGE' END,
  false, a.actor_id::text, a.actor_role, a.entity_type, a.action, a.entity_id, a.before_data, a.after_data, NULL
FROM staff_audit a$view$;
END $$;

-- 8. Permissions (PKQ-386): the Owner has both by rule; no other role can hold them (OWNER_MANAGER_ONLY_CODES).
INSERT INTO role_permission (role, permission_code) VALUES ('MANAGER', 'staff.view'), ('MANAGER', 'staff.manage') ON CONFLICT DO NOTHING;

-- Down Migration
CREATE OR REPLACE FUNCTION pg_temp.staff115_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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
-- Refuses (and changes nothing) once anything of this slice was written: a staff record, a position someone added, renamed or closed,
-- a notification, or a holder of a staff code other than the seeded Manager. Recovery with data: go forward with a new migration.
LOCK TABLE staff_member, staff_position, staff_audit, outbox_event, notification, notification_action, user_permission_override, custom_role_permission,
  role_permission IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM staff_member) OR EXISTS (SELECT 1 FROM staff_audit) OR EXISTS (SELECT 1 FROM staff_position WHERE updated_by IS NOT NULL)
     OR EXISTS (SELECT 1 FROM outbox_event WHERE entity_type = 'STAFF') OR EXISTS (SELECT 1 FROM notification WHERE entity_type = 'STAFF')
     OR EXISTS (SELECT 1 FROM notification_action WHERE entity_type = 'STAFF')
     OR EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('staff.view', 'staff.manage'))
     OR EXISTS (SELECT 1 FROM custom_role_permission WHERE permission_code IN ('staff.view', 'staff.manage'))
     OR EXISTS (SELECT 1 FROM role_permission WHERE permission_code IN ('staff.view', 'staff.manage') AND role <> 'MANAGER') THEN
    RAISE EXCEPTION 'Rollback of slice 11.5 refused: staff records, changed positions, notifications or permission grants exist and are never deleted';
  END IF;
END $$;
DELETE FROM role_permission WHERE permission_code IN ('staff.view', 'staff.manage');
DO $$
DECLARE
  v_sql text := rtrim(pg_get_viewdef('activity_log'::regclass), E'; \n');
  v_union constant text := 'UNION ALL';
  v_part integer := strpos(v_sql, '''staff_audit''::text');
  v_rest text;
BEGIN
  v_rest := reverse(left(v_sql, v_part - 1));
  -- The last UNION ALL before the part; after the part there must be none, else a later migration built on it.
  IF v_part = 0 OR strpos(v_rest, reverse(v_union)) = 0 OR strpos(substr(v_sql, v_part), v_union) > 0 THEN
    RAISE EXCEPTION 'Rollback of slice 11.5 refused: activity_log does not end with the staff part';
  END IF;
  EXECUTE 'CREATE OR REPLACE VIEW activity_log AS ' || left(v_sql, v_part - strpos(v_rest, reverse(v_union)) - length(v_union));
END $$;
DROP TABLE staff_audit;
DROP TABLE staff_member;
DROP TABLE staff_position;
DROP FUNCTION staff_seed_positions(text);
DROP FUNCTION staff_write_audit();
DROP FUNCTION staff_audit_names(jsonb);
DROP FUNCTION staff_check_left();
DROP FUNCTION staff_guard_member();
DROP FUNCTION staff_guard_position();
DROP FUNCTION staff_name_actor();
DROP FUNCTION staff_actor_role(uuid, text);
DROP FUNCTION staff_reject_mutation();
SELECT pg_temp.staff115_set_values('outbox_event', 'outbox_event_entity_type_check', 'entity_type', ARRAY[]::text[], ARRAY['STAFF']);
SELECT pg_temp.staff115_set_values('notification', 'notification_entity_type_check', 'entity_type', ARRAY[]::text[], ARRAY['STAFF']);
SELECT pg_temp.staff115_set_values('notification_action', 'notification_action_entity_type_check', 'entity_type', ARRAY[]::text[], ARRAY['STAFF']);
