-- Up Migration
-- Mahir parity slice 10.4b, entries from purchase and stock (docs/engineering/mahir-10.4-purchase-stock-entries-contract.md 3 to 5; owner answers
-- PKQ-192, 255 food cost from the month-end count, 256 purchase tax claimed back as a setting, 257 / 258 the account of every part, 261 only the Owner
-- closes a month with uncounted places, 262). Additive: two tables, read functions owned by Inventory, the posting and month functions of Accounts, and one
-- system account ("Kharid ka tax, wapas lena hai") added to every chart that exists. No row of POS or Inventory is written and no other row is changed.
-- Added after the security review of 10.4a: amounts refuse NaN (10), the guards of stock get a fixed search_path (11).
-- Re-created with the parts marked 10.4b: acc_guard_month and acc_write_audit (from 202612310750), inventory_accounts_stock_read (from
-- 202612310720); the down migration puts them back.

-- 1. The second tax account (PKQ-256): an asset, also written by hand when the tax is really claimed back. PURCHASE_TAX stays the expense.
ALTER TABLE acc_account DROP CONSTRAINT acc_account_system_key_check, ADD CONSTRAINT acc_account_system_key_check CHECK (system_key IN ('COUNTER_CASH', 'OFFICE_CASH',
  'CARD_CLEARING', 'RIDER_CASH', 'CUSTOMERS', 'RIDER_DEBT', 'STOCK', 'CASH_TO_SORT', 'BANK_TO_SORT', 'SUPPLIERS', 'SALES_TAX', 'OWNER_CAPITAL', 'OWNER_DRAWINGS', 'PAST_PROFIT',
  'SALES', 'DELIVERY_INCOME', 'DISCOUNT', 'REFUND', 'FOOD_USED', 'WASTAGE', 'PURCHASE_TAX', 'CASH_DIFFERENCE', 'PURCHASE_TAX_CLAIM'));
-- A chart that exists gets it now, in the name of an Owner of the branch (the audit row says so); code 1320, or the next free one. A new chart gets it from POST /setup.
DO $$ DECLARE b record; v_owner uuid; v_code text; v_name text := 'Kharid ka tax, wapas lena hai';
BEGIN
  FOR b IN SELECT a.branch_id FROM acc_account a WHERE a.system_key = 'STOCK' ORDER BY a.branch_id LOOP
    SELECT u.id INTO v_owner FROM app_user u WHERE u.branch_id = b.branch_id AND u.role = 'OWNER' AND u.active ORDER BY u.created_at, u.id LIMIT 1;
    IF v_owner IS NULL THEN
      RAISE EXCEPTION 'Slice 10.4b: branch % has a chart of accounts but no active Owner; switch one on and run the migration again', b.branch_id;
    END IF;
    SELECT min(c.n)::text INTO v_code FROM generate_series(1320, 9999) AS c(n) WHERE NOT EXISTS (SELECT 1 FROM acc_account a WHERE a.branch_id = b.branch_id AND a.code = c.n::text);
    INSERT INTO acc_account (id, branch_id, code, name, account_group, system_key, hand_allowed, created_by, updated_by)
    VALUES (gen_random_uuid(), b.branch_id, v_code, CASE WHEN EXISTS (SELECT 1 FROM acc_account a WHERE a.branch_id = b.branch_id AND lower(a.name) = lower(v_name)) THEN v_name || ' (software)' ELSE v_name END,
            'ASSET', 'PURCHASE_TAX_CLAIM', true, v_owner, v_owner);
  END LOOP;
END $$;

-- 2. "Purchase tax is claimed back": versions, the newest is in force, none = yes. A bill follows the version in force when it was written.
CREATE TABLE acc_purchase_tax_setting (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  claimed_back boolean NOT NULL,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX acc_purchase_tax_setting_idx ON acc_purchase_tax_setting (branch_id, created_at DESC);

CREATE FUNCTION acc_purchase_tax_claimed(p_branch_id text, p_at timestamptz) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT s.claimed_back FROM acc_purchase_tax_setting s WHERE s.branch_id = p_branch_id AND s.created_at <= p_at ORDER BY s.created_at DESC LIMIT 1), true)
$$;

CREATE FUNCTION acc_guard_purchase_tax_setting() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM acc_lock('acc_purchase_tax:' || NEW.branch_id);
  IF acc_actor_role(NEW.created_by, NEW.branch_id) <> 'OWNER' THEN
    RAISE EXCEPTION 'ACC_OWNER_ONLY: only an Owner says whether purchase tax is claimed back';
  END IF;
  NEW.created_at := clock_timestamp();
  IF acc_purchase_tax_claimed(NEW.branch_id, NEW.created_at) = NEW.claimed_back THEN
    RAISE EXCEPTION 'PURCHASE_TAX_UNCHANGED: this is in force already';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER acc_purchase_tax_setting_guard BEFORE INSERT ON acc_purchase_tax_setting FOR EACH ROW EXECUTE FUNCTION acc_guard_purchase_tax_setting();

-- 3. One row for every time a month of the books was locked: its food cost figures as they were, the entry they made (NULL: nothing was
--    left to post), the places the Owner closed without a count (PKQ-261: the month is marked "ginti poori nahi") and the stock without a rate.
CREATE TABLE acc_month_close (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  month_id uuid NOT NULL,
  close_no smallint NOT NULL CHECK (close_no > 0),
  entry_id uuid,
  known_at timestamptz NOT NULL,
  opening_stock numeric(18,2) NOT NULL,
  purchases numeric(18,2) NOT NULL,
  returned numeric(18,2) NOT NULL,
  returned_lost numeric(18,2) NOT NULL,
  wasted numeric(18,2) NOT NULL,
  adjusted numeric(18,2) NOT NULL,
  count_difference numeric(18,2) NOT NULL,
  closing_stock numeric(18,2) NOT NULL,
  food_used numeric(18,2) NOT NULL,
  uncounted jsonb NOT NULL CHECK (jsonb_typeof(uncounted) = 'array'),
  unvalued jsonb NOT NULL CHECK (jsonb_typeof(unvalued) = 'array'),
  closed_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT acc_month_close_no_unique UNIQUE (month_id, close_no),
  CONSTRAINT acc_month_close_entry_unique UNIQUE (entry_id),
  CONSTRAINT acc_month_close_food CHECK (food_used = opening_stock + purchases - returned + returned_lost - wasted - closing_stock),
  CONSTRAINT acc_month_close_month_fk FOREIGN KEY (month_id, branch_id) REFERENCES acc_month (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT acc_month_close_entry_fk FOREIGN KEY (entry_id, branch_id) REFERENCES acc_entry (id, branch_id) ON DELETE RESTRICT
);
DO $$ DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['acc_purchase_tax_setting', 'acc_month_close'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION acc_reject_mutation()', t || '_immutable', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION acc_reject_mutation()', t || '_no_truncate', t);
  END LOOP;
END $$;
-- The closing that locked the month last. Only acc_close_month writes it (no grant), the month guard wants a new one for every lock: a closing locks once. No foreign key: the
-- guard finds the row itself, and two tables that point at each other cannot be restored without switching triggers off.
ALTER TABLE acc_month ADD COLUMN close_id uuid;

-- 4. Inventory read contract (Inventory-owned, SELECT only). Every event of purchase and stock that is not inside the opening entry: dated from
--    p_start on, or written after p_known (its cut-off). An opening version of a supplier: only the time of writing counts (10.2 contract 6).
CREATE FUNCTION inventory_accounts_events_read(p_branch_id text, p_start date, p_known timestamptz)
RETURNS TABLE (kind text, source_id uuid, step text, number text, event_date date, written_at timestamptz) LANGUAGE sql STABLE AS $$
  SELECT 'PURCHASE_BILL', b.id, 'SAVED', 'GR-' || lpad(b.bill_number::text, greatest(6, length(b.bill_number::text)), '0'), b.receipt_date, b.created_at
  FROM purchase_bill b WHERE b.branch_id = p_branch_id AND (b.receipt_date >= p_start OR b.created_at > p_known)
  UNION ALL
  SELECT 'PURCHASE_RETURN', r.id, 'SAVED', 'RT-' || lpad(r.return_number::text, greatest(6, length(r.return_number::text)), '0'), r.return_date, r.created_at
  FROM purchase_return r WHERE r.branch_id = p_branch_id AND (r.return_date >= p_start OR r.created_at > p_known)
  UNION ALL
  SELECT 'SUPPLIER_PART', x.part_id, v.step, CASE x.source WHEN 'PAYMENT' THEN 'SP-' ELSE 'GR-' END || lpad(x.doc_number::text, greatest(6, length(x.doc_number::text)), '0'), v.day, v.at
  FROM supplier_payment_part_state x
  CROSS JOIN LATERAL (VALUES ('COUNTED', x.entry_date, x.counted_at), ('REVERSED', (x.reversed_at AT TIME ZONE 'Asia/Karachi')::date, x.reversed_at)) AS v(step, day, at)
  WHERE x.branch_id = p_branch_id AND v.at IS NOT NULL AND (v.day >= p_start OR v.at > p_known)
  UNION ALL
  SELECT 'SUPPLIER_OPENING', o.id, 'SAVED', NULL, (o.created_at AT TIME ZONE 'Asia/Karachi')::date, o.created_at
  FROM supplier_opening_balance o WHERE o.branch_id = p_branch_id AND o.created_at > p_known
  UNION ALL
  SELECT 'WASTAGE', w.id, 'APPROVED', w.wastage_number, (w.decided_at AT TIME ZONE 'Asia/Karachi')::date, w.decided_at
  FROM wastage_entry w WHERE w.branch_id = p_branch_id AND w.status = 'APPROVED' AND ((w.decided_at AT TIME ZONE 'Asia/Karachi')::date >= p_start OR w.decided_at > p_known)
$$;

-- The figures of one event, by its key, as Inventory stores them (one row; none: no such event). What they mean for the books is decided by Accounts.
--   goods: of a bill = total without tax (discount off, freight in); of a return = what the supplier credits without tax. cost: what left the stock.
--   tax_at: the moment of the bill, for a return the moment of its own bill. note: items wasted without a rate; reference of a payment.
--   event_date and written_at are those of inventory_accounts_events_read for the step; both NULL: the step has not happened.
CREATE FUNCTION inventory_accounts_event_read(p_branch_id text, p_kind text, p_id uuid, p_step text)
RETURNS TABLE (event_date date, written_at timestamptz, number text, supplier_id uuid, supplier_name text, total numeric, goods numeric, tax numeric, cost numeric, tax_at timestamptz, source text, direction text,
  method text, cash_from text, account_method_id uuid, note text) LANGUAGE plpgsql STABLE AS $$
BEGIN
  CASE p_kind
    WHEN 'PURCHASE_BILL' THEN
      RETURN QUERY SELECT b.receipt_date, b.created_at, 'GR-' || lpad(b.bill_number::text, greatest(6, length(b.bill_number::text)), '0'), b.supplier_id, sm.name, b.bill_total::numeric, (b.bill_total - b.tax_amount)::numeric,
        b.tax_amount::numeric, NULL::numeric, b.created_at, NULL::text, NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::text
      FROM purchase_bill b JOIN supplier_master sm ON sm.id = b.supplier_id WHERE b.id = p_id AND b.branch_id = p_branch_id;
    WHEN 'PURCHASE_RETURN' THEN
      RETURN QUERY SELECT r.return_date, r.created_at, 'RT-' || lpad(r.return_number::text, greatest(6, length(r.return_number::text)), '0'), r.supplier_id, sm.name, r.return_value::numeric,
        (r.goods_amount - r.discount_amount)::numeric, r.tax_amount::numeric,
        (SELECT round(sum(l.cost_value), 2) FROM purchase_return_line l WHERE l.purchase_return_id = r.id), b.created_at, NULL::text, NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::text
      FROM purchase_return r JOIN supplier_master sm ON sm.id = r.supplier_id JOIN purchase_bill b ON b.id = r.purchase_bill_id WHERE r.id = p_id AND r.branch_id = p_branch_id;
    WHEN 'SUPPLIER_PART' THEN
      RETURN QUERY SELECT CASE p_step WHEN 'COUNTED' THEN x.entry_date ELSE (x.reversed_at AT TIME ZONE 'Asia/Karachi')::date END, CASE p_step WHEN 'COUNTED' THEN x.counted_at ELSE x.reversed_at END,
        CASE x.source WHEN 'PAYMENT' THEN 'SP-' ELSE 'GR-' END || lpad(x.doc_number::text, greatest(6, length(x.doc_number::text)), '0'), x.supplier_id, sm.name, x.amount::numeric,
        NULL::numeric, NULL::numeric, NULL::numeric, NULL::timestamptz, x.source, x.direction, x.method, x.cash_from, x.account_method_id, x.reference
      FROM supplier_payment_part_state x JOIN supplier_master sm ON sm.id = x.supplier_id WHERE x.part_id = p_id AND x.branch_id = p_branch_id;
    WHEN 'SUPPLIER_OPENING' THEN
      RETURN QUERY SELECT (o.created_at AT TIME ZONE 'Asia/Karachi')::date, o.created_at, NULL::text, o.supplier_id, sm.name, (o.amount - COALESCE((SELECT q.amount FROM supplier_opening_balance q
          WHERE q.branch_id = o.branch_id AND q.supplier_id = o.supplier_id AND q.version_no = o.version_no - 1), 0))::numeric,
        NULL::numeric, NULL::numeric, NULL::numeric, NULL::timestamptz, NULL::text, NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::text
      FROM supplier_opening_balance o JOIN supplier_master sm ON sm.id = o.supplier_id WHERE o.id = p_id AND o.branch_id = p_branch_id;
    WHEN 'WASTAGE' THEN
      RETURN QUERY SELECT (w.decided_at AT TIME ZONE 'Asia/Karachi')::date, w.decided_at, w.wastage_number, NULL::uuid, NULL::text, NULL::numeric, NULL::numeric, NULL::numeric, (SELECT sum(l.cost)::numeric FROM wastage_line l WHERE l.wastage_id = w.id),
        NULL::timestamptz, NULL::text, NULL::text, NULL::text, NULL::text, NULL::uuid,
        (SELECT string_agg(im.item_name, ', ' ORDER BY l.line_no) FROM wastage_line l JOIN item_master im ON im.id = l.item_id WHERE l.wastage_id = w.id AND l.cost IS NULL)
      FROM wastage_entry w WHERE w.id = p_id AND w.branch_id = p_branch_id AND w.status = 'APPROVED';
    ELSE
      RAISE EXCEPTION 'Unknown kind of event: %', p_kind;
  END CASE;
END $$;

-- What a month-end needs besides the value of the stock, for p_from .. p_to (p_to = its last day), written up to p_known:
--   PLACE: a stock place where an item in stock at the end of p_to has no posted count for that day (items), or a count of the month is still open (open_counts).
--     "In stock" as the stock figure itself has it: also goods of that day that were written after midnight.
--   ADJUSTMENT: stock adjustments posted in the month (slice 4.6), COUNT: differences of its posted counts (4.7); amount > 0: goods are gone. Without a rate: not in it.
CREATE FUNCTION inventory_accounts_month_read(p_branch_id text, p_from date, p_to date, p_known timestamptz)
RETURNS TABLE (part text, location_id uuid, location_name text, items integer, open_counts integer, amount numeric) LANGUAGE sql STABLE AS $$
  WITH t AS (SELECT p_from::timestamp AT TIME ZONE 'Asia/Karachi' AS since, (p_to + 1)::timestamp AT TIME ZONE 'Asia/Karachi' AS until),
  counts AS (
    SELECT c.id, c.location_id, c.status, COALESCE(c.business_date, (c.created_at AT TIME ZONE 'Asia/Karachi')::date) AS day
    FROM stock_count c JOIN stock_location l ON l.id = c.location_id WHERE l.branch_id = p_branch_id
  ), held AS (
    SELECT s.location_id, s.item_id FROM inventory_accounts_stock_read(p_branch_id, p_to + 1, p_known) s WHERE s.location_id IS NOT NULL -- NULL: on the way between two places
  ), counted AS (
    SELECT DISTINCT c.location_id, cl.item_id FROM counts c JOIN stock_count_line cl ON cl.stock_count_id = c.id JOIN stock_count_result r ON r.stock_count_line_id = cl.id
    WHERE c.status = 'FINALISED' AND c.day = p_to AND r.created_at <= p_known
  ), missing AS (
    SELECT h.location_id, count(*)::int AS items, 0 AS open_counts FROM held h
    WHERE NOT EXISTS (SELECT 1 FROM counted c WHERE c.location_id = h.location_id AND c.item_id = h.item_id) GROUP BY h.location_id
    UNION ALL
    SELECT c.location_id, 0, count(*)::int FROM counts c WHERE c.status IN ('COUNTING', 'SUBMITTED') AND c.day BETWEEN p_from AND p_to GROUP BY c.location_id
  )
  SELECT 'PLACE', m.location_id, l.name, sum(m.items)::int, sum(m.open_counts)::int, NULL::numeric FROM missing m JOIN stock_location l ON l.id = m.location_id GROUP BY m.location_id, l.name
  UNION ALL
  SELECT 'ADJUSTMENT', NULL, NULL, NULL, NULL, COALESCE(sum(CASE l.direction WHEN 'DOWN' THEN p.value ELSE -p.value END), 0)
  FROM t JOIN stock_movement m ON m.created_at >= t.since AND m.created_at < t.until JOIN stock_adjustment_posting p ON p.stock_movement_id = m.id AND p.branch_id = p_branch_id
  JOIN stock_adjustment_line l ON l.id = p.line_id
  UNION ALL
  SELECT 'COUNT', NULL, NULL, NULL, NULL, COALESCE(-sum(r.difference_value), 0)
  FROM counts c JOIN stock_count_line cl ON cl.stock_count_id = c.id JOIN stock_count_result r ON r.stock_count_line_id = cl.id
  WHERE c.status = 'FINALISED' AND c.day BETWEEN p_from AND p_to AND r.created_at <= p_known
$$;

-- For the checks S-6 and S-9 only: read from the lists' own view and tables, never from the event functions above. Supplier balance at the end of each day of
-- p_from .. p_to; an old balance counts from the moment it was written, or from the start when the opening entry holds it (p_known).
CREATE FUNCTION inventory_accounts_supplier_days_read(p_branch_id text, p_from date, p_to date, p_known timestamptz)
RETURNS TABLE (day date, supplier_id uuid, supplier_name text, balance numeric) LANGUAGE sql STABLE AS $$
  WITH moved AS (
    SELECT l.supplier_id, greatest(l.entry_date, p_from) AS day, l.balance_delta AS amount FROM supplier_ledger_line l
    WHERE l.branch_id = p_branch_id AND l.kind <> 'OPENING' AND l.entry_date <= p_to
    UNION ALL
    SELECT o.supplier_id, CASE WHEN o.created_at <= p_known THEN p_from ELSE greatest((o.created_at AT TIME ZONE 'Asia/Karachi')::date, p_from) END,
           o.amount - COALESCE(lag(o.amount) OVER (PARTITION BY o.supplier_id ORDER BY o.version_no), 0)
    FROM supplier_opening_balance o WHERE o.branch_id = p_branch_id
  ), daily AS (SELECT m.supplier_id, m.day, sum(m.amount) AS amount FROM moved m WHERE m.day <= p_to GROUP BY m.supplier_id, m.day),
  running AS (
    SELECT d.day::date AS day, s.supplier_id, sum(COALESCE(x.amount, 0)) OVER (PARTITION BY s.supplier_id ORDER BY d.day) AS balance
    FROM generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') AS d(day) CROSS JOIN (SELECT DISTINCT daily.supplier_id FROM daily) s
    LEFT JOIN daily x ON x.supplier_id = s.supplier_id AND x.day = d.day::date
  )
  SELECT r.day, r.supplier_id, sm.name, r.balance::numeric(18,2) FROM running r JOIN supplier_master sm ON sm.id = r.supplier_id WHERE r.balance <> 0
$$;
-- Goods in, back and wasted per day, as the bills, returns and wastage lists have them.
CREATE FUNCTION inventory_accounts_stock_days_read(p_branch_id text, p_from date, p_to date)
RETURNS TABLE (day date, purchases numeric, returned numeric, wasted numeric) LANGUAGE sql STABLE AS $$
  SELECT x.day, sum(x.bought)::numeric(18,2), sum(x.returned)::numeric(18,2), sum(x.wasted)::numeric(18,2) FROM (
    SELECT b.receipt_date AS day, b.bill_total - b.tax_amount AS bought, 0 AS returned, 0 AS wasted FROM purchase_bill b WHERE b.branch_id = p_branch_id AND b.receipt_date BETWEEN p_from AND p_to
    UNION ALL
    SELECT r.return_date, 0, round(sum(l.cost_value), 2), 0 FROM purchase_return r JOIN purchase_return_line l ON l.purchase_return_id = r.id
    WHERE r.branch_id = p_branch_id AND r.return_date BETWEEN p_from AND p_to GROUP BY r.id
    UNION ALL
    -- By line: an entry with one item without a rate has no total_cost, but its priced items are posted (P10).
    SELECT (w.decided_at AT TIME ZONE 'Asia/Karachi')::date, 0, 0, l.cost FROM wastage_entry w JOIN wastage_line l ON l.wastage_id = w.id
    WHERE w.branch_id = p_branch_id AND w.status = 'APPROVED' AND l.cost IS NOT NULL AND (w.decided_at AT TIME ZONE 'Asia/Karachi')::date BETWEEN p_from AND p_to) x
  GROUP BY x.day
$$;

-- The stock figure of 10.2, with one change marked 10.4b: a late receipt or return is taken by the time its bill or return was written, not its stock movement.
-- So the opening holds the goods and the bill of one receipt together or neither, also when it was being saved at the very cut-off.
CREATE OR REPLACE FUNCTION inventory_accounts_stock_read(p_branch_id text, p_start date, p_known timestamptz)
RETURNS TABLE (item_id uuid, item_code text, item_name text, location_id uuid, location_name text, quantity numeric, unit_cost numeric, cost_source text,
  value numeric) LANGUAGE sql STABLE AS $$
  WITH t AS (SELECT p_start::timestamp AT TIME ZONE 'Asia/Karachi' AS at),
  late AS (
    SELECT sm.id, 'RECEIPT' AS part, COALESCE(h.line_value, round(gl.pack_quantity * gl.rate, 6)) AS cost
    FROM t JOIN stock_movement sm ON sm.created_at >= t.at AND sm.movement_type = 'RECEIPT'
    JOIN goods_receipt_line gl ON gl.stock_movement_id = sm.id JOIN goods_receipt gr ON gr.id = gl.goods_receipt_id
    LEFT JOIN purchase_bill pb ON pb.goods_receipt_id = gr.id
    LEFT JOIN item_cost_history h ON h.goods_receipt_line_id = gl.id
    WHERE gr.receipt_date < p_start AND COALESCE(pb.created_at, sm.created_at) <= p_known -- 10.4b
    UNION ALL
    SELECT sm.id, 'RETURN', -rl.cost_value
    FROM t JOIN stock_movement sm ON sm.created_at >= t.at AND sm.movement_type = 'PURCHASE_RETURN'
    JOIN purchase_return_line rl ON rl.stock_movement_id = sm.id JOIN purchase_return r ON r.id = rl.purchase_return_id
    WHERE r.return_date < p_start AND r.created_at <= p_known -- 10.4b
    UNION ALL
    SELECT r.adjustment_movement_id, 'COUNT', NULL
    FROM t JOIN stock_count_result r ON r.created_at >= t.at AND r.created_at <= p_known
    JOIN stock_count_line cl ON cl.id = r.stock_count_line_id JOIN stock_count c ON c.id = cl.stock_count_id
    WHERE c.business_date < p_start AND r.adjustment_movement_id IS NOT NULL
  ), items AS (
    SELECT im.id, im.item_code, im.item_name, im.default_price,
           (SELECT h.avg_after FROM item_cost_history h WHERE h.branch_id = im.branch_id AND h.item_id = im.id AND h.created_at < t.at
            ORDER BY h.created_at DESC, h.id DESC LIMIT 1) AS avg_cost
    FROM t CROSS JOIN item_master im WHERE im.branch_id = p_branch_id
  ), places AS (
    SELECT sm.item_id, sm.location_id, sum(sm.quantity_delta) AS quantity,
           COALESCE(sum(sm.quantity_delta) FILTER (WHERE sm.created_at < t.at), 0) AS at_start,
           COALESCE(sum(sm.quantity_delta) FILTER (WHERE sm.created_at >= t.at AND l.part = 'COUNT'), 0) AS counted,
           COALESCE(sum(sm.quantity_delta) FILTER (WHERE sm.created_at >= t.at AND l.part = 'RECEIPT'), 0) AS received,
           COALESCE(sum(l.cost) FILTER (WHERE sm.created_at >= t.at AND l.part = 'RECEIPT'), 0) AS received_cost,
           COALESCE(sum(l.cost) FILTER (WHERE sm.created_at >= t.at AND l.part = 'RETURN'), 0) AS returned_cost
    FROM t CROSS JOIN stock_movement sm LEFT JOIN late l ON l.id = sm.id
    WHERE sm.item_id IN (SELECT id FROM items) AND (sm.created_at < t.at OR l.id IS NOT NULL)
    GROUP BY sm.item_id, sm.location_id
    UNION ALL
    SELECT tl.item_id, NULL, sum(tl.sent_quantity), sum(tl.sent_quantity), 0, 0, 0, 0
    FROM t CROSS JOIN stock_transfer tr JOIN stock_transfer_line tl ON tl.stock_transfer_id = tr.id
    WHERE tl.item_id IN (SELECT id FROM items) AND tr.created_at < t.at AND (tr.status = 'SENT' OR tr.updated_at >= t.at)
    GROUP BY tl.item_id, tr.from_location_id, tr.to_location_id
  ), rated AS (
    SELECT p.*, i.item_code, i.item_name,
           COALESCE(i.avg_cost, i.default_price, sum(p.received_cost) OVER (PARTITION BY p.item_id) / NULLIF(sum(p.received) OVER (PARTITION BY p.item_id), 0)) AS rate,
           CASE WHEN i.avg_cost IS NOT NULL THEN 'AVERAGE' WHEN i.default_price IS NOT NULL THEN 'DEFAULT'
                WHEN sum(p.received) OVER (PARTITION BY p.item_id) > 0 THEN 'RECEIPT' END AS source
    FROM places p JOIN items i ON i.id = p.item_id
  ), valued AS (
    -- parts = every part at its own cost; mixed = one rate for all that was there. The mixed one stands in when the start
    -- quantity was below zero, or when a count difference at the rate of T would take away all the stock is worth, or more, although some is left.
    SELECT r.*, (r.at_start + r.counted) * r.rate + r.received_cost + r.returned_cost AS parts,
           r.quantity * (greatest(r.at_start, 0) * r.rate + r.received_cost) / NULLIF(greatest(r.at_start, 0) + r.received, 0) AS mixed
    FROM rated r
  )
  SELECT v.item_id, v.item_code, v.item_name, v.location_id, l.name, v.quantity, round(v.rate, 6), v.source,
         CASE WHEN v.quantity > 0 THEN round(CASE WHEN v.at_start < 0 OR v.parts <= 0 THEN COALESCE(v.mixed, v.parts) ELSE v.parts END, 2) END
  FROM valued v LEFT JOIN stock_location l ON l.id = v.location_id
  WHERE v.quantity <> 0
$$;

-- 5. Accounts. The day an event stands on: its own, not before the start day; when that month is locked or its year closed: today ("late").
CREATE FUNCTION acc_event_day(p_branch_id text, p_event date, p_start date) RETURNS date LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM acc_month m JOIN acc_year y ON y.id = m.year_id WHERE m.branch_id = p_branch_id AND greatest(p_event, p_start) BETWEEN m.start_date AND m.end_date
    AND (m.status = 'LOCKED' OR y.status = 'CLOSED')) THEN (clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date ELSE greatest(p_event, p_start) END
$$;

-- Events that have neither entry nor skip, computed live. entry_date: the day the entry would get now. reason: NO_YEAR (the Owner makes the next year), else WAITING.
-- counts_from: the day from which it is in a figure of a month: a paper of goods is in the stock from its own day on, also when its entry will be late. A month p_from .. p_to waits
-- for every event with entry_date >= p_from and counts_from <= p_to.
CREATE FUNCTION acc_pending_events(p_branch_id text)
RETURNS TABLE (kind text, source_id uuid, step text, number text, event_date date, entry_date date, written_at timestamptz, reason text, counts_from date) LANGUAGE sql STABLE AS $$
  SELECT v.kind, v.source_id, v.step, v.number, v.event_date, d.day, v.written_at,
         CASE WHEN EXISTS (SELECT 1 FROM acc_month m WHERE m.branch_id = p_branch_id AND d.day BETWEEN m.start_date AND m.end_date) THEN 'WAITING' ELSE 'NO_YEAR' END,
         CASE WHEN v.kind IN ('PURCHASE_BILL', 'PURCHASE_RETURN', 'WASTAGE') THEN least(greatest(v.event_date, b.start_date), d.day) ELSE d.day END
  FROM acc_books_start(p_branch_id) b CROSS JOIN LATERAL inventory_accounts_events_read(p_branch_id, b.start_date, b.cut_off_at) v
  CROSS JOIN LATERAL (SELECT acc_event_day(p_branch_id, v.event_date, b.start_date) AS day) d
  WHERE NOT EXISTS (SELECT 1 FROM acc_entry e WHERE e.branch_id = p_branch_id AND e.source_kind = v.kind AND e.source_id = v.source_id AND e.source_step = v.step)
    AND NOT EXISTS (SELECT 1 FROM acc_source_skip k WHERE k.branch_id = p_branch_id AND k.source_kind = v.kind AND k.source_id = v.source_id AND k.source_step = v.step)
$$;

-- The posting rules P1 to P10 (contract 3), rule version 1: the lines of one event. amount > 0 debit, < 0 credit. A reversal mirrors what was posted for the part, so a
-- link changed since does not matter; a part the opening held has no entry, then its own lines are turned round.
CREATE FUNCTION acc_event_lines(p_branch_id text, p_kind text, p_id uuid, p_step text)
RETURNS TABLE (line_no bigint, account_id uuid, debit numeric, credit numeric, supplier_id uuid, remark text, rule text) LANGUAGE sql STABLE AS $$
  WITH e AS MATERIALIZED (SELECT * FROM inventory_accounts_event_read(p_branch_id, p_kind, p_id, p_step)),
  posted AS (
    SELECT l.account_id, l.debit, l.credit, l.supplier_id, l.remark FROM acc_entry x JOIN acc_entry_line l ON l.entry_id = x.id
    WHERE p_step = 'REVERSED' AND x.branch_id = p_branch_id AND x.source_kind = p_kind AND x.source_id = p_id AND x.source_step = 'COUNTED'
  ), k AS (
    SELECT e.*, CASE WHEN acc_purchase_tax_claimed(p_branch_id, e.tax_at) THEN 'PURCHASE_TAX_CLAIM' ELSE 'PURCHASE_TAX' END AS tax_key,
           CASE WHEN e.method = 'CASH' THEN CASE e.cash_from WHEN 'OFFICE' THEN 'OFFICE_CASH' ELSE 'CASH_TO_SORT' END ELSE 'BANK_TO_SORT' END AS money_key,
           (SELECT a.account_id FROM acc_link a WHERE a.branch_id = p_branch_id AND a.payment_method_id = e.account_method_id AND acc_link_fits(a.account_id, true)) AS money_account,
           CASE WHEN p_step = 'REVERSED' THEN 'P8' WHEN e.method = 'CHEQUE' THEN 'P6' WHEN e.source = 'RECEIVING' THEN 'P2' WHEN e.direction = 'FROM_SUPPLIER' THEN 'P5' ELSE 'P4' END AS money_rule,
           CASE WHEN (e.direction = 'FROM_SUPPLIER') = (p_step = 'REVERSED') THEN -1 ELSE 1 END AS sign -- -1: money goes to the supplier
    FROM e WHERE NOT EXISTS (SELECT 1 FROM posted)
  ), l (rule, key, linked, remark, amount) AS (
    SELECT 'P1', v.key, NULL::uuid, NULL::text, v.amount FROM k CROSS JOIN LATERAL (VALUES ('STOCK', k.goods), (k.tax_key, k.tax), ('SUPPLIERS', -k.total)) AS v(key, amount) WHERE p_kind = 'PURCHASE_BILL'
    UNION ALL
    SELECT 'P3', v.key, NULL, NULL, v.amount FROM k CROSS JOIN LATERAL (VALUES ('SUPPLIERS', k.total), ('FOOD_USED', k.cost - k.goods), ('STOCK', -k.cost), (k.tax_key, -k.tax)) AS v(key, amount)
    WHERE p_kind = 'PURCHASE_RETURN'
    UNION ALL
    SELECT k.money_rule, v.key, v.linked, v.remark, v.amount * k.sign
    FROM k CROSS JOIN LATERAL (VALUES ('SUPPLIERS', NULL::uuid, NULL::text, -k.total), (k.money_key, k.money_account, concat_ws(', ', k.number, k.supplier_name, k.note), k.total)) AS v(key, linked, remark, amount)
    WHERE p_kind = 'SUPPLIER_PART'
    UNION ALL
    SELECT 'P9', v.key, NULL, NULL, v.amount FROM k CROSS JOIN LATERAL (VALUES ('OWNER_CAPITAL', k.total), ('SUPPLIERS', -k.total)) AS v(key, amount) WHERE p_kind = 'SUPPLIER_OPENING'
    UNION ALL
    SELECT 'P10', v.key, NULL, NULL, v.amount FROM k CROSS JOIN LATERAL (VALUES ('WASTAGE', k.cost), ('STOCK', -k.cost)) AS v(key, amount) WHERE p_kind = 'WASTAGE'
  ), named AS (
    SELECT l.rule, COALESCE(l.linked, a.id) AS account_id, greatest(l.amount, 0) AS debit, greatest(-l.amount, 0) AS credit, CASE WHEN l.key = 'SUPPLIERS' THEN e.supplier_id END AS supplier_id, left(l.remark, 200) AS remark
    FROM l CROSS JOIN e LEFT JOIN acc_account a ON a.branch_id = p_branch_id AND a.system_key = l.key WHERE l.amount <> 0
    UNION ALL
    SELECT 'P8', p.account_id, p.credit, p.debit, p.supplier_id, p.remark FROM posted p
  )
  SELECT row_number() OVER (ORDER BY n.debit = 0, c.code, n.debit + n.credit), n.account_id, n.debit, n.credit, n.supplier_id, n.remark, n.rule FROM named n LEFT JOIN acc_account c ON c.id = n.account_id
$$;

-- Posts one event in the caller's transaction, or says why not. SECURITY DEFINER for the reasons of acc_post_counter_day; no figure is passed in.
-- Lock order: acc_posting (tried, never waited for), acc_opening, the supplier (KEY SHARE, as the line's foreign key), month row, counter row.
CREATE FUNCTION acc_post_event(p_branch_id text, p_kind text, p_id uuid, p_step text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE books record; facts record; v_day date; v_lines jsonb; v_entry uuid := gen_random_uuid();
BEGIN
  IF pg_is_in_recovery() THEN
    RETURN 'READ_ONLY_COPY';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('acc_posting:' || p_branch_id, 0)) THEN
    RETURN 'BUSY';
  END IF;
  PERFORM acc_lock('acc_opening:' || p_branch_id);
  SELECT b.start_date, b.cut_off_at INTO books FROM acc_books_start(p_branch_id) b;
  IF NOT FOUND THEN
    RETURN 'NO_OPENING';
  END IF;
  IF EXISTS (SELECT 1 FROM acc_entry e WHERE e.branch_id = p_branch_id AND e.source_kind = p_kind AND e.source_id = p_id AND e.source_step = p_step)
     OR EXISTS (SELECT 1 FROM acc_source_skip k WHERE k.branch_id = p_branch_id AND k.source_kind = p_kind AND k.source_id = p_id AND k.source_step = p_step) THEN
    RETURN 'ALREADY_POSTED';
  END IF;
  -- The steps are a fixed list, so the source key can never be a new one for an old event.
  IF NOT COALESCE(p_step = ANY (CASE p_kind WHEN 'SUPPLIER_PART' THEN ARRAY['COUNTED', 'REVERSED'] WHEN 'WASTAGE' THEN ARRAY['APPROVED']
       WHEN 'PURCHASE_BILL' THEN ARRAY['SAVED'] WHEN 'PURCHASE_RETURN' THEN ARRAY['SAVED'] WHEN 'SUPPLIER_OPENING' THEN ARRAY['SAVED'] END), false) THEN
    RETURN 'EVENT_NOT_FOUND';
  END IF;
  -- Also "not found": of another branch, not counted yet, or inside the opening entry (the rule of inventory_accounts_events_read, asked for this one event).
  SELECT f.* INTO facts FROM inventory_accounts_event_read(p_branch_id, p_kind, p_id, p_step) f;
  IF NOT FOUND OR facts.written_at IS NULL OR (facts.written_at <= books.cut_off_at AND (p_kind = 'SUPPLIER_OPENING' OR facts.event_date < books.start_date)) THEN
    RETURN 'EVENT_NOT_FOUND';
  END IF;
  -- Written since this transaction began, so perhaps in it: its lines can still change. Posted once it is saved.
  IF facts.written_at >= now() THEN
    RETURN 'NOT_SETTLED';
  END IF;
  -- A part is taken back only after it was given: its entry comes first, unless the opening held it.
  IF p_step = 'REVERSED' AND NOT EXISTS (SELECT 1 FROM acc_entry e WHERE e.branch_id = p_branch_id AND e.source_kind = p_kind AND e.source_id = p_id AND e.source_step = 'COUNTED')
     AND EXISTS (SELECT 1 FROM inventory_accounts_event_read(p_branch_id, p_kind, p_id, 'COUNTED') f WHERE f.event_date >= books.start_date OR f.written_at > books.cut_off_at) THEN
    RETURN 'COUNTED_FIRST';
  END IF;
  -- The tax setting in force at the bill: a version stamped before the bill may still be uncommitted.
  IF p_kind IN ('PURCHASE_BILL', 'PURCHASE_RETURN') AND NOT acc_writers_settled() THEN
    RETURN 'NOT_SETTLED';
  END IF;
  v_day := acc_event_day(p_branch_id, facts.event_date, books.start_date);
  SELECT jsonb_agg(to_jsonb(x)) INTO v_lines FROM acc_event_lines(p_branch_id, p_kind, p_id, p_step) x;
  PERFORM 1 FROM supplier_master s WHERE s.id = facts.supplier_id FOR KEY SHARE;
  IF v_lines IS NULL THEN
    PERFORM acc_hold_open_month(p_branch_id, v_day);
    INSERT INTO acc_source_skip (branch_id, source_kind, source_id, source_step, reason) VALUES (p_branch_id, p_kind, p_id, p_step,
      left(CASE WHEN p_kind = 'WASTAGE' AND facts.note IS NOT NULL THEN concat('No rate: ', facts.number, ': ', facts.note) ELSE 'Nothing to post' END, 500));
    RETURN 'NOTHING_TO_POST';
  END IF;
  INSERT INTO acc_entry (id, branch_id, kind, entry_date, event_date, narration, source_kind, source_id, source_step, rule_version)
  VALUES (v_entry, p_branch_id, 'AUTO', v_day, least(facts.event_date, v_day), left(concat_ws(', ',
    CASE p_kind WHEN 'PURCHASE_BILL' THEN 'Supplier ka bill' WHEN 'PURCHASE_RETURN' THEN 'Maal wapas' WHEN 'SUPPLIER_OPENING' THEN 'Supplier ka purana baqaya' WHEN 'WASTAGE' THEN 'Zaya maal'
      ELSE CASE p_step WHEN 'REVERSED' THEN 'Supplier ki payment, ulti entry' ELSE 'Supplier ki payment' END END,
    facts.number, facts.supplier_name, CASE WHEN p_kind = 'WASTAGE' THEN 'baghair rate: ' || facts.note END), 500), p_kind, p_id, p_step, 1);
  INSERT INTO acc_entry_line (id, branch_id, entry_id, line_no, account_id, debit, credit, supplier_id, remark, rule)
  SELECT gen_random_uuid(), p_branch_id, v_entry, x.line_no, x.account_id, x.debit, x.credit, x.supplier_id, x.remark, x.rule
  FROM jsonb_to_recordset(v_lines) AS x(line_no smallint, account_id uuid, debit numeric, credit numeric, supplier_id uuid, remark text, rule text) ORDER BY x.line_no;
  RETURN 'POSTED';
END $$;

-- 6. Two lines "to sort" that are very likely one and the same money (contract 3, "Once"): the cashier's Cash out (or Cash in) and a supplier part from the counter, or a part
--    and its own reversal; opposite sides, the same amount left, at most two days apart, and neither line fits a second one. Only proposed; a person confirms.
CREATE FUNCTION acc_sort_pairs(p_branch_id text)
RETURNS TABLE (cash_line_id uuid, supplier_line_id uuid, amount numeric, days_apart integer) LANGUAGE sql STABLE AS $$
  WITH open AS MATERIALIZED (
    SELECT s.line_id, s.rule, s.debit > 0 AS is_debit, s.left_amount, s.entry_date, e.source_id, e.source_step
    FROM acc_to_sort_line s JOIN acc_entry e ON e.id = s.entry_id
    WHERE s.branch_id = p_branch_id AND s.system_key = 'CASH_TO_SORT' AND s.left_amount > 0 AND s.waiting_amount = 0 AND NOT s.reversal_waiting AND s.rule IN ('C10', 'P2', 'P4', 'P5', 'P8')
  ), fits AS (
    SELECT c.line_id AS cash_id, p.line_id AS supplier_id, c.left_amount, abs(c.entry_date - p.entry_date) AS apart
    FROM open c JOIN open p ON p.left_amount = c.left_amount AND p.is_debit <> c.is_debit AND abs(c.entry_date - p.entry_date) <= 2 AND p.rule <> 'C10'
      AND (c.rule = 'C10' OR (c.source_step = 'REVERSED' AND p.source_step = 'COUNTED' AND c.source_id = p.source_id))
  )
  SELECT f.cash_id, f.supplier_id, f.left_amount, f.apart FROM fits f
  WHERE (SELECT count(*) FROM fits g WHERE f.cash_id IN (g.cash_id, g.supplier_id) OR f.supplier_id IN (g.cash_id, g.supplier_id)) = 1
$$;

-- 7. The month. Its figures: book = what the ledger holds as stock on the last day, closing = what is really there (contract 4). used = book - closing is what is left to post.
--    Both hold the same papers: the stock has a late paper (event_date in or before the month, entry after it) already, the ledger of the month never will. So the amount its entry has on
--    STOCK is taken out of the closing: a late bill off, a late return or wastage back on. It moves the stock in the month of its entry, where the ledger and the stock have it both.
CREATE FUNCTION acc_month_figures(p_branch_id text, p_month_id uuid, p_known timestamptz)
RETURNS TABLE (opening_stock numeric, purchases numeric, returned numeric, returned_lost numeric, wasted numeric, posted_before numeric, adjusted numeric, count_difference numeric, closing_stock numeric,
  used numeric, uncounted jsonb, unvalued jsonb) LANGUAGE sql STABLE AS $$
  WITH m AS (SELECT mo.start_date, mo.end_date FROM acc_month mo WHERE mo.id = p_month_id AND mo.branch_id = p_branch_id),
  book AS (
    -- The opening entry stands on the first day of its month, and a correction of it too: both are the opening stock, not a movement.
    SELECT COALESCE(sum(l.debit - l.credit) FILTER (WHERE a.system_key = 'STOCK' AND (l.entry_date < m.start_date OR l.rule IS NULL)), 0) AS opening,
           COALESCE(sum(l.debit - l.credit) FILTER (WHERE a.system_key = 'STOCK' AND l.entry_date >= m.start_date AND l.rule = 'P1'), 0) AS bought,
           COALESCE(sum(l.credit - l.debit) FILTER (WHERE a.system_key = 'STOCK' AND l.entry_date >= m.start_date AND l.rule = 'P3'), 0) AS returned,
           COALESCE(sum(l.debit - l.credit) FILTER (WHERE a.system_key = 'FOOD_USED' AND l.entry_date >= m.start_date AND l.rule = 'P3'), 0) AS lost,
           COALESCE(sum(l.credit - l.debit) FILTER (WHERE a.system_key = 'STOCK' AND l.entry_date >= m.start_date AND l.rule = 'P10'), 0) AS wasted,
           COALESCE(sum(l.credit - l.debit) FILTER (WHERE a.system_key = 'STOCK' AND l.entry_date >= m.start_date AND l.rule = 'P11'), 0) AS posted,
           COALESCE(sum(l.debit - l.credit) FILTER (WHERE a.system_key = 'STOCK'), 0) AS balance
    FROM m JOIN acc_account a ON a.branch_id = p_branch_id AND a.system_key IN ('STOCK', 'FOOD_USED')
    LEFT JOIN acc_ledger_line l ON l.branch_id = p_branch_id AND l.account_id = a.id AND l.entry_date <= m.end_date
  ), stock AS (
    SELECT COALESCE(sum(s.value), 0) AS value,
           COALESCE(jsonb_agg(jsonb_build_object('item_id', s.item_id, 'item_name', s.item_name, 'location_id', s.location_id, 'location_name', s.location_name, 'quantity', s.quantity::text,
             'reason', CASE WHEN s.quantity < 0 THEN 'MINUS' ELSE 'NO_RATE' END) ORDER BY s.item_name, s.location_name) FILTER (WHERE s.value IS NULL), '[]') AS unvalued
    FROM m CROSS JOIN LATERAL inventory_accounts_stock_read(p_branch_id, m.end_date + 1, p_known) s
  ), late AS (
    SELECT COALESCE(sum(l.debit - l.credit), 0) AS value FROM m JOIN acc_account a ON a.branch_id = p_branch_id AND a.system_key = 'STOCK'
    JOIN acc_ledger_line l ON l.branch_id = p_branch_id AND l.account_id = a.id AND l.kind = 'AUTO' AND l.event_date <= m.end_date AND l.entry_date > m.end_date
  ), month AS (
    SELECT COALESCE(sum(r.amount) FILTER (WHERE r.part = 'ADJUSTMENT'), 0) AS adjusted, COALESCE(sum(r.amount) FILTER (WHERE r.part = 'COUNT'), 0) AS counted,
           COALESCE(jsonb_agg(jsonb_build_object('location_id', r.location_id, 'name', r.location_name, 'items', r.items, 'open_counts', r.open_counts) ORDER BY r.location_name) FILTER (WHERE r.part = 'PLACE'), '[]') AS places
    FROM m CROSS JOIN LATERAL inventory_accounts_month_read(p_branch_id, m.start_date, m.end_date, p_known) r
  )
  SELECT b.opening, b.bought, b.returned, b.lost, b.wasted, b.posted, x.adjusted, x.counted, s.value - y.value, b.balance - (s.value - y.value), x.places, s.unvalued
  FROM book b CROSS JOIN stock s CROSS JOIN late y CROSS JOIN month x
$$;

-- What a month must have before it is locked; asked by the lock below and again by the guard of the month row.
CREATE FUNCTION acc_check_month_lock(p_branch_id text, p_from date, p_to date) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_to >= acc_today() THEN
    RAISE EXCEPTION 'MONTH_NOT_OVER: a month is locked only after its last day';
  END IF;
  IF EXISTS (SELECT 1 FROM acc_entry e WHERE e.branch_id = p_branch_id AND e.entry_date BETWEEN p_from AND p_to AND e.needs_decision
             AND NOT EXISTS (SELECT 1 FROM acc_entry_decision d WHERE d.entry_id = e.id)) THEN
    RAISE EXCEPTION 'MONTH_HAS_WAITING: an entry of this month still waits for the Owner';
  END IF;
  IF EXISTS (SELECT 1 FROM acc_pending_days(p_branch_id) p WHERE p.business_date BETWEEN p_from AND p_to)
     OR EXISTS (SELECT 1 FROM acc_pending_events(p_branch_id) p WHERE p.entry_date >= p_from AND p.counts_from <= p_to) THEN
    RAISE EXCEPTION 'MONTH_HAS_UNPOSTED: a business day, bill, payment or wastage of this month, or a late one whose goods it holds, has no entry yet';
  END IF;
  -- In order: the food of two months would fall into one. A month locked before the books began running has no figures: reopen and lock it.
  IF EXISTS (SELECT 1 FROM acc_books_start(p_branch_id) b JOIN acc_month m ON m.branch_id = p_branch_id AND m.start_date >= b.start_date AND m.start_date < p_from
             WHERE m.status = 'OPEN' OR NOT EXISTS (SELECT 1 FROM acc_month_close c WHERE c.month_id = m.id)) THEN
    RAISE EXCEPTION 'EARLIER_MONTH_OPEN: the months are locked in order; lock the earlier one first';
  END IF;
END $$;

-- Locks a month: posts what is left of its food (P11) and writes its figures, in one transaction. The only way to lock a month of the books. SECURITY DEFINER as the
-- posting functions. Call it as the first statement of the transaction: everything written up to now() is in it, a record still being saved gives NOT_SETTLED (begin again).
-- p_accepted: the places the Owner was shown and closes without a count (PKQ-261); one more than these refuses.
CREATE FUNCTION acc_close_month(p_branch_id text, p_month_id uuid, p_user_id uuid, p_accepted uuid[]) RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE month record; books record; f record; v_known timestamptz := now(); v_role text; v_no smallint; v_entry uuid; v_close uuid; v_missing text; v_rest numeric;
BEGIN
  IF pg_is_in_recovery() THEN
    RETURN 'READ_ONLY_COPY';
  END IF;
  -- Waited for: the worker holds it for one entry at a time.
  PERFORM acc_lock('acc_posting:' || p_branch_id);
  PERFORM acc_lock('acc_opening:' || p_branch_id);
  IF NOT acc_writers_settled() THEN
    RETURN 'NOT_SETTLED';
  END IF;
  v_role := acc_actor_role(p_user_id, p_branch_id);
  SELECT m.start_date, m.end_date, m.status INTO month FROM acc_month m WHERE m.id = p_month_id AND m.branch_id = p_branch_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MONTH_NOT_FOUND: the month must be of the branch';
  END IF;
  IF month.status <> 'OPEN' THEN
    RAISE EXCEPTION 'MONTH_STATE_CHANGED: the month is already %', month.status;
  END IF;
  SELECT b.start_date, b.cut_off_at INTO books FROM acc_books_start(p_branch_id) b;
  -- No books yet, or a month before them: nothing to post (10.1).
  IF books.start_date IS NOT NULL AND month.start_date >= books.start_date THEN
    PERFORM acc_check_month_lock(p_branch_id, month.start_date, month.end_date);
    -- An event saved and posted while this waited for the locks stands in the ledger but not in the stock figure of v_known.
    IF EXISTS (SELECT 1 FROM inventory_accounts_events_read(p_branch_id, books.start_date, books.cut_off_at) v WHERE v.written_at > v_known AND v.event_date <= month.end_date) THEN
      RETURN 'NOT_SETTLED';
    END IF;
    SELECT * INTO f FROM acc_month_figures(p_branch_id, p_month_id, v_known);
    SELECT string_agg(x->>'name', ', ') INTO v_missing FROM jsonb_array_elements(f.uncounted) x WHERE NOT (x->>'location_id')::uuid = ANY (COALESCE(p_accepted, '{}'));
    IF v_missing IS NOT NULL THEN
      RAISE EXCEPTION 'MONTH_COUNT_MISSING: not counted on the last day: %', v_missing;
    END IF;
    IF jsonb_array_length(f.uncounted) > 0 AND v_role <> 'OWNER' THEN
      RAISE EXCEPTION 'ACC_OWNER_ONLY: only an Owner locks a month in which a place was not counted';
    END IF;
    SELECT COALESCE(max(c.close_no), 0) + 1 INTO v_no FROM acc_month_close c WHERE c.month_id = p_month_id;
    IF f.used <> 0 THEN
      v_entry := gen_random_uuid();
      -- Adjustments and count differences are inside "used"; shown as lines of their own the first time. A later lock posts only what changed since.
      v_rest := f.used - CASE WHEN v_no = 1 THEN f.adjusted + f.count_difference ELSE 0 END;
      INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, source_kind, source_id, source_step, rule_version)
      VALUES (v_entry, p_branch_id, 'AUTO', month.end_date, concat('Mahine ki ginti, ', to_char(month.end_date, 'MM-YYYY'), CASE WHEN v_no > 1 THEN ', durusti' END,
        CASE WHEN jsonb_array_length(f.uncounted) > 0 THEN ', ginti poori nahi' END), 'STOCK_MONTH', p_month_id, 'COUNT_' || v_no, 1);
      INSERT INTO acc_entry_line (id, branch_id, entry_id, line_no, account_id, debit, credit, remark, rule)
      SELECT gen_random_uuid(), p_branch_id, v_entry, row_number() OVER (ORDER BY v.amount < 0, v.ord), a.id, greatest(v.amount, 0), greatest(-v.amount, 0), v.remark, 'P11'
      FROM (VALUES (1, 'FOOD_USED', v_rest, 'Istemal hua'), (2, 'FOOD_USED', CASE WHEN v_no = 1 THEN f.adjusted ELSE 0 END, 'Stock adjustments'),
                   (3, 'FOOD_USED', CASE WHEN v_no = 1 THEN f.count_difference ELSE 0 END, 'Ginti ke farq'), (4, 'STOCK', -f.used, 'Ginti ke baad stock')) AS v(ord, key, amount, remark)
      LEFT JOIN acc_account a ON a.branch_id = p_branch_id AND a.system_key = v.key WHERE v.amount <> 0;
    END IF;
    v_close := gen_random_uuid();
    INSERT INTO acc_month_close (id, branch_id, month_id, close_no, entry_id, known_at, opening_stock, purchases, returned, returned_lost, wasted, adjusted, count_difference, closing_stock, food_used,
      uncounted, unvalued, closed_by)
    VALUES (v_close, p_branch_id, p_month_id, v_no, v_entry, v_known, f.opening_stock, f.purchases, f.returned, f.returned_lost, f.wasted, f.adjusted, f.count_difference, f.closing_stock,
      f.posted_before + f.used + f.returned_lost, f.uncounted, f.unvalued, p_user_id);
  END IF;
  UPDATE acc_month SET status = 'LOCKED', changed_by = p_user_id, reason = NULL, close_id = COALESCE(v_close, close_id) WHERE id = p_month_id;
  RETURN 'LOCKED';
END $$;

-- 8. The month guard and the audit writer with the parts marked 10.4b.
ALTER TABLE acc_audit DROP CONSTRAINT acc_audit_action_check;
ALTER TABLE acc_audit ADD CONSTRAINT acc_audit_action_check CHECK (action IN ('ACCOUNT_CREATE', 'ACCOUNT_UPDATE', 'YEAR_CREATE', 'MONTH_LOCK', 'MONTH_REOPEN', 'ENTRY_CREATE',
  'ENTRY_APPROVE', 'ENTRY_REJECT', 'FILE_ADD', 'LINK_CREATE', 'LINK_UPDATE', 'PURCHASE_TAX_SET'));
CREATE OR REPLACE FUNCTION acc_guard_month() RETURNS trigger LANGUAGE plpgsql AS $$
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
    -- 10.4b: also bills, payments and wastage without an entry, and the earlier months. A month of the books is locked by acc_close_month only: it posts the food cost
    -- and names the row it wrote. That row is newer than the one of the last lock, so a closing before a reopening never locks again, also not in its own transaction.
    PERFORM acc_check_month_lock(OLD.branch_id, OLD.start_date, OLD.end_date);
    IF EXISTS (SELECT 1 FROM acc_books_start(OLD.branch_id) b WHERE OLD.start_date >= b.start_date)
       AND (NEW.close_id IS NOT DISTINCT FROM OLD.close_id
            OR NOT EXISTS (SELECT 1 FROM acc_month_close c WHERE c.id = NEW.close_id AND c.month_id = OLD.id AND c.created_tx = pg_current_xact_id()
                           AND c.close_no = (SELECT max(x.close_no) FROM acc_month_close x WHERE x.month_id = OLD.id))) THEN
      RAISE EXCEPTION 'MONTH_CLOSE_REQUIRED: a month of the books is locked together with its food cost entry';
    END IF;
    NEW.reason := NULL;
  ELSE
    IF actor_role <> 'OWNER' THEN
      RAISE EXCEPTION 'ACC_OWNER_ONLY: only an Owner reopens a locked month';
    END IF;
    IF NEW.close_id IS DISTINCT FROM OLD.close_id THEN
      RAISE EXCEPTION 'Month: only a closing names itself';
    END IF;
    IF EXISTS (SELECT 1 FROM acc_entry e JOIN acc_entry_state s ON s.id = e.id
               WHERE e.branch_id = OLD.branch_id AND e.kind = 'OPENING' AND e.entry_date > OLD.end_date AND s.state <> 'REVERSED') THEN
      RAISE EXCEPTION 'MONTH_BEFORE_START: the books begin after this month; it stays locked';
    END IF;
    IF NEW.reason IS NULL THEN
      RAISE EXCEPTION 'Month: a reopening needs its reason';
    END IF;
  END IF;
  NEW.changed_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION acc_write_audit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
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
    WHEN 'acc_link' THEN
      act := CASE TG_OP WHEN 'INSERT' THEN 'LINK_CREATE' ELSE 'LINK_UPDATE' END;
      actor := (after_row->>'updated_by')::uuid;
      at_time := (after_row->>'updated_at')::timestamptz;
    WHEN 'acc_purchase_tax_setting' THEN
      act := 'PURCHASE_TAX_SET';
      actor := (after_row->>'created_by')::uuid;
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
CREATE TRIGGER acc_purchase_tax_setting_audit AFTER INSERT ON acc_purchase_tax_setting FOR EACH ROW EXECUTE FUNCTION acc_write_audit();

-- 9. Fixed search_path on every function (a TEMP table of the caller never stands in for a real one, and a restore finds what they name; 202612310755) and no EXECUTE
--    for PUBLIC on the new ones.
DO $$ DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['acc_guard_month()',
    'acc_write_audit()',
    'inventory_accounts_stock_read(text, date, timestamptz)',
    'acc_guard_purchase_tax_setting()'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %I, pg_temp', f, current_schema());
  END LOOP;
END $$;
DO $$ DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['inventory_accounts_events_read(text, date, timestamptz)',
    'inventory_accounts_event_read(text, text, uuid, text)',
    'inventory_accounts_month_read(text, date, date, timestamptz)',
    'inventory_accounts_supplier_days_read(text, date, date, timestamptz)',
    'inventory_accounts_stock_days_read(text, date, date)',
    'acc_purchase_tax_claimed(text, timestamptz)',
    'acc_event_day(text, date, date)',
    'acc_pending_events(text)',
    'acc_event_lines(text, text, uuid, text)',
    'acc_post_event(text, text, uuid, text)',
    'acc_sort_pairs(text)',
    'acc_month_figures(text, uuid, timestamptz)',
    'acc_check_month_lock(text, date, date)',
    'acc_close_month(text, uuid, uuid, uuid[])'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %I, pg_temp', f, current_schema());
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;
-- Many small reads of wide views: compiling them just in time costs ten times what it saves (measured: 1.5 s instead of 0.1 s for one entry).
DO $$ DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['acc_post_event(text, text, uuid, text)', 'acc_close_month(text, uuid, uuid, uuid[])', 'acc_pending_events(text)', 'acc_month_figures(text, uuid, timestamptz)',
    'acc_check_month_lock(text, date, date)', 'acc_sort_pairs(text)', 'acc_guard_month()', 'inventory_accounts_supplier_days_read(text, date, date, timestamptz)',
    'inventory_accounts_stock_days_read(text, date, date)'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET jit = off', f);
  END LOOP;
END $$;

-- 10. Amounts are numbers. For PostgreSQL 'NaN' is greater than every number and equal to itself, so "> 0", "total = sum" and "debit = credit" let it through, and one such row makes every
--     sum above it NaN for ever (security review of 10.4a). One check per table on what the entries of purchase and stock (10.4) are made of, and on the ledger lines. NOT covered: the
--     amounts of the POS (bills, payments, shifts, customer and rider ledgers: figures of 10.2 and 10.3) and of production. Infinity does not fit these columns.
--     A row that already breaks it stops the migration: nothing is changed and the message names the row. It is history, so it is not repaired here: the Owner decides the right amount
--     (guardrail 7). It is corrected in ONE transaction that begins with SET LOCAL session_replication_role = replica (superuser; it ends with the transaction), never with DISABLE TRIGGER,
--     which holds for everybody and stays when forgotten. No trigger runs, so no audit row is written: who, when, table, id, old and new amount are written down by hand. Then run it again.
DO $$ DECLARE t record; v_bad text;
BEGIN
  FOR t IN SELECT * FROM (VALUES
    ('acc_entry_line', 'debit,credit'),
    ('acc_month_close', 'opening_stock,purchases,returned,returned_lost,wasted,adjusted,count_difference,closing_stock,food_used'),
    ('goods_receipt_line', 'pack_quantity,conversion_factor,base_quantity,rate'),
    ('item_cost', 'avg_cost'),
    ('item_cost_history', 'stock_before,avg_before,quantity,line_value,avg_after'),
    ('item_master', 'default_price,alert_qty,reorder_qty,max_qty'),
    ('pack_variant', 'conversion_factor'),
    ('purchase_bill', 'items_amount,discount_value,discount_amount,tax_amount,other_charges,bill_total,amount_paid'),
    ('purchase_bill_line', 'line_amount,discount_share,tax_share,charges_share,landed_amount'),
    ('purchase_record', 'quantity,rate'),
    ('purchase_return', 'goods_amount,discount_amount,tax_amount,return_value'),
    ('purchase_return_line', 'pack_quantity,base_quantity,goods_amount,discount_amount,tax_amount,return_value,cost_value'),
    ('stock_adjustment_line', 'quantity,conversion_factor,quantity_base'),
    ('stock_adjustment_posting', 'unit_cost,value,balance_after'),
    ('stock_count_line', 'counted_quantity,book_at_count'),
    ('stock_count_result', 'counted_quantity,book_at_count,book_at_finalise,difference_quantity,unit_cost,difference_value'),
    ('stock_movement', 'quantity_delta'),
    ('stock_transfer_line', 'sent_quantity'),
    ('stock_transfer_settlement', 'received_quantity,variance_quantity,excess_quantity'),
    ('supplier_opening_balance', 'amount'),
    ('supplier_payment', 'amount'),
    ('wastage_entry', 'quantity,conversion_factor,quantity_base,total_cost'),
    ('wastage_line', 'quantity_base,rate,cost')) AS v(name, columns) LOOP
    BEGIN
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t.name, t.name || '_no_nan',
        (SELECT string_agg(format('%I <> ''NaN''', c), ' AND ' ORDER BY o) FROM unnest(string_to_array(t.columns, ',')) WITH ORDINALITY AS x(c, o)));
    EXCEPTION WHEN check_violation THEN
      EXECUTE format('SELECT count(*) || '' row(s), first '' || min(COALESCE(j->>''id'', j->>''goods_receipt_line_id'', j->>''line_id'', j->>''item_id'')) FROM (SELECT to_jsonb(r) AS j FROM %I r WHERE %s) q', t.name,
        (SELECT string_agg(format('%I = ''NaN''', c), ' OR ') FROM unnest(string_to_array(t.columns, ',')) AS c)) INTO v_bad;
      RAISE EXCEPTION 'Slice 10.4b stopped, nothing was changed: % holds an amount that is not a number (NaN): %. Correct it with the Owner''s approval and run the migration again', t.name, v_bad;
    END;
  END LOOP;
END $$;

-- 11. Fixed search_path for the guards of stock movements, costs, wastage, counts, adjustments and transfers (as 0770 did for bills, receipts and returns): stock and food cost are made of
--     their rows, and a TEMP goods_receipt_line of the caller let a movement pass as received.
DO $$ DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['inventory_check_count_adjustment_linked()', 'inventory_check_production_movement_linked()', 'inventory_check_purchase_return_movement_linked()',
    'inventory_check_receipt_movement_linked()', 'inventory_check_requisition_status_trigger()', 'inventory_check_settlement_finalised()',
    'inventory_check_stock_adjustment_complete()', 'inventory_check_stock_adjustment_decided()', 'inventory_check_stock_count_has_lines()',
    'inventory_check_stock_count_results()', 'inventory_check_transfer_has_lines()', 'inventory_check_transfer_movement_linked()',
    'inventory_check_wastage_line_approved()', 'inventory_guard_adjustment_reason()', 'inventory_guard_item_cost()', 'inventory_guard_item_cost_history()',
    'inventory_guard_stock_count_update()', 'inventory_guard_stock_transfer_update()', 'inventory_guard_wastage_update()',
    'inventory_lock_requisition_for_transfer_cancel()', 'inventory_refresh_requisition_after_transfer_cancel()', 'inventory_refuse_approval_item_excess()',
    'inventory_refuse_approval_item_kitchen_stock_up()', 'inventory_refuse_approval_item_receipt_movement()', 'inventory_stamp_ledger_seq()',
    'inventory_stamp_sale_movement_audit()', 'inventory_stamp_wastage_audit()', 'inventory_stock_count_line_update()', 'inventory_validate_stock_adjustment()',
    'inventory_validate_stock_adjustment_decision()', 'inventory_validate_stock_adjustment_line()', 'inventory_validate_stock_adjustment_posting()',
    'inventory_validate_stock_count_insert()', 'inventory_validate_stock_count_line_insert()', 'inventory_validate_stock_count_result()',
    'inventory_validate_stock_movement()', 'inventory_validate_stock_transfer_insert()', 'inventory_validate_stock_transfer_line()',
    'inventory_validate_stock_transfer_settlement()', 'inventory_validate_wastage()', 'inventory_validate_wastage_line()'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %I, pg_temp', f, current_schema());
  END LOOP;
END $$;

-- 12. A paper that the ledger posts gets no line after it was saved (security review of 10.4b): the checks of 4.2 and 4.3 looked at the sums only when the paper itself was written, so a line
--     could be added to a saved return or bill, and P3 or the stock followed it. Payment parts (0770), lines of wastage, adjustments and counts are closed already by their own guards.
-- 12a. The paper of a new line, or the receipt of a new bill, was written in this very transaction (its xmin; so these rows are not written under a SAVEPOINT, as the parts of 0770).
CREATE FUNCTION inventory_check_line_with_paper() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_xmin xid; v_line jsonb := to_jsonb(NEW);
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'purchase_return_line' THEN SELECT p.xmin INTO v_xmin FROM purchase_return p WHERE p.id = (v_line->>'purchase_return_id')::uuid;
    WHEN 'purchase_bill_line' THEN SELECT p.xmin INTO v_xmin FROM purchase_bill p WHERE p.id = (v_line->>'purchase_bill_id')::uuid;
    ELSE SELECT p.xmin INTO v_xmin FROM goods_receipt p WHERE p.id = (v_line->>'goods_receipt_id')::uuid;
  END CASE;
  IF v_xmin IS DISTINCT FROM pg_current_xact_id()::xid THEN
    RAISE EXCEPTION 'PAPER_IS_SAVED: a row of % is written only together with its paper', TG_TABLE_NAME;
  END IF;
  RETURN NULL;
END $$;
-- 12b. In that transaction the sums are looked at again for every line: SET CONSTRAINTS ... IMMEDIATE makes the check of the paper run early, and never again.
CREATE FUNCTION inventory_check_return_line_sums() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record; s record;
BEGIN
  SELECT p.return_number, p.goods_amount, p.discount_amount, p.tax_amount, p.return_value INTO r FROM purchase_return p WHERE p.id = NEW.purchase_return_id;
  SELECT sum(l.goods_amount) AS goods, sum(l.discount_amount) AS discount, sum(l.tax_amount) AS tax, sum(l.return_value) AS value INTO s
  FROM purchase_return_line l WHERE l.purchase_return_id = NEW.purchase_return_id;
  IF (s.goods, s.discount, s.tax, s.value) IS DISTINCT FROM (r.goods_amount, r.discount_amount, r.tax_amount, r.return_value) THEN
    RAISE EXCEPTION 'Purchase return %: it needs lines that add up to its amounts', r.return_number;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM item_cost_history c WHERE c.purchase_return_line_id = NEW.id) THEN
    RAISE EXCEPTION 'Purchase return %: every line needs its item cost row', r.return_number;
  END IF;
  RETURN NULL;
END $$;
CREATE FUNCTION inventory_check_bill_line_sums() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b record; s record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM goods_receipt_line l WHERE l.id = NEW.goods_receipt_line_id AND NEW.line_amount = round(l.pack_quantity * l.rate, 6)) THEN
    RAISE EXCEPTION 'Purchase bill line %: its amount is pack quantity × rate of its receipt line', NEW.goods_receipt_line_id;
  END IF;
  SELECT p.bill_number, p.items_amount, p.discount_amount, p.tax_amount, p.other_charges INTO b FROM purchase_bill p WHERE p.id = NEW.purchase_bill_id;
  SELECT sum(l.line_amount) AS items, sum(l.discount_share) AS discount, sum(l.tax_share) AS tax, sum(l.charges_share) AS charges INTO s
  FROM purchase_bill_line l WHERE l.purchase_bill_id = NEW.purchase_bill_id;
  IF (s.items, s.discount, s.tax, s.charges) IS DISTINCT FROM (b.items_amount, b.discount_amount, b.tax_amount, b.other_charges) THEN
    RAISE EXCEPTION 'Purchase bill %: the lines do not add up to the bill', b.bill_number;
  END IF;
  RETURN NULL;
END $$;
-- At the commit, after the older checks of the same row (triggers run in the order of their names).
CREATE CONSTRAINT TRIGGER purchase_return_line_sums AFTER INSERT ON purchase_return_line
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_return_line_sums();
CREATE CONSTRAINT TRIGGER purchase_bill_line_sums AFTER INSERT ON purchase_bill_line
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_bill_line_sums();
DO $$ DECLARE t text; f text;
BEGIN
  FOREACH t IN ARRAY ARRAY['purchase_return_line', 'purchase_bill_line', 'goods_receipt_line', 'purchase_bill'] LOOP
    EXECUTE format('CREATE CONSTRAINT TRIGGER %I AFTER INSERT ON %I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_line_with_paper()', t || '_paper', t);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['inventory_check_line_with_paper()', 'inventory_check_return_line_sums()', 'inventory_check_bill_line_sums()'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %I, pg_temp', f, current_schema());
  END LOOP;
END $$;

-- Down Migration
-- Refuses (and changes nothing) once such an entry or skip exists, a month was closed, the tax setting was changed, or the new account was used or edited: accounting records are never
-- deleted. Otherwise it restores the schema before it exactly; the account this migration itself added, never used, goes with it (its audit row stays). Recovery with data: go forward.
LOCK TABLE acc_account, acc_entry, acc_entry_line, acc_source_skip, acc_month, acc_month_close, acc_purchase_tax_setting, acc_audit IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM acc_entry WHERE kind = 'AUTO' AND source_kind <> 'POS_DAY') OR EXISTS (SELECT 1 FROM acc_source_skip WHERE source_kind <> 'POS_DAY')
     OR EXISTS (SELECT 1 FROM acc_month_close) OR EXISTS (SELECT 1 FROM acc_purchase_tax_setting) OR EXISTS (SELECT 1 FROM acc_audit WHERE action = 'PURCHASE_TAX_SET')
     OR EXISTS (SELECT 1 FROM acc_account a WHERE a.system_key = 'PURCHASE_TAX_CLAIM' AND (a.updated_at <> a.created_at OR EXISTS (SELECT 1 FROM acc_entry_line l WHERE l.account_id = a.id))) THEN
    RAISE EXCEPTION 'Rollback of slice 10.4b refused: an entry of purchase or stock, a closed month, the tax setting or the tax account is in use and is never deleted';
  END IF;
END $$;
DO $$ DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['inventory_check_count_adjustment_linked()', 'inventory_check_production_movement_linked()', 'inventory_check_purchase_return_movement_linked()',
    'inventory_check_receipt_movement_linked()', 'inventory_check_requisition_status_trigger()', 'inventory_check_settlement_finalised()',
    'inventory_check_stock_adjustment_complete()', 'inventory_check_stock_adjustment_decided()', 'inventory_check_stock_count_has_lines()',
    'inventory_check_stock_count_results()', 'inventory_check_transfer_has_lines()', 'inventory_check_transfer_movement_linked()',
    'inventory_check_wastage_line_approved()', 'inventory_guard_adjustment_reason()', 'inventory_guard_item_cost()', 'inventory_guard_item_cost_history()',
    'inventory_guard_stock_count_update()', 'inventory_guard_stock_transfer_update()', 'inventory_guard_wastage_update()',
    'inventory_lock_requisition_for_transfer_cancel()', 'inventory_refresh_requisition_after_transfer_cancel()', 'inventory_refuse_approval_item_excess()',
    'inventory_refuse_approval_item_kitchen_stock_up()', 'inventory_refuse_approval_item_receipt_movement()', 'inventory_stamp_ledger_seq()',
    'inventory_stamp_sale_movement_audit()', 'inventory_stamp_wastage_audit()', 'inventory_stock_count_line_update()', 'inventory_validate_stock_adjustment()',
    'inventory_validate_stock_adjustment_decision()', 'inventory_validate_stock_adjustment_line()', 'inventory_validate_stock_adjustment_posting()',
    'inventory_validate_stock_count_insert()', 'inventory_validate_stock_count_line_insert()', 'inventory_validate_stock_count_result()',
    'inventory_validate_stock_movement()', 'inventory_validate_stock_transfer_insert()', 'inventory_validate_stock_transfer_line()',
    'inventory_validate_stock_transfer_settlement()', 'inventory_validate_wastage()', 'inventory_validate_wastage_line()'] LOOP
    EXECUTE format('ALTER FUNCTION %s RESET search_path', f);
  END LOOP;
END $$;
DO $$ DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['acc_entry_line', 'goods_receipt_line', 'item_cost', 'item_cost_history', 'item_master', 'pack_variant', 'purchase_bill', 'purchase_bill_line',
    'purchase_record', 'purchase_return', 'purchase_return_line', 'stock_adjustment_line', 'stock_adjustment_posting', 'stock_count_line', 'stock_count_result',
    'stock_movement', 'stock_transfer_line', 'stock_transfer_settlement', 'supplier_opening_balance', 'supplier_payment', 'wastage_entry', 'wastage_line'] LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_no_nan');
  END LOOP;
END $$;
DROP TRIGGER purchase_return_line_sums ON purchase_return_line;
DROP TRIGGER purchase_bill_line_sums ON purchase_bill_line;
DROP TRIGGER purchase_return_line_paper ON purchase_return_line;
DROP TRIGGER purchase_bill_line_paper ON purchase_bill_line;
DROP TRIGGER goods_receipt_line_paper ON goods_receipt_line;
DROP TRIGGER purchase_bill_paper ON purchase_bill;
DROP FUNCTION inventory_check_line_with_paper();
DROP FUNCTION inventory_check_return_line_sums();
DROP FUNCTION inventory_check_bill_line_sums();
ALTER TABLE acc_account DISABLE TRIGGER acc_account_no_delete;
DELETE FROM acc_account WHERE system_key = 'PURCHASE_TAX_CLAIM';
ALTER TABLE acc_account ENABLE TRIGGER acc_account_no_delete;
ALTER TABLE acc_account DROP CONSTRAINT acc_account_system_key_check, ADD CONSTRAINT acc_account_system_key_check CHECK (system_key IN ('COUNTER_CASH', 'OFFICE_CASH', 'CARD_CLEARING', 'RIDER_CASH',
  'CUSTOMERS', 'RIDER_DEBT', 'STOCK', 'CASH_TO_SORT', 'BANK_TO_SORT', 'SUPPLIERS', 'SALES_TAX', 'OWNER_CAPITAL', 'OWNER_DRAWINGS', 'PAST_PROFIT', 'SALES', 'DELIVERY_INCOME',
  'DISCOUNT', 'REFUND', 'FOOD_USED', 'WASTAGE', 'PURCHASE_TAX', 'CASH_DIFFERENCE'));
CREATE OR REPLACE FUNCTION acc_guard_month() RETURNS trigger LANGUAGE plpgsql AS $$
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
    -- 10.3: a business day of the month that is still open or has no entry yet would find its month locked.
    IF EXISTS (SELECT 1 FROM acc_pending_days(OLD.branch_id) p WHERE p.business_date BETWEEN OLD.start_date AND OLD.end_date) THEN
      RAISE EXCEPTION 'MONTH_HAS_UNPOSTED: a business day of this month has no entry yet';
    END IF;
    NEW.reason := NULL;
  ELSE
    IF actor_role <> 'OWNER' THEN
      RAISE EXCEPTION 'ACC_OWNER_ONLY: only an Owner reopens a locked month';
    END IF;
    IF EXISTS (SELECT 1 FROM acc_entry e JOIN acc_entry_state s ON s.id = e.id
               WHERE e.branch_id = OLD.branch_id AND e.kind = 'OPENING' AND e.entry_date > OLD.end_date AND s.state <> 'REVERSED') THEN
      RAISE EXCEPTION 'MONTH_BEFORE_START: the books begin after this month; it stays locked';
    END IF;
    IF NEW.reason IS NULL THEN
      RAISE EXCEPTION 'Month: a reopening needs its reason';
    END IF;
  END IF;
  NEW.changed_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION acc_write_audit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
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
    WHEN 'acc_link' THEN
      act := CASE TG_OP WHEN 'INSERT' THEN 'LINK_CREATE' ELSE 'LINK_UPDATE' END;
      actor := (after_row->>'updated_by')::uuid;
      at_time := (after_row->>'updated_at')::timestamptz;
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
CREATE OR REPLACE FUNCTION inventory_accounts_stock_read(p_branch_id text, p_start date, p_known timestamptz)
RETURNS TABLE (item_id uuid, item_code text, item_name text, location_id uuid, location_name text, quantity numeric, unit_cost numeric, cost_source text,
  value numeric) LANGUAGE sql STABLE AS $$
  WITH t AS (SELECT p_start::timestamp AT TIME ZONE 'Asia/Karachi' AS at),
  late AS (
    SELECT sm.id, 'RECEIPT' AS part, COALESCE(h.line_value, round(gl.pack_quantity * gl.rate, 6)) AS cost
    FROM t JOIN stock_movement sm ON sm.created_at >= t.at AND sm.created_at <= p_known AND sm.movement_type = 'RECEIPT'
    JOIN goods_receipt_line gl ON gl.stock_movement_id = sm.id JOIN goods_receipt gr ON gr.id = gl.goods_receipt_id
    LEFT JOIN item_cost_history h ON h.goods_receipt_line_id = gl.id
    WHERE gr.receipt_date < p_start
    UNION ALL
    SELECT sm.id, 'RETURN', -rl.cost_value
    FROM t JOIN stock_movement sm ON sm.created_at >= t.at AND sm.created_at <= p_known AND sm.movement_type = 'PURCHASE_RETURN'
    JOIN purchase_return_line rl ON rl.stock_movement_id = sm.id JOIN purchase_return r ON r.id = rl.purchase_return_id
    WHERE r.return_date < p_start
    UNION ALL
    SELECT r.adjustment_movement_id, 'COUNT', NULL
    FROM t JOIN stock_count_result r ON r.created_at >= t.at AND r.created_at <= p_known
    JOIN stock_count_line cl ON cl.id = r.stock_count_line_id JOIN stock_count c ON c.id = cl.stock_count_id
    WHERE c.business_date < p_start AND r.adjustment_movement_id IS NOT NULL
  ), items AS (
    SELECT im.id, im.item_code, im.item_name, im.default_price,
           (SELECT h.avg_after FROM item_cost_history h WHERE h.branch_id = im.branch_id AND h.item_id = im.id AND h.created_at < t.at
            ORDER BY h.created_at DESC, h.id DESC LIMIT 1) AS avg_cost
    FROM t CROSS JOIN item_master im WHERE im.branch_id = p_branch_id
  ), places AS (
    SELECT sm.item_id, sm.location_id, sum(sm.quantity_delta) AS quantity,
           COALESCE(sum(sm.quantity_delta) FILTER (WHERE sm.created_at < t.at), 0) AS at_start,
           COALESCE(sum(sm.quantity_delta) FILTER (WHERE sm.created_at >= t.at AND l.part = 'COUNT'), 0) AS counted,
           COALESCE(sum(sm.quantity_delta) FILTER (WHERE sm.created_at >= t.at AND l.part = 'RECEIPT'), 0) AS received,
           COALESCE(sum(l.cost) FILTER (WHERE sm.created_at >= t.at AND l.part = 'RECEIPT'), 0) AS received_cost,
           COALESCE(sum(l.cost) FILTER (WHERE sm.created_at >= t.at AND l.part = 'RETURN'), 0) AS returned_cost
    FROM t CROSS JOIN stock_movement sm LEFT JOIN late l ON l.id = sm.id
    WHERE sm.item_id IN (SELECT id FROM items) AND (sm.created_at < t.at OR l.id IS NOT NULL)
    GROUP BY sm.item_id, sm.location_id
    UNION ALL
    SELECT tl.item_id, NULL, sum(tl.sent_quantity), sum(tl.sent_quantity), 0, 0, 0, 0
    FROM t CROSS JOIN stock_transfer tr JOIN stock_transfer_line tl ON tl.stock_transfer_id = tr.id
    WHERE tl.item_id IN (SELECT id FROM items) AND tr.created_at < t.at AND (tr.status = 'SENT' OR tr.updated_at >= t.at)
    GROUP BY tl.item_id, tr.from_location_id, tr.to_location_id
  ), rated AS (
    SELECT p.*, i.item_code, i.item_name,
           COALESCE(i.avg_cost, i.default_price, sum(p.received_cost) OVER (PARTITION BY p.item_id) / NULLIF(sum(p.received) OVER (PARTITION BY p.item_id), 0)) AS rate,
           CASE WHEN i.avg_cost IS NOT NULL THEN 'AVERAGE' WHEN i.default_price IS NOT NULL THEN 'DEFAULT'
                WHEN sum(p.received) OVER (PARTITION BY p.item_id) > 0 THEN 'RECEIPT' END AS source
    FROM places p JOIN items i ON i.id = p.item_id
  ), valued AS (
    -- parts = every part at its own cost; mixed = one rate for all that was there. The mixed one stands in when the start
    -- quantity was below zero, or when a count difference at the rate of T would take away all the stock is worth, or more, although some is left.
    SELECT r.*, (r.at_start + r.counted) * r.rate + r.received_cost + r.returned_cost AS parts,
           r.quantity * (greatest(r.at_start, 0) * r.rate + r.received_cost) / NULLIF(greatest(r.at_start, 0) + r.received, 0) AS mixed
    FROM rated r
  )
  SELECT v.item_id, v.item_code, v.item_name, v.location_id, l.name, v.quantity, round(v.rate, 6), v.source,
         CASE WHEN v.quantity > 0 THEN round(CASE WHEN v.at_start < 0 OR v.parts <= 0 THEN COALESCE(v.mixed, v.parts) ELSE v.parts END, 2) END
  FROM valued v LEFT JOIN stock_location l ON l.id = v.location_id
  WHERE v.quantity <> 0
$$;
DO $$ DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['acc_guard_month()',
    'acc_write_audit()',
    'inventory_accounts_stock_read(text, date, timestamptz)'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %I, pg_temp', f, current_schema());
  END LOOP;
END $$;
DROP FUNCTION acc_close_month(text, uuid, uuid, uuid[]);
DROP FUNCTION acc_check_month_lock(text, date, date);
DROP FUNCTION acc_month_figures(text, uuid, timestamptz);
DROP FUNCTION acc_sort_pairs(text);
DROP FUNCTION acc_post_event(text, text, uuid, text);
DROP FUNCTION acc_event_lines(text, text, uuid, text);
DROP FUNCTION acc_pending_events(text);
DROP FUNCTION acc_event_day(text, date, date);
DROP FUNCTION inventory_accounts_stock_days_read(text, date, date);
DROP FUNCTION inventory_accounts_supplier_days_read(text, date, date, timestamptz);
DROP FUNCTION inventory_accounts_month_read(text, date, date, timestamptz);
DROP FUNCTION inventory_accounts_event_read(text, text, uuid, text);
DROP FUNCTION inventory_accounts_events_read(text, date, timestamptz);
ALTER TABLE acc_month DROP COLUMN close_id;
DROP TABLE acc_month_close;
DROP TABLE acc_purchase_tax_setting;
DROP FUNCTION acc_guard_purchase_tax_setting();
DROP FUNCTION acc_purchase_tax_claimed(text, timestamptz);
ALTER TABLE acc_audit DROP CONSTRAINT acc_audit_action_check;
ALTER TABLE acc_audit ADD CONSTRAINT acc_audit_action_check CHECK (action IN ('ACCOUNT_CREATE', 'ACCOUNT_UPDATE', 'YEAR_CREATE', 'MONTH_LOCK', 'MONTH_REOPEN', 'ENTRY_CREATE',
  'ENTRY_APPROVE', 'ENTRY_REJECT', 'FILE_ADD', 'LINK_CREATE', 'LINK_UPDATE'));
