-- Up Migration
-- PUR-2 (docs/engineering/pur-2-contract.md; plan pos-kds-purchaser-plan.md B.9
-- R-95, R-100, R-104 ... R-106, PUR-2; PKQ-15, PKQ-16, PKQ-83 answered
-- 2026-12-13 / 14): the purchaser cash account (append-only
-- signed entries, balance = SUM, never stored), settlements, match reviews,
-- retry identities, the live types PURCHASER_ACCOUNT / PURCHASER_MATCH, the
-- outbox / notification entity type PURCHASER_ACCOUNT, the starting
-- permissions, and the PURCHASE / PURCHASE_CANCELLED entries of the cash
-- purchases PUR-1 already holds. No stock effect, no purchase record, no
-- Inventory or POS table written (the drawer advance's CASH_OUT is written by
-- POS code at run time, contract 5.2; this table only references it).
-- Additive: new tables, functions, triggers; four value lists widened in place;
-- the PUR-1 CHECK data_change_user_scope re-created with one more type. No
-- existing row changes.
-- Order: numbered after PUR-1 (202612170010) and POS-5 (202612180010); whichever
-- lands second renumbers above main's highest at merge time.

-- 1. Value lists widened in place (PUR-1 contract 2.2 pattern): read from the
-- constraint as it is now, values appended, never re-written from a fixed text.
DO $$
DECLARE
  c record;
  vals text[];
  v text;
  named integer := 0;
BEGIN
  FOR c IN
    SELECT con.oid, con.conrelid::regclass AS tbl, con.conname, x.col, x.add_values
    FROM pg_constraint con
    JOIN (VALUES
      ('data_change_entity_type_check', 'entity_type', ARRAY['PURCHASER_ACCOUNT', 'PURCHASER_MATCH']),
      ('outbox_event_entity_type_check', 'entity_type', ARRAY['PURCHASER_ACCOUNT']),
      ('notification_entity_type_check', 'entity_type', ARRAY['PURCHASER_ACCOUNT']),
      ('notification_action_entity_type_check', 'entity_type', ARRAY['PURCHASER_ACCOUNT'])
    ) AS x(conname, col, add_values) ON x.conname = con.conname
    WHERE con.connamespace = current_schema()::regnamespace AND con.contype = 'c'
    ORDER BY 3
  LOOP
    IF pg_get_constraintdef(c.oid) !~ ('^CHECK \(\(' || c.col || ' = ANY \(ARRAY\[[^]]*\]\)\)\)$') THEN
      RAISE EXCEPTION 'Constraint % is not a plain value list: %', c.conname, pg_get_constraintdef(c.oid);
    END IF;
    SELECT array_agg(m.v[1] ORDER BY m.n) INTO vals
      FROM regexp_matches(pg_get_constraintdef(c.oid), '''([^'']+)''::text', 'g') WITH ORDINALITY AS m(v, n);
    FOREACH v IN ARRAY c.add_values LOOP
      IF v = ANY (vals) THEN
        RAISE EXCEPTION 'Constraint % already allows %', c.conname, v;
      END IF;
      vals := vals || v;
    END LOOP;
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK (%I IN (%s))', c.tbl, c.conname, c.conname, c.col,
      (SELECT string_agg(quote_literal(u.v), ', ' ORDER BY u.n) FROM unnest(vals) WITH ORDINALITY AS u(v, n)));
    named := named + 1;
  END LOOP;
  IF named <> 4 THEN
    RAISE EXCEPTION 'Expected 4 value-list constraints to widen, found %', named;
  END IF;
END $$;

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

-- 7. Backfill (before the guards exist): an account for every Purchaser user
-- and every user with a purchase; the PURCHASE entry of every submitted cash
-- purchase (at its submit time) and the PURCHASE_CANCELLED entry of every
-- cash purchase cancelled after submit (at its cancel time, by its canceller).
-- Credit purchases and drafts get none (R-100). Roles from the PUR-1 audit.
-- Branch: the account takes the user's branch (app_user.branch_id), and every
-- entry the purchase's branch. The project runs one branch today, so they agree;
-- the check below refuses the migration if a purchase's branch ever differs
-- from its purchaser's account branch (contract 6.1).
INSERT INTO purchaser_account (purchaser_id, branch_id)
SELECT u.id, u.branch_id FROM app_user u WHERE u.role = 'PURCHASER'
ON CONFLICT (purchaser_id) DO NOTHING;
INSERT INTO purchaser_account (purchaser_id, branch_id)
SELECT DISTINCT p.purchaser_id, p.branch_id FROM purchaser_purchase p
ON CONFLICT (purchaser_id) DO NOTHING;

INSERT INTO purchaser_cash_entry (id, branch_id, purchaser_id, kind, amount, entry_date, purchase_id, origin, recorded_by,
  recorded_role, session_id, created_at)
SELECT gen_random_uuid(), p.branch_id, p.purchaser_id, 'PURCHASE', -p.total, p.purchased_on, p.id, 'MIGRATION', p.purchaser_id,
       a.actor_role, a.session_id, p.submitted_at
FROM purchaser_purchase p
JOIN LATERAL (SELECT actor_role, session_id FROM purchaser_purchase_audit
              WHERE purchase_id = p.id AND action = 'SUBMIT' ORDER BY occurred_at DESC LIMIT 1) a ON true
WHERE p.submitted_at IS NOT NULL AND p.payment = 'CASH' AND p.total > 0;

INSERT INTO purchaser_cash_entry (id, branch_id, purchaser_id, kind, amount, entry_date, purchase_id, origin, recorded_by,
  recorded_role, session_id, created_at)
SELECT gen_random_uuid(), p.branch_id, p.purchaser_id, 'PURCHASE_CANCELLED', p.total,
       (p.cancelled_at AT TIME ZONE 'Asia/Karachi')::date, p.id, 'MIGRATION', p.cancelled_by, a.actor_role, a.session_id, p.cancelled_at
FROM purchaser_purchase p
JOIN LATERAL (SELECT actor_role, session_id FROM purchaser_purchase_audit
              WHERE purchase_id = p.id AND action = 'CANCEL' ORDER BY occurred_at DESC LIMIT 1) a ON true
WHERE p.status = 'CANCELLED' AND p.submitted_at IS NOT NULL AND p.payment = 'CASH' AND p.total > 0;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM purchaser_purchase p JOIN purchaser_account a ON a.purchaser_id = p.purchaser_id
             WHERE a.branch_id <> p.branch_id) THEN
    RAISE EXCEPTION 'PUR-2 backfill: a purchase is in another branch than its purchaser''s account';
  END IF;
  IF EXISTS (SELECT 1 FROM purchaser_purchase p WHERE p.submitted_at IS NOT NULL AND p.payment = 'CASH' AND p.total > 0
             AND NOT EXISTS (SELECT 1 FROM purchaser_cash_entry e WHERE e.purchase_id = p.id AND e.kind = 'PURCHASE')) THEN
    RAISE EXCEPTION 'PUR-2 backfill: a submitted cash purchase has no SUBMIT audit row';
  END IF;
  IF EXISTS (SELECT 1 FROM purchaser_purchase p WHERE p.status = 'CANCELLED' AND p.submitted_at IS NOT NULL AND p.payment = 'CASH'
             AND p.total > 0
             AND NOT EXISTS (SELECT 1 FROM purchaser_cash_entry e WHERE e.purchase_id = p.id AND e.kind = 'PURCHASE_CANCELLED')) THEN
    RAISE EXCEPTION 'PUR-2 backfill: a cancelled cash purchase has no CANCEL audit row';
  END IF;
END $$;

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

-- Down Migration
-- Refuses (and changes nothing) once any PUR-2 record exists that is not
-- derived from PUR-1 data: an APP cash entry, a settlement, a review, a retry
-- identity, an account live version, a PURCHASER_ACCOUNT / PURCHASER_MATCH data
-- change, an outbox / notification / action row of PURCHASER_ACCOUNT, a per-user
-- override of a PUR-2 code. The MIGRATION entries (copies of PUR-1 purchase
-- totals, re-derivable by running Up again) and the accounts are dropped with
-- their tables.
LOCK TABLE purchaser_account, purchaser_cash_entry, purchaser_settlement, purchaser_match_review, purchaser_money_request,
  data_change, outbox_event, notification, notification_action, user_permission_override, role_permission IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM purchaser_cash_entry WHERE origin = 'APP') OR EXISTS (SELECT 1 FROM purchaser_settlement)
     OR EXISTS (SELECT 1 FROM purchaser_match_review) OR EXISTS (SELECT 1 FROM purchaser_money_request)
     OR EXISTS (SELECT 1 FROM purchaser_account WHERE live_version > 0) THEN
    RAISE EXCEPTION 'Rollback of PUR-2 refused: purchaser money records exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM data_change WHERE entity_type IN ('PURCHASER_ACCOUNT', 'PURCHASER_MATCH'))
     OR EXISTS (SELECT 1 FROM outbox_event WHERE entity_type = 'PURCHASER_ACCOUNT')
     OR EXISTS (SELECT 1 FROM notification WHERE entity_type = 'PURCHASER_ACCOUNT')
     OR EXISTS (SELECT 1 FROM notification_action WHERE entity_type = 'PURCHASER_ACCOUNT') THEN
    RAISE EXCEPTION 'Rollback of PUR-2 refused: purchaser account events or notifications exist';
  END IF;
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('purchaser.account.own', 'purchaser.expense.record',
       'purchaser.account.view_all', 'purchaser.advance.give', 'purchaser.account.settle', 'purchaser.match.view',
       'purchaser.match.review', 'purchaser.advance.drawer')) THEN
    RAISE EXCEPTION 'Rollback of PUR-2 refused: per-user overrides of PUR-2 permissions exist; an Owner must remove them first';
  END IF;
END $$;

DELETE FROM role_permission WHERE permission_code IN ('purchaser.account.own', 'purchaser.expense.record',
  'purchaser.account.view_all', 'purchaser.advance.give', 'purchaser.account.settle', 'purchaser.match.view',
  'purchaser.match.review', 'purchaser.advance.drawer');

DROP FUNCTION inventory_po_line_details(text, uuid[]);
DROP FUNCTION inventory_po_line_received(text, date, date);
DROP TRIGGER data_change_purchaser_pur2 ON data_change;
DROP FUNCTION purchaser_guard_data_change_pur2();
ALTER TABLE data_change DROP CONSTRAINT data_change_user_scope;
ALTER TABLE data_change ADD CONSTRAINT data_change_user_scope
  CHECK ((entity_type IN ('PURCHASER_PO', 'PURCHASER_PURCHASE')) = (user_id IS NOT NULL));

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

-- The value lists lose exactly the values section 1 added.
DO $$
DECLARE
  c record;
  vals text[];
  named integer := 0;
BEGIN
  FOR c IN
    SELECT con.oid, con.conrelid::regclass AS tbl, con.conname, x.col, x.remove_values
    FROM pg_constraint con
    JOIN (VALUES
      ('data_change_entity_type_check', 'entity_type', ARRAY['PURCHASER_ACCOUNT', 'PURCHASER_MATCH']),
      ('outbox_event_entity_type_check', 'entity_type', ARRAY['PURCHASER_ACCOUNT']),
      ('notification_entity_type_check', 'entity_type', ARRAY['PURCHASER_ACCOUNT']),
      ('notification_action_entity_type_check', 'entity_type', ARRAY['PURCHASER_ACCOUNT'])
    ) AS x(conname, col, remove_values) ON x.conname = con.conname
    WHERE con.connamespace = current_schema()::regnamespace AND con.contype = 'c'
    ORDER BY 3
  LOOP
    SELECT array_agg(m.v[1] ORDER BY m.n) INTO vals
      FROM regexp_matches(pg_get_constraintdef(c.oid), '''([^'']+)''::text', 'g') WITH ORDINALITY AS m(v, n)
     WHERE NOT (m.v[1] = ANY (c.remove_values));
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK (%I IN (%s))', c.tbl, c.conname, c.conname, c.col,
      (SELECT string_agg(quote_literal(u.v), ', ' ORDER BY u.n) FROM unnest(vals) WITH ORDINALITY AS u(v, n)));
    named := named + 1;
  END LOOP;
  IF named <> 4 THEN
    RAISE EXCEPTION 'Expected 4 value-list constraints to narrow, found %', named;
  END IF;
END $$;
