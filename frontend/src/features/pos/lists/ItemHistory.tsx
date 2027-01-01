import { useEffect, useState } from 'react';
import { Button, EmptyState, ErrorState, LoadingState, Modal } from '../../../design-system/components';
import { formatDateTime } from '../../../lib/format';
import { getOrderHistory } from '../api';
import { describePosError } from '../messages';
import { billNumberText, formatRs } from '../money';
import { ORDER_TYPE_LABELS } from '../order/shared';
import type { OrderHistory, OrderHistoryEvent, OrderHistoryKind, OrderType } from '../types';

/**
 * Mahir parity 2.4 — Item history of one order (GET /api/pos/orders/:id/history, pos.order.view): every event
 * oldest first with its time, who, where and a readable line. Read only. Details the caller may not see are simply
 * absent in the answer (the server decides); this screen shows what it gets.
 */
export const HISTORY_LABELS: Record<OrderHistoryKind, string> = {
  ORDER_CREATED: 'Order sent',
  LINES_ADDED: 'Items added',
  DISCOUNT_APPLIED: 'Discount given',
  DISCOUNT_REMOVED: 'Discount removed',
  APPROVAL_REQUESTED: 'Approval asked',
  APPROVAL_DECIDED: 'Approval decided',
  CANCELLED: 'Cancelled',
  CANCEL_SEEN: 'Kitchen saw the cancel',
  SPARE_USED: 'Spare used',
  TICKET_READY: 'Ready',
  ORDER_DONE: 'Done (handed over)',
  DELIVERY_CHARGE_CHANGED: 'Delivery charge changed',
  UNPAID_BILL_PRINTED: 'Unpaid bill printed',
  CREDIT_REQUESTED: 'Credit asked',
  CREDIT_DECIDED: 'Credit decided',
  PAID: 'Paid',
  RIDER_HANDOVER: 'Rider out',
  RIDER_DELIVERED: 'Delivered',
  RIDER_RETURNED: 'Rider back',
  RIDER_RECEIVED: 'Money received from the rider',
  RIDER_WRITTEN_OFF: 'Rider written off',
  RIDER_HANDOVER_CANCELLED: 'Rider hand-over cancelled',
  DUE_MARKED: 'Put in Due orders',
  DUE_REMOVED: 'Taken out of Due orders',
  REFUNDED: 'Refunded',
};

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);
const num = (value: unknown): number | null => (typeof value === 'number' ? value : null);
const rs = (value: unknown): string | null => (typeof value === 'string' && /^-?[0-9]+(\.[0-9]+)?$/.test(value) ? formatRs(value) : null);
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null) : []);

/** "2 x Chicken Biryani (Full), 1 x Raita". */
function linesText(value: unknown): string | null {
  const lines = list(value).map(line => {
    const quantity = num(line.quantity);
    const name = text(line.item_name) ?? 'Item';
    const size = text(line.size_name);
    return `${quantity ?? ''}${quantity !== null ? ' x ' : ''}${name}${size ? ` (${size})` : ''}`;
  });
  return lines.length > 0 ? lines.join(', ') : null;
}
const oneLine = (value: unknown) => (typeof value === 'object' && value !== null ? linesText([value]) : null);
const join = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(' · ');

/** The readable line of an event from its details (what the server sent). */
export function historyDetail(event: OrderHistoryEvent): string {
  const d = event.details;
  const approved = text(d.approved_by_name) ? `approved by ${text(d.approved_by_name)}` : null;
  switch (event.kind) {
    case 'ORDER_CREATED':
    case 'LINES_ADDED':
      return join(num(d.batch_no) !== null && num(d.batch_no)! > 1 ? `Batch ${num(d.batch_no)}` : null, linesText(d.lines));
    case 'TICKET_READY':
      return join(linesText(d.lines));
    case 'CANCEL_SEEN':
      return join(oneLine(d.line));
    case 'SPARE_USED':
      return join(oneLine(d.line), num(d.quantity) !== null ? `spare ${num(d.quantity)}` : null);
    case 'DISCOUNT_APPLIED':
      return join(rs(d.amount), text(d.reason), approved);
    case 'DISCOUNT_REMOVED':
      return join(rs(d.amount), text(d.reason));
    case 'CANCELLED':
      return join(d.scope === 'ORDER' ? 'Whole order' : linesText(d.lines), rs(d.amount), text(d.reason), approved);
    case 'APPROVAL_REQUESTED':
      return join(num(d.request_number) !== null ? `AR-${num(d.request_number)}` : null, text(d.approval_kind), rs(d.amount), text(d.reason));
    case 'APPROVAL_DECIDED':
      return join(num(d.request_number) !== null ? `AR-${num(d.request_number)}` : null, text(d.approval_kind), text(d.status), text(d.note));
    case 'CREDIT_REQUESTED':
      return join(num(d.request_number) !== null ? `CR-${num(d.request_number)}` : null, text(d.customer_name), rs(d.credit_amount));
    case 'CREDIT_DECIDED':
      return join(num(d.request_number) !== null ? `CR-${num(d.request_number)}` : null, text(d.status), text(d.note));
    case 'PAID':
      return join(
        num(d.bill_number) !== null ? `Bill ${billNumberText({ bill_number: num(d.bill_number), bill_label: text(d.bill_label) }, 'B-')}` : null,
        rs(d.total),
        list(d.parts)
          .map(part => join(text(part.method_name), rs(part.amount)))
          .join(', ') || null,
        d.by_rider_receipt === true ? 'from the rider' : null,
      );
    case 'REFUNDED':
      return join(num(d.refund_number) !== null ? `Refund ${num(d.refund_number)}` : null, rs(d.amount), text(d.reason), approved);
    case 'UNPAID_BILL_PRINTED':
      return join(rs(d.printed_total));
    case 'DELIVERY_CHARGE_CHANGED':
      return join(rs(d.old_charge) && rs(d.new_charge) ? `${rs(d.old_charge)} → ${rs(d.new_charge)}` : null, text(d.reason));
    case 'RIDER_HANDOVER':
      return join(text(d.rider_name), num(d.slip_number) !== null ? `Slip ${num(d.slip_number)}` : null, d.paid_before === true ? 'paid before' : rs(d.amount_due));
    case 'RIDER_DELIVERED':
    case 'RIDER_RETURNED':
      return join(text(d.rider_name));
    case 'RIDER_RECEIVED':
      return join(text(d.rider_name), num(d.receipt_number) !== null ? `Receipt ${num(d.receipt_number)}` : null, rs(d.amount));
    case 'RIDER_WRITTEN_OFF':
    case 'RIDER_HANDOVER_CANCELLED':
      return join(text(d.rider_name), num(d.writeoff_number) !== null ? `Write-off ${num(d.writeoff_number)}` : null, rs(d.amount), text(d.reason));
    case 'DUE_MARKED':
      return join(text(d.customer_name), rs(d.amount));
    case 'ORDER_DONE':
    default:
      return '';
  }
}

export function ItemHistoryDialog({
  order,
  onClose,
}: {
  order: { id: string; order_number: number; order_type: OrderType };
  onClose: () => void;
}) {
  const [state, setState] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; history: OrderHistory }>({ status: 'loading' });
  const [token, setToken] = useState(0);

  useEffect(() => {
    let ignore = false;
    getOrderHistory(order.id).then(
      history => !ignore && setState({ status: 'live', history }),
      (error: unknown) => !ignore && setState({ status: 'error', message: describePosError(error) }),
    );
    return () => {
      ignore = true;
    };
  }, [order.id, token]);

  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading the history…" rows={4} />;
  else if (state.status === 'error')
    body = (
      <ErrorState
        title="Couldn't load the history"
        message={state.message}
        onRetry={() => {
          setState({ status: 'loading' });
          setToken(value => value + 1);
        }}
      />
    );
  else if (state.history.events.length === 0) body = <EmptyState title="No history yet" message="Nothing has happened to this order yet." />;
  else
    body = (
      <ol className="flex flex-col divide-y divide-line" aria-label="Item history">
        {state.history.events.map((event, index) => {
          const detail = historyDetail(event);
          const who = join(event.by_name, event.counter_name, event.department_name);
          return (
            <li key={`${event.at}-${event.kind}-${index}`} className="flex gap-3 py-2 text-[13px]" data-kind={event.kind}>
              <span className="w-[120px] shrink-0 tabular-nums text-ink-secondary">{formatDateTime(event.at)}</span>
              <span className="min-w-0 flex-1">
                <span className={`font-bold ${event.kind === 'CANCELLED' || event.kind === 'REFUNDED' ? 'text-danger-700' : 'text-ink'}`}>{HISTORY_LABELS[event.kind] ?? event.kind}</span>
                {detail ? <span className="text-ink"> · {detail}</span> : null}
                {who ? <span className="block text-[12px] text-ink-muted">{who}</span> : null}
              </span>
            </li>
          );
        })}
      </ol>
    );

  return (
    <Modal
      open
      size="medium"
      title={`Item history · #${order.order_number} (${ORDER_TYPE_LABELS[order.order_type]})`}
      onClose={onClose}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      }
    >
      {body}
    </Modal>
  );
}
