-- Up Migration
-- Mahir parity slice 10.3, entries from the counter (docs/engineering/mahir-10.3-counter-entries-contract.md; owner answers PKQ-192,
-- 253, 254). Additive: one table (acc_link), one view (acc_to_sort_line), read functions owned by POS, and the posting
-- function. No POS table, rule or row is changed and no existing row is written. Three guards and the audit writer of 10.1 /
-- 10.2 are re-created from their text in 202612310720 / 202612310500 with the parts marked 10.3; the down migration puts them back.

-- 1. Links: an expense head of the counter -> an account; an ONLINE / BANK payment method -> a bank or wallet account. CASH, CARD
--    and CREDIT are not linked (counter cash, CARD_CLEARING, the customer). No row or account_id NULL: not linked, the
--    amount goes to a "to sort" account. A change counts for days posted after it.
CREATE TABLE acc_link (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  expense_head_id uuid,
  payment_method_id uuid,
  method_kind text CHECK (method_kind IN ('ONLINE', 'BANK')),
  account_id uuid,
  updated_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT acc_link_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT acc_link_head_unique UNIQUE (expense_head_id),
  CONSTRAINT acc_link_method_unique UNIQUE (payment_method_id),
  CONSTRAINT acc_link_one_source CHECK (num_nonnulls(expense_head_id, payment_method_id) = 1 AND (payment_method_id IS NULL) = (method_kind IS NULL)),
  CONSTRAINT acc_link_head_fk FOREIGN KEY (expense_head_id, branch_id) REFERENCES pos_expense_head (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT acc_link_method_fk FOREIGN KEY (payment_method_id, branch_id, method_kind) REFERENCES pos_payment_method (id, branch_id, kind) ON DELETE RESTRICT,
  CONSTRAINT acc_link_account_fk FOREIGN KEY (account_id, branch_id) REFERENCES acc_account (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX acc_link_account_idx ON acc_link (account_id) WHERE account_id IS NOT NULL;

-- May this account take that link? Asked when the link is written and again when a day is posted (the account may have been
-- switched off or lost its bank mark since: then the amount goes to "to sort").
CREATE FUNCTION acc_link_fits(p_account_id uuid, p_is_method boolean) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM acc_account a WHERE a.id = p_account_id AND a.active AND a.hand_allowed AND a.party_kind IS NULL
    AND CASE WHEN p_is_method THEN a.money_kind IN ('BANK', 'WALLET')
        ELSE a.money_kind IS NULL AND (a.account_group IN ('EXPENSE', 'FOOD_COST') OR (a.account_group = 'ASSET' AND a.system_key IS NULL)
          OR a.system_key = 'OWNER_DRAWINGS') END)
$$;

CREATE FUNCTION acc_guard_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - ARRAY['account_id', 'updated_by', 'updated_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['account_id', 'updated_by', 'updated_at']) THEN
    RAISE EXCEPTION 'Link: only its account changes';
  END IF;
  PERFORM acc_actor_role(NEW.updated_by, NEW.branch_id);
  IF NEW.account_id IS NOT NULL THEN
    PERFORM 1 FROM acc_account a WHERE a.id = NEW.account_id AND a.branch_id = NEW.branch_id FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'ACCOUNT_NOT_FOUND: the account must be of the branch';
    END IF;
    IF NOT acc_link_fits(NEW.account_id, NEW.payment_method_id IS NOT NULL) THEN
      RAISE EXCEPTION 'LINK_ACCOUNT_NOT_ALLOWED: a payment method is linked to an active bank or wallet account, an expense head to an active expense account';
    END IF;
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER acc_link_guard BEFORE INSERT OR UPDATE ON acc_link FOR EACH ROW EXECUTE FUNCTION acc_guard_link();
CREATE TRIGGER acc_link_no_delete BEFORE DELETE ON acc_link FOR EACH ROW EXECUTE FUNCTION acc_reject_mutation();
CREATE TRIGGER acc_link_no_truncate BEFORE TRUNCATE ON acc_link FOR EACH STATEMENT EXECUTE FUNCTION acc_reject_mutation();

ALTER TABLE acc_audit DROP CONSTRAINT acc_audit_action_check, DROP CONSTRAINT acc_audit_before;
ALTER TABLE acc_audit ADD CONSTRAINT acc_audit_action_check CHECK (action IN ('ACCOUNT_CREATE', 'ACCOUNT_UPDATE', 'YEAR_CREATE', 'MONTH_LOCK', 'MONTH_REOPEN', 'ENTRY_CREATE',
  'ENTRY_APPROVE', 'ENTRY_REJECT', 'FILE_ADD', 'LINK_CREATE', 'LINK_UPDATE')),
  ADD CONSTRAINT acc_audit_before CHECK ((action IN ('ACCOUNT_UPDATE', 'MONTH_LOCK', 'MONTH_REOPEN', 'LINK_UPDATE')) = (before_data IS NOT NULL));

-- 2. Every line on the two "to sort" accounts of an entry that counts (automatic or hand-written), and what is left of it.
--    sorted: by sorting entries that count; waiting: by sorting entries the Owner has not decided. Rejected and reversed ones
--    do not count. The page, the check S-7 and the guard ask this one view. A line of a reversed entry is not listed.
CREATE VIEW acc_to_sort_line AS
SELECT l.id AS line_id, l.branch_id, l.account_id, a.system_key, l.entry_id, l.line_no, e.series, e.entry_number, e.kind, e.entry_date, l.debit, l.credit, l.remark, l.rule,
       x.sorted_amount, x.waiting_amount, l.debit + l.credit - x.sorted_amount - x.waiting_amount AS left_amount,
       COALESCE(r.waits, false) AS reversal_waiting
FROM acc_entry_line l
JOIN acc_account a ON a.id = l.account_id AND a.system_key IN ('CASH_TO_SORT', 'BANK_TO_SORT')
JOIN acc_entry e ON e.id = l.entry_id AND e.kind NOT IN ('SORT', 'REVERSAL')
LEFT JOIN acc_entry_decision d ON d.entry_id = e.id
LEFT JOIN LATERAL (SELECT v.needs_decision AND vd.id IS NULL AS waits FROM acc_entry v LEFT JOIN acc_entry_decision vd ON vd.entry_id = v.id
                   WHERE v.reverses_entry_id = e.id AND vd.decision IS DISTINCT FROM 'REJECTED' LIMIT 1) r ON true
CROSS JOIN LATERAL (SELECT COALESCE(sum(s.debit + s.credit) FILTER (WHERE st.state IN ('POSTED', 'REVERSAL_WAITING')), 0) AS sorted_amount,
                           COALESCE(sum(s.debit + s.credit) FILTER (WHERE st.state = 'WAITING'), 0) AS waiting_amount
                    FROM acc_entry_line s JOIN acc_entry_state st ON st.id = s.entry_id WHERE s.settles_line_id = l.id) x
WHERE (NOT e.needs_decision OR d.decision = 'APPROVED') AND r.waits IS DISTINCT FROM false;
-- One entry clears a line once (parts of one line are parts of the other side).
CREATE UNIQUE INDEX acc_entry_line_settles_once ON acc_entry_line (entry_id, settles_line_id) WHERE settles_line_id IS NOT NULL;

-- 3. POS read contract (POS-owned, SELECT only): the business days from a date on, and the facts of one closed day.
CREATE FUNCTION pos_accounts_days_read(p_branch_id text, p_from date)
RETURNS TABLE (day_id uuid, business_date date, status text, closed_at timestamptz) LANGUAGE sql STABLE AS $$
  SELECT d.id, d.business_date, d.status, d.closed_at FROM pos_business_day d WHERE d.branch_id = p_branch_id AND d.business_date >= p_from
$$;

-- One statement, so one snapshot. Everything as at the close (t.at), counted as the day report counts it (REPORT_SQL R1, R2:
-- backend/src/pos/persistence/report-sql.ts; change both together). POS says what happened; which account it goes to is decided
-- by Accounts. Records without a day (a cancellation, a customer's old balance) belong to the first day that closed after them:
-- the window (t.since, t.at]. p_known: old balances written up to it are inside the opening entry (10.2 contract 6).
CREATE FUNCTION pos_accounts_day_read(p_branch_id text, p_day_id uuid, p_known timestamptz)
RETURNS TABLE (part text, method_id uuid, method_kind text, method_name text, party_id uuid, head_id uuid, source_id uuid, note text, amount numeric)
LANGUAGE sql STABLE AS $$
  WITH t AS (
    SELECT d.id, d.branch_id, d.closed_at AS at,
           COALESCE((SELECT max(p.closed_at) FROM pos_business_day p WHERE p.branch_id = d.branch_id AND p.closed_at < d.closed_at), '-infinity') AS since
    FROM pos_business_day d WHERE d.id = p_day_id AND d.branch_id = p_branch_id AND d.status = 'CLOSED'
  ), bills AS (
    SELECT b.id, b.order_id, o.business_day_id = t.id AS own_day, b.subtotal - b.cancelled_total - CASE WHEN b.tax_mode = 'INCLUSIVE' THEN b.tax_amount ELSE 0 END AS goods,
           b.delivery_charge AS delivery, b.tax_amount AS tax, b.discount_total AS discount, b.total
    FROM t JOIN pos_bill b ON b.business_day_id = t.id AND b.paid_at <= t.at JOIN pos_order o ON o.id = b.order_id
  ), slips AS (
    -- Orders out with a rider that never had a bill: of this day (OUT), or of an earlier day and cancelled since the last close (CANCEL).
    SELECT x.part, h.rider_id, h.subtotal - h.cancelled_total - CASE WHEN h.tax_mode = 'INCLUSIVE' THEN h.tax_amount ELSE 0 END AS goods,
           h.delivery_charge AS delivery, h.tax_amount AS tax, h.discount_total AS discount, h.amount_due AS total
    FROM (
      SELECT 'OUT' AS part, h.id FROM t JOIN pos_order o ON o.business_day_id = t.id JOIN pos_rider_handover h ON h.order_id = o.id
      WHERE NOT EXISTS (SELECT 1 FROM pos_bill b WHERE b.order_id = o.id AND b.paid_at <= t.at)
        AND NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = o.id AND c.scope = 'ORDER' AND c.refund_id IS NULL AND c.created_at <= t.at)
      UNION ALL
      SELECT 'CANCEL', h.id FROM t JOIN pos_cancellation c ON c.branch_id = t.branch_id AND c.created_at > t.since AND c.created_at <= t.at
        AND c.scope = 'ORDER' AND c.refund_id IS NULL
      JOIN pos_order o ON o.id = c.order_id AND o.business_day_id <> t.id JOIN pos_rider_handover h ON h.cancellation_id = c.id
    ) x JOIN pos_rider_handover h ON h.id = x.id WHERE NOT h.paid_before
  ), shifts AS (
    SELECT s.id, s.pos_counter_id, c.name, s.opening_float, s.counted_cash, s.cash_difference, s.opened_at
    FROM t JOIN pos_shift s ON s.business_day_id = t.id JOIN pos_counter c ON c.id = s.pos_counter_id
  ), cash AS (
    SELECT e.* FROM t JOIN shifts s ON true JOIN pos_cash_entry e ON e.shift_id = s.id AND e.created_at <= t.at
  ), facts (part, method_id, method_kind, method_name, party_id, head_id, source_id, note, amount) AS (
    SELECT v.part, NULL::uuid, NULL::text, NULL::text, NULL::uuid, NULL::uuid, NULL::uuid, NULL::text, v.amount
    FROM (SELECT sum(goods) AS goods, sum(delivery) AS delivery, sum(tax) AS tax, sum(discount) AS discount FROM bills WHERE own_day) b
    CROSS JOIN LATERAL (VALUES ('SALE_GOODS', b.goods), ('SALE_DELIVERY', b.delivery), ('SALE_TAX', b.tax), ('SALE_DISCOUNT', b.discount)) AS v(part, amount)
    UNION ALL
    SELECT CASE WHEN b.own_day THEN 'SALE_PAID' ELSE 'EARLIER_PAID' END, p.method_id, p.method_kind, p.method_name, p.customer_id, NULL, NULL, NULL, sum(p.amount)
    FROM bills b JOIN pos_payment p ON p.bill_id = b.id GROUP BY b.own_day, p.method_id, p.method_kind, p.method_name, p.customer_id
    UNION ALL
    SELECT 'EARLIER_DUE', NULL, NULL, NULL, h.rider_id, NULL, NULL, NULL, sum(b.total)
    FROM bills b JOIN pos_rider_handover h ON h.order_id = b.order_id WHERE NOT b.own_day GROUP BY h.rider_id
    UNION ALL
    SELECT s.part || v.part, NULL, NULL, NULL, NULL, NULL, NULL, NULL, v.amount
    FROM (SELECT part, sum(goods) AS goods, sum(delivery) AS delivery, sum(tax) AS tax, sum(discount) AS discount FROM slips GROUP BY part) s
    CROSS JOIN LATERAL (VALUES ('_GOODS', s.goods), ('_DELIVERY', s.delivery), ('_TAX', s.tax), ('_DISCOUNT', s.discount)) AS v(part, amount)
    UNION ALL
    SELECT part || '_DUE', NULL, NULL, NULL, rider_id, NULL, NULL, NULL, sum(total) FROM slips GROUP BY part, rider_id
    UNION ALL
    SELECT e.kind, NULL, NULL, NULL, sl.rider_id, NULL, NULL, NULL, sum(abs(e.amount))
    FROM cash e JOIN pos_rider_slip sl ON sl.id = e.rider_slip_id WHERE e.kind IN ('RIDER_CHANGE', 'RIDER_CHANGE_BACK') GROUP BY e.kind, sl.rider_id
    UNION ALL
    SELECT 'WRITEOFF', NULL, NULL, NULL, w.rider_id, NULL, NULL, NULL, sum(w.orders_total + w.change_total)
    FROM t JOIN pos_rider_writeoff w ON w.business_day_id = t.id AND w.created_at <= t.at GROUP BY w.rider_id
    UNION ALL
    SELECT 'DEBT_PAID', NULL, NULL, NULL, p.rider_id, NULL, NULL, NULL, sum(p.amount)
    FROM t JOIN shifts s ON true JOIN pos_rider_debt_payment p ON p.shift_id = s.id AND p.created_at <= t.at GROUP BY p.rider_id
    UNION ALL
    -- One row per entry of the cash account: a line to sort is one person's act with its own reason.
    SELECT CASE WHEN e.corrects_entry_id IS NOT NULL THEN 'EXPENSE_BACK' WHEN e.expense_head_id IS NOT NULL THEN 'EXPENSE'
                WHEN e.handover_to IS NOT NULL THEN 'HANDOVER' ELSE e.kind END,
           NULL, NULL, h.name, NULL, COALESCE(e.expense_head_id, c.expense_head_id), COALESCE(e.corrects_entry_id, e.id),
           concat_ws(': ', u.display_name, e.reason), abs(e.amount)
    FROM cash e LEFT JOIN pos_cash_entry c ON c.id = e.corrects_entry_id LEFT JOIN pos_expense_head h ON h.id = COALESCE(e.expense_head_id, c.expense_head_id)
    LEFT JOIN app_user u ON u.id = e.handover_to WHERE e.kind IN ('CASH_IN', 'CASH_OUT')
    UNION ALL
    SELECT 'COLLECTION', k.method_id, k.method_kind, k.method_name, k.customer_id, NULL, NULL, NULL, sum(k.amount)
    FROM t JOIN shifts s ON true JOIN pos_credit_collection k ON k.shift_id = s.id AND k.created_at <= t.at
    GROUP BY k.method_id, k.method_kind, k.method_name, k.customer_id
    UNION ALL
    SELECT 'CUSTOMER_OPENING', NULL, NULL, NULL, l.customer_id, NULL, NULL, NULL, l.amount
    FROM t JOIN pos_customer_ledger l ON l.branch_id = t.branch_id AND l.kind = 'OPENING' AND l.created_at > t.since AND l.created_at <= t.at AND l.created_at > p_known
    UNION ALL
    SELECT v.part, NULL, NULL, NULL, NULL, NULL, NULL, NULL, v.amount
    FROM (SELECT sum(r.amount - r.tax_amount) AS amount, sum(r.tax_amount) AS tax FROM t JOIN pos_refund r ON r.business_day_id = t.id AND r.created_at <= t.at) r
    CROSS JOIN LATERAL (VALUES ('REFUND', r.amount), ('REFUND_TAX', r.tax)) AS v(part, amount)
    UNION ALL
    -- Paid back by payout_kind; a part not paid back in cash goes out by the method of the original payment.
    SELECT 'REFUND_PAID', p.method_id, rp.payout_kind, rp.method_name, rp.customer_id, NULL, NULL, NULL, sum(rp.amount)
    FROM t JOIN pos_refund r ON r.business_day_id = t.id AND r.created_at <= t.at JOIN pos_refund_part rp ON rp.refund_id = r.id JOIN pos_payment p ON p.id = rp.payment_id
    GROUP BY p.method_id, rp.payout_kind, rp.method_name, rp.customer_id
    UNION ALL
    -- Float against the last count at the same counter, whichever day that was; no shift before: the whole float.
    SELECT 'FLOAT_GAP', NULL, NULL, NULL, NULL, NULL, s.id, s.name, s.opening_float - COALESCE((SELECT q.counted_cash FROM pos_shift q
      WHERE q.branch_id = p_branch_id AND q.pos_counter_id = s.pos_counter_id AND q.opened_at < s.opened_at ORDER BY q.opened_at DESC, q.id DESC LIMIT 1), 0) FROM shifts s
    UNION ALL
    SELECT 'SHIFT_DIFFERENCE', NULL, NULL, NULL, NULL, NULL, s.id, s.name, s.cash_difference FROM shifts s
  )
  SELECT f.part, f.method_id, f.method_kind, f.method_name, f.party_id, f.head_id, f.source_id, f.note, f.amount::numeric(18,2) FROM facts f WHERE f.amount <> 0
$$;

-- 4. Accounts' own reads. The live opening entry: from which day the books run and what it already holds.
CREATE FUNCTION acc_books_start(p_branch_id text) RETURNS TABLE (start_date date, cut_off_at timestamptz) LANGUAGE sql STABLE AS $$
  SELECT e.entry_date, e.cut_off_at FROM acc_entry e JOIN acc_entry_state s ON s.id = e.id
  WHERE e.branch_id = p_branch_id AND e.kind = 'OPENING' AND s.state <> 'REVERSED'
$$;

-- Business days from the start day on that have neither entry nor skip, computed live. reason: DAY_OPEN (not closed yet),
-- NO_YEAR, YEAR_CLOSED, MONTH_LOCKED (the Owner acts first), else WAITING (the next run takes it).
CREATE FUNCTION acc_pending_days(p_branch_id text)
RETURNS TABLE (day_id uuid, business_date date, closed_at timestamptz, reason text) LANGUAGE sql STABLE AS $$
  SELECT d.day_id, d.business_date, d.closed_at,
         CASE WHEN d.status <> 'CLOSED' THEN 'DAY_OPEN' WHEN m.id IS NULL THEN 'NO_YEAR' WHEN y.status = 'CLOSED' THEN 'YEAR_CLOSED'
              WHEN m.status = 'LOCKED' THEN 'MONTH_LOCKED' ELSE 'WAITING' END
  FROM acc_books_start(p_branch_id) b CROSS JOIN LATERAL pos_accounts_days_read(p_branch_id, b.start_date) d
  LEFT JOIN acc_month m ON m.branch_id = p_branch_id AND d.business_date BETWEEN m.start_date AND m.end_date LEFT JOIN acc_year y ON y.id = m.year_id
  WHERE NOT EXISTS (SELECT 1 FROM acc_entry e WHERE e.branch_id = p_branch_id AND e.source_kind = 'POS_DAY' AND e.source_id = d.day_id AND e.source_step = 'CLOSE')
    AND NOT EXISTS (SELECT 1 FROM acc_source_skip k WHERE k.branch_id = p_branch_id AND k.source_kind = 'POS_DAY' AND k.source_id = d.day_id AND k.source_step = 'CLOSE')
$$;

-- 5. The posting rules C1 to C15 (contract 4), rule version 1: the lines of one closed day. amount > 0 debit, < 0 credit. One line
--    per rule, account and name; per payment method or expense head where one is named; per act on a "to sort" account.
CREATE FUNCTION acc_counter_day_lines(p_branch_id text, p_day_id uuid, p_known timestamptz)
RETURNS TABLE (line_no bigint, account_id uuid, debit numeric, credit numeric, customer_id uuid, rider_id uuid, remark text, rule text) LANGUAGE sql STABLE AS $$
  WITH f AS MATERIALIZED (SELECT * FROM pos_accounts_day_read(p_branch_id, p_day_id, p_known)),
  -- The account of a payment method or an expense head; NULL: not linked, or its account no longer fits.
  links AS MATERIALIZED (SELECT COALESCE(k.expense_head_id, k.payment_method_id) AS source_id, k.account_id FROM acc_link k
            WHERE k.branch_id = p_branch_id AND k.account_id IS NOT NULL AND acc_link_fits(k.account_id, k.payment_method_id IS NOT NULL)),
  method AS (
    SELECT f.*, l.account_id AS linked, CASE f.method_kind WHEN 'CASH' THEN 'COUNTER_CASH' WHEN 'CARD' THEN 'CARD_CLEARING' WHEN 'CREDIT' THEN 'CUSTOMERS' ELSE 'BANK_TO_SORT' END AS key,
           CASE WHEN f.method_kind IN ('ONLINE', 'BANK') THEN f.method_name END AS label
    FROM f LEFT JOIN links l ON l.source_id = f.method_id AND f.method_kind IN ('ONLINE', 'BANK') WHERE f.method_kind IS NOT NULL
  ), expense AS (
    SELECT f.*, l.account_id AS linked, count(*) FILTER (WHERE f.part = 'EXPENSE_BACK') OVER (PARTITION BY f.source_id) > 0 AS undone
    FROM f LEFT JOIN links l ON l.source_id = f.head_id WHERE f.part IN ('EXPENSE', 'EXPENSE_BACK')
  ), l (rule, key, linked, customer_id, rider_id, single, remark, amount) AS (
    SELECT r.rule, r.key, NULL::uuid, NULL::uuid, CASE WHEN r.named THEN f.party_id END, CASE WHEN r.single THEN f.source_id END,
           CASE WHEN r.single THEN f.note END, r.sign * f.amount
    FROM f JOIN (VALUES
      ('SALE_GOODS', 'C1', 'SALES', -1, false, false), ('SALE_DELIVERY', 'C1', 'DELIVERY_INCOME', -1, false, false),
      ('SALE_TAX', 'C1', 'SALES_TAX', -1, false, false), ('SALE_DISCOUNT', 'C1', 'DISCOUNT', 1, false, false),
      ('OUT_DUE', 'C2', 'RIDER_CASH', 1, true, false), ('OUT_GOODS', 'C2', 'SALES', -1, false, false), ('OUT_DELIVERY', 'C2', 'DELIVERY_INCOME', -1, false, false),
      ('OUT_TAX', 'C2', 'SALES_TAX', -1, false, false), ('OUT_DISCOUNT', 'C2', 'DISCOUNT', 1, false, false),
      ('EARLIER_DUE', 'C3', 'RIDER_CASH', -1, true, false),
      ('CANCEL_DUE', 'C4', 'RIDER_CASH', -1, true, false), ('CANCEL_GOODS', 'C4', 'SALES', 1, false, false), ('CANCEL_DELIVERY', 'C4', 'DELIVERY_INCOME', 1, false, false),
      ('CANCEL_TAX', 'C4', 'SALES_TAX', 1, false, false), ('CANCEL_DISCOUNT', 'C4', 'DISCOUNT', -1, false, false),
      ('RIDER_CHANGE', 'C5', 'RIDER_CASH', 1, true, false), ('RIDER_CHANGE', 'C5', 'COUNTER_CASH', -1, false, false),
      ('RIDER_CHANGE_BACK', 'C5', 'COUNTER_CASH', 1, false, false), ('RIDER_CHANGE_BACK', 'C5', 'RIDER_CASH', -1, true, false),
      ('WRITEOFF', 'C6', 'RIDER_DEBT', 1, true, false), ('WRITEOFF', 'C6', 'RIDER_CASH', -1, true, false),
      ('DEBT_PAID', 'C7', 'COUNTER_CASH', 1, false, false), ('DEBT_PAID', 'C7', 'RIDER_DEBT', -1, true, false),
      ('HANDOVER', 'C9', 'OFFICE_CASH', 1, false, true), ('HANDOVER', 'C9', 'COUNTER_CASH', -1, false, false),
      ('CASH_OUT', 'C10', 'CASH_TO_SORT', 1, false, true), ('CASH_OUT', 'C10', 'COUNTER_CASH', -1, false, false),
      ('CASH_IN', 'C10', 'COUNTER_CASH', 1, false, false), ('CASH_IN', 'C10', 'CASH_TO_SORT', -1, false, true),
      ('REFUND', 'C13', 'REFUND', 1, false, false), ('REFUND_TAX', 'C13', 'SALES_TAX', 1, false, false),
      ('FLOAT_GAP', 'C14', 'COUNTER_CASH', 1, false, true), ('FLOAT_GAP', 'C14', 'CASH_TO_SORT', -1, false, true),
      ('SHIFT_DIFFERENCE', 'C15', 'COUNTER_CASH', 1, false, true), ('SHIFT_DIFFERENCE', 'C15', 'CASH_DIFFERENCE', -1, false, true)
    ) AS r(part, rule, key, sign, named, single) ON r.part = f.part
    UNION ALL
    SELECT r.rule, m.key, m.linked, CASE WHEN m.method_kind = 'CREDIT' THEN m.party_id END, NULL, CASE WHEN m.label IS NOT NULL THEN m.method_id END, m.label, r.sign * m.amount
    FROM method m JOIN (VALUES ('SALE_PAID', 'C1', 1), ('EARLIER_PAID', 'C3', 1), ('COLLECTION', 'C11', 1), ('REFUND_PAID', 'C13', -1)) AS r(part, rule, sign) ON r.part = m.part
    UNION ALL
    SELECT 'C11', 'CUSTOMERS', NULL, f.party_id, NULL, NULL, NULL, -f.amount FROM f WHERE f.part = 'COLLECTION'
    UNION ALL
    SELECT 'C12', v.key, NULL, CASE WHEN v.key = 'CUSTOMERS' THEN f.party_id END, NULL, NULL, NULL, v.sign * f.amount
    FROM f CROSS JOIN (VALUES ('CUSTOMERS', 1), ('OWNER_CAPITAL', -1)) AS v(key, sign) WHERE f.part = 'CUSTOMER_OPENING'
    UNION ALL
    -- Expenses. Linked: per head, a correction on the other side. Not linked: one line each to sort; one that was corrected in
    -- full (the only kind there is, slice 1.10) leaves nothing to sort and is left out on both sides.
    SELECT 'C8', 'CASH_TO_SORT', e.linked, NULL, NULL, CASE WHEN e.linked IS NULL THEN e.source_id ELSE e.head_id END,
           CASE WHEN e.linked IS NULL THEN concat_ws(': ', e.method_name, e.note) ELSE e.method_name END, CASE e.part WHEN 'EXPENSE' THEN e.amount ELSE -e.amount END
    FROM expense e WHERE e.linked IS NOT NULL OR NOT e.undone
    UNION ALL
    SELECT 'C8', 'COUNTER_CASH', NULL, NULL, NULL, NULL, NULL, CASE e.part WHEN 'EXPENSE' THEN -e.amount ELSE e.amount END
    FROM expense e WHERE e.linked IS NOT NULL OR NOT e.undone
  ), summed AS (
    -- In and out of one account stay two lines (l.amount > 0). The parts of one bill sum are netted by the source already.
    SELECT l.rule, l.key, COALESCE(l.linked, a.id) AS account_id, l.customer_id, l.rider_id, l.single, left(min(l.remark), 200) AS remark, l.amount > 0 AS is_debit, sum(abs(l.amount)) AS amount
    FROM l LEFT JOIN acc_account a ON a.branch_id = p_branch_id AND a.system_key = l.key AND l.linked IS NULL
    GROUP BY l.rule, l.key, COALESCE(l.linked, a.id), l.customer_id, l.rider_id, l.single, l.amount > 0
  )
  SELECT row_number() OVER (ORDER BY substr(s.rule, 2)::int, NOT s.is_debit, a.code, s.remark, s.customer_id, s.rider_id, s.single),
         s.account_id, CASE WHEN s.is_debit THEN s.amount ELSE 0 END, CASE WHEN s.is_debit THEN 0 ELSE s.amount END, s.customer_id, s.rider_id, s.remark, s.rule
  FROM summed s LEFT JOIN acc_account a ON a.id = s.account_id
$$;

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
CREATE TRIGGER acc_link_audit AFTER INSERT OR UPDATE ON acc_link FOR EACH ROW EXECUTE FUNCTION acc_write_audit();

-- 6. Guards of 10.1 / 10.2 with the parts marked 10.3.
CREATE OR REPLACE FUNCTION acc_guard_entry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target record; reversed_kind text; reversed_date date; previous record;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'The ledger is written only in READ COMMITTED transactions (now %)', current_setting('transaction_isolation');
  END IF;
  IF NEW.kind = 'YEAR_CLOSE' THEN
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
    IF NEW.kind IN ('SORT', 'REVERSAL') THEN
      -- 10.3: what is left of a line to sort must not change under either. After acc_opening, before any month row.
      PERFORM acc_lock('acc_sort:' || NEW.branch_id);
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
    IF EXISTS (SELECT 1 FROM acc_entry_line l JOIN acc_to_sort_line s ON s.line_id = l.id
               WHERE l.entry_id = NEW.reverses_entry_id AND s.sorted_amount + s.waiting_amount > 0) THEN
      RAISE EXCEPTION 'LINE_IS_SORTED: a line of this entry is already sorted; reverse the sorting first';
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
CREATE OR REPLACE FUNCTION acc_guard_entry_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE entry record; account record; target record;
BEGIN
  SELECT e.branch_id, e.kind, e.entry_date, e.created_tx INTO entry FROM acc_entry e WHERE e.id = NEW.entry_id;
  IF entry.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'Entry line: the entry must be of the branch';
  END IF;
  IF entry.created_tx <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'Entry line: a line is written only together with its entry';
  END IF;
  SELECT a.active, a.hand_allowed, a.party_kind, a.account_group, a.system_key INTO account FROM acc_account a WHERE a.id = NEW.account_id AND a.branch_id = NEW.branch_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ACCOUNT_NOT_FOUND: the account must be of the branch';
  END IF;
  IF NEW.line_no > 200 AND entry.kind NOT IN ('OPENING', 'REVERSAL', 'AUTO') THEN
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
  -- 10.3: nobody without the right on the rule column (the runtime role) adds a line to an automatic entry, also not in the
  -- transaction that posted it.
  IF entry.kind = 'AUTO' AND NOT has_column_privilege(current_user, TG_RELID, 'rule', 'INSERT') THEN
    RAISE EXCEPTION 'AUTO_BY_SOFTWARE_ONLY: a line of an automatic entry is written by the posting function only';
  END IF;
  IF NEW.settles_line_id IS NOT NULL AND entry.kind <> 'SORT' THEN
    RAISE EXCEPTION 'Entry line: only a sorting entry clears a line to sort';
  END IF;
  IF entry.kind = 'SORT' THEN
    IF NEW.line_no = 1 AND NEW.settles_line_id IS NULL THEN
      RAISE EXCEPTION 'SORT_LINE_REQUIRED: the first line of a sorting entry clears a line to sort';
    END IF;
    IF NEW.settles_line_id IS NOT NULL THEN
      SELECT s.* INTO target FROM acc_to_sort_line s WHERE s.line_id = NEW.settles_line_id AND s.branch_id = NEW.branch_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'LINE_NOT_FOUND: this line is not waiting to be sorted';
      END IF;
      IF target.reversal_waiting THEN
        RAISE EXCEPTION 'ENTRY_NOT_POSTED: a reversal of the entry of this line waits for the Owner';
      END IF;
      IF target.account_id <> NEW.account_id OR (target.debit > 0) <> (NEW.credit > 0) THEN
        RAISE EXCEPTION 'SORT_LINE_MISMATCH: a line is cleared on its own account, on the other side';
      END IF;
      IF NEW.debit + NEW.credit > target.left_amount THEN
        RAISE EXCEPTION 'ALREADY_SORTED: only % of this line is left to sort', target.left_amount;
      END IF;
      IF entry.entry_date < target.entry_date THEN
        RAISE EXCEPTION 'SORT_BEFORE_LINE: a line is not sorted before its own day (%)', target.entry_date;
      END IF;
    ELSIF COALESCE(account.system_key IN ('CASH_TO_SORT', 'BANK_TO_SORT'), false) THEN
      RAISE EXCEPTION 'SORT_LINE_REQUIRED: a line on a "to sort" account names the line it clears';
    ELSIF NOT account.active THEN
      RAISE EXCEPTION 'ACCOUNT_INACTIVE: a switched-off account takes no hand-written line';
    ELSIF NOT account.hand_allowed AND account.system_key IS DISTINCT FROM 'CASH_DIFFERENCE' THEN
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

-- 7. Posts one closed day, in the caller's transaction, or says why not. The only writer of automatic entries: SECURITY DEFINER,
--    because the runtime role has no right on the source and rule columns; the figures are read here, never passed in.
--    Lock order: acc_posting (tried, never waited for), acc_opening, the named riders, then customers (KEY SHARE, by id), month row,
--    counter row. Refusals of the guards
--    (NO_YEAR, MONTH_LOCKED, YEAR_CLOSED) are raised.
CREATE FUNCTION acc_post_counter_day(p_branch_id text, p_day_id uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE books record; day record; v_lines jsonb; v_entry uuid := gen_random_uuid();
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
  SELECT d.business_date, d.status INTO day FROM pos_accounts_days_read(p_branch_id, books.start_date) d WHERE d.day_id = p_day_id;
  IF NOT FOUND THEN
    RETURN 'DAY_NOT_FOUND';
  END IF;
  IF day.status <> 'CLOSED' THEN
    RETURN 'DAY_OPEN';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM acc_pending_days(p_branch_id) p WHERE p.day_id = p_day_id) THEN
    RETURN 'ALREADY_POSTED';
  END IF;
  -- A record stamped before the close may still be uncommitted (a cancellation takes no lock on the day): wait for it.
  IF NOT acc_writers_settled() THEN
    RETURN 'NOT_SETTLED';
  END IF;
  SELECT jsonb_agg(to_jsonb(x)) INTO v_lines FROM acc_counter_day_lines(p_branch_id, p_day_id, books.cut_off_at) x;
  IF v_lines IS NULL THEN
    PERFORM acc_hold_open_month(p_branch_id, day.business_date);
    INSERT INTO acc_source_skip (branch_id, source_kind, source_id, source_step, reason) VALUES (p_branch_id, 'POS_DAY', p_day_id, 'CLOSE', 'Nothing to post');
    RETURN 'NOTHING_TO_POST';
  END IF;
  -- The foreign keys of the lines take these KEY SHARE locks anyway, in line order. Taken here in the lock order of POS (riders, then
  -- customers, each by id; pos-5-contract 2.4) and before the month and counter rows, so waiting for one cannot close a circle.
  PERFORM 1 FROM pos_rider r WHERE r.id IN (SELECT (x->>'rider_id')::uuid FROM jsonb_array_elements(v_lines) x) ORDER BY r.id FOR KEY SHARE;
  PERFORM 1 FROM pos_customer c WHERE c.id IN (SELECT (x->>'customer_id')::uuid FROM jsonb_array_elements(v_lines) x) ORDER BY c.id FOR KEY SHARE;
  INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, source_kind, source_id, source_step, rule_version)
  VALUES (v_entry, p_branch_id, 'AUTO', day.business_date, 'Counter, din ' || to_char(day.business_date, 'DD-MM-YYYY'), 'POS_DAY', p_day_id, 'CLOSE', 1);
  INSERT INTO acc_entry_line (id, branch_id, entry_id, line_no, account_id, debit, credit, customer_id, rider_id, remark, rule)
  SELECT gen_random_uuid(), p_branch_id, v_entry, x.line_no, x.account_id, x.debit, x.credit, x.customer_id, x.rider_id, x.remark, x.rule
  FROM jsonb_to_recordset(v_lines) AS x(line_no smallint, account_id uuid, debit numeric, credit numeric, customer_id uuid, rider_id uuid, remark text, rule text)
  ORDER BY x.line_no;
  RETURN 'POSTED';
END $$;

-- 8. Fixed search_path (as 10.2 section 8) and no EXECUTE for PUBLIC on the new functions.
DO $$ DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['acc_guard_entry()', 'acc_guard_entry_line()', 'acc_guard_month()', 'acc_write_audit()', 'acc_guard_link()'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %I, pg_temp', f, current_schema());
  END LOOP;
  FOREACH f IN ARRAY ARRAY['acc_link_fits(uuid, boolean)', 'pos_accounts_days_read(text, date)', 'pos_accounts_day_read(text, uuid, timestamptz)', 'acc_books_start(text)',
    'acc_pending_days(text)', 'acc_counter_day_lines(text, uuid, timestamptz)', 'acc_post_counter_day(text, uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %I, pg_temp', f, current_schema());
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;

-- Down Migration
-- Refuses (and changes nothing) once a day was posted or skipped, a line was sorted or a link was written: accounting records are
-- never deleted. Otherwise it restores 10.2 exactly. Recovery with data: go forward with a new migration.
LOCK TABLE acc_entry, acc_entry_line, acc_source_skip, acc_link, acc_audit IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM acc_entry WHERE kind IN ('AUTO', 'SORT')) OR EXISTS (SELECT 1 FROM acc_source_skip) OR EXISTS (SELECT 1 FROM acc_link) THEN
    RAISE EXCEPTION 'Rollback of slice 10.3 refused: an automatic entry, a skipped day, a sorting entry or a link exists and is never deleted';
  END IF;
END $$;
DROP FUNCTION acc_post_counter_day(text, uuid);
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
DO $$ DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['acc_guard_entry()', 'acc_guard_entry_line()', 'acc_guard_month()', 'acc_write_audit()'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %I, pg_temp', f, current_schema());
  END LOOP;
END $$;
DROP FUNCTION acc_counter_day_lines(text, uuid, timestamptz);
DROP FUNCTION acc_pending_days(text);
DROP FUNCTION acc_books_start(text);
DROP FUNCTION pos_accounts_day_read(text, uuid, timestamptz);
DROP FUNCTION pos_accounts_days_read(text, date);
DROP INDEX acc_entry_line_settles_once;
DROP VIEW acc_to_sort_line;
ALTER TABLE acc_audit DROP CONSTRAINT acc_audit_action_check, DROP CONSTRAINT acc_audit_before;
ALTER TABLE acc_audit ADD CONSTRAINT acc_audit_action_check CHECK (action IN ('ACCOUNT_CREATE', 'ACCOUNT_UPDATE', 'YEAR_CREATE', 'MONTH_LOCK', 'MONTH_REOPEN', 'ENTRY_CREATE',
  'ENTRY_APPROVE', 'ENTRY_REJECT', 'FILE_ADD')),
  ADD CONSTRAINT acc_audit_before CHECK ((action IN ('ACCOUNT_UPDATE', 'MONTH_LOCK', 'MONTH_REOPEN')) = (before_data IS NOT NULL));
DROP TABLE acc_link;
DROP FUNCTION acc_guard_link();
DROP FUNCTION acc_link_fits(uuid, boolean);
