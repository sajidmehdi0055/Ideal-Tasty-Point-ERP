-- Up Migration
-- Mahir parity slice 10.2, opening balances (docs/engineering/mahir-10.2-opening-balances-contract.md; owner answers PKQ-192,
-- 251, 252, 253). Additive: two nullable columns (acc_entry.cut_off_at, acc_account.money_kind), a wider line number, and
-- read functions owned by POS and Inventory. No existing row is written or changed. Three guards of 10.1 are re-created
-- from their text in 202612310500 with the marked additions; the down migration puts the old text back.

-- 1. The moment up to which the lists of the other modules are inside the opening entry (10.1 contract 5.5).
ALTER TABLE acc_entry ADD COLUMN cut_off_at timestamptz;
ALTER TABLE acc_entry ADD CONSTRAINT acc_entry_cut_off CHECK ((kind = 'OPENING') = (cut_off_at IS NOT NULL));
CREATE INDEX acc_entry_opening_idx ON acc_entry (branch_id, entry_number DESC) WHERE kind = 'OPENING';

-- 2. What a money account of the Owner is: a cash box, a bank account or a wallet (PKQ-252); NULL = no money account.
--    Counter cash and office cash are known by their system key and carry no mark. Typed, may be changed.
ALTER TABLE acc_account ADD COLUMN money_kind text CONSTRAINT acc_account_money_kind_check CHECK (money_kind IN ('CASH', 'BANK', 'WALLET'));
ALTER TABLE acc_account ADD CONSTRAINT acc_account_money_kind_asset
  CHECK (money_kind IS NULL OR (account_group = 'ASSET' AND system_key IS NULL AND party_kind IS NULL AND hand_allowed));

-- 3. One line per customer, supplier and rider: an opening entry (and its reversal) may be long; every other entry keeps
--    the 200 lines of 10.1 (line guard below).
ALTER TABLE acc_entry_line DROP CONSTRAINT acc_entry_line_line_no_check;
ALTER TABLE acc_entry_line ADD CONSTRAINT acc_entry_line_line_no_check CHECK (line_no BETWEEN 1 AND 5000);

-- 4. True when every transaction that took its id before this one has ended (the settle rule of slice 6.3): then no record
--    stamped before this transaction began can still appear. Asked in its own statement, before the figures are read.
CREATE FUNCTION acc_writers_settled() RETURNS boolean LANGUAGE plpgsql VOLATILE AS $$
DECLARE v_xid xid8 := pg_current_xact_id(); v_settled boolean;
BEGIN
  SELECT pg_snapshot_xmin(pg_current_snapshot()) >= v_xid INTO v_settled;
  RETURN v_settled;
END $$;

-- 5. Guards of 10.1 with the rules of the opening entry.
CREATE OR REPLACE FUNCTION acc_guard_entry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target record; reversed_kind text; reversed_date date; previous record;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'The ledger is written only in READ COMMITTED transactions (now %)', current_setting('transaction_isolation');
  END IF;
  IF NEW.kind IN ('SORT', 'YEAR_CLOSE') THEN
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
    IF NEW.kind IN ('OPENING', 'REVERSAL') THEN
      -- 10.2: whether the books have begun must not change under either. Taken before any month row.
      PERFORM acc_lock('acc_opening:' || NEW.branch_id);
    END IF;
    IF NEW.kind = 'REVERSAL' THEN
      -- 10.2: the reversal of an opening entry stands on the opening's own day, so no day shows both openings. Before the
      -- books have begun (no live opening entry) every reversal stands on the day of its entry, so a practice entry leaves
      -- nothing behind in a later month; after that, today (10.1 rule 6).
      SELECT e.kind, e.entry_date INTO reversed_kind, reversed_date FROM acc_entry e WHERE e.id = NEW.reverses_entry_id AND e.branch_id = NEW.branch_id;
      NEW.entry_date := CASE WHEN reversed_kind = 'OPENING' OR (reversed_date IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM acc_entry e JOIN acc_entry_state s ON s.id = e.id WHERE e.branch_id = NEW.branch_id AND e.kind = 'OPENING' AND s.state <> 'REVERSED'))
        THEN reversed_date ELSE acc_today() END;
    END IF;
    IF 'OPENING' IN (NEW.kind, reversed_kind) AND NEW.created_role <> 'OWNER' THEN
      RAISE EXCEPTION 'ACC_OWNER_ONLY: only an Owner writes or corrects the opening balances';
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
  IF NEW.kind = 'OPENING' THEN
    -- The start day: the first day of the first month that is not locked. Earlier months are held until commit; after
    -- that acc_guard_month refuses to reopen them.
    PERFORM 1 FROM acc_month m WHERE m.branch_id = NEW.branch_id AND m.start_date < NEW.entry_date ORDER BY m.start_date FOR SHARE;
    IF NOT EXISTS (SELECT 1 FROM acc_month m WHERE m.branch_id = NEW.branch_id AND m.start_date = NEW.entry_date)
       OR EXISTS (SELECT 1 FROM acc_month m WHERE m.branch_id = NEW.branch_id AND m.start_date < NEW.entry_date AND m.status = 'OPEN') THEN
      RAISE EXCEPTION 'OPENING_DATE_INVALID: the opening entry stands on the first day of the first open month';
    END IF;
    IF NEW.entry_date > acc_today() THEN
      RAISE EXCEPTION 'OPENING_TOO_EARLY: the start day has not come yet';
    END IF;
    IF EXISTS (SELECT 1 FROM acc_entry e JOIN acc_entry_state s ON s.id = e.id
               WHERE e.branch_id = NEW.branch_id AND e.kind = 'OPENING' AND s.state <> 'REVERSED') THEN
      RAISE EXCEPTION 'OPENING_EXISTS: the branch already has its opening entry';
    END IF;
    IF EXISTS (SELECT 1 FROM acc_entry e JOIN acc_entry_state s ON s.id = e.id
               WHERE e.branch_id = NEW.branch_id AND e.entry_date < NEW.entry_date AND e.kind <> 'REVERSAL' AND s.state NOT IN ('REVERSED', 'REJECTED')) THEN
      RAISE EXCEPTION 'ENTRIES_BEFORE_START: an entry dated before the start day still counts';
    END IF;
    IF NEW.cut_off_at IS NULL OR NEW.cut_off_at > now() OR NEW.cut_off_at < (NEW.entry_date::timestamp AT TIME ZONE 'Asia/Karachi') THEN
      RAISE EXCEPTION 'OPENING_CUT_OFF_INVALID: the cut-off lies between the beginning of the start day and now';
    END IF;
    -- Once automatic entries exist they were posted against the first cut-off: a corrected opening keeps it.
    SELECT e.cut_off_at, e.entry_date INTO previous FROM acc_entry e WHERE e.branch_id = NEW.branch_id AND e.kind = 'OPENING'
    ORDER BY e.entry_number DESC LIMIT 1;
    IF FOUND AND (previous.cut_off_at <> NEW.cut_off_at OR previous.entry_date <> NEW.entry_date)
       AND EXISTS (SELECT 1 FROM acc_entry e WHERE e.branch_id = NEW.branch_id AND e.kind = 'AUTO') THEN
      RAISE EXCEPTION 'OPENING_CUT_OFF_FIXED: automatic entries exist, the corrected opening keeps the day and cut-off of the first one';
    END IF;
    IF NOT acc_writers_settled() THEN
      RAISE EXCEPTION 'OPENING_WRITERS_RUNNING: a record begun earlier is still being saved; try again';
    END IF;
  END IF;
  INSERT INTO acc_doc_counter AS c (branch_id, series, last_number) VALUES (NEW.branch_id, NEW.series, 1)
  ON CONFLICT (branch_id, series) DO UPDATE SET last_number = c.last_number + 1
  RETURNING c.last_number INTO NEW.entry_number;
  RETURN NEW;
END $$;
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
CREATE OR REPLACE FUNCTION acc_guard_entry_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE entry record; account record;
BEGIN
  SELECT e.branch_id, e.kind, e.created_tx INTO entry FROM acc_entry e WHERE e.id = NEW.entry_id;
  IF entry.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'Entry line: the entry must be of the branch';
  END IF;
  IF entry.created_tx <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'Entry line: a line is written only together with its entry';
  END IF;
  SELECT a.active, a.hand_allowed, a.party_kind, a.account_group INTO account FROM acc_account a WHERE a.id = NEW.account_id AND a.branch_id = NEW.branch_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ACCOUNT_NOT_FOUND: the account must be of the branch';
  END IF;
  IF NEW.line_no > 200 AND entry.kind NOT IN ('OPENING', 'REVERSAL') THEN
    RAISE EXCEPTION 'Entry line: an entry has at most 200 lines';
  END IF;
  IF entry.kind = 'OPENING' AND (NOT account.active OR account.account_group NOT IN ('ASSET', 'LIABILITY', 'OWNER')) THEN
    RAISE EXCEPTION 'OPENING_ACCOUNT: an opening line stands on an active asset, liability or owner account';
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

-- 6. POS read contract (POS-owned, SELECT only). The last business day dated before p_start: still open → open_day_date is
--    set; closed_at = the moment the figures below stand at (NULL: no business day before p_start).
CREATE FUNCTION pos_accounts_last_close_read(p_branch_id text, p_start date)
RETURNS TABLE (closed_at timestamptz, open_day_date date) LANGUAGE sql STABLE AS $$
  SELECT max(d.closed_at), min(d.business_date) FILTER (WHERE d.status = 'OPEN')
  FROM pos_business_day d WHERE d.branch_id = p_branch_id AND d.business_date < p_start
$$;

-- What the counter side holds at that close: COUNTER_CASH = the last shift's counted cash of every counter; CUSTOMER > 0 he
-- owes, < 0 his advance; RIDER_CASH and RIDER_DEBT as the day report's R4_riders. An old balance typed for a customer
-- (OPENING) counts when it was written up to p_known, also after the close. Only amounts other than 0.
CREATE FUNCTION pos_accounts_opening_read(p_branch_id text, p_start date, p_known timestamptz)
RETURNS TABLE (part text, party_id uuid, party_name text, amount numeric) LANGUAGE sql STABLE AS $$
  WITH t AS (SELECT COALESCE(c.closed_at, '-infinity'::timestamptz) AS at FROM pos_accounts_last_close_read(p_branch_id, p_start) c),
  parts AS (
    SELECT 'COUNTER_CASH'::text AS part, NULL::uuid AS party_id, NULL::text AS party_name, sum(s.counted_cash) AS amount
    FROM (SELECT DISTINCT ON (s.pos_counter_id) s.counted_cash
          FROM pos_shift s JOIN pos_business_day d ON d.id = s.business_day_id
          WHERE s.branch_id = p_branch_id AND d.business_date < p_start AND s.status = 'CLOSED'
          ORDER BY s.pos_counter_id, s.opened_at DESC, s.id DESC) s
    UNION ALL
    SELECT 'CUSTOMER', c.id, c.name, sum(l.amount)
    FROM t JOIN pos_customer_ledger l ON l.branch_id = p_branch_id AND (l.created_at <= t.at OR (l.kind = 'OPENING' AND l.created_at <= p_known))
    JOIN pos_customer c ON c.id = l.customer_id
    GROUP BY c.id, c.name
    UNION ALL
    SELECT 'RIDER_CASH', r.id, r.name,
      (SELECT COALESCE(sum(h.amount_due), 0) FROM pos_rider_handover h
       WHERE h.rider_id = r.id AND h.due_at - make_interval(mins => h.return_minutes) <= t.at
         AND (h.status = 'OUT' OR COALESCE(h.settled_at, h.closed_at) > t.at))
      + (SELECT COALESCE(sum(s.change_amount), 0) FROM pos_rider_slip s
         WHERE s.rider_id = r.id AND s.change_amount > 0 AND s.handed_at <= t.at AND (s.change_returned_at IS NULL OR s.change_returned_at > t.at)
           AND NOT EXISTS (SELECT 1 FROM pos_rider_writeoff_line wl JOIN pos_rider_writeoff w ON w.id = wl.writeoff_id
                           WHERE wl.slip_id = s.id AND w.created_at <= t.at))
    FROM t JOIN pos_rider r ON r.branch_id = p_branch_id
    UNION ALL
    SELECT 'RIDER_DEBT', r.id, r.name,
      (SELECT COALESCE(sum(w.orders_total + w.change_total), 0) FROM pos_rider_writeoff w WHERE w.rider_id = r.id AND w.created_at <= t.at)
      - (SELECT COALESCE(sum(p.amount), 0) FROM pos_rider_debt_payment p WHERE p.rider_id = r.id AND p.created_at <= t.at)
    FROM t JOIN pos_rider r ON r.branch_id = p_branch_id)
  SELECT p.part, p.party_id, p.party_name, p.amount::numeric(18,2) FROM parts p WHERE p.amount <> 0
$$;

-- 7. Inventory read contract (Inventory-owned, SELECT only). Supplier balances of supplier_ledger_line (a cheque counts when
--    cleared, PKQ-158) from records dated before p_start and written up to p_known; the opening balance in force is the
--    newest version written up to p_known. > 0 we owe, < 0 the supplier owes us. Only balances other than 0.
CREATE FUNCTION inventory_accounts_supplier_read(p_branch_id text, p_start date, p_known timestamptz)
RETURNS TABLE (supplier_id uuid, supplier_name text, amount numeric) LANGUAGE sql STABLE AS $$
  SELECT x.supplier_id, sm.name, sum(x.amount)::numeric(18,2)
  FROM (
    SELECT l.supplier_id, l.balance_delta AS amount FROM supplier_ledger_line l
    WHERE l.branch_id = p_branch_id AND l.kind <> 'OPENING' AND l.entry_date < p_start AND l.happened_at <= p_known
    UNION ALL
    SELECT o.supplier_id, o.amount FROM (
      SELECT DISTINCT ON (b.supplier_id) b.supplier_id, b.amount FROM supplier_opening_balance b
      WHERE b.branch_id = p_branch_id AND b.created_at <= p_known ORDER BY b.supplier_id, b.version_no DESC) o
  ) x JOIN supplier_master sm ON sm.id = x.supplier_id
  GROUP BY x.supplier_id, sm.name HAVING sum(x.amount) <> 0
$$;

-- Stock at the beginning of p_start, one row per item and place (location_id NULL: on the way between places), with the
-- rate and rounding of the Stock value report (6.1 D-1 to D-5). Added to it, when written up to p_known: goods received
-- on a receipt dated before p_start, and the differences of a count made for a day before p_start (4.7). unit_cost NULL =
-- no rate; value NULL = no rate or a minus quantity: both are listed by the caller, never taken as 0.
CREATE FUNCTION inventory_accounts_stock_read(p_branch_id text, p_start date, p_known timestamptz)
RETURNS TABLE (item_id uuid, item_code text, item_name text, location_id uuid, location_name text, quantity numeric, unit_cost numeric, cost_source text,
  value numeric) LANGUAGE sql STABLE AS $$
  WITH t AS (SELECT p_start::timestamp AT TIME ZONE 'Asia/Karachi' AS at),
  late_receipt AS (
    SELECT gl.id AS goods_receipt_line_id, gl.stock_movement_id
    FROM t JOIN stock_movement sm ON sm.created_at >= t.at AND sm.created_at <= p_known AND sm.movement_type = 'RECEIPT'
    JOIN goods_receipt_line gl ON gl.stock_movement_id = sm.id JOIN goods_receipt gr ON gr.id = gl.goods_receipt_id
    WHERE gr.receipt_date < p_start
  ), late AS (
    SELECT stock_movement_id FROM late_receipt
    UNION ALL
    SELECT r.adjustment_movement_id FROM t JOIN stock_count_result r ON r.created_at >= t.at AND r.created_at <= p_known
    JOIN stock_count_line cl ON cl.id = r.stock_count_line_id JOIN stock_count c ON c.id = cl.stock_count_id
    WHERE c.business_date < p_start AND r.adjustment_movement_id IS NOT NULL
  ), items AS (
    SELECT im.id, im.item_code, im.item_name, im.default_price,
           (SELECT h.avg_after FROM item_cost_history h WHERE h.branch_id = im.branch_id AND h.item_id = im.id
              AND (h.created_at < t.at OR (h.created_at <= p_known AND h.goods_receipt_line_id IN (SELECT goods_receipt_line_id FROM late_receipt)))
            ORDER BY h.created_at DESC, h.id DESC LIMIT 1) AS avg_cost
    FROM t CROSS JOIN item_master im WHERE im.branch_id = p_branch_id
  ), places AS (
    SELECT sm.item_id, sm.location_id, sum(sm.quantity_delta) AS quantity
    FROM t CROSS JOIN stock_movement sm
    WHERE sm.item_id IN (SELECT id FROM items)
      AND (sm.created_at < t.at OR (sm.created_at <= p_known AND sm.id IN (SELECT stock_movement_id FROM late)))
    GROUP BY sm.item_id, sm.location_id
    UNION ALL
    SELECT tl.item_id, NULL, sum(tl.sent_quantity)
    FROM t CROSS JOIN stock_transfer tr JOIN stock_transfer_line tl ON tl.stock_transfer_id = tr.id
    WHERE tl.item_id IN (SELECT id FROM items) AND tr.created_at < t.at AND (tr.status = 'SENT' OR tr.updated_at >= t.at)
    GROUP BY tl.item_id, tr.from_location_id, tr.to_location_id
  )
  SELECT i.id, i.item_code, i.item_name, p.location_id, l.name, p.quantity, COALESCE(i.avg_cost, i.default_price),
         CASE WHEN i.avg_cost IS NOT NULL THEN 'AVERAGE' WHEN i.default_price IS NOT NULL THEN 'DEFAULT' END,
         CASE WHEN p.quantity > 0 THEN round(p.quantity * COALESCE(i.avg_cost, i.default_price), 2) END
  FROM places p JOIN items i ON i.id = p.item_id LEFT JOIN stock_location l ON l.id = p.location_id
  WHERE p.quantity <> 0
$$;

-- Fixed search_path (a TEMP table never stands in for a real one) and no EXECUTE for PUBLIC.
DO $$ DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['acc_writers_settled()', 'pos_accounts_last_close_read(text, date)', 'pos_accounts_opening_read(text, date, timestamptz)',
    'inventory_accounts_supplier_read(text, date, timestamptz)', 'inventory_accounts_stock_read(text, date, timestamptz)'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %I, pg_temp', f, current_schema());
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;

-- Down Migration
-- Refuses (and changes nothing) once an opening entry or a marked money account exists: accounting records are never
-- deleted, and without cut_off_at an opening entry has lost what it covers.
LOCK TABLE acc_entry, acc_entry_line, acc_account IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM acc_entry WHERE kind = 'OPENING') OR EXISTS (SELECT 1 FROM acc_account WHERE money_kind IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of slice 10.2 refused: an opening entry or a money account exists and is never deleted';
  END IF;
END $$;
DROP FUNCTION inventory_accounts_stock_read(text, date, timestamptz);
DROP FUNCTION inventory_accounts_supplier_read(text, date, timestamptz);
DROP FUNCTION pos_accounts_opening_read(text, date, timestamptz);
DROP FUNCTION pos_accounts_last_close_read(text, date);
CREATE OR REPLACE FUNCTION acc_guard_entry() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE OR REPLACE FUNCTION acc_guard_entry_line() RETURNS trigger LANGUAGE plpgsql AS $$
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
DROP FUNCTION acc_writers_settled();
ALTER TABLE acc_entry_line DROP CONSTRAINT acc_entry_line_line_no_check;
ALTER TABLE acc_entry_line ADD CONSTRAINT acc_entry_line_line_no_check CHECK (line_no BETWEEN 1 AND 200);
ALTER TABLE acc_account DROP CONSTRAINT acc_account_money_kind_asset, DROP COLUMN money_kind;
DROP INDEX acc_entry_opening_idx;
ALTER TABLE acc_entry DROP CONSTRAINT acc_entry_cut_off, DROP COLUMN cut_off_at;
