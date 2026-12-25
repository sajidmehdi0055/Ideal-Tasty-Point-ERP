-- Up Migration
-- Mahir parity slice 9.1, customer complaints and reviews (docs/engineering/mahir-9.1-complaints-reviews-contract.md 3, 4;
-- PKQ-193; ADR-0026 branch on new tables). Additive only; no existing row is changed and nothing here is money.
-- 1. pos_review: a customer's ratings, typed by staff; insert-only.
-- 2. pos_complaint: fixed facts and a working state (status, priority, person, due) that changes only together with
-- 3. pos_complaint_event: one row per step with the state after it; insert-only (checked at COMMIT).
-- 4. pos_complaint_line: the order's items the complaint is about; only in the transaction that made the complaint.
-- 5. Document number kind COMPLAINT. 6. The four permission codes for MANAGER and CASHIER.

-- Who writes or works on a complaint or review: an active user of the branch, never a department screen.
CREATE FUNCTION pos_feedback_check_person(p_user_id uuid, p_branch_id text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_user u WHERE u.id = p_user_id AND u.active AND u.branch_id = p_branch_id AND u.role <> 'STATION') THEN
    RAISE EXCEPTION 'A complaint or review names an active user of its branch, not a department screen';
  END IF;
END $$;

-- 1. Reviews.
CREATE TABLE pos_review (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  order_id uuid,
  customer_id uuid,
  contact_name text CHECK (contact_name IS NULL OR (char_length(contact_name) BETWEEN 1 AND 60 AND contact_name = btrim(contact_name) AND contact_name !~ '[\x01-\x1f\x7f-\x9f]')),
  contact_phone text CHECK (contact_phone IS NULL OR contact_phone ~ '^[+]?[0-9][0-9 -]{5,18}[0-9]$'),
  food smallint CHECK (food BETWEEN 1 AND 5),
  delivery smallint CHECK (delivery BETWEEN 1 AND 5),
  staff smallint CHECK (staff BETWEEN 1 AND 5),
  remark text CHECK (remark IS NULL OR (char_length(remark) BETWEEN 1 AND 500 AND remark = btrim(remark) AND remark !~ '[\x01-\x1f\x7f-\x9f]')),
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_review_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_review_request UNIQUE (branch_id, created_by, request_key),
  CONSTRAINT pos_review_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_review_customer FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_review_rated CHECK (num_nonnulls(food, delivery, staff) > 0),
  CONSTRAINT pos_review_who CHECK (num_nonnulls(order_id, contact_name, contact_phone) > 0)
);
CREATE INDEX pos_review_list_idx ON pos_review (branch_id, created_at DESC, id DESC);
CREATE INDEX pos_review_order_idx ON pos_review (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX pos_review_customer_idx ON pos_review (customer_id) WHERE customer_id IS NOT NULL;
CREATE FUNCTION pos_guard_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pos_feedback_check_person(NEW.created_by, NEW.branch_id);
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_review_guard BEFORE INSERT ON pos_review FOR EACH ROW EXECUTE FUNCTION pos_guard_review();
CREATE TRIGGER pos_review_no_delete BEFORE DELETE ON pos_review FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_review_no_truncate BEFORE TRUNCATE ON pos_review FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_review_immutable BEFORE UPDATE ON pos_review FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
COMMENT ON TABLE pos_review IS 'Customer reviews typed by staff (slice 9.1): food, delivery, staff 1 to 5; never changed or deleted.';

-- 2. Complaints.
CREATE TABLE pos_complaint (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  complaint_number bigint NOT NULL CHECK (complaint_number > 0),
  order_id uuid,
  customer_id uuid,
  review_id uuid,
  contact_name text CHECK (contact_name IS NULL OR (char_length(contact_name) BETWEEN 1 AND 60 AND contact_name = btrim(contact_name) AND contact_name !~ '[\x01-\x1f\x7f-\x9f]')),
  contact_phone text CHECK (contact_phone IS NULL OR contact_phone ~ '^[+]?[0-9][0-9 -]{5,18}[0-9]$'),
  category text NOT NULL CHECK (category IN ('WRONG_ITEM', 'FOOD_QUALITY', 'LATE_DELIVERY', 'STAFF_BEHAVIOUR', 'BILLING', 'HYGIENE', 'PACKING', 'OTHER')),
  received_via text NOT NULL CHECK (received_via IN ('PHONE', 'IN_PERSON', 'WHATSAPP', 'RIDER')),
  subject text NOT NULL CHECK (char_length(subject) BETWEEN 3 AND 120 AND subject = btrim(subject) AND subject !~ '[\x01-\x1f\x7f-\x9f]'),
  description text CHECK (description IS NULL OR (char_length(description) BETWEEN 1 AND 1000 AND description = btrim(description) AND description !~ '[\x01-\x1f\x7f-\x9f]')),
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED', 'CANCELLED')),
  priority text NOT NULL CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  assigned_to uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  due_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  CONSTRAINT pos_complaint_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_complaint_number_unique UNIQUE (branch_id, complaint_number),
  CONSTRAINT pos_complaint_request UNIQUE (branch_id, created_by, request_key),
  CONSTRAINT pos_complaint_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_complaint_customer FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_complaint_review FOREIGN KEY (review_id, branch_id) REFERENCES pos_review (id, branch_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX pos_complaint_one_per_review ON pos_complaint (review_id) WHERE review_id IS NOT NULL;
CREATE INDEX pos_complaint_list_idx ON pos_complaint (branch_id, created_at DESC, id DESC);
CREATE INDEX pos_complaint_due_idx ON pos_complaint (branch_id, due_at) WHERE status IN ('OPEN', 'IN_PROGRESS');
CREATE INDEX pos_complaint_order_idx ON pos_complaint (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX pos_complaint_customer_idx ON pos_complaint (customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX pos_complaint_assigned_idx ON pos_complaint (assigned_to) WHERE assigned_to IS NOT NULL;
CREATE FUNCTION pos_guard_complaint() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  changing constant text[] := ARRAY['status', 'priority', 'assigned_to', 'due_at', 'version', 'updated_at'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'A complaint starts OPEN at version 1';
    END IF;
    IF NEW.review_id IS NOT NULL AND NEW.order_id IS DISTINCT FROM
       (SELECT r.order_id FROM pos_review r WHERE r.id = NEW.review_id AND r.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'A complaint made from a review keeps the order of the review';
    END IF;
    IF NEW.assigned_to IS NOT NULL THEN
      PERFORM pos_feedback_check_person(NEW.assigned_to, NEW.branch_id);
    END IF;
    NEW.created_at := clock_timestamp();
    NEW.updated_at := NEW.created_at;
    NEW.created_tx := pg_current_xact_id();
    RETURN NEW;
  END IF;
  IF to_jsonb(NEW) - changing IS DISTINCT FROM to_jsonb(OLD) - changing THEN
    RAISE EXCEPTION 'What was written in a complaint does not change; add a note';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'A step raises the version of a complaint by one';
  END IF;
  -- R-4. In CLOSED and CANCELLED the only step is reopening; in RESOLVED notes, closing and reopening.
  IF NOT (CASE OLD.status
      WHEN 'OPEN' THEN NEW.status IN ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'CANCELLED')
      WHEN 'IN_PROGRESS' THEN NEW.status IN ('IN_PROGRESS', 'RESOLVED', 'CANCELLED')
      WHEN 'RESOLVED' THEN NEW.status IN ('RESOLVED', 'CLOSED', 'IN_PROGRESS')
      ELSE NEW.status = 'IN_PROGRESS' END) THEN
    RAISE EXCEPTION 'A complaint cannot go from % to %', OLD.status, NEW.status;
  END IF;
  IF OLD.status = 'RESOLVED' AND NEW.status IN ('RESOLVED', 'CLOSED')
     AND (NEW.priority, NEW.assigned_to, NEW.due_at) IS DISTINCT FROM (OLD.priority, OLD.assigned_to, OLD.due_at) THEN
    RAISE EXCEPTION 'Person, due time and priority of a resolved complaint do not change';
  END IF;
  IF NEW.assigned_to IS NOT NULL AND NEW.assigned_to IS DISTINCT FROM OLD.assigned_to THEN
    PERFORM pos_feedback_check_person(NEW.assigned_to, NEW.branch_id);
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_complaint_guard BEFORE INSERT OR UPDATE ON pos_complaint FOR EACH ROW EXECUTE FUNCTION pos_guard_complaint();
CREATE TRIGGER pos_complaint_no_delete BEFORE DELETE ON pos_complaint FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_complaint_no_truncate BEFORE TRUNCATE ON pos_complaint FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();
COMMENT ON TABLE pos_complaint IS 'Customer complaints (slice 9.1): only status, priority, assigned_to and due_at change, each time with a row in pos_complaint_event.';

-- 3. History.
CREATE TABLE pos_complaint_event (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  complaint_id uuid NOT NULL,
  event_no integer NOT NULL CHECK (event_no > 0),
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 1000 AND note = btrim(note) AND note !~ '[\x01-\x1f\x7f-\x9f]')),
  status text NOT NULL CHECK (status IN ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED', 'CANCELLED')),
  priority text NOT NULL CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  assigned_to uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  due_at timestamptz,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_complaint_event_no_unique UNIQUE (complaint_id, event_no),
  CONSTRAINT pos_complaint_event_complaint FOREIGN KEY (complaint_id, branch_id) REFERENCES pos_complaint (id, branch_id) ON DELETE RESTRICT
);
CREATE FUNCTION pos_guard_complaint_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c record;
  before_status text;
BEGIN
  SELECT version, status, priority, assigned_to, due_at INTO c FROM pos_complaint WHERE id = NEW.complaint_id AND branch_id = NEW.branch_id;
  IF NOT FOUND OR NEW.event_no <> c.version OR (NEW.status, NEW.priority, NEW.assigned_to, NEW.due_at)
     IS DISTINCT FROM (c.status, c.priority, c.assigned_to, c.due_at) THEN
    RAISE EXCEPTION 'A complaint event has the version and the state of its complaint';
  END IF;
  SELECT status INTO before_status FROM pos_complaint_event WHERE complaint_id = NEW.complaint_id AND event_no = NEW.event_no - 1;
  IF NEW.note IS NULL AND (NEW.status = 'CANCELLED' OR (NEW.status = 'IN_PROGRESS' AND before_status IN ('RESOLVED', 'CLOSED', 'CANCELLED'))) THEN
    RAISE EXCEPTION 'Cancelling and reopening a complaint need a note';
  END IF;
  PERFORM pos_feedback_check_person(NEW.created_by, NEW.branch_id);
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_complaint_event_guard BEFORE INSERT ON pos_complaint_event FOR EACH ROW EXECUTE FUNCTION pos_guard_complaint_event();
CREATE TRIGGER pos_complaint_event_no_delete BEFORE DELETE ON pos_complaint_event FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_complaint_event_no_truncate BEFORE TRUNCATE ON pos_complaint_event FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_complaint_event_immutable BEFORE UPDATE ON pos_complaint_event FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
-- No change of a complaint without its history row: checked at COMMIT.
CREATE FUNCTION pos_check_complaint_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pos_complaint_event e WHERE e.complaint_id = NEW.id AND e.event_no = NEW.version) THEN
    RAISE EXCEPTION 'Version % of a complaint has no history row', NEW.version;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_complaint_has_event AFTER INSERT OR UPDATE ON pos_complaint
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_complaint_event();

-- 4. The items a complaint is about; names and quantities are read from the order line.
CREATE TABLE pos_complaint_line (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  complaint_id uuid NOT NULL,
  order_id uuid NOT NULL,
  order_line_id uuid NOT NULL,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_complaint_line_once UNIQUE (complaint_id, order_line_id),
  CONSTRAINT pos_complaint_line_complaint FOREIGN KEY (complaint_id, branch_id) REFERENCES pos_complaint (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_complaint_line_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_complaint_line_order_line FOREIGN KEY (order_line_id, branch_id) REFERENCES pos_order_line (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX pos_complaint_line_order_idx ON pos_complaint_line (order_id);
CREATE INDEX pos_complaint_line_order_line_idx ON pos_complaint_line (order_line_id);
CREATE FUNCTION pos_guard_complaint_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pos_complaint c JOIN pos_order_line l ON l.order_id = c.order_id
                 WHERE c.id = NEW.complaint_id AND c.branch_id = NEW.branch_id AND c.created_tx = pg_current_xact_id()
                   AND c.order_id = NEW.order_id AND l.id = NEW.order_line_id) THEN
    RAISE EXCEPTION 'A complaint names items of its own order, only when it is written';
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_complaint_line_guard BEFORE INSERT ON pos_complaint_line FOR EACH ROW EXECUTE FUNCTION pos_guard_complaint_line();
CREATE TRIGGER pos_complaint_line_no_delete BEFORE DELETE ON pos_complaint_line FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_complaint_line_no_truncate BEFORE TRUNCATE ON pos_complaint_line FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_complaint_line_immutable BEFORE UPDATE ON pos_complaint_line FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();

-- 5. Document number COMPLAINT. The list helper of 202612310230 (pg_temp functions do not persist between migrations),
-- renamed; the check that a drawn number is used is extended in its current text, whatever other slices added to it.
CREATE OR REPLACE FUNCTION pg_temp.mahir91_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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
  SELECT array_agg(v ORDER BY o) INTO wanted FROM (
    SELECT v, o FROM unnest(current_values) WITH ORDINALITY AS x(v, o) WHERE NOT (v = ANY (p_remove))
    UNION ALL
    SELECT v, 100000 + o FROM unnest(p_add) WITH ORDINALITY AS y(v, o) WHERE NOT (v = ANY (current_values))) z;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', p_table, p_constraint);
  EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (%I IN (%s))', p_table, p_constraint, p_column,
    (SELECT string_agg(quote_literal(v), ', ') FROM unnest(wanted) AS v));
END $$;
SELECT pg_temp.mahir91_set_values('pos_doc_counter', 'pos_doc_counter_doc_kind_check', 'doc_kind', ARRAY['COMPLAINT'], ARRAY[]::text[]);
DO $$
DECLARE
  def text := pg_get_functiondef('pos_check_doc_counter_used()'::regprocedure);
  found_text constant text := 'IF NEW.doc_kind = ''BILL'' THEN';
BEGIN
  IF (length(def) - length(replace(def, found_text, ''))) <> length(found_text) THEN
    RAISE EXCEPTION 'pos_check_doc_counter_used() is not the expected shape; merge by hand';
  END IF;
  EXECUTE replace(def, found_text, 'IF NEW.doc_kind = ''COMPLAINT'' THEN
    used := EXISTS (SELECT 1 FROM pos_complaint WHERE branch_id = NEW.branch_id AND complaint_number = NEW.last_number);
  ELSIF NEW.doc_kind = ''BILL'' THEN');
END $$;

-- 6. Permissions (contract 4). Custom roles do not get them by themselves (ADR-0015, 7.1): an Owner ticks them.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'complaint.view'), ('MANAGER', 'complaint.manage'), ('MANAGER', 'review.view'), ('MANAGER', 'review.manage'),
  ('CASHIER', 'complaint.view'), ('CASHIER', 'complaint.manage'), ('CASHIER', 'review.view'), ('CASHIER', 'review.manage')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once a complaint or review exists (never deleted), or an Owner gave or blocked one of the
-- new codes for a person or put it in a custom role. With data, recovery is by restoring a backup.
LOCK TABLE pos_review, pos_complaint, pos_complaint_event, pos_complaint_line, pos_doc_counter, user_permission_override, custom_role_permission IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_review) OR EXISTS (SELECT 1 FROM pos_complaint)
     OR EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('complaint.view', 'complaint.manage', 'review.view', 'review.manage'))
     OR EXISTS (SELECT 1 FROM custom_role_permission WHERE permission_code IN ('complaint.view', 'complaint.manage', 'review.view', 'review.manage')) THEN
    RAISE EXCEPTION 'Rollback of slice 9.1 refused: complaints, reviews or permission settings of them exist';
  END IF;
END $$;
DELETE FROM role_permission WHERE permission_code IN ('complaint.view', 'complaint.manage', 'review.view', 'review.manage');
DO $$
DECLARE
  def text := pg_get_functiondef('pos_check_doc_counter_used()'::regprocedure);
  found_text constant text := 'IF NEW.doc_kind = ''COMPLAINT'' THEN
    used := EXISTS (SELECT 1 FROM pos_complaint WHERE branch_id = NEW.branch_id AND complaint_number = NEW.last_number);
  ELSIF NEW.doc_kind = ''BILL'' THEN';
BEGIN
  IF (length(def) - length(replace(def, found_text, ''))) <> length(found_text) THEN
    RAISE EXCEPTION 'pos_check_doc_counter_used() is not the expected shape; merge by hand';
  END IF;
  EXECUTE replace(def, found_text, 'IF NEW.doc_kind = ''BILL'' THEN');
END $$;

-- The same list helper as in Up.
CREATE OR REPLACE FUNCTION pg_temp.mahir91_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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
  SELECT array_agg(v ORDER BY o) INTO wanted FROM (
    SELECT v, o FROM unnest(current_values) WITH ORDINALITY AS x(v, o) WHERE NOT (v = ANY (p_remove))
    UNION ALL
    SELECT v, 100000 + o FROM unnest(p_add) WITH ORDINALITY AS y(v, o) WHERE NOT (v = ANY (current_values))) z;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', p_table, p_constraint);
  EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (%I IN (%s))', p_table, p_constraint, p_column,
    (SELECT string_agg(quote_literal(v), ', ') FROM unnest(wanted) AS v));
END $$;
SELECT pg_temp.mahir91_set_values('pos_doc_counter', 'pos_doc_counter_doc_kind_check', 'doc_kind', ARRAY[]::text[], ARRAY['COMPLAINT']);
DROP TABLE pos_complaint_line;
DROP TABLE pos_complaint_event;
DROP TABLE pos_complaint;
DROP TABLE pos_review;
DROP FUNCTION pos_guard_complaint_line();
DROP FUNCTION pos_check_complaint_event();
DROP FUNCTION pos_guard_complaint_event();
DROP FUNCTION pos_guard_complaint();
DROP FUNCTION pos_guard_review();
DROP FUNCTION pos_feedback_check_person(uuid, text);
