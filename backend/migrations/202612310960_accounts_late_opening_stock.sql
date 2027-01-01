-- Up Migration
-- Bug 53 (docs/engineering/late-opening-stock-contract.md; owner PKQ-267): opening stock written after the books began goes to the Owner's capital. Before, it was in the closing stock
-- only, so the food cost of its month came out too low by its whole value. Rule P12, at the month close, in the entry of P11: STOCK debit, OWNER_CAPITAL credit.
-- One function new, acc_month_figures and acc_close_month changed (marked 0960), two columns on acc_month_close. No entry is written here and no stored figure changes: a month closed
-- before is put right by the Owner, who reopens it and closes it again. Run runtime-grants.sql afterwards, as always: acc_month_figures is created anew.

-- 1. What the close took: the amount, and each movement with its quantity, rate and value (rate and value null: no rate yet, asked again at the close of the next month).
ALTER TABLE acc_month_close
  ADD COLUMN late_opening numeric(18,2) NOT NULL DEFAULT 0 CONSTRAINT acc_month_close_late_opening_check CHECK (late_opening >= 0),
  ADD COLUMN late_items jsonb NOT NULL DEFAULT '[]' CONSTRAINT acc_month_close_late_items_check CHECK (jsonb_typeof(late_items) = 'array'),
  DROP CONSTRAINT acc_month_close_food,
  ADD CONSTRAINT acc_month_close_food CHECK (food_used = opening_stock + purchases - returned + returned_lost - wasted + late_opening - closing_stock),
  DROP CONSTRAINT acc_month_close_no_nan,
  ADD CONSTRAINT acc_month_close_no_nan CHECK (opening_stock <> 'NaN' AND purchases <> 'NaN' AND returned <> 'NaN' AND returned_lost <> 'NaN' AND wasted <> 'NaN' AND adjusted <> 'NaN' AND count_difference <> 'NaN' AND closing_stock <> 'NaN' AND food_used <> 'NaN' AND late_opening <> 'NaN');

-- 2. Inventory read contract (Inventory-owned, SELECT only): opening stock written on p_from .. p_to, and the movements p_also. The opening entry takes the stock as it stood before the
--    start day, so every opening movement from that day on is outside it, also one written before its cut-off: the callers ask for months of the books only.
--    rate: what the average cost itself takes these goods for, so that the closing stock holds them at the same value:
--      an average was in force when they were written: that one (they join the stock at it);
--      else the first receipt after them, up to the end of p_to, mixed them in: at the default price of that day, or its own rate without one (item-cost.ts). History does not say which:
--        today's default price or the receipt's rate if it gives the stored average, else worked back from that average (the default price was changed since);
--      else today's default price, as inventory_accounts_stock_read. NULL: no rate by then.
CREATE FUNCTION inventory_accounts_late_opening_read(p_branch_id text, p_from date, p_to date, p_known timestamptz, p_also uuid[])
RETURNS TABLE (movement_id uuid, item_id uuid, item_name text, location_id uuid, location_name text, day date, quantity numeric, rate numeric) LANGUAGE sql STABLE AS $$
  SELECT sm.id, im.id, im.item_name, sl.id, sl.name, (sm.created_at AT TIME ZONE 'Asia/Karachi')::date, sm.quantity_delta,
         CASE WHEN b.avg_after IS NOT NULL THEN b.avg_after
              WHEN a.id IS NULL THEN im.default_price
              WHEN a.stock_before > 0 AND a.quantity IS NOT NULL THEN COALESCE(
                (SELECT c.rate FROM (VALUES (1, im.default_price), (2, round(a.line_value / a.quantity, 6))) AS c(ord, rate)
                 WHERE round((a.stock_before * c.rate + a.line_value) / (a.stock_before + a.quantity), 6) = a.avg_after ORDER BY c.ord LIMIT 1),
                round(NULLIF(greatest((a.avg_after * (a.stock_before + a.quantity) - a.line_value) / a.stock_before, 0), 0), 6), a.avg_after)
              ELSE COALESCE(im.default_price, a.avg_after) END
  FROM stock_movement sm JOIN stock_location sl ON sl.id = sm.location_id AND sl.branch_id = p_branch_id JOIN item_master im ON im.id = sm.item_id AND im.branch_id = p_branch_id
  LEFT JOIN LATERAL (SELECT h.avg_after FROM item_cost_history h WHERE h.branch_id = im.branch_id AND h.item_id = im.id AND h.created_at < sm.created_at
    ORDER BY h.created_at DESC, h.id DESC LIMIT 1) b ON true
  LEFT JOIN LATERAL (SELECT h.id, h.stock_before, h.quantity, h.line_value, h.avg_after FROM item_cost_history h WHERE h.branch_id = im.branch_id AND h.item_id = im.id
    AND h.created_at >= sm.created_at AND h.created_at < ((p_to + 1)::timestamp AT TIME ZONE 'Asia/Karachi') ORDER BY h.created_at, h.id LIMIT 1) a ON true
  WHERE sm.movement_type = 'OPENING' AND sm.created_at <= p_known
    AND ((sm.created_at >= (p_from::timestamp AT TIME ZONE 'Asia/Karachi') AND sm.created_at < ((p_to + 1)::timestamp AT TIME ZONE 'Asia/Karachi')) OR sm.id = ANY (p_also))
$$;

-- 3. The figures of a month, as 0830 with the parts marked 0960: late_opening = all of it in this month, late_unposted = what its entries do not hold yet (a later lock).
--    Every stock figure stays as it was; only what the books hold beside it is now complete.
DROP FUNCTION acc_month_figures(text, uuid, timestamptz);
CREATE FUNCTION acc_month_figures(p_branch_id text, p_month_id uuid, p_known timestamptz)
RETURNS TABLE (opening_stock numeric, purchases numeric, returned numeric, returned_lost numeric, wasted numeric, posted_before numeric, adjusted numeric, count_difference numeric, closing_stock numeric,
  used numeric, uncounted jsonb, unvalued jsonb, late_opening numeric, late_unposted numeric, late_items jsonb) LANGUAGE sql STABLE AS $$
  WITH m AS (SELECT mo.start_date, mo.end_date FROM acc_month mo WHERE mo.id = p_month_id AND mo.branch_id = p_branch_id),
  book AS (
    -- The opening entry stands on the first day of its month, and a correction of it too: both are the opening stock, not a movement.
    SELECT COALESCE(sum(l.debit - l.credit) FILTER (WHERE a.system_key = 'STOCK' AND (l.entry_date < m.start_date OR l.rule IS NULL)), 0) AS opening,
           COALESCE(sum(l.debit - l.credit) FILTER (WHERE a.system_key = 'STOCK' AND l.entry_date >= m.start_date AND l.rule = 'P1'), 0) AS bought,
           COALESCE(sum(l.credit - l.debit) FILTER (WHERE a.system_key = 'STOCK' AND l.entry_date >= m.start_date AND l.rule = 'P3'), 0) AS returned,
           COALESCE(sum(l.debit - l.credit) FILTER (WHERE a.system_key = 'FOOD_USED' AND l.entry_date >= m.start_date AND l.rule = 'P3'), 0) AS lost,
           COALESCE(sum(l.credit - l.debit) FILTER (WHERE a.system_key = 'STOCK' AND l.entry_date >= m.start_date AND l.rule = 'P10'), 0) AS wasted,
           COALESCE(sum(l.credit - l.debit) FILTER (WHERE a.system_key = 'STOCK' AND l.entry_date >= m.start_date AND l.rule = 'P11'), 0) AS posted,
           COALESCE(sum(l.debit - l.credit) FILTER (WHERE a.system_key = 'STOCK' AND l.entry_date >= m.start_date AND l.rule = 'P12'), 0) AS late_booked, -- 0960
           COALESCE(sum(l.debit - l.credit) FILTER (WHERE a.system_key = 'STOCK'), 0) AS balance
    FROM m JOIN acc_account a ON a.branch_id = p_branch_id AND a.system_key IN ('STOCK', 'FOOD_USED')
    LEFT JOIN acc_ledger_line l ON l.branch_id = p_branch_id AND l.account_id = a.id AND l.entry_date <= m.end_date
  ), held AS MATERIALIZED ( -- 0960: read once, asked twice
    SELECT s.* FROM m CROSS JOIN LATERAL inventory_accounts_stock_read(p_branch_id, m.end_date + 1, p_known) s
  ), stock AS (
    SELECT COALESCE(sum(s.value), 0) AS value,
           COALESCE(jsonb_agg(jsonb_build_object('item_id', s.item_id, 'item_name', s.item_name, 'location_id', s.location_id, 'location_name', s.location_name, 'quantity', s.quantity::text,
             'reason', CASE WHEN s.quantity < 0 THEN 'MINUS' ELSE 'NO_RATE' END) ORDER BY s.item_name, s.location_name) FILTER (WHERE s.value IS NULL), '[]') AS unvalued
    FROM held s
  ), carried AS ( -- 0960: without a rate at the end of the month before (its last close says so): valued in the first month that has one
    SELECT COALESCE(array_agg((x->>'movement_id')::uuid), '{}') AS ids
    FROM m JOIN acc_month p ON p.branch_id = p_branch_id AND p.end_date = m.start_date - 1
    CROSS JOIN LATERAL (SELECT c.late_items FROM acc_month_close c WHERE c.month_id = p.id ORDER BY c.close_no DESC LIMIT 1) c
    CROSS JOIN LATERAL jsonb_array_elements(c.late_items) x WHERE x->>'value' IS NULL
  ), opened AS ( -- 0960. A rate that only a late receipt gives is the one the stock figure took.
    SELECT r.movement_id, r.item_id, r.quantity, COALESCE(r.rate, (SELECT max(h.unit_cost) FROM held h WHERE h.item_id = r.item_id)) AS rate
    FROM m CROSS JOIN carried c CROSS JOIN LATERAL inventory_accounts_late_opening_read(p_branch_id, m.start_date, m.end_date, p_known, c.ids) r
  ), opened_sum AS (
    SELECT COALESCE(sum(round(o.quantity * o.rate, 2)), 0) AS value, COALESCE(jsonb_agg(jsonb_build_object('movement_id', o.movement_id, 'item_id', o.item_id, 'quantity', o.quantity::text,
      'rate', o.rate::text, 'value', round(o.quantity * o.rate, 2)::text) ORDER BY o.movement_id), '[]') AS items
    FROM opened o
  ), late AS (
    SELECT COALESCE(sum(l.debit - l.credit), 0) AS value FROM m JOIN acc_account a ON a.branch_id = p_branch_id AND a.system_key = 'STOCK'
    JOIN acc_ledger_line l ON l.branch_id = p_branch_id AND l.account_id = a.id AND l.kind = 'AUTO' AND l.event_date <= m.end_date AND l.entry_date > m.end_date
  ), month AS (
    SELECT COALESCE(sum(r.amount) FILTER (WHERE r.part = 'ADJUSTMENT'), 0) AS adjusted, COALESCE(sum(r.amount) FILTER (WHERE r.part = 'COUNT'), 0) AS counted,
           COALESCE(jsonb_agg(jsonb_build_object('location_id', r.location_id, 'name', r.location_name, 'items', r.items, 'open_counts', r.open_counts) ORDER BY r.location_name) FILTER (WHERE r.part = 'PLACE'), '[]') AS places
    FROM m CROSS JOIN LATERAL inventory_accounts_month_read(p_branch_id, m.start_date, m.end_date, p_known) r
  )
  SELECT b.opening, b.bought, b.returned, b.lost, b.wasted, b.posted, x.adjusted, x.counted, s.value - y.value, b.balance + (o.value - b.late_booked) - (s.value - y.value), x.places, s.unvalued,
         o.value, o.value - b.late_booked, o.items
  FROM book b CROSS JOIN stock s CROSS JOIN late y CROSS JOIN month x CROSS JOIN opened_sum o
$$;
DO $$ DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['inventory_accounts_late_opening_read(text, date, date, timestamptz, uuid[])', 'acc_month_figures(text, uuid, timestamptz)'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %I, pg_temp', f, current_schema());
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;
ALTER FUNCTION acc_month_figures(text, uuid, timestamptz) SET jit = off;

-- 4. The close writes P12 beside P11 and stores what it took. Changed in place (each text must stand exactly once), so owner, rights, search_path and jit stay.
CREATE FUNCTION pg_temp.late_patch(p_function regprocedure, p_old text, p_new text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE def text := pg_get_functiondef(p_function); found integer := (length(def) - length(replace(def, p_old, ''))) / length(p_old);
BEGIN
  IF found <> 1 THEN
    RAISE EXCEPTION 'Patch of %: its place stands % times: %', p_function, found, p_old;
  END IF;
  EXECUTE replace(def, p_old, p_new);
END $$;
SELECT pg_temp.late_patch('acc_close_month(text, uuid, uuid, uuid[])', $q$IF f.used <> 0 THEN$q$,
  $q$IF f.used <> 0 OR f.late_unposted <> 0 THEN$q$);
SELECT pg_temp.late_patch('acc_close_month(text, uuid, uuid, uuid[])', $q$THEN ', durusti' END,$q$,
  $q$THEN ', durusti' END, CASE WHEN f.late_unposted <> 0 THEN ', shuru ka stock' END,$q$);
SELECT pg_temp.late_patch('acc_close_month(text, uuid, uuid, uuid[])', $q$v.remark, 'P11'$q$,
  $q$v.remark, CASE WHEN v.ord < 5 THEN 'P11' ELSE 'P12' END$q$);
SELECT pg_temp.late_patch('acc_close_month(text, uuid, uuid, uuid[])', $q$(4, 'STOCK', -f.used, 'Ginti ke baad stock'))$q$,
  $q$(4, 'STOCK', -f.used, 'Ginti ke baad stock'), (5, 'STOCK', f.late_unposted, 'Shuru ka stock jo baad mein likha'), (6, 'OWNER_CAPITAL', -f.late_unposted, 'Shuru ka stock jo baad mein likha'))$q$);
SELECT pg_temp.late_patch('acc_close_month(text, uuid, uuid, uuid[])', $q$uncounted, unvalued, closed_by)$q$,
  $q$uncounted, unvalued, closed_by, late_opening, late_items)$q$);
SELECT pg_temp.late_patch('acc_close_month(text, uuid, uuid, uuid[])', $q$f.uncounted, f.unvalued, p_user_id)$q$,
  $q$f.uncounted, f.unvalued, p_user_id, f.late_opening, f.late_items)$q$);
DROP FUNCTION pg_temp.late_patch(regprocedure, text, text);

-- Down Migration
-- Refuses (and changes nothing) once a close took opening stock or saw some without a rate: entries and closes are never deleted. Else the schema before it, exactly. Then run runtime-grants.sql.
LOCK TABLE acc_entry, acc_entry_line, acc_month, acc_month_close IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM acc_entry_line WHERE rule = 'P12') OR EXISTS (SELECT 1 FROM acc_month_close WHERE late_opening <> 0 OR late_items <> '[]') THEN
    RAISE EXCEPTION 'Rollback of 202612310960 refused: a closed month holds opening stock written after the books began, and that is never deleted';
  END IF;
END $$;
CREATE FUNCTION pg_temp.late_patch(p_function regprocedure, p_old text, p_new text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE def text := pg_get_functiondef(p_function); found integer := (length(def) - length(replace(def, p_old, ''))) / length(p_old);
BEGIN
  IF found <> 1 THEN
    RAISE EXCEPTION 'Patch of %: its place stands % times: %', p_function, found, p_old;
  END IF;
  EXECUTE replace(def, p_old, p_new);
END $$;
SELECT pg_temp.late_patch('acc_close_month(text, uuid, uuid, uuid[])', $q$f.uncounted, f.unvalued, p_user_id, f.late_opening, f.late_items)$q$,
  $q$f.uncounted, f.unvalued, p_user_id)$q$);
SELECT pg_temp.late_patch('acc_close_month(text, uuid, uuid, uuid[])', $q$uncounted, unvalued, closed_by, late_opening, late_items)$q$,
  $q$uncounted, unvalued, closed_by)$q$);
SELECT pg_temp.late_patch('acc_close_month(text, uuid, uuid, uuid[])', $q$(4, 'STOCK', -f.used, 'Ginti ke baad stock'), (5, 'STOCK', f.late_unposted, 'Shuru ka stock jo baad mein likha'), (6, 'OWNER_CAPITAL', -f.late_unposted, 'Shuru ka stock jo baad mein likha'))$q$,
  $q$(4, 'STOCK', -f.used, 'Ginti ke baad stock'))$q$);
SELECT pg_temp.late_patch('acc_close_month(text, uuid, uuid, uuid[])', $q$v.remark, CASE WHEN v.ord < 5 THEN 'P11' ELSE 'P12' END$q$,
  $q$v.remark, 'P11'$q$);
SELECT pg_temp.late_patch('acc_close_month(text, uuid, uuid, uuid[])', $q$THEN ', durusti' END, CASE WHEN f.late_unposted <> 0 THEN ', shuru ka stock' END,$q$,
  $q$THEN ', durusti' END,$q$);
SELECT pg_temp.late_patch('acc_close_month(text, uuid, uuid, uuid[])', $q$IF f.used <> 0 OR f.late_unposted <> 0 THEN$q$,
  $q$IF f.used <> 0 THEN$q$);
DROP FUNCTION pg_temp.late_patch(regprocedure, text, text);
DROP FUNCTION acc_month_figures(text, uuid, timestamptz);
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
DO $$ DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['acc_month_figures(text, uuid, timestamptz)'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %I, pg_temp', f, current_schema());
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;
ALTER FUNCTION acc_month_figures(text, uuid, timestamptz) SET jit = off;
DROP FUNCTION inventory_accounts_late_opening_read(text, date, date, timestamptz, uuid[]);
ALTER TABLE acc_month_close DROP CONSTRAINT acc_month_close_food, DROP CONSTRAINT acc_month_close_no_nan, DROP COLUMN late_opening, DROP COLUMN late_items,
  ADD CONSTRAINT acc_month_close_food CHECK (food_used = opening_stock + purchases - returned + returned_lost - wasted - closing_stock),
  ADD CONSTRAINT acc_month_close_no_nan CHECK (opening_stock <> 'NaN' AND purchases <> 'NaN' AND returned <> 'NaN' AND returned_lost <> 'NaN' AND wasted <> 'NaN' AND adjusted <> 'NaN' AND count_difference <> 'NaN' AND closing_stock <> 'NaN' AND food_used <> 'NaN');
