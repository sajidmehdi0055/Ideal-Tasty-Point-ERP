-- Up Migration
-- Fix: a refund no longer changes what a discount counts
-- (docs/engineering/fix-day-report-refund-discount-contract.md; owner order of
-- 2026-12-25 20:30; POS-5 contract 5.1, 5.2, 5.4, 9.2: a paid bill never
-- changes, PKQ-27, and a closed day's report never changes, M-4).
-- pos_order_discount_total() dropped the discount of a line "fully cancelled"
-- by asking pos_line_cancelled_quantity(), which also counts the cancellation
-- written with a refund (pos_cancellation.refund_id). After the refund of a
-- whole discounted line the discount of a PAID order therefore read lower than
-- its bill's, and its order discount could even go up.
-- A discount is part of the bill, and the bill takes only the cancellations
-- made before payment (pos_order_cancelled_total: refund_id IS NULL). The
-- discount now asks the same question of a line.
-- One new function, one function body replaced. No table, column, constraint,
-- index, trigger, grant or row changes; nothing is back-filled (no stored
-- figure holds the wrong number: pos_bill and pos_rider_handover take their
-- discount before any refund can exist).
-- pos_line_cancelled_quantity() is unchanged: stock, the kitchen, the lines of
-- an order, the cancellation and spare guards and the item report still count
-- every cancellation, a refund's too.
-- The backend's discount list (src/pos/persistence/pos5-sql.ts DISCOUNT_SELECT:
-- counted_amount of the order screen, the bill's discount lines and section 3
-- of the day report) asks the new function too.

-- How much of a line was cancelled before payment (cancellations written with
-- a refund not counted: they belong to the refund, not to the bill).
CREATE FUNCTION pos_line_cancelled_before_payment(p_line_id uuid) RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT COALESCE(sum(cl.quantity), 0)::integer FROM pos_cancellation_line cl JOIN pos_cancellation c ON c.id = cl.cancellation_id
  WHERE cl.line_id = p_line_id AND c.refund_id IS NULL
$$;

-- The discount of an order now: its active line discounts (of lines not fully
-- cancelled before payment) + its active order discount, which is at most the
-- amount fixed when it was given, for a PERCENT at most that percent of the
-- base now, and never more than the base now (items after cancellations before
-- payment - line discounts). For a paid order this is its bill's discount.
CREATE OR REPLACE FUNCTION pos_order_discount_total(p_order_id uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
  WITH lines AS (
    SELECT COALESCE(sum(d.amount), 0) AS amount FROM pos_discount d JOIN pos_order_line l ON l.id = d.line_id
    WHERE d.order_id = p_order_id AND d.status = 'ACTIVE' AND l.quantity > pos_line_cancelled_before_payment(l.id)),
  base AS (
    SELECT GREATEST(o.items_total - pos_order_cancelled_total(o.id) - lines.amount, 0) AS amount FROM pos_order o, lines WHERE o.id = p_order_id)
  SELECT (lines.amount + COALESCE((
    SELECT LEAST(d.amount, pos_discount_amount(base.amount, d.discount_kind, d.value)) FROM pos_discount d
    WHERE d.order_id = p_order_id AND d.status = 'ACTIVE' AND d.line_id IS NULL), 0))::numeric(14,2)
  FROM lines, base
$$;

-- Down Migration
-- Restores pos_order_discount_total() exactly as in 202612200010 Up and drops
-- the new function. Nothing is stored by this migration, so no row changes and
-- nothing is refused; the defect it fixed comes back. The backend of this fix
-- calls pos_line_cancelled_before_payment(): roll the backend back first.
CREATE OR REPLACE FUNCTION pos_order_discount_total(p_order_id uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
  WITH lines AS (
    SELECT COALESCE(sum(d.amount), 0) AS amount FROM pos_discount d JOIN pos_order_line l ON l.id = d.line_id
    WHERE d.order_id = p_order_id AND d.status = 'ACTIVE' AND l.quantity > pos_line_cancelled_quantity(l.id)),
  base AS (
    SELECT GREATEST(o.items_total - pos_order_cancelled_total(o.id) - lines.amount, 0) AS amount FROM pos_order o, lines WHERE o.id = p_order_id)
  SELECT (lines.amount + COALESCE((
    SELECT LEAST(d.amount, pos_discount_amount(base.amount, d.discount_kind, d.value)) FROM pos_discount d
    WHERE d.order_id = p_order_id AND d.status = 'ACTIVE' AND d.line_id IS NULL), 0))::numeric(14,2)
  FROM lines, base
$$;

DROP FUNCTION pos_line_cancelled_before_payment(uuid);
