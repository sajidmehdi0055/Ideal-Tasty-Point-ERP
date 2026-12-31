/**
 * What a phone's lock screen shows (owner NQ-4: short): document number,
 * place and number of items, never item names, quantities or balances.
 * The details appear after one tap, behind the login (design 3.2).
 */
export interface PushNotificationRow {
  id: string;
  event_type: string;
  kind: 'ACTION' | 'INFO';
  link: string;
  actions: string[];
  change_seq: string;
  payload: Record<string, unknown>;
}

const n = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const s = (value: unknown) => (typeof value === 'string' ? value : '');
const items = (count: number) => `${count} item${count === 1 ? '' : 's'}`;

export function lockScreenText(row: PushNotificationRow): { title: string; body: string } {
  const p = row.payload;
  switch (row.event_type) {
    case 'requisition.approval_needed':
      return { title: 'Approval needed', body: `${s(p.requisition_number)} ${s(p.kitchen_name)}: ${items(n(p.waiting_count))} ${n(p.waiting_count) === 1 ? 'needs' : 'need'} approval` };
    case 'requisition.ready_to_send':
      return { title: 'Ready to send', body: `${s(p.requisition_number)} ${s(p.kitchen_name)}: ${items(n(p.lines_ready))} can be sent` };
    case 'stock.went_negative':
      return { title: 'Below zero', body: `An item at ${s(p.location_name)} went below zero (${s(p.document_number)})` };
    case 'stock.below_alert':
      // Mahir 4.1 (5.6): no item name or quantity on a lock screen (NQ-4).
      // Mahir 6.9 (4a): the kitchen is named, the item is not.
      return { title: 'Stock low', body: s(p.kitchen_name) ? `An item at ${s(p.kitchen_name)} is below its alert level` : 'An item is below its alert level' };
    case 'transfer.excess_received':
      return { title: 'More received than sent', body: `${s(p.transfer_number)} ${s(p.from_name)} to ${s(p.to_name)}: ${items(n(p.excess_line_count))}` };
    case 'transfer.arrived':
      return { title: 'Transfer arriving', body: `${s(p.transfer_number)} from ${s(p.from_name)}: ${items(n(p.line_count))}` };
    case 'count.submitted':
      return { title: 'Count to review', body: `${s(p.count_number)} ${s(p.location_name)}: ${items(n(p.line_count))}` };
    case 'pos.credit_approval_needed':
      // POS-3 9.2: no customer name, no amount on a lock screen.
      return { title: 'Credit approval needed', body: `CR-${n(p.request_number)} at ${s(p.counter_name)}` };
    case 'pos.rider_overdue':
      // POS-4 9.3: no amount, no customer.
      return { title: 'Rider late', body: `${s(p.rider_name)} · order #${n(p.order_number)}` };
    case 'recipe.change_approval_needed':
      // RCP-1 10 (RP-16): item and size only; no names, no quantities, no note.
      return { title: 'Recipe change waiting', body: `${s(p.item_name)} · ${s(p.size_name)}` };
    case 'wastage.approval_needed':
      // Mahir 5.5: number and place only (NQ-4); no item, no quantity; the push only opens the app (no token).
      return { title: 'Wastage to approve', body: `${s(p.wastage_number)} at ${s(p.location_name)}` };
    case 'stock.adjustment_approval_needed':
      // Mahir 4.6: number and place only (NQ-4); no item, no quantity; the push only opens the app (no token).
      return { title: 'Stock adjustment to approve', body: `${s(p.adjustment_number)} at ${s(p.location_name)}` };
    case 'supplier.payment_approval_needed':
      // Mahir 4.4 (contract 5): the number only; no amount, no supplier (NQ-4); the push only opens the app (no token).
      return { title: p.kind === 'REVERSAL' ? 'Payment reversal to approve' : 'Supplier payment to approve', body: s(p.payment_number) };
    // POS-5 (pos-5-contract.md 11): no amount, no reason; the push only opens the app (no token).
    case 'pos.discount_approval_needed':
      return { title: 'Discount approval needed', body: `AR-${n(p.request_number)} at ${s(p.counter_name)}` };
    case 'pos.cancel_approval_needed':
      return { title: 'Cancel approval needed', body: `AR-${n(p.request_number)} at ${s(p.counter_name)}` };
    case 'pos.refund_approval_needed':
      return { title: 'Refund approval needed', body: `AR-${n(p.request_number)} at ${s(p.counter_name)}` };
    case 'pos.blacklist_approval_needed':
      // Mahir 1.11 Amendment 1 (contract 13.4): no customer name, no reason on a lock screen.
      return { title: 'Blacklist approval waiting', body: `AR-${n(p.request_number)}` };
    case 'pos.refund_cash_payout':
      return { title: 'Card/JazzCash refunded in cash', body: `REFUND ${n(p.refund_number)}${s(p.counter_name) ? ` at ${s(p.counter_name)}` : ''}` };
    case 'pos.rider_written_off':
      return { title: 'Rider written off', body: `${s(p.rider_name)} · W-${n(p.writeoff_number)}` };
    case 'pos.day_closed':
      return { title: 'Day closed', body: `${s(p.business_date)} by ${s(p.closed_by_name)}` };
    case 'staff.left_login_open':
      // Mahir 11.5: the name only, as for a rider; no phone, no login name.
      return { title: 'Login band karein', body: `${s(p.name)} chhor gaya` };
    default:
      return { title: 'New notification', body: 'Open the ERP to see it' };
  }
}

/** The notification id in 22 base64url characters (RFC 8030 Topic): the push service replaces an undelivered older version. */
export function topicOf(notificationId: string): string {
  return Buffer.from(notificationId.replaceAll('-', ''), 'hex').toString('base64url');
}

/** The encrypted payload (≤ 2 KB): the fields the service worker needs, nothing else. */
export function pushPayload(row: PushNotificationRow, options: { actionToken: string | null }): string {
  const text = lockScreenText(row);
  return JSON.stringify({
    id: row.id, seq: Number(row.change_seq), kind: row.kind, title: text.title, body: text.body, link: row.link,
    // The buttons of the notification. Approve works on the lock screen only with a token; without one it opens the app.
    actions: row.actions,
    ...(options.actionToken ? { action_token: options.actionToken } : {}),
  });
}
