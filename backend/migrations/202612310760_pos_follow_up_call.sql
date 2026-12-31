-- Up Migration
-- CRM-3, follow-up calls (docs/engineering/crm-3-follow-up-calls-contract.md 3; owner PKQ-342, 344, 349, 366, 2026-12-30;
-- ADR-0026 branch on new tables). Additive only; no existing row changes, nothing here is money and no message is sent.
-- 1. pos_customer.no_contact_*: "do not contact", set by whom, when and how; empty = may be called.
-- 2. pos_follow_up_call: one call to make. At most one OPEN per customer. Who, until when and the status change only with
-- 3. pos_follow_up_event: one row per step with the state after it, also each answer; insert-only (checked at COMMIT).
-- 4. Two permission codes: MANAGER both, CASHIER the first.

-- Who writes or gets a call: an active user of the branch, never a department screen. Answers his kind of login.
CREATE FUNCTION pos_follow_up_person(p_user_id uuid, p_branch_id text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  person_role text;
BEGIN
  SELECT u.role INTO person_role FROM app_user u WHERE u.id = p_user_id AND u.active AND u.branch_id = p_branch_id AND u.role <> 'STATION';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A follow-up call names an active user of its branch, not a department screen';
  END IF;
  RETURN person_role;
END $$;

-- 1. Do not contact.
ALTER TABLE pos_customer
  ADD COLUMN no_contact_via text CONSTRAINT pos_customer_no_contact_via CHECK (no_contact_via IN ('CALL', 'PAGE')),
  ADD COLUMN no_contact_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  ADD COLUMN no_contact_at timestamptz,
  ADD CONSTRAINT pos_customer_no_contact CHECK (num_nonnulls(no_contact_via, no_contact_by, no_contact_at) IN (0, 3));
COMMENT ON COLUMN pos_customer.no_contact_via IS 'CRM-3, do not contact: CALL = he said so on a follow-up call, PAGE = set by Owner or Manager; empty = may be called.';
CREATE FUNCTION pos_guard_customer_no_contact() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.no_contact_via IS NOT NULL THEN
    IF NEW.no_contact_via IS NULL THEN
      IF pos_follow_up_person(NEW.updated_by, NEW.branch_id) NOT IN ('OWNER', 'MANAGER') THEN
        RAISE EXCEPTION 'Only an Owner or Manager removes "do not contact" (PKQ-366)';
      END IF;
      NEW.no_contact_by := NULL;
      NEW.no_contact_at := NULL;
    ELSIF (NEW.no_contact_via, NEW.no_contact_by, NEW.no_contact_at) IS DISTINCT FROM (OLD.no_contact_via, OLD.no_contact_by, OLD.no_contact_at) THEN
      RAISE EXCEPTION '"Do not contact" is not edited; remove it and set it again';
    END IF;
  ELSIF NEW.no_contact_via IS NOT NULL THEN
    IF pos_follow_up_person(NEW.no_contact_by, NEW.branch_id) NOT IN ('OWNER', 'MANAGER') AND NEW.no_contact_via = 'PAGE' THEN
      RAISE EXCEPTION 'Without a call only an Owner or Manager sets "do not contact"';
    END IF;
    NEW.no_contact_at := clock_timestamp();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_customer_no_contact_guard BEFORE INSERT OR UPDATE OF no_contact_via, no_contact_by, no_contact_at ON pos_customer
FOR EACH ROW EXECUTE FUNCTION pos_guard_customer_no_contact();

-- 2. Calls. A day is a calendar day in Asia/Karachi.
CREATE TABLE pos_follow_up_call (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  customer_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('WIN_BACK', 'THANK_YOU', 'SPECIAL_DAY', 'OTHER')),
  subject text CHECK (subject IS NULL OR (char_length(subject) BETWEEN 1 AND 200 AND subject = btrim(subject) AND subject !~ '[\x01-\x1f\x7f-\x9f]')),
  assigned_to uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  due_date date NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'DONE', 'CANCELLED')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_follow_up_call_id_branch_unique UNIQUE (id, branch_id),
  -- One request makes a call for each of its customers.
  CONSTRAINT pos_follow_up_call_request UNIQUE (branch_id, created_by, request_key, customer_id),
  CONSTRAINT pos_follow_up_call_customer FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX pos_follow_up_call_one_open ON pos_follow_up_call (branch_id, customer_id) WHERE status = 'OPEN';
CREATE INDEX pos_follow_up_call_due_idx ON pos_follow_up_call (branch_id, due_date, id) WHERE status = 'OPEN';
CREATE INDEX pos_follow_up_call_customer_idx ON pos_follow_up_call (branch_id, customer_id);
CREATE FUNCTION pos_guard_follow_up_call() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  changing constant text[] := ARRAY['assigned_to', 'due_date', 'status', 'version'];
  today constant date := (clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date;
  c record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'A follow-up call starts OPEN at version 1';
    END IF;
    IF pos_follow_up_person(NEW.created_by, NEW.branch_id) NOT IN ('OWNER', 'MANAGER') THEN
      RAISE EXCEPTION 'Only an Owner or Manager makes a follow-up call (PKQ-366)';
    END IF;
    -- Locked: "do not contact" set at the same time waits, or is seen here.
    SELECT active, no_contact_via INTO c FROM pos_customer WHERE id = NEW.customer_id AND branch_id = NEW.branch_id FOR SHARE;
    IF NOT FOUND OR NOT c.active OR c.no_contact_via IS NOT NULL THEN
      RAISE EXCEPTION 'A follow-up call is for an active customer of its branch who may be contacted';
    END IF;
    PERFORM pos_follow_up_person(NEW.assigned_to, NEW.branch_id);
    NEW.created_at := clock_timestamp();
  ELSE
    IF to_jsonb(NEW) - changing IS DISTINCT FROM to_jsonb(OLD) - changing THEN
      RAISE EXCEPTION 'Customer, kind and subject of a follow-up call do not change; cancel it and make another';
    END IF;
    IF OLD.status <> 'OPEN' THEN
      RAISE EXCEPTION 'A closed follow-up call does not change; make a new one';
    END IF;
    IF NEW.version <> OLD.version + 1 THEN
      RAISE EXCEPTION 'A step raises the version of a follow-up call by one';
    END IF;
    IF NEW.status <> 'OPEN' AND (NEW.assigned_to, NEW.due_date) IS DISTINCT FROM (OLD.assigned_to, OLD.due_date) THEN
      RAISE EXCEPTION 'Closing a follow-up call does not change its person or date';
    END IF;
    IF NEW.assigned_to <> OLD.assigned_to THEN
      PERFORM pos_follow_up_person(NEW.assigned_to, NEW.branch_id);
    END IF;
  END IF;
  IF (TG_OP = 'INSERT' OR NEW.due_date <> OLD.due_date) AND NEW.due_date NOT BETWEEN today AND today + 365 THEN
    RAISE EXCEPTION 'The day of a follow-up call is from today to 365 days ahead';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_follow_up_call_guard BEFORE INSERT OR UPDATE ON pos_follow_up_call FOR EACH ROW EXECUTE FUNCTION pos_guard_follow_up_call();
CREATE TRIGGER pos_follow_up_call_no_delete BEFORE DELETE ON pos_follow_up_call FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_follow_up_call_no_truncate BEFORE TRUNCATE ON pos_follow_up_call FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();
COMMENT ON TABLE pos_follow_up_call IS 'Follow-up calls (CRM-3), made by hand: only assigned_to, due_date and status change, each time with a row in pos_follow_up_event.';

-- 3. Steps. STOPPED: closed because "do not contact" was set on the customer's page.
CREATE TABLE pos_follow_up_event (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  call_id uuid NOT NULL,
  event_no integer NOT NULL CHECK (event_no > 0),
  action text NOT NULL CHECK (action IN ('MADE', 'CHANGED', 'ANSWERED', 'CANCELLED', 'STOPPED')),
  answer text CHECK (answer IN ('WILL_ORDER', 'NOT_NOW', 'NO_ANSWER', 'WRONG_NUMBER', 'COMPLAINED', 'NO_CONTACT')),
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 500 AND note = btrim(note) AND note !~ '[\x01-\x1f\x7f-\x9f]')),
  status text NOT NULL,
  assigned_to uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  due_date date NOT NULL,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_follow_up_event_no_unique UNIQUE (call_id, event_no),
  CONSTRAINT pos_follow_up_event_call FOREIGN KEY (call_id, branch_id) REFERENCES pos_follow_up_call (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_follow_up_event_made_first CHECK ((action = 'MADE') = (event_no = 1)),
  CONSTRAINT pos_follow_up_event_answer CHECK ((action = 'ANSWERED') = (answer IS NOT NULL)),
  CONSTRAINT pos_follow_up_event_reason CHECK (action <> 'CANCELLED' OR note IS NOT NULL),
  -- PKQ-366 (2): "no answer" keeps the call open, every other answer closes it.
  CONSTRAINT pos_follow_up_event_status CHECK (status = CASE
    WHEN action IN ('CANCELLED', 'STOPPED') THEN 'CANCELLED'
    WHEN action = 'ANSWERED' AND answer <> 'NO_ANSWER' THEN 'DONE'
    ELSE 'OPEN' END)
);
CREATE INDEX pos_follow_up_event_answered_idx ON pos_follow_up_event (branch_id, created_at DESC, id DESC) WHERE action = 'ANSWERED';
CREATE FUNCTION pos_guard_follow_up_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c record;
BEGIN
  SELECT version, status, assigned_to, due_date INTO c FROM pos_follow_up_call WHERE id = NEW.call_id AND branch_id = NEW.branch_id;
  IF NOT FOUND OR (NEW.event_no, NEW.status, NEW.assigned_to, NEW.due_date) IS DISTINCT FROM (c.version, c.status, c.assigned_to, c.due_date) THEN
    RAISE EXCEPTION 'A step of a follow-up call has the version and the state of its call';
  END IF;
  -- PKQ-366 (3): whoever has the call answers it, everything else is for Owner and Manager.
  IF pos_follow_up_person(NEW.created_by, NEW.branch_id) NOT IN ('OWNER', 'MANAGER') AND NOT (NEW.action = 'ANSWERED' AND NEW.created_by = NEW.assigned_to) THEN
    RAISE EXCEPTION 'Only an Owner or Manager does this step; others answer the calls given to them (PKQ-366)';
  END IF;
  IF NEW.answer = 'NO_ANSWER' AND NEW.due_date < (clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date THEN
    RAISE EXCEPTION '"No answer" needs a new day for the call (PKQ-366)';
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_follow_up_event_guard BEFORE INSERT ON pos_follow_up_event FOR EACH ROW EXECUTE FUNCTION pos_guard_follow_up_event();
CREATE TRIGGER pos_follow_up_event_no_delete BEFORE DELETE ON pos_follow_up_event FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_follow_up_event_no_truncate BEFORE TRUNCATE ON pos_follow_up_event FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_follow_up_event_immutable BEFORE UPDATE ON pos_follow_up_event FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
COMMENT ON TABLE pos_follow_up_event IS 'Steps and answers of the follow-up calls (CRM-3): created_by is who answered; never changed or deleted.';

-- Checked at COMMIT: no change of a call without its step; "asked not to be called" also marks the customer.
CREATE FUNCTION pos_check_follow_up_call() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  e record;
BEGIN
  SELECT answer INTO e FROM pos_follow_up_event WHERE call_id = NEW.id AND event_no = NEW.version;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Version % of a follow-up call has no step', NEW.version;
  END IF;
  IF e.answer = 'NO_CONTACT' AND EXISTS (SELECT 1 FROM pos_customer WHERE id = NEW.customer_id AND no_contact_via IS NULL) THEN
    RAISE EXCEPTION 'A customer who asked not to be called is marked "do not contact" (PKQ-344)';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_follow_up_call_has_event AFTER INSERT OR UPDATE ON pos_follow_up_call
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_follow_up_call();
-- PKQ-366 (4): "do not contact" closes the open call too.
CREATE FUNCTION pos_check_no_contact_closes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_follow_up_call k JOIN pos_customer c ON c.id = k.customer_id
             WHERE k.branch_id = NEW.branch_id AND k.customer_id = NEW.id AND k.status = 'OPEN' AND c.no_contact_via IS NOT NULL) THEN
    RAISE EXCEPTION 'A customer with "do not contact" has no open follow-up call (PKQ-366)';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_customer_no_contact_closes AFTER UPDATE OF no_contact_via ON pos_customer
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.no_contact_via IS NOT NULL) EXECUTE FUNCTION pos_check_no_contact_closes();

-- 4. Permissions (contract 2, R-3). Custom roles do not get them by themselves (ADR-0015): an Owner ticks them.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'crm.followup.view'), ('MANAGER', 'crm.followup.manage'), ('CASHIER', 'crm.followup.view')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once a call exists (never deleted), a customer is marked "do not contact",
-- or an Owner gave or blocked one of the new codes for a person or put it in a custom role. With data,
-- recovery is by restoring a backup.
LOCK TABLE pos_customer, pos_follow_up_call, pos_follow_up_event IN ACCESS EXCLUSIVE MODE;
LOCK TABLE user_permission_override, custom_role_permission IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_follow_up_call) OR EXISTS (SELECT 1 FROM pos_customer WHERE no_contact_via IS NOT NULL)
     OR EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('crm.followup.view', 'crm.followup.manage'))
     OR EXISTS (SELECT 1 FROM custom_role_permission WHERE permission_code IN ('crm.followup.view', 'crm.followup.manage')) THEN
    RAISE EXCEPTION 'Rollback of CRM-3 refused: follow-up calls, "do not contact" marks or permission settings of them exist';
  END IF;
END $$;
DELETE FROM role_permission WHERE permission_code IN ('crm.followup.view', 'crm.followup.manage');
DROP TRIGGER pos_customer_no_contact_closes ON pos_customer;
DROP TRIGGER pos_customer_no_contact_guard ON pos_customer;
DROP TABLE pos_follow_up_event;
DROP TABLE pos_follow_up_call;
DROP FUNCTION pos_check_no_contact_closes();
DROP FUNCTION pos_check_follow_up_call();
DROP FUNCTION pos_guard_follow_up_event();
DROP FUNCTION pos_guard_follow_up_call();
DROP FUNCTION pos_guard_customer_no_contact();
ALTER TABLE pos_customer DROP CONSTRAINT pos_customer_no_contact, DROP COLUMN no_contact_at, DROP COLUMN no_contact_by, DROP COLUMN no_contact_via;
DROP FUNCTION pos_follow_up_person(uuid, text);
