-- Up Migration
-- POS-5 (docs/engineering/pos-5-contract.md; plan docs/engineering/pos-kds-purchaser-plan.md
-- B.7 R-70 ... R-76, the POS-5 section; owner answers 2026-12-13: PKQ-10 "Haan,
-- wajah ke saath" -- a Manager / Owner at the counter discounts or cancels
-- directly with a reason, recorded; a Cashier always asks for approval;
-- nobody approves his own request -- and PKQ-11 (the four day-close reports);
-- revision 2, owner answers 2026-12-13 (second form): PKQ-66 a card / online
-- payment may be refunded in cash with an Owner / Manager approval, PKQ-67
-- only bills of the last 7 days are refunded, PKQ-68 / PKQ-69 no cancel is
-- wastage by itself: food already made is a "spare" that another customer can
-- get, PKQ-70 a rider write-off is recorded and becomes the rider's debt,
-- paid back later at any POS):
-- discounts (amount or percent, on a line or the whole order, before
-- payment), cancellations of lines or of a whole order (before or after the
-- kitchen made it; the department screen sees it until "Seen"; food already
-- made becomes a spare for another customer, wasted only when unused),
-- refunds of paid bills (new numbered
-- documents linked to the bill and to the payment parts they reverse; cash
-- out of the refunding cashier's own shift, never more than the drawer,
-- also for a card / online part with an approver, PKQ-66; credit back into
-- the customer's ledger; bills of the last 7 days, PKQ-67), approval requests (PENDING ->
-- APPROVED / REJECTED / WITHDRAWN / STALE), the write-off of what a rider
-- never brought back (POS-4 O-21; Manager / Owner, with a reason) and the
-- rider's debt from it, paid back at any POS (PKQ-70), spares and their use,
-- retry identities, document numbers APPROVAL / REFUND / RIDER_WRITEOFF /
-- RIDER_DEBT, the money audit, the notification entity types
-- POS_APPROVAL_REQUEST and POS_BUSINESS_DAY, the live type KDS_SPARE,
-- permissions.
-- Revision 3 (re-check of 5b1b48a): an approval request needs the OPEN day
-- (locked FOR SHARE: no request slips past a day close); PKQ-67 also counts
-- 7 days from the payment (Karachi date); a business day is never opened
-- for a date after today (Karachi) or before the branch's latest day; a
-- department screen or kitchen user opens no shift and receives no rider
-- debt; the entity type POS_REFUND (card / JazzCash paid back in cash,
-- Owners told); the shared-list helper parses quoted values exactly and
-- refuses a list it does not recognise.
-- A paid bill never changes (PKQ-27): its row is not touched; a refund is a
-- new document. The order keeps every line as sold: a cancellation is a row;
-- a line's kitchen status becomes CANCELLED only so that the department
-- screen and the ticket follow it.
-- Additive: new tables, columns, functions and triggers. Re-created functions
-- (Down restores their earlier text exactly): pos_guard_order_line (POS-2;
-- NEW / READY -> CANCELLED), pos_check_ticket_state (POS-2; a ticket whose
-- lines are all cancelled is CANCELLED), pos_guard_business_day (POS-4; a
-- cancelled order and an order written off with its rider are not
-- "unpaid"), pos_guard_rider_handover (POS-4; the snapshot carries the
-- cancelled and discounted amounts; OUT -> CANCELLED / WRITTEN_OFF),
-- pos_riders_out_digest, pos_riders_out_matches, pos_guard_business_day_riders
-- (POS-4; change written off is no longer out), pos_check_doc_counter_used
-- (new kinds). CHECKs replaced: pos_bill discount / tax / total,
-- pos_rider_handover status / bill, kds_ticket status / ready,
-- pos_order_line ready, pos_cash_entry kind / by-kind, pos_customer_ledger
-- kind / by-kind, document kinds, money-audit kinds, kds-ticket-audit
-- actions, outbox / notification entity types, data_change types and
-- department scope. No existing row changes.

-- 0. Shared CHECK lists of platform tables (outbox / notification entity
-- types, data_change types) are widened relative to their current
-- definition, so another module's values added before or after POS-5 are
-- kept; Down removes only POS-5's own values (Security review MINOR-1). The
-- helper lives in pg_temp for this migration's session only. Revision 3
-- (re-check MINOR F): every quoted value is read whole (any character, a
-- doubled quote un-doubled), and the constraint must be exactly the list
-- PostgreSQL renders for those values (col = ANY (ARRAY['A'::text, ...]));
-- any other shape is refused, so nothing is ever silently dropped.
CREATE OR REPLACE FUNCTION pg_temp.pos5_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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
  SELECT array_agg(v ORDER BY o) INTO wanted FROM (
    SELECT v, o FROM unnest(current_values) WITH ORDINALITY AS x(v, o) WHERE NOT (v = ANY (p_remove))
    UNION ALL
    SELECT v, 100000 + o FROM unnest(p_add) WITH ORDINALITY AS y(v, o) WHERE NOT (v = ANY (current_values))) z;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', p_table, p_constraint);
  EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (%I IN (%s))', p_table, p_constraint, p_column,
    (SELECT string_agg(quote_literal(v), ', ') FROM unnest(wanted) AS v));
END $$;

-- 1. The money of a discount.
-- A discount's money: PERCENT = base x value / 100, half up to the paisa (the
-- tax function's EXCLUSIVE formula, POS-3 5.1); AMOUNT = the value, never
-- more than the base.
CREATE FUNCTION pos_discount_amount(p_base numeric, p_kind text, p_value numeric) RETURNS numeric
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT (CASE p_kind WHEN 'PERCENT' THEN pos_bill_tax(p_base, 'EXCLUSIVE', p_value) ELSE LEAST(p_value, p_base) END)::numeric(14,2)
$$;

-- 2. Cancellations (R-37, R-70, R-74): one header per action, one row per
-- line it cancels. A cancellation of an UNPAID order changes its bill; a
-- cancellation of a PAID order is written only together with a refund
-- (refund_id). scope ORDER cancels everything left and closes the order.
CREATE TABLE pos_cancellation (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  order_id uuid NOT NULL,
  scope text NOT NULL CHECK (scope IN ('LINES', 'ORDER')),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 200 AND reason = btrim(reason)),
  requested_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  approved_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  approval_request_id uuid,
  refund_id uuid,
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_cancellation_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_cancellation_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_cancellation_approval CHECK ((approved_by IS NULL) = (approval_request_id IS NULL)
    AND (approved_by IS NULL OR approved_by <> requested_by))
);
CREATE UNIQUE INDEX pos_cancellation_one_whole ON pos_cancellation (order_id) WHERE scope = 'ORDER';
CREATE INDEX pos_cancellation_order_idx ON pos_cancellation (order_id);
CREATE INDEX pos_cancellation_branch_idx ON pos_cancellation (branch_id, created_at DESC, id DESC);

CREATE TABLE pos_cancellation_line (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  cancellation_id uuid NOT NULL,
  line_id uuid NOT NULL,
  quantity smallint NOT NULL CHECK (quantity BETWEEN 1 AND 999),
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  -- The kitchen state at the cancel: BEFORE_READY (not made), AFTER_READY
  -- (made: becomes a spare, PKQ-69), AFTER_DONE (handed over: a spare when the
  -- food came back). No cancel is wastage by itself (PKQ-68 / PKQ-69).
  stage text NOT NULL CHECK (stage IN ('BEFORE_READY', 'AFTER_READY', 'AFTER_DONE')),
  ready_seq integer NOT NULL CHECK (ready_seq >= 0),
  -- Set when the department screen must see the cancel (the order was not Done):
  -- the line's ticket; "Seen" once (seen_by: the screen or the person).
  ticket_id uuid,
  seen_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  seen_at timestamptz,
  CONSTRAINT pos_cancellation_line_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_cancellation_line_once UNIQUE (cancellation_id, line_id),
  CONSTRAINT pos_cancellation_line_head FOREIGN KEY (cancellation_id, branch_id) REFERENCES pos_cancellation (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_cancellation_line_line FOREIGN KEY (line_id, branch_id) REFERENCES pos_order_line (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_cancellation_line_ticket FOREIGN KEY (ticket_id, branch_id) REFERENCES kds_ticket (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_cancellation_line_seen CHECK ((seen_at IS NULL) = (seen_by IS NULL) AND (seen_at IS NULL OR ticket_id IS NOT NULL))
);
CREATE INDEX pos_cancellation_line_line_idx ON pos_cancellation_line (line_id);
CREATE INDEX pos_cancellation_line_unseen_idx ON pos_cancellation_line (ticket_id) WHERE ticket_id IS NOT NULL AND seen_at IS NULL;

-- 2b. Spares (PKQ-68 / PKQ-69): food the kitchen already made for a line that
-- was then cancelled (AFTER_READY; AFTER_DONE when it came back) can be given
-- to another customer. One spare per such cancellation line, in its
-- department, for its menu item size and quantity, in the OPEN day. The
-- department uses it for a new line of the same size ("Use spare": the line
-- is marked Ready from the spare, pos_spare_use; POS-6 deducts no stock for
-- that Ready). OPEN -> USED (all of it used) or WASTED (a Manager, with a
-- reason; at the latest the day close, which closes every unused spare of the
-- day as WASTED). Never deleted.
CREATE TABLE pos_spare (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  cancellation_line_id uuid NOT NULL,
  business_day_id uuid NOT NULL,
  department_id uuid NOT NULL,
  menu_item_id uuid NOT NULL,
  menu_item_size_id uuid NOT NULL,
  quantity smallint NOT NULL CHECK (quantity BETWEEN 1 AND 999),
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'USED', 'WASTED')),
  closed_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  closed_at timestamptz,
  close_reason text CHECK (close_reason IS NULL OR (char_length(close_reason) BETWEEN 3 AND 200 AND close_reason = btrim(close_reason))),
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_spare_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_spare_one_per_line UNIQUE (cancellation_line_id),
  CONSTRAINT pos_spare_cancellation_line FOREIGN KEY (cancellation_line_id, branch_id) REFERENCES pos_cancellation_line (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_spare_day FOREIGN KEY (business_day_id, branch_id) REFERENCES pos_business_day (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_spare_department FOREIGN KEY (department_id, branch_id) REFERENCES pos_department (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_spare_item FOREIGN KEY (menu_item_id, branch_id) REFERENCES menu_item (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_spare_size FOREIGN KEY (menu_item_size_id, branch_id) REFERENCES menu_item_size (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_spare_closed CHECK ((status = 'OPEN') = (closed_at IS NULL) AND (closed_at IS NULL) = (closed_by IS NULL)
    AND (status = 'WASTED') = (close_reason IS NOT NULL))
);
CREATE INDEX pos_spare_open_idx ON pos_spare (department_id, menu_item_size_id, created_at) WHERE status = 'OPEN';
CREATE INDEX pos_spare_day_idx ON pos_spare (business_day_id, created_at, id);

CREATE TABLE pos_spare_use (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  spare_id uuid NOT NULL,
  line_id uuid NOT NULL,
  ready_seq integer NOT NULL CHECK (ready_seq > 0),
  quantity smallint NOT NULL CHECK (quantity BETWEEN 1 AND 999),
  used_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_spare_use_spare FOREIGN KEY (spare_id, branch_id) REFERENCES pos_spare (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_spare_use_line FOREIGN KEY (line_id, branch_id) REFERENCES pos_order_line (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_spare_use_once UNIQUE (line_id, ready_seq)
);
CREATE INDEX pos_spare_use_spare_idx ON pos_spare_use (spare_id);

-- How much of a line is cancelled (all cancellations, before or after payment).
CREATE FUNCTION pos_line_cancelled_quantity(p_line_id uuid) RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT COALESCE(sum(quantity), 0)::integer FROM pos_cancellation_line WHERE line_id = p_line_id
$$;

-- The value cancelled before payment (the bill takes it); a cancellation
-- written with a refund belongs to the refund, not to the bill.
CREATE FUNCTION pos_order_cancelled_total(p_order_id uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE(sum(cl.amount), 0)::numeric(14,2) FROM pos_cancellation c JOIN pos_cancellation_line cl ON cl.cancellation_id = c.id
  WHERE c.order_id = p_order_id AND c.refund_id IS NULL
$$;

-- 3. Discounts (R-70, PKQ-10): AMOUNT or PERCENT, on one ITEM / DEAL line or on
-- the whole order (its items after cancellations and line discounts; never
-- the delivery charge), before payment only. `amount` is the money fixed when
-- the discount is given (the approver saw it); an order discount later only
-- goes down (pos_order_discount_total). At most one active discount per line
-- and one per order; removed (status REMOVED) only while the order is unpaid.
CREATE TABLE pos_discount (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  order_id uuid NOT NULL,
  line_id uuid,
  discount_kind text NOT NULL CHECK (discount_kind IN ('AMOUNT', 'PERCENT')),
  value numeric(14,2) NOT NULL CHECK (value > 0),
  base_amount numeric(14,2) NOT NULL CHECK (base_amount > 0),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 200 AND reason = btrim(reason)),
  requested_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  approved_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  approval_request_id uuid,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REMOVED')),
  removed_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  removed_at timestamptz,
  remove_reason text CHECK (remove_reason IS NULL OR (char_length(remove_reason) BETWEEN 3 AND 200 AND remove_reason = btrim(remove_reason))),
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_discount_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_discount_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_discount_line FOREIGN KEY (line_id, branch_id) REFERENCES pos_order_line (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_discount_value CHECK (discount_kind = 'AMOUNT' OR value <= 100),
  CONSTRAINT pos_discount_money CHECK (amount <= base_amount AND amount = pos_discount_amount(base_amount, discount_kind, value)),
  CONSTRAINT pos_discount_approval CHECK ((approved_by IS NULL) = (approval_request_id IS NULL)
    AND (approved_by IS NULL OR approved_by <> requested_by)),
  CONSTRAINT pos_discount_removed CHECK ((status = 'REMOVED') = (removed_at IS NOT NULL)
    AND (removed_at IS NULL) = (removed_by IS NULL) AND (removed_at IS NULL) = (remove_reason IS NULL))
);
CREATE UNIQUE INDEX pos_discount_one_per_order ON pos_discount (order_id) WHERE status = 'ACTIVE' AND line_id IS NULL;
CREATE UNIQUE INDEX pos_discount_one_per_line ON pos_discount (line_id) WHERE status = 'ACTIVE' AND line_id IS NOT NULL;
CREATE INDEX pos_discount_order_idx ON pos_discount (order_id);
CREATE INDEX pos_discount_branch_idx ON pos_discount (branch_id, created_at DESC, id DESC);

-- The discount of an order now: its active line discounts (of lines not fully
-- cancelled) + its active order discount, which is at most the amount fixed
-- when it was given, for a PERCENT at most that percent of the base now, and
-- never more than the base now (items after cancellations - line discounts).
CREATE FUNCTION pos_order_discount_total(p_order_id uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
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

-- 4. Refunds of a paid bill (R-46, PKQ-27: the bill never changes): a numbered
-- document in the refunding cashier's OPEN day, only for a bill of that day or
-- of the 7 business dates before it (PKQ-67); one part per payment part it
-- reverses (never more than that part less earlier refunds), paid back by the
-- same method or, for a card / online part, in cash (PKQ-66). Cash leaves the
-- refunding cashier's own open shift (REFUND cash entry, never more than the
-- drawer); a CREDIT part goes back into the
-- customer's ledger (REVERSAL); CARD / ONLINE parts are paid back outside the
-- system and recorded with a reference. tax_amount: the tax inside the
-- refund (pos_refund_tax). Never changes, never deleted.
CREATE TABLE pos_refund (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  refund_number bigint NOT NULL CHECK (refund_number > 0),
  bill_id uuid NOT NULL,
  order_id uuid NOT NULL,
  business_day_id uuid NOT NULL,
  shift_id uuid,
  refunded_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  approved_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  approval_request_id uuid,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  tax_amount numeric(14,2) NOT NULL CHECK (tax_amount >= 0),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 200 AND reason = btrim(reason)),
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_refund_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_refund_number_unique UNIQUE (branch_id, refund_number),
  CONSTRAINT pos_refund_bill FOREIGN KEY (bill_id, branch_id) REFERENCES pos_bill (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_refund_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_refund_day FOREIGN KEY (business_day_id, branch_id) REFERENCES pos_business_day (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_refund_shift FOREIGN KEY (shift_id, branch_id) REFERENCES pos_shift (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_refund_approval CHECK ((approved_by IS NULL) = (approval_request_id IS NULL)
    AND (approved_by IS NULL OR approved_by <> refunded_by)),
  CONSTRAINT pos_refund_tax_part CHECK (tax_amount <= amount)
);
CREATE INDEX pos_refund_bill_idx ON pos_refund (bill_id);
CREATE INDEX pos_refund_day_idx ON pos_refund (business_day_id, created_at, id);
CREATE INDEX pos_refund_shift_idx ON pos_refund (shift_id) WHERE shift_id IS NOT NULL;

CREATE TABLE pos_refund_part (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  refund_id uuid NOT NULL,
  part_no smallint NOT NULL CHECK (part_no BETWEEN 1 AND 10),
  payment_id uuid NOT NULL,
  method_kind text NOT NULL CHECK (method_kind IN ('CASH', 'CARD', 'ONLINE', 'CREDIT')),
  method_name text NOT NULL CHECK (char_length(method_name) BETWEEN 1 AND 40),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  -- How the money goes back (PKQ-66): by the part's own method, or in CASH for
  -- a CARD / ONLINE part (an approver's decision; out of the refunding
  -- cashier's drawer like any cash refund). method_kind / method_name stay the
  -- original payment's.
  payout_kind text NOT NULL CHECK (payout_kind IN ('CASH', 'CARD', 'ONLINE', 'CREDIT')),
  reference text CHECK (reference IS NULL OR (char_length(reference) BETWEEN 1 AND 40 AND reference = btrim(reference))),
  customer_id uuid,
  CONSTRAINT pos_refund_part_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_refund_part_no_unique UNIQUE (refund_id, part_no),
  CONSTRAINT pos_refund_part_payment_once UNIQUE (refund_id, payment_id),
  CONSTRAINT pos_refund_part_refund FOREIGN KEY (refund_id, branch_id) REFERENCES pos_refund (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_refund_part_payment FOREIGN KEY (payment_id, branch_id) REFERENCES pos_payment (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_refund_part_customer FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_refund_part_by_kind CHECK ((method_kind = 'CREDIT') = (customer_id IS NOT NULL)
    AND (payout_kind = method_kind OR (payout_kind = 'CASH' AND method_kind IN ('CARD', 'ONLINE')))
    AND (reference IS NULL OR payout_kind IN ('CARD', 'ONLINE')))
);
CREATE INDEX pos_refund_part_payment_idx ON pos_refund_part (payment_id);

-- The tax inside a refund of `amount` from a bill of `bill_total` with
-- `bill_tax`: in proportion, half up to the paisa; the refund that completes
-- the bill takes the rest, so the refunds' tax never exceeds the bill's.
CREATE FUNCTION pos_refund_tax(p_amount numeric, p_bill_total numeric, p_bill_tax numeric, p_refunded_before numeric,
  p_tax_refunded_before numeric) RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT (CASE
    WHEN p_bill_tax = 0 OR p_bill_total = 0 THEN 0
    WHEN p_refunded_before + p_amount >= p_bill_total THEN GREATEST(p_bill_tax - p_tax_refunded_before, 0)
    ELSE LEAST(div(2 * (p_amount * 100) * (p_bill_tax * 100) + (p_bill_total * 100), 2 * (p_bill_total * 100)) / 100,
               GREATEST(p_bill_tax - p_tax_refunded_before, 0)) END)::numeric(14,2)
$$;

-- 5. Approval requests (PKQ-10, R-70, R-71, R-73): a Cashier's discount,
-- cancellation or refund waits here for an Owner / Manager (notification,
-- in-app decision with fresh figures; no lock-screen money decision). One
-- PENDING request per order (any kind, POS-3 credit requests included).
-- action: the exact body the approval will carry out. basis: the order's
-- fingerprint when it was asked; an approval is possible only while the order
-- is still in that state, otherwise the request becomes STALE (asked again).
-- shift_id: a refund with a cash part names the requester's open shift (the
-- cash leaves it on approval). Nobody decides his own request.
CREATE TABLE pos_approval_request (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  request_number bigint NOT NULL CHECK (request_number > 0),
  kind text NOT NULL CHECK (kind IN ('DISCOUNT', 'CANCEL', 'REFUND')),
  order_id uuid NOT NULL,
  bill_id uuid,
  shift_id uuid,
  requested_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  action jsonb NOT NULL CHECK (jsonb_typeof(action) = 'object' AND octet_length(action::text) <= 4096),
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  bill_total_before numeric(14,2) NOT NULL CHECK (bill_total_before >= 0),
  bill_total_after numeric(14,2) NOT NULL CHECK (bill_total_after >= 0),
  basis text NOT NULL CHECK (basis ~ '^[0-9a-f]{32}$'),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 200 AND reason = btrim(reason)),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'STALE')),
  decided_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  decided_at timestamptz,
  decided_tx xid8,
  decision_note text CHECK (decision_note IS NULL OR (char_length(decision_note) BETWEEN 1 AND 200 AND decision_note = btrim(decision_note))),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_approval_request_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_approval_request_number_unique UNIQUE (branch_id, request_number),
  CONSTRAINT pos_approval_request_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_approval_request_bill FOREIGN KEY (bill_id, branch_id) REFERENCES pos_bill (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_approval_request_shift FOREIGN KEY (shift_id, branch_id) REFERENCES pos_shift (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_approval_request_by_kind CHECK ((kind = 'REFUND') = (bill_id IS NOT NULL) AND (shift_id IS NULL OR kind = 'REFUND')),
  CONSTRAINT pos_approval_request_decision CHECK ((status = 'PENDING') = (decided_at IS NULL)
    AND (decided_at IS NULL) = (decided_by IS NULL) AND (decided_at IS NULL) = (decided_tx IS NULL)
    AND (decision_note IS NULL OR status IN ('APPROVED', 'REJECTED'))
    AND (status NOT IN ('APPROVED', 'REJECTED', 'STALE') OR decided_by <> requested_by)
    AND (status <> 'WITHDRAWN' OR decided_by = requested_by))
);
CREATE UNIQUE INDEX pos_approval_request_one_pending ON pos_approval_request (order_id) WHERE status = 'PENDING';
CREATE INDEX pos_approval_request_pending_idx ON pos_approval_request (branch_id, created_at, id) WHERE status = 'PENDING';
CREATE INDEX pos_approval_request_list_idx ON pos_approval_request (branch_id, created_at DESC, id DESC);
CREATE INDEX pos_approval_request_order_idx ON pos_approval_request (order_id);
CREATE INDEX pos_approval_request_shift_idx ON pos_approval_request (shift_id) WHERE status = 'PENDING' AND shift_id IS NOT NULL;

ALTER TABLE pos_discount ADD CONSTRAINT pos_discount_request FOREIGN KEY (approval_request_id, branch_id)
  REFERENCES pos_approval_request (id, branch_id) ON DELETE RESTRICT;
ALTER TABLE pos_cancellation ADD CONSTRAINT pos_cancellation_request FOREIGN KEY (approval_request_id, branch_id)
  REFERENCES pos_approval_request (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_cancellation_refund FOREIGN KEY (refund_id, branch_id) REFERENCES pos_refund (id, branch_id) ON DELETE RESTRICT;
ALTER TABLE pos_refund ADD CONSTRAINT pos_refund_request FOREIGN KEY (approval_request_id, branch_id)
  REFERENCES pos_approval_request (id, branch_id) ON DELETE RESTRICT;
CREATE INDEX pos_cancellation_refund_idx ON pos_cancellation (refund_id) WHERE refund_id IS NOT NULL;

-- 6. Rider write-off (POS-4 O-21): what a rider never brought back -- his OUT
-- hand-overs (the order stays sold and unpaid; the money is a shortfall) and
-- his change not returned -- written off by a Manager / Owner with a reason,
-- in the OPEN day. Numbered; insert-only; one line per hand-over or slip.
CREATE TABLE pos_rider_writeoff (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  writeoff_number bigint NOT NULL CHECK (writeoff_number > 0),
  rider_id uuid NOT NULL,
  business_day_id uuid NOT NULL,
  written_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 200 AND reason = btrim(reason)),
  orders_total numeric(14,2) NOT NULL CHECK (orders_total >= 0),
  change_total numeric(14,2) NOT NULL CHECK (change_total >= 0),
  -- Security review MINOR-5: a hand-over is written off before its due time
  -- only with this explicit confirmation (recorded).
  before_due_confirmed boolean NOT NULL DEFAULT false,
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_rider_writeoff_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_rider_writeoff_number_unique UNIQUE (branch_id, writeoff_number),
  CONSTRAINT pos_rider_writeoff_rider FOREIGN KEY (rider_id, branch_id) REFERENCES pos_rider (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_writeoff_day FOREIGN KEY (business_day_id, branch_id) REFERENCES pos_business_day (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX pos_rider_writeoff_day_idx ON pos_rider_writeoff (business_day_id, created_at, id);
CREATE INDEX pos_rider_writeoff_rider_idx ON pos_rider_writeoff (rider_id, created_at DESC);

CREATE TABLE pos_rider_writeoff_line (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  writeoff_id uuid NOT NULL,
  handover_id uuid,
  slip_id uuid,
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  CONSTRAINT pos_rider_writeoff_line_head FOREIGN KEY (writeoff_id, branch_id) REFERENCES pos_rider_writeoff (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_writeoff_line_handover FOREIGN KEY (handover_id, branch_id) REFERENCES pos_rider_handover (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_writeoff_line_slip FOREIGN KEY (slip_id, branch_id) REFERENCES pos_rider_slip (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_writeoff_line_one CHECK (num_nonnulls(handover_id, slip_id) = 1),
  CONSTRAINT pos_rider_writeoff_line_handover_once UNIQUE (handover_id),
  CONSTRAINT pos_rider_writeoff_line_slip_once UNIQUE (slip_id)
);
CREATE INDEX pos_rider_writeoff_line_head_idx ON pos_rider_writeoff_line (writeoff_id);

-- 6b. Rider debt (PKQ-70 "a aorb dono"): a write-off is recorded AND becomes
-- the rider's debt (Σ write-offs - Σ debt payments, never stored), until he
-- pays it back at any POS: a numbered payment in cash into the receiving
-- cashier's own open shift (RIDER_DEBT cash entry), never more than he owes.
-- Insert-only; Idempotency-Key.
CREATE TABLE pos_rider_debt_payment (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  payment_number bigint NOT NULL CHECK (payment_number > 0),
  rider_id uuid NOT NULL,
  shift_id uuid NOT NULL,
  received_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 3 AND 200 AND note = btrim(note))),
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_rider_debt_payment_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_rider_debt_payment_number_unique UNIQUE (branch_id, payment_number),
  CONSTRAINT pos_rider_debt_payment_request_unique UNIQUE (branch_id, received_by, request_key),
  CONSTRAINT pos_rider_debt_payment_rider FOREIGN KEY (rider_id, branch_id) REFERENCES pos_rider (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_rider_debt_payment_shift FOREIGN KEY (shift_id, branch_id) REFERENCES pos_shift (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX pos_rider_debt_payment_rider_idx ON pos_rider_debt_payment (rider_id, created_at DESC);
CREATE INDEX pos_rider_debt_payment_shift_idx ON pos_rider_debt_payment (shift_id);

CREATE FUNCTION pos_rider_debt(p_rider_id uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT (COALESCE((SELECT sum(w.orders_total + w.change_total) FROM pos_rider_writeoff w WHERE w.rider_id = p_rider_id), 0)
        - COALESCE((SELECT sum(p.amount) FROM pos_rider_debt_payment p WHERE p.rider_id = p_rider_id), 0))::numeric(14,2)
$$;

-- 6c. Unpaid-bill prints (Security review M-3): every print of an unpaid bill
-- (the "bill please" slip before payment) with the total printed, so that a
-- discount, a cancellation or a delivery-charge decrease made after it (the
-- customer may pay the printed amount; revision 3, re-check N-1) is shown to
-- the approver ("Unpaid bill printed hh:mm for Rs X"), confirmed by a direct
-- actor and flagged in the day report. Insert-only; written with the
-- money-audit row ORDER / PRINT_UNPAID in the same transaction; readable by the
-- runtime (the audit is not).
CREATE TABLE pos_unpaid_print (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  order_id uuid NOT NULL,
  printed_total numeric(14,2) NOT NULL CHECK (printed_total >= 0),
  printed_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  printed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_unpaid_print_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX pos_unpaid_print_order_idx ON pos_unpaid_print (order_id, printed_at DESC);

-- 7. Retry identities (C.0.5) of the POS-5 actions: one per (branch, user,
-- Idempotency-Key); the result is the document written or the request made.
CREATE TABLE pos_action_request (
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  kind text NOT NULL CHECK (kind IN ('DISCOUNT', 'CANCEL', 'REFUND', 'RIDER_WRITEOFF')),
  discount_id uuid,
  cancellation_id uuid,
  refund_id uuid,
  writeoff_id uuid,
  approval_request_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (branch_id, actor_id, request_key),
  CONSTRAINT pos_action_request_discount FOREIGN KEY (discount_id, branch_id) REFERENCES pos_discount (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_action_request_cancellation FOREIGN KEY (cancellation_id, branch_id) REFERENCES pos_cancellation (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_action_request_refund FOREIGN KEY (refund_id, branch_id) REFERENCES pos_refund (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_action_request_writeoff FOREIGN KEY (writeoff_id, branch_id) REFERENCES pos_rider_writeoff (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_action_request_approval FOREIGN KEY (approval_request_id, branch_id)
    REFERENCES pos_approval_request (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_action_request_result CHECK (num_nonnulls(discount_id, cancellation_id, refund_id, writeoff_id, approval_request_id) = 1
    AND CASE kind WHEN 'DISCOUNT' THEN cancellation_id IS NULL AND refund_id IS NULL AND writeoff_id IS NULL
                  WHEN 'CANCEL' THEN discount_id IS NULL AND refund_id IS NULL AND writeoff_id IS NULL
                  WHEN 'REFUND' THEN discount_id IS NULL AND cancellation_id IS NULL AND writeoff_id IS NULL
                  ELSE writeoff_id IS NOT NULL END)
);

-- 8. Bills: the discount (lifted from 0, POS-3 hook) and the value cancelled
-- before payment are taken from the order when it is paid (guard below); the
-- base = items - cancelled + delivery charge - discount (discount before tax).
ALTER TABLE pos_bill
  ADD COLUMN cancelled_total numeric(14,2) NOT NULL DEFAULT 0 CHECK (cancelled_total >= 0),
  DROP CONSTRAINT pos_bill_discount_total_check,
  ADD CONSTRAINT pos_bill_discount_total_check CHECK (discount_total >= 0),
  DROP CONSTRAINT pos_bill_tax,
  DROP CONSTRAINT pos_bill_total,
  ADD CONSTRAINT pos_bill_net CHECK (cancelled_total <= subtotal AND discount_total <= subtotal - cancelled_total),
  ADD CONSTRAINT pos_bill_tax CHECK (tax_amount = pos_bill_tax(subtotal - cancelled_total + delivery_charge - discount_total, tax_mode, tax_rate)),
  ADD CONSTRAINT pos_bill_total CHECK (total = subtotal - cancelled_total + delivery_charge - discount_total
    + CASE WHEN tax_mode = 'EXCLUSIVE' THEN tax_amount ELSE 0 END);

-- The order's fingerprint for approvals: everything that changes its bill or
-- what can be done with it (items, payment, delivery charge, discounts,
-- cancellations, refunds, rider hand-over).
-- p_kitchen (Security review MINOR-4): also every line's kitchen status and
-- Ready count (a cancel or refund-with-cancel request: the stage decides
-- spares); a discount request ignores the kitchen. Both include the tax setting.
CREATE FUNCTION pos_order_fingerprint(p_order_id uuid, p_kitchen boolean) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT md5(concat_ws('|', o.items_total::text, o.last_batch_no::text, COALESCE(o.paid_at::text, '-'),
    pos_order_delivery_charge(o.id)::text,
    (SELECT concat_ws('/', COALESCE(st.tax_mode, '-'), COALESCE(st.tax_rate::text, '-'), COALESCE(st.tax_label, '-'))
       FROM pos_setting st WHERE st.branch_id = o.branch_id),
    CASE WHEN p_kitchen THEN COALESCE((SELECT string_agg(l.id::text || COALESCE(l.status, '-') || l.ready_seq::text, ',' ORDER BY l.id)
                                       FROM pos_order_line l WHERE l.order_id = o.id), '-') ELSE '-' END,
    COALESCE((SELECT string_agg(d.id::text || d.status, ',' ORDER BY d.id) FROM pos_discount d WHERE d.order_id = o.id), '-'),
    COALESCE((SELECT string_agg(cl.id::text, ',' ORDER BY cl.id) FROM pos_cancellation c JOIN pos_cancellation_line cl ON cl.cancellation_id = c.id
              WHERE c.order_id = o.id), '-'),
    COALESCE((SELECT string_agg(r.id::text, ',' ORDER BY r.id) FROM pos_refund r WHERE r.order_id = o.id), '-'),
    COALESCE((SELECT h.status FROM pos_rider_handover h WHERE h.order_id = o.id), '-')))
  FROM pos_order o WHERE o.id = p_order_id
$$;

-- 9. Guards. Lock order (contract 2.4): shift -> business day -> order counter
-- -> rider -> order -> tickets -> delivery area -> hand-over -> rider slip ->
-- bill -> approval request -> credit request -> customer -> POS setting ->
-- document counter. The service takes every lock first; the guards' locks are
-- no-op backstops.

-- 9a. An approval request (insert): PENDING, for an order of its branch in
-- the state it names, no credit approval waiting; a REFUND names the order's
-- bill and, with cash, the requester's open shift; the branch's business day
-- OPEN, locked FOR SHARE after the shift (lock order 2.4; revision 3, re-check
-- MINOR B: a day close waits for the request or the request for the close,
-- so no request is left PENDING in a closed day). Update: PENDING -> one
-- final state once; APPROVED only while the order is still in its basis
-- state; STALE only when it is not.
CREATE FUNCTION pos_guard_approval_request() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  o record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' OR NEW.decided_by IS NOT NULL THEN
      RAISE EXCEPTION 'An approval request starts PENDING';
    END IF;
    IF NEW.shift_id IS NOT NULL THEN
      SELECT status, cashier_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
      IF s.status IS DISTINCT FROM 'OPEN' OR s.cashier_id <> NEW.requested_by THEN
        RAISE EXCEPTION 'A refund request names the requester''s own open shift';
      END IF;
    END IF;
    PERFORM 1 FROM pos_business_day WHERE branch_id = NEW.branch_id AND status = 'OPEN' FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'An approval request is made only while the business day is OPEN';
    END IF;
    SELECT id, branch_id INTO o FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
    IF NEW.kind = 'REFUND' AND NOT EXISTS (SELECT 1 FROM pos_bill b WHERE b.id = NEW.bill_id AND b.order_id = NEW.order_id) THEN
      RAISE EXCEPTION 'A refund request names its order''s bill';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'An order waiting for a credit approval gets no other request';
    END IF;
    IF NEW.basis <> pos_order_fingerprint(NEW.order_id, NEW.kind <> 'DISCOUNT') THEN
      RAISE EXCEPTION 'An approval request records its order as it is now';
    END IF;
    PERFORM pos_check_money_actor(NEW.requested_by);
    NEW.created_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'decided_by', 'decided_at', 'decided_tx', 'decision_note'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'decided_by', 'decided_at', 'decided_tx', 'decision_note']) THEN
    RAISE EXCEPTION 'An approval request keeps what was asked';
  END IF;
  IF OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION 'A decided approval request never changes';
  END IF;
  IF NEW.status = 'PENDING' THEN
    RAISE EXCEPTION 'An approval request changes only by its decision';
  END IF;
  PERFORM 1 FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
  PERFORM pos_check_money_actor(NEW.decided_by);
  IF NEW.status = 'APPROVED' AND NEW.basis <> pos_order_fingerprint(NEW.order_id, NEW.kind <> 'DISCOUNT') THEN
    RAISE EXCEPTION 'The order changed since the request: it is stale, ask again';
  END IF;
  IF NEW.status = 'STALE' AND NEW.basis = pos_order_fingerprint(NEW.order_id, NEW.kind <> 'DISCOUNT') THEN
    RAISE EXCEPTION 'A request is stale only when its order changed';
  END IF;
  NEW.decided_tx := pg_current_xact_id();
  NEW.decided_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_approval_request_guard BEFORE INSERT OR UPDATE ON pos_approval_request FOR EACH ROW EXECUTE FUNCTION pos_guard_approval_request();
CREATE TRIGGER pos_approval_request_no_delete BEFORE DELETE ON pos_approval_request FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_approval_request_no_truncate BEFORE TRUNCATE ON pos_approval_request FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- A document written by an approval names that request: APPROVED in this
-- transaction, for this order and kind, asked by the document's requester and
-- decided by its approver. A direct document (a Manager / Owner, PKQ-10) is
-- refused while another request of the order waits.
-- Security review MINOR-3: a money document, decision or write-off is never
-- made by a department screen (STATION) or a KITCHEN user.
CREATE FUNCTION pos_check_money_actor(p_user_id uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_user_id IS NOT NULL AND EXISTS (SELECT 1 FROM app_user WHERE id = p_user_id AND role IN ('STATION', 'KITCHEN')) THEN
    RAISE EXCEPTION 'A department screen or kitchen user does not make money decisions';
  END IF;
END $$;

-- Security review M-1: the document of an approval carries out exactly what
-- was asked: its money (p_amount, NULL = checked elsewhere) is the request's;
-- the target and parts are compared by the guards and the deferred checks.
CREATE FUNCTION pos_check_approval_link(p_order_id uuid, p_request_id uuid, p_kinds text[], p_requested_by uuid, p_approved_by uuid,
  p_amount numeric)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  r record;
BEGIN
  PERFORM pos_check_money_actor(p_requested_by);
  PERFORM pos_check_money_actor(p_approved_by);
  IF p_request_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM pos_approval_request WHERE order_id = p_order_id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'A request of this order is waiting for approval: decide it first';
    END IF;
    RETURN;
  END IF;
  SELECT status, kind, order_id, requested_by, decided_by, decided_tx, amount INTO r FROM pos_approval_request WHERE id = p_request_id;
  IF r.status IS DISTINCT FROM 'APPROVED' OR r.decided_tx <> pg_current_xact_id() OR r.order_id <> p_order_id
     OR NOT (r.kind = ANY (p_kinds)) OR r.requested_by <> p_requested_by OR r.decided_by <> p_approved_by THEN
    RAISE EXCEPTION 'A document of an approval names the request approved in this transaction, for its order, kind, requester and approver';
  END IF;
  IF p_amount IS NOT NULL AND p_amount <> r.amount THEN
    RAISE EXCEPTION 'An approval carries out exactly the amount asked (%)', r.amount;
  END IF;
END $$;

-- The cancelled lines of a cancellation are those of a request's action:
-- {"scope": "LINES" | "ORDER", "lines": [{"line_id", "quantity"}]} (deal
-- parts follow their deal and are not listed).
CREATE FUNCTION pos_cancellation_matches(p_cancellation_id uuid, p_spec jsonb) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT p_spec IS NOT NULL AND c.scope = p_spec ->> 'scope'
     AND (c.scope = 'ORDER' OR (
       NOT EXISTS (SELECT cl.line_id, cl.quantity::integer FROM pos_cancellation_line cl JOIN pos_order_line l ON l.id = cl.line_id
                   WHERE cl.cancellation_id = c.id AND l.line_kind <> 'DEAL_PART'
                   EXCEPT SELECT (e ->> 'line_id')::uuid, (e ->> 'quantity')::integer FROM jsonb_array_elements(p_spec -> 'lines') e)
       AND NOT EXISTS (SELECT (e ->> 'line_id')::uuid, (e ->> 'quantity')::integer FROM jsonb_array_elements(p_spec -> 'lines') e
                       EXCEPT SELECT cl.line_id, cl.quantity::integer FROM pos_cancellation_line cl JOIN pos_order_line l ON l.id = cl.line_id
                       WHERE cl.cancellation_id = c.id AND l.line_kind <> 'DEAL_PART')))
  FROM pos_cancellation c WHERE c.id = p_cancellation_id
$$;

-- 9b. Discounts (insert): the order unpaid, not cancelled, never handed to a
-- rider, no credit approval waiting; a line of the order that is ITEM or
-- DEAL and not fully cancelled; base and money computed now. Update: only
-- ACTIVE -> REMOVED once, while the order is unpaid and not with a rider.
CREATE FUNCTION pos_guard_discount() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o record;
  l record;
  base numeric(14,2);
  line_discounts numeric(14,2);
BEGIN
  SELECT id, paid_at, items_total INTO o FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
  IF o.paid_at IS NOT NULL THEN
    RAISE EXCEPTION 'A paid bill never changes: a discount is given before payment (after payment: a refund)';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_rider_handover WHERE order_id = NEW.order_id) THEN
    RAISE EXCEPTION 'An order handed to a rider keeps the amount on his slip';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - ARRAY['status', 'removed_by', 'removed_at', 'remove_reason'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'removed_by', 'removed_at', 'remove_reason']) OR OLD.status <> 'ACTIVE'
       OR NEW.status <> 'REMOVED' THEN
      RAISE EXCEPTION 'A discount is only removed, once';
    END IF;
    PERFORM pos_check_money_actor(NEW.removed_by);
    NEW.removed_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'A discount starts ACTIVE';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_cancellation WHERE order_id = NEW.order_id AND scope = 'ORDER') THEN
    RAISE EXCEPTION 'A cancelled order gets no discount';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'No discount while a credit approval waits';
  END IF;
  PERFORM pos_check_approval_link(NEW.order_id, NEW.approval_request_id, ARRAY['DISCOUNT'], NEW.requested_by, NEW.approved_by, NEW.amount);
  IF NEW.approval_request_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM pos_approval_request r WHERE r.id = NEW.approval_request_id
         AND (r.action ->> 'line_id')::uuid IS NOT DISTINCT FROM NEW.line_id AND r.action ->> 'kind' = NEW.discount_kind
         AND (r.action ->> 'value')::numeric = NEW.value) THEN
    RAISE EXCEPTION 'An approved discount is the one asked (target, kind, value)';
  END IF;
  IF NEW.line_id IS NOT NULL THEN
    SELECT order_id, line_kind, quantity, unit_price, addons_unit_total, line_total INTO l FROM pos_order_line WHERE id = NEW.line_id;
    IF l.order_id IS DISTINCT FROM NEW.order_id OR l.line_kind NOT IN ('ITEM', 'DEAL') THEN
      RAISE EXCEPTION 'A line discount is on an item or deal line of its order';
    END IF;
    base := CASE WHEN l.line_kind = 'DEAL' THEN
              CASE WHEN pos_line_cancelled_quantity(NEW.line_id) = 0 THEN l.line_total ELSE 0 END
            ELSE (l.unit_price + l.addons_unit_total) * (l.quantity - pos_line_cancelled_quantity(NEW.line_id)) END;
  ELSE
    SELECT COALESCE(sum(d.amount), 0) INTO line_discounts FROM pos_discount d JOIN pos_order_line ol ON ol.id = d.line_id
      WHERE d.order_id = NEW.order_id AND d.status = 'ACTIVE' AND ol.quantity > pos_line_cancelled_quantity(ol.id);
    base := o.items_total - pos_order_cancelled_total(NEW.order_id) - line_discounts;
  END IF;
  IF base <= 0 THEN
    RAISE EXCEPTION 'Nothing is left to discount';
  END IF;
  IF NEW.base_amount <> base THEN
    RAISE EXCEPTION 'A discount is computed on its base of this moment (%)', base;
  END IF;
  IF NEW.discount_kind = 'AMOUNT' AND NEW.value > base THEN
    RAISE EXCEPTION 'A discount cannot be more than what it is given on (%)', base;
  END IF;
  NEW.created_tx := pg_current_xact_id();
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_discount_guard BEFORE INSERT OR UPDATE ON pos_discount FOR EACH ROW EXECUTE FUNCTION pos_guard_discount();
CREATE TRIGGER pos_discount_no_delete BEFORE DELETE ON pos_discount FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_discount_no_truncate BEFORE TRUNCATE ON pos_discount FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 9c. Cancellations (header): the order of its branch, locked; no credit
-- approval waiting; an UNPAID order without a refund, a PAID order only with
-- a refund of this transaction for its bill; an order OUT with a rider only
-- as a whole (its hand-over becomes CANCELLED in this transaction); not an
-- order written off with its rider; the approval link.
CREATE FUNCTION pos_guard_cancellation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o record;
  h record;
BEGIN
  SELECT id, paid_at INTO o FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'No cancellation while a credit approval waits';
  END IF;
  IF o.paid_at IS NULL AND NEW.refund_id IS NOT NULL THEN
    RAISE EXCEPTION 'An unpaid order is cancelled without a refund';
  END IF;
  IF o.paid_at IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM pos_refund r WHERE r.id = NEW.refund_id AND r.order_id = NEW.order_id AND r.created_tx = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'A paid bill never changes: a paid order is cancelled only with a refund of this transaction';
  END IF;
  SELECT status INTO h FROM pos_rider_handover WHERE order_id = NEW.order_id;
  IF h.status = 'OUT' AND NEW.scope <> 'ORDER' THEN
    RAISE EXCEPTION 'An order out with a rider is cancelled only as a whole';
  END IF;
  IF h.status = 'WRITTEN_OFF' THEN
    RAISE EXCEPTION 'An order written off with its rider is not cancelled';
  END IF;
  IF NEW.refund_id IS NOT NULL THEN
    -- A refund carries the approval (or none, for a Manager); the cancellation is
    -- its part: the same requester, approver and request (Security review M-1).
    IF NOT EXISTS (SELECT 1 FROM pos_refund r WHERE r.id = NEW.refund_id AND r.refunded_by = NEW.requested_by
                     AND r.approved_by IS NOT DISTINCT FROM NEW.approved_by AND r.approval_request_id IS NOT DISTINCT FROM NEW.approval_request_id) THEN
      RAISE EXCEPTION 'The cancellation of a refund has the refund''s requester, approver and request';
    END IF;
    PERFORM pos_check_money_actor(NEW.requested_by);
    PERFORM pos_check_money_actor(NEW.approved_by);
  ELSE
    PERFORM pos_check_approval_link(NEW.order_id, NEW.approval_request_id, ARRAY['CANCEL'], NEW.requested_by, NEW.approved_by, NEW.amount);
  END IF;
  NEW.created_tx := pg_current_xact_id();
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_cancellation_guard BEFORE INSERT ON pos_cancellation FOR EACH ROW EXECUTE FUNCTION pos_guard_cancellation();
CREATE TRIGGER pos_cancellation_immutable BEFORE UPDATE OR DELETE ON pos_cancellation FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_cancellation_no_truncate BEFORE TRUNCATE ON pos_cancellation FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- Cancellation lines (insert, before the line's status changes): a line of
-- the cancellation's order, at most what is left of it; a DEAL line only
-- whole, its parts only whole and only with their deal line (written first);
-- a discounted line only whole; amount, stage, ready_seq and the ticket as
-- the line is now. Update: only "Seen", once, by the line's department.
CREATE FUNCTION pos_guard_cancellation_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c record;
  l record;
  done boolean;
  left_quantity integer;
BEGIN
  SELECT order_id, created_tx INTO c FROM pos_cancellation WHERE id = NEW.cancellation_id;
  SELECT order_id, line_kind, parent_line_id, quantity, unit_price, addons_unit_total, line_total, status, ready_seq, ticket_id, department_id
    INTO l FROM pos_order_line WHERE id = NEW.line_id;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - ARRAY['seen_by', 'seen_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['seen_by', 'seen_at'])
       OR OLD.seen_at IS NOT NULL OR NEW.seen_by IS NULL OR OLD.ticket_id IS NULL THEN
      RAISE EXCEPTION 'A cancellation is marked Seen once, on the department screen of its ticket';
    END IF;
    -- Security review nit: "Seen" has its own refusal for a screen of another department.
    IF EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.seen_by AND u.role = 'STATION' AND u.pos_department_id IS DISTINCT FROM l.department_id) THEN
      RAISE EXCEPTION 'A department screen marks Seen only the cancellations of its own department';
    END IF;
    NEW.seen_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF c.created_tx IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'Cancellation lines are written with their cancellation, in its transaction';
  END IF;
  IF l.order_id IS DISTINCT FROM c.order_id THEN
    RAISE EXCEPTION 'A cancellation cancels lines of its own order';
  END IF;
  left_quantity := l.quantity - pos_line_cancelled_quantity(NEW.line_id);
  IF NEW.quantity > left_quantity THEN
    RAISE EXCEPTION 'Only what is left of a line is cancelled (%)', left_quantity;
  END IF;
  IF l.line_kind IN ('DEAL', 'DEAL_PART') AND NEW.quantity <> l.quantity THEN
    RAISE EXCEPTION 'A deal is cancelled whole, with all its parts';
  END IF;
  IF l.line_kind = 'DEAL_PART' AND NOT EXISTS (
       SELECT 1 FROM pos_cancellation_line p WHERE p.cancellation_id = NEW.cancellation_id AND p.line_id = l.parent_line_id) THEN
    RAISE EXCEPTION 'A deal part is cancelled only with its deal';
  END IF;
  IF l.line_kind = 'ITEM' AND NEW.quantity < left_quantity
     AND EXISTS (SELECT 1 FROM pos_discount d WHERE d.line_id = NEW.line_id AND d.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'A discounted line is cancelled whole (or remove its discount first)';
  END IF;
  IF NEW.amount <> (CASE l.line_kind WHEN 'ITEM' THEN (l.unit_price + l.addons_unit_total) * NEW.quantity
                                     WHEN 'DEAL' THEN l.line_total ELSE 0 END) THEN
    RAISE EXCEPTION 'A cancelled line is valued at its selling price';
  END IF;
  SELECT kitchen_status = 'DONE' INTO done FROM pos_order WHERE id = c.order_id;
  IF NEW.stage IS DISTINCT FROM (CASE
       WHEN done THEN 'AFTER_DONE'
       WHEN l.line_kind = 'DEAL' THEN CASE WHEN EXISTS (SELECT 1 FROM pos_order_line p WHERE p.parent_line_id = NEW.line_id AND p.status = 'READY')
                                           THEN 'AFTER_READY' ELSE 'BEFORE_READY' END
       WHEN l.status = 'READY' THEN 'AFTER_READY' ELSE 'BEFORE_READY' END)
     OR NEW.ready_seq <> l.ready_seq
     OR NEW.ticket_id IS DISTINCT FROM (CASE WHEN done THEN NULL ELSE l.ticket_id END) THEN
    RAISE EXCEPTION 'A cancelled line records its kitchen state of this moment (stage, ready count, ticket)';
  END IF;
  IF NEW.seen_at IS NOT NULL OR NEW.seen_by IS NOT NULL THEN
    RAISE EXCEPTION 'A cancellation starts not yet seen';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_cancellation_line_guard BEFORE INSERT OR UPDATE ON pos_cancellation_line FOR EACH ROW EXECUTE FUNCTION pos_guard_cancellation_line();
CREATE TRIGGER pos_cancellation_line_no_delete BEFORE DELETE ON pos_cancellation_line FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_cancellation_line_no_truncate BEFORE TRUNCATE ON pos_cancellation_line FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- Order lines: POS-2's guard re-created with two changes: a ticket line goes
-- from NEW or READY to CANCELLED (final) when a cancellation of this
-- transaction has cancelled all of it; and (revision 3) a Ready is not taken
-- back (READY -> NEW) once part of the line became a spare or this Ready came
-- from a spare.
CREATE OR REPLACE FUNCTION pos_guard_order_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  item record;
  size_price numeric(14,2);
  parent record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pos_check_batch_open(NEW.order_id, NEW.batch_no);
    IF NEW.ready_seq <> 0 OR NEW.ready_at IS NOT NULL OR NEW.status IS DISTINCT FROM (CASE WHEN NEW.line_kind = 'DEAL' THEN NULL ELSE 'NEW' END) THEN
      RAISE EXCEPTION 'A ticket line starts NEW (a deal line has no kitchen status)';
    END IF;
    SELECT i.kind, i.active, i.available, i.department_id, d.active AS department_active
      INTO item FROM menu_item i LEFT JOIN pos_department d ON d.id = i.department_id WHERE i.id = NEW.menu_item_id;
    IF NOT item.active OR NOT item.available OR (item.kind = 'ITEM' AND NOT item.department_active) THEN
      RAISE EXCEPTION 'A line needs an active, available menu item of an active department';
    END IF;
    IF item.kind <> (CASE WHEN NEW.line_kind = 'DEAL' THEN 'DEAL' ELSE 'ITEM' END) THEN
      RAISE EXCEPTION 'A % line needs a menu item of kind %', NEW.line_kind, CASE WHEN NEW.line_kind = 'DEAL' THEN 'DEAL' ELSE 'ITEM' END;
    END IF;
    SELECT price INTO size_price FROM menu_item_size WHERE id = NEW.menu_item_size_id AND menu_item_id = NEW.menu_item_id AND active;
    IF size_price IS NULL THEN
      RAISE EXCEPTION 'A line needs an active size of its menu item';
    END IF;
    IF NEW.line_kind <> 'DEAL' AND NEW.department_id IS DISTINCT FROM item.department_id THEN
      RAISE EXCEPTION 'A line goes to its menu item''s department';
    END IF;
    IF NEW.line_kind <> 'DEAL_PART' AND NEW.unit_price <> size_price THEN
      RAISE EXCEPTION 'A line is sold at its size''s menu price';
    END IF;
    IF NEW.line_kind = 'DEAL_PART' THEN
      SELECT p.menu_item_id, p.batch_no INTO parent FROM pos_order_line p WHERE p.id = NEW.parent_line_id;
      IF parent.batch_no IS DISTINCT FROM NEW.batch_no OR NOT EXISTS (
        SELECT 1 FROM menu_deal_part dp JOIN menu_deal_part_option o ON o.deal_part_id = dp.id AND o.active
        WHERE dp.id = NEW.deal_part_id AND dp.active AND dp.deal_item_id = parent.menu_item_id
          AND o.menu_item_size_id = NEW.menu_item_size_id) THEN
        RAISE EXCEPTION 'A deal part line is an active option of an active part of its deal, in the deal line''s batch';
      END IF;
    END IF;
    NEW.created_at := clock_timestamp();
    NEW.updated_at := NEW.created_at;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'ready_seq', 'ready_at', 'ready_by', 'updated_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'ready_seq', 'ready_at', 'ready_by', 'updated_at']) THEN
    RAISE EXCEPTION 'An order line keeps what was sold; only its kitchen status changes';
  END IF;
  IF OLD.line_kind = 'DEAL' THEN
    RAISE EXCEPTION 'A deal line has no kitchen status';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_order WHERE id = NEW.order_id AND kitchen_status = 'DONE') THEN
    RAISE EXCEPTION 'A line of a Done order cannot change';
  END IF;
  IF OLD.status = 'NEW' AND NEW.status = 'READY' THEN
    IF NEW.ready_seq <> OLD.ready_seq + 1 THEN
      RAISE EXCEPTION 'Each Ready raises ready_seq by one';
    END IF;
  ELSIF OLD.status = 'READY' AND NEW.status = 'NEW' THEN
    IF NEW.ready_seq <> OLD.ready_seq THEN
      RAISE EXCEPTION 'Taking a Ready back keeps ready_seq';
    END IF;
    -- POS-5 revision 3 (Master decision, RCP-1 re-check): no take-back of a Ready
    -- whose food is now a spare (part of the line cancelled after Ready) or came
    -- from one (this Ready is a spare use): the stock deduction of that Ready
    -- stands (POS-6), so a take-back and a new Ready would count it twice.
    IF EXISTS (SELECT 1 FROM pos_spare sp JOIN pos_cancellation_line cl ON cl.id = sp.cancellation_line_id WHERE cl.line_id = NEW.id)
       OR EXISTS (SELECT 1 FROM pos_spare_use u WHERE u.line_id = NEW.id AND u.ready_seq = OLD.ready_seq) THEN
      RAISE EXCEPTION 'A Ready is not taken back once its food became a spare or came from one';
    END IF;
  ELSIF OLD.status IN ('NEW', 'READY') AND NEW.status = 'CANCELLED' THEN
    -- POS-5: all of the line is cancelled by a cancellation of this transaction.
    IF NEW.ready_seq <> OLD.ready_seq OR NEW.ready_at IS DISTINCT FROM OLD.ready_at OR NEW.ready_by IS DISTINCT FROM OLD.ready_by
       OR pos_line_cancelled_quantity(NEW.id) <> NEW.quantity OR NOT EXISTS (
         SELECT 1 FROM pos_cancellation_line cl JOIN pos_cancellation c ON c.id = cl.cancellation_id
         WHERE cl.line_id = NEW.id AND c.created_tx = pg_current_xact_id()) THEN
      RAISE EXCEPTION 'A line is CANCELLED only when a cancellation of this transaction has cancelled all of it';
    END IF;
  ELSE
    RAISE EXCEPTION 'An order line cannot go from % to %', OLD.status, NEW.status;
  END IF;
  PERFORM pos_check_station_department(NEW.ready_by, OLD.ready_by, NEW.department_id);
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
ALTER TABLE pos_order_line DROP CONSTRAINT pos_order_line_ready,
  ADD CONSTRAINT pos_order_line_ready CHECK (CASE status WHEN 'READY' THEN ready_at IS NOT NULL WHEN 'NEW' THEN ready_at IS NULL ELSE true END
    AND (ready_at IS NULL) = (ready_by IS NULL));

-- Tickets: CANCELLED when every line of it is cancelled (it keeps when it was
-- Ready, if it was). POS-2's ticket check re-created: NEW <=> some line NEW;
-- CANCELLED <=> every line CANCELLED; otherwise READY.
ALTER TABLE kds_ticket DROP CONSTRAINT kds_ticket_status_check,
  ADD CONSTRAINT kds_ticket_status_check CHECK (status IN ('NEW', 'READY', 'CANCELLED')),
  DROP CONSTRAINT kds_ticket_ready,
  ADD CONSTRAINT kds_ticket_ready CHECK (CASE status WHEN 'READY' THEN ready_at IS NOT NULL WHEN 'NEW' THEN ready_at IS NULL ELSE true END
    AND (ready_at IS NULL) = (ready_by IS NULL));
CREATE OR REPLACE FUNCTION pos_check_ticket_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  t record;
  ticket uuid;
BEGIN
  IF TG_TABLE_NAME = 'kds_ticket' THEN
    ticket := NEW.id;
  ELSE
    ticket := NEW.ticket_id;
  END IF;
  SELECT * INTO t FROM kds_ticket WHERE id = ticket;
  IF NOT EXISTS (SELECT 1 FROM pos_order_line WHERE ticket_id = t.id) THEN
    RAISE EXCEPTION 'A ticket needs at least one line';
  END IF;
  IF (t.status = 'NEW') <> EXISTS (SELECT 1 FROM pos_order_line WHERE ticket_id = t.id AND status = 'NEW') THEN
    RAISE EXCEPTION 'Ticket % is % but its lines say otherwise', t.id, t.status;
  END IF;
  -- POS-5: CANCELLED exactly when every line of the ticket is cancelled.
  IF (t.status = 'CANCELLED') <> NOT EXISTS (SELECT 1 FROM pos_order_line WHERE ticket_id = t.id AND status <> 'CANCELLED') THEN
    RAISE EXCEPTION 'Ticket % is % but its lines say otherwise', t.id, t.status;
  END IF;
  RETURN NULL;
END $$;

-- Checked at COMMIT: a cancellation has lines and its amount is their sum; a
-- cancelled deal took all its parts; scope ORDER left nothing and closed the
-- order (Done), scope LINES left something; every ticket line fully cancelled
-- while the order was not Done is CANCELLED; the order's kitchen status
-- agrees with its tickets; an order OUT with a rider had its hand-over
-- CANCELLED by this cancellation; every line cancelled after Ready left a
-- spare (PKQ-69).
CREATE FUNCTION pos_check_cancellation_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o record;
  lines_total numeric(14,2);
  line_count integer;
BEGIN
  SELECT COALESCE(sum(amount), 0), count(*) INTO lines_total, line_count FROM pos_cancellation_line WHERE cancellation_id = NEW.id;
  IF line_count = 0 OR lines_total <> NEW.amount THEN
    RAISE EXCEPTION 'Cancellation of order %: its amount (%) is not the sum of its lines (%)', NEW.order_id, NEW.amount, lines_total;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_cancellation_line cl JOIN pos_order_line d ON d.id = cl.line_id AND d.line_kind = 'DEAL'
             JOIN pos_order_line p ON p.parent_line_id = d.id
             WHERE cl.cancellation_id = NEW.id
               AND NOT EXISTS (SELECT 1 FROM pos_cancellation_line x WHERE x.cancellation_id = NEW.id AND x.line_id = p.id)) THEN
    RAISE EXCEPTION 'Cancellation of order %: a cancelled deal keeps a part', NEW.order_id;
  END IF;
  SELECT kitchen_status INTO o FROM pos_order WHERE id = NEW.order_id;
  IF NEW.scope = 'ORDER' AND (o.kitchen_status <> 'DONE' OR EXISTS (
       SELECT 1 FROM pos_order_line l WHERE l.order_id = NEW.order_id AND l.line_kind <> 'DEAL_PART'
         AND l.quantity > pos_line_cancelled_quantity(l.id))) THEN
    RAISE EXCEPTION 'Cancellation of order %: a whole cancellation cancels every line and closes the order', NEW.order_id;
  END IF;
  IF NEW.scope = 'LINES' AND NOT EXISTS (
       SELECT 1 FROM pos_order_line l WHERE l.order_id = NEW.order_id AND l.line_kind <> 'DEAL_PART'
         AND l.quantity > pos_line_cancelled_quantity(l.id)) THEN
    RAISE EXCEPTION 'Cancellation of order %: cancelling every line is a whole cancellation (scope ORDER)', NEW.order_id;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_cancellation_line cl JOIN pos_order_line l ON l.id = cl.line_id
             WHERE cl.cancellation_id = NEW.id AND cl.ticket_id IS NOT NULL AND l.status <> 'CANCELLED'
               AND l.quantity = pos_line_cancelled_quantity(l.id)) THEN
    RAISE EXCEPTION 'Cancellation of order %: a line fully cancelled before Done is CANCELLED on its ticket', NEW.order_id;
  END IF;
  IF (o.kitchen_status = 'IN_KITCHEN') <> EXISTS (SELECT 1 FROM kds_ticket WHERE order_id = NEW.order_id AND status = 'NEW') THEN
    RAISE EXCEPTION 'Cancellation of order %: the order is % but its tickets say otherwise', NEW.order_id, o.kitchen_status;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_rider_handover h WHERE h.order_id = NEW.order_id AND h.status = 'OUT') THEN
    RAISE EXCEPTION 'Cancellation of order %: its hand-over to the rider is CANCELLED with it', NEW.order_id;
  END IF;
  -- PKQ-69: food already made (Ready) and cancelled is a spare for another customer.
  IF EXISTS (SELECT 1 FROM pos_cancellation_line cl JOIN pos_order_line l ON l.id = cl.line_id
             WHERE cl.cancellation_id = NEW.id AND cl.stage = 'AFTER_READY' AND l.line_kind <> 'DEAL'
               AND NOT EXISTS (SELECT 1 FROM pos_spare sp WHERE sp.cancellation_line_id = cl.id)) THEN
    RAISE EXCEPTION 'Cancellation of order %: food already made is kept as a spare for another customer (PKQ-69)', NEW.order_id;
  END IF;
  -- Security review M-1: an approved cancellation cancels exactly the lines asked.
  IF NEW.approval_request_id IS NOT NULL AND NOT pos_cancellation_matches(NEW.id,
       (SELECT CASE WHEN r.kind = 'CANCEL' THEN r.action ELSE r.action -> 'cancel' END FROM pos_approval_request r WHERE r.id = NEW.approval_request_id)) THEN
    RAISE EXCEPTION 'Cancellation of order %: an approval cancels exactly the lines asked', NEW.order_id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_cancellation_state AFTER INSERT ON pos_cancellation
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_cancellation_state();

-- 9c2. Spares (PKQ-68 / PKQ-69). Insert: the made food of a cancellation line
-- of this transaction (AFTER_READY, or AFTER_DONE when it came back; never a
-- deal line: its parts carry the food), its department, item, size and
-- quantity, in the OPEN day. Update: OPEN -> USED (all of it used) or WASTED
-- (with a reason; the rest is wastage), once.
CREATE FUNCTION pos_guard_spare() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  cl record;
  day_status text;
  used integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' OR NEW.closed_by IS NOT NULL OR NEW.closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'A spare starts OPEN';
    END IF;
    SELECT x.quantity, x.stage, c.created_tx, l.line_kind, l.department_id, l.menu_item_id, l.menu_item_size_id INTO cl
      FROM pos_cancellation_line x JOIN pos_cancellation c ON c.id = x.cancellation_id JOIN pos_order_line l ON l.id = x.line_id
      WHERE x.id = NEW.cancellation_line_id;
    IF cl.created_tx IS DISTINCT FROM pg_current_xact_id() OR cl.stage = 'BEFORE_READY' OR cl.line_kind = 'DEAL'
       OR NEW.quantity <> cl.quantity OR NEW.department_id IS DISTINCT FROM cl.department_id
       OR NEW.menu_item_id <> cl.menu_item_id OR NEW.menu_item_size_id <> cl.menu_item_size_id THEN
      RAISE EXCEPTION 'A spare is the made food of a line cancelled in this transaction (its department, item, size and quantity)';
    END IF;
    SELECT status INTO day_status FROM pos_business_day WHERE id = NEW.business_day_id AND branch_id = NEW.branch_id FOR SHARE;
    IF day_status IS DISTINCT FROM 'OPEN' THEN
      RAISE EXCEPTION 'A spare is kept only in the OPEN business day';
    END IF;
    NEW.created_tx := pg_current_xact_id();
    NEW.created_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'closed_by', 'closed_at', 'close_reason'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'closed_by', 'closed_at', 'close_reason']) OR OLD.status <> 'OPEN' OR NEW.status = 'OPEN' THEN
    RAISE EXCEPTION 'A spare is closed once (used or wasted)';
  END IF;
  IF NEW.status = 'WASTED' THEN
    PERFORM pos_check_money_actor(NEW.closed_by);
  END IF;
  SELECT COALESCE(sum(quantity), 0) INTO used FROM pos_spare_use WHERE spare_id = NEW.id;
  IF NEW.status = 'USED' AND used <> NEW.quantity THEN
    RAISE EXCEPTION 'A spare is USED only when all of it was used (% of %)', used, NEW.quantity;
  END IF;
  IF NEW.status = 'WASTED' AND used >= NEW.quantity THEN
    RAISE EXCEPTION 'A spare used in full is not wasted';
  END IF;
  NEW.closed_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_spare_guard BEFORE INSERT OR UPDATE ON pos_spare FOR EACH ROW EXECUTE FUNCTION pos_guard_spare();
CREATE TRIGGER pos_spare_no_delete BEFORE DELETE ON pos_spare FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_spare_no_truncate BEFORE TRUNCATE ON pos_spare FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- "Use spare": a line of the same menu item size, in the spare's department
-- and day, marked Ready in this transaction by the user who uses the spare;
-- the whole of what is left of the line, never more than is left of the
-- spare. POS-6 deducts no stock for this Ready (the spare's food was deducted
-- at its own Ready).
CREATE FUNCTION pos_guard_spare_use() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sp record;
  l record;
  used integer;
BEGIN
  SELECT quantity, status, department_id, menu_item_size_id, business_day_id INTO sp FROM pos_spare WHERE id = NEW.spare_id FOR UPDATE;
  IF sp.status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'Only an OPEN spare is used';
  END IF;
  SELECT x.line_kind, x.status, x.ready_seq, x.ready_at, x.ready_by, x.quantity, x.department_id, x.menu_item_size_id, o.business_day_id INTO l
    FROM pos_order_line x JOIN pos_order o ON o.id = x.order_id WHERE x.id = NEW.line_id;
  IF l.line_kind = 'DEAL' OR l.status IS DISTINCT FROM 'READY' OR l.ready_seq <> NEW.ready_seq OR l.ready_at < now()
     OR l.ready_by IS DISTINCT FROM NEW.used_by THEN
    RAISE EXCEPTION 'A spare is used for a line marked Ready from it in this transaction, by the same user';
  END IF;
  IF l.menu_item_size_id <> sp.menu_item_size_id OR l.department_id <> sp.department_id OR l.business_day_id <> sp.business_day_id THEN
    RAISE EXCEPTION 'A spare is used for the same menu item size, in its department and day';
  END IF;
  IF NEW.quantity <> l.quantity - pos_line_cancelled_quantity(NEW.line_id) THEN
    RAISE EXCEPTION 'A spare covers the whole line (%)', l.quantity - pos_line_cancelled_quantity(NEW.line_id);
  END IF;
  SELECT COALESCE(sum(quantity), 0) INTO used FROM pos_spare_use WHERE spare_id = NEW.spare_id;
  IF NEW.quantity > sp.quantity - used THEN
    RAISE EXCEPTION 'Not more than is left of the spare (%)', sp.quantity - used;
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_spare_use_guard BEFORE INSERT ON pos_spare_use FOR EACH ROW EXECUTE FUNCTION pos_guard_spare_use();
CREATE TRIGGER pos_spare_use_immutable BEFORE UPDATE OR DELETE ON pos_spare_use FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_spare_use_no_truncate BEFORE TRUNCATE ON pos_spare_use FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- Checked at COMMIT: a spare used in full is USED.
CREATE FUNCTION pos_check_spare_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sp record;
  used integer;
BEGIN
  SELECT quantity, status INTO sp FROM pos_spare WHERE id = NEW.spare_id;
  SELECT COALESCE(sum(quantity), 0) INTO used FROM pos_spare_use WHERE spare_id = NEW.spare_id;
  IF (sp.status = 'USED') <> (used = sp.quantity) THEN
    RAISE EXCEPTION 'Spare %: used % of %, status %', NEW.spare_id, used, sp.quantity, sp.status;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_spare_use_state AFTER INSERT ON pos_spare_use
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_spare_state();

-- 9d. Refunds: the bill of the refund's order, locked (refunds of one bill one
-- at a time); the OPEN day; with a shift: the refunding cashier's own open
-- shift in that day; not more than what is left of the bill; the tax inside
-- it by pos_refund_tax; the approval link.
CREATE FUNCTION pos_guard_refund() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  b record;
  d record;
  before_amount numeric(14,2);
  before_tax numeric(14,2);
BEGIN
  IF NEW.shift_id IS NOT NULL THEN
    SELECT status, cashier_id, business_day_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
    IF s.status IS DISTINCT FROM 'OPEN' OR s.cashier_id <> NEW.refunded_by OR s.business_day_id <> NEW.business_day_id THEN
      RAISE EXCEPTION 'A refund names the open shift of the cashier who pays it back, in its day';
    END IF;
  END IF;
  SELECT status, business_date INTO d FROM pos_business_day WHERE id = NEW.business_day_id AND branch_id = NEW.branch_id FOR SHARE;
  IF d.status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'A refund is made in the OPEN business day';
  END IF;
  PERFORM 1 FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
  SELECT b2.order_id, b2.total, b2.tax_amount, bd.business_date, (b2.paid_at AT TIME ZONE 'Asia/Karachi')::date AS paid_date INTO b
    FROM pos_bill b2 JOIN pos_business_day bd ON bd.id = b2.business_day_id WHERE b2.id = NEW.bill_id FOR UPDATE OF b2;
  IF b.order_id IS DISTINCT FROM NEW.order_id THEN
    RAISE EXCEPTION 'A refund names its order''s bill';
  END IF;
  -- PKQ-67 "Sirf 7 din tak": the bill's business date is the refund's business
  -- date or one of the 7 business dates before it (inclusive), and (revision 3,
  -- re-check MINOR C) it was paid on today's Karachi date or one of the 7
  -- dates before it: a day opened for a wrong date cannot stretch the week.
  IF b.business_date < d.business_date - 7 THEN
    RAISE EXCEPTION 'A bill older than 7 days is not refunded (bill of %, refunds until %) (PKQ-67)', b.business_date, b.business_date + 7;
  END IF;
  IF b.paid_date < (clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date - 7 THEN
    RAISE EXCEPTION 'A bill paid more than 7 days ago is not refunded (paid %, refunds until %) (PKQ-67)', b.paid_date, b.paid_date + 7;
  END IF;
  SELECT COALESCE(sum(amount), 0), COALESCE(sum(tax_amount), 0) INTO before_amount, before_tax FROM pos_refund WHERE bill_id = NEW.bill_id;
  IF before_amount + NEW.amount > b.total THEN
    RAISE EXCEPTION 'A refund cannot be more than what is left of the bill (%)', b.total - before_amount;
  END IF;
  IF NEW.tax_amount <> pos_refund_tax(NEW.amount, b.total, b.tax_amount, before_amount, before_tax) THEN
    RAISE EXCEPTION 'A refund carries its share of the bill''s tax (%)', pos_refund_tax(NEW.amount, b.total, b.tax_amount, before_amount, before_tax);
  END IF;
  PERFORM pos_check_approval_link(NEW.order_id, NEW.approval_request_id, ARRAY['REFUND'], NEW.refunded_by, NEW.approved_by, NEW.amount);
  IF NEW.approval_request_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM pos_approval_request r WHERE r.id = NEW.approval_request_id AND r.shift_id IS NOT DISTINCT FROM NEW.shift_id
         AND r.bill_id = NEW.bill_id) THEN
    RAISE EXCEPTION 'An approved refund is paid from the shift the request named, for its bill';
  END IF;
  NEW.created_tx := pg_current_xact_id();
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_refund_guard BEFORE INSERT ON pos_refund FOR EACH ROW EXECUTE FUNCTION pos_guard_refund();
CREATE TRIGGER pos_refund_immutable BEFORE UPDATE OR DELETE ON pos_refund FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_refund_no_truncate BEFORE TRUNCATE ON pos_refund FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

CREATE FUNCTION pos_guard_refund_part() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
  p record;
  before_amount numeric(14,2);
BEGIN
  SELECT bill_id, shift_id, created_tx INTO r FROM pos_refund WHERE id = NEW.refund_id;
  IF r.created_tx IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'Refund parts are written with their refund, in its transaction';
  END IF;
  SELECT bill_id, method_kind, method_name, amount, customer_id INTO p FROM pos_payment WHERE id = NEW.payment_id;
  IF p.bill_id IS DISTINCT FROM r.bill_id OR NEW.method_kind <> p.method_kind OR NEW.method_name <> p.method_name
     OR NEW.customer_id IS DISTINCT FROM p.customer_id THEN
    RAISE EXCEPTION 'A refund part reverses a payment part of the refunded bill, by its method (and customer)';
  END IF;
  SELECT COALESCE(sum(amount), 0) INTO before_amount FROM pos_refund_part WHERE payment_id = NEW.payment_id;
  IF before_amount + NEW.amount > p.amount THEN
    RAISE EXCEPTION 'A refund part cannot be more than what is left of its payment part (%)', p.amount - before_amount;
  END IF;
  IF NEW.payout_kind = 'CASH' AND r.shift_id IS NULL THEN
    RAISE EXCEPTION 'Cash is refunded only from an open shift';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_refund_part_guard BEFORE INSERT ON pos_refund_part FOR EACH ROW EXECUTE FUNCTION pos_guard_refund_part();
CREATE TRIGGER pos_refund_part_immutable BEFORE UPDATE OR DELETE ON pos_refund_part FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_refund_part_no_truncate BEFORE TRUNCATE ON pos_refund_part FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- The cashier's account: REFUND (minus; a part paid back in cash, out of the
-- refund's shift, never more than the drawer) and RIDER_DEBT (plus; a rider's
-- debt payment, into the receiving shift). The customer's ledger:
-- REVERSAL (minus; a credit refund part; below zero is an advance, the money
-- is his).
ALTER TABLE pos_cash_entry
  ADD COLUMN refund_part_id uuid,
  ADD COLUMN rider_debt_payment_id uuid,
  ADD CONSTRAINT pos_cash_entry_refund_part FOREIGN KEY (refund_part_id, branch_id) REFERENCES pos_refund_part (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_cash_entry_rider_debt_payment FOREIGN KEY (rider_debt_payment_id, branch_id)
    REFERENCES pos_rider_debt_payment (id, branch_id) ON DELETE RESTRICT,
  DROP CONSTRAINT pos_cash_entry_kind_check,
  ADD CONSTRAINT pos_cash_entry_kind_check CHECK (kind IN ('FLOAT', 'SALE', 'COLLECTION', 'CASH_IN', 'CASH_OUT', 'RIDER_CHANGE', 'RIDER_CHANGE_BACK',
    'REFUND', 'RIDER_DEBT')),
  DROP CONSTRAINT pos_cash_entry_by_kind,
  ADD CONSTRAINT pos_cash_entry_by_kind CHECK ((kind = 'SALE') = (payment_id IS NOT NULL) AND (kind = 'COLLECTION') = (collection_id IS NOT NULL)
    AND (kind IN ('RIDER_CHANGE', 'RIDER_CHANGE_BACK')) = (rider_slip_id IS NOT NULL)
    AND (kind = 'RIDER_CHANGE_BACK') = (rider_settlement_id IS NOT NULL)
    AND (kind = 'REFUND') = (refund_part_id IS NOT NULL)
    AND (kind = 'RIDER_DEBT') = (rider_debt_payment_id IS NOT NULL)
    AND CASE kind
    WHEN 'FLOAT' THEN amount >= 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'SALE' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'COLLECTION' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'CASH_IN' THEN amount > 0 AND reason IS NOT NULL AND request_key IS NOT NULL
    WHEN 'CASH_OUT' THEN amount < 0 AND reason IS NOT NULL AND request_key IS NOT NULL
    WHEN 'RIDER_CHANGE' THEN amount < 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'REFUND' THEN amount < 0 AND reason IS NULL AND request_key IS NULL
    ELSE amount > 0 AND reason IS NULL AND request_key IS NULL END);
CREATE UNIQUE INDEX pos_cash_entry_one_refund ON pos_cash_entry (refund_part_id) WHERE refund_part_id IS NOT NULL;
CREATE UNIQUE INDEX pos_cash_entry_one_rider_debt ON pos_cash_entry (rider_debt_payment_id) WHERE rider_debt_payment_id IS NOT NULL;

-- Runs after POS-3's pos_cash_entry_guard (it locks the shift, checks OPEN and
-- that the writer is its cashier).
CREATE FUNCTION pos_guard_cash_entry_pos5() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p record;
  drawer numeric(14,2);
BEGIN
  IF NEW.kind = 'REFUND' THEN
    SELECT rp.payout_kind, rp.amount, r.shift_id, r.created_tx INTO p
      FROM pos_refund_part rp JOIN pos_refund r ON r.id = rp.refund_id WHERE rp.id = NEW.refund_part_id;
    IF p.payout_kind IS DISTINCT FROM 'CASH' OR p.shift_id <> NEW.shift_id OR p.amount <> -NEW.amount OR p.created_tx <> pg_current_xact_id() THEN
      RAISE EXCEPTION 'A REFUND entry is a part of a refund of this transaction paid back in cash, out of the refund''s shift';
    END IF;
    SELECT COALESCE(sum(amount), 0) INTO drawer FROM pos_cash_entry WHERE shift_id = NEW.shift_id;
    IF drawer + NEW.amount < 0 THEN
      RAISE EXCEPTION 'A cash refund cannot be more than the cash in the drawer (%)', drawer;
    END IF;
  ELSIF NEW.kind = 'RIDER_DEBT' THEN
    SELECT shift_id, amount, created_tx INTO p FROM pos_rider_debt_payment WHERE id = NEW.rider_debt_payment_id;
    IF p.shift_id IS DISTINCT FROM NEW.shift_id OR p.amount <> NEW.amount OR p.created_tx <> pg_current_xact_id() THEN
      RAISE EXCEPTION 'A RIDER_DEBT entry is a rider''s debt payment of this transaction, into its shift';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_cash_entry_pos5_guard BEFORE INSERT ON pos_cash_entry FOR EACH ROW EXECUTE FUNCTION pos_guard_cash_entry_pos5();

ALTER TABLE pos_customer_ledger
  ADD COLUMN refund_part_id uuid,
  ADD CONSTRAINT pos_customer_ledger_refund_part FOREIGN KEY (refund_part_id, branch_id) REFERENCES pos_refund_part (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_customer_ledger_refund_part_unique UNIQUE (refund_part_id),
  DROP CONSTRAINT pos_customer_ledger_kind_check,
  ADD CONSTRAINT pos_customer_ledger_kind_check CHECK (kind IN ('OPENING', 'CHARGE', 'COLLECTION', 'REVERSAL')),
  DROP CONSTRAINT pos_customer_ledger_by_kind,
  ADD CONSTRAINT pos_customer_ledger_by_kind CHECK ((kind = 'CHARGE') = (payment_id IS NOT NULL)
    AND (kind = 'COLLECTION') = (collection_id IS NOT NULL) AND (kind = 'OPENING') = (note IS NOT NULL)
    AND (kind = 'REVERSAL') = (refund_part_id IS NOT NULL)
    AND (credit_request_id IS NULL OR kind = 'CHARGE')
    AND CASE WHEN kind IN ('COLLECTION', 'REVERSAL') THEN amount < 0 ELSE amount > 0 END);

-- Runs after POS-3's pos_customer_ledger_guard (it locks the customer and
-- computes entry_no and balance_after).
CREATE FUNCTION pos_guard_customer_ledger_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p record;
BEGIN
  IF NEW.kind = 'REVERSAL' THEN
    SELECT rp.method_kind, rp.amount, rp.customer_id, r.refunded_by, r.created_tx INTO p
      FROM pos_refund_part rp JOIN pos_refund r ON r.id = rp.refund_id WHERE rp.id = NEW.refund_part_id;
    IF p.method_kind IS DISTINCT FROM 'CREDIT' OR p.customer_id <> NEW.customer_id OR p.amount <> -NEW.amount
       OR p.refunded_by <> NEW.created_by OR p.created_tx <> pg_current_xact_id() THEN
      RAISE EXCEPTION 'A REVERSAL entry is the credit part of a refund of this transaction, for its customer and amount';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_customer_ledger_reversal_guard BEFORE INSERT ON pos_customer_ledger FOR EACH ROW EXECUTE FUNCTION pos_guard_customer_ledger_reversal();

-- Checked at COMMIT: a refund's parts add up to it; each part paid back in
-- cash left the drawer (REFUND entry), each credit part is in the ledger
-- (REVERSAL).
CREATE FUNCTION pos_check_refund_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parts_total numeric(14,2);
  parts integer;
BEGIN
  SELECT COALESCE(sum(amount), 0), count(*) INTO parts_total, parts FROM pos_refund_part WHERE refund_id = NEW.id;
  IF parts = 0 OR parts_total <> NEW.amount THEN
    RAISE EXCEPTION 'Refund %: its parts (%) must equal its amount (%)', NEW.refund_number, parts_total, NEW.amount;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_refund_part p WHERE p.refund_id = NEW.id AND p.payout_kind = 'CASH'
             AND NOT EXISTS (SELECT 1 FROM pos_cash_entry e WHERE e.refund_part_id = p.id)) THEN
    RAISE EXCEPTION 'Refund %: a cash part did not leave the cashier''s account', NEW.refund_number;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_refund_part p WHERE p.refund_id = NEW.id AND p.method_kind = 'CREDIT'
             AND NOT EXISTS (SELECT 1 FROM pos_customer_ledger l WHERE l.refund_part_id = p.id)) THEN
    RAISE EXCEPTION 'Refund %: a credit part is not back in the customer''s ledger', NEW.refund_number;
  END IF;
  -- Security review M-1: an approved refund pays back exactly the parts asked
  -- (payment, amount, how it is paid back), and its cancellation is the one asked.
  IF NEW.approval_request_id IS NOT NULL THEN
    IF EXISTS (SELECT p.payment_id, p.amount, p.payout_kind FROM pos_refund_part p WHERE p.refund_id = NEW.id
               EXCEPT SELECT (e ->> 'payment_id')::uuid, (e ->> 'amount')::numeric, e ->> 'payout_kind'
                      FROM pos_approval_request r, jsonb_array_elements(r.action -> 'parts') e WHERE r.id = NEW.approval_request_id)
       OR EXISTS (SELECT (e ->> 'payment_id')::uuid, (e ->> 'amount')::numeric, e ->> 'payout_kind'
                  FROM pos_approval_request r, jsonb_array_elements(r.action -> 'parts') e WHERE r.id = NEW.approval_request_id
                  EXCEPT SELECT p.payment_id, p.amount, p.payout_kind FROM pos_refund_part p WHERE p.refund_id = NEW.id) THEN
      RAISE EXCEPTION 'Refund %: an approval pays back exactly the parts asked', NEW.refund_number;
    END IF;
    IF (SELECT jsonb_typeof(r.action -> 'cancel') = 'object' FROM pos_approval_request r WHERE r.id = NEW.approval_request_id)
       <> EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.refund_id = NEW.id) THEN
      RAISE EXCEPTION 'Refund %: an approval cancels lines only when that was asked', NEW.refund_number;
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_refund_state AFTER INSERT ON pos_refund
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_refund_state();

-- Checked at COMMIT: an APPROVED request has written exactly its document.
CREATE FUNCTION pos_check_approval_request_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  written integer;
BEGIN
  IF NEW.status = 'APPROVED' THEN
    written := CASE NEW.kind
      WHEN 'DISCOUNT' THEN (SELECT count(*) FROM pos_discount WHERE approval_request_id = NEW.id)
      WHEN 'CANCEL' THEN (SELECT count(*) FROM pos_cancellation WHERE approval_request_id = NEW.id AND refund_id IS NULL)
      ELSE (SELECT count(*) FROM pos_refund WHERE approval_request_id = NEW.id) END;
    IF written <> 1 THEN
      RAISE EXCEPTION 'Approval request %: an approval carries out exactly what was asked (one document)', NEW.request_number;
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_approval_request_state AFTER UPDATE OF status ON pos_approval_request
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_approval_request_state();

-- 9e. Bills (beside POS-3 / POS-4's guards; runs between pos_bill_guard and
-- pos_bill_rider_guard): the discount and the value cancelled are the
-- order's now; no bill for a cancelled order or one written off with its
-- rider; none while an approval request of the order waits.
CREATE FUNCTION pos_guard_bill_pos5() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  cancelled numeric(14,2);
  discount numeric(14,2);
BEGIN
  IF EXISTS (SELECT 1 FROM pos_cancellation WHERE order_id = NEW.order_id AND scope = 'ORDER') THEN
    RAISE EXCEPTION 'A cancelled order is not paid';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_rider_handover WHERE order_id = NEW.order_id AND status IN ('WRITTEN_OFF', 'CANCELLED')) THEN
    RAISE EXCEPTION 'An order written off with its rider is not paid';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_approval_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'An order is not paid while a request of it waits for approval';
  END IF;
  cancelled := pos_order_cancelled_total(NEW.order_id);
  discount := pos_order_discount_total(NEW.order_id);
  IF NEW.cancelled_total IS DISTINCT FROM cancelled OR NEW.discount_total IS DISTINCT FROM discount THEN
    RAISE EXCEPTION 'A bill carries its order''s cancelled items (%) and discount (%)', cancelled, discount;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_bill_pos5_guard BEFORE INSERT ON pos_bill FOR EACH ROW EXECUTE FUNCTION pos_guard_bill_pos5();

-- A credit approval request is not made while another approval of the order
-- waits (one waiting request per order).
CREATE FUNCTION pos_guard_credit_request_pos5() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM pos_approval_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'An order with a request waiting for approval gets no credit request';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_credit_request_pos5_guard BEFORE INSERT ON pos_credit_request FOR EACH ROW EXECUTE FUNCTION pos_guard_credit_request_pos5();

-- A shift does not close while a refund request names it (the cash would
-- leave it on approval).
CREATE FUNCTION pos_guard_shift_pos5() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'OPEN' AND NEW.status = 'CLOSED'
     AND EXISTS (SELECT 1 FROM pos_approval_request WHERE shift_id = NEW.id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'A shift with a refund request waiting for approval cannot be closed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_shift_pos5_guard BEFORE UPDATE OF status ON pos_shift FOR EACH ROW EXECUTE FUNCTION pos_guard_shift_pos5();

-- A POS-3 table changed here (revision 3, re-check nit; Down removes it): a
-- department screen (STATION) or a KITCHEN user never opens a shift, so no
-- drawer, sale, refund or debt payment is ever theirs. POS-3's pos_shift_guard
-- already refuses a STATION (it fires first, its message); this adds KITCHEN.
CREATE FUNCTION pos_guard_shift_open_pos5() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app_user WHERE id = NEW.cashier_id AND role IN ('STATION', 'KITCHEN')) THEN
    RAISE EXCEPTION 'A department screen or kitchen user does not open a shift';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_shift_pos5_open_guard BEFORE INSERT ON pos_shift FOR EACH ROW EXECUTE FUNCTION pos_guard_shift_open_pos5();

-- 9f. Rider hand-overs (POS-4 guard re-created): the snapshot also carries the
-- value cancelled and the discount of the order now (the rider collects the
-- bill after them); no hand-over while an approval request of the order
-- waits; OUT -> CANCELLED (the order cancelled whole in this transaction) and
-- OUT -> WRITTEN_OFF (a write-off of this transaction for this rider), once.
ALTER TABLE pos_rider_handover
  ADD COLUMN cancelled_total numeric(14,2) NOT NULL DEFAULT 0 CHECK (cancelled_total >= 0),
  ADD COLUMN discount_total numeric(14,2) NOT NULL DEFAULT 0 CHECK (discount_total >= 0),
  ADD COLUMN cancellation_id uuid,
  ADD COLUMN writeoff_id uuid,
  ADD COLUMN closed_at timestamptz,
  ADD CONSTRAINT pos_rider_handover_cancellation FOREIGN KEY (cancellation_id, branch_id) REFERENCES pos_cancellation (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_rider_handover_writeoff FOREIGN KEY (writeoff_id, branch_id) REFERENCES pos_rider_writeoff (id, branch_id) ON DELETE RESTRICT,
  DROP CONSTRAINT pos_rider_handover_status_check,
  ADD CONSTRAINT pos_rider_handover_status_check CHECK (status IN ('OUT', 'SETTLED', 'CANCELLED', 'WRITTEN_OFF')),
  ADD CONSTRAINT pos_rider_handover_closed CHECK ((status = 'CANCELLED') = (cancellation_id IS NOT NULL)
    AND (status = 'WRITTEN_OFF') = (writeoff_id IS NOT NULL) AND (status IN ('CANCELLED', 'WRITTEN_OFF')) = (closed_at IS NOT NULL)),
  DROP CONSTRAINT pos_rider_handover_bill,
  ADD CONSTRAINT pos_rider_handover_bill CHECK (CASE WHEN paid_before THEN amount_due = 0 AND subtotal IS NULL AND delivery_charge IS NULL
      AND tax_mode IS NULL AND tax_rate IS NULL AND tax_label IS NULL AND tax_amount IS NULL AND cancelled_total = 0 AND discount_total = 0
    ELSE subtotal IS NOT NULL AND delivery_charge IS NOT NULL AND tax_amount IS NOT NULL
      AND (tax_mode IS NULL) = (tax_rate IS NULL) AND (tax_mode IS NULL) = (tax_label IS NULL)
      AND cancelled_total <= subtotal AND discount_total <= subtotal - cancelled_total
      AND tax_amount = pos_bill_tax(subtotal - cancelled_total + delivery_charge - discount_total, tax_mode, tax_rate)
      AND amount_due = subtotal - cancelled_total + delivery_charge - discount_total
        + CASE WHEN tax_mode = 'EXCLUSIVE' THEN tax_amount ELSE 0 END END);
CREATE INDEX pos_rider_handover_writeoff_idx ON pos_rider_handover (writeoff_id) WHERE writeoff_id IS NOT NULL;
CREATE INDEX pos_rider_handover_cancellation_idx ON pos_rider_handover (cancellation_id) WHERE cancellation_id IS NOT NULL;

CREATE OR REPLACE FUNCTION pos_guard_rider_handover() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sl record;
  o record;
  minutes integer;
  st record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OUT' OR NEW.settlement_id IS NOT NULL OR NEW.settled_at IS NOT NULL THEN
      RAISE EXCEPTION 'A hand-over starts OUT';
    END IF;
    SELECT business_day_id, created_tx, handed_at INTO sl FROM pos_rider_slip WHERE id = NEW.slip_id;
    IF sl.created_tx IS DISTINCT FROM pg_current_xact_id() OR sl.business_day_id <> NEW.business_day_id THEN
      RAISE EXCEPTION 'A hand-over is written with its rider slip, in its transaction and day';
    END IF;
    SELECT order_type, business_day_id, kitchen_status, paid_at, items_total, delivery_area_id INTO o
      FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
    IF o.order_type IS DISTINCT FROM 'DELIVERY' THEN
      RAISE EXCEPTION 'Only a delivery order is handed to a rider';
    END IF;
    IF o.business_day_id <> NEW.business_day_id THEN
      RAISE EXCEPTION 'An order is handed to a rider in its own business day';
    END IF;
    IF o.kitchen_status <> 'DONE' THEN
      RAISE EXCEPTION 'An order is marked Done (handed over) in the same transaction before it goes with a rider';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'An order waiting for a credit approval is not handed to a rider';
    END IF;
    -- POS-5: not while a request of the order waits; never a cancelled order.
    IF EXISTS (SELECT 1 FROM pos_approval_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'An order with a request waiting for approval is not handed to a rider';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_cancellation WHERE order_id = NEW.order_id AND scope = 'ORDER') THEN
      RAISE EXCEPTION 'A cancelled order is not handed to a rider';
    END IF;
    IF NEW.delivery_area_id IS DISTINCT FROM o.delivery_area_id THEN
      RAISE EXCEPTION 'A hand-over takes its order''s delivery area';
    END IF;
    -- FOR SHARE (lock order 2.4: ... tickets -> delivery area -> hand-over):
    -- an area edit waits for the hand-over, or the hand-over for the edit.
    SELECT return_minutes INTO minutes FROM pos_delivery_area WHERE id = NEW.delivery_area_id FOR SHARE;
    IF NEW.return_minutes IS DISTINCT FROM minutes THEN
      RAISE EXCEPTION 'A hand-over takes its area''s return time of this moment (% minutes)', minutes;
    END IF;
    IF NEW.paid_before <> (o.paid_at IS NOT NULL) THEN
      RAISE EXCEPTION 'paid_before states whether the order is paid at hand-over';
    END IF;
    IF NOT NEW.paid_before THEN
      SELECT tax_mode, tax_rate, tax_label INTO st FROM pos_setting WHERE branch_id = NEW.branch_id FOR SHARE;
      IF NEW.subtotal <> o.items_total OR NEW.delivery_charge <> pos_order_delivery_charge(NEW.order_id)
         OR NEW.tax_mode IS DISTINCT FROM st.tax_mode OR NEW.tax_rate IS DISTINCT FROM st.tax_rate
         OR NEW.tax_label IS DISTINCT FROM st.tax_label
         OR NEW.cancelled_total <> pos_order_cancelled_total(NEW.order_id) OR NEW.discount_total <> pos_order_discount_total(NEW.order_id) THEN
        RAISE EXCEPTION 'A hand-over records its order''s bill of this moment (items, cancelled, discount, delivery charge, tax setting)';
      END IF;
    END IF;
    IF NEW.cancellation_id IS NOT NULL OR NEW.writeoff_id IS NOT NULL OR NEW.closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'A hand-over starts OUT';
    END IF;
    NEW.due_at := sl.handed_at + make_interval(mins => NEW.return_minutes);
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'settlement_id', 'settled_at', 'cancellation_id', 'writeoff_id', 'closed_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'settlement_id', 'settled_at', 'cancellation_id', 'writeoff_id', 'closed_at']) THEN
    RAISE EXCEPTION 'A hand-over keeps its rider, order and amount';
  END IF;
  IF OLD.status <> 'OUT' THEN
    RAISE EXCEPTION 'A settled, cancelled or written-off hand-over never changes';
  END IF;
  IF NEW.status = 'OUT' THEN
    IF NEW.settled_at IS NOT NULL OR NEW.closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'A hand-over is settled only by a rider receipt';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = 'CANCELLED' THEN
    IF NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.id = NEW.cancellation_id AND c.order_id = NEW.order_id AND c.scope = 'ORDER'
                     AND c.created_tx = pg_current_xact_id()) THEN
      RAISE EXCEPTION 'A hand-over is cancelled with its order''s whole cancellation, in this transaction';
    END IF;
    NEW.closed_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.status = 'WRITTEN_OFF' THEN
    IF NOT EXISTS (SELECT 1 FROM pos_rider_writeoff w JOIN pos_rider_writeoff_line wl ON wl.writeoff_id = w.id
                   WHERE w.id = NEW.writeoff_id AND w.rider_id = NEW.rider_id AND wl.handover_id = NEW.id
                     AND w.created_tx = pg_current_xact_id()) THEN
      RAISE EXCEPTION 'A hand-over is written off by a write-off of this transaction, for its own rider';
    END IF;
    NEW.closed_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pos_rider_settlement t WHERE t.id = NEW.settlement_id AND t.rider_id = NEW.rider_id
                   AND t.settled_tx = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'A hand-over is settled by a rider receipt of this transaction, for its own rider';
  END IF;
  IF NOT NEW.paid_before AND NOT EXISTS (
       SELECT 1 FROM pos_bill b WHERE b.order_id = NEW.order_id AND b.rider_settlement_id = NEW.settlement_id
         AND b.total = NEW.amount_due AND b.paid_tx = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'A hand-over is settled with its order''s bill, written in the same rider receipt for the slip''s amount';
  END IF;
  NEW.settled_at := clock_timestamp();
  RETURN NEW;
END $$;

-- 9g. Rider write-offs (Manager / Owner, O-21): in the OPEN day, for a rider of
-- the branch (locked); lines: his OUT hand-overs (their orders locked first,
-- POS-4 2.4), valued at what he was to bring, and his change not returned.
CREATE FUNCTION pos_guard_rider_writeoff() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  day_status text;
BEGIN
  SELECT status INTO day_status FROM pos_business_day WHERE id = NEW.business_day_id AND branch_id = NEW.branch_id FOR SHARE;
  IF day_status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'A rider write-off is made in the OPEN business day';
  END IF;
  PERFORM 1 FROM pos_rider WHERE id = NEW.rider_id FOR UPDATE;
  PERFORM pos_check_money_actor(NEW.written_by);
  NEW.created_tx := pg_current_xact_id();
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_rider_writeoff_guard BEFORE INSERT ON pos_rider_writeoff FOR EACH ROW EXECUTE FUNCTION pos_guard_rider_writeoff();
CREATE TRIGGER pos_rider_writeoff_immutable BEFORE UPDATE OR DELETE ON pos_rider_writeoff FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_rider_writeoff_no_truncate BEFORE TRUNCATE ON pos_rider_writeoff FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

CREATE FUNCTION pos_guard_rider_writeoff_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  w record;
  h record;
  sl record;
BEGIN
  SELECT rider_id, created_tx, before_due_confirmed INTO w FROM pos_rider_writeoff WHERE id = NEW.writeoff_id;
  IF w.created_tx IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'Write-off lines are written with their write-off, in its transaction';
  END IF;
  IF NEW.handover_id IS NOT NULL THEN
    PERFORM 1 FROM pos_order o JOIN pos_rider_handover x ON x.order_id = o.id WHERE x.id = NEW.handover_id FOR UPDATE OF o;
    SELECT rider_id, status, amount_due, paid_before, due_at INTO h FROM pos_rider_handover WHERE id = NEW.handover_id FOR UPDATE;
    IF h.rider_id IS DISTINCT FROM w.rider_id OR h.status <> 'OUT' OR NEW.amount <> h.amount_due THEN
      RAISE EXCEPTION 'A write-off takes an OUT hand-over of its rider, at the amount on his slip';
    END IF;
    -- Security review M-4 (b): a paid-before order owes nothing; it is not written off.
    IF h.paid_before THEN
      RAISE EXCEPTION 'A hand-over paid before is not written off (nothing is owed)';
    END IF;
    IF h.due_at >= clock_timestamp() AND NOT w.before_due_confirmed THEN
      RAISE EXCEPTION 'A hand-over is written off before its due time only with that confirmation';
    END IF;
  ELSE
    SELECT rider_id, change_amount, change_settlement_id INTO sl FROM pos_rider_slip WHERE id = NEW.slip_id FOR UPDATE;
    IF sl.rider_id IS DISTINCT FROM w.rider_id OR sl.change_amount = 0 OR sl.change_settlement_id IS NOT NULL OR NEW.amount <> sl.change_amount THEN
      RAISE EXCEPTION 'A write-off takes change of its rider that is not back, at its amount';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_rider_writeoff_line_guard BEFORE INSERT ON pos_rider_writeoff_line FOR EACH ROW EXECUTE FUNCTION pos_guard_rider_writeoff_line();
CREATE TRIGGER pos_rider_writeoff_line_immutable BEFORE UPDATE OR DELETE ON pos_rider_writeoff_line FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_rider_writeoff_line_no_truncate BEFORE TRUNCATE ON pos_rider_writeoff_line FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- Checked at COMMIT: a write-off has lines, its totals are their sums, and
-- each hand-over it took is WRITTEN_OFF by it.
CREATE FUNCTION pos_check_rider_writeoff_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  orders numeric(14,2);
  changes numeric(14,2);
  line_count integer;
BEGIN
  SELECT COALESCE(sum(amount) FILTER (WHERE handover_id IS NOT NULL), 0), COALESCE(sum(amount) FILTER (WHERE slip_id IS NOT NULL), 0), count(*)
    INTO orders, changes, line_count FROM pos_rider_writeoff_line WHERE writeoff_id = NEW.id;
  IF line_count = 0 OR orders <> NEW.orders_total OR changes <> NEW.change_total THEN
    RAISE EXCEPTION 'Rider write-off %: its totals are not what it wrote off', NEW.writeoff_number;
  END IF;
  IF EXISTS (SELECT 1 FROM pos_rider_writeoff_line wl JOIN pos_rider_handover h ON h.id = wl.handover_id
             WHERE wl.writeoff_id = NEW.id AND (h.status <> 'WRITTEN_OFF' OR h.writeoff_id <> NEW.id)) THEN
    RAISE EXCEPTION 'Rider write-off %: a hand-over it took is not WRITTEN_OFF', NEW.writeoff_number;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_rider_writeoff_state AFTER INSERT ON pos_rider_writeoff
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_rider_writeoff_state();

-- 9h. Rider debt payments (PKQ-70): by the cashier of an open shift, into it;
-- the rider locked (POS-4 lock order: shift -> ... -> rider); never more than
-- he owes now; at COMMIT the cash is in the drawer (RIDER_DEBT entry).
CREATE FUNCTION pos_guard_rider_debt_payment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  owed numeric(14,2);
BEGIN
  -- Revision 3 (re-check nit): money is never received by a screen account.
  PERFORM pos_check_money_actor(NEW.received_by);
  SELECT status, cashier_id INTO s FROM pos_shift WHERE id = NEW.shift_id FOR UPDATE;
  IF s.status IS DISTINCT FROM 'OPEN' OR s.cashier_id <> NEW.received_by THEN
    RAISE EXCEPTION 'A rider''s debt is received by the cashier of an open shift, into that shift';
  END IF;
  PERFORM 1 FROM pos_rider WHERE id = NEW.rider_id FOR UPDATE;
  owed := pos_rider_debt(NEW.rider_id);
  IF NEW.amount > owed THEN
    RAISE EXCEPTION 'A rider pays back at most what he owes from write-offs (%)', owed;
  END IF;
  NEW.created_tx := pg_current_xact_id();
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_rider_debt_payment_guard BEFORE INSERT ON pos_rider_debt_payment FOR EACH ROW EXECUTE FUNCTION pos_guard_rider_debt_payment();
CREATE TRIGGER pos_rider_debt_payment_immutable BEFORE UPDATE OR DELETE ON pos_rider_debt_payment FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_rider_debt_payment_no_truncate BEFORE TRUNCATE ON pos_rider_debt_payment FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

CREATE FUNCTION pos_check_rider_debt_payment_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pos_cash_entry e WHERE e.rider_debt_payment_id = NEW.id AND e.kind = 'RIDER_DEBT' AND e.amount = NEW.amount
                   AND e.shift_id = NEW.shift_id) THEN
    RAISE EXCEPTION 'Rider debt payment %: the cash is not in the receiving cashier''s account', NEW.payment_number;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_rider_debt_payment_state AFTER INSERT ON pos_rider_debt_payment
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_rider_debt_payment_state();

-- 9h2. Unpaid-bill prints (M-3): an unpaid order that is not cancelled whole,
-- the total of this moment (the bill rule 5.1), never by a department screen.
CREATE FUNCTION pos_guard_unpaid_print() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o record;
  st record;
  base numeric(14,2);
  total numeric(14,2);
BEGIN
  SELECT branch_id, paid_at, items_total INTO o FROM pos_order WHERE id = NEW.order_id AND branch_id = NEW.branch_id FOR SHARE;
  IF o.paid_at IS NOT NULL OR EXISTS (SELECT 1 FROM pos_cancellation WHERE order_id = NEW.order_id AND scope = 'ORDER') THEN
    RAISE EXCEPTION 'An unpaid bill is printed only for an unpaid order that is not cancelled';
  END IF;
  PERFORM pos_check_money_actor(NEW.printed_by);
  SELECT tax_mode, tax_rate INTO st FROM pos_setting WHERE branch_id = NEW.branch_id;
  base := o.items_total - pos_order_cancelled_total(NEW.order_id) + pos_order_delivery_charge(NEW.order_id) - pos_order_discount_total(NEW.order_id);
  total := base + CASE WHEN st.tax_mode = 'EXCLUSIVE' THEN pos_bill_tax(base, st.tax_mode, st.tax_rate) ELSE 0 END;
  IF NEW.printed_total <> total THEN
    RAISE EXCEPTION 'An unpaid bill print records the total printed, the bill of this moment (%)', total;
  END IF;
  NEW.printed_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_unpaid_print_guard BEFORE INSERT ON pos_unpaid_print FOR EACH ROW EXECUTE FUNCTION pos_guard_unpaid_print();
CREATE TRIGGER pos_unpaid_print_immutable BEFORE UPDATE OR DELETE ON pos_unpaid_print FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_unpaid_print_no_truncate BEFORE TRUNCATE ON pos_unpaid_print FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- Change written off is never received back later.
CREATE FUNCTION pos_guard_rider_slip_pos5() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.change_settlement_id IS NOT NULL AND EXISTS (SELECT 1 FROM pos_rider_writeoff_line WHERE slip_id = NEW.id) THEN
    RAISE EXCEPTION 'This change was written off; it is not received back';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_rider_slip_pos5_guard BEFORE UPDATE OF change_settlement_id ON pos_rider_slip
FOR EACH ROW EXECUTE FUNCTION pos_guard_rider_slip_pos5();

-- What is out with riders (POS-4 functions re-created): change written off
-- is no longer out.
CREATE OR REPLACE FUNCTION pos_riders_out_digest(p_branch_id text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT md5('H:' || COALESCE((SELECT string_agg(id::text, ',' ORDER BY id) FROM pos_rider_handover
                               WHERE branch_id = p_branch_id AND status = 'OUT'), '')
          || ';C:' || COALESCE((SELECT string_agg(s.id::text, ',' ORDER BY s.id) FROM pos_rider_slip s
                               WHERE s.branch_id = p_branch_id AND s.change_amount > 0 AND s.change_settlement_id IS NULL
                                 AND NOT EXISTS (SELECT 1 FROM pos_rider_writeoff_line w WHERE w.slip_id = s.id)), ''))
$$;

CREATE OR REPLACE FUNCTION pos_riders_out_matches(p_branch_id text, p_handovers integer, p_orders_due numeric, p_changes integer, p_change_out numeric,
  p_out_digest text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT (SELECT count(*) FROM pos_rider_handover WHERE branch_id = p_branch_id AND status = 'OUT') = p_handovers
     AND (SELECT COALESCE(sum(amount_due), 0) FROM pos_rider_handover WHERE branch_id = p_branch_id AND status = 'OUT') = p_orders_due
     AND (SELECT count(*) FROM pos_rider_slip s WHERE s.branch_id = p_branch_id AND s.change_amount > 0 AND s.change_settlement_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM pos_rider_writeoff_line w WHERE w.slip_id = s.id)) = p_changes
     AND (SELECT COALESCE(sum(s.change_amount), 0) FROM pos_rider_slip s
          WHERE s.branch_id = p_branch_id AND s.change_amount > 0 AND s.change_settlement_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM pos_rider_writeoff_line w WHERE w.slip_id = s.id)) = p_change_out
     AND pos_riders_out_digest(p_branch_id) = p_out_digest
$$;

CREATE OR REPLACE FUNCTION pos_guard_business_day_riders() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  k record;
BEGIN
  IF OLD.status = 'OPEN' AND NEW.status = 'CLOSED'
     AND (EXISTS (SELECT 1 FROM pos_rider_handover WHERE branch_id = NEW.branch_id AND status = 'OUT')
          OR EXISTS (SELECT 1 FROM pos_rider_slip s WHERE s.branch_id = NEW.branch_id AND s.change_amount > 0 AND s.change_settlement_id IS NULL
                       AND NOT EXISTS (SELECT 1 FROM pos_rider_writeoff_line w WHERE w.slip_id = s.id))) THEN
    SELECT confirmed_by, created_tx, handover_count, orders_due, change_count, change_out, out_digest INTO k
      FROM pos_day_riders_carry WHERE business_day_id = NEW.id;
    IF NOT FOUND OR k.created_tx <> pg_current_xact_id() OR k.confirmed_by IS DISTINCT FROM NEW.closed_by
       OR NOT pos_riders_out_matches(NEW.branch_id, k.handover_count, k.orders_due, k.change_count, k.change_out, k.out_digest) THEN
      RAISE EXCEPTION 'A business day with orders or change still out with riders is closed only with a Manager''s confirmation of what carries over (PKQ-43)';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- 10. Business day. POS-4's guard re-created with two changes: an order
-- cancelled whole, or written off with its rider, is not "unpaid"; and
-- (revision 3, re-check MINOR C) a day is opened for a date that is not after
-- today's Karachi date and not before the branch's latest business date (the
-- 7 days of PKQ-67 count business dates). Beside it: not closed while any
-- approval request of the branch waits (R-75).
CREATE OR REPLACE FUNCTION pos_guard_business_day() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  latest date;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' OR NEW.last_token <> 0 THEN
      RAISE EXCEPTION 'A business day starts OPEN with no token used';
    END IF;
    IF NEW.business_date > (clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date THEN
      RAISE EXCEPTION 'A business day is not opened for a date after today (%)', (clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date;
    END IF;
    SELECT max(business_date) INTO latest FROM pos_business_day WHERE branch_id = NEW.branch_id;
    IF NEW.business_date < latest THEN
      RAISE EXCEPTION 'A business day is not opened for a date before the branch''s latest business day (%)', latest;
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
    IF EXISTS (SELECT 1 FROM pos_order o WHERE o.business_day_id = NEW.id AND o.paid_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM pos_rider_handover h WHERE h.order_id = o.id AND h.status IN ('OUT', 'WRITTEN_OFF'))
               AND NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = o.id AND c.scope = 'ORDER')) THEN
      RAISE EXCEPTION 'A business day with unpaid orders cannot be closed';
    END IF;
    NEW.closed_at := clock_timestamp();
  ELSIF NEW.last_token NOT IN (OLD.last_token, OLD.last_token + 1) THEN
    RAISE EXCEPTION 'The token counter grows by one per order';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION pos_guard_business_day_approvals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'OPEN' AND NEW.status = 'CLOSED'
     AND EXISTS (SELECT 1 FROM pos_approval_request WHERE branch_id = NEW.branch_id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'A business day with requests waiting for approval cannot be closed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_business_day_approvals_guard BEFORE UPDATE OF status ON pos_business_day
FOR EACH ROW EXECUTE FUNCTION pos_guard_business_day_approvals();

-- Unused spares of the day are closed (WASTED, "Unused at day close") by the
-- closing transaction itself, before the day (PKQ-69 DEFAULT): a day is never
-- closed with an OPEN spare.
CREATE FUNCTION pos_guard_business_day_spares() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'OPEN' AND NEW.status = 'CLOSED'
     AND EXISTS (SELECT 1 FROM pos_spare WHERE business_day_id = NEW.id AND status = 'OPEN') THEN
    RAISE EXCEPTION 'A business day closes its unused spares (as wasted) first';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_business_day_spares_guard BEFORE UPDATE OF status ON pos_business_day
FOR EACH ROW EXECUTE FUNCTION pos_guard_business_day_spares();

-- 11. Insert-only: the retry identities.
CREATE TRIGGER pos_action_request_immutable BEFORE UPDATE OR DELETE ON pos_action_request FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_action_request_no_truncate BEFORE TRUNCATE ON pos_action_request FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 12. Document numbers: APPROVAL, REFUND, RIDER_WRITEOFF, RIDER_DEBT (per
-- branch, from 1, no gap). The POS-4 check function re-created with the four kinds.
ALTER TABLE pos_doc_counter DROP CONSTRAINT pos_doc_counter_doc_kind_check,
  ADD CONSTRAINT pos_doc_counter_doc_kind_check CHECK (doc_kind IN ('BILL', 'CREDIT_REQUEST', 'COLLECTION', 'RIDER_SLIP', 'RIDER_RECEIPT',
    'APPROVAL', 'REFUND', 'RIDER_WRITEOFF', 'RIDER_DEBT'));
CREATE OR REPLACE FUNCTION pos_check_doc_counter_used() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  used boolean;
BEGIN
  IF NEW.doc_kind = 'BILL' THEN
    used := EXISTS (SELECT 1 FROM pos_bill WHERE branch_id = NEW.branch_id AND bill_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'CREDIT_REQUEST' THEN
    used := EXISTS (SELECT 1 FROM pos_credit_request WHERE branch_id = NEW.branch_id AND request_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'COLLECTION' THEN
    used := EXISTS (SELECT 1 FROM pos_credit_collection WHERE branch_id = NEW.branch_id AND collection_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'RIDER_SLIP' THEN
    used := EXISTS (SELECT 1 FROM pos_rider_slip WHERE branch_id = NEW.branch_id AND slip_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'RIDER_RECEIPT' THEN
    used := EXISTS (SELECT 1 FROM pos_rider_settlement WHERE branch_id = NEW.branch_id AND receipt_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'APPROVAL' THEN
    used := EXISTS (SELECT 1 FROM pos_approval_request WHERE branch_id = NEW.branch_id AND request_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'REFUND' THEN
    used := EXISTS (SELECT 1 FROM pos_refund WHERE branch_id = NEW.branch_id AND refund_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'RIDER_WRITEOFF' THEN
    used := EXISTS (SELECT 1 FROM pos_rider_writeoff WHERE branch_id = NEW.branch_id AND writeoff_number = NEW.last_number);
  ELSE
    used := EXISTS (SELECT 1 FROM pos_rider_debt_payment WHERE branch_id = NEW.branch_id AND payment_number = NEW.last_number);
  END IF;
  IF NOT used THEN
    RAISE EXCEPTION '% number % was drawn but no document has it', NEW.doc_kind, NEW.last_number;
  END IF;
  RETURN NULL;
END $$;

-- 13. Money audit: DISCOUNT (APPLY, REMOVE), CANCELLATION (CANCEL), REFUND
-- (REFUND), APPROVAL_REQUEST (REQUEST, APPROVE, REJECT, WITHDRAW, STALE),
-- RIDER_WRITEOFF (WRITE_OFF), RIDER_DEBT_PAYMENT (RECEIVE), SPARE (USE, WASTE),
-- ORDER / PRINT_UNPAID (an unpaid bill printed, with the total printed:
-- Security review M-3).
-- The department screen's "Seen" and "Use spare": kds_ticket_audit CANCEL_SEEN,
-- SPARE_USED.
ALTER TABLE pos_money_audit
  DROP CONSTRAINT pos_money_audit_entity_type_check,
  ADD CONSTRAINT pos_money_audit_entity_type_check CHECK (entity_type IN ('SHIFT', 'BILL', 'CUSTOMER', 'PAYMENT_METHOD', 'CREDIT_REQUEST',
    'COLLECTION', 'DELIVERY_AREA', 'RIDER', 'RIDER_SLIP', 'RIDER_RECEIPT', 'ORDER', 'BUSINESS_DAY', 'DISCOUNT', 'CANCELLATION', 'REFUND',
    'APPROVAL_REQUEST', 'RIDER_WRITEOFF', 'RIDER_DEBT_PAYMENT', 'SPARE')),
  DROP CONSTRAINT pos_money_audit_action_check,
  ADD CONSTRAINT pos_money_audit_action_check CHECK (action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW', 'PAY', 'REPRINT', 'CREATE',
    'UPDATE', 'OPENING_BALANCE', 'REQUEST', 'APPROVE', 'REJECT', 'CANCEL', 'COLLECT', 'HANDOVER', 'RECEIVE', 'DELIVERY_CHARGE',
    'CLOSE_RIDERS_OUT', 'APPLY', 'REMOVE', 'REFUND', 'WITHDRAW', 'STALE', 'WRITE_OFF', 'USE', 'WASTE', 'PRINT_UNPAID')),
  DROP CONSTRAINT pos_money_audit_action,
  ADD CONSTRAINT pos_money_audit_action CHECK (CASE entity_type
    WHEN 'SHIFT' THEN action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW')
    WHEN 'BILL' THEN action IN ('PAY', 'REPRINT')
    WHEN 'CUSTOMER' THEN action IN ('CREATE', 'UPDATE', 'OPENING_BALANCE')
    WHEN 'CREDIT_REQUEST' THEN action IN ('REQUEST', 'APPROVE', 'REJECT', 'CANCEL')
    WHEN 'COLLECTION' THEN action = 'COLLECT'
    WHEN 'RIDER_SLIP' THEN action = 'HANDOVER'
    WHEN 'RIDER_RECEIPT' THEN action = 'RECEIVE'
    WHEN 'ORDER' THEN action IN ('DELIVERY_CHARGE', 'PRINT_UNPAID')
    WHEN 'BUSINESS_DAY' THEN action = 'CLOSE_RIDERS_OUT'
    WHEN 'DISCOUNT' THEN action IN ('APPLY', 'REMOVE')
    WHEN 'CANCELLATION' THEN action = 'CANCEL'
    WHEN 'REFUND' THEN action = 'REFUND'
    WHEN 'APPROVAL_REQUEST' THEN action IN ('REQUEST', 'APPROVE', 'REJECT', 'WITHDRAW', 'STALE')
    WHEN 'RIDER_WRITEOFF' THEN action = 'WRITE_OFF'
    WHEN 'RIDER_DEBT_PAYMENT' THEN action = 'RECEIVE'
    WHEN 'SPARE' THEN action IN ('USE', 'WASTE')
    ELSE action IN ('CREATE', 'UPDATE') END);
ALTER TABLE kds_ticket_audit DROP CONSTRAINT kds_ticket_audit_action_check,
  ADD CONSTRAINT kds_ticket_audit_action_check CHECK (action IN ('READY', 'RECALL', 'HANDOVER_READY', 'CANCEL_SEEN', 'SPARE_USED'));

-- 14. Notifications (P1a): discount / cancel / refund approvals (ACTION,
-- Approve / Reject in the app; no lock-screen token), "day closed" (INFO) and
-- "rider written off" (INFO to Owners, Security review MINOR-5) and "card /
-- JazzCash refunded in cash" (INFO to Owners, entity POS_REFUND, revision 3).
SELECT pg_temp.pos5_set_values('outbox_event', 'outbox_event_entity_type_check', 'entity_type',
  ARRAY['POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND'], ARRAY[]::text[]);
SELECT pg_temp.pos5_set_values('notification', 'notification_entity_type_check', 'entity_type',
  ARRAY['POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND'], ARRAY[]::text[]);
SELECT pg_temp.pos5_set_values('notification_action', 'notification_action_entity_type_check', 'entity_type',
  ARRAY['POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND'], ARRAY[]::text[]);

-- 14b. Live data: KDS_SPARE (one row per spare, scoped to its department like
-- KDS_TICKET, view permission kds.ticket.view; fails closed).
SELECT pg_temp.pos5_set_values('data_change', 'data_change_entity_type_check', 'entity_type', ARRAY['KDS_SPARE'], ARRAY[]::text[]);
ALTER TABLE data_change DROP CONSTRAINT data_change_department_scope;
ALTER TABLE data_change ADD CONSTRAINT data_change_department_scope
  CHECK ((entity_type IN ('KDS_TICKET', 'KDS_SPARE')) = (department_id IS NOT NULL));
ALTER TABLE data_change ADD CONSTRAINT data_change_kds_spare_permission
  CHECK (entity_type <> 'KDS_SPARE' OR view_permission = 'kds.ticket.view');
CREATE FUNCTION pos_guard_data_change_spare() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.entity_type = 'KDS_SPARE' AND NOT EXISTS (
       SELECT 1 FROM pos_spare s WHERE s.id = NEW.entity_id AND s.id::text = NEW.entity_key
         AND s.branch_id = NEW.branch_id AND s.department_id = NEW.department_id) THEN
    RAISE EXCEPTION 'A KDS_SPARE data change is scoped to its spare''s department';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER data_change_kds_spare_scope BEFORE INSERT OR UPDATE ON data_change
FOR EACH ROW EXECUTE FUNCTION pos_guard_data_change_spare();

-- 15. Permissions (contract 4). Manager starts with every new code (ADR-0015);
-- Cashier with the three "ask" codes (PKQ-10: a Cashier always asks);
-- Store Keeper, Kitchen and Station with none.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'pos.discount.request'), ('MANAGER', 'pos.discount.approve'), ('MANAGER', 'pos.cancel.request'),
  ('MANAGER', 'pos.cancel.approve'), ('MANAGER', 'pos.refund.request'), ('MANAGER', 'pos.refund.approve'),
  ('MANAGER', 'pos.rider.writeoff'), ('MANAGER', 'pos.report.view'),
  ('CASHIER', 'pos.discount.request'), ('CASHIER', 'pos.cancel.request'), ('CASHIER', 'pos.refund.request')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once any POS-5 record exists: a discount,
-- cancellation, refund, approval request, rider write-off or retry identity;
-- a document number of a POS-5 kind; a REFUND cash entry or REVERSAL ledger
-- entry; a bill with a discount or cancelled items; a CANCELLED line or
-- ticket; a hand-over CANCELLED / WRITTEN_OFF or with a discount or cancelled
-- items; a money-audit or ticket-audit row of a POS-5 kind; a notification of
-- a POS-5 entity type, a KDS_SPARE live row; a spare, spare use or rider
-- debt payment, an unpaid-bill print; a per-user override of a POS-5 code. Otherwise it removes the
-- POS-5 objects and seeds and restores every earlier check and function
-- exactly; in the shared CHECK lists it removes only POS-5's own values.
LOCK TABLE pos_business_day, pos_order, pos_order_line, kds_ticket, pos_bill, pos_cash_entry, pos_customer_ledger, pos_doc_counter,
  pos_money_audit, kds_ticket_audit, pos_rider_handover, pos_rider_slip, pos_shift, pos_credit_request, outbox_event, notification,
  notification_action, user_permission_override, pos_discount, pos_cancellation, pos_cancellation_line, pos_refund, pos_refund_part,
  pos_approval_request, pos_rider_writeoff, pos_rider_writeoff_line, pos_action_request, pos_spare, pos_spare_use, pos_rider_debt_payment,
  pos_unpaid_print, data_change IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_discount) OR EXISTS (SELECT 1 FROM pos_cancellation) OR EXISTS (SELECT 1 FROM pos_refund)
     OR EXISTS (SELECT 1 FROM pos_approval_request) OR EXISTS (SELECT 1 FROM pos_rider_writeoff) OR EXISTS (SELECT 1 FROM pos_action_request)
     OR EXISTS (SELECT 1 FROM pos_spare) OR EXISTS (SELECT 1 FROM pos_spare_use) OR EXISTS (SELECT 1 FROM pos_rider_debt_payment)
     OR EXISTS (SELECT 1 FROM pos_unpaid_print)
     OR EXISTS (SELECT 1 FROM pos_doc_counter WHERE doc_kind IN ('APPROVAL', 'REFUND', 'RIDER_WRITEOFF', 'RIDER_DEBT'))
     OR EXISTS (SELECT 1 FROM pos_cash_entry WHERE refund_part_id IS NOT NULL OR rider_debt_payment_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_customer_ledger WHERE refund_part_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of POS-5 refused: discounts, cancellations, refunds, approval requests, write-offs, spares, rider debt payments or unpaid-bill prints exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_bill WHERE discount_total <> 0 OR cancelled_total <> 0)
     OR EXISTS (SELECT 1 FROM pos_order_line WHERE status = 'CANCELLED') OR EXISTS (SELECT 1 FROM kds_ticket WHERE status = 'CANCELLED')
     OR EXISTS (SELECT 1 FROM pos_rider_handover WHERE status IN ('CANCELLED', 'WRITTEN_OFF') OR discount_total <> 0 OR cancelled_total <> 0) THEN
    RAISE EXCEPTION 'Rollback of POS-5 refused: bills, lines, tickets or hand-overs carry POS-5 states';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_money_audit WHERE entity_type IN ('DISCOUNT', 'CANCELLATION', 'REFUND', 'APPROVAL_REQUEST', 'RIDER_WRITEOFF',
       'RIDER_DEBT_PAYMENT', 'SPARE') OR action = 'PRINT_UNPAID')
     OR EXISTS (SELECT 1 FROM kds_ticket_audit WHERE action IN ('CANCEL_SEEN', 'SPARE_USED')) THEN
    RAISE EXCEPTION 'Rollback of POS-5 refused: the audit has POS-5 rows';
  END IF;
  IF EXISTS (SELECT 1 FROM outbox_event WHERE entity_type IN ('POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND'))
     OR EXISTS (SELECT 1 FROM notification WHERE entity_type IN ('POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND'))
     OR EXISTS (SELECT 1 FROM notification_action WHERE entity_type IN ('POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND'))
     OR EXISTS (SELECT 1 FROM data_change WHERE entity_type = 'KDS_SPARE') THEN
    RAISE EXCEPTION 'Rollback of POS-5 refused: POS-5 notifications or live rows exist';
  END IF;
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('pos.discount.request', 'pos.discount.approve', 'pos.cancel.request',
       'pos.cancel.approve', 'pos.refund.request', 'pos.refund.approve', 'pos.rider.writeoff', 'pos.report.view')) THEN
    RAISE EXCEPTION 'Rollback of POS-5 refused: per-user overrides of POS-5 permissions exist; an Owner must remove them first';
  END IF;
END $$;

DELETE FROM role_permission WHERE permission_code IN ('pos.discount.request', 'pos.discount.approve', 'pos.cancel.request', 'pos.cancel.approve',
  'pos.refund.request', 'pos.refund.approve', 'pos.rider.writeoff', 'pos.report.view');

CREATE OR REPLACE FUNCTION pg_temp.pos5_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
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
  SELECT array_agg(v ORDER BY o) INTO wanted FROM (
    SELECT v, o FROM unnest(current_values) WITH ORDINALITY AS x(v, o) WHERE NOT (v = ANY (p_remove))
    UNION ALL
    SELECT v, 100000 + o FROM unnest(p_add) WITH ORDINALITY AS y(v, o) WHERE NOT (v = ANY (current_values))) z;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', p_table, p_constraint);
  EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (%I IN (%s))', p_table, p_constraint, p_column,
    (SELECT string_agg(quote_literal(v), ', ') FROM unnest(wanted) AS v));
END $$;

DROP TRIGGER data_change_kds_spare_scope ON data_change;
DROP FUNCTION pos_guard_data_change_spare();
ALTER TABLE data_change DROP CONSTRAINT data_change_kds_spare_permission;
ALTER TABLE data_change DROP CONSTRAINT data_change_department_scope;
ALTER TABLE data_change ADD CONSTRAINT data_change_department_scope CHECK ((entity_type = 'KDS_TICKET') = (department_id IS NOT NULL));
SELECT pg_temp.pos5_set_values('data_change', 'data_change_entity_type_check', 'entity_type', ARRAY[]::text[], ARRAY['KDS_SPARE']);
SELECT pg_temp.pos5_set_values('notification_action', 'notification_action_entity_type_check', 'entity_type', ARRAY[]::text[],
  ARRAY['POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND']);
SELECT pg_temp.pos5_set_values('notification', 'notification_entity_type_check', 'entity_type', ARRAY[]::text[],
  ARRAY['POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND']);
SELECT pg_temp.pos5_set_values('outbox_event', 'outbox_event_entity_type_check', 'entity_type', ARRAY[]::text[],
  ARRAY['POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND']);

ALTER TABLE kds_ticket_audit DROP CONSTRAINT kds_ticket_audit_action_check,
  ADD CONSTRAINT kds_ticket_audit_action_check CHECK (action IN ('READY', 'RECALL', 'HANDOVER_READY'));
ALTER TABLE pos_money_audit
  DROP CONSTRAINT pos_money_audit_action,
  ADD CONSTRAINT pos_money_audit_action CHECK (CASE entity_type
    WHEN 'SHIFT' THEN action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW')
    WHEN 'BILL' THEN action IN ('PAY', 'REPRINT')
    WHEN 'CUSTOMER' THEN action IN ('CREATE', 'UPDATE', 'OPENING_BALANCE')
    WHEN 'CREDIT_REQUEST' THEN action IN ('REQUEST', 'APPROVE', 'REJECT', 'CANCEL')
    WHEN 'COLLECTION' THEN action = 'COLLECT'
    WHEN 'RIDER_SLIP' THEN action = 'HANDOVER'
    WHEN 'RIDER_RECEIPT' THEN action = 'RECEIVE'
    WHEN 'ORDER' THEN action = 'DELIVERY_CHARGE'
    WHEN 'BUSINESS_DAY' THEN action = 'CLOSE_RIDERS_OUT'
    ELSE action IN ('CREATE', 'UPDATE') END),
  DROP CONSTRAINT pos_money_audit_action_check,
  ADD CONSTRAINT pos_money_audit_action_check CHECK (action IN ('OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE', 'REVIEW', 'PAY', 'REPRINT', 'CREATE',
    'UPDATE', 'OPENING_BALANCE', 'REQUEST', 'APPROVE', 'REJECT', 'CANCEL', 'COLLECT', 'HANDOVER', 'RECEIVE', 'DELIVERY_CHARGE',
    'CLOSE_RIDERS_OUT')),
  DROP CONSTRAINT pos_money_audit_entity_type_check,
  ADD CONSTRAINT pos_money_audit_entity_type_check CHECK (entity_type IN ('SHIFT', 'BILL', 'CUSTOMER', 'PAYMENT_METHOD', 'CREDIT_REQUEST',
    'COLLECTION', 'DELIVERY_AREA', 'RIDER', 'RIDER_SLIP', 'RIDER_RECEIPT', 'ORDER', 'BUSINESS_DAY'));

CREATE OR REPLACE FUNCTION pos_check_doc_counter_used() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  used boolean;
BEGIN
  IF NEW.doc_kind = 'BILL' THEN
    used := EXISTS (SELECT 1 FROM pos_bill WHERE branch_id = NEW.branch_id AND bill_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'CREDIT_REQUEST' THEN
    used := EXISTS (SELECT 1 FROM pos_credit_request WHERE branch_id = NEW.branch_id AND request_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'COLLECTION' THEN
    used := EXISTS (SELECT 1 FROM pos_credit_collection WHERE branch_id = NEW.branch_id AND collection_number = NEW.last_number);
  ELSIF NEW.doc_kind = 'RIDER_SLIP' THEN
    used := EXISTS (SELECT 1 FROM pos_rider_slip WHERE branch_id = NEW.branch_id AND slip_number = NEW.last_number);
  ELSE
    used := EXISTS (SELECT 1 FROM pos_rider_settlement WHERE branch_id = NEW.branch_id AND receipt_number = NEW.last_number);
  END IF;
  IF NOT used THEN
    RAISE EXCEPTION '% number % was drawn but no document has it', NEW.doc_kind, NEW.last_number;
  END IF;
  RETURN NULL;
END $$;
ALTER TABLE pos_doc_counter DROP CONSTRAINT pos_doc_counter_doc_kind_check,
  ADD CONSTRAINT pos_doc_counter_doc_kind_check CHECK (doc_kind IN ('BILL', 'CREDIT_REQUEST', 'COLLECTION', 'RIDER_SLIP', 'RIDER_RECEIPT'));

DROP TRIGGER pos_action_request_no_truncate ON pos_action_request;
DROP TRIGGER pos_action_request_immutable ON pos_action_request;
DROP TRIGGER pos_business_day_spares_guard ON pos_business_day;
DROP FUNCTION pos_guard_business_day_spares();
DROP TRIGGER pos_business_day_approvals_guard ON pos_business_day;
DROP FUNCTION pos_guard_business_day_approvals();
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
    IF EXISTS (SELECT 1 FROM pos_order o WHERE o.business_day_id = NEW.id AND o.paid_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM pos_rider_handover h WHERE h.order_id = o.id AND h.status = 'OUT')) THEN
      RAISE EXCEPTION 'A business day with unpaid orders cannot be closed';
    END IF;
    NEW.closed_at := clock_timestamp();
  ELSIF NEW.last_token NOT IN (OLD.last_token, OLD.last_token + 1) THEN
    RAISE EXCEPTION 'The token counter grows by one per order';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION pos_guard_business_day_riders() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  k record;
BEGIN
  IF OLD.status = 'OPEN' AND NEW.status = 'CLOSED'
     AND (EXISTS (SELECT 1 FROM pos_rider_handover WHERE branch_id = NEW.branch_id AND status = 'OUT')
          OR EXISTS (SELECT 1 FROM pos_rider_slip WHERE branch_id = NEW.branch_id AND change_amount > 0 AND change_settlement_id IS NULL)) THEN
    SELECT confirmed_by, created_tx, handover_count, orders_due, change_count, change_out, out_digest INTO k
      FROM pos_day_riders_carry WHERE business_day_id = NEW.id;
    IF NOT FOUND OR k.created_tx <> pg_current_xact_id() OR k.confirmed_by IS DISTINCT FROM NEW.closed_by
       OR NOT pos_riders_out_matches(NEW.branch_id, k.handover_count, k.orders_due, k.change_count, k.change_out, k.out_digest) THEN
      RAISE EXCEPTION 'A business day with orders or change still out with riders is closed only with a Manager''s confirmation of what carries over (PKQ-43)';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION pos_riders_out_matches(p_branch_id text, p_handovers integer, p_orders_due numeric, p_changes integer, p_change_out numeric,
  p_out_digest text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT (SELECT count(*) FROM pos_rider_handover WHERE branch_id = p_branch_id AND status = 'OUT') = p_handovers
     AND (SELECT COALESCE(sum(amount_due), 0) FROM pos_rider_handover WHERE branch_id = p_branch_id AND status = 'OUT') = p_orders_due
     AND (SELECT count(*) FROM pos_rider_slip WHERE branch_id = p_branch_id AND change_amount > 0 AND change_settlement_id IS NULL) = p_changes
     AND (SELECT COALESCE(sum(change_amount), 0) FROM pos_rider_slip
          WHERE branch_id = p_branch_id AND change_amount > 0 AND change_settlement_id IS NULL) = p_change_out
     AND pos_riders_out_digest(p_branch_id) = p_out_digest
$$;

CREATE OR REPLACE FUNCTION pos_riders_out_digest(p_branch_id text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT md5('H:' || COALESCE((SELECT string_agg(id::text, ',' ORDER BY id) FROM pos_rider_handover
                               WHERE branch_id = p_branch_id AND status = 'OUT'), '')
          || ';C:' || COALESCE((SELECT string_agg(id::text, ',' ORDER BY id) FROM pos_rider_slip
                               WHERE branch_id = p_branch_id AND change_amount > 0 AND change_settlement_id IS NULL), ''))
$$;

DROP TRIGGER pos_rider_slip_pos5_guard ON pos_rider_slip;
DROP FUNCTION pos_guard_rider_slip_pos5();
CREATE OR REPLACE FUNCTION pos_guard_rider_handover() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sl record;
  o record;
  minutes integer;
  st record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OUT' OR NEW.settlement_id IS NOT NULL OR NEW.settled_at IS NOT NULL THEN
      RAISE EXCEPTION 'A hand-over starts OUT';
    END IF;
    SELECT business_day_id, created_tx, handed_at INTO sl FROM pos_rider_slip WHERE id = NEW.slip_id;
    IF sl.created_tx IS DISTINCT FROM pg_current_xact_id() OR sl.business_day_id <> NEW.business_day_id THEN
      RAISE EXCEPTION 'A hand-over is written with its rider slip, in its transaction and day';
    END IF;
    SELECT order_type, business_day_id, kitchen_status, paid_at, items_total, delivery_area_id INTO o
      FROM pos_order WHERE id = NEW.order_id FOR UPDATE;
    IF o.order_type IS DISTINCT FROM 'DELIVERY' THEN
      RAISE EXCEPTION 'Only a delivery order is handed to a rider';
    END IF;
    IF o.business_day_id <> NEW.business_day_id THEN
      RAISE EXCEPTION 'An order is handed to a rider in its own business day';
    END IF;
    IF o.kitchen_status <> 'DONE' THEN
      RAISE EXCEPTION 'An order is marked Done (handed over) in the same transaction before it goes with a rider';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_credit_request WHERE order_id = NEW.order_id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'An order waiting for a credit approval is not handed to a rider';
    END IF;
    IF NEW.delivery_area_id IS DISTINCT FROM o.delivery_area_id THEN
      RAISE EXCEPTION 'A hand-over takes its order''s delivery area';
    END IF;
    -- FOR SHARE (lock order 2.4: ... tickets -> delivery area -> hand-over):
    -- an area edit waits for the hand-over, or the hand-over for the edit.
    SELECT return_minutes INTO minutes FROM pos_delivery_area WHERE id = NEW.delivery_area_id FOR SHARE;
    IF NEW.return_minutes IS DISTINCT FROM minutes THEN
      RAISE EXCEPTION 'A hand-over takes its area''s return time of this moment (% minutes)', minutes;
    END IF;
    IF NEW.paid_before <> (o.paid_at IS NOT NULL) THEN
      RAISE EXCEPTION 'paid_before states whether the order is paid at hand-over';
    END IF;
    IF NOT NEW.paid_before THEN
      SELECT tax_mode, tax_rate, tax_label INTO st FROM pos_setting WHERE branch_id = NEW.branch_id FOR SHARE;
      IF NEW.subtotal <> o.items_total OR NEW.delivery_charge <> pos_order_delivery_charge(NEW.order_id)
         OR NEW.tax_mode IS DISTINCT FROM st.tax_mode OR NEW.tax_rate IS DISTINCT FROM st.tax_rate
         OR NEW.tax_label IS DISTINCT FROM st.tax_label THEN
        RAISE EXCEPTION 'A hand-over records its order''s bill of this moment (items, delivery charge, tax setting)';
      END IF;
    END IF;
    NEW.due_at := sl.handed_at + make_interval(mins => NEW.return_minutes);
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'settlement_id', 'settled_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'settlement_id', 'settled_at']) THEN
    RAISE EXCEPTION 'A hand-over keeps its rider, order and amount';
  END IF;
  IF OLD.status <> 'OUT' THEN
    RAISE EXCEPTION 'A settled hand-over never changes';
  END IF;
  IF NEW.status = 'OUT' THEN
    IF NEW.settled_at IS NOT NULL THEN
      RAISE EXCEPTION 'A hand-over is settled only by a rider receipt';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pos_rider_settlement t WHERE t.id = NEW.settlement_id AND t.rider_id = NEW.rider_id
                   AND t.settled_tx = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'A hand-over is settled by a rider receipt of this transaction, for its own rider';
  END IF;
  IF NOT NEW.paid_before AND NOT EXISTS (
       SELECT 1 FROM pos_bill b WHERE b.order_id = NEW.order_id AND b.rider_settlement_id = NEW.settlement_id
         AND b.total = NEW.amount_due AND b.paid_tx = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'A hand-over is settled with its order''s bill, written in the same rider receipt for the slip''s amount';
  END IF;
  NEW.settled_at := clock_timestamp();
  RETURN NEW;
END $$;
DROP INDEX pos_rider_handover_cancellation_idx;
DROP INDEX pos_rider_handover_writeoff_idx;
ALTER TABLE pos_rider_handover
  DROP CONSTRAINT pos_rider_handover_bill,
  ADD CONSTRAINT pos_rider_handover_bill CHECK (CASE WHEN paid_before THEN amount_due = 0 AND subtotal IS NULL AND delivery_charge IS NULL
      AND tax_mode IS NULL AND tax_rate IS NULL AND tax_label IS NULL AND tax_amount IS NULL
    ELSE subtotal IS NOT NULL AND delivery_charge IS NOT NULL AND tax_amount IS NOT NULL
      AND (tax_mode IS NULL) = (tax_rate IS NULL) AND (tax_mode IS NULL) = (tax_label IS NULL)
      AND tax_amount = pos_bill_tax(subtotal + delivery_charge, tax_mode, tax_rate)
      AND amount_due = subtotal + delivery_charge + CASE WHEN tax_mode = 'EXCLUSIVE' THEN tax_amount ELSE 0 END END),
  DROP CONSTRAINT pos_rider_handover_closed,
  DROP CONSTRAINT pos_rider_handover_status_check,
  ADD CONSTRAINT pos_rider_handover_status_check CHECK (status IN ('OUT', 'SETTLED')),
  DROP CONSTRAINT pos_rider_handover_writeoff,
  DROP CONSTRAINT pos_rider_handover_cancellation,
  DROP COLUMN closed_at,
  DROP COLUMN writeoff_id,
  DROP COLUMN cancellation_id,
  DROP COLUMN discount_total,
  DROP COLUMN cancelled_total;

DROP TRIGGER pos_shift_pos5_open_guard ON pos_shift;
DROP FUNCTION pos_guard_shift_open_pos5();
DROP TRIGGER pos_shift_pos5_guard ON pos_shift;
DROP FUNCTION pos_guard_shift_pos5();
DROP TRIGGER pos_credit_request_pos5_guard ON pos_credit_request;
DROP FUNCTION pos_guard_credit_request_pos5();
DROP TRIGGER pos_bill_pos5_guard ON pos_bill;
DROP FUNCTION pos_guard_bill_pos5();

DROP TRIGGER pos_customer_ledger_reversal_guard ON pos_customer_ledger;
DROP FUNCTION pos_guard_customer_ledger_reversal();
ALTER TABLE pos_customer_ledger
  DROP CONSTRAINT pos_customer_ledger_by_kind,
  ADD CONSTRAINT pos_customer_ledger_by_kind CHECK ((kind = 'CHARGE') = (payment_id IS NOT NULL)
    AND (kind = 'COLLECTION') = (collection_id IS NOT NULL) AND (kind = 'OPENING') = (note IS NOT NULL)
    AND (credit_request_id IS NULL OR kind = 'CHARGE')
    AND CASE kind WHEN 'COLLECTION' THEN amount < 0 ELSE amount > 0 END),
  DROP CONSTRAINT pos_customer_ledger_kind_check,
  ADD CONSTRAINT pos_customer_ledger_kind_check CHECK (kind IN ('OPENING', 'CHARGE', 'COLLECTION')),
  DROP CONSTRAINT pos_customer_ledger_refund_part_unique,
  DROP CONSTRAINT pos_customer_ledger_refund_part,
  DROP COLUMN refund_part_id;
DROP TRIGGER pos_cash_entry_pos5_guard ON pos_cash_entry;
DROP FUNCTION pos_guard_cash_entry_pos5();
DROP INDEX pos_cash_entry_one_rider_debt;
DROP INDEX pos_cash_entry_one_refund;
ALTER TABLE pos_cash_entry
  DROP CONSTRAINT pos_cash_entry_by_kind,
  ADD CONSTRAINT pos_cash_entry_by_kind CHECK ((kind = 'SALE') = (payment_id IS NOT NULL) AND (kind = 'COLLECTION') = (collection_id IS NOT NULL)
    AND (kind IN ('RIDER_CHANGE', 'RIDER_CHANGE_BACK')) = (rider_slip_id IS NOT NULL)
    AND (kind = 'RIDER_CHANGE_BACK') = (rider_settlement_id IS NOT NULL)
    AND CASE kind
    WHEN 'FLOAT' THEN amount >= 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'SALE' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'COLLECTION' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'CASH_IN' THEN amount > 0 AND reason IS NOT NULL AND request_key IS NOT NULL
    WHEN 'CASH_OUT' THEN amount < 0 AND reason IS NOT NULL AND request_key IS NOT NULL
    WHEN 'RIDER_CHANGE' THEN amount < 0 AND reason IS NULL AND request_key IS NULL
    ELSE amount > 0 AND reason IS NULL AND request_key IS NULL END),
  DROP CONSTRAINT pos_cash_entry_kind_check,
  ADD CONSTRAINT pos_cash_entry_kind_check CHECK (kind IN ('FLOAT', 'SALE', 'COLLECTION', 'CASH_IN', 'CASH_OUT', 'RIDER_CHANGE', 'RIDER_CHANGE_BACK')),
  DROP CONSTRAINT pos_cash_entry_rider_debt_payment,
  DROP CONSTRAINT pos_cash_entry_refund_part,
  DROP COLUMN rider_debt_payment_id,
  DROP COLUMN refund_part_id;

CREATE OR REPLACE FUNCTION pos_check_ticket_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  t record;
  ticket uuid;
BEGIN
  IF TG_TABLE_NAME = 'kds_ticket' THEN
    ticket := NEW.id;
  ELSE
    ticket := NEW.ticket_id;
  END IF;
  SELECT * INTO t FROM kds_ticket WHERE id = ticket;
  IF NOT EXISTS (SELECT 1 FROM pos_order_line WHERE ticket_id = t.id) THEN
    RAISE EXCEPTION 'A ticket needs at least one line';
  END IF;
  IF (t.status = 'NEW') <> EXISTS (SELECT 1 FROM pos_order_line WHERE ticket_id = t.id AND status = 'NEW') THEN
    RAISE EXCEPTION 'Ticket % is % but its lines say otherwise', t.id, t.status;
  END IF;
  RETURN NULL;
END $$;
ALTER TABLE kds_ticket DROP CONSTRAINT kds_ticket_ready,
  ADD CONSTRAINT kds_ticket_ready CHECK ((status = 'READY') = (ready_at IS NOT NULL) AND (ready_at IS NULL) = (ready_by IS NULL)),
  DROP CONSTRAINT kds_ticket_status_check,
  ADD CONSTRAINT kds_ticket_status_check CHECK (status IN ('NEW', 'READY'));
ALTER TABLE pos_order_line DROP CONSTRAINT pos_order_line_ready,
  ADD CONSTRAINT pos_order_line_ready CHECK ((status = 'READY') = (ready_at IS NOT NULL) AND (ready_at IS NULL) = (ready_by IS NULL));
CREATE OR REPLACE FUNCTION pos_guard_order_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  item record;
  size_price numeric(14,2);
  parent record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pos_check_batch_open(NEW.order_id, NEW.batch_no);
    IF NEW.ready_seq <> 0 OR NEW.ready_at IS NOT NULL OR NEW.status IS DISTINCT FROM (CASE WHEN NEW.line_kind = 'DEAL' THEN NULL ELSE 'NEW' END) THEN
      RAISE EXCEPTION 'A ticket line starts NEW (a deal line has no kitchen status)';
    END IF;
    SELECT i.kind, i.active, i.available, i.department_id, d.active AS department_active
      INTO item FROM menu_item i LEFT JOIN pos_department d ON d.id = i.department_id WHERE i.id = NEW.menu_item_id;
    IF NOT item.active OR NOT item.available OR (item.kind = 'ITEM' AND NOT item.department_active) THEN
      RAISE EXCEPTION 'A line needs an active, available menu item of an active department';
    END IF;
    IF item.kind <> (CASE WHEN NEW.line_kind = 'DEAL' THEN 'DEAL' ELSE 'ITEM' END) THEN
      RAISE EXCEPTION 'A % line needs a menu item of kind %', NEW.line_kind, CASE WHEN NEW.line_kind = 'DEAL' THEN 'DEAL' ELSE 'ITEM' END;
    END IF;
    SELECT price INTO size_price FROM menu_item_size WHERE id = NEW.menu_item_size_id AND menu_item_id = NEW.menu_item_id AND active;
    IF size_price IS NULL THEN
      RAISE EXCEPTION 'A line needs an active size of its menu item';
    END IF;
    IF NEW.line_kind <> 'DEAL' AND NEW.department_id IS DISTINCT FROM item.department_id THEN
      RAISE EXCEPTION 'A line goes to its menu item''s department';
    END IF;
    IF NEW.line_kind <> 'DEAL_PART' AND NEW.unit_price <> size_price THEN
      RAISE EXCEPTION 'A line is sold at its size''s menu price';
    END IF;
    IF NEW.line_kind = 'DEAL_PART' THEN
      SELECT p.menu_item_id, p.batch_no INTO parent FROM pos_order_line p WHERE p.id = NEW.parent_line_id;
      IF parent.batch_no IS DISTINCT FROM NEW.batch_no OR NOT EXISTS (
        SELECT 1 FROM menu_deal_part dp JOIN menu_deal_part_option o ON o.deal_part_id = dp.id AND o.active
        WHERE dp.id = NEW.deal_part_id AND dp.active AND dp.deal_item_id = parent.menu_item_id
          AND o.menu_item_size_id = NEW.menu_item_size_id) THEN
        RAISE EXCEPTION 'A deal part line is an active option of an active part of its deal, in the deal line''s batch';
      END IF;
    END IF;
    NEW.created_at := clock_timestamp();
    NEW.updated_at := NEW.created_at;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'ready_seq', 'ready_at', 'ready_by', 'updated_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'ready_seq', 'ready_at', 'ready_by', 'updated_at']) THEN
    RAISE EXCEPTION 'An order line keeps what was sold; only its kitchen status changes';
  END IF;
  IF OLD.line_kind = 'DEAL' THEN
    RAISE EXCEPTION 'A deal line has no kitchen status';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_order WHERE id = NEW.order_id AND kitchen_status = 'DONE') THEN
    RAISE EXCEPTION 'A line of a Done order cannot change';
  END IF;
  IF OLD.status = 'NEW' AND NEW.status = 'READY' THEN
    IF NEW.ready_seq <> OLD.ready_seq + 1 THEN
      RAISE EXCEPTION 'Each Ready raises ready_seq by one';
    END IF;
  ELSIF OLD.status = 'READY' AND NEW.status = 'NEW' THEN
    IF NEW.ready_seq <> OLD.ready_seq THEN
      RAISE EXCEPTION 'Taking a Ready back keeps ready_seq';
    END IF;
  ELSE
    RAISE EXCEPTION 'An order line cannot go from % to %', OLD.status, NEW.status;
  END IF;
  PERFORM pos_check_station_department(NEW.ready_by, OLD.ready_by, NEW.department_id);
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;

ALTER TABLE pos_bill
  DROP CONSTRAINT pos_bill_total,
  DROP CONSTRAINT pos_bill_tax,
  DROP CONSTRAINT pos_bill_net,
  ADD CONSTRAINT pos_bill_tax CHECK (tax_amount = pos_bill_tax(subtotal + delivery_charge - discount_total, tax_mode, tax_rate)),
  ADD CONSTRAINT pos_bill_total CHECK (total = subtotal + delivery_charge - discount_total
    + CASE WHEN tax_mode = 'EXCLUSIVE' THEN tax_amount ELSE 0 END),
  DROP CONSTRAINT pos_bill_discount_total_check,
  ADD CONSTRAINT pos_bill_discount_total_check CHECK (discount_total = 0),
  DROP COLUMN cancelled_total;

DROP TABLE pos_action_request;
DROP TABLE pos_unpaid_print;
DROP FUNCTION pos_guard_unpaid_print();
DROP TABLE pos_rider_debt_payment;
DROP FUNCTION pos_check_rider_debt_payment_state();
DROP FUNCTION pos_guard_rider_debt_payment();
DROP FUNCTION pos_rider_debt(uuid);
DROP TABLE pos_spare_use;
DROP TABLE pos_spare;
DROP FUNCTION pos_check_spare_state();
DROP FUNCTION pos_guard_spare_use();
DROP FUNCTION pos_guard_spare();
DROP TABLE pos_rider_writeoff_line;
DROP TABLE pos_rider_writeoff;
DROP FUNCTION pos_check_rider_writeoff_state();
DROP FUNCTION pos_guard_rider_writeoff_line();
DROP FUNCTION pos_guard_rider_writeoff();
DROP TABLE pos_cancellation_line;
DROP TABLE pos_cancellation;
DROP TABLE pos_discount;
DROP TABLE pos_refund_part;
DROP TABLE pos_refund;
DROP TABLE pos_approval_request;
DROP FUNCTION pos_check_approval_request_state();
DROP FUNCTION pos_check_refund_state();
DROP FUNCTION pos_check_cancellation_state();
DROP FUNCTION pos_guard_refund_part();
DROP FUNCTION pos_guard_refund();
DROP FUNCTION pos_guard_cancellation_line();
DROP FUNCTION pos_guard_cancellation();
DROP FUNCTION pos_guard_discount();
DROP FUNCTION pos_cancellation_matches(uuid, jsonb);
DROP FUNCTION pos_check_approval_link(uuid, uuid, text[], uuid, uuid, numeric);
DROP FUNCTION pos_check_money_actor(uuid);
DROP FUNCTION pos_guard_approval_request();
DROP FUNCTION pos_order_fingerprint(uuid, boolean);
DROP FUNCTION pos_refund_tax(numeric, numeric, numeric, numeric, numeric);
DROP FUNCTION pos_order_discount_total(uuid);
DROP FUNCTION pos_order_cancelled_total(uuid);
DROP FUNCTION pos_line_cancelled_quantity(uuid);
DROP FUNCTION pos_discount_amount(numeric, text, numeric);
