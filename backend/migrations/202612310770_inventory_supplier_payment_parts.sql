-- Up Migration
-- Mahir parity slice 10.4a, supplier payments in parts, each with its account (docs/engineering/mahir-10.4-purchase-stock-entries-contract.md 2;
-- owner answers PKQ-257 "Counter or Office cash?", PKQ-258 which account, part bank and part cash, one approval, a cheque part
-- counts when it clears; the same at receiving). Additive: one table, two views, and new columns at the end of two views. No existing
-- row is written or changed: a payment or bill saved before this migration has no part and is read as one part without an
-- account. Loosened: supplier_payment.method may be NULL (= see its parts), the method check of purchase_bill, the subject of a cheque event.
-- Two guards and two views of 202612310390 are re-created (marked 10.4a), its other guards get a fixed search_path; the down migration puts all back.
-- Inventory names the account by the restaurant's own payment method (POS list), never by an account of the ledger: the link
-- of a method to an account is Accounts' (acc_link, slice 10.3).

-- 1. POS read contract (POS-owned, no account number): where money of the restaurant lies outside the drawer. pos_bank_account_read stays.
CREATE VIEW pos_money_account_read AS
SELECT id, branch_id, name, kind, account_last4, sort_order, active FROM pos_payment_method WHERE kind IN ('BANK', 'ONLINE');

-- 2. The parts of a supplier payment, or of the money given at receiving. Insert-only, written together with their payment or bill.
--    CASH says from which cash (cash_from); every other method names its account: a bank, for BANK also a wallet (ONLINE).
--    Stamped (no grant): supplier_id, account_kind, account_name (as it was that day), created_at.
CREATE TABLE supplier_payment_part (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  supplier_id uuid NOT NULL REFERENCES supplier_master (id) ON DELETE RESTRICT,
  payment_id uuid REFERENCES supplier_payment (id) ON DELETE RESTRICT,
  purchase_bill_id uuid REFERENCES purchase_bill (id) ON DELETE RESTRICT,
  part_no smallint NOT NULL CHECK (part_no BETWEEN 1 AND 10),
  amount numeric(18,2) NOT NULL CHECK (amount > 0 AND amount <> 'NaN'), -- NaN counts as greater than every number; Infinity does not fit (18,2)
  method text NOT NULL CHECK (method IN ('CASH', 'BANK', 'CHEQUE', 'CARD')),
  cash_from text CHECK (cash_from IN ('COUNTER', 'OFFICE')),
  account_method_id uuid,
  account_kind text CHECK (account_kind IN ('BANK', 'ONLINE')),
  account_name text,
  reference text CHECK (reference IS NULL OR (char_length(reference) BETWEEN 1 AND 60 AND reference = btrim(reference) AND reference !~ '[[:cntrl:]]')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT supplier_payment_part_one_subject CHECK (num_nonnulls(payment_id, purchase_bill_id) = 1),
  CONSTRAINT supplier_payment_part_payment_no UNIQUE (payment_id, part_no),
  CONSTRAINT supplier_payment_part_bill_no UNIQUE (purchase_bill_id, part_no),
  CONSTRAINT supplier_payment_part_cash CHECK ((method = 'CASH') = (cash_from IS NOT NULL)),
  CONSTRAINT supplier_payment_part_account CHECK ((method = 'CASH') = (account_method_id IS NULL) AND (account_method_id IS NULL) = (account_kind IS NULL)
    AND (account_method_id IS NULL) = (account_name IS NULL)),
  CONSTRAINT supplier_payment_part_wallet CHECK (account_kind IS DISTINCT FROM 'ONLINE' OR method = 'BANK'),
  CONSTRAINT supplier_payment_part_reference CHECK (CASE method WHEN 'CASH' THEN reference IS NULL WHEN 'CARD' THEN true ELSE reference IS NOT NULL END),
  CONSTRAINT supplier_payment_part_account_fk FOREIGN KEY (account_method_id, branch_id, account_kind) REFERENCES pos_payment_method (id, branch_id, kind) ON DELETE RESTRICT
);

-- 3. What the old columns say from now on. NULL method on a payment = it has parts; a bill keeps amount_paid (the sum of its parts).
ALTER TABLE supplier_payment ALTER COLUMN method DROP NOT NULL;
ALTER TABLE supplier_payment DROP CONSTRAINT supplier_payment_reference, ADD CONSTRAINT supplier_payment_reference
  CHECK (CASE WHEN method IS NULL OR method = 'CASH' THEN reference IS NULL WHEN method = 'CARD' THEN true ELSE reference IS NOT NULL END),
  ADD CONSTRAINT supplier_payment_parts_no_bank CHECK (method IS NOT NULL OR (bank_method_id IS NULL AND bank_name IS NULL));
ALTER TABLE purchase_bill DROP CONSTRAINT purchase_bill_method_with_payment,
  ADD CONSTRAINT purchase_bill_method_with_payment CHECK (amount_paid > 0 OR payment_method IS NULL);

-- A cheque event names a cheque of before 10.4a by its payment or bill, a cheque part by the part.
ALTER TABLE supplier_cheque_event ADD COLUMN payment_part_id uuid UNIQUE REFERENCES supplier_payment_part (id) ON DELETE RESTRICT;
ALTER TABLE supplier_cheque_event DROP CONSTRAINT supplier_cheque_event_one_subject,
  ADD CONSTRAINT supplier_cheque_event_one_subject CHECK (num_nonnulls(payment_id, purchase_bill_id, payment_part_id) = 1);

-- 4. Views. Columns and states of 4.4 stay; new columns stand at the end (CREATE OR REPLACE, so the grants stay).
--    supplier_payment_leg: every part of money with its cheque, old records as one part (stored = false, no cash_from, an
--    account only where the old payment named its bank). The state views below read only this one.
CREATE VIEW supplier_payment_leg AS
SELECT t.id AS part_id, true AS stored, t.payment_id, t.purchase_bill_id, t.part_no, t.amount, t.method, t.cash_from, t.account_method_id, t.account_name, t.reference,
       e.outcome AS cheque_outcome, e.reason AS cheque_reason, e.created_by AS cheque_by, e.created_at AS cheque_at
FROM supplier_payment_part t LEFT JOIN supplier_cheque_event e ON e.payment_part_id = t.id
UNION ALL
SELECT p.id, false, p.id, NULL, 1::smallint, p.amount, p.method, NULL, p.bank_method_id, p.bank_name, p.reference, e.outcome, e.reason, e.created_by, e.created_at
FROM supplier_payment p LEFT JOIN supplier_cheque_event e ON e.payment_id = p.id WHERE p.method IS NOT NULL
UNION ALL
SELECT b.id, false, NULL, b.id, 1::smallint, b.amount_paid, b.payment_method, NULL, NULL, NULL, NULL, e.outcome, e.reason, e.created_by, e.created_at
FROM purchase_bill b LEFT JOIN supplier_cheque_event e ON e.purchase_bill_id = b.id WHERE b.payment_method IS NOT NULL;


-- A payment with the Owner's decision and its live reversal (a rejected one is not live), once for both state views.
CREATE VIEW supplier_payment_head AS
SELECT p.id, p.branch_id, p.supplier_id, p.payment_number, p.direction, p.amount, p.note, p.payment_date, p.created_by, p.created_role, p.created_at,
       d.decision, d.reason AS decision_reason, d.created_by AS decided_by, d.created_at AS decided_at, COALESCE(d.via_password, false) AS decided_via_password,
       r.id AS reversal_id, r.reason AS reversal_reason, r.created_by AS reversal_by, r.created_at AS reversal_at, r.reversed_at
FROM supplier_payment p LEFT JOIN supplier_payment_decision d ON d.payment_id = p.id
LEFT JOIN LATERAL (
  SELECT v.id, v.reason, v.created_by, v.created_at,
         CASE WHEN vd.decision = 'APPROVED' THEN vd.created_at WHEN v.created_role = 'OWNER' THEN v.created_at END AS reversed_at
  FROM supplier_payment_reversal v LEFT JOIN supplier_payment_decision vd ON vd.reversal_id = v.id
  WHERE v.payment_id = p.id AND vd.decision IS DISTINCT FROM 'REJECTED' LIMIT 1) r ON true;

-- One row per payment (source PAYMENT), and per bill with a cheque in it (RECEIVING, its cheques only; no approval, PKQ-168). Several parts: method
-- 'PARTS' and no single account or reference; more than one cheque: no single cheque (read the parts). CHEQUE_TO_CLEAR: a
-- cheque still waits, other parts may already count; BOUNCED: nothing counts; COUNTED: something counts and nothing waits, so only
-- then the payment is reversed, as a whole. balance_delta is the whole payment signed; what counts is counted_amount.
-- Sums over several payments are taken from supplier_payment_part_state.
CREATE OR REPLACE VIEW supplier_payment_state AS
SELECT s.source, s.id, s.branch_id, s.supplier_id, s.doc_number, s.direction, s.amount, s.method, s.bank_name, s.reference, s.note, s.doc_date, s.created_by, s.created_role,
       s.created_at, s.balance_delta, s.state, s.decision_reason, s.decided_by, s.decided_at, s.decided_via_password, s.cheque_outcome, s.cheque_reason, s.cheque_by, s.cheque_at,
       s.reversal_id, s.reversal_reason, s.reversal_by, s.reversal_at, s.reversed_at,
       CASE WHEN s.state IN ('COUNTED', 'REVERSAL_WAITING', 'REVERSED') THEN greatest(s.created_at, s.decided_at, s.last_cheque_at) END AS counted_at,
       s.part_count, (CASE WHEN s.state IN ('REJECTED', 'WAITING_APPROVAL') THEN 0 ELSE s.counted END)::numeric(18,2) AS counted_amount,
       (CASE WHEN s.state = 'CHEQUE_TO_CLEAR' THEN s.to_clear ELSE 0 END)::numeric(18,2) AS to_clear_amount
FROM (
  SELECT 'PAYMENT'::text AS source, h.id, h.branch_id, h.supplier_id, h.payment_number AS doc_number, h.direction, h.amount, q.method, q.bank_name, q.reference, h.note,
         h.payment_date AS doc_date, h.created_by::text AS created_by, h.created_role, h.created_at,
         (CASE h.direction WHEN 'TO_SUPPLIER' THEN -h.amount ELSE h.amount END)::numeric(18,2) AS balance_delta,
         CASE WHEN h.decision = 'REJECTED' THEN 'REJECTED'
              WHEN h.decision IS NULL AND h.created_role <> 'OWNER' THEN 'WAITING_APPROVAL'
              WHEN q.to_clear > 0 THEN 'CHEQUE_TO_CLEAR'
              WHEN q.counted = 0 THEN 'BOUNCED'
              WHEN h.reversal_id IS NULL THEN 'COUNTED'
              WHEN h.reversed_at IS NULL THEN 'REVERSAL_WAITING'
              ELSE 'REVERSED' END AS state,
         h.decision_reason, h.decided_by, h.decided_at, h.decided_via_password, q.cheque_outcome, q.cheque_reason, q.cheque_by, q.cheque_at, q.last_cheque_at,
         h.reversal_id, h.reversal_reason, h.reversal_by, h.reversal_at, h.reversed_at, q.part_count, q.counted, q.to_clear
  FROM supplier_payment_head h JOIN (
    SELECT g.payment_id, count(*)::int AS part_count, sum(g.amount)::numeric(18,2) AS amount, CASE count(*) WHEN 1 THEN min(g.method) ELSE 'PARTS' END AS method,
           CASE count(*) WHEN 1 THEN min(g.account_name) END AS bank_name, CASE count(*) WHEN 1 THEN min(g.reference) END AS reference,
           COALESCE(sum(g.amount) FILTER (WHERE g.method = 'CHEQUE' AND g.cheque_outcome IS NULL), 0) AS to_clear,
           COALESCE(sum(g.amount) FILTER (WHERE g.method <> 'CHEQUE' OR g.cheque_outcome = 'CLEARED'), 0) AS counted,
           CASE count(*) FILTER (WHERE g.method = 'CHEQUE') WHEN 1 THEN min(g.cheque_outcome) END AS cheque_outcome, CASE count(*) FILTER (WHERE g.method = 'CHEQUE') WHEN 1 THEN min(g.cheque_reason) END AS cheque_reason,
           CASE count(*) FILTER (WHERE g.method = 'CHEQUE') WHEN 1 THEN min(g.cheque_by::text)::uuid END AS cheque_by, CASE count(*) FILTER (WHERE g.method = 'CHEQUE') WHEN 1 THEN min(g.cheque_at) END AS cheque_at, max(g.cheque_at) AS last_cheque_at
    FROM supplier_payment_leg g WHERE g.payment_id IS NOT NULL GROUP BY g.payment_id) q ON q.payment_id = h.id
  UNION ALL
  SELECT 'RECEIVING', b.id, b.branch_id, b.supplier_id, b.bill_number, 'TO_SUPPLIER', q.amount, q.method, q.bank_name, q.reference, NULL, b.receipt_date, b.created_by, NULL,
         b.created_at, (-q.amount)::numeric(18,2),
         CASE WHEN q.to_clear > 0 THEN 'CHEQUE_TO_CLEAR' WHEN q.counted = 0 THEN 'BOUNCED' ELSE 'COUNTED' END,
         NULL, NULL, NULL, false, q.cheque_outcome, q.cheque_reason, q.cheque_by, q.cheque_at, q.last_cheque_at, NULL, NULL, NULL, NULL, NULL, q.part_count, q.counted, q.to_clear
  FROM purchase_bill b JOIN (
    SELECT g.purchase_bill_id, count(*)::int AS part_count, sum(g.amount)::numeric(18,2) AS amount, CASE count(*) WHEN 1 THEN min(g.method) ELSE 'PARTS' END AS method,
           CASE count(*) WHEN 1 THEN min(g.account_name) END AS bank_name, CASE count(*) WHEN 1 THEN min(g.reference) END AS reference,
           COALESCE(sum(g.amount) FILTER (WHERE g.method = 'CHEQUE' AND g.cheque_outcome IS NULL), 0) AS to_clear,
           COALESCE(sum(g.amount) FILTER (WHERE g.method <> 'CHEQUE' OR g.cheque_outcome = 'CLEARED'), 0) AS counted,
           CASE count(*) FILTER (WHERE g.method = 'CHEQUE') WHEN 1 THEN min(g.cheque_outcome) END AS cheque_outcome, CASE count(*) FILTER (WHERE g.method = 'CHEQUE') WHEN 1 THEN min(g.cheque_reason) END AS cheque_reason,
           CASE count(*) FILTER (WHERE g.method = 'CHEQUE') WHEN 1 THEN min(g.cheque_by::text)::uuid END AS cheque_by, CASE count(*) FILTER (WHERE g.method = 'CHEQUE') WHEN 1 THEN min(g.cheque_at) END AS cheque_at, max(g.cheque_at) AS last_cheque_at
    FROM supplier_payment_leg g WHERE g.purchase_bill_id IS NOT NULL AND g.method = 'CHEQUE' GROUP BY g.purchase_bill_id) q ON q.purchase_bill_id = b.id
) s;

-- One row per part of every payment and of the money given at receiving, with its own state (those of 4.4). entry_date: the day it is in the
-- balance (cash, transfer or card at receiving: the bill's date; everything else: the day of the last step it needed), counted_at the moment.
-- reversed_at: the whole payment was reversed and this part had counted. The one definition of what is in the supplier balance.
CREATE VIEW supplier_payment_part_state AS
SELECT x.source, x.id, x.part_id, x.stored, x.part_no, x.branch_id, x.supplier_id, x.doc_number, x.direction, x.amount, x.method, x.cash_from, x.account_method_id,
       x.account_name, x.reference, x.state, x.balance_delta, x.cheque_outcome, x.cheque_reason, x.cheque_by, x.cheque_at,
       CASE WHEN x.state IN ('COUNTED', 'REVERSAL_WAITING', 'REVERSED') THEN greatest(x.created_at, x.decided_at, x.cheque_at) END AS counted_at,
       CASE WHEN x.state IN ('COUNTED', 'REVERSAL_WAITING', 'REVERSED')
            THEN CASE WHEN x.source = 'RECEIVING' AND x.method <> 'CHEQUE' THEN x.doc_date ELSE (greatest(x.created_at, x.decided_at, x.cheque_at) AT TIME ZONE 'Asia/Karachi')::date END END AS entry_date,
       x.reversal_id, CASE WHEN x.state = 'REVERSED' THEN x.reversed_at END AS reversed_at
FROM (
  SELECT 'PAYMENT'::text AS source, h.id, g.part_id, g.stored, g.part_no, h.branch_id, h.supplier_id, h.payment_number AS doc_number, h.direction, g.amount, g.method, g.cash_from,
         g.account_method_id, g.account_name, g.reference, h.payment_date AS doc_date, h.created_at, h.decided_at,
         CASE WHEN h.decision = 'REJECTED' THEN 'REJECTED'
              WHEN h.decision IS NULL AND h.created_role <> 'OWNER' THEN 'WAITING_APPROVAL'
              WHEN g.method = 'CHEQUE' AND g.cheque_outcome IS NULL THEN 'CHEQUE_TO_CLEAR'
              WHEN g.cheque_outcome = 'BOUNCED' THEN 'BOUNCED'
              WHEN h.reversal_id IS NULL THEN 'COUNTED'
              WHEN h.reversed_at IS NULL THEN 'REVERSAL_WAITING'
              ELSE 'REVERSED' END AS state,
         (CASE h.direction WHEN 'TO_SUPPLIER' THEN -g.amount ELSE g.amount END)::numeric(18,2) AS balance_delta,
         g.cheque_outcome, g.cheque_reason, g.cheque_by, g.cheque_at, h.reversal_id, h.reversed_at
  FROM supplier_payment_head h JOIN supplier_payment_leg g ON g.payment_id = h.id
  UNION ALL
  SELECT 'RECEIVING', b.id, g.part_id, g.stored, g.part_no, b.branch_id, b.supplier_id, b.bill_number, 'TO_SUPPLIER', g.amount, g.method, g.cash_from,
         g.account_method_id, g.account_name, g.reference, b.receipt_date, b.created_at, NULL,
         CASE WHEN g.method = 'CHEQUE' AND g.cheque_outcome IS NULL THEN 'CHEQUE_TO_CLEAR' WHEN g.cheque_outcome = 'BOUNCED' THEN 'BOUNCED' ELSE 'COUNTED' END,
         (-g.amount)::numeric(18,2), g.cheque_outcome, g.cheque_reason, g.cheque_by, g.cheque_at, NULL, NULL
  FROM purchase_bill b JOIN supplier_payment_leg g ON g.purchase_bill_id = b.id
) x;

-- The supplier balance (contract 4.4, 3): one line per part, on the day that part began to count, and per part a reversal took back.
-- Order of the statement: that of 4.4, then part_no. source_id as before (payment, bill or reversal); part_id, part_no at the end.
CREATE OR REPLACE VIEW supplier_ledger_line AS
SELECT o.branch_id, o.supplier_id, 'OPENING'::text AS kind, 0 AS kind_order, o.id AS source_id, NULL::bigint AS doc_number, o.as_of_date AS entry_date,
       o.created_at AS happened_at, o.amount AS balance_delta, NULL::uuid AS part_id, 1::smallint AS part_no
FROM supplier_opening_balance o
WHERE NOT EXISTS (SELECT 1 FROM supplier_opening_balance n WHERE n.branch_id = o.branch_id AND n.supplier_id = o.supplier_id AND n.version_no > o.version_no)
UNION ALL
SELECT b.branch_id, b.supplier_id, 'BILL', 1, b.id, b.bill_number, b.receipt_date, b.created_at, b.bill_total, NULL, 1::smallint FROM purchase_bill b
UNION ALL
SELECT r.branch_id, r.supplier_id, 'RETURN', 3, r.id, r.return_number, r.return_date, r.created_at, (-r.return_value)::numeric(18,2), NULL, 1::smallint FROM purchase_return r
UNION ALL
SELECT s.branch_id, s.supplier_id, CASE s.source WHEN 'PAYMENT' THEN 'PAYMENT' ELSE 'PAID_AT_RECEIVING' END,
       CASE WHEN s.source = 'RECEIVING' AND s.method <> 'CHEQUE' THEN 2 ELSE 4 END, s.id, s.doc_number, s.entry_date, s.counted_at, s.balance_delta, s.part_id, s.part_no
FROM supplier_payment_part_state s WHERE s.counted_at IS NOT NULL
UNION ALL
SELECT s.branch_id, s.supplier_id, 'REVERSAL', 5, s.reversal_id, s.doc_number, (s.reversed_at AT TIME ZONE 'Asia/Karachi')::date, s.reversed_at,
       (-s.balance_delta)::numeric(18,2), s.part_id, s.part_no
FROM supplier_payment_part_state s WHERE s.reversed_at IS NOT NULL;

-- 5. Guards.
CREATE OR REPLACE FUNCTION inventory_guard_supplier_payment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE is_active boolean;
BEGIN
  NEW.created_role := inventory_actor_role(NEW.created_by, NEW.branch_id);
  NEW.created_at := clock_timestamp();
  NEW.payment_date := (NEW.created_at AT TIME ZONE 'Asia/Karachi')::date;
  SELECT active INTO is_active FROM supplier_master WHERE id = NEW.supplier_id FOR SHARE;
  IF NOT is_active THEN RAISE EXCEPTION 'SUPPLIER_INACTIVE: an inactive supplier gets no new payment'; END IF;
  -- 10.4a: how it was paid stands in its parts (supplier_payment_part), written in the same transaction.
  IF num_nonnulls(NEW.method, NEW.bank_method_id, NEW.bank_name, NEW.reference) > 0 THEN
    RAISE EXCEPTION 'PAYMENT_PARTS_REQUIRED: the method, account and reference of a new payment stand in its parts';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION inventory_guard_supplier_cheque_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s record; doc uuid := COALESCE(NEW.payment_id, NEW.purchase_bill_id); doc_source text := CASE WHEN NEW.purchase_bill_id IS NULL THEN 'PAYMENT' ELSE 'RECEIVING' END;
BEGIN
  -- 10.4a: a cheque part. An old cheque (no part) is still named by its payment or bill.
  IF NEW.payment_part_id IS NOT NULL THEN
    SELECT COALESCE(t.payment_id, t.purchase_bill_id), CASE WHEN t.purchase_bill_id IS NULL THEN 'PAYMENT' ELSE 'RECEIVING' END INTO doc, doc_source
    FROM supplier_payment_part t WHERE t.id = NEW.payment_part_id;
  END IF;
  PERFORM inventory_lock_supplier_ledger(CASE doc_source WHEN 'PAYMENT' THEN 'supplier_payment:' ELSE 'supplier_bill_cheque:' END || doc::text);
  SELECT x.branch_id, x.supplier_id, x.state INTO s FROM supplier_payment_part_state x
  WHERE x.source = doc_source AND x.id = doc AND x.part_id = COALESCE(NEW.payment_part_id, doc);
  IF s.branch_id IS NOT NULL AND s.branch_id <> NEW.branch_id THEN RAISE EXCEPTION 'Supplier cheque: it must be a cheque of the branch'; END IF;
  IF s.state IS DISTINCT FROM 'CHEQUE_TO_CLEAR' THEN
    RAISE EXCEPTION 'SUPPLIER_CHEQUE_NOT_WAITING: this is not a cheque waiting to clear (now %)', COALESCE(s.state, 'unknown');
  END IF;
  NEW.supplier_id := s.supplier_id;
  NEW.created_role := inventory_actor_role(NEW.created_by, NEW.branch_id);
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;

-- A part: written only in the transaction of its payment or bill, of the same branch and supplier; its account is an active one of the branch.
CREATE FUNCTION inventory_guard_supplier_payment_part() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE doc record; account record;
BEGIN
  IF NEW.payment_id IS NOT NULL THEN
    SELECT p.branch_id, p.supplier_id, p.xmin, p.method AS old_method INTO doc FROM supplier_payment p WHERE p.id = NEW.payment_id;
  ELSE
    SELECT b.branch_id, b.supplier_id, b.xmin, b.payment_method AS old_method INTO doc FROM purchase_bill b WHERE b.id = NEW.purchase_bill_id;
  END IF;
  IF doc.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'Payment part: its payment or bill must be of the branch'; END IF;
  IF doc.xmin <> pg_current_xact_id()::xid OR doc.old_method IS NOT NULL THEN
    RAISE EXCEPTION 'Payment part: a part is written only together with its payment or bill';
  END IF;
  NEW.supplier_id := doc.supplier_id;
  NEW.account_kind := NULL;
  NEW.account_name := NULL;
  IF NEW.account_method_id IS NOT NULL THEN
    SELECT a.branch_id, a.kind, a.name, a.active INTO account FROM pos_money_account_read a WHERE a.id = NEW.account_method_id;
    IF account.branch_id IS DISTINCT FROM NEW.branch_id OR NOT account.active OR (account.kind = 'ONLINE' AND NEW.method <> 'BANK') THEN
      RAISE EXCEPTION 'ACCOUNT_INVALID: choose an active bank of the branch; a wallet only for a transfer';
    END IF;
    NEW.account_kind := account.kind;
    NEW.account_name := account.name;
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER supplier_payment_part_guard BEFORE INSERT ON supplier_payment_part FOR EACH ROW EXECUTE FUNCTION inventory_guard_supplier_payment_part();
CREATE TRIGGER supplier_payment_part_immutable BEFORE UPDATE OR DELETE ON supplier_payment_part FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER supplier_payment_part_no_truncate BEFORE TRUNCATE ON supplier_payment_part FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- At commit: the parts are 1 .. n and add up to the payment, or to what was given at receiving (none when nothing was given).
CREATE FUNCTION inventory_check_supplier_payment_parts() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pay uuid; bill uuid; wanted numeric; s record;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'supplier_payment' THEN pay := NEW.id;
    WHEN 'purchase_bill' THEN bill := NEW.id;
    ELSE pay := (to_jsonb(NEW)->>'payment_id')::uuid; bill := (to_jsonb(NEW)->>'purchase_bill_id')::uuid;
  END CASE;
  IF pay IS NOT NULL THEN
    SELECT p.amount INTO wanted FROM supplier_payment p WHERE p.id = pay;
  ELSE
    SELECT b.amount_paid INTO wanted FROM purchase_bill b WHERE b.id = bill AND b.payment_method IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'PAYMENT_PARTS_REQUIRED: how a new bill was paid stands in its parts';
    END IF;
  END IF;
  SELECT count(*) AS n, COALESCE(max(t.part_no), 0) AS last_no, COALESCE(sum(t.amount), 0) AS total INTO s
  FROM supplier_payment_part t WHERE t.payment_id = pay OR t.purchase_bill_id = bill;
  IF s.last_no <> s.n OR s.total <> wanted THEN
    RAISE EXCEPTION 'PAYMENT_PARTS_NOT_EQUAL: the parts are numbered from 1 and add up to the money paid (parts %, sum %, paid %)', s.n, s.total, wanted;
  END IF;
  RETURN NULL;
END $$;
DO $$ DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['supplier_payment', 'purchase_bill', 'supplier_payment_part'] LOOP
    EXECUTE format('CREATE CONSTRAINT TRIGGER %I AFTER INSERT ON %I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_supplier_payment_parts()', t || '_parts_complete', t);
  END LOOP;
END $$;

-- 6. Audit of a payment's parts, written by the database with its payment (4.4 section 12). The parts of a bill are in the receipt's audit row.
ALTER TABLE supplier_ledger_audit DROP CONSTRAINT supplier_ledger_audit_action_check, ADD CONSTRAINT supplier_ledger_audit_action_check CHECK (action IN ('PAYMENT_CREATE',
  'PAYMENT_PART', 'PAYMENT_APPROVE', 'PAYMENT_REJECT', 'REVERSAL_CREATE', 'REVERSAL_APPROVE', 'REVERSAL_REJECT', 'CHEQUE_CLEAR', 'CHEQUE_BOUNCE', 'OPENING_SET', 'OPENING_CORRECT'));
CREATE FUNCTION inventory_write_payment_part_audit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  INSERT INTO supplier_ledger_audit (id, branch_id, supplier_id, action, entity_id, actor_id, actor_role, after_data, occurred_at)
  SELECT gen_random_uuid(), NEW.branch_id, NEW.supplier_id, 'PAYMENT_PART', NEW.id, p.created_by, p.created_role, to_jsonb(NEW), NEW.created_at
  FROM supplier_payment p WHERE p.id = NEW.payment_id;
  RETURN NULL;
END $$;
CREATE TRIGGER supplier_payment_part_audit AFTER INSERT ON supplier_payment_part FOR EACH ROW WHEN (NEW.payment_id IS NOT NULL) EXECUTE FUNCTION inventory_write_payment_part_audit();

-- 7. Fixed search_path (as 10.2 section 8): a TEMP table of the caller never stands in for a real one. Also the functions of 4.4
--    these rely on, and every guard of the bills, receipts and returns (0300 and before) that reads a table: the supplier balance is made of their rows.
DO $$ DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['inventory_guard_supplier_payment()', 'inventory_guard_supplier_cheque_event()', 'inventory_guard_supplier_payment_part()',
    'inventory_check_supplier_payment_parts()', 'inventory_write_payment_part_audit()', 'inventory_guard_supplier_payment_reversal()', 'inventory_guard_supplier_payment_decision()',
    'inventory_guard_supplier_opening_balance()',
    'inventory_guard_purchase_bill()', 'inventory_guard_purchase_bill_line()', 'inventory_check_purchase_bill_lines()', 'inventory_guard_purchase_bill_file()',
    'inventory_check_receipt_has_bill()', 'inventory_check_receipt_line_billed()', 'inventory_validate_goods_receipt_po()', 'inventory_validate_goods_receipt_line_po()',
    'inventory_refuse_approval_item_receipt_at_kitchen()', 'inventory_guard_purchase_return()', 'inventory_guard_purchase_return_line()',
    'inventory_check_purchase_return_lines()', 'inventory_stamp_purchase_43_audit()'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %I, pg_temp', f, current_schema());
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION inventory_write_payment_part_audit() FROM PUBLIC;

-- Down Migration
-- Refuses (and changes nothing) once a part exists: how money was paid is never deleted. Otherwise it restores 4.4 exactly (run
-- runtime-grants.sql of the older version afterwards: two views are made anew). Recovery with data: go forward with a new migration.
LOCK TABLE supplier_payment, purchase_bill, supplier_payment_part, supplier_cheque_event, supplier_ledger_audit IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM supplier_payment_part) OR EXISTS (SELECT 1 FROM supplier_payment WHERE method IS NULL) THEN
    RAISE EXCEPTION 'Rollback of slice 10.4a refused: a payment to a supplier has parts and is never deleted';
  END IF;
END $$;
DROP VIEW supplier_ledger_line;
DROP VIEW supplier_payment_part_state;
DROP VIEW supplier_payment_state;
DROP VIEW supplier_payment_head;
DROP VIEW supplier_payment_leg;
DROP TRIGGER purchase_bill_parts_complete ON purchase_bill;
DROP TRIGGER supplier_payment_parts_complete ON supplier_payment;
ALTER TABLE supplier_cheque_event DROP CONSTRAINT supplier_cheque_event_one_subject;
ALTER TABLE supplier_cheque_event DROP COLUMN payment_part_id;
ALTER TABLE supplier_cheque_event ADD CONSTRAINT supplier_cheque_event_one_subject CHECK ((payment_id IS NULL) <> (purchase_bill_id IS NULL));
DROP TABLE supplier_payment_part;
DROP FUNCTION inventory_write_payment_part_audit();
DROP FUNCTION inventory_check_supplier_payment_parts();
DROP FUNCTION inventory_guard_supplier_payment_part();
DROP VIEW pos_money_account_read;
ALTER TABLE supplier_ledger_audit DROP CONSTRAINT supplier_ledger_audit_action_check, ADD CONSTRAINT supplier_ledger_audit_action_check CHECK (action IN ('PAYMENT_CREATE', 'PAYMENT_APPROVE', 'PAYMENT_REJECT', 'REVERSAL_CREATE', 'REVERSAL_APPROVE', 'REVERSAL_REJECT',
    'CHEQUE_CLEAR', 'CHEQUE_BOUNCE', 'OPENING_SET', 'OPENING_CORRECT'));
ALTER TABLE purchase_bill DROP CONSTRAINT purchase_bill_method_with_payment,
  ADD CONSTRAINT purchase_bill_method_with_payment CHECK ((amount_paid = 0) = (payment_method IS NULL));
ALTER TABLE supplier_payment DROP CONSTRAINT supplier_payment_parts_no_bank, DROP CONSTRAINT supplier_payment_reference, ADD CONSTRAINT supplier_payment_reference
  CHECK (CASE method WHEN 'CASH' THEN reference IS NULL WHEN 'CARD' THEN true ELSE reference IS NOT NULL END);
ALTER TABLE supplier_payment ALTER COLUMN method SET NOT NULL;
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
CREATE OR REPLACE FUNCTION inventory_guard_supplier_payment() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE OR REPLACE FUNCTION inventory_guard_supplier_cheque_event() RETURNS trigger LANGUAGE plpgsql AS $$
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
DO $$ DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['inventory_guard_supplier_payment()', 'inventory_guard_supplier_cheque_event()', 'inventory_guard_supplier_payment_reversal()',
    'inventory_guard_supplier_payment_decision()', 'inventory_guard_supplier_opening_balance()',
    'inventory_guard_purchase_bill()', 'inventory_guard_purchase_bill_line()', 'inventory_check_purchase_bill_lines()', 'inventory_guard_purchase_bill_file()',
    'inventory_check_receipt_has_bill()', 'inventory_check_receipt_line_billed()', 'inventory_validate_goods_receipt_po()', 'inventory_validate_goods_receipt_line_po()',
    'inventory_refuse_approval_item_receipt_at_kitchen()', 'inventory_guard_purchase_return()', 'inventory_guard_purchase_return_line()',
    'inventory_check_purchase_return_lines()', 'inventory_stamp_purchase_43_audit()'] LOOP
    EXECUTE format('ALTER FUNCTION %s RESET search_path', f);
  END LOOP;
END $$;
