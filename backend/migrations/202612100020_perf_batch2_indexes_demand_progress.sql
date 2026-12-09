-- Up Migration
-- ADR-0021 (speed first), performance audit 2026-12 batch 2 (A5, A6, A7, S2
-- watch item 3.6). Additive: indexes for the paged transfers, receipts and
-- demands lists, and the demand progress view rewritten to read only the
-- lines asked for. Same columns, same values; no table, row or grant change.
-- Run with the API stopped (a plain CREATE INDEX blocks writes to its table
-- while it is built; well under a second at a year of data).

-- Transfers list (A6): newest first, all or one status tab.
CREATE INDEX stock_transfer_list_idx ON stock_transfer (created_at DESC, id DESC);
CREATE INDEX stock_transfer_status_list_idx ON stock_transfer (status, created_at DESC, id DESC);
-- Receipts list (A5): newest receipt date first.
CREATE INDEX goods_receipt_list_idx ON goods_receipt (receipt_date DESC, created_at DESC, id DESC);
-- Demands list (A7): newest first.
CREATE INDEX stock_requisition_list_idx ON stock_requisition (created_at DESC, id DESC);

-- Demand progress (S2): the "sent" and "closed" sums were grouped over every
-- demand-linked transfer line and closure on each read, so the cost grew with
-- all demands ever sent. Now each line sums only its own rows through the
-- existing indexes stock_transfer_line_requisition_line_idx and
-- stock_requisition_line_closure_line_idx (LATERAL). Result unchanged.
CREATE OR REPLACE VIEW stock_requisition_line_progress AS
SELECT x.line_id, x.stock_requisition_id, x.item_id, x.requested_quantity, x.approval_needed, x.approval_state,
  x.allowed_quantity, x.sent_quantity, x.closed_quantity,
  x.closed_quantity > 0 AND o.open_quantity = 0 AS closed,
  CASE WHEN x.approval_state IN ('WAITING', 'REJECTED') THEN 0
       ELSE GREATEST(x.allowed_quantity - x.sent_quantity - x.closed_quantity, 0) END AS can_send_quantity,
  o.open_quantity
FROM (
  SELECT l.id AS line_id, l.stock_requisition_id, l.item_id, l.requested_quantity,
    (l.needs_approval OR im.needs_kitchen_approval) AS approval_needed,
    CASE WHEN d.decision = 'APPROVE' THEN 'APPROVED' WHEN d.decision = 'REJECT' THEN 'REJECTED'
         WHEN l.needs_approval OR im.needs_kitchen_approval THEN 'WAITING' ELSE 'NOT_NEEDED' END AS approval_state,
    CASE WHEN d.decision = 'APPROVE' THEN d.approved_quantity WHEN d.decision = 'REJECT' THEN 0
         WHEN l.needs_approval OR im.needs_kitchen_approval THEN 0 ELSE l.requested_quantity END AS allowed_quantity,
    COALESCE(s.sent, 0) AS sent_quantity,
    COALESCE(c.closed, 0) AS closed_quantity
  FROM stock_requisition_line l
  JOIN item_master im ON im.id = l.item_id
  LEFT JOIN stock_requisition_decision d ON d.stock_requisition_line_id = l.id
  LEFT JOIN LATERAL (SELECT sum(cl.closed_quantity) AS closed
             FROM stock_requisition_line_closure cl WHERE cl.stock_requisition_line_id = l.id) c ON true
  LEFT JOIN LATERAL (SELECT sum(tl.sent_quantity) AS sent
             FROM stock_transfer_line tl JOIN stock_transfer t ON t.id = tl.stock_transfer_id
             WHERE tl.stock_requisition_line_id = l.id AND t.status <> 'CANCELLED') s ON true
) x
CROSS JOIN LATERAL (SELECT CASE
  WHEN x.approval_state = 'REJECTED' THEN 0
  WHEN x.approval_state = 'WAITING' THEN GREATEST(x.requested_quantity - x.sent_quantity - x.closed_quantity, 0)
  ELSE GREATEST(x.allowed_quantity - x.sent_quantity - x.closed_quantity, 0) END AS open_quantity) o;

-- Down Migration
-- The view exactly as migration 202612090050 created it.
CREATE OR REPLACE VIEW stock_requisition_line_progress AS
SELECT x.line_id, x.stock_requisition_id, x.item_id, x.requested_quantity, x.approval_needed, x.approval_state,
  x.allowed_quantity, x.sent_quantity, x.closed_quantity,
  x.closed_quantity > 0 AND o.open_quantity = 0 AS closed,
  CASE WHEN x.approval_state IN ('WAITING', 'REJECTED') THEN 0
       ELSE GREATEST(x.allowed_quantity - x.sent_quantity - x.closed_quantity, 0) END AS can_send_quantity,
  o.open_quantity
FROM (
  SELECT l.id AS line_id, l.stock_requisition_id, l.item_id, l.requested_quantity,
    (l.needs_approval OR im.needs_kitchen_approval) AS approval_needed,
    CASE WHEN d.decision = 'APPROVE' THEN 'APPROVED' WHEN d.decision = 'REJECT' THEN 'REJECTED'
         WHEN l.needs_approval OR im.needs_kitchen_approval THEN 'WAITING' ELSE 'NOT_NEEDED' END AS approval_state,
    CASE WHEN d.decision = 'APPROVE' THEN d.approved_quantity WHEN d.decision = 'REJECT' THEN 0
         WHEN l.needs_approval OR im.needs_kitchen_approval THEN 0 ELSE l.requested_quantity END AS allowed_quantity,
    COALESCE(s.sent, 0) AS sent_quantity,
    COALESCE(c.closed, 0) AS closed_quantity
  FROM stock_requisition_line l
  JOIN item_master im ON im.id = l.item_id
  LEFT JOIN stock_requisition_decision d ON d.stock_requisition_line_id = l.id
  LEFT JOIN (SELECT stock_requisition_line_id, sum(closed_quantity) AS closed
             FROM stock_requisition_line_closure GROUP BY stock_requisition_line_id) c ON c.stock_requisition_line_id = l.id
  LEFT JOIN (SELECT tl.stock_requisition_line_id, sum(tl.sent_quantity) AS sent
             FROM stock_transfer_line tl JOIN stock_transfer t ON t.id = tl.stock_transfer_id
             WHERE t.status <> 'CANCELLED' AND tl.stock_requisition_line_id IS NOT NULL
             GROUP BY tl.stock_requisition_line_id) s ON s.stock_requisition_line_id = l.id
) x
CROSS JOIN LATERAL (SELECT CASE
  WHEN x.approval_state = 'REJECTED' THEN 0
  WHEN x.approval_state = 'WAITING' THEN GREATEST(x.requested_quantity - x.sent_quantity - x.closed_quantity, 0)
  ELSE GREATEST(x.allowed_quantity - x.sent_quantity - x.closed_quantity, 0) END AS open_quantity) o;

DROP INDEX stock_requisition_list_idx;
DROP INDEX goods_receipt_list_idx;
DROP INDEX stock_transfer_status_list_idx;
DROP INDEX stock_transfer_list_idx;
