-- Up Migration
-- POS-3 (docs/engineering/pos-3-contract.md; plan docs/engineering/pos-kds-purchaser-plan.md
-- C.0, POS-3; owner answers 2026-12-11: PKQ-05 Pay & Send and pay later,
-- PKQ-06 the cashier closes his own shift seeing the figures, PKQ-07 no tax
-- now but a setting, PKQ-08 credit only to credit-allowed customers within
-- their limit; PKQ-32 a credit bill over the limit needs an Owner / Manager
-- approval by notification; PKQ-33 who sets credit; PKQ-34 collection at the
-- POS and opening balances; PKQ-38 paying more than the outstanding leaves an
-- advance (a balance below zero); Security design review of the first
-- contract: stale approvals refused, no lock-screen token for credit, the
-- opening balance only as the first entry, the shift reviewer is neither its
-- cashier nor its closer, the credit request records the balance and limit
-- of its moment, pay later's approval path has a retry record, only orders of
-- the OPEN day are paid): bill settings (tax off), payment methods,
-- customers and their append-only credit ledger (opening, charge,
-- collection), credit approval requests, credit collections, cashier shifts
-- and their append-only cash account, bills, payments, document numbers,
-- retry identities, the money audit; the notification entity type
-- POS_CREDIT_REQUEST; orders get
-- paid_at; the order and business-day guards are re-created with every POS-2
-- rule unchanged plus the payment rules. No stock effect, nothing from
-- Inventory.
-- Additive: new tables, columns, functions and triggers; pos_guard_order and
-- pos_guard_business_day are re-created (POS-2 text + POS-3 rules); no
-- existing row changes except the seeded payment methods and permissions.

-- 1. Bill settings (one row per branch, POS-2 pos_setting): tax OFF by
-- default (PKQ-07: "Tax abhi ni ha magr bad ma lagna ga"): tax_mode NULL =
-- no tax line. Switched on later with a mode, a rate and a label, without a
-- rebuild. Receipt header / footer text.
ALTER TABLE pos_setting
  ADD COLUMN tax_mode text CHECK (tax_mode IN ('EXCLUSIVE', 'INCLUSIVE')),
  ADD COLUMN tax_rate numeric(5,2) CHECK (tax_rate > 0 AND tax_rate < 100),
  ADD COLUMN tax_label text CHECK (tax_label IS NULL OR (char_length(tax_label) BETWEEN 1 AND 20 AND tax_label = btrim(tax_label))),
  ADD COLUMN receipt_header text CHECK (receipt_header IS NULL OR (char_length(receipt_header) BETWEEN 1 AND 300 AND receipt_header = btrim(receipt_header))),
  ADD COLUMN receipt_footer text CHECK (receipt_footer IS NULL OR (char_length(receipt_footer) BETWEEN 1 AND 200 AND receipt_footer = btrim(receipt_footer))),
  ADD CONSTRAINT pos_setting_tax CHECK ((tax_mode IS NULL) = (tax_rate IS NULL) AND (tax_mode IS NULL) = (tax_label IS NULL));

-- The tax of a bill, exactly (integer paisa, half up), the same algorithm as
-- the service and the browser (contract 8.2): EXCLUSIVE tax = base x rate;
-- INCLUSIVE tax = base - base / (1 + rate); no tax -> 0.
CREATE FUNCTION pos_bill_tax(p_base numeric, p_mode text, p_rate numeric) RETURNS numeric
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT (CASE p_mode
    WHEN 'EXCLUSIVE' THEN div(2 * (p_base * 100) * (p_rate * 100) + 10000, 20000)
    WHEN 'INCLUSIVE' THEN p_base * 100
      - div(2 * (p_base * 100) * 10000 + (10000 + p_rate * 100), 2 * (10000 + p_rate * 100))
    ELSE 0 END / 100)::numeric(14,2)
$$;

-- 2. Payment methods (R-40, R-41): CASH and CREDIT once per branch, CARD and
-- ONLINE named by the Owner / Manager. Kind fixed; never deleted; CASH never
-- switched off (R-31: every POS does cash work). A reference can be required
-- only for CARD / ONLINE.
CREATE TABLE pos_payment_method (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  kind text NOT NULL CHECK (kind IN ('CASH', 'CARD', 'ONLINE', 'CREDIT')),
  reference_required boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,   -- NULL: made by the system (seed / day start)
  updated_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_payment_method_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_payment_method_id_kind_unique UNIQUE (id, branch_id, kind),
  CONSTRAINT pos_payment_method_reference CHECK (kind IN ('CARD', 'ONLINE') OR NOT reference_required),
  CONSTRAINT pos_payment_method_cash_active CHECK (kind <> 'CASH' OR active)
);
CREATE UNIQUE INDEX pos_payment_method_name_key_unique ON pos_payment_method (branch_id, pos_name_key(name));
CREATE UNIQUE INDEX pos_payment_method_one_cash ON pos_payment_method (branch_id) WHERE kind = 'CASH';
CREATE UNIQUE INDEX pos_payment_method_one_credit ON pos_payment_method (branch_id) WHERE kind = 'CREDIT';
CREATE INDEX pos_payment_method_list_idx ON pos_payment_method (branch_id, sort_order, lower(name), id);

-- Masters of POS-3 (methods, customers): identity, branch, creator and
-- creation fixed; kind fixed; updated_at stamped.
CREATE FUNCTION pos_guard_money_master() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'A % keeps its id, branch, creator and creation time', TG_TABLE_NAME;
  END IF;
  IF TG_TABLE_NAME = 'pos_payment_method' THEN
    IF NEW.kind IS DISTINCT FROM OLD.kind THEN
      RAISE EXCEPTION 'A payment method keeps its kind';
    END IF;
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_payment_method_guard BEFORE UPDATE ON pos_payment_method FOR EACH ROW EXECUTE FUNCTION pos_guard_money_master();
CREATE TRIGGER pos_payment_method_no_delete BEFORE DELETE ON pos_payment_method FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_payment_method_no_truncate BEFORE TRUNCATE ON pos_payment_method FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- Starting methods for every branch that has users; a branch without them
-- gets them at its first day start (service, ON CONFLICT DO NOTHING).
INSERT INTO pos_payment_method (id, branch_id, name, kind, sort_order)
SELECT gen_random_uuid(), b.branch_id, m.name, m.kind, m.sort_order
FROM (SELECT DISTINCT branch_id FROM app_user) b
CROSS JOIN (VALUES ('Cash', 'CASH', 1), ('Card', 'CARD', 2), ('Credit (udhaar)', 'CREDIT', 9)) AS m(name, kind, sort_order);

-- 3. Customers (PKQ-08): name, phone unique per branch (by its digits,
-- +92 / 0092 / 92 written as 0), credit allowed, credit limit. Never deleted.
-- The outstanding is never stored: it is the balance of the ledger (4).
CREATE FUNCTION pos_phone_key(p_phone text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT CASE
    WHEN d ~ '^0092[0-9]{10}$' THEN '0' || substr(d, 5)
    WHEN d ~ '^92[0-9]{10}$' THEN '0' || substr(d, 3)
    ELSE d END
  FROM (SELECT regexp_replace(p_phone, '[^0-9]', '', 'g') AS d) s
$$;

CREATE TABLE pos_customer (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60 AND name = btrim(name)),
  phone text NOT NULL CHECK (phone ~ '^[+]?[0-9][0-9 -]{5,18}[0-9]$'),
  phone_key text GENERATED ALWAYS AS (pos_phone_key(phone)) STORED,
  credit_allowed boolean NOT NULL DEFAULT false,
  credit_limit numeric(14,2) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 200 AND note = btrim(note))),
  active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_customer_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX pos_customer_phone_unique ON pos_customer (branch_id, phone_key);
CREATE INDEX pos_customer_name_idx ON pos_customer (branch_id, lower(name), id);
CREATE TRIGGER pos_customer_guard BEFORE UPDATE ON pos_customer FOR EACH ROW EXECUTE FUNCTION pos_guard_money_master();
CREATE TRIGGER pos_customer_no_delete BEFORE DELETE ON pos_customer FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_customer_no_truncate BEFORE TRUNCATE ON pos_customer FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 4. Business day <- shifts (R-50, PKQ-06): one OPEN shift per cashier and one
-- per counter; a shift opens only in the OPEN day (the day row is read FOR
-- SHARE, so a concurrent day close waits or wins); OPEN -> CLOSED (by the
-- cashier himself or a pos.shift.manage holder; expected = the sum of its cash
-- account, counted and difference stored); a CLOSED shift never changes except
-- one review (reviewed_by / at / note) by someone who is neither its cashier
-- nor the person who closed it (ADR-0005; review MINOR-2).
CREATE TABLE pos_shift (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  business_day_id uuid NOT NULL,
  pos_counter_id uuid NOT NULL,
  cashier_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  opening_float numeric(14,2) NOT NULL CHECK (opening_float >= 0),
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expected_cash numeric(14,2),
  counted_cash numeric(14,2) CHECK (counted_cash >= 0),
  cash_difference numeric(14,2),
  close_note text CHECK (close_note IS NULL OR (char_length(close_note) BETWEEN 1 AND 300 AND close_note = btrim(close_note))),
  closed_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  closed_at timestamptz,
  reviewed_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  reviewed_at timestamptz,
  review_note text CHECK (review_note IS NULL OR (char_length(review_note) BETWEEN 1 AND 300 AND review_note = btrim(review_note))),
  CONSTRAINT pos_shift_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_shift_day FOREIGN KEY (business_day_id, branch_id) REFERENCES pos_business_day (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_shift_counter FOREIGN KEY (pos_counter_id, branch_id) REFERENCES pos_counter (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_shift_closed CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL)
    AND (closed_at IS NULL) = (closed_by IS NULL) AND (closed_at IS NULL) = (expected_cash IS NULL)
    AND (closed_at IS NULL) = (counted_cash IS NULL) AND (closed_at IS NULL) = (cash_difference IS NULL)
    AND (close_note IS NULL OR closed_at IS NOT NULL)
    -- Security re-review of revision 2, MINOR-C (contract 18): PKQ-36 held by
    -- the database too: a difference other than 0 needs the cashier's reason.
    AND (cash_difference IS NULL OR cash_difference = 0 OR close_note IS NOT NULL)),
  CONSTRAINT pos_shift_difference CHECK (cash_difference = counted_cash - expected_cash),
  CONSTRAINT pos_shift_reviewed CHECK ((reviewed_at IS NULL) = (reviewed_by IS NULL)
    AND (reviewed_at IS NULL OR status = 'CLOSED') AND (review_note IS NULL OR reviewed_at IS NOT NULL)
    AND (reviewed_by IS NULL OR (reviewed_by IS DISTINCT FROM cashier_id AND reviewed_by IS DISTINCT FROM closed_by)))
);
CREATE UNIQUE INDEX pos_shift_one_open_per_cashier ON pos_shift (cashier_id) WHERE status = 'OPEN';
CREATE UNIQUE INDEX pos_shift_one_open_per_counter ON pos_shift (pos_counter_id) WHERE status = 'OPEN';
CREATE INDEX pos_shift_day_idx ON pos_shift (business_day_id, opened_at DESC, id DESC);
CREATE INDEX pos_shift_list_idx ON pos_shift (branch_id, opened_at DESC, id DESC);
CREATE INDEX pos_shift_unreviewed_idx ON pos_shift (branch_id, closed_at DESC, id DESC) WHERE status = 'CLOSED' AND reviewed_at IS NULL;

CREATE FUNCTION pos_guard_shift() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  day_status text;
  account numeric(14,2);
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' OR NEW.closed_at IS NOT NULL OR NEW.reviewed_by IS NOT NULL OR NEW.counted_cash IS NOT NULL THEN
      RAISE EXCEPTION 'A shift starts OPEN';
    END IF;
    SELECT status INTO day_status FROM pos_business_day WHERE id = NEW.business_day_id FOR SHARE;
    IF day_status IS DISTINCT FROM 'OPEN' THEN
      RAISE EXCEPTION 'A shift opens only in the OPEN business day';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pos_counter WHERE id = NEW.pos_counter_id AND active) THEN
      RAISE EXCEPTION 'A shift opens on an active POS counter';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app_user WHERE id = NEW.cashier_id AND active AND branch_id = NEW.branch_id AND role <> 'STATION') THEN
      RAISE EXCEPTION 'A shift belongs to an active user of its branch (never a department screen)';
    END IF;
    NEW.opened_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.business_day_id IS DISTINCT FROM OLD.business_day_id OR NEW.pos_counter_id IS DISTINCT FROM OLD.pos_counter_id
     OR NEW.cashier_id IS DISTINCT FROM OLD.cashier_id OR NEW.opening_float IS DISTINCT FROM OLD.opening_float
     OR NEW.opened_at IS DISTINCT FROM OLD.opened_at THEN
    RAISE EXCEPTION 'A shift keeps its day, counter, cashier, float and opening';
  END IF;
  IF OLD.status = 'OPEN' AND NEW.status = 'OPEN' THEN
    IF (to_jsonb(NEW)) IS DISTINCT FROM (to_jsonb(OLD)) THEN
      RAISE EXCEPTION 'An open shift changes only by closing';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'OPEN' AND NEW.status = 'CLOSED' THEN
    IF NEW.reviewed_by IS NOT NULL THEN
      RAISE EXCEPTION 'A shift is reviewed after it is closed';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_credit_request WHERE shift_id = NEW.id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'A shift with a pending credit request cannot be closed';
    END IF;
    SELECT COALESCE(sum(amount), 0) INTO account FROM pos_cash_entry WHERE shift_id = NEW.id;
    IF NEW.expected_cash IS DISTINCT FROM account THEN
      RAISE EXCEPTION 'The expected cash of a closed shift is the sum of its cash account (%)', account;
    END IF;
    NEW.closed_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF OLD.status = 'CLOSED' AND NEW.status = 'CLOSED' THEN
    IF (to_jsonb(NEW) - ARRAY['reviewed_by', 'reviewed_at', 'review_note'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['reviewed_by', 'reviewed_at', 'review_note']) THEN
      RAISE EXCEPTION 'A closed shift never changes; only its review is added';
    END IF;
    IF OLD.reviewed_by IS NOT NULL THEN
      IF (to_jsonb(NEW)) IS DISTINCT FROM (to_jsonb(OLD)) THEN
        RAISE EXCEPTION 'A shift is reviewed once';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.reviewed_by IS NOT NULL THEN
      NEW.reviewed_at := clock_timestamp();
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A closed shift cannot be reopened';
END $$;
CREATE TRIGGER pos_shift_guard BEFORE INSERT OR UPDATE ON pos_shift FOR EACH ROW EXECUTE FUNCTION pos_guard_shift();
CREATE TRIGGER pos_shift_no_delete BEFORE DELETE ON pos_shift FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_shift_no_truncate BEFORE TRUNCATE ON pos_shift FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 5. Bills: one per order (POS-5 void adds more), numbered per branch (never
-- restarts, no gap), written once when the order is paid, in the paying
-- cashier's open shift; subtotal = the order's total; tax and total by
-- pos_bill_tax with the setting of that moment (snapshot). Afterwards only
-- reprint_count grows by one per "Duplicate" (R-46). discount_total is the
-- POS-5 hook (always 0 here).
-- Document numbers per branch and kind (bills, credit requests, collections):
-- start at 1, grow by one, never restart, no gap (each drawn number is used,
-- checked at COMMIT).
CREATE TABLE pos_doc_counter (
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  doc_kind text NOT NULL CHECK (doc_kind IN ('BILL', 'CREDIT_REQUEST', 'COLLECTION')),
  last_number bigint NOT NULL CHECK (last_number > 0),
  PRIMARY KEY (branch_id, doc_kind)
);
CREATE FUNCTION pos_guard_doc_counter() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.last_number <> 1 THEN
    RAISE EXCEPTION 'Document numbers start at 1';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.doc_kind IS DISTINCT FROM OLD.doc_kind
                           OR NEW.last_number <> OLD.last_number + 1) THEN
    RAISE EXCEPTION 'A document number grows by one per document';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_doc_counter_guard BEFORE INSERT OR UPDATE ON pos_doc_counter FOR EACH ROW EXECUTE FUNCTION pos_guard_doc_counter();
CREATE TRIGGER pos_doc_counter_no_delete BEFORE DELETE ON pos_doc_counter FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_doc_counter_no_truncate BEFORE TRUNCATE ON pos_doc_counter FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

CREATE TABLE pos_bill (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  bill_number bigint NOT NULL CHECK (bill_number > 0),
  order_id uuid NOT NULL,
  business_day_id uuid NOT NULL,
  shift_id uuid NOT NULL,
  pos_counter_id uuid NOT NULL,
  paid_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'PAID' CHECK (status IN ('PAID')),
  subtotal numeric(14,2) NOT NULL CHECK (subtotal >= 0),
  discount_total numeric(14,2) NOT NULL DEFAULT 0 CHECK (discount_total = 0),
  tax_mode text CHECK (tax_mode IN ('EXCLUSIVE', 'INCLUSIVE')),
  tax_rate numeric(5,2) CHECK (tax_rate > 0 AND tax_rate < 100),
  tax_label text CHECK (tax_label IS NULL OR char_length(tax_label) BETWEEN 1 AND 20),
  tax_amount numeric(14,2) NOT NULL CHECK (tax_amount >= 0),
  total numeric(14,2) NOT NULL CHECK (total >= 0),
  reprint_count integer NOT NULL DEFAULT 0 CHECK (reprint_count >= 0),
  paid_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  paid_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_bill_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_bill_number_unique UNIQUE (branch_id, bill_number),
  CONSTRAINT pos_bill_one_per_order UNIQUE (order_id),
  CONSTRAINT pos_bill_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_bill_day FOREIGN KEY (business_day_id, branch_id) REFERENCES pos_business_day (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_bill_shift FOREIGN KEY (shift_id, branch_id) REFERENCES pos_shift (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_bill_pos_counter FOREIGN KEY (pos_counter_id, branch_id) REFERENCES pos_counter (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_bill_tax_fields CHECK ((tax_mode IS NULL) = (tax_rate IS NULL) AND (tax_mode IS NULL) = (tax_label IS NULL)),
  CONSTRAINT pos_bill_tax CHECK (tax_amount = pos_bill_tax(subtotal - discount_total, tax_mode, tax_rate)),
  CONSTRAINT pos_bill_total CHECK (total = subtotal - discount_total + CASE WHEN tax_mode = 'EXCLUSIVE' THEN tax_amount ELSE 0 END)
);
CREATE INDEX pos_bill_day_idx ON pos_bill (business_day_id, paid_at, id);
CREATE INDEX pos_bill_shift_idx ON pos_bill (shift_id, paid_at, id);

-- 6. Payments: one row per part (split allowed, R-42), written only with
-- their bill in its transaction; append-only. CASH: tendered >= amount and
-- change = tendered - amount; CREDIT: a customer; CARD / ONLINE: a reference
-- when the method requires one. At most one CASH and one CREDIT part per bill.
CREATE TABLE pos_payment (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  bill_id uuid NOT NULL,
  part_no smallint NOT NULL CHECK (part_no BETWEEN 1 AND 10),
  shift_id uuid NOT NULL,
  method_id uuid NOT NULL,
  method_kind text NOT NULL CHECK (method_kind IN ('CASH', 'CARD', 'ONLINE', 'CREDIT')),
  method_name text NOT NULL CHECK (char_length(method_name) BETWEEN 1 AND 40),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  reference text CHECK (reference IS NULL OR (char_length(reference) BETWEEN 1 AND 40 AND reference = btrim(reference))),
  tendered numeric(14,2),
  change_due numeric(14,2),
  customer_id uuid,
  received_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_payment_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_payment_part_unique UNIQUE (bill_id, part_no),
  CONSTRAINT pos_payment_bill FOREIGN KEY (bill_id, branch_id) REFERENCES pos_bill (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_payment_shift FOREIGN KEY (shift_id, branch_id) REFERENCES pos_shift (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_payment_method FOREIGN KEY (method_id, branch_id, method_kind)
    REFERENCES pos_payment_method (id, branch_id, kind) ON DELETE RESTRICT,
  CONSTRAINT pos_payment_customer FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_payment_by_kind CHECK (CASE method_kind
    WHEN 'CASH' THEN tendered IS NOT NULL AND tendered >= amount AND change_due = tendered - amount
                     AND customer_id IS NULL AND reference IS NULL
    WHEN 'CREDIT' THEN tendered IS NULL AND change_due IS NULL AND customer_id IS NOT NULL AND reference IS NULL
    ELSE tendered IS NULL AND change_due IS NULL AND customer_id IS NULL END)
);
CREATE UNIQUE INDEX pos_payment_one_cash_per_bill ON pos_payment (bill_id) WHERE method_kind = 'CASH';
CREATE UNIQUE INDEX pos_payment_one_credit_per_bill ON pos_payment (bill_id) WHERE method_kind = 'CREDIT';
CREATE INDEX pos_payment_shift_idx ON pos_payment (shift_id, method_id);
CREATE INDEX pos_payment_customer_idx ON pos_payment (customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX pos_payment_method_idx ON pos_payment (method_id);

-- 6a. Credit approval requests (PKQ-32: a credit bill over the limit only
-- with an Owner / Manager approval, by notification). Made by the cashier for
-- an unpaid order of the OPEN day, in his open shift, only when balance +
-- credit part > limit; it carries the whole payment plan (parts) as the
-- cashier entered it, with exactly one CREDIT part of its amount and customer.
-- outstanding_before is the customer's signed ledger balance at that moment
-- (negative = advance, PKQ-38) and credit_limit his limit then; the guard
-- checks both under the customer's row lock (review MINOR-3), and the
-- approval is refused as stale when the balance has risen or the limit has
-- fallen since (review M-1; ledger guard).
-- PENDING -> APPROVED (the approver's transaction writes the bill and
-- payments exactly as planned, in the cashier's shift; bill_id set) |
-- REJECTED (the order stays unpaid) | CANCELLED (paid otherwise, or
-- withdrawn). One PENDING per order; final states never change. Nobody
-- decides his own request. It allows this bill only; the limit is unchanged.
CREATE TABLE pos_credit_request (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  request_number bigint NOT NULL CHECK (request_number > 0),
  order_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  shift_id uuid NOT NULL,
  requested_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  bill_total numeric(14,2) NOT NULL CHECK (bill_total > 0),
  credit_amount numeric(14,2) NOT NULL CHECK (credit_amount > 0 AND credit_amount <= bill_total),
  outstanding_before numeric(14,2) NOT NULL,
  credit_limit numeric(14,2) NOT NULL CHECK (credit_limit >= 0),
  parts jsonb NOT NULL CHECK (jsonb_typeof(parts) = 'array' AND jsonb_array_length(parts) BETWEEN 1 AND 5
                              AND octet_length(parts::text) <= 2048),
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 200 AND note = btrim(note))),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  decided_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR (char_length(decision_note) BETWEEN 1 AND 200 AND decision_note = btrim(decision_note))),
  cancel_reason text CHECK (cancel_reason IN ('PAID_OTHERWISE', 'WITHDRAWN')),
  bill_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_credit_request_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_credit_request_number_unique UNIQUE (branch_id, request_number),
  CONSTRAINT pos_credit_request_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_credit_request_customer FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_credit_request_shift FOREIGN KEY (shift_id, branch_id) REFERENCES pos_shift (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_credit_request_bill FOREIGN KEY (bill_id, branch_id) REFERENCES pos_bill (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_credit_request_over_limit CHECK (outstanding_before + credit_amount > credit_limit),
  CONSTRAINT pos_credit_request_state CHECK ((status = 'PENDING') = (decided_at IS NULL)
    AND (decided_at IS NULL) = (decided_by IS NULL)
    AND (status = 'APPROVED') = (bill_id IS NOT NULL)
    AND (status = 'CANCELLED') = (cancel_reason IS NOT NULL)
    AND (decision_note IS NULL OR status IN ('APPROVED', 'REJECTED'))
    AND (status NOT IN ('APPROVED', 'REJECTED') OR decided_by <> requested_by))
);
CREATE UNIQUE INDEX pos_credit_request_one_pending ON pos_credit_request (order_id) WHERE status = 'PENDING';
CREATE INDEX pos_credit_request_pending_idx ON pos_credit_request (branch_id, created_at, id) WHERE status = 'PENDING';
CREATE INDEX pos_credit_request_list_idx ON pos_credit_request (branch_id, created_at DESC, id DESC);
CREATE INDEX pos_credit_request_order_idx ON pos_credit_request (order_id);
CREATE INDEX pos_credit_request_shift_idx ON pos_credit_request (shift_id) WHERE status = 'PENDING';

CREATE FUNCTION pos_guard_credit_request() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  o record;
  c record;
  balance numeric(14,2);
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' OR NEW.decided_by IS NOT NULL OR NEW.bill_id IS NOT NULL THEN
      RAISE EXCEPTION 'A credit request starts PENDING';
    END IF;
    SELECT status, cashier_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
    IF s.status IS DISTINCT FROM 'OPEN' OR s.cashier_id <> NEW.requested_by THEN
      RAISE EXCEPTION 'A credit request is made by the cashier of an open shift';
    END IF;
    SELECT o2.paid_at, d.status AS day_status INTO o
      FROM pos_order o2 JOIN pos_business_day d ON d.id = o2.business_day_id WHERE o2.id = NEW.order_id;
    IF o.paid_at IS NOT NULL THEN
      RAISE EXCEPTION 'This order is already paid';
    END IF;
    IF o.day_status IS DISTINCT FROM 'OPEN' THEN
      RAISE EXCEPTION 'Only an order of the OPEN business day is paid in POS-3 (review MINOR-6)';
    END IF;
    -- Lock order (contract 2.4): ... credit request -> customer; the service
    -- already holds this lock, so here it is a no-op backstop.
    SELECT active, credit_allowed, credit_limit INTO c FROM pos_customer WHERE id = NEW.customer_id FOR UPDATE;
    IF NOT c.active OR NOT c.credit_allowed THEN
      RAISE EXCEPTION 'Credit is given only to an active customer marked credit allowed (PKQ-08)';
    END IF;
    balance := COALESCE((SELECT l.balance_after FROM pos_customer_ledger l WHERE l.customer_id = NEW.customer_id
                         ORDER BY l.entry_no DESC LIMIT 1), 0);
    IF NEW.outstanding_before <> balance OR NEW.credit_limit <> c.credit_limit THEN
      RAISE EXCEPTION 'A credit request records the customer''s balance (%) and limit (%) of this moment', balance, c.credit_limit;
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.parts) e
               WHERE jsonb_typeof(e) <> 'object' OR NOT COALESCE(e ->> 'amount' ~ '^[0-9]{1,12}([.][0-9]{1,2})?$', false)) THEN
      RAISE EXCEPTION 'Every part of a credit request''s plan has an amount';
    END IF;
    IF (SELECT sum((e ->> 'amount')::numeric) FROM jsonb_array_elements(NEW.parts) e) <> NEW.bill_total
       OR (SELECT count(*) FROM jsonb_array_elements(NEW.parts) e WHERE e ->> 'method_kind' = 'CREDIT') <> 1
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.parts) e
                      WHERE e ->> 'method_kind' = 'CREDIT' AND (e ->> 'amount')::numeric = NEW.credit_amount
                        AND e ->> 'customer_id' = NEW.customer_id::text) THEN
      RAISE EXCEPTION 'A credit request''s plan adds up to its bill total and has exactly one CREDIT part, of its amount and customer';
    END IF;
    NEW.created_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'decided_by', 'decided_at', 'decision_note', 'cancel_reason', 'bill_id'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'decided_by', 'decided_at', 'decision_note', 'cancel_reason', 'bill_id']) THEN
    RAISE EXCEPTION 'A credit request keeps what was asked';
  END IF;
  IF OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION 'A decided or cancelled credit request never changes';
  END IF;
  IF NEW.status = 'APPROVED' AND NOT EXISTS (
       SELECT 1 FROM pos_bill b WHERE b.id = NEW.bill_id AND b.order_id = NEW.order_id AND b.shift_id = NEW.shift_id
         AND b.total = NEW.bill_total AND b.paid_tx = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'An approved credit request names the bill written in its approval, for its order, shift and total';
  END IF;
  IF NEW.status <> 'PENDING' THEN
    NEW.decided_at := clock_timestamp();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_credit_request_guard BEFORE INSERT OR UPDATE ON pos_credit_request FOR EACH ROW EXECUTE FUNCTION pos_guard_credit_request();
CREATE TRIGGER pos_credit_request_no_delete BEFORE DELETE ON pos_credit_request FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_credit_request_no_truncate BEFORE TRUNCATE ON pos_credit_request FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 6b. Credit collections (PKQ-34): a credit customer pays back at any POS
-- with an open shift; the money is in the receiving cashier's shift (a CASH
-- collection is a COLLECTION cash entry; card / online are recorded here) and
-- the customer's ledger gets a COLLECTION row (negative). More than the
-- outstanding is kept as an advance (PKQ-38; the balance goes below zero),
-- only for an active, credit-allowed customer (ledger guard). Insert-only;
-- numbered; Idempotency-Key.
CREATE TABLE pos_credit_collection (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  collection_number bigint NOT NULL CHECK (collection_number > 0),
  customer_id uuid NOT NULL,
  shift_id uuid NOT NULL,
  received_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  method_id uuid NOT NULL,
  method_kind text NOT NULL CHECK (method_kind IN ('CASH', 'CARD', 'ONLINE')),
  method_name text NOT NULL CHECK (char_length(method_name) BETWEEN 1 AND 40),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  reference text CHECK (reference IS NULL OR (char_length(reference) BETWEEN 1 AND 40 AND reference = btrim(reference))),
  tendered numeric(14,2),
  change_due numeric(14,2),
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 200 AND note = btrim(note))),
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  collected_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_credit_collection_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_credit_collection_number_unique UNIQUE (branch_id, collection_number),
  CONSTRAINT pos_credit_collection_request_unique UNIQUE (branch_id, received_by, request_key),
  CONSTRAINT pos_credit_collection_customer FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_credit_collection_shift FOREIGN KEY (shift_id, branch_id) REFERENCES pos_shift (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_credit_collection_method FOREIGN KEY (method_id, branch_id, method_kind)
    REFERENCES pos_payment_method (id, branch_id, kind) ON DELETE RESTRICT,
  CONSTRAINT pos_credit_collection_by_kind CHECK (CASE method_kind
    WHEN 'CASH' THEN tendered IS NOT NULL AND tendered >= amount AND change_due = tendered - amount AND reference IS NULL
    ELSE tendered IS NULL AND change_due IS NULL END)
);
CREATE INDEX pos_credit_collection_customer_idx ON pos_credit_collection (customer_id, created_at DESC);
CREATE INDEX pos_credit_collection_shift_idx ON pos_credit_collection (shift_id, method_id);

CREATE FUNCTION pos_guard_credit_collection() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  m record;
BEGIN
  SELECT status, cashier_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
  IF s.status IS DISTINCT FROM 'OPEN' OR s.cashier_id <> NEW.received_by THEN
    RAISE EXCEPTION 'A collection is received by the cashier of an open shift';
  END IF;
  SELECT name, active, reference_required INTO m FROM pos_payment_method WHERE id = NEW.method_id;
  IF NOT m.active OR NEW.method_name <> m.name THEN
    RAISE EXCEPTION 'A collection uses an active payment method, under its current name';
  END IF;
  IF m.reference_required AND NEW.reference IS NULL THEN
    RAISE EXCEPTION 'This payment method needs a reference';
  END IF;
  NEW.collected_tx := pg_current_xact_id();
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_credit_collection_guard BEFORE INSERT ON pos_credit_collection FOR EACH ROW EXECUTE FUNCTION pos_guard_credit_collection();

-- 7. The cashier's account (R-50, R-61): the shift's cash entries,
-- append-only; expected cash = their sum. FLOAT (once, = opening float), SALE
-- (the CASH part of a payment, = its amount), COLLECTION (a credit customer's
-- cash paid back at this POS, PKQ-34), CASH_IN / CASH_OUT (reason;
-- Idempotency-Key). Only the shift's own cashier writes into it, only while it
-- is OPEN; the drawer never goes below zero.
CREATE TABLE pos_cash_entry (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  shift_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('FLOAT', 'SALE', 'COLLECTION', 'CASH_IN', 'CASH_OUT')),
  amount numeric(14,2) NOT NULL,
  payment_id uuid,
  collection_id uuid,
  reason text CHECK (reason IS NULL OR (char_length(reason) BETWEEN 3 AND 200 AND reason = btrim(reason))),
  request_key text CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_cash_entry_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_cash_entry_shift FOREIGN KEY (shift_id, branch_id) REFERENCES pos_shift (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_cash_entry_payment FOREIGN KEY (payment_id, branch_id) REFERENCES pos_payment (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_cash_entry_collection FOREIGN KEY (collection_id, branch_id) REFERENCES pos_credit_collection (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_cash_entry_by_kind CHECK ((kind = 'SALE') = (payment_id IS NOT NULL) AND (kind = 'COLLECTION') = (collection_id IS NOT NULL)
    AND CASE kind
    WHEN 'FLOAT' THEN amount >= 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'SALE' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'COLLECTION' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'CASH_IN' THEN amount > 0 AND reason IS NOT NULL AND request_key IS NOT NULL
    ELSE amount < 0 AND reason IS NOT NULL AND request_key IS NOT NULL END),
  CONSTRAINT pos_cash_entry_request CHECK ((request_key IS NULL) = (request_hash IS NULL))
);
CREATE UNIQUE INDEX pos_cash_entry_one_float ON pos_cash_entry (shift_id) WHERE kind = 'FLOAT';
CREATE UNIQUE INDEX pos_cash_entry_one_sale ON pos_cash_entry (payment_id) WHERE payment_id IS NOT NULL;
CREATE UNIQUE INDEX pos_cash_entry_one_collection ON pos_cash_entry (collection_id) WHERE collection_id IS NOT NULL;
CREATE UNIQUE INDEX pos_cash_entry_request_unique ON pos_cash_entry (branch_id, created_by, request_key) WHERE request_key IS NOT NULL;
CREATE INDEX pos_cash_entry_shift_idx ON pos_cash_entry (shift_id, created_at DESC, id DESC);

-- 8. Customer credit ledger (PKQ-08, PKQ-34, PKQ-38): append-only; balance =
-- the sum = the last balance_after; a balance below zero is an advance
-- (outstanding = max(balance, 0), advance = max(-balance, 0)). OPENING (the old
-- balance entered before the trial by an Owner / Manager, with a note; only
-- as the customer's first entry, review MINOR-1), CHARGE (the CREDIT part of
-- a payment; balance after <= limit, so an advance is used first and adds
-- headroom; over the limit only with this bill's APPROVED credit request,
-- PKQ-32, and only while that request is not stale: the balance before this
-- charge <= the balance it recorded and the limit >= the limit it recorded,
-- review M-1), COLLECTION (paid back at a POS; below zero = an advance, only
-- for an active, credit-allowed customer). entry_no and balance_after are
-- computed here under the customer's row lock, so two cashiers charging one
-- customer at once are serialised and the limit holds. Later slices add
-- ADJUSTMENT by widening the kind CHECK.
CREATE TABLE pos_customer_ledger (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  customer_id uuid NOT NULL,
  entry_no integer NOT NULL CHECK (entry_no > 0),
  kind text NOT NULL CHECK (kind IN ('OPENING', 'CHARGE', 'COLLECTION')),
  amount numeric(14,2) NOT NULL CHECK (amount <> 0),
  balance_after numeric(14,2) NOT NULL,
  payment_id uuid,
  credit_request_id uuid,
  collection_id uuid,
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 3 AND 200 AND note = btrim(note))),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_customer_ledger_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_customer_ledger_entry_unique UNIQUE (customer_id, entry_no),
  CONSTRAINT pos_customer_ledger_payment_unique UNIQUE (payment_id),
  CONSTRAINT pos_customer_ledger_collection_unique UNIQUE (collection_id),
  CONSTRAINT pos_customer_ledger_customer FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_customer_ledger_payment FOREIGN KEY (payment_id, branch_id) REFERENCES pos_payment (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_customer_ledger_request FOREIGN KEY (credit_request_id, branch_id) REFERENCES pos_credit_request (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_customer_ledger_collection FOREIGN KEY (collection_id, branch_id) REFERENCES pos_credit_collection (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_customer_ledger_by_kind CHECK ((kind = 'CHARGE') = (payment_id IS NOT NULL)
    AND (kind = 'COLLECTION') = (collection_id IS NOT NULL) AND (kind = 'OPENING') = (note IS NOT NULL)
    AND (credit_request_id IS NULL OR kind = 'CHARGE')
    AND CASE kind WHEN 'COLLECTION' THEN amount < 0 ELSE amount > 0 END)
);
CREATE UNIQUE INDEX pos_customer_ledger_one_opening ON pos_customer_ledger (customer_id) WHERE kind = 'OPENING';
CREATE INDEX pos_customer_ledger_list_idx ON pos_customer_ledger (customer_id, entry_no DESC);

CREATE FUNCTION pos_guard_customer_ledger() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c record;
  last_entry record;
  p record;
  r record;
  k record;
BEGIN
  SELECT active, credit_allowed, credit_limit INTO c FROM pos_customer WHERE id = NEW.customer_id FOR UPDATE;
  SELECT entry_no, balance_after INTO last_entry FROM pos_customer_ledger WHERE customer_id = NEW.customer_id
    ORDER BY entry_no DESC LIMIT 1;
  NEW.entry_no := COALESCE(last_entry.entry_no, 0) + 1;
  NEW.balance_after := COALESCE(last_entry.balance_after, 0) + NEW.amount;
  NEW.created_at := clock_timestamp();
  IF NEW.kind = 'OPENING' THEN
    IF last_entry.entry_no IS NOT NULL THEN
      RAISE EXCEPTION 'An opening balance is entered only before any other entry of the customer';
    END IF;
  ELSIF NEW.kind = 'CHARGE' THEN
    IF NOT c.active OR NOT c.credit_allowed THEN
      RAISE EXCEPTION 'Credit is given only to an active customer marked credit allowed (PKQ-08)';
    END IF;
    SELECT pm.method_kind, pm.customer_id, pm.amount, pm.received_by, pm.bill_id, b.paid_tx INTO p
      FROM pos_payment pm JOIN pos_bill b ON b.id = pm.bill_id WHERE pm.id = NEW.payment_id;
    IF p.method_kind IS DISTINCT FROM 'CREDIT' OR p.customer_id IS DISTINCT FROM NEW.customer_id OR p.amount <> NEW.amount
       OR p.received_by <> NEW.created_by OR p.paid_tx <> pg_current_xact_id() THEN
      RAISE EXCEPTION 'A credit charge is the CREDIT part of a payment of this transaction, for its customer and amount';
    END IF;
    IF NEW.credit_request_id IS NOT NULL THEN
      SELECT status, customer_id, credit_amount, bill_id, outstanding_before, credit_limit INTO r
        FROM pos_credit_request WHERE id = NEW.credit_request_id;
      IF r.status IS DISTINCT FROM 'APPROVED' OR r.customer_id <> NEW.customer_id OR r.credit_amount <> NEW.amount
         OR r.bill_id IS DISTINCT FROM p.bill_id THEN
        RAISE EXCEPTION 'A credit charge names only this bill''s approved credit request, for its customer and amount (PKQ-32)';
      END IF;
      IF NEW.balance_after - NEW.amount > r.outstanding_before OR c.credit_limit < r.credit_limit THEN
        RAISE EXCEPTION 'The credit approval is stale (review M-1): balance now %, limit now %; the request was made at balance %, limit %',
          NEW.balance_after - NEW.amount, c.credit_limit, r.outstanding_before, r.credit_limit;
      END IF;
    ELSIF NEW.balance_after > c.credit_limit THEN
      RAISE EXCEPTION 'Credit beyond the customer''s limit (PKQ-08): balance would be %, limit %; only with this bill''s approved credit request (PKQ-32)',
        NEW.balance_after, c.credit_limit;
    END IF;
  ELSIF NEW.kind = 'COLLECTION' THEN
    SELECT customer_id, amount, received_by, collected_tx INTO k FROM pos_credit_collection WHERE id = NEW.collection_id;
    IF k.customer_id IS DISTINCT FROM NEW.customer_id OR k.amount <> -NEW.amount OR k.received_by <> NEW.created_by
       OR k.collected_tx <> pg_current_xact_id() THEN
      RAISE EXCEPTION 'A collection entry is a collection of this transaction, for its customer and amount';
    END IF;
    IF NEW.balance_after < 0 AND NOT (c.active AND c.credit_allowed) THEN
      RAISE EXCEPTION 'An advance (more than the outstanding %) is kept only for an active customer allowed credit (PKQ-38)',
        GREATEST(COALESCE(last_entry.balance_after, 0), 0);
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_customer_ledger_guard BEFORE INSERT ON pos_customer_ledger FOR EACH ROW EXECUTE FUNCTION pos_guard_customer_ledger();

-- 9. Guards of bills, payments and cash entries.
CREATE FUNCTION pos_guard_bill() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ord record;
  s record;
  setting record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.reprint_count <> OLD.reprint_count + 1
       OR (to_jsonb(NEW) - 'reprint_count') IS DISTINCT FROM (to_jsonb(OLD) - 'reprint_count') THEN
      RAISE EXCEPTION 'A paid bill never changes (R-46, R-49); only a reprint is counted, one at a time';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status <> 'PAID' OR NEW.reprint_count <> 0 THEN
    RAISE EXCEPTION 'A bill is written once, PAID, not yet reprinted';
  END IF;
  SELECT o.items_total, o.paid_at, d.status AS day_status INTO ord
    FROM pos_order o JOIN pos_business_day d ON d.id = o.business_day_id WHERE o.id = NEW.order_id;
  IF ord.paid_at IS NOT NULL THEN
    RAISE EXCEPTION 'This order is already paid';
  END IF;
  IF ord.day_status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'Only an order of the OPEN business day is paid in POS-3 (review MINOR-6; POS-4 changes this for riders)';
  END IF;
  IF NEW.subtotal <> ord.items_total THEN
    RAISE EXCEPTION 'A bill''s subtotal is its order''s total';
  END IF;
  SELECT status, cashier_id, business_day_id, pos_counter_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
  IF s.status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'A bill is paid only in an open shift';
  END IF;
  IF NEW.paid_by <> s.cashier_id OR NEW.business_day_id <> s.business_day_id OR NEW.pos_counter_id <> s.pos_counter_id THEN
    RAISE EXCEPTION 'A bill is paid by its shift''s cashier, in the shift''s day and at its counter';
  END IF;
  SELECT tax_mode, tax_rate, tax_label INTO setting FROM pos_setting WHERE branch_id = NEW.branch_id;
  IF NEW.tax_mode IS DISTINCT FROM setting.tax_mode OR NEW.tax_rate IS DISTINCT FROM setting.tax_rate
     OR NEW.tax_label IS DISTINCT FROM setting.tax_label THEN
    RAISE EXCEPTION 'A bill takes the tax setting of the moment it is paid';
  END IF;
  NEW.paid_tx := pg_current_xact_id();
  NEW.paid_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_bill_guard BEFORE INSERT OR UPDATE ON pos_bill FOR EACH ROW EXECUTE FUNCTION pos_guard_bill();
CREATE TRIGGER pos_bill_no_delete BEFORE DELETE ON pos_bill FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_bill_no_truncate BEFORE TRUNCATE ON pos_bill FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

CREATE FUNCTION pos_guard_payment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  b record;
  m record;
BEGIN
  SELECT paid_tx, shift_id, paid_by INTO b FROM pos_bill WHERE id = NEW.bill_id;
  IF b.paid_tx IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'Payments are written only with their bill, in its transaction';
  END IF;
  IF NEW.shift_id <> b.shift_id OR NEW.received_by <> b.paid_by THEN
    RAISE EXCEPTION 'A payment is in its bill''s shift, received by its cashier';
  END IF;
  SELECT name, active, reference_required INTO m FROM pos_payment_method WHERE id = NEW.method_id;
  IF NOT m.active THEN
    RAISE EXCEPTION 'A payment uses an active payment method';
  END IF;
  IF NEW.method_name <> m.name THEN
    RAISE EXCEPTION 'A payment keeps its method''s current name';
  END IF;
  IF m.reference_required AND NEW.reference IS NULL THEN
    RAISE EXCEPTION 'This payment method needs a reference';
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_payment_guard BEFORE INSERT ON pos_payment FOR EACH ROW EXECUTE FUNCTION pos_guard_payment();

CREATE FUNCTION pos_guard_cash_entry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  p record;
  drawer numeric(14,2);
BEGIN
  SELECT status, cashier_id, opening_float INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
  IF s.status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'Cash entries go only into an open shift';
  END IF;
  IF NEW.created_by <> s.cashier_id THEN
    RAISE EXCEPTION 'Only the shift''s own cashier writes into his cash account';
  END IF;
  IF NEW.kind = 'FLOAT' AND NEW.amount <> s.opening_float THEN
    RAISE EXCEPTION 'The FLOAT entry is the shift''s opening float';
  END IF;
  IF NEW.kind = 'SALE' THEN
    SELECT method_kind, shift_id, amount INTO p FROM pos_payment WHERE id = NEW.payment_id;
    IF p.method_kind IS DISTINCT FROM 'CASH' OR p.shift_id <> NEW.shift_id OR p.amount <> NEW.amount THEN
      RAISE EXCEPTION 'A SALE entry is the CASH part of a payment of this shift, at its amount';
    END IF;
  END IF;
  IF NEW.kind = 'COLLECTION' AND NOT EXISTS (
       SELECT 1 FROM pos_credit_collection k WHERE k.id = NEW.collection_id AND k.method_kind = 'CASH'
         AND k.shift_id = NEW.shift_id AND k.amount = NEW.amount) THEN
    RAISE EXCEPTION 'A COLLECTION entry is a cash collection of this shift, at its amount';
  END IF;
  IF NEW.kind = 'CASH_OUT' THEN
    SELECT COALESCE(sum(amount), 0) INTO drawer FROM pos_cash_entry WHERE shift_id = NEW.shift_id;
    IF drawer + NEW.amount < 0 THEN
      RAISE EXCEPTION 'Cash out cannot be more than the cash in the drawer (%)', drawer;
    END IF;
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_cash_entry_guard BEFORE INSERT ON pos_cash_entry FOR EACH ROW EXECUTE FUNCTION pos_guard_cash_entry();

-- Insert-only tables: no UPDATE, DELETE or TRUNCATE (schema owner included).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pos_payment', 'pos_cash_entry', 'pos_customer_ledger', 'pos_credit_collection'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation()', t || '_immutable', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation()', t || '_no_truncate', t);
  END LOOP;
END $$;

-- 10. Orders: paid_at (set once, when its bill is written; POS-5 void will
-- add the way back). The POS-2 order guard is re-created with every rule
-- unchanged, plus: an order starts unpaid; a paid order stays paid and gets
-- no more items (R-49, PKQ-27); a Done order may still be paid (only paid_at
-- changes).
ALTER TABLE pos_order ADD COLUMN paid_at timestamptz;
CREATE INDEX pos_order_unpaid_idx ON pos_order (branch_id, created_at, id) WHERE paid_at IS NULL;

CREATE OR REPLACE FUNCTION pos_guard_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.kitchen_status <> 'IN_KITCHEN' OR NEW.last_batch_no <> 1 OR NEW.live_version <> 0 THEN
      RAISE EXCEPTION 'An order starts IN_KITCHEN with its first batch';
    END IF;
    IF NEW.paid_at IS NOT NULL THEN
      RAISE EXCEPTION 'An order starts unpaid; its bill pays it';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pos_business_day WHERE id = NEW.business_day_id AND status = 'OPEN') THEN
      RAISE EXCEPTION 'An order needs an OPEN business day';
    END IF;
    NEW.last_batch_tx := pg_current_xact_id();
    NEW.created_at := clock_timestamp();
    NEW.updated_at := NEW.created_at;
    RETURN NEW;
  END IF;
  IF NEW.live_version IS DISTINCT FROM OLD.live_version THEN
    IF NEW.live_version <= OLD.live_version THEN
      RAISE EXCEPTION 'live_version only grows';
    END IF;
    IF (to_jsonb(NEW) - 'live_version') IS DISTINCT FROM (to_jsonb(OLD) - 'live_version') THEN
      RAISE EXCEPTION 'A live_version bump changes nothing else';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.order_number IS DISTINCT FROM OLD.order_number OR NEW.business_day_id IS DISTINCT FROM OLD.business_day_id
     OR NEW.token_no IS DISTINCT FROM OLD.token_no OR NEW.order_type IS DISTINCT FROM OLD.order_type
     OR NEW.pos_table_id IS DISTINCT FROM OLD.pos_table_id OR NEW.customer_name IS DISTINCT FROM OLD.customer_name
     OR NEW.customer_phone IS DISTINCT FROM OLD.customer_phone OR NEW.delivery_address IS DISTINCT FROM OLD.delivery_address
     OR NEW.pos_counter_id IS DISTINCT FROM OLD.pos_counter_id OR NEW.taken_by IS DISTINCT FROM OLD.taken_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'An order keeps its number, day, token, type, table, customer, counter and taker';
  END IF;
  -- POS-3: payment (R-49, PKQ-27).
  IF OLD.paid_at IS NOT NULL THEN
    IF NEW.paid_at IS DISTINCT FROM OLD.paid_at THEN
      RAISE EXCEPTION 'A paid order stays paid';
    END IF;
    IF NEW.last_batch_no <> OLD.last_batch_no OR NEW.items_total <> OLD.items_total THEN
      RAISE EXCEPTION 'Nothing is added to a paid order; take a new order (R-49)';
    END IF;
  ELSIF NEW.paid_at IS NOT NULL THEN
    NEW.paid_at := clock_timestamp();
    IF OLD.kitchen_status = 'DONE' THEN
      IF (to_jsonb(NEW) - ARRAY['paid_at', 'updated_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['paid_at', 'updated_at']) THEN
        RAISE EXCEPTION 'Paying a Done order changes nothing else';
      END IF;
      NEW.updated_at := clock_timestamp();
      RETURN NEW;
    END IF;
  END IF;
  IF OLD.kitchen_status = 'DONE' THEN
    RAISE EXCEPTION 'A Done order cannot change';
  END IF;
  IF NEW.last_batch_no = OLD.last_batch_no + 1 THEN
    IF NEW.items_total < OLD.items_total THEN
      RAISE EXCEPTION 'Adding a batch never lowers the order total';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'No items are added while a credit approval of the order is pending';
    END IF;
    NEW.last_batch_tx := pg_current_xact_id();
  ELSIF NEW.last_batch_no <> OLD.last_batch_no OR NEW.items_total <> OLD.items_total
        OR NEW.last_batch_tx IS DISTINCT FROM OLD.last_batch_tx THEN
    RAISE EXCEPTION 'The order total changes only with a new batch, and batches are numbered one by one';
  END IF;
  IF NEW.kitchen_status <> OLD.kitchen_status AND NOT (
       (OLD.kitchen_status = 'IN_KITCHEN' AND NEW.kitchen_status IN ('READY', 'DONE'))
    OR (OLD.kitchen_status = 'READY' AND NEW.kitchen_status IN ('IN_KITCHEN', 'DONE'))) THEN
    RAISE EXCEPTION 'Order kitchen status % cannot become %', OLD.kitchen_status, NEW.kitchen_status;
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;

-- 11. Checked at COMMIT (deferred), so a whole payment can be written in any
-- order inside one transaction:
--   bill: Σ parts = total (no part only for a total of 0); its order is paid
--         and still has the bill's subtotal; each CASH part has its SALE
--         entry, each CREDIT part its ledger CHARGE;
--   order: paid_at set <=> it has a bill;
--   shift: it has its FLOAT entry.
CREATE FUNCTION pos_check_bill_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parts_total numeric(14,2);
  parts integer;
BEGIN
  SELECT COALESCE(sum(amount), 0), count(*) INTO parts_total, parts FROM pos_payment WHERE bill_id = NEW.id;
  IF parts_total <> NEW.total OR (parts = 0 AND NEW.total <> 0) THEN
    RAISE EXCEPTION 'Bill %: the payment parts (%) must equal the total (%)', NEW.bill_number, parts_total, NEW.total;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pos_order o WHERE o.id = NEW.order_id AND o.paid_at IS NOT NULL AND o.items_total = NEW.subtotal) THEN
    RAISE EXCEPTION 'Bill %: its order must be paid and keep the bill''s subtotal', NEW.bill_number;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_payment p WHERE p.bill_id = NEW.id AND p.method_kind = 'CASH'
             AND NOT EXISTS (SELECT 1 FROM pos_cash_entry e WHERE e.payment_id = p.id)) THEN
    RAISE EXCEPTION 'Bill %: a cash part has no SALE entry in the cashier''s account', NEW.bill_number;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_payment p WHERE p.bill_id = NEW.id AND p.method_kind = 'CREDIT'
             AND NOT EXISTS (SELECT 1 FROM pos_customer_ledger l WHERE l.payment_id = p.id)) THEN
    RAISE EXCEPTION 'Bill %: a credit part has no charge in the customer''s ledger', NEW.bill_number;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_credit_request r WHERE r.order_id = NEW.order_id AND r.status = 'PENDING') THEN
    RAISE EXCEPTION 'Bill %: its order still has a pending credit request (approve it or cancel it in the same transaction)', NEW.bill_number;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_bill_state AFTER INSERT ON pos_bill
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_bill_state();

CREATE FUNCTION pos_check_order_paid() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.paid_at IS NOT NULL) <> EXISTS (SELECT 1 FROM pos_bill b WHERE b.order_id = NEW.id) THEN
    RAISE EXCEPTION 'Order % is paid exactly when it has a bill', NEW.order_number;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_order_paid_state AFTER UPDATE OF paid_at ON pos_order
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_order_paid();

CREATE FUNCTION pos_check_shift_float() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pos_cash_entry e WHERE e.shift_id = NEW.id AND e.kind = 'FLOAT') THEN
    RAISE EXCEPTION 'A shift opens with its FLOAT entry in the cash account';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_shift_float AFTER INSERT ON pos_shift
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_shift_float();

CREATE FUNCTION pos_check_doc_counter_used() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  used boolean;
BEGIN
  IF NEW.doc_kind = 'BILL' THEN
    used := EXISTS (SELECT 1 FROM pos_bill WHERE branch_id = NEW.branch_id AND bill_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'CREDIT_REQUEST' THEN
    used := EXISTS (SELECT 1 FROM pos_credit_request WHERE branch_id = NEW.branch_id AND request_number = NEW.last_number);
  ELSE
    used := EXISTS (SELECT 1 FROM pos_credit_collection WHERE branch_id = NEW.branch_id AND collection_number = NEW.last_number);
  END IF;
  IF NOT used THEN
    RAISE EXCEPTION '% number % was drawn but no document has it', NEW.doc_kind, NEW.last_number;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_doc_counter_used AFTER INSERT OR UPDATE ON pos_doc_counter
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_doc_counter_used();

CREATE FUNCTION pos_check_collection_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pos_customer_ledger l WHERE l.collection_id = NEW.id) THEN
    RAISE EXCEPTION 'Collection %: no COLLECTION row in the customer''s ledger', NEW.collection_number;
  END IF;
  IF NEW.method_kind = 'CASH' AND NOT EXISTS (SELECT 1 FROM pos_cash_entry e WHERE e.collection_id = NEW.id) THEN
    RAISE EXCEPTION 'Collection %: cash not in the cashier''s account', NEW.collection_number;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_credit_collection_state AFTER INSERT ON pos_credit_collection
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_collection_state();

-- 12. Business day: the POS-2 guard re-created with every rule unchanged,
-- plus (R-75, contract 10): a day is not closed while a shift of it is OPEN or
-- an order of it is unpaid.
CREATE OR REPLACE FUNCTION pos_guard_business_day() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' OR NEW.last_token <> 0 THEN
      RAISE EXCEPTION 'A business day starts OPEN with no token used';
    END IF;
    NEW.opened_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.business_date IS DISTINCT FROM OLD.business_date OR NEW.opened_by IS DISTINCT FROM OLD.opened_by
     OR NEW.opened_at IS DISTINCT FROM OLD.opened_at THEN
    RAISE EXCEPTION 'A business day keeps its branch, date and opening';
  END IF;
  IF OLD.status = 'CLOSED' THEN
    RAISE EXCEPTION 'A closed business day cannot change';
  END IF;
  IF NEW.status = 'CLOSED' THEN
    IF NEW.last_token <> OLD.last_token THEN
      RAISE EXCEPTION 'Closing a day does not use a token';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_order WHERE business_day_id = NEW.id AND kitchen_status <> 'DONE') THEN
      RAISE EXCEPTION 'A business day with orders that are not Done cannot be closed';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_shift WHERE business_day_id = NEW.id AND status = 'OPEN') THEN
      RAISE EXCEPTION 'A business day with an open shift cannot be closed';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_order WHERE business_day_id = NEW.id AND paid_at IS NULL) THEN
      RAISE EXCEPTION 'A business day with unpaid orders cannot be closed';
    END IF;
    NEW.closed_at := clock_timestamp();
  ELSIF NEW.last_token NOT IN (OLD.last_token, OLD.last_token + 1) THEN
    RAISE EXCEPTION 'The token counter grows by one per order';
  END IF;
  RETURN NEW;
END $$;

-- 13. Retry identities of "pay later" (C.0.5): one per (branch, user, key).
-- Pay & Send uses POS-2's pos_order_request (its hash covers the payment).
-- A paid answer names its bill; a 202 "waiting for approval" answer names
-- its credit request (review MINOR-5): exactly one of the two.
CREATE TABLE pos_payment_request (
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  order_id uuid NOT NULL,
  bill_id uuid,
  credit_request_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (branch_id, actor_id, request_key),
  CONSTRAINT pos_payment_request_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_payment_request_bill FOREIGN KEY (bill_id, branch_id) REFERENCES pos_bill (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_payment_request_credit_request FOREIGN KEY (credit_request_id, branch_id)
    REFERENCES pos_credit_request (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_payment_request_result CHECK (num_nonnulls(bill_id, credit_request_id) = 1)
);
CREATE TRIGGER pos_payment_request_immutable BEFORE UPDATE OR DELETE ON pos_payment_request
FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_payment_request_no_truncate BEFORE TRUNCATE ON pos_payment_request
FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 14. Money audit (append-only, same transaction): shifts, bills, customers
-- (incl. every credit setting change and the opening balance, PKQ-33 / 34),
-- payment methods, credit requests, collections; actor, role, session. Bill settings changes go to POS-2's
-- pos_order_audit (SETTING / UPDATE).
CREATE TABLE pos_money_audit (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  entity_type text NOT NULL CHECK (entity_type IN ('SHIFT', 'BILL', 'CUSTOMER', 'PAYMENT_METHOD', 'CREDIT_REQUEST', 'COLLECTION')),
  entity_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW', 'PAY', 'REPRINT', 'CREATE', 'UPDATE',
    'OPENING_BALANCE', 'REQUEST', 'APPROVE', 'REJECT', 'CANCEL', 'COLLECT')),
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  actor_role text NOT NULL CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER')),
  session_id uuid REFERENCES user_session (id) ON DELETE RESTRICT,
  before_data jsonb,
  after_data jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_money_audit_action CHECK (CASE entity_type
    WHEN 'SHIFT' THEN action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW')
    WHEN 'BILL' THEN action IN ('PAY', 'REPRINT')
    WHEN 'CUSTOMER' THEN action IN ('CREATE', 'UPDATE', 'OPENING_BALANCE')
    WHEN 'CREDIT_REQUEST' THEN action IN ('REQUEST', 'APPROVE', 'REJECT', 'CANCEL')
    WHEN 'COLLECTION' THEN action = 'COLLECT'
    ELSE action IN ('CREATE', 'UPDATE') END)
);
CREATE INDEX pos_money_audit_entity_idx ON pos_money_audit (entity_id, occurred_at);
CREATE INDEX pos_money_audit_branch_idx ON pos_money_audit (branch_id, occurred_at);
CREATE TRIGGER pos_money_audit_stamp BEFORE INSERT ON pos_money_audit FOR EACH ROW EXECUTE FUNCTION pos_stamp_audit();
CREATE TRIGGER pos_money_audit_immutable BEFORE UPDATE OR DELETE ON pos_money_audit FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_money_audit_no_truncate BEFORE TRUNCATE ON pos_money_audit FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 15. Notifications (P1a) for the credit approval (PKQ-32): the entity type
-- POS_CREDIT_REQUEST in the outbox, the notifications and the recorded
-- actions. The P1b lock-screen token table is NOT widened (review M-2): no
-- money decision from a locked phone; Approve opens the request in the app.
ALTER TABLE outbox_event DROP CONSTRAINT outbox_event_entity_type_check;
ALTER TABLE outbox_event ADD CONSTRAINT outbox_event_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST'));
ALTER TABLE notification DROP CONSTRAINT notification_entity_type_check;
ALTER TABLE notification ADD CONSTRAINT notification_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST'));
ALTER TABLE notification_action DROP CONSTRAINT notification_action_entity_type_check;
ALTER TABLE notification_action ADD CONSTRAINT notification_action_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST'));

-- 16. Permissions (contract 4). Manager starts with every new code (ADR-0015);
-- Cashier with own shift, cash in / out, payments incl. credit, reprint,
-- customer.view and credit collection; Store Keeper, Kitchen and Station with none. ON CONFLICT: an
-- Owner's earlier choice stays.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'pos.shift.own'), ('MANAGER', 'pos.cash.inout'), ('MANAGER', 'pos.payment.take'), ('MANAGER', 'pos.payment.credit'),
  ('MANAGER', 'pos.bill.reprint'), ('MANAGER', 'pos.shift.manage'), ('MANAGER', 'pos.bill.setup'),
  ('MANAGER', 'customer.view'), ('MANAGER', 'customer.credit.manage'), ('MANAGER', 'customer.credit.collect'),
  ('MANAGER', 'pos.credit.approve'),
  ('CASHIER', 'pos.shift.own'), ('CASHIER', 'pos.cash.inout'), ('CASHIER', 'pos.payment.take'), ('CASHIER', 'pos.payment.credit'),
  ('CASHIER', 'pos.bill.reprint'), ('CASHIER', 'customer.view'), ('CASHIER', 'customer.credit.collect')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once any POS-3 record exists: a shift, cash
-- entry, bill, bill number, payment, retry identity, customer, ledger entry,
-- money audit row, a paid order, a tax or receipt setting, a payment method
-- added or changed by a user, or a per-user override of a POS-3 code.
-- Otherwise it removes the POS-3 objects and seeds and restores the POS-2
-- order and business-day guards exactly.
LOCK TABLE pos_setting, pos_order, pos_payment_method, pos_shift, pos_bill, pos_customer, pos_credit_request, pos_credit_collection,
  outbox_event, notification, notification_action, user_permission_override IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_shift) OR EXISTS (SELECT 1 FROM pos_cash_entry) OR EXISTS (SELECT 1 FROM pos_bill)
     OR EXISTS (SELECT 1 FROM pos_doc_counter) OR EXISTS (SELECT 1 FROM pos_payment) OR EXISTS (SELECT 1 FROM pos_payment_request)
     OR EXISTS (SELECT 1 FROM pos_credit_request) OR EXISTS (SELECT 1 FROM pos_credit_collection)
     OR EXISTS (SELECT 1 FROM pos_order WHERE paid_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of POS-3 refused: shifts, bills or payments exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_customer) OR EXISTS (SELECT 1 FROM pos_customer_ledger) THEN
    RAISE EXCEPTION 'Rollback of POS-3 refused: customers exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_money_audit) THEN
    RAISE EXCEPTION 'Rollback of POS-3 refused: the money audit has rows';
  END IF;
  IF EXISTS (SELECT 1 FROM outbox_event WHERE entity_type = 'POS_CREDIT_REQUEST')
     OR EXISTS (SELECT 1 FROM notification WHERE entity_type = 'POS_CREDIT_REQUEST')
     OR EXISTS (SELECT 1 FROM notification_action WHERE entity_type = 'POS_CREDIT_REQUEST') THEN
    RAISE EXCEPTION 'Rollback of POS-3 refused: credit approval notifications exist';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_setting WHERE tax_mode IS NOT NULL OR receipt_header IS NOT NULL OR receipt_footer IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_payment_method WHERE created_by IS NOT NULL OR updated_by IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of POS-3 refused: bill settings or payment methods were set by a user';
  END IF;
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('pos.shift.own', 'pos.cash.inout', 'pos.payment.take',
       'pos.payment.credit', 'pos.bill.reprint', 'pos.shift.manage', 'pos.bill.setup', 'customer.view', 'customer.credit.manage',
       'customer.credit.collect', 'pos.credit.approve')) THEN
    RAISE EXCEPTION 'Rollback of POS-3 refused: per-user overrides of POS-3 permissions exist; an Owner must remove them first';
  END IF;
END $$;

DELETE FROM role_permission WHERE permission_code IN ('pos.shift.own', 'pos.cash.inout', 'pos.payment.take', 'pos.payment.credit',
  'pos.bill.reprint', 'pos.shift.manage', 'pos.bill.setup', 'customer.view', 'customer.credit.manage', 'customer.credit.collect',
  'pos.credit.approve');

ALTER TABLE notification_action DROP CONSTRAINT notification_action_entity_type_check;
ALTER TABLE notification_action ADD CONSTRAINT notification_action_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION'));
ALTER TABLE notification DROP CONSTRAINT notification_entity_type_check;
ALTER TABLE notification ADD CONSTRAINT notification_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION'));
ALTER TABLE outbox_event DROP CONSTRAINT outbox_event_entity_type_check;
ALTER TABLE outbox_event ADD CONSTRAINT outbox_event_entity_type_check
  CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION'));

CREATE OR REPLACE FUNCTION pos_guard_business_day() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' OR NEW.last_token <> 0 THEN
      RAISE EXCEPTION 'A business day starts OPEN with no token used';
    END IF;
    NEW.opened_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.business_date IS DISTINCT FROM OLD.business_date OR NEW.opened_by IS DISTINCT FROM OLD.opened_by
     OR NEW.opened_at IS DISTINCT FROM OLD.opened_at THEN
    RAISE EXCEPTION 'A business day keeps its branch, date and opening';
  END IF;
  IF OLD.status = 'CLOSED' THEN
    RAISE EXCEPTION 'A closed business day cannot change';
  END IF;
  IF NEW.status = 'CLOSED' THEN
    IF NEW.last_token <> OLD.last_token THEN
      RAISE EXCEPTION 'Closing a day does not use a token';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_order WHERE business_day_id = NEW.id AND kitchen_status <> 'DONE') THEN
      RAISE EXCEPTION 'A business day with orders that are not Done cannot be closed';
    END IF;
    NEW.closed_at := clock_timestamp();
  ELSIF NEW.last_token NOT IN (OLD.last_token, OLD.last_token + 1) THEN
    RAISE EXCEPTION 'The token counter grows by one per order';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION pos_guard_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.kitchen_status <> 'IN_KITCHEN' OR NEW.last_batch_no <> 1 OR NEW.live_version <> 0 THEN
      RAISE EXCEPTION 'An order starts IN_KITCHEN with its first batch';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pos_business_day WHERE id = NEW.business_day_id AND status = 'OPEN') THEN
      RAISE EXCEPTION 'An order needs an OPEN business day';
    END IF;
    NEW.last_batch_tx := pg_current_xact_id();
    NEW.created_at := clock_timestamp();
    NEW.updated_at := NEW.created_at;
    RETURN NEW;
  END IF;
  IF NEW.live_version IS DISTINCT FROM OLD.live_version THEN
    IF NEW.live_version <= OLD.live_version THEN
      RAISE EXCEPTION 'live_version only grows';
    END IF;
    IF (to_jsonb(NEW) - 'live_version') IS DISTINCT FROM (to_jsonb(OLD) - 'live_version') THEN
      RAISE EXCEPTION 'A live_version bump changes nothing else';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.order_number IS DISTINCT FROM OLD.order_number OR NEW.business_day_id IS DISTINCT FROM OLD.business_day_id
     OR NEW.token_no IS DISTINCT FROM OLD.token_no OR NEW.order_type IS DISTINCT FROM OLD.order_type
     OR NEW.pos_table_id IS DISTINCT FROM OLD.pos_table_id OR NEW.customer_name IS DISTINCT FROM OLD.customer_name
     OR NEW.customer_phone IS DISTINCT FROM OLD.customer_phone OR NEW.delivery_address IS DISTINCT FROM OLD.delivery_address
     OR NEW.pos_counter_id IS DISTINCT FROM OLD.pos_counter_id OR NEW.taken_by IS DISTINCT FROM OLD.taken_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'An order keeps its number, day, token, type, table, customer, counter and taker';
  END IF;
  IF OLD.kitchen_status = 'DONE' THEN
    RAISE EXCEPTION 'A Done order cannot change';
  END IF;
  IF NEW.last_batch_no = OLD.last_batch_no + 1 THEN
    IF NEW.items_total < OLD.items_total THEN
      RAISE EXCEPTION 'Adding a batch never lowers the order total';
    END IF;
    NEW.last_batch_tx := pg_current_xact_id();
  ELSIF NEW.last_batch_no <> OLD.last_batch_no OR NEW.items_total <> OLD.items_total
        OR NEW.last_batch_tx IS DISTINCT FROM OLD.last_batch_tx THEN
    RAISE EXCEPTION 'The order total changes only with a new batch, and batches are numbered one by one';
  END IF;
  IF NEW.kitchen_status <> OLD.kitchen_status AND NOT (
       (OLD.kitchen_status = 'IN_KITCHEN' AND NEW.kitchen_status IN ('READY', 'DONE'))
    OR (OLD.kitchen_status = 'READY' AND NEW.kitchen_status IN ('IN_KITCHEN', 'DONE'))) THEN
    RAISE EXCEPTION 'Order kitchen status % cannot become %', OLD.kitchen_status, NEW.kitchen_status;
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;

DROP TABLE pos_money_audit;
DROP TABLE pos_payment_request;
DROP TRIGGER pos_order_paid_state ON pos_order;
DROP FUNCTION pos_check_order_paid();
DROP INDEX pos_order_unpaid_idx;
ALTER TABLE pos_order DROP COLUMN paid_at;
DROP TABLE pos_customer_ledger;
DROP TABLE pos_cash_entry;
DROP TABLE pos_credit_collection;
DROP TABLE pos_credit_request;
DROP TABLE pos_payment;
DROP TABLE pos_bill;
DROP TABLE pos_doc_counter;
DROP TABLE pos_shift;
DROP TABLE pos_customer;
DROP TABLE pos_payment_method;
DROP FUNCTION pos_check_collection_state();
DROP FUNCTION pos_check_doc_counter_used();
DROP FUNCTION pos_guard_credit_collection();
DROP FUNCTION pos_guard_credit_request();
DROP FUNCTION pos_check_shift_float();
DROP FUNCTION pos_check_bill_state();
DROP FUNCTION pos_guard_cash_entry();
DROP FUNCTION pos_guard_payment();
DROP FUNCTION pos_guard_bill();
DROP FUNCTION pos_guard_customer_ledger();
DROP FUNCTION pos_guard_doc_counter();
DROP FUNCTION pos_guard_shift();
DROP FUNCTION pos_guard_money_master();
DROP FUNCTION pos_phone_key(text);
ALTER TABLE pos_setting DROP CONSTRAINT pos_setting_tax;
ALTER TABLE pos_setting DROP COLUMN receipt_footer, DROP COLUMN receipt_header, DROP COLUMN tax_label, DROP COLUMN tax_rate, DROP COLUMN tax_mode;
DROP FUNCTION pos_bill_tax(numeric, text, numeric);
