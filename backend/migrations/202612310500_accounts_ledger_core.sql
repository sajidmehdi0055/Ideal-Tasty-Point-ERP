-- Up Migration
-- Mahir parity slice 10.1, ledger core of the new Accounts module (docs/engineering/mahir-10.1-ledger-core-contract.md
-- 3, 4, 7; owner answers PKQ-192: chart of the design, July to June, the Owner approves what others write, the
-- Accountant sees the ledger, the Manager only his own entries). Additive: no POS, Inventory or Identity table or
-- rule is changed, only read-only foreign keys to pos_customer, pos_rider, supplier_master and app_user are added,
-- and role_permission gets the starting codes. No chart row is seeded here: POST /api/accounts/setup creates the
-- chart and the first year per branch (there is no branch table). The tables already carry what automatic entries
-- (10.3 / 10.4), sorting (10.3) and opening balances (10.2) need; their kinds are refused until those slices.
-- Entries, lines, decisions, files, skips and the audit are insert-only; every balance comes from acc_ledger_line.

-- 1. Helpers (Accounts-owned; no function of another module is called).
CREATE FUNCTION acc_reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Accounting records are insert-only: they are never changed or deleted';
END $$;

-- Who acts: the user row, never a role label. An active user of the branch, never a department screen. FOR SHARE: a
-- concurrent role change or switch-off commits first or waits.
CREATE FUNCTION acc_actor_role(p_user_id uuid, p_branch_id text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE u record;
BEGIN
  SELECT role, branch_id, active INTO u FROM app_user WHERE id = p_user_id FOR SHARE;
  IF u.role IS NULL OR NOT u.active OR u.branch_id <> p_branch_id OR u.role = 'STATION' THEN
    RAISE EXCEPTION 'ACTOR_INVALID: user % cannot write accounting records of branch %', p_user_id, p_branch_id;
  END IF;
  RETURN u.role;
END $$;

-- Q-7 (a), PKQ-192: an entry waits for the Owner unless an Owner wrote it. The (b) variant is "RETURN false".
CREATE FUNCTION acc_needs_decision(p_role text) RETURNS boolean LANGUAGE sql IMMUTABLE
RETURN p_role IS DISTINCT FROM 'OWNER';

CREATE FUNCTION acc_today() RETURNS date LANGUAGE sql VOLATILE
RETURN (clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date;

-- One transaction lock per year list / entry / file list; READ COMMITTED so the next statement sees the last holder.
CREATE FUNCTION acc_lock(p_key text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'The ledger is written only in READ COMMITTED transactions (now %)', current_setting('transaction_isolation');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_key, 0));
END $$;

-- 2. Chart of accounts: six fixed groups (a value list), accounts under them. system_key: the account the posting
--    rules use (fixed list, contract 3.1); hand_allowed false: mirrors another list, no hand-written line;
--    party_kind: every line names that customer / supplier / rider / staff member.
CREATE TABLE acc_account (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  code text NOT NULL CONSTRAINT acc_account_code_format CHECK (code ~ '^[0-9A-Za-z][0-9A-Za-z.-]{0,11}$'),
  name text NOT NULL CONSTRAINT acc_account_name_plain_text CHECK (char_length(name) BETWEEN 1 AND 80 AND name = btrim(name) AND name !~ '[[:cntrl:]]'),
  account_group text NOT NULL CHECK (account_group IN ('ASSET', 'LIABILITY', 'OWNER', 'INCOME', 'FOOD_COST', 'EXPENSE')),
  system_key text CHECK (system_key IN ('COUNTER_CASH', 'OFFICE_CASH', 'CARD_CLEARING', 'RIDER_CASH', 'CUSTOMERS', 'RIDER_DEBT', 'STOCK',
    'CASH_TO_SORT', 'BANK_TO_SORT', 'SUPPLIERS', 'SALES_TAX', 'OWNER_CAPITAL', 'OWNER_DRAWINGS', 'PAST_PROFIT', 'SALES', 'DELIVERY_INCOME',
    'DISCOUNT', 'REFUND', 'FOOD_USED', 'WASTAGE', 'PURCHASE_TAX', 'CASH_DIFFERENCE')),
  hand_allowed boolean NOT NULL,
  party_kind text CHECK (party_kind IN ('CUSTOMER', 'SUPPLIER', 'RIDER', 'STAFF')),
  active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT acc_account_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT acc_account_code_unique UNIQUE (branch_id, code),
  CONSTRAINT acc_account_system_key_unique UNIQUE (branch_id, system_key),
  CONSTRAINT acc_account_system_active CHECK (system_key IS NULL OR active)
);
CREATE UNIQUE INDEX acc_account_name_unique ON acc_account (branch_id, lower(name));

-- 3. Financial years and their months (created with the year). A month is OPEN or LOCKED; a year is closed in 10.9.
CREATE TABLE acc_year (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CONSTRAINT acc_year_name_plain_text CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name) AND name !~ '[[:cntrl:]]'),
  start_date date NOT NULL,
  end_date date NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  closed_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  closed_at timestamptz,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT acc_year_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT acc_year_start_unique UNIQUE (branch_id, start_date),
  CONSTRAINT acc_year_name_unique UNIQUE (branch_id, name),
  -- Whole months, at most twelve (a short first year is allowed).
  CONSTRAINT acc_year_whole_months CHECK (extract(day FROM start_date) = 1 AND extract(day FROM end_date + 1) = 1
    AND end_date > start_date AND end_date < (start_date + interval '1 year')::date),
  CONSTRAINT acc_year_closed CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL) AND (closed_at IS NULL) = (closed_by IS NULL))
);

CREATE TABLE acc_month (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  year_id uuid NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'LOCKED')),
  changed_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  changed_at timestamptz,
  reason text CHECK (reason IS NULL OR (char_length(reason) BETWEEN 1 AND 500 AND reason ~ '\S')),
  CONSTRAINT acc_month_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT acc_month_start_unique UNIQUE (branch_id, start_date),
  CONSTRAINT acc_month_year_fk FOREIGN KEY (year_id, branch_id) REFERENCES acc_year (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT acc_month_changed CHECK ((changed_by IS NULL) = (changed_at IS NULL) AND (status = 'OPEN' OR changed_by IS NOT NULL))
);

-- 4. Entry numbers JV-000001 (hand-written) and AE-000001 (automatic) per branch; the row is taken last in the entry's
--    transaction, so there is no gap and no duplicate.
CREATE TABLE acc_doc_counter (
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  series text NOT NULL CHECK (series IN ('JV', 'AE')),
  last_number bigint NOT NULL CHECK (last_number > 0),
  PRIMARY KEY (branch_id, series)
);

-- 5. Entries and their lines. Stamped by the guard (no grant): series, entry_number, event_date, needs_decision,
--    created_role, created_tx, created_at, and the date of a reversal (today).
CREATE TABLE acc_entry (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  series text NOT NULL CHECK (series IN ('JV', 'AE')),
  entry_number bigint NOT NULL CHECK (entry_number > 0),
  kind text NOT NULL CHECK (kind IN ('EXPENSE', 'MONEY_IN', 'TRANSFER', 'OWNER_DREW', 'JOURNAL', 'SORT', 'OPENING', 'REVERSAL', 'AUTO', 'YEAR_CLOSE')),
  entry_date date NOT NULL,
  event_date date NOT NULL,
  narration text NOT NULL CONSTRAINT acc_entry_narration_plain_text CHECK (char_length(narration) BETWEEN 1 AND 500 AND narration ~ '\S'),
  reference text CONSTRAINT acc_entry_reference_plain_text
    CHECK (reference IS NULL OR (char_length(reference) BETWEEN 1 AND 60 AND reference = btrim(reference) AND reference !~ '[[:cntrl:]]')),
  source_kind text CHECK (source_kind ~ '^[A-Z][A-Z0-9_]{0,39}$'),
  source_id uuid,
  source_step text CHECK (source_step ~ '^[A-Z0-9_]{1,40}$'),
  rule_version smallint CHECK (rule_version > 0),
  reverses_entry_id uuid,
  needs_decision boolean NOT NULL,
  created_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  created_role text,
  request_key text CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_tx xid8 NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT acc_entry_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT acc_entry_number_unique UNIQUE (branch_id, series, entry_number),
  CONSTRAINT acc_entry_request_unique UNIQUE (branch_id, created_by, request_key),
  -- One event can never post twice (all three are NOT NULL for an automatic entry, below).
  CONSTRAINT acc_entry_source_unique UNIQUE (branch_id, source_kind, source_id, source_step),
  CONSTRAINT acc_entry_reverses_fk FOREIGN KEY (reverses_entry_id, branch_id) REFERENCES acc_entry (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT acc_entry_auto CHECK (CASE WHEN kind = 'AUTO'
    THEN num_nulls(source_kind, source_id, source_step, rule_version) = 0 AND num_nonnulls(created_by, created_role, request_key, request_hash) = 0
         AND series = 'AE' AND NOT needs_decision
    ELSE num_nonnulls(source_kind, source_id, source_step, rule_version) = 0 AND num_nulls(created_by, created_role, request_key, request_hash) = 0
         AND series = 'JV' END),
  CONSTRAINT acc_entry_reversal CHECK ((kind = 'REVERSAL') = (reverses_entry_id IS NOT NULL)),
  CONSTRAINT acc_entry_event_date CHECK (event_date <= entry_date)
);
CREATE INDEX acc_entry_list_idx ON acc_entry (branch_id, created_at DESC, id DESC);
CREATE INDEX acc_entry_date_idx ON acc_entry (branch_id, entry_date);
CREATE INDEX acc_entry_reverses_idx ON acc_entry (reverses_entry_id) WHERE reverses_entry_id IS NOT NULL;
CREATE INDEX acc_entry_waiting_idx ON acc_entry (branch_id, entry_date) WHERE needs_decision;

CREATE TABLE acc_entry_line (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  entry_id uuid NOT NULL,
  line_no smallint NOT NULL CHECK (line_no BETWEEN 1 AND 200),
  account_id uuid NOT NULL,
  debit numeric(18,2) NOT NULL,
  credit numeric(18,2) NOT NULL,
  customer_id uuid,
  supplier_id uuid REFERENCES supplier_master (id) ON DELETE RESTRICT,
  rider_id uuid,
  staff_id uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  remark text CONSTRAINT acc_entry_line_remark_plain_text CHECK (remark IS NULL OR (char_length(remark) BETWEEN 1 AND 200 AND remark ~ '\S')),
  rule text CHECK (rule ~ '^[A-Z][0-9]{1,2}$'),
  settles_line_id uuid,
  CONSTRAINT acc_entry_line_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT acc_entry_line_no_unique UNIQUE (entry_id, line_no),
  CONSTRAINT acc_entry_line_entry_fk FOREIGN KEY (entry_id, branch_id) REFERENCES acc_entry (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT acc_entry_line_account_fk FOREIGN KEY (account_id, branch_id) REFERENCES acc_account (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT acc_entry_line_customer_fk FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT acc_entry_line_rider_fk FOREIGN KEY (rider_id, branch_id) REFERENCES pos_rider (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT acc_entry_line_settles_fk FOREIGN KEY (settles_line_id, branch_id) REFERENCES acc_entry_line (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT acc_entry_line_one_side CHECK (debit >= 0 AND credit >= 0 AND (debit = 0) <> (credit = 0)),
  CONSTRAINT acc_entry_line_one_party CHECK (num_nonnulls(customer_id, supplier_id, rider_id, staff_id) <= 1)
);
CREATE INDEX acc_entry_line_account_idx ON acc_entry_line (branch_id, account_id);
CREATE INDEX acc_entry_line_settles_idx ON acc_entry_line (settles_line_id) WHERE settles_line_id IS NOT NULL;

-- 6. The Owner's decision on an entry somebody else wrote (one, final).
CREATE TABLE acc_entry_decision (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  entry_id uuid NOT NULL CONSTRAINT acc_entry_decision_entry_unique UNIQUE,
  decision text NOT NULL CHECK (decision IN ('APPROVED', 'REJECTED')),
  reason text CHECK (reason IS NULL OR (char_length(reason) BETWEEN 1 AND 500 AND reason ~ '\S')),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_role text NOT NULL CONSTRAINT acc_entry_decision_owner CHECK (created_role = 'OWNER'),
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT acc_entry_decision_entry_fk FOREIGN KEY (entry_id, branch_id) REFERENCES acc_entry (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT acc_entry_decision_request_unique UNIQUE (branch_id, created_by, request_key),
  CONSTRAINT acc_entry_decision_reason CHECK ((decision = 'REJECTED') = (reason IS NOT NULL))
);

-- 7. Bill photo of an entry: the store, types, size and count limit of purchase_bill_file (Mahir 4.2).
CREATE TABLE acc_entry_file (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  entry_id uuid NOT NULL,
  media_type text NOT NULL CHECK (media_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  original_size_bytes integer NOT NULL CHECK (original_size_bytes BETWEEN 1 AND 5242880),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_path text NOT NULL UNIQUE
    CHECK (storage_path ~ '^[0-9]{4}/[0-9]{2}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|pdf)$'),
  uploaded_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT acc_entry_file_entry_fk FOREIGN KEY (entry_id, branch_id) REFERENCES acc_entry (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT acc_entry_file_not_larger CHECK (size_bytes <= original_size_bytes),
  CONSTRAINT acc_entry_file_path_is_id CHECK (storage_path LIKE '%/' || id::text || '.%'),
  CONSTRAINT acc_entry_file_extension_is_type CHECK ((media_type, substring(storage_path FROM '\.([a-z]+)$'))
    IN (('image/jpeg', 'jpg'), ('image/png', 'png'), ('image/webp', 'webp'), ('application/pdf', 'pdf'))),
  CONSTRAINT acc_entry_file_request_unique UNIQUE (branch_id, uploaded_by, request_key)
);
CREATE INDEX acc_entry_file_entry_idx ON acc_entry_file (entry_id, created_at);

-- 8. A source event that posts nothing (10.3 / 10.4; no grant in 10.1). created_by NULL: skipped by the software.
CREATE TABLE acc_source_skip (
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  source_kind text NOT NULL CHECK (source_kind ~ '^[A-Z][A-Z0-9_]{0,39}$'),
  source_id uuid NOT NULL,
  source_step text NOT NULL CHECK (source_step ~ '^[A-Z0-9_]{1,40}$'),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500 AND reason ~ '\S'),
  created_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (branch_id, source_kind, source_id, source_step)
);

-- 9. Audit (append-only), written by the database itself with every row above, in the same transaction; the runtime
--    role has no right on this table. actor NULL: an automatic entry.
CREATE TABLE acc_audit (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  action text NOT NULL CHECK (action IN ('ACCOUNT_CREATE', 'ACCOUNT_UPDATE', 'YEAR_CREATE', 'MONTH_LOCK', 'MONTH_REOPEN', 'ENTRY_CREATE',
    'ENTRY_APPROVE', 'ENTRY_REJECT', 'FILE_ADD')),
  entity_id uuid NOT NULL,
  actor_id uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  actor_role text,
  before_data jsonb CHECK (before_data IS NULL OR jsonb_typeof(before_data) = 'object'),
  after_data jsonb NOT NULL CHECK (jsonb_typeof(after_data) = 'object'),
  occurred_at timestamptz NOT NULL,
  CONSTRAINT acc_audit_before CHECK ((action IN ('ACCOUNT_UPDATE', 'MONTH_LOCK', 'MONTH_REOPEN')) = (before_data IS NOT NULL))
);
CREATE INDEX acc_audit_entity_idx ON acc_audit (branch_id, entity_id, occurred_at);

-- 10. The one definition of an entry's state and of what counts. An entry counts when an Owner wrote it or approved
--     it; a reversal is its own entry, so a reversed entry and its reversal both count and add up to zero.
CREATE VIEW acc_entry_state AS
SELECT e.id, e.branch_id,
       CASE WHEN d.decision = 'REJECTED' THEN 'REJECTED'
            WHEN e.needs_decision AND d.id IS NULL THEN 'WAITING'
            WHEN r.id IS NULL THEN 'POSTED'
            WHEN r.counts THEN 'REVERSED'
            ELSE 'REVERSAL_WAITING' END AS state,
       CASE WHEN NOT e.needs_decision THEN e.created_at WHEN d.decision = 'APPROVED' THEN d.created_at END AS posted_at,
       d.decision, d.reason AS decision_reason, d.created_by AS decided_by, d.created_at AS decided_at,
       r.id AS reversal_id
FROM acc_entry e
LEFT JOIN acc_entry_decision d ON d.entry_id = e.id
LEFT JOIN LATERAL (
  SELECT v.id, (NOT v.needs_decision OR vd.decision = 'APPROVED') AS counts
  FROM acc_entry v LEFT JOIN acc_entry_decision vd ON vd.entry_id = v.id
  WHERE v.reverses_entry_id = e.id AND vd.decision IS DISTINCT FROM 'REJECTED' LIMIT 1) r ON true;

CREATE VIEW acc_ledger_line AS
SELECT l.id, l.branch_id, l.entry_id, l.line_no, l.account_id, l.debit, l.credit, l.customer_id, l.supplier_id, l.rider_id, l.staff_id, l.remark,
       l.rule, l.settles_line_id, e.series, e.entry_number, e.kind, e.entry_date, e.event_date, e.narration, e.reference, e.created_at
FROM acc_entry_line l JOIN acc_entry e ON e.id = l.entry_id
WHERE NOT e.needs_decision OR EXISTS (SELECT 1 FROM acc_entry_decision d WHERE d.entry_id = e.id AND d.decision = 'APPROVED');

-- 11. Guards.
-- Account: the key, hand_allowed and party_kind are fixed; a system account is never switched off and keeps its
-- group; a group cannot change once the account has a line. Code and name may always change.
CREATE FUNCTION acc_guard_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM acc_actor_role(NEW.created_by, NEW.branch_id);
    NEW.active := true;
    NEW.created_at := clock_timestamp();
    NEW.updated_by := NEW.created_by;
    NEW.updated_at := NEW.created_at;
    RETURN NEW;
  END IF;
  IF NEW.id <> OLD.id OR NEW.branch_id <> OLD.branch_id OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at
     OR NEW.hand_allowed <> OLD.hand_allowed OR NEW.party_kind IS DISTINCT FROM OLD.party_kind THEN
    RAISE EXCEPTION 'Account: id, branch, creation, hand_allowed and party_kind are fixed';
  END IF;
  IF NEW.system_key IS DISTINCT FROM OLD.system_key THEN
    RAISE EXCEPTION 'SYSTEM_ACCOUNT: the system key of an account is fixed';
  END IF;
  IF OLD.system_key IS NOT NULL AND (NOT NEW.active OR NEW.account_group <> OLD.account_group) THEN
    RAISE EXCEPTION 'SYSTEM_ACCOUNT: a system account is not switched off and keeps its group';
  END IF;
  IF NEW.account_group <> OLD.account_group AND EXISTS (SELECT 1 FROM acc_entry_line l WHERE l.account_id = OLD.id) THEN
    RAISE EXCEPTION 'ACCOUNT_IN_USE: the group cannot change once the account has a line';
  END IF;
  PERFORM acc_actor_role(NEW.updated_by, NEW.branch_id);
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER acc_account_guard BEFORE INSERT OR UPDATE ON acc_account FOR EACH ROW EXECUTE FUNCTION acc_guard_account();

-- Year: years of a branch never overlap (lock per branch, then the check). Its dates and name are fixed.
CREATE FUNCTION acc_guard_year() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id <> OLD.id OR NEW.branch_id <> OLD.branch_id OR NEW.name <> OLD.name OR NEW.start_date <> OLD.start_date OR NEW.end_date <> OLD.end_date
       OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
      RAISE EXCEPTION 'Financial year: only its status changes';
    END IF;
    RETURN NEW;
  END IF;
  PERFORM acc_lock('acc_year:' || NEW.branch_id);
  PERFORM acc_actor_role(NEW.created_by, NEW.branch_id);
  IF EXISTS (SELECT 1 FROM acc_year y WHERE y.branch_id = NEW.branch_id AND y.start_date <= NEW.end_date AND y.end_date >= NEW.start_date) THEN
    RAISE EXCEPTION 'YEAR_OVERLAP: the branch already has a financial year in these dates';
  END IF;
  NEW.status := 'OPEN';
  NEW.closed_by := NULL;
  NEW.closed_at := NULL;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER acc_year_guard BEFORE INSERT OR UPDATE ON acc_year FOR EACH ROW EXECUTE FUNCTION acc_guard_year();

-- The months of a new year, by the database (the runtime role cannot insert a month).
CREATE FUNCTION acc_create_months() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  INSERT INTO acc_month (id, branch_id, year_id, start_date, end_date)
  SELECT gen_random_uuid(), NEW.branch_id, NEW.id, m::date, (m + interval '1 month - 1 day')::date
  FROM generate_series(NEW.start_date::timestamp, NEW.end_date::timestamp, interval '1 month') AS m;
  RETURN NULL;
END $$;
CREATE TRIGGER acc_year_months AFTER INSERT ON acc_year FOR EACH ROW EXECUTE FUNCTION acc_create_months();

-- Month lock / reopen. The update holds the month row, so it waits for every posting that holds it FOR SHARE and then
-- checks with what they committed: lock only a month that is over, with no entry waiting, in an open year; reopen
-- only by an Owner with a reason.
CREATE FUNCTION acc_guard_month() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor_role text; year_status text;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'The ledger is written only in READ COMMITTED transactions (now %)', current_setting('transaction_isolation');
  END IF;
  IF NEW.id <> OLD.id OR NEW.branch_id <> OLD.branch_id OR NEW.year_id <> OLD.year_id OR NEW.start_date <> OLD.start_date OR NEW.end_date <> OLD.end_date THEN
    RAISE EXCEPTION 'Month: only its lock state changes';
  END IF;
  IF NEW.status = OLD.status THEN
    RAISE EXCEPTION 'MONTH_STATE_CHANGED: the month is already %', OLD.status;
  END IF;
  IF NEW.changed_by IS NULL THEN
    RAISE EXCEPTION 'Month: who changes the lock state is required';
  END IF;
  actor_role := acc_actor_role(NEW.changed_by, NEW.branch_id);
  SELECT status INTO year_status FROM acc_year WHERE id = OLD.year_id;
  IF year_status = 'CLOSED' THEN
    RAISE EXCEPTION 'YEAR_CLOSED: the financial year of this month is closed';
  END IF;
  IF NEW.status = 'LOCKED' THEN
    IF OLD.end_date >= acc_today() THEN
      RAISE EXCEPTION 'MONTH_NOT_OVER: a month is locked only after its last day';
    END IF;
    IF EXISTS (SELECT 1 FROM acc_entry e WHERE e.branch_id = OLD.branch_id AND e.entry_date BETWEEN OLD.start_date AND OLD.end_date AND e.needs_decision
               AND NOT EXISTS (SELECT 1 FROM acc_entry_decision d WHERE d.entry_id = e.id)) THEN
      RAISE EXCEPTION 'MONTH_HAS_WAITING: an entry of this month still waits for the Owner';
    END IF;
    NEW.reason := NULL;
  ELSE
    IF actor_role <> 'OWNER' THEN
      RAISE EXCEPTION 'ACC_OWNER_ONLY: only an Owner reopens a locked month';
    END IF;
    IF NEW.reason IS NULL THEN
      RAISE EXCEPTION 'Month: a reopening needs its reason';
    END IF;
  END IF;
  NEW.changed_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER acc_month_guard BEFORE UPDATE ON acc_month FOR EACH ROW EXECUTE FUNCTION acc_guard_month();

-- The open month of a date, held FOR SHARE until commit (contract 3.1 rule 3, 4): refuses a date without a year, a
-- closed year and a locked month. A lock that commits first is seen here; a lock that comes later waits for us.
CREATE FUNCTION acc_hold_open_month(p_branch_id text, p_date date) RETURNS void LANGUAGE plpgsql AS $$
DECLARE m record;
BEGIN
  SELECT mo.status, y.status AS year_status INTO m
  FROM acc_month mo JOIN acc_year y ON y.id = mo.year_id
  WHERE mo.branch_id = p_branch_id AND p_date BETWEEN mo.start_date AND mo.end_date FOR SHARE OF mo;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NO_YEAR: no financial year holds the date %', p_date;
  END IF;
  IF m.year_status = 'CLOSED' THEN
    RAISE EXCEPTION 'YEAR_CLOSED: the financial year of % is closed', p_date;
  END IF;
  IF m.status = 'LOCKED' THEN
    RAISE EXCEPTION 'MONTH_LOCKED: the month of % is locked', p_date;
  END IF;
END $$;

-- Entry. Lock order (contract 4): month row, the lock of the entry a reversal reverses, counter row (last).
CREATE FUNCTION acc_guard_entry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target record;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'The ledger is written only in READ COMMITTED transactions (now %)', current_setting('transaction_isolation');
  END IF;
  IF NEW.kind IN ('SORT', 'OPENING', 'YEAR_CLOSE') THEN
    RAISE EXCEPTION 'ENTRY_KIND_NOT_BUILT: entries of kind % come with a later slice', NEW.kind;
  END IF;
  NEW.created_at := clock_timestamp();
  NEW.created_tx := pg_current_xact_id();
  IF NEW.kind = 'AUTO' THEN
    NEW.series := 'AE';
    NEW.created_role := NULL;
    NEW.needs_decision := false;
    NEW.event_date := COALESCE(NEW.event_date, NEW.entry_date);
  ELSE
    NEW.series := 'JV';
    NEW.created_role := acc_actor_role(NEW.created_by, NEW.branch_id);
    NEW.needs_decision := acc_needs_decision(NEW.created_role);
    IF NEW.kind = 'REVERSAL' THEN
      NEW.entry_date := acc_today();
    END IF;
    NEW.event_date := NEW.entry_date;
  END IF;
  PERFORM acc_hold_open_month(NEW.branch_id, NEW.entry_date);
  IF NEW.kind = 'REVERSAL' THEN
    PERFORM acc_lock('acc_entry:' || NEW.reverses_entry_id::text);
    SELECT e.branch_id, e.kind, s.state INTO target FROM acc_entry e JOIN acc_entry_state s ON s.id = e.id WHERE e.id = NEW.reverses_entry_id;
    IF target.branch_id IS DISTINCT FROM NEW.branch_id THEN
      RAISE EXCEPTION 'Reversal: the entry must be of the branch';
    END IF;
    IF target.kind = 'AUTO' THEN
      RAISE EXCEPTION 'ENTRY_IS_AUTOMATIC: an automatic entry is corrected at its source, never reversed by hand';
    END IF;
    IF target.kind = 'REVERSAL' THEN
      RAISE EXCEPTION 'ENTRY_IS_REVERSAL: a reversal is not reversed; write the entry again';
    END IF;
    IF target.state IN ('REVERSAL_WAITING', 'REVERSED') THEN
      RAISE EXCEPTION 'REVERSAL_EXISTS: this entry already has a reversal';
    END IF;
    IF target.state <> 'POSTED' THEN
      RAISE EXCEPTION 'ENTRY_NOT_POSTED: only an entry that counts is reversed (now %)', target.state;
    END IF;
  END IF;
  INSERT INTO acc_doc_counter AS c (branch_id, series, last_number) VALUES (NEW.branch_id, NEW.series, 1)
  ON CONFLICT (branch_id, series) DO UPDATE SET last_number = c.last_number + 1
  RETURNING c.last_number INTO NEW.entry_number;
  RETURN NEW;
END $$;
CREATE TRIGGER acc_entry_guard BEFORE INSERT ON acc_entry FOR EACH ROW EXECUTE FUNCTION acc_guard_entry();

-- The counter moves one number at a time (Security review MINOR-1): a new row starts at 1, a change is exactly + 1 and
-- never touches the branch or the series, whoever writes it. Delete and truncate are refused in section 13.
CREATE FUNCTION acc_guard_doc_counter() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.last_number <> 1 THEN
      RAISE EXCEPTION 'Entry numbers: a new counter starts at 1';
    END IF;
  ELSIF NEW.branch_id <> OLD.branch_id OR NEW.series <> OLD.series OR NEW.last_number <> OLD.last_number + 1 THEN
    RAISE EXCEPTION 'Entry numbers: the counter only moves to the next number';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER acc_doc_counter_guard BEFORE INSERT OR UPDATE ON acc_doc_counter FOR EACH ROW EXECUTE FUNCTION acc_guard_doc_counter();

-- Line: only in its entry's own transaction; the account is held FOR SHARE (a switch-off or group change waits). A
-- hand-written line needs an active account that takes hand entries; a reversal mirrors whatever was posted.
CREATE FUNCTION acc_guard_entry_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE entry record; account record;
BEGIN
  SELECT e.branch_id, e.kind, e.created_tx INTO entry FROM acc_entry e WHERE e.id = NEW.entry_id;
  IF entry.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'Entry line: the entry must be of the branch';
  END IF;
  IF entry.created_tx <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'Entry line: a line is written only together with its entry';
  END IF;
  SELECT a.active, a.hand_allowed, a.party_kind INTO account FROM acc_account a WHERE a.id = NEW.account_id AND a.branch_id = NEW.branch_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ACCOUNT_NOT_FOUND: the account must be of the branch';
  END IF;
  IF entry.kind IN ('EXPENSE', 'MONEY_IN', 'TRANSFER', 'OWNER_DREW', 'JOURNAL') THEN
    IF NOT account.active THEN
      RAISE EXCEPTION 'ACCOUNT_INACTIVE: a switched-off account takes no hand-written line';
    END IF;
    IF NOT account.hand_allowed THEN
      RAISE EXCEPTION 'ACCOUNT_NOT_BY_HAND: this account is written by the software only';
    END IF;
  END IF;
  IF (COALESCE(account.party_kind, '') = 'CUSTOMER') <> (NEW.customer_id IS NOT NULL) OR (COALESCE(account.party_kind, '') = 'SUPPLIER') <> (NEW.supplier_id IS NOT NULL)
     OR (COALESCE(account.party_kind, '') = 'RIDER') <> (NEW.rider_id IS NOT NULL) OR (COALESCE(account.party_kind, '') = 'STAFF') <> (NEW.staff_id IS NOT NULL) THEN
    RAISE EXCEPTION 'PARTY_REQUIRED: a line names exactly the kind of name its account asks for (%), and none otherwise', COALESCE(account.party_kind, 'none');
  END IF;
  IF NEW.staff_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.staff_id AND u.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'PARTY_NOT_FOUND: the staff member must be a user of the branch';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER acc_entry_line_guard BEFORE INSERT ON acc_entry_line FOR EACH ROW EXECUTE FUNCTION acc_guard_entry_line();

-- Balanced (contract 3.1 rule 1), checked at commit: at least two lines numbered 1 … n, Σ debit = Σ credit > 0; a
-- reversal is the exact mirror of the entry it reverses.
CREATE FUNCTION acc_check_entry_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_entry uuid; v_reverses uuid; s record;
BEGIN
  IF TG_TABLE_NAME = 'acc_entry' THEN
    v_entry := NEW.id;
  ELSE
    v_entry := NEW.entry_id;
  END IF;
  SELECT count(*) AS n, COALESCE(max(line_no), 0) AS last_no, COALESCE(sum(debit), 0) AS debit, COALESCE(sum(credit), 0) AS credit INTO s
  FROM acc_entry_line WHERE entry_id = v_entry;
  IF s.n < 2 OR s.last_no <> s.n OR s.debit <> s.credit OR s.debit <= 0 THEN
    RAISE EXCEPTION 'ENTRY_NOT_BALANCED: an entry has at least two lines numbered from 1 and both sides equal and above zero (lines %, debit %, credit %)',
      s.n, s.debit, s.credit;
  END IF;
  SELECT reverses_entry_id INTO v_reverses FROM acc_entry WHERE id = v_entry;
  IF v_reverses IS NOT NULL AND EXISTS (
    SELECT 1 FROM (SELECT * FROM acc_entry_line WHERE entry_id = v_entry) r
    FULL JOIN (SELECT * FROM acc_entry_line WHERE entry_id = v_reverses) o USING (line_no)
    WHERE r.id IS NULL OR o.id IS NULL OR r.account_id <> o.account_id OR r.debit <> o.credit OR r.credit <> o.debit
       OR r.customer_id IS DISTINCT FROM o.customer_id OR r.supplier_id IS DISTINCT FROM o.supplier_id
       OR r.rider_id IS DISTINCT FROM o.rider_id OR r.staff_id IS DISTINCT FROM o.staff_id) THEN
    RAISE EXCEPTION 'REVERSAL_NOT_MIRROR: a reversal has the lines of its entry with the sides exchanged';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER acc_entry_balanced AFTER INSERT ON acc_entry DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION acc_check_entry_balanced();
CREATE CONSTRAINT TRIGGER acc_entry_line_balanced AFTER INSERT ON acc_entry_line DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION acc_check_entry_balanced();

-- Decision: once, by an Owner of the branch, on an entry that waits, in an open month (contract 4).
CREATE FUNCTION acc_guard_entry_decision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE entry record;
BEGIN
  SELECT e.branch_id, e.entry_date, e.needs_decision INTO entry FROM acc_entry e WHERE e.id = NEW.entry_id;
  IF entry.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'Entry decision: the entry must be of the branch';
  END IF;
  PERFORM acc_hold_open_month(NEW.branch_id, entry.entry_date);
  PERFORM acc_lock('acc_entry:' || NEW.entry_id::text);
  IF NOT entry.needs_decision OR EXISTS (SELECT 1 FROM acc_entry_decision d WHERE d.entry_id = NEW.entry_id) THEN
    RAISE EXCEPTION 'ENTRY_NOT_WAITING: this entry is not waiting for approval';
  END IF;
  NEW.created_role := acc_actor_role(NEW.created_by, NEW.branch_id);
  IF NEW.created_role <> 'OWNER' THEN
    RAISE EXCEPTION 'ACC_OWNER_ONLY: only an Owner approves or rejects an entry';
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER acc_entry_decision_guard BEFORE INSERT ON acc_entry_decision FOR EACH ROW EXECUTE FUNCTION acc_guard_entry_decision();

-- File: at most 5 per entry, of the entry's branch (as inventory_guard_purchase_bill_file).
CREATE FUNCTION acc_guard_entry_file() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE files integer;
BEGIN
  PERFORM acc_lock('acc_entry_file:' || NEW.entry_id::text);
  IF NOT EXISTS (SELECT 1 FROM acc_entry e WHERE e.id = NEW.entry_id AND e.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'Entry file: the branch must be the entry''s';
  END IF;
  PERFORM acc_actor_role(NEW.uploaded_by, NEW.branch_id);
  SELECT count(*) INTO files FROM acc_entry_file WHERE entry_id = NEW.entry_id;
  IF files >= 5 THEN
    RAISE EXCEPTION 'Entry file: an entry has at most 5 files' USING ERRCODE = 'check_violation', CONSTRAINT = 'acc_entry_file_limit';
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER acc_entry_file_guard BEFORE INSERT ON acc_entry_file FOR EACH ROW EXECUTE FUNCTION acc_guard_entry_file();

-- 12. Audit writer. SECURITY DEFINER (as inventory_write_supplier_ledger_audit): no write can miss its audit row and
--     the runtime role cannot write one.
CREATE FUNCTION acc_write_audit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE act text; actor uuid; actor_role text; at_time timestamptz; before_row jsonb;
  after_row jsonb := to_jsonb(NEW) - ARRAY['request_key', 'request_hash', 'created_tx'];
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'acc_account' THEN
      act := CASE TG_OP WHEN 'INSERT' THEN 'ACCOUNT_CREATE' ELSE 'ACCOUNT_UPDATE' END;
      actor := (after_row->>'updated_by')::uuid;
      at_time := (after_row->>'updated_at')::timestamptz;
    WHEN 'acc_year' THEN
      act := 'YEAR_CREATE';
      actor := (after_row->>'created_by')::uuid;
      at_time := (after_row->>'created_at')::timestamptz;
    WHEN 'acc_month' THEN
      act := CASE after_row->>'status' WHEN 'LOCKED' THEN 'MONTH_LOCK' ELSE 'MONTH_REOPEN' END;
      actor := (after_row->>'changed_by')::uuid;
      at_time := (after_row->>'changed_at')::timestamptz;
    WHEN 'acc_entry' THEN
      act := 'ENTRY_CREATE';
      actor := (after_row->>'created_by')::uuid;
      actor_role := after_row->>'created_role';
      at_time := (after_row->>'created_at')::timestamptz;
    WHEN 'acc_entry_decision' THEN
      act := CASE after_row->>'decision' WHEN 'APPROVED' THEN 'ENTRY_APPROVE' ELSE 'ENTRY_REJECT' END;
      actor := (after_row->>'created_by')::uuid;
      actor_role := after_row->>'created_role';
      at_time := (after_row->>'created_at')::timestamptz;
    WHEN 'acc_entry_file' THEN
      act := 'FILE_ADD';
      actor := (after_row->>'uploaded_by')::uuid;
      at_time := (after_row->>'created_at')::timestamptz;
  END CASE;
  IF TG_OP = 'UPDATE' THEN
    before_row := to_jsonb(OLD);
  END IF;
  IF actor_role IS NULL AND actor IS NOT NULL THEN
    SELECT role INTO actor_role FROM app_user WHERE id = actor;
  END IF;
  INSERT INTO acc_audit (id, branch_id, action, entity_id, actor_id, actor_role, before_data, after_data, occurred_at)
  VALUES (gen_random_uuid(), NEW.branch_id, act, NEW.id, actor, actor_role, before_row, after_row, at_time);
  RETURN NULL;
END $$;
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION acc_write_audit() SET search_path = %I, pg_temp', current_schema());
  EXECUTE format('ALTER FUNCTION acc_create_months() SET search_path = %I, pg_temp', current_schema());
END $$;
REVOKE ALL ON FUNCTION acc_write_audit() FROM PUBLIC;
REVOKE ALL ON FUNCTION acc_create_months() FROM PUBLIC;

CREATE TRIGGER acc_account_audit AFTER INSERT OR UPDATE ON acc_account FOR EACH ROW EXECUTE FUNCTION acc_write_audit();
CREATE TRIGGER acc_year_audit AFTER INSERT ON acc_year FOR EACH ROW EXECUTE FUNCTION acc_write_audit();
CREATE TRIGGER acc_month_audit AFTER UPDATE ON acc_month FOR EACH ROW EXECUTE FUNCTION acc_write_audit();
CREATE TRIGGER acc_entry_audit AFTER INSERT ON acc_entry FOR EACH ROW EXECUTE FUNCTION acc_write_audit();
CREATE TRIGGER acc_entry_decision_audit AFTER INSERT ON acc_entry_decision FOR EACH ROW EXECUTE FUNCTION acc_write_audit();
CREATE TRIGGER acc_entry_file_audit AFTER INSERT ON acc_entry_file FOR EACH ROW EXECUTE FUNCTION acc_write_audit();

-- 13. Insert-only tables refuse UPDATE, DELETE and TRUNCATE; accounts, years, months and the counter are never
--     deleted or truncated.
DO $$ DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['acc_entry', 'acc_entry_line', 'acc_entry_decision', 'acc_entry_file', 'acc_source_skip', 'acc_audit'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION acc_reject_mutation()', t || '_immutable', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION acc_reject_mutation()', t || '_no_truncate', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['acc_account', 'acc_year', 'acc_month', 'acc_doc_counter'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION acc_reject_mutation()', t || '_no_delete', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION acc_reject_mutation()', t || '_no_truncate', t);
  END LOOP;
END $$;

-- 14. Permissions (contract 7 and its status block; PKQ-192). accounts.entry.approve and accounts.period.reopen are
--     Owner-only (never stored). accounts.chart.manage and accounts.period.lock start with the Owner only, and
--     accounts.ledger.view is not given to the Manager (Q-16 a): the Owner may tick them for others.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'accounts.entry.record'),
  ('ACCOUNTANT', 'accounts.entry.record'), ('ACCOUNTANT', 'accounts.ledger.view')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once anything of the ledger exists: an account (so also any year, entry or file made
-- after the set-up), a year, an entry number, a skip, an audit row, or a grant of the new codes to one user or to a
-- custom role. Accounting records are never deleted.
LOCK TABLE acc_account, acc_year, acc_month, acc_doc_counter, acc_entry, acc_entry_line, acc_entry_decision, acc_entry_file, acc_source_skip, acc_audit,
  user_permission_override, custom_role_permission IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM acc_account) OR EXISTS (SELECT 1 FROM acc_year) OR EXISTS (SELECT 1 FROM acc_month) OR EXISTS (SELECT 1 FROM acc_doc_counter)
     OR EXISTS (SELECT 1 FROM acc_entry) OR EXISTS (SELECT 1 FROM acc_entry_line) OR EXISTS (SELECT 1 FROM acc_entry_decision)
     OR EXISTS (SELECT 1 FROM acc_entry_file) OR EXISTS (SELECT 1 FROM acc_source_skip) OR EXISTS (SELECT 1 FROM acc_audit)
     OR EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code LIKE 'accounts.%')
     OR EXISTS (SELECT 1 FROM custom_role_permission WHERE permission_code LIKE 'accounts.%') THEN
    RAISE EXCEPTION 'Rollback of slice 10.1 refused: accounts, years, entries, their numbers, audit rows or grants of the accounts codes exist and are never deleted';
  END IF;
END $$;
-- The seeds and any later grant of the new codes to a built-in role (configuration; 4.4 precedent).
DELETE FROM role_permission WHERE permission_code LIKE 'accounts.%';
DROP VIEW acc_ledger_line;
DROP VIEW acc_entry_state;
DROP TABLE acc_audit;
DROP TABLE acc_source_skip;
DROP TABLE acc_entry_file;
DROP TABLE acc_entry_decision;
DROP TABLE acc_entry_line;
DROP TABLE acc_entry;
DROP TABLE acc_doc_counter;
DROP TABLE acc_month;
DROP TABLE acc_year;
DROP TABLE acc_account;
DROP FUNCTION acc_write_audit();
DROP FUNCTION acc_guard_entry_file();
DROP FUNCTION acc_guard_entry_decision();
DROP FUNCTION acc_check_entry_balanced();
DROP FUNCTION acc_guard_entry_line();
DROP FUNCTION acc_guard_doc_counter();
DROP FUNCTION acc_guard_entry();
DROP FUNCTION acc_hold_open_month(text, date);
DROP FUNCTION acc_guard_month();
DROP FUNCTION acc_create_months();
DROP FUNCTION acc_guard_year();
DROP FUNCTION acc_guard_account();
DROP FUNCTION acc_lock(text);
DROP FUNCTION acc_today();
DROP FUNCTION acc_needs_decision(text);
DROP FUNCTION acc_actor_role(uuid, text);
DROP FUNCTION acc_reject_mutation();
