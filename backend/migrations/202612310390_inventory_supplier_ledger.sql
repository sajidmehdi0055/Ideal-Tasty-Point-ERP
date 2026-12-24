-- Up Migration
-- Mahir parity slice 4.4 Part A, supplier ledger: opening balance, supplier payments, the Owner's approval, cheque
-- clearing, reversal, the Accountant role; docs/engineering/mahir-4.4-supplier-ledger-contract.md 4. Owner answers
-- PKQ-155 (Cashier, Manager, Accountant write; the Owner approves), PKQ-156 (no drawer), PKQ-157 (no link to a bill),
-- PKQ-158 / 167 (a cheque counts when cleared, also one given at receiving), PKQ-159 (opening balance, Owner only),
-- PKQ-162 / 163 / 165 / 166 (Accountant, clearing, rights, balance in the form), PKQ-168 (receiving unchanged).
-- Additive: no existing row is written or changed; a purchase bill paid by CHEQUE before this migration simply has no
-- cheque event yet and therefore shows as "cheque to clear". Changed existing objects: the role lists (ACCOUNTANT),
-- the document counter kinds and three notification entity lists.
-- Everything here is insert-only; a payment's state and the supplier's balance are derived, in two views only.

-- 0. Helper (4.3's pdr43_set_values, verbatim, renamed).
CREATE OR REPLACE FUNCTION pg_temp.slp44_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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

-- 1. Role ACCOUNTANT wherever a role value that staff may hold is checked (the role is editable, so any granted action
--    must be able to write its audit row). app_user's kitchen / department links stay NULL for it (existing checks).
DO $$ DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['inventory_audit', 'uom_audit', 'brand_audit', 'pack_variant_audit', 'supplier_audit',
    'purchase_record_audit', 'stock_location_audit', 'stock_movement_audit', 'goods_receipt_audit',
    'purchase_order_audit', 'stock_transfer_audit', 'identity_audit', 'import_batch',
    'stock_count_audit', 'stock_requisition_audit', 'notification_action', 'menu_price_history',
    'menu_audit', 'pos_order_audit', 'kds_ticket_audit', 'pos_money_audit', 'menu_recipe_audit',
    'production_audit', 'sale_consumption', 'item_category_audit', 'recipe_group_audit'] LOOP
    PERFORM pg_temp.slp44_set_values(t::regclass, t || '_actor_role_check', 'actor_role', ARRAY['ACCOUNTANT'], ARRAY[]::text[]);
  END LOOP;
  PERFORM pg_temp.slp44_set_values('sale_consumption', 'sale_consumption_reversed_role_check', 'reversed_role', ARRAY['ACCOUNTANT'], ARRAY[]::text[]);
  PERFORM pg_temp.slp44_set_values('app_user', 'app_user_role_check', 'role', ARRAY['ACCOUNTANT'], ARRAY[]::text[]);
  PERFORM pg_temp.slp44_set_values('role_permission', 'role_permission_role_check', 'role', ARRAY['ACCOUNTANT'], ARRAY[]::text[]);
END $$;

-- 2. Document number SP-000001 per branch; notification entity type.
SELECT pg_temp.slp44_set_values('inventory_doc_counter', 'inventory_doc_counter_doc_kind_check', 'doc_kind', ARRAY['SUPPLIER_PAYMENT'], ARRAY[]::text[]);
SELECT pg_temp.slp44_set_values('outbox_event', 'outbox_event_entity_type_check', 'entity_type', ARRAY['SUPPLIER_PAYMENT'], ARRAY[]::text[]);
SELECT pg_temp.slp44_set_values('notification', 'notification_entity_type_check', 'entity_type', ARRAY['SUPPLIER_PAYMENT'], ARRAY[]::text[]);
SELECT pg_temp.slp44_set_values('notification_action', 'notification_action_entity_type_check', 'entity_type', ARRAY['SUPPLIER_PAYMENT'], ARRAY[]::text[]);

-- 3. POS read contract (POS-owned view, as pos_spare_wastage_read): the restaurant's banks of slice 1.9, no account number.
CREATE VIEW pos_bank_account_read AS
SELECT id, branch_id, name, account_last4, sort_order, active FROM pos_payment_method WHERE kind = 'BANK';

-- 4. Supplier payment. Stamped (no grant): bank_name, payment_date (today, Asia/Karachi), created_role, created_at.
CREATE TABLE supplier_payment (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  payment_number bigint NOT NULL CHECK (payment_number > 0),
  direction text NOT NULL CHECK (direction IN ('TO_SUPPLIER', 'FROM_SUPPLIER')),
  supplier_id uuid NOT NULL REFERENCES supplier_master (id) ON DELETE RESTRICT,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  method text NOT NULL CHECK (method IN ('CASH', 'BANK', 'CHEQUE', 'CARD')),
  bank_method_id uuid REFERENCES pos_payment_method (id) ON DELETE RESTRICT,
  bank_name text,
  reference text CHECK (reference IS NULL OR (char_length(reference) BETWEEN 1 AND 60 AND reference = btrim(reference) AND reference !~ '[[:cntrl:]]')),
  note text CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 500),
  payment_date date NOT NULL,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_role text NOT NULL,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT supplier_payment_number_unique UNIQUE (branch_id, payment_number),
  CONSTRAINT supplier_payment_request_unique UNIQUE (branch_id, created_by, request_key),
  CONSTRAINT supplier_payment_bank CHECK ((method IN ('BANK', 'CHEQUE')) = (bank_method_id IS NOT NULL) AND (bank_method_id IS NULL) = (bank_name IS NULL)),
  CONSTRAINT supplier_payment_reference CHECK (CASE method WHEN 'CASH' THEN reference IS NULL WHEN 'CARD' THEN true ELSE reference IS NOT NULL END)
);
CREATE INDEX supplier_payment_list_idx ON supplier_payment (branch_id, created_at DESC, id DESC);
CREATE INDEX supplier_payment_supplier_idx ON supplier_payment (branch_id, supplier_id);

-- 5. Reversal of a payment that counts (its own record, the payment stays). Stamped: supplier_id, created_role, created_at.
CREATE TABLE supplier_payment_reversal (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  supplier_id uuid NOT NULL REFERENCES supplier_master (id) ON DELETE RESTRICT,
  payment_id uuid NOT NULL REFERENCES supplier_payment (id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500 AND reason ~ '\S'),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_role text NOT NULL,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT supplier_payment_reversal_request_unique UNIQUE (branch_id, created_by, request_key)
);
CREATE INDEX supplier_payment_reversal_payment_idx ON supplier_payment_reversal (payment_id);

-- 6. The Owner's decision on a payment or a reversal somebody else wrote (one each, final). via_password: the Owner
--    typed his password on the writer's screen; written in the transaction of the row it approves.
CREATE TABLE supplier_payment_decision (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  supplier_id uuid NOT NULL REFERENCES supplier_master (id) ON DELETE RESTRICT,
  payment_id uuid UNIQUE REFERENCES supplier_payment (id) ON DELETE RESTRICT,
  reversal_id uuid UNIQUE REFERENCES supplier_payment_reversal (id) ON DELETE RESTRICT,
  decision text NOT NULL CHECK (decision IN ('APPROVED', 'REJECTED')),
  reason text CHECK (reason IS NULL OR (char_length(reason) BETWEEN 1 AND 500 AND reason ~ '\S')),
  via_password boolean NOT NULL DEFAULT false,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_role text NOT NULL CONSTRAINT supplier_payment_decision_owner CHECK (created_role = 'OWNER'),
  request_key text CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT supplier_payment_decision_request_unique UNIQUE (branch_id, created_by, request_key),
  CONSTRAINT supplier_payment_decision_one_subject CHECK ((payment_id IS NULL) <> (reversal_id IS NULL)),
  CONSTRAINT supplier_payment_decision_reason CHECK ((decision = 'REJECTED') = (reason IS NOT NULL)),
  CONSTRAINT supplier_payment_decision_via CHECK ((request_key IS NULL) = via_password AND (request_key IS NULL) = (request_hash IS NULL)
    AND (NOT via_password OR decision = 'APPROVED'))
);

-- 7. A cheque cleared or bounced (one each, final): of a supplier payment, or of a bill paid by cheque at receiving.
CREATE TABLE supplier_cheque_event (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  supplier_id uuid NOT NULL REFERENCES supplier_master (id) ON DELETE RESTRICT,
  payment_id uuid UNIQUE REFERENCES supplier_payment (id) ON DELETE RESTRICT,
  purchase_bill_id uuid UNIQUE REFERENCES purchase_bill (id) ON DELETE RESTRICT,
  outcome text NOT NULL CHECK (outcome IN ('CLEARED', 'BOUNCED')),
  reason text CHECK (reason IS NULL OR (char_length(reason) BETWEEN 1 AND 500 AND reason ~ '\S')),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_role text NOT NULL,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT supplier_cheque_event_request_unique UNIQUE (branch_id, created_by, request_key),
  CONSTRAINT supplier_cheque_event_one_subject CHECK ((payment_id IS NULL) <> (purchase_bill_id IS NULL)),
  CONSTRAINT supplier_cheque_event_reason CHECK ((outcome = 'BOUNCED') = (reason IS NOT NULL))
);

-- 8. Opening balance versions: amount > 0 we owe, < 0 the supplier owes us; the newest version is in force, the older
--    ones are kept. Stamped: version_no, created_role, created_at.
CREATE TABLE supplier_opening_balance (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  supplier_id uuid NOT NULL REFERENCES supplier_master (id) ON DELETE RESTRICT,
  version_no integer NOT NULL CHECK (version_no > 0),
  amount numeric(18,2) NOT NULL,
  as_of_date date NOT NULL,
  note text CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 500),
  reason text CHECK (reason IS NULL OR (char_length(reason) BETWEEN 1 AND 500 AND reason ~ '\S')),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_role text NOT NULL CONSTRAINT supplier_opening_balance_owner CHECK (created_role = 'OWNER'),
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT supplier_opening_balance_version_unique UNIQUE (branch_id, supplier_id, version_no),
  CONSTRAINT supplier_opening_balance_request_unique UNIQUE (branch_id, created_by, request_key),
  CONSTRAINT supplier_opening_balance_first CHECK (CASE WHEN version_no = 1 THEN reason IS NULL AND amount <> 0 ELSE reason IS NOT NULL END)
);

-- 9. The one definition of a payment's state. Rows: every supplier payment (source PAYMENT) and every bill paid by
--    cheque at receiving (source RECEIVING; no approval, PKQ-168). counted_at is set exactly when the row is in the
--    balance (the last step it needed: written by the Owner, approved, cleared); balance_delta is signed as the
--    balance (+ we owe more). A reversal that was rejected is not shown here (its rows keep the history).
CREATE VIEW supplier_payment_state AS
SELECT s.*, CASE WHEN s.state IN ('COUNTED', 'REVERSAL_WAITING', 'REVERSED') THEN greatest(s.created_at, s.decided_at, s.cheque_at) END AS counted_at
FROM (
  SELECT 'PAYMENT'::text AS source, p.id, p.branch_id, p.supplier_id, p.payment_number AS doc_number, p.direction, p.amount, p.method, p.bank_name,
         p.reference, p.note, p.payment_date AS doc_date, p.created_by::text AS created_by, p.created_role, p.created_at,
         (CASE p.direction WHEN 'TO_SUPPLIER' THEN -p.amount ELSE p.amount END)::numeric(18,2) AS balance_delta,
         CASE WHEN d.decision = 'REJECTED' THEN 'REJECTED'
              WHEN d.id IS NULL AND p.created_role <> 'OWNER' THEN 'WAITING_APPROVAL'
              WHEN p.method = 'CHEQUE' AND e.id IS NULL THEN 'CHEQUE_TO_CLEAR'
              WHEN e.outcome = 'BOUNCED' THEN 'BOUNCED'
              WHEN r.id IS NULL THEN 'COUNTED'
              WHEN r.reversed_at IS NULL THEN 'REVERSAL_WAITING'
              ELSE 'REVERSED' END AS state,
         d.reason AS decision_reason, d.created_by AS decided_by, d.created_at AS decided_at, COALESCE(d.via_password, false) AS decided_via_password,
         e.outcome AS cheque_outcome, e.reason AS cheque_reason, e.created_by AS cheque_by, e.created_at AS cheque_at,
         r.id AS reversal_id, r.reason AS reversal_reason, r.created_by AS reversal_by, r.created_at AS reversal_at, r.reversed_at
  FROM supplier_payment p
  LEFT JOIN supplier_payment_decision d ON d.payment_id = p.id
  LEFT JOIN supplier_cheque_event e ON e.payment_id = p.id
  LEFT JOIN LATERAL (
    SELECT v.id, v.reason, v.created_by, v.created_at,
           CASE WHEN vd.decision = 'APPROVED' THEN vd.created_at WHEN v.created_role = 'OWNER' THEN v.created_at END AS reversed_at
    FROM supplier_payment_reversal v LEFT JOIN supplier_payment_decision vd ON vd.reversal_id = v.id
    WHERE v.payment_id = p.id AND vd.decision IS DISTINCT FROM 'REJECTED' LIMIT 1) r ON true
  UNION ALL
  SELECT 'RECEIVING', b.id, b.branch_id, b.supplier_id, b.bill_number, 'TO_SUPPLIER', b.amount_paid, 'CHEQUE', NULL,
         NULL, NULL, b.receipt_date, b.created_by, NULL, b.created_at, (-b.amount_paid)::numeric(18,2),
         CASE WHEN e.id IS NULL THEN 'CHEQUE_TO_CLEAR' WHEN e.outcome = 'BOUNCED' THEN 'BOUNCED' ELSE 'COUNTED' END,
         NULL, NULL, NULL, false, e.outcome, e.reason, e.created_by, e.created_at, NULL, NULL, NULL, NULL, NULL
  FROM purchase_bill b LEFT JOIN supplier_cheque_event e ON e.purchase_bill_id = b.id
  WHERE b.payment_method = 'CHEQUE'
) s;

-- 10. The one definition of the supplier balance: balance = Σ balance_delta; the statement is these lines in the order
--     (kind_order = 0) DESC, entry_date, happened_at, kind_order, source_id. The opening line is always first.
--     Money that counts later stands on the day it began to count, so a past balance never changes afterwards.
CREATE VIEW supplier_ledger_line AS
SELECT o.branch_id, o.supplier_id, 'OPENING'::text AS kind, 0 AS kind_order, o.id AS source_id, NULL::bigint AS doc_number, o.as_of_date AS entry_date,
       o.created_at AS happened_at, o.amount AS balance_delta
FROM supplier_opening_balance o
WHERE NOT EXISTS (SELECT 1 FROM supplier_opening_balance n WHERE n.branch_id = o.branch_id AND n.supplier_id = o.supplier_id AND n.version_no > o.version_no)
UNION ALL
SELECT b.branch_id, b.supplier_id, 'BILL', 1, b.id, b.bill_number, b.receipt_date, b.created_at, b.bill_total FROM purchase_bill b
UNION ALL
SELECT b.branch_id, b.supplier_id, 'PAID_AT_RECEIVING', 2, b.id, b.bill_number, b.receipt_date, b.created_at, (-b.amount_paid)::numeric(18,2)
FROM purchase_bill b WHERE b.amount_paid > 0 AND b.payment_method <> 'CHEQUE'
UNION ALL
SELECT r.branch_id, r.supplier_id, 'RETURN', 3, r.id, r.return_number, r.return_date, r.created_at, (-r.return_value)::numeric(18,2) FROM purchase_return r
UNION ALL
SELECT s.branch_id, s.supplier_id, CASE s.source WHEN 'PAYMENT' THEN 'PAYMENT' ELSE 'PAID_AT_RECEIVING' END, 4, s.id, s.doc_number,
       (s.counted_at AT TIME ZONE 'Asia/Karachi')::date, s.counted_at, s.balance_delta
FROM supplier_payment_state s WHERE s.counted_at IS NOT NULL
UNION ALL
SELECT s.branch_id, s.supplier_id, 'REVERSAL', 5, s.reversal_id, s.doc_number, (s.reversed_at AT TIME ZONE 'Asia/Karachi')::date, s.reversed_at,
       (-s.balance_delta)::numeric(18,2)
FROM supplier_payment_state s WHERE s.reversed_at IS NOT NULL;

-- 11. Guards. One transaction lock per payment / cheque / opening; READ COMMITTED so the next statement sees the last holder.
CREATE FUNCTION inventory_lock_supplier_ledger(p_key text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'The supplier ledger is written only in READ COMMITTED transactions (now %)', current_setting('transaction_isolation');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_key, 0));
END $$;

CREATE FUNCTION inventory_guard_supplier_payment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE is_active boolean; bank record;
BEGIN
  NEW.created_role := inventory_actor_role(NEW.created_by, NEW.branch_id);
  NEW.created_at := clock_timestamp();
  NEW.payment_date := (NEW.created_at AT TIME ZONE 'Asia/Karachi')::date;
  SELECT active INTO is_active FROM supplier_master WHERE id = NEW.supplier_id FOR SHARE;
  IF NOT is_active THEN RAISE EXCEPTION 'SUPPLIER_INACTIVE: an inactive supplier gets no new payment'; END IF;
  NEW.bank_name := NULL;
  IF NEW.bank_method_id IS NOT NULL THEN
    SELECT branch_id, name, active INTO bank FROM pos_bank_account_read WHERE id = NEW.bank_method_id;
    IF bank.branch_id IS DISTINCT FROM NEW.branch_id OR NOT bank.active THEN
      RAISE EXCEPTION 'BANK_INVALID: the bank must be an active bank of the branch';
    END IF;
    NEW.bank_name := bank.name;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER supplier_payment_guard BEFORE INSERT ON supplier_payment FOR EACH ROW EXECUTE FUNCTION inventory_guard_supplier_payment();

-- Reversal: only of a payment that counts and has no live (waiting or counted) reversal.
CREATE FUNCTION inventory_guard_supplier_payment_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s record;
BEGIN
  PERFORM inventory_lock_supplier_ledger('supplier_payment:' || NEW.payment_id::text);
  SELECT branch_id, supplier_id, state INTO s FROM supplier_payment_state WHERE source = 'PAYMENT' AND id = NEW.payment_id;
  IF s.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'Supplier payment reversal: the payment must be of the branch'; END IF;
  IF s.state IN ('REVERSAL_WAITING', 'REVERSED') THEN RAISE EXCEPTION 'SUPPLIER_PAYMENT_REVERSAL_EXISTS: this payment already has a reversal'; END IF;
  IF s.state <> 'COUNTED' THEN RAISE EXCEPTION 'SUPPLIER_PAYMENT_NOT_COUNTED: only a payment that counts in the balance is reversed (now %)', s.state; END IF;
  NEW.supplier_id := s.supplier_id;
  NEW.created_role := inventory_actor_role(NEW.created_by, NEW.branch_id);
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER supplier_payment_reversal_guard BEFORE INSERT ON supplier_payment_reversal
FOR EACH ROW EXECUTE FUNCTION inventory_guard_supplier_payment_reversal();

-- Decision: by an Owner of the branch, on a payment / reversal a non-Owner wrote, once.
CREATE FUNCTION inventory_guard_supplier_payment_decision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s record; pay uuid := NEW.payment_id;
BEGIN
  IF NEW.reversal_id IS NOT NULL THEN SELECT payment_id INTO pay FROM supplier_payment_reversal WHERE id = NEW.reversal_id; END IF;
  PERFORM inventory_lock_supplier_ledger('supplier_payment:' || pay::text);
  IF NEW.reversal_id IS NULL THEN
    SELECT branch_id, supplier_id, created_role, xmin INTO s FROM supplier_payment WHERE id = NEW.payment_id;
  ELSE
    SELECT branch_id, supplier_id, created_role, xmin INTO s FROM supplier_payment_reversal WHERE id = NEW.reversal_id;
  END IF;
  IF s.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'Supplier payment decision: the record must be of the branch'; END IF;
  IF s.created_role = 'OWNER' OR EXISTS (SELECT 1 FROM supplier_payment_decision WHERE payment_id = NEW.payment_id OR reversal_id = NEW.reversal_id) THEN
    RAISE EXCEPTION 'SUPPLIER_PAYMENT_NOT_WAITING: nothing is waiting for approval here';
  END IF;
  IF NEW.via_password AND s.xmin <> pg_current_xact_id()::xid THEN
    RAISE EXCEPTION 'Supplier payment decision: an on-the-spot approval is written with the record it approves';
  END IF;
  NEW.supplier_id := s.supplier_id;
  NEW.created_role := inventory_actor_role(NEW.created_by, NEW.branch_id);
  IF NEW.created_role <> 'OWNER' THEN RAISE EXCEPTION 'SUPPLIER_PAYMENT_OWNER_ONLY: only an Owner approves or rejects (PKQ-155)'; END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER supplier_payment_decision_guard BEFORE INSERT ON supplier_payment_decision
FOR EACH ROW EXECUTE FUNCTION inventory_guard_supplier_payment_decision();

-- Cheque: an approved (or Owner-written) cheque payment, or a bill paid by cheque at receiving, still to clear.
CREATE FUNCTION inventory_guard_supplier_cheque_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s record;
BEGIN
  PERFORM inventory_lock_supplier_ledger(CASE WHEN NEW.payment_id IS NOT NULL THEN 'supplier_payment:' || NEW.payment_id::text
                                              ELSE 'supplier_bill_cheque:' || NEW.purchase_bill_id::text END);
  IF NEW.payment_id IS NOT NULL THEN
    SELECT branch_id, supplier_id, state INTO s FROM supplier_payment_state WHERE source = 'PAYMENT' AND id = NEW.payment_id;
  ELSE
    SELECT branch_id, supplier_id, state INTO s FROM supplier_payment_state WHERE source = 'RECEIVING' AND id = NEW.purchase_bill_id;
  END IF;
  IF s.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'Supplier cheque: it must be a cheque of the branch'; END IF;
  IF s.state <> 'CHEQUE_TO_CLEAR' THEN RAISE EXCEPTION 'SUPPLIER_CHEQUE_NOT_WAITING: this is not a cheque waiting to clear (now %)', s.state; END IF;
  NEW.supplier_id := s.supplier_id;
  NEW.created_role := inventory_actor_role(NEW.created_by, NEW.branch_id);
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER supplier_cheque_event_guard BEFORE INSERT ON supplier_cheque_event FOR EACH ROW EXECUTE FUNCTION inventory_guard_supplier_cheque_event();

-- Opening balance: Owner only; the next version; not in the future and not after the supplier's first bill or payment
-- in the software (so nothing can be in both the opening balance and the bills).
CREATE FUNCTION inventory_guard_supplier_opening_balance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE first_entry date;
BEGIN
  PERFORM inventory_lock_supplier_ledger('supplier_opening:' || NEW.branch_id || ':' || NEW.supplier_id::text);
  NEW.created_role := inventory_actor_role(NEW.created_by, NEW.branch_id);
  IF NEW.created_role <> 'OWNER' THEN RAISE EXCEPTION 'SUPPLIER_OPENING_OWNER_ONLY: only an Owner writes an opening balance (PKQ-159)'; END IF;
  NEW.created_at := clock_timestamp();
  SELECT COALESCE(max(version_no), 0) + 1 INTO NEW.version_no FROM supplier_opening_balance WHERE branch_id = NEW.branch_id AND supplier_id = NEW.supplier_id;
  IF NEW.as_of_date > (NEW.created_at AT TIME ZONE 'Asia/Karachi')::date THEN RAISE EXCEPTION 'OPENING_DATE_IN_FUTURE: the date cannot be after today'; END IF;
  SELECT min(x.d) INTO first_entry FROM (
    SELECT min(receipt_date) AS d FROM purchase_bill WHERE branch_id = NEW.branch_id AND supplier_id = NEW.supplier_id
    UNION ALL
    SELECT min(payment_date) FROM supplier_payment WHERE branch_id = NEW.branch_id AND supplier_id = NEW.supplier_id) x;
  IF NEW.as_of_date > first_entry THEN
    RAISE EXCEPTION 'OPENING_AFTER_FIRST_ENTRY: the date cannot be after the supplier''s first bill or payment in the software (%)', first_entry;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER supplier_opening_balance_guard BEFORE INSERT ON supplier_opening_balance
FOR EACH ROW EXECUTE FUNCTION inventory_guard_supplier_opening_balance();

-- 12. Audit (append-only). Written by the database itself with every row above, in the same transaction, so no write
--     can miss it; the runtime role has no right on this table. SECURITY DEFINER as inventory_check_wastage_movement_linked.
CREATE TABLE supplier_ledger_audit (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  supplier_id uuid NOT NULL REFERENCES supplier_master (id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('PAYMENT_CREATE', 'PAYMENT_APPROVE', 'PAYMENT_REJECT', 'REVERSAL_CREATE', 'REVERSAL_APPROVE', 'REVERSAL_REJECT',
    'CHEQUE_CLEAR', 'CHEQUE_BOUNCE', 'OPENING_SET', 'OPENING_CORRECT')),
  entity_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  actor_role text NOT NULL,
  before_data jsonb CHECK (before_data IS NULL OR jsonb_typeof(before_data) = 'object'),
  after_data jsonb NOT NULL CHECK (jsonb_typeof(after_data) = 'object'),
  occurred_at timestamptz NOT NULL,
  CONSTRAINT supplier_ledger_audit_one UNIQUE (entity_id),
  CONSTRAINT supplier_ledger_audit_before CHECK ((action = 'OPENING_CORRECT') = (before_data IS NOT NULL))
);
CREATE INDEX supplier_ledger_audit_supplier_idx ON supplier_ledger_audit (branch_id, supplier_id, occurred_at);
CREATE FUNCTION inventory_write_supplier_ledger_audit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE act text; before_row jsonb; after_row jsonb := to_jsonb(NEW) - ARRAY['request_key', 'request_hash'];
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'supplier_payment' THEN act := 'PAYMENT_CREATE';
    WHEN 'supplier_payment_reversal' THEN act := 'REVERSAL_CREATE';
    WHEN 'supplier_payment_decision' THEN
      act := CASE WHEN after_row->>'payment_id' IS NULL THEN 'REVERSAL_' ELSE 'PAYMENT_' END
          || CASE after_row->>'decision' WHEN 'APPROVED' THEN 'APPROVE' ELSE 'REJECT' END;
    WHEN 'supplier_cheque_event' THEN act := CASE after_row->>'outcome' WHEN 'CLEARED' THEN 'CHEQUE_CLEAR' ELSE 'CHEQUE_BOUNCE' END;
    WHEN 'supplier_opening_balance' THEN
      SELECT to_jsonb(o) - ARRAY['request_key', 'request_hash'] INTO before_row FROM supplier_opening_balance o
      WHERE o.branch_id = NEW.branch_id AND o.supplier_id = NEW.supplier_id AND o.version_no = (after_row->>'version_no')::integer - 1;
      act := CASE WHEN before_row IS NULL THEN 'OPENING_SET' ELSE 'OPENING_CORRECT' END;
  END CASE;
  INSERT INTO supplier_ledger_audit (id, branch_id, supplier_id, action, entity_id, actor_id, actor_role, before_data, after_data, occurred_at)
  VALUES (gen_random_uuid(), NEW.branch_id, NEW.supplier_id, act, NEW.id, NEW.created_by, NEW.created_role, before_row, after_row, NEW.created_at);
  RETURN NULL;
END $$;
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION inventory_write_supplier_ledger_audit() SET search_path = %I, pg_temp', current_schema());
END $$;
REVOKE ALL ON FUNCTION inventory_write_supplier_ledger_audit() FROM PUBLIC;

DO $$ DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['supplier_payment', 'supplier_payment_reversal', 'supplier_payment_decision', 'supplier_cheque_event', 'supplier_opening_balance',
    'supplier_ledger_audit'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation()', t || '_immutable', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation()', t || '_no_truncate', t);
    IF t <> 'supplier_ledger_audit' THEN
      EXECUTE format('CREATE TRIGGER %I AFTER INSERT ON %I FOR EACH ROW EXECUTE FUNCTION inventory_write_supplier_ledger_audit()', t || '_audit', t);
    END IF;
  END LOOP;
END $$;

-- 13. Permissions (PKQ-155, 163, 165, 166; contract 6). supplier.payment.approve and supplier.opening.manage are
--     Owner-only (never stored). The Accountant's nine existing view codes are what the bills, returns, rates and day
--     report pages require; no write code, no item.cost.view, no pos.order.view.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'supplier.payment.view'), ('MANAGER', 'supplier.payment.record'), ('MANAGER', 'supplier.payment.clear'),
  ('MANAGER', 'supplier.payment.reverse'), ('MANAGER', 'supplier.balance.view'), ('MANAGER', 'supplier.balance.total'),
  ('CASHIER', 'supplier.payment.record'), ('CASHIER', 'supplier.balance.total'),
  ('ACCOUNTANT', 'supplier.payment.view'), ('ACCOUNTANT', 'supplier.payment.record'), ('ACCOUNTANT', 'supplier.payment.clear'),
  ('ACCOUNTANT', 'supplier.payment.reverse'), ('ACCOUNTANT', 'supplier.balance.view'), ('ACCOUNTANT', 'supplier.balance.total'),
  ('ACCOUNTANT', 'item.view'), ('ACCOUNTANT', 'uom.view'), ('ACCOUNTANT', 'brand.view'), ('ACCOUNTANT', 'pack_variant.view'),
  ('ACCOUNTANT', 'supplier.view'), ('ACCOUNTANT', 'purchase.view'), ('ACCOUNTANT', 'receipt.view'), ('ACCOUNTANT', 'location.view'),
  ('ACCOUNTANT', 'pos.report.view')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
CREATE OR REPLACE FUNCTION pg_temp.slp44_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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
-- Refuses (and changes nothing) once any 4.4 history exists: a payment, reversal, decision, cheque event or opening
-- balance, an SP number given out, an Accountant user, a notification about a supplier payment, or a per-user override
-- of the new codes. An audit row written by a former Accountant also stops it (the old role lists do not accept it).
LOCK TABLE supplier_payment, supplier_payment_reversal, supplier_payment_decision, supplier_cheque_event, supplier_opening_balance, supplier_ledger_audit,
  inventory_doc_counter, app_user, user_permission_override, outbox_event, notification, notification_action IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM supplier_payment) OR EXISTS (SELECT 1 FROM supplier_payment_reversal) OR EXISTS (SELECT 1 FROM supplier_payment_decision)
     OR EXISTS (SELECT 1 FROM supplier_cheque_event) OR EXISTS (SELECT 1 FROM supplier_opening_balance) OR EXISTS (SELECT 1 FROM supplier_ledger_audit)
     OR EXISTS (SELECT 1 FROM inventory_doc_counter WHERE doc_kind = 'SUPPLIER_PAYMENT')
     OR EXISTS (SELECT 1 FROM app_user WHERE role = 'ACCOUNTANT')
     OR EXISTS (SELECT 1 FROM outbox_event WHERE entity_type = 'SUPPLIER_PAYMENT') OR EXISTS (SELECT 1 FROM notification WHERE entity_type = 'SUPPLIER_PAYMENT')
     OR EXISTS (SELECT 1 FROM notification_action WHERE entity_type = 'SUPPLIER_PAYMENT')
     OR EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('supplier.payment.view', 'supplier.payment.record', 'supplier.payment.clear', 'supplier.payment.reverse', 'supplier.balance.view',
    'supplier.balance.total')) THEN
    RAISE EXCEPTION 'Rollback of slice 4.4 refused: supplier payments, opening balances, cheque events, their numbers, an Accountant user or permission overrides exist and are never deleted';
  END IF;
END $$;
-- The seeds, any later grant of the new codes and the Accountant's role list (configuration; 5.5 / 4.3 precedent).
DELETE FROM role_permission WHERE role = 'ACCOUNTANT' OR permission_code IN ('supplier.payment.view', 'supplier.payment.record', 'supplier.payment.clear', 'supplier.payment.reverse', 'supplier.balance.view',
    'supplier.balance.total');
DROP VIEW supplier_ledger_line;
DROP VIEW supplier_payment_state;
DROP TABLE supplier_ledger_audit;
DROP TABLE supplier_opening_balance;
DROP TABLE supplier_cheque_event;
DROP TABLE supplier_payment_decision;
DROP TABLE supplier_payment_reversal;
DROP TABLE supplier_payment;
DROP FUNCTION inventory_write_supplier_ledger_audit();
DROP FUNCTION inventory_guard_supplier_opening_balance();
DROP FUNCTION inventory_guard_supplier_cheque_event();
DROP FUNCTION inventory_guard_supplier_payment_decision();
DROP FUNCTION inventory_guard_supplier_payment_reversal();
DROP FUNCTION inventory_guard_supplier_payment();
DROP FUNCTION inventory_lock_supplier_ledger(text);
DROP VIEW pos_bank_account_read;
SELECT pg_temp.slp44_set_values('outbox_event', 'outbox_event_entity_type_check', 'entity_type', ARRAY[]::text[], ARRAY['SUPPLIER_PAYMENT']);
SELECT pg_temp.slp44_set_values('notification', 'notification_entity_type_check', 'entity_type', ARRAY[]::text[], ARRAY['SUPPLIER_PAYMENT']);
SELECT pg_temp.slp44_set_values('notification_action', 'notification_action_entity_type_check', 'entity_type', ARRAY[]::text[], ARRAY['SUPPLIER_PAYMENT']);
SELECT pg_temp.slp44_set_values('inventory_doc_counter', 'inventory_doc_counter_doc_kind_check', 'doc_kind', ARRAY[]::text[], ARRAY['SUPPLIER_PAYMENT']);
DO $$ DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['inventory_audit', 'uom_audit', 'brand_audit', 'pack_variant_audit', 'supplier_audit',
    'purchase_record_audit', 'stock_location_audit', 'stock_movement_audit', 'goods_receipt_audit',
    'purchase_order_audit', 'stock_transfer_audit', 'identity_audit', 'import_batch',
    'stock_count_audit', 'stock_requisition_audit', 'notification_action', 'menu_price_history',
    'menu_audit', 'pos_order_audit', 'kds_ticket_audit', 'pos_money_audit', 'menu_recipe_audit',
    'production_audit', 'sale_consumption', 'item_category_audit', 'recipe_group_audit'] LOOP
    PERFORM pg_temp.slp44_set_values(t::regclass, t || '_actor_role_check', 'actor_role', ARRAY[]::text[], ARRAY['ACCOUNTANT']);
  END LOOP;
  PERFORM pg_temp.slp44_set_values('sale_consumption', 'sale_consumption_reversed_role_check', 'reversed_role', ARRAY[]::text[], ARRAY['ACCOUNTANT']);
  PERFORM pg_temp.slp44_set_values('app_user', 'app_user_role_check', 'role', ARRAY[]::text[], ARRAY['ACCOUNTANT']);
  PERFORM pg_temp.slp44_set_values('role_permission', 'role_permission_role_check', 'role', ARRAY[]::text[], ARRAY['ACCOUNTANT']);
END $$;
