/**
 * Mahir parity 2.4, Item history (GET /api/pos/orders/:id/history, pos.order.view): the answer shapes and the view
 * rule. Read only. The kinds in the order used when two events carry the same time.
 */
export const ORDER_HISTORY_KINDS = [
  'ORDER_CREATED', 'LINES_ADDED', 'DISCOUNT_APPLIED', 'DISCOUNT_REMOVED', 'APPROVAL_REQUESTED', 'APPROVAL_DECIDED', 'CANCELLED', 'CANCEL_SEEN',
  'SPARE_USED', 'TICKET_READY', 'ORDER_DONE', 'DELIVERY_CHARGE_CHANGED', 'UNPAID_BILL_PRINTED', 'CREDIT_REQUESTED', 'CREDIT_DECIDED', 'PAID',
  'RIDER_HANDOVER', 'RIDER_DELIVERED', 'RIDER_RETURNED', 'RIDER_RECEIVED', 'RIDER_WRITTEN_OFF', 'RIDER_HANDOVER_CANCELLED', 'DUE_MARKED', 'DUE_REMOVED', 'REFUNDED',
] as const;
export type OrderHistoryKind = typeof ORDER_HISTORY_KINDS[number];

/**
 * One event. `by_name`: who did it (the requester for a cancellation / discount; `details.approved_by_name` the
 * approver); `counter_name`: the counter where known (order created, bill paid, rider hand-over / receipt);
 * `department_name`: the kitchen department of a ticket event. `details` by kind (money as decimal strings):
 * - ORDER_CREATED / LINES_ADDED: batch_no, lines[{ item_name, size_name, part_label, kind, quantity, line_total, department_name }]
 *   (LINES_ADDED: by the Add-items request's user; null when the batch has none, e.g. lines sent with Pay & Send)
 * - TICKET_READY: ticket_id, batch_no, lines[{ item_name, size_name, quantity }] (the ticket's current Ready time and who; a take-back is not kept)
 * - CANCEL_SEEN: ticket_id, line{ item_name, size_name, quantity }; SPARE_USED: quantity, line{ … } (a kept spare served this line)
 * - ORDER_DONE: {}
 * - DISCOUNT_APPLIED: discount_kind, value, amount, reason, approved_by_name, line (null: whole order); DISCOUNT_REMOVED: amount, reason
 * - CANCELLED: scope, reason, amount, approved_by_name, lines[{ item_name, size_name, quantity, amount, stage, spare_state }]
 * - APPROVAL_REQUESTED: request_number, approval_kind (+ amount, reason); APPROVAL_DECIDED: request_number, approval_kind, status (+ note)
 * - CREDIT_REQUESTED: request_number (+ customer_name, credit_amount, credit_limit); CREDIT_DECIDED: request_number, status (+ note)
 * - PAID: bill_id, bill_number, bill_label, total, by_rider_receipt, reprint_count, parts[{ method_name, method_kind, amount }] (+ credit_customers)
 * - REFUNDED: refund_number, amount, reason, approved_by_name, parts[{ method_name, payout_kind, amount }]
 * - UNPAID_BILL_PRINTED: printed_total; DELIVERY_CHARGE_CHANGED: old_charge, new_charge, reason
 * - RIDER_HANDOVER: slip_number, due_at (+ rider_name, paid_before, amount_due); RIDER_DELIVERED: (+ rider_name);
 *   RIDER_RETURNED: rider_name, the whole event only with pos.rider.view;
 *   RIDER_RECEIVED: receipt_number (+ rider_name, amount); RIDER_WRITTEN_OFF / RIDER_HANDOVER_CANCELLED: writeoff_number (+ rider_name, amount, reason)
 * - DUE_MARKED: amount (+ customer_name); DUE_REMOVED: {}
 * "(+ …)" is shown only as the existing reads do: rider details with pos.rider.view, credit details with
 * customer.view, an approval's amount / reason / note to its requester or a holder of the kind's approve code.
 */
export interface OrderHistoryEvent {
  at: string; kind: OrderHistoryKind; by_name: string | null; counter_name: string | null; department_name: string | null;
  details: Record<string, unknown>;
}
export interface OrderHistory { order_id: string; order_number: number; events: OrderHistoryEvent[]; server_time: string }

/** A row of the history SQL: `hidden` joins `details` only when the caller passes `guard` (RIDER, CREDIT, APPROVAL:<kind>:<requester id>). */
export interface OrderHistoryRow extends OrderHistoryEvent { hidden: Record<string, unknown> | null; guard: string | null }

export interface HistoryViewer { seesRiders: boolean; seesCredit: boolean; userId: string; can: (code: string) => boolean }

export function viewHistoryEvent(row: OrderHistoryRow, viewer: HistoryViewer): OrderHistoryEvent {
  const { hidden, guard, ...event } = row;
  let allowed = guard === null;
  if (guard === 'RIDER') allowed = viewer.seesRiders;
  else if (guard === 'CREDIT') allowed = viewer.seesCredit;
  else if (guard?.startsWith('APPROVAL:')) {
    const [, kind = '', requester = ''] = guard.split(':');
    allowed = requester === viewer.userId || viewer.can(`pos.${kind.toLowerCase()}.approve`);
  }
  return allowed && hidden ? { ...event, details: { ...event.details, ...hidden } } : event;
}
