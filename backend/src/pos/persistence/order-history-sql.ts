import type { PoolClient } from 'pg';
import { ORDER_HISTORY_KINDS, type OrderHistoryRow } from '../domain/order-history.js';
import { labelled } from './order-sql.js';
import { ts } from './sql-time.js';

type Db = Pick<PoolClient, 'query'>;

/**
 * Mahir parity 2.4, Item history (docs/requirements/mahir-parity/2.2-2.8-order-lists.md, "Action: Item History"): one
 * time-ordered list of what happened to an order, read from the records that already exist and the runtime role may
 * read (the order and its lines, the Add-items requests, kitchen tickets, discounts, cancellations with their spares, approval and credit requests, the bill and its parts,
 * refunds, unpaid-bill prints, delivery-charge changes, the rider hand-over / Delivered / receipt /
 * write-off). Read only. `guard` names what the service may have to hide (domain/order-history.ts); `hidden` is
 * the part that goes only to a caller allowed to see it. The audit tables (pos_order_audit, kds_ticket_audit,
 * pos_money_audit) are insert-only for the runtime role and are not read: a ticket's Ready shows its current Ready
 * time (a take-back is not listed) and bill reprints are a count on PAID (reprint_count), not timed events. `$1` is an order already checked to be of the caller's branch.
 */
const u = (alias: string) => `(SELECT display_name FROM app_user WHERE id = ${alias})`;
const BATCH_LINES = (batch: string) => `COALESCE((SELECT jsonb_agg(jsonb_build_object('item_name', l.item_name, 'size_name', l.size_name,
  'part_label', l.part_label, 'kind', l.line_kind, 'quantity', l.quantity, 'line_total', l.line_total::text, 'department_name', d.name) ORDER BY l.line_no)
  FROM pos_order_line l LEFT JOIN pos_department d ON d.id = l.department_id WHERE l.order_id = $1 AND l.batch_no = ${batch}), '[]'::jsonb)`;
const lineNames = (ids: string) => `COALESCE((SELECT jsonb_agg(jsonb_build_object('item_name', l.item_name, 'size_name', l.size_name,
  'quantity', l.quantity) ORDER BY l.line_no) FROM pos_order_line l WHERE l.id = ANY(${ids})), '[]'::jsonb)`;

const EVENTS = `
SELECT o.created_at AS at, 'ORDER_CREATED' AS kind, ${u('o.taken_by')} AS by_name, pc.name AS counter_name, NULL::text AS department_name,
       jsonb_build_object('batch_no', 1, 'lines', ${BATCH_LINES('1')}) AS details, NULL::jsonb AS hidden, NULL::text AS guard
FROM pos_order o JOIN pos_counter pc ON pc.id = o.pos_counter_id WHERE o.id = $1
UNION ALL
SELECT COALESCE(r.created_at, bn.first_at), 'LINES_ADDED', ${u('r.actor_id')}, NULL, NULL,
       jsonb_build_object('batch_no', bn.batch_no, 'lines', ${BATCH_LINES('bn.batch_no')}), NULL, NULL
FROM (SELECT l.batch_no, min(l.created_at) AS first_at FROM pos_order_line l WHERE l.order_id = $1 AND l.batch_no > 1 GROUP BY l.batch_no) bn
LEFT JOIN pos_order_request r ON r.order_id = $1 AND r.batch_no = bn.batch_no
UNION ALL
SELECT t.ready_at, 'TICKET_READY', ${u('t.ready_by')}, NULL, d.name,
       jsonb_build_object('ticket_id', t.id, 'batch_no', t.batch_no, 'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object('item_name', l.item_name,
         'size_name', l.size_name, 'quantity', l.quantity) ORDER BY l.line_no) FROM pos_order_line l WHERE l.ticket_id = t.id), '[]'::jsonb)), NULL, NULL
FROM kds_ticket t JOIN pos_department d ON d.id = t.department_id WHERE t.order_id = $1 AND t.ready_at IS NOT NULL
UNION ALL
SELECT o.done_at, 'ORDER_DONE', ${u('o.done_by')}, NULL, NULL, '{}'::jsonb, NULL, NULL FROM pos_order o WHERE o.id = $1 AND o.done_at IS NOT NULL
UNION ALL
SELECT cl.seen_at, 'CANCEL_SEEN', ${u('cl.seen_by')}, NULL, d.name, jsonb_build_object('ticket_id', cl.ticket_id, 'line', ${lineNames('ARRAY[cl.line_id]')} -> 0),
       NULL, NULL
FROM pos_cancellation c JOIN pos_cancellation_line cl ON cl.cancellation_id = c.id LEFT JOIN kds_ticket t ON t.id = cl.ticket_id
LEFT JOIN pos_department d ON d.id = t.department_id WHERE c.order_id = $1 AND cl.seen_at IS NOT NULL
UNION ALL
SELECT su.created_at, 'SPARE_USED', ${u('su.used_by')}, NULL, d.name, jsonb_build_object('quantity', su.quantity, 'line', ${lineNames('ARRAY[su.line_id]')} -> 0),
       NULL, NULL
FROM pos_spare_use su JOIN pos_order_line l ON l.id = su.line_id LEFT JOIN pos_department d ON d.id = l.department_id WHERE l.order_id = $1
UNION ALL
SELECT x.created_at, 'DISCOUNT_APPLIED', ${u('x.requested_by')}, NULL, NULL,
       jsonb_build_object('discount_kind', x.discount_kind, 'value', x.value::text, 'amount', x.amount::text, 'reason', x.reason,
         'approved_by_name', ${u('x.approved_by')}, 'line', ${lineNames('ARRAY[x.line_id]')} -> 0), NULL, NULL
FROM pos_discount x WHERE x.order_id = $1
UNION ALL
SELECT x.removed_at, 'DISCOUNT_REMOVED', ${u('x.removed_by')}, NULL, NULL,
       jsonb_build_object('amount', x.amount::text, 'reason', x.remove_reason), NULL, NULL
FROM pos_discount x WHERE x.order_id = $1 AND x.removed_at IS NOT NULL
UNION ALL
SELECT c.created_at, 'CANCELLED', ${u('c.requested_by')}, NULL, NULL,
       jsonb_build_object('scope', c.scope, 'reason', c.reason, 'amount', c.amount::text, 'approved_by_name', ${u('c.approved_by')},
         'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object('item_name', l.item_name, 'size_name', l.size_name, 'quantity', cl.quantity,
             'amount', cl.amount::text, 'stage', cl.stage, 'spare_state', COALESCE(s.status, 'NONE')) ORDER BY l.line_no)
           FROM pos_cancellation_line cl JOIN pos_order_line l ON l.id = cl.line_id LEFT JOIN pos_spare s ON s.cancellation_line_id = cl.id
           WHERE cl.cancellation_id = c.id), '[]'::jsonb)), NULL, NULL
FROM pos_cancellation c WHERE c.order_id = $1
UNION ALL
SELECT r.created_at, 'APPROVAL_REQUESTED', ${u('r.requested_by')}, NULL, NULL,
       jsonb_build_object('request_number', r.request_number, 'approval_kind', r.kind),
       jsonb_build_object('amount', r.amount::text, 'reason', r.reason), 'APPROVAL:' || r.kind || ':' || r.requested_by
FROM pos_approval_request r WHERE r.order_id = $1
UNION ALL
SELECT r.decided_at, 'APPROVAL_DECIDED', ${u('r.decided_by')}, NULL, NULL,
       jsonb_build_object('request_number', r.request_number, 'approval_kind', r.kind, 'status', r.status),
       jsonb_build_object('note', r.decision_note), 'APPROVAL:' || r.kind || ':' || r.requested_by
FROM pos_approval_request r WHERE r.order_id = $1 AND r.decided_at IS NOT NULL
UNION ALL
SELECT r.created_at, 'CREDIT_REQUESTED', ${u('r.requested_by')}, NULL, NULL,
       jsonb_build_object('request_number', r.request_number),
       jsonb_build_object('customer_name', cu.name, 'credit_amount', r.credit_amount::text, 'credit_limit', r.credit_limit::text), 'CREDIT'
FROM pos_credit_request r JOIN pos_customer cu ON cu.id = r.customer_id WHERE r.order_id = $1
UNION ALL
SELECT r.decided_at, 'CREDIT_DECIDED', ${u('r.decided_by')}, NULL, NULL,
       jsonb_build_object('request_number', r.request_number, 'status', r.status), jsonb_build_object('note', r.decision_note), 'CREDIT'
FROM pos_credit_request r WHERE r.order_id = $1 AND r.decided_at IS NOT NULL
UNION ALL
SELECT b.paid_at, 'PAID', ${u('b.paid_by')}, pc.name, NULL,
       jsonb_build_object('bill_id', b.id, 'bill_number', b.bill_number, 'bill_mark', b.bill_mark, 'total', b.total::text, 'by_rider_receipt', b.rider_settlement_id IS NOT NULL, 'reprint_count', b.reprint_count,
         'parts', COALESCE((SELECT jsonb_agg(jsonb_build_object('method_name', p.method_name, 'method_kind', p.method_kind, 'amount', p.amount::text)
             ORDER BY p.part_no) FROM pos_payment p WHERE p.bill_id = b.id), '[]'::jsonb)),
       jsonb_build_object('credit_customers', COALESCE((SELECT jsonb_agg(cu.name ORDER BY p.part_no) FROM pos_payment p JOIN pos_customer cu ON cu.id = p.customer_id
                                                       WHERE p.bill_id = b.id), '[]'::jsonb)), 'CREDIT'
FROM pos_bill b LEFT JOIN pos_counter pc ON pc.id = b.pos_counter_id WHERE b.order_id = $1
UNION ALL
SELECT f.created_at, 'REFUNDED', ${u('f.refunded_by')}, NULL, NULL,
       jsonb_build_object('refund_number', f.refund_number, 'amount', f.amount::text, 'reason', f.reason, 'approved_by_name', ${u('f.approved_by')},
         'parts', COALESCE((SELECT jsonb_agg(jsonb_build_object('method_name', rp.method_name, 'payout_kind', rp.payout_kind, 'amount', rp.amount::text)
             ORDER BY rp.part_no) FROM pos_refund_part rp WHERE rp.refund_id = f.id), '[]'::jsonb)), NULL, NULL
FROM pos_refund f WHERE f.order_id = $1
UNION ALL
SELECT q.printed_at, 'UNPAID_BILL_PRINTED', ${u('q.printed_by')}, NULL, NULL, jsonb_build_object('printed_total', q.printed_total::text), NULL, NULL
FROM pos_unpaid_print q WHERE q.order_id = $1
UNION ALL
SELECT g.changed_at, 'DELIVERY_CHARGE_CHANGED', ${u('g.changed_by')}, NULL, NULL,
       jsonb_build_object('old_charge', g.old_charge::text, 'new_charge', g.new_charge::text, 'reason', g.reason), NULL, NULL
FROM pos_delivery_charge_change g WHERE g.order_id = $1
UNION ALL
SELECT sl.handed_at, 'RIDER_HANDOVER', ${u('sl.handed_by')}, sc.name, NULL, jsonb_build_object('slip_number', sl.slip_number, 'due_at', ${ts('h.due_at')}),
       jsonb_build_object('rider_name', rd.name, 'paid_before', h.paid_before, 'amount_due', h.amount_due::text), 'RIDER'
FROM pos_rider_handover h JOIN pos_rider_slip sl ON sl.id = h.slip_id JOIN pos_rider rd ON rd.id = h.rider_id
LEFT JOIN pos_shift sh ON sh.id = sl.shift_id LEFT JOIN pos_counter sc ON sc.id = sh.pos_counter_id WHERE h.order_id = $1
UNION ALL
SELECT h.delivered_at, 'RIDER_DELIVERED', ${u('h.delivered_by')}, NULL, NULL, '{}'::jsonb, jsonb_build_object('rider_name', rd.name), 'RIDER'
FROM pos_rider_handover h JOIN pos_rider rd ON rd.id = h.rider_id WHERE h.order_id = $1 AND h.delivered_at IS NOT NULL
UNION ALL
SELECT h.returned_at, 'RIDER_RETURNED', ${u('h.returned_by')}, NULL, NULL, '{}'::jsonb, jsonb_build_object('rider_name', rd.name), 'RIDER'
FROM pos_rider_handover h JOIN pos_rider rd ON rd.id = h.rider_id WHERE h.order_id = $1 AND h.returned_at IS NOT NULL
UNION ALL
SELECT h.settled_at, 'RIDER_RECEIVED', ${u('t.received_by')}, tc.name, NULL, jsonb_build_object('receipt_number', t.receipt_number),
       jsonb_build_object('rider_name', rd.name, 'amount', COALESCE(b.total, h.amount_due)::text), 'RIDER'
FROM pos_rider_handover h JOIN pos_rider rd ON rd.id = h.rider_id JOIN pos_rider_settlement t ON t.id = h.settlement_id
LEFT JOIN pos_bill b ON b.order_id = h.order_id AND b.rider_settlement_id = t.id
LEFT JOIN pos_shift tsh ON tsh.id = t.shift_id LEFT JOIN pos_counter tc ON tc.id = tsh.pos_counter_id WHERE h.order_id = $1
UNION ALL
SELECT h.closed_at, CASE h.status WHEN 'WRITTEN_OFF' THEN 'RIDER_WRITTEN_OFF' ELSE 'RIDER_HANDOVER_CANCELLED' END,
       ${u('COALESCE(w.written_by, cn.requested_by)')}, NULL, NULL, jsonb_build_object('writeoff_number', w.writeoff_number),
       jsonb_build_object('rider_name', rd.name, 'amount', h.amount_due::text, 'reason', COALESCE(w.reason, cn.reason)), 'RIDER'
FROM pos_rider_handover h JOIN pos_rider rd ON rd.id = h.rider_id LEFT JOIN pos_rider_writeoff w ON w.id = h.writeoff_id
LEFT JOIN pos_cancellation cn ON cn.id = h.cancellation_id
WHERE h.order_id = $1 AND h.status IN ('CANCELLED', 'WRITTEN_OFF')
UNION ALL
SELECT d.marked_at, 'DUE_MARKED', ${u('d.marked_by')}, NULL, NULL, jsonb_build_object('amount', d.amount_due::text),
       jsonb_build_object('customer_name', d.customer_name), 'CREDIT'
FROM pos_order_due d WHERE d.order_id = $1
UNION ALL
SELECT d.removed_at, 'DUE_REMOVED', ${u('d.removed_by')}, NULL, NULL, '{}'::jsonb, NULL, NULL
FROM pos_order_due d WHERE d.order_id = $1 AND d.removed_at IS NOT NULL`;

export async function readOrderHistory(db: Db, branchId: string, orderId: string): Promise<{ order_number: number; events: OrderHistoryRow[] } | null> {
  const order = (await db.query<{ order_number: string }>({
    name: 'mahir24-history-order', text: 'SELECT order_number::text AS order_number FROM pos_order WHERE id = $1 AND branch_id = $2', values: [orderId, branchId],
  })).rows[0];
  if (!order) return null;
  const events = (await db.query<OrderHistoryRow>({
    name: 'mahir24-history-events',
    text: `SELECT ${ts('e.at')} AS at, e.kind, e.by_name, e.counter_name, e.department_name, e.details, e.hidden, e.guard
           FROM (${EVENTS}) e ORDER BY e.at, array_position($2::text[], e.kind), e.details::text`,
    values: [orderId, ORDER_HISTORY_KINDS],
  })).rows;
  const shown = events.map(event => (event.kind === 'PAID' ? { ...event, details: labelled(event.details as { bill_mark: string | null; bill_number: number })! } : event));
  return { order_number: Number(order.order_number), events: shown };
}
