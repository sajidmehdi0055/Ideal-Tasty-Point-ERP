-- Up Migration
-- Mahir parity slice 4.2, purchase bill (discount, tax, other charges, payment at receiving, bill files);
-- docs/engineering/mahir-4.2-purchase-bill-contract.md 4. Owner answer PKQ-118 (discount and other charges go into
-- the item cost, tax is kept apart). Additive only: no existing row changes; receipts saved before this migration
-- get no bill. Every receipt inserted after it carries one bill, written in the same transaction (deferred checks).

-- 1. Document numbers of the Inventory module (GR no per branch: 1, 2, 3 … without a gap). Same guard as POS's
--    pos_doc_counter; Inventory keeps its own table (module boundary).
CREATE TABLE inventory_doc_counter (
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  doc_kind text NOT NULL CHECK (doc_kind IN ('PURCHASE_BILL')),
  last_number bigint NOT NULL CHECK (last_number > 0),
  PRIMARY KEY (branch_id, doc_kind)
);
CREATE FUNCTION inventory_guard_doc_counter() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE TRIGGER inventory_doc_counter_guard BEFORE INSERT OR UPDATE ON inventory_doc_counter
FOR EACH ROW EXECUTE FUNCTION inventory_guard_doc_counter();
CREATE TRIGGER inventory_doc_counter_no_delete BEFORE DELETE ON inventory_doc_counter
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER inventory_doc_counter_no_truncate BEFORE TRUNCATE ON inventory_doc_counter
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 2. The bill of one goods receipt (immutable). Amounts in rupees; items_amount keeps the 6 decimals of the
--    line amounts (round(pack_quantity × rate, 6)); every other amount is rounded to paisa (D-2).
CREATE TABLE purchase_bill (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  goods_receipt_id uuid NOT NULL UNIQUE REFERENCES goods_receipt (id) ON DELETE RESTRICT,
  supplier_id uuid NOT NULL REFERENCES supplier_master (id) ON DELETE RESTRICT,
  receipt_date date NOT NULL,
  bill_number bigint NOT NULL CHECK (bill_number > 0),
  items_amount numeric(18,6) NOT NULL CHECK (items_amount > 0),
  discount_type text NOT NULL CHECK (discount_type IN ('AMOUNT', 'PERCENT')),
  discount_value numeric(18,2) NOT NULL CHECK (discount_value >= 0),
  discount_amount numeric(18,2) NOT NULL CHECK (discount_amount >= 0),
  tax_amount numeric(18,2) NOT NULL CHECK (tax_amount >= 0),
  other_charges numeric(18,2) NOT NULL CHECK (other_charges >= 0),
  bill_total numeric(18,2) NOT NULL CHECK (bill_total > 0),
  amount_paid numeric(18,2) NOT NULL,
  payment_method text CHECK (payment_method IN ('CASH', 'BANK', 'CHEQUE', 'CARD')),
  balance numeric(18,2) GENERATED ALWAYS AS (bill_total - amount_paid) STORED,
  payment_status text GENERATED ALWAYS AS (
    CASE WHEN amount_paid = 0 THEN 'UNPAID' WHEN amount_paid = bill_total THEN 'PAID' ELSE 'PARTLY' END) STORED,
  created_by text NOT NULL CHECK (length(btrim(created_by)) > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT purchase_bill_number_unique UNIQUE (branch_id, bill_number),
  CONSTRAINT purchase_bill_paid_within_total CHECK (amount_paid >= 0 AND amount_paid <= bill_total),
  CONSTRAINT purchase_bill_method_with_payment CHECK ((amount_paid = 0) = (payment_method IS NULL)),
  CONSTRAINT purchase_bill_percent_max CHECK (discount_type <> 'PERCENT' OR discount_value <= 100),
  CONSTRAINT purchase_bill_amount_discount CHECK (discount_type <> 'AMOUNT' OR discount_value = discount_amount),
  CONSTRAINT purchase_bill_discount_below_items CHECK (discount_amount < items_amount),
  CONSTRAINT purchase_bill_total CHECK (bill_total = round(items_amount - discount_amount + tax_amount + other_charges, 2))
);
CREATE INDEX purchase_bill_list_idx ON purchase_bill (branch_id, receipt_date DESC, created_at DESC, id DESC);
CREATE INDEX purchase_bill_supplier_idx ON purchase_bill (branch_id, supplier_id, receipt_date DESC);
CREATE INDEX purchase_bill_open_idx ON purchase_bill (branch_id, supplier_id) WHERE balance > 0;

-- The bill's branch, supplier and date are the receipt's (the branch of its location).
CREATE FUNCTION inventory_guard_purchase_bill() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE receipt record;
BEGIN
  SELECT gr.supplier_id, gr.receipt_date, sl.branch_id INTO receipt
  FROM goods_receipt gr JOIN stock_location sl ON sl.id = gr.location_id WHERE gr.id = NEW.goods_receipt_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase bill: goods receipt % not found', NEW.goods_receipt_id;
  END IF;
  IF NEW.branch_id IS DISTINCT FROM receipt.branch_id THEN
    RAISE EXCEPTION 'Purchase bill: the branch must be the branch of the receipt''s location';
  END IF;
  IF NEW.supplier_id IS DISTINCT FROM receipt.supplier_id OR NEW.receipt_date IS DISTINCT FROM receipt.receipt_date THEN
    RAISE EXCEPTION 'Purchase bill: supplier and date must be the receipt''s';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_bill_guard BEFORE INSERT ON purchase_bill FOR EACH ROW EXECUTE FUNCTION inventory_guard_purchase_bill();
CREATE TRIGGER purchase_bill_immutable BEFORE UPDATE OR DELETE ON purchase_bill
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER purchase_bill_no_truncate BEFORE TRUNCATE ON purchase_bill
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 3. The bill's share per receipt line (immutable). Landed amount = line amount − discount share + charges share;
--    the tax share is kept on the line but is not part of the cost (PKQ-118).
CREATE TABLE purchase_bill_line (
  goods_receipt_line_id uuid PRIMARY KEY REFERENCES goods_receipt_line (id) ON DELETE RESTRICT,
  purchase_bill_id uuid NOT NULL REFERENCES purchase_bill (id) ON DELETE RESTRICT,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  line_amount numeric(18,6) NOT NULL CHECK (line_amount > 0),
  discount_share numeric(18,2) NOT NULL CHECK (discount_share >= 0),
  tax_share numeric(18,2) NOT NULL CHECK (tax_share >= 0),
  charges_share numeric(18,2) NOT NULL CHECK (charges_share >= 0),
  landed_amount numeric(18,6) NOT NULL,
  CONSTRAINT purchase_bill_line_landed CHECK (landed_amount > 0 AND landed_amount = line_amount - discount_share + charges_share)
);
CREATE INDEX purchase_bill_line_bill_idx ON purchase_bill_line (purchase_bill_id);

-- The line belongs to the bill's receipt and branch.
CREATE FUNCTION inventory_guard_purchase_bill_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM purchase_bill b JOIN goods_receipt_line l ON l.goods_receipt_id = b.goods_receipt_id
                 WHERE b.id = NEW.purchase_bill_id AND l.id = NEW.goods_receipt_line_id AND b.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'Purchase bill line: the receipt line must belong to the bill''s receipt and branch';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_bill_line_guard BEFORE INSERT ON purchase_bill_line
FOR EACH ROW EXECUTE FUNCTION inventory_guard_purchase_bill_line();
CREATE TRIGGER purchase_bill_line_immutable BEFORE UPDATE OR DELETE ON purchase_bill_line
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER purchase_bill_line_no_truncate BEFORE TRUNCATE ON purchase_bill_line
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 4. Deferred checks (at commit). Only rows inserted after this migration fire them.
-- 4a. Every new receipt carries a bill.
CREATE FUNCTION inventory_check_receipt_has_bill() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM purchase_bill b WHERE b.goods_receipt_id = NEW.id) THEN
    RAISE EXCEPTION 'Goods receipt % has no purchase bill', NEW.id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER goods_receipt_has_bill AFTER INSERT ON goods_receipt
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_receipt_has_bill();

-- 4b. A bill has one line per receipt line, the line amount of each receipt line, and its sums.
CREATE FUNCTION inventory_check_purchase_bill_lines() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE bad integer; sums record;
BEGIN
  SELECT count(*) INTO bad FROM goods_receipt_line l
  LEFT JOIN purchase_bill_line bl ON bl.goods_receipt_line_id = l.id AND bl.purchase_bill_id = NEW.id
  WHERE l.goods_receipt_id = NEW.goods_receipt_id
    AND (bl.goods_receipt_line_id IS NULL OR bl.line_amount <> round(l.pack_quantity * l.rate, 6));
  IF bad > 0 THEN
    RAISE EXCEPTION 'Purchase bill %: every receipt line needs one bill line with its amount (pack quantity × rate)', NEW.bill_number;
  END IF;
  SELECT count(*) AS n, COALESCE(sum(line_amount), 0) AS items, COALESCE(sum(discount_share), 0) AS discount,
         COALESCE(sum(tax_share), 0) AS tax, COALESCE(sum(charges_share), 0) AS charges
  INTO sums FROM purchase_bill_line WHERE purchase_bill_id = NEW.id;
  IF sums.n <> (SELECT count(*) FROM goods_receipt_line WHERE goods_receipt_id = NEW.goods_receipt_id)
     OR sums.items <> NEW.items_amount OR sums.discount <> NEW.discount_amount OR sums.tax <> NEW.tax_amount
     OR sums.charges <> NEW.other_charges THEN
    RAISE EXCEPTION 'Purchase bill %: the lines do not add up to the bill', NEW.bill_number;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER purchase_bill_lines_complete AFTER INSERT ON purchase_bill
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_purchase_bill_lines();

-- 4c. A receipt line added to a receipt that has a bill needs its bill line.
CREATE FUNCTION inventory_check_receipt_line_billed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM purchase_bill b WHERE b.goods_receipt_id = NEW.goods_receipt_id)
     AND NOT EXISTS (SELECT 1 FROM purchase_bill_line bl WHERE bl.goods_receipt_line_id = NEW.id) THEN
    RAISE EXCEPTION 'Goods receipt line % has no purchase bill line', NEW.id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER goods_receipt_line_billed AFTER INSERT ON goods_receipt_line
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_receipt_line_billed();

-- 5. Bill files (insert-only): photos and PDFs of the supplier's bill, 0 … 5 per bill, kept in one server folder
--    (BILL_FILES_DIR) as `<YYYY>/<MM>/<file id>.<ext>`; never changed or deleted.
CREATE TABLE purchase_bill_file (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  purchase_bill_id uuid NOT NULL REFERENCES purchase_bill (id) ON DELETE RESTRICT,
  media_type text NOT NULL CHECK (media_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  original_size_bytes integer NOT NULL CHECK (original_size_bytes BETWEEN 1 AND 5242880),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_path text NOT NULL UNIQUE
    CHECK (storage_path ~ '^[0-9]{4}/[0-9]{2}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|pdf)$'),
  uploaded_by text NOT NULL CHECK (length(btrim(uploaded_by)) > 0),
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT purchase_bill_file_not_larger CHECK (size_bytes <= original_size_bytes),
  CONSTRAINT purchase_bill_file_path_is_id CHECK (storage_path LIKE '%/' || id::text || '.%'),
  CONSTRAINT purchase_bill_file_extension_is_type CHECK ((media_type, substring(storage_path FROM '\.([a-z]+)$'))
    IN (('image/jpeg', 'jpg'), ('image/png', 'png'), ('image/webp', 'webp'), ('application/pdf', 'pdf'))),
  CONSTRAINT purchase_bill_file_request_unique UNIQUE (branch_id, uploaded_by, request_key)
);
CREATE INDEX purchase_bill_file_bill_idx ON purchase_bill_file (purchase_bill_id, created_at);

-- At most 5 files per bill; the file's branch is the bill's. A transaction lock per bill (the runtime role may not
-- lock the immutable bill row FOR UPDATE) makes the count exact under parallel uploads; READ COMMITTED so the
-- count sees what the previous holder committed.
CREATE FUNCTION inventory_guard_purchase_bill_file() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE files integer;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Bill files are added only in READ COMMITTED transactions (now %)', current_setting('transaction_isolation');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('purchase_bill_file:' || NEW.purchase_bill_id::text, 0));
  IF NOT EXISTS (SELECT 1 FROM purchase_bill b WHERE b.id = NEW.purchase_bill_id AND b.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'Bill file: the branch must be the bill''s';
  END IF;
  SELECT count(*) INTO files FROM purchase_bill_file WHERE purchase_bill_id = NEW.purchase_bill_id;
  IF files >= 5 THEN
    RAISE EXCEPTION 'Bill file: a bill has at most 5 files' USING ERRCODE = 'check_violation', CONSTRAINT = 'purchase_bill_file_limit';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_bill_file_guard BEFORE INSERT ON purchase_bill_file
FOR EACH ROW EXECUTE FUNCTION inventory_guard_purchase_bill_file();
CREATE TRIGGER purchase_bill_file_immutable BEFORE UPDATE OR DELETE ON purchase_bill_file
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER purchase_bill_file_no_truncate BEFORE TRUNCATE ON purchase_bill_file
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- Down Migration
-- Refuses (and changes nothing) once any slice 4.2 data exists: a bill (receipts would lose their bill money) or a
-- used document counter. Otherwise it drops the 4.2 objects. Files on disk are never touched by a migration.
LOCK TABLE inventory_doc_counter, purchase_bill, purchase_bill_line, purchase_bill_file IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM purchase_bill) THEN
    RAISE EXCEPTION 'Rollback of slice 4.2 refused: purchase bills exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM inventory_doc_counter) THEN
    RAISE EXCEPTION 'Rollback of slice 4.2 refused: GR numbers were given out';
  END IF;
END $$;

DROP TRIGGER goods_receipt_line_billed ON goods_receipt_line;
DROP FUNCTION inventory_check_receipt_line_billed();
DROP TRIGGER goods_receipt_has_bill ON goods_receipt;
DROP FUNCTION inventory_check_receipt_has_bill();
DROP TABLE purchase_bill_file;
DROP FUNCTION inventory_guard_purchase_bill_file();
DROP TABLE purchase_bill_line;
DROP FUNCTION inventory_guard_purchase_bill_line();
DROP TABLE purchase_bill;
DROP FUNCTION inventory_check_purchase_bill_lines();
DROP FUNCTION inventory_guard_purchase_bill();
DROP TABLE inventory_doc_counter;
DROP FUNCTION inventory_guard_doc_counter();
