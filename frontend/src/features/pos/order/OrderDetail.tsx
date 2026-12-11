import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Badge, Button, ErrorState, LoadingState, Modal } from '../../../design-system/components';
import { CheckIcon, PrinterIcon } from '../../../design-system/icons';
import { formatDateTime, formatTime } from '../../../lib/format';
import { isNewer, LIVE_REFETCH_DEBOUNCE_MS } from '../../../lib/live';
import { getOrder, getOrderBill, reprintBill } from '../api';
import { describePosError } from '../messages';
import { formatMoney, formatRs, paisaOf } from '../money';
import { BillReceipt, TokenSlip } from '../pay/receipt/Receipts';
import { isFullCreditRequest, type Bill, type CreditRequestStatus, type OrderLine, type OrderTicket, type PosOrder, type PosOrderRow } from '../types';
import { PrintSlip } from './KitchenSlip';
import { KitchenStatusBadge, ORDER_TYPE_LABELS, orderHandle, orderLabel, PaymentBadge, Urdu } from './shared';

/** The request's state in words (the Credit approvals page tabs). */
const CREDIT_STATUS_TEXT: Record<CreditRequestStatus, string> = { PENDING: 'Waiting', APPROVED: 'Approved', REJECTED: 'Rejected', CANCELLED: 'Cancelled' };

/**
 * Order detail (docs/engineering/pos-2-contract.md 11.3): `GET /api/pos/orders/:id`,
 * read again 300 ms after a newer POS_ORDER row of this order arrives while it
 * is open. Lines by batch with each department ticket's status, the total,
 * "Add items", "Done" (hand-over) and "Print kitchen slip" per ticket.
 * POS-3 (pos-3-contract 13.5): the payment block — unpaid: Pay and "Print bill
 * (unpaid)"; waiting: the credit request; paid: the bill, its payments and
 * change, Reprint (counted "DUPLICATE") and Print token. A paid order (or one
 * waiting for a credit approval) gets no Add items (R-49).
 */
export function OrderDetail({
  orderId,
  row,
  canAddItems,
  canHandOver,
  handOverBusy,
  onAddItems,
  onHandOver,
  onClose,
  payment,
}: {
  orderId: string;
  /** The newest board row of the order (live), if the board has it. */
  row: PosOrderRow | undefined;
  canAddItems: boolean;
  canHandOver: boolean;
  handOverBusy: boolean;
  onAddItems: (order: PosOrder) => void;
  onHandOver: (order: PosOrder) => void;
  onClose: () => void;
  /** POS-3: the payment block (absent: POS-2 behaviour). */
  payment?: PaymentActions | undefined;
}) {
  const [order, setOrder] = useState<PosOrder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState(0);
  const [printing, setPrinting] = useState<OrderTicket | null>(null);

  useEffect(() => {
    let ignore = false;
    getOrder(orderId).then(
      answer => {
        if (ignore) return;
        setOrder(current => (current && isNewer(current.live_version, answer.live_version) ? current : answer));
        setError(null);
      },
      (failure: unknown) => {
        if (!ignore) setError(describePosError(failure));
      },
    );
    return () => {
      ignore = true;
    };
  }, [orderId, token]);

  // A newer live row of this order: read the detail again (debounced).
  const rowVersion = row?.live_version;
  const stale = order !== null && rowVersion !== undefined && isNewer(rowVersion, order.live_version);
  useEffect(() => {
    if (!stale) return undefined;
    const timer = setTimeout(() => setToken(value => value + 1), LIVE_REFETCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [stale, rowVersion]);

  const donePrinting = useCallback(() => setPrinting(null), []);

  const title = order ? orderLabel(order) : row ? orderLabel(row) : 'Order';
  let body;
  if (error && !order) body = <ErrorState title="Couldn't load the order" message={error} onRetry={() => setToken(value => value + 1)} />;
  else if (!order) body = <LoadingState label="Loading the order…" rows={4} />;
  else
    body = (
      <>
        <OrderBody order={order} onPrint={setPrinting} />
        {payment ? <PaymentBlock order={order} actions={payment} /> : null}
      </>
    );

  const done = order?.kitchen_status === 'DONE';
  // R-49 / PKQ-27: nothing is added to a paid order, nor while a credit approval waits.
  const paymentState = row && order && isNewer(row.live_version, order.live_version) ? row.payment_state : order?.payment_state;
  const addable = paymentState === undefined || paymentState === 'UNPAID';
  return (
    <Modal
      open
      size="medium"
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          {order && canAddItems && !done && addable ? (
            <Button variant="secondary" onClick={() => onAddItems(order)}>
              Add items
            </Button>
          ) : null}
          {order && canHandOver && !done ? (
            <Button onClick={() => onHandOver(order)} loading={handOverBusy}>
              Done (hand over)
            </Button>
          ) : null}
        </>
      }
    >
      {body}
      {order && printing ? <PrintSlip order={order} ticket={printing} onDone={donePrinting} /> : null}
    </Modal>
  );
}

function OrderBody({ order, onPrint }: { order: PosOrder; onPrint: (ticket: OrderTicket) => void }) {
  const batches = [...new Set(order.lines.map(line => line.batch_no))].sort((a, b) => a - b);
  const ticketsById = new Map(order.tickets.map(ticket => [ticket.id, ticket]));
  return (
    <div className="flex flex-col gap-4" data-testid="order-detail">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[22px] font-extrabold text-ink">{orderHandle(order)}</span>
        <Badge tone="info">{ORDER_TYPE_LABELS[order.order_type]}</Badge>
        <KitchenStatusBadge status={order.kitchen_status} />
        <span className="text-[13px] text-ink-muted">
          {order.tickets_ready} of {order.tickets_total} ready
        </span>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px]">
        {order.customer_name ? (
          <>
            <dt className="text-ink-muted">Customer</dt>
            <dd className="text-ink">{order.customer_name}</dd>
          </>
        ) : null}
        {order.customer_phone ? (
          <>
            <dt className="text-ink-muted">Phone</dt>
            <dd className="text-ink">{order.customer_phone}</dd>
          </>
        ) : null}
        {order.delivery_address ? (
          <>
            <dt className="text-ink-muted">Address</dt>
            <dd className="text-ink">{order.delivery_address}</dd>
          </>
        ) : null}
        <dt className="text-ink-muted">Taken</dt>
        <dd className="text-ink">
          {formatDateTime(order.created_at)} by {order.taken_by_name} at {order.counter_name}
        </dd>
        {order.done_at ? (
          <>
            <dt className="text-ink-muted">Done</dt>
            <dd className="text-ink">
              {formatDateTime(order.done_at)}
              {order.done_by_name ? ` by ${order.done_by_name}` : ''}
            </dd>
          </>
        ) : null}
      </dl>

      <section aria-label="Department tickets" className="flex flex-col gap-1.5">
        <h3 className="text-[13px] font-bold uppercase tracking-wide text-ink-secondary">Kitchen tickets</h3>
        <ul className="flex flex-col gap-1.5">
          {order.tickets.map(ticket => (
            <li key={ticket.id} className="flex flex-wrap items-center gap-2 rounded-control border border-line px-3 py-2 text-[13.5px]" data-testid={`ticket-${ticket.id}`}>
              <span className="font-semibold text-ink">{ticket.department_name}</span>
              {ticket.batch_no > 1 ? <Badge tone="info">Added items</Badge> : null}
              <Badge tone={ticket.status === 'READY' ? 'success' : 'warning'} dot>
                {ticket.status === 'READY' ? 'Ready' : 'In kitchen'}
              </Badge>
              <span className="text-[12px] text-ink-muted">
                sent {formatTime(ticket.created_at)}
                {ticket.ready_at ? ` · ready ${formatTime(ticket.ready_at)}${ticket.ready_by_name ? ` (${ticket.ready_by_name})` : ''}` : ''}
              </span>
              <Button size="xs" variant="ghost" className="ml-auto" onClick={() => onPrint(ticket)} aria-label={`Print kitchen slip: ${ticket.department_name}${ticket.batch_no > 1 ? ` (batch ${ticket.batch_no})` : ''}`}>
                <PrinterIcon className="h-4 w-4" /> Print kitchen slip
              </Button>
            </li>
          ))}
        </ul>
      </section>

      {batches.map(batch => (
        <section key={batch} aria-label={batch === 1 ? 'Items' : `Added items (${batch})`} className="flex flex-col gap-1">
          <h3 className="text-[13px] font-bold uppercase tracking-wide text-ink-secondary">{batch === 1 ? 'Items' : `Added items · batch ${batch}`}</h3>
          <ul className="flex flex-col divide-y divide-line">
            {order.lines
              .filter(line => line.batch_no === batch)
              .map(line => (
                <LineRow key={line.id} line={line} ticket={line.ticket_id ? ticketsById.get(line.ticket_id) : undefined} />
              ))}
          </ul>
        </section>
      ))}
      <p className="flex justify-between border-t border-line pt-2 text-[16px] font-bold text-ink">
        <span>Total</span>
        <span className="tabular-nums" data-testid="order-total">{formatMoney(order.items_total)}</span>
      </p>
    </div>
  );
}

function LineRow({ line, ticket }: { line: OrderLine; ticket: OrderTicket | undefined }) {
  const part = line.kind === 'DEAL_PART';
  return (
    <li className={`flex items-start gap-2 py-1.5 text-[13.5px] ${part ? 'pl-5' : ''}`}>
      <span className="w-5 shrink-0" aria-hidden={line.status !== 'READY'}>
        {line.status === 'READY' ? <CheckIcon className="h-4 w-4 text-success-600" aria-label="Ready" /> : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className="font-semibold text-ink">
          {line.quantity} × {part && line.part_label ? `${line.part_label}: ` : ''}
          {line.item_name}
          {line.size_name !== 'Regular' ? ` ${line.size_name}` : ''}
        </span>{' '}
        <Urdu className="text-ink-secondary">{line.item_name_ur}</Urdu>
        {line.addons.length > 0 ? <span className="block text-[12.5px] text-ink-secondary">+ {line.addons.map(addon => addon.name).join(', ')}</span> : null}
        {line.instruction ? <span className="block text-[12.5px] font-medium text-warning-700">“{line.instruction}”</span> : null}
        {ticket ? <span className="block text-[11.5px] text-ink-muted">{ticket.department_name}</span> : null}
      </span>
      {line.kind !== 'DEAL_PART' || line.line_total !== '0.00' ? (
        <span className="shrink-0 tabular-nums text-ink">{formatMoney(line.line_total)}</span>
      ) : null}
    </li>
  );
}

export interface PaymentActions {
  /** `pos.payment.take`. */
  canPay: boolean;
  /** Why Pay cannot be pressed now (e.g. "Open your shift to take payments"), or null. */
  payBlocked: string | null;
  canReprint: boolean;
  onPay: (order: PosOrder) => void;
  print: (node: ReactNode) => void;
}

function PaymentBlock({ order, actions }: { order: PosOrder; actions: PaymentActions }) {
  const [bill, setBill] = useState<Bill | null>(null);
  const [busy, setBusy] = useState<'bill' | 'reprint' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const paid = order.payment_state === 'PAID';
  const billId = order.bill?.id ?? null;

  // A paid order: its payments and change (one read of the stored bill).
  useEffect(() => {
    if (!paid) return undefined;
    let ignore = false;
    getOrderBill(order.id).then(
      answer => {
        if (!ignore) setBill(answer.bill);
      },
      () => {},
    );
    return () => {
      ignore = true;
    };
  }, [paid, order.id, billId]);

  async function printUnpaidBill() {
    setBusy('bill');
    setProblem(null);
    try {
      const answer = await getOrderBill(order.id);
      actions.print(<BillReceipt receipt={answer.receipt} />);
    } catch (error) {
      setProblem(describePosError(error));
    } finally {
      setBusy(null);
    }
  }

  async function reprint() {
    if (!billId) return;
    setBusy('reprint');
    setProblem(null);
    try {
      const answer = await reprintBill(billId);
      setBill(answer.bill);
      actions.print(<BillReceipt receipt={answer.receipt} />);
    } catch (error) {
      setProblem(describePosError(error));
    } finally {
      setBusy(null);
    }
  }

  const tokenButton =
    order.order_type !== 'DINE_IN' ? (
      <Button size="sm" variant="ghost" onClick={() => actions.print(<TokenSlip token={order} />)}>
        <PrinterIcon className="h-4 w-4" /> Print token
      </Button>
    ) : null;
  const request = order.credit_request;

  return (
    <section aria-label="Payment" className="mt-4 flex flex-col gap-2 rounded-control border border-line px-3 py-3" data-testid="payment-block">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-[13px] font-bold uppercase tracking-wide text-ink-secondary">Payment</h3>
        <PaymentBadge state={order.payment_state} />
      </div>
      {paid ? (
        <>
          <p className="text-[14px] font-semibold text-ink">
            Bill {order.bill?.bill_number ?? bill?.bill_number} · {formatRs(order.bill?.total ?? bill?.total ?? order.items_total)}
            {order.bill?.paid_at ? <span className="font-normal text-ink-muted"> · paid {formatTime(order.bill.paid_at)}</span> : null}
          </p>
          {bill ? (
            <ul className="flex flex-col text-[13px] text-ink-secondary" aria-label="Payments">
              {bill.payments.map(part => (
                <li key={part.part_no}>
                  {part.method_name} {formatMoney(part.amount)}
                  {part.reference ? ` · ref ${part.reference}` : ''}
                  {part.customer ? ` · ${part.customer.name}` : ''}
                  {part.change_due && paisaOf(part.change_due) > 0n ? ` · change ${formatMoney(part.change_due)}` : ''}
                </li>
              ))}
              {bill.approved_by_name ? <li>Credit approved by {bill.approved_by_name}</li> : null}
              {bill.reprint_count > 0 ? <li>Reprinted {bill.reprint_count}×</li> : null}
            </ul>
          ) : null}
          <p className="text-[12.5px] font-medium text-ink-secondary">Paid — take a new order for the extra item.</p>
          <div className="flex flex-wrap gap-2">
            {actions.canReprint && billId ? (
              <Button size="sm" variant="secondary" onClick={() => void reprint()} loading={busy === 'reprint'}>
                <PrinterIcon className="h-4 w-4" /> Reprint
              </Button>
            ) : null}
            {tokenButton}
          </div>
        </>
      ) : (
        <>
          {order.payment_state === 'APPROVAL_PENDING' && request && isFullCreditRequest(request) ? (
            <p className="rounded-control bg-warning-50 px-3 py-2 text-[13.5px] font-semibold text-warning-700" data-testid="detail-request">
              Waiting for approval — CR-{request.request_number} ({request.customer.name}, {formatRs(request.credit_amount)})
              {request.parts.some(part => part.method_kind === 'CASH') ? ' · keep the cash part aside' : ''}
            </p>
          ) : null}
          {request && !isFullCreditRequest(request) && (order.payment_state === 'APPROVAL_PENDING' || request.status === 'REJECTED') ? (
            // 21 (MINOR-3): without customer.view the request comes without customer and figures.
            <p
              className={`rounded-control px-3 py-2 text-[13.5px] font-semibold ${request.status === 'PENDING' ? 'bg-warning-50 text-warning-700' : 'text-danger-700'}`}
              data-testid="detail-request"
            >
              Credit approval: {CREDIT_STATUS_TEXT[request.status]} (CR-{request.request_number})
            </p>
          ) : null}
          {order.payment_state === 'UNPAID' && request && isFullCreditRequest(request) && request.status === 'REJECTED' ? (
            <p className="text-[13px] font-medium text-danger-700">
              Credit not approved{request.decided_by_name ? ` by ${request.decided_by_name}` : ''}
              {request.decision_note ? `: ${request.decision_note}` : ''}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {actions.canPay ? (
              <Button onClick={() => actions.onPay(order)} disabled={actions.payBlocked !== null} className="min-h-11">
                {order.payment_state === 'APPROVAL_PENDING' ? 'Pay by cash / card instead' : 'Pay'}
              </Button>
            ) : null}
            <Button size="sm" variant="secondary" onClick={() => void printUnpaidBill()} loading={busy === 'bill'}>
              <PrinterIcon className="h-4 w-4" /> Print bill (unpaid)
            </Button>
            {tokenButton}
          </div>
          {actions.canPay && actions.payBlocked ? <p className="text-[12.5px] font-medium text-warning-700">{actions.payBlocked}</p> : null}
        </>
      )}
      {problem ? (
        <p role="alert" className="text-[12.5px] font-medium text-danger-700">
          {problem}
        </p>
      ) : null}
    </section>
  );
}
