import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Badge, Button, ErrorState, LoadingState, Modal } from '../../../design-system/components';
import { CheckIcon, LockIcon, PrinterIcon } from '../../../design-system/icons';
import { formatDateTime, formatTime } from '../../../lib/format';
import { isNewer, LIVE_REFETCH_DEBOUNCE_MS } from '../../../lib/live';
import { getOrder, getOrderBill, printUnpaidBill as recordUnpaidPrint, reprintBill } from '../api';
import { OrderMoney, type Pos5Actions } from '../approvals/OrderMoney';
import { newestPrint, type UnpaidPrint } from '../approvals/parts';
import { CUSTOMER_DELIVERY_TEXT, describePosError } from '../messages';
import { billNumberText, formatMoney, formatRs, paisaOf, taxLineTexts } from '../money';
import { dineInText, isDeliveryLike, referenceLabel, riderCanTake } from '../order-types';
import { sumMoney } from '../riders/rider-math';
import { DeliveryChargeDialog } from '../riders/DeliveryChargeDialog';
import { BillReceipt, TokenSlip } from '../pay/receipt/Receipts';
import { isFullCreditRequest, isHandoverBrief, type Bill, type CreditRequestStatus, type OrderLine, type OrderTicket, type PosOrder, type PosOrderRow, type TaxLine } from '../types';
import { PrintSlip } from './KitchenSlip';
import { dueOffered } from '../lists/order-actions';
import { KitchenStatusBadge, ORDER_TYPE_LABELS, orderHandle, orderLabel, PaymentBadge, PendingApprovalBadge, Urdu } from './shared';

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
  delivery,
  pos5,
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
  /** POS-4: the delivery charge change (PKQ-41) and the hand-over to a rider (absent: POS-3 behaviour). */
  delivery?: DeliveryActions | undefined;
  /** POS-5: discounts, cancellations, refunds and the waiting request (absent: POS-4 behaviour). */
  pos5?: Pos5Actions | undefined;
}) {
  const [order, setOrder] = useState<PosOrder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState(0);
  const [printing, setPrinting] = useState<OrderTicket | null>(null);
  const [chargeOpen, setChargeOpen] = useState(false);
  const [chargeGone, setChargeGone] = useState<string | null>(null);
  /** POS-5 (M-3, N-1): the unpaid bill this screen printed (the server records every print; 6.15). */
  const [knownPrint, setKnownPrint] = useState<UnpaidPrint | null>(null);
  /** Mahir 11.3: the bill the payment block read; the order's own figures hold one rate and both taxes together. */
  const [taxLines, setTaxLines] = useState<TaxLine[]>();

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
  // POS-5 (20 b): the newest print — the server's (`unpaid_bill_printed`, so the banner shows up front) or this screen's own.
  const shownPrint = newestPrint(knownPrint, order?.unpaid_bill_printed);

  const title = order ? orderLabel(order) : row ? orderLabel(row) : 'Order';
  let body;
  if (error && !order) body = <ErrorState title="Couldn't load the order" message={error} onRetry={() => setToken(value => value + 1)} />;
  else if (!order) body = <LoadingState label="Loading the order…" rows={4} />;
  else
    body = (
      <>
        <OrderBody order={order} taxLines={taxLines} onPrint={setPrinting} />
        {isDeliveryLike(order.order_type) ? (
          <DeliveryBlock
            order={order}
            riderName={delivery?.riderName}
            onChangeCharge={delivery?.canEditCharge && chargeEditable(order) ? () => setChargeOpen(true) : undefined}
            notice={chargeGone}
          />
        ) : null}
        {payment ? (
          <PaymentBlock order={order} actions={payment} riderName={order.rider_id ? delivery?.riderName?.(order.rider_id) : undefined} onUnpaidPrinted={setKnownPrint} onTaxLines={setTaxLines} />
        ) : null}
        {pos5 ? <OrderMoney order={order} actions={pos5} knownPrint={shownPrint} onOrder={setOrder} /> : null}
      </>
    );

  const done = order?.kitchen_status === 'DONE';
  // R-49 / PKQ-27: nothing is added to a paid order, nor while a credit approval waits.
  const paymentState = row && order && isNewer(row.live_version, order.live_version) ? row.payment_state : order?.payment_state;
  // UI Counter 7: the amount of a Due order is fixed.
  const dueAt = row && order && isNewer(row.live_version, order.live_version) ? row.in_due_since : order?.in_due_since;
  const addable = (paymentState === undefined || paymentState === 'UNPAID') && !dueAt;
  // POS-4 (14.3): a delivery order not yet with a rider goes to a rider ("Hand over to rider" first, "Customer collected" second).
  const riderable =
    order !== null &&
    // Mahir 1.3 (F-8, D-6): delivery-like; a Market Delivery order only once its bill is on credit.
    riderCanTake(order.order_type, paymentState ?? order.payment_state, dueAt) &&
    order.delivery_area !== null &&
    order.delivery_area !== undefined &&
    !order.rider_handover &&
    !order.rider_id &&
    delivery?.onHandOverRider !== undefined;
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
            <Button variant={riderable ? 'secondary' : 'primary'} onClick={() => onHandOver(order)} loading={handOverBusy}>
              {riderable ? 'Customer collected (Done)' : 'Done (hand over)'}
            </Button>
          ) : null}
          {order && riderable ? <Button onClick={() => delivery?.onHandOverRider?.(order)}>Hand over to rider</Button> : null}
        </>
      }
    >
      {body}
      {order && chargeOpen && order.delivery_area ? (
        <DeliveryChargeDialog
          target={{ area: order.delivery_area, areaCharge: order.area_delivery_charge, current: order.delivery_charge }}
          orderId={order.id}
          knownPrint={shownPrint}
          onSaved={saved => {
            setOrder(saved);
            setChargeOpen(false);
            setChargeGone(null);
            delivery?.onSaved(saved);
          }}
          onGone={message => {
            setChargeOpen(false);
            setChargeGone(message);
            setToken(value => value + 1);
          }}
          onClose={() => setChargeOpen(false)}
        />
      ) : null}
      {order && printing ? <PrintSlip order={order} ticket={printing} onDone={donePrinting} /> : null}
    </Modal>
  );
}

function OrderBody({ order, taxLines, onPrint }: { order: PosOrder; /** Mahir 11.3: of its paid bill (one line per rate). */ taxLines: TaxLine[] | undefined; onPrint: (ticket: OrderTicket) => void }) {
  const batches = [...new Set(order.lines.map(line => line.batch_no))].sort((a, b) => a - b);
  const ticketsById = new Map(order.tickets.map(ticket => [ticket.id, ticket]));
  const dineIn = dineInText(order.waiter_name, order.covers);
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
        {dineIn ? (
          // Mahir 1.4 (D-8, F-8): the dine-in order's waiter and covers.
          <>
            <dt className="text-ink-muted">Dine-in</dt>
            <dd className="text-ink" data-testid="detail-dine-in">
              {dineIn}
            </dd>
          </>
        ) : null}
        {order.order_reference ? (
          // Mahir 1.3 (8.3): the Reference / Token / Car no. (fixed at send).
          <>
            <dt className="text-ink-muted">{referenceLabel(order.order_type)}</dt>
            <dd className={order.order_type === 'CAR_SERVICE' ? 'font-bold text-ink' : 'text-ink'} data-testid="detail-reference">
              {order.order_reference}
            </dd>
          </>
        ) : null}
        {order.kitchen_remark ? (
          // Mahir 1.5 (D-6, F-8): the order's kitchen remark (fixed at send).
          <>
            <dt className="text-ink-muted">Kitchen remarks</dt>
            <dd className="text-ink" data-testid="detail-kitchen-remark">
              {order.kitchen_remark}
            </dd>
          </>
        ) : null}
        {order.bill_remark ? (
          // Mahir 1.5 (D-7, F-8): the order's bill remark (fixed at send).
          <>
            <dt className="text-ink-muted">Bill remarks</dt>
            <dd className="text-ink" data-testid="detail-bill-remark">
              {order.bill_remark}
            </dd>
          </>
        ) : null}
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
      {order.delivery_area ? (
        <p className="flex justify-between border-t border-line pt-2 text-[13.5px] text-ink-secondary" data-testid="order-delivery-line">
          <span>
            Delivery charge{order.delivery_charge_changes.length > 0 ? ' (changed)' : ''} ({order.delivery_area.name})
          </span>
          <span className="tabular-nums">{formatMoney(order.figures?.delivery_charge ?? order.delivery_charge)}</span>
        </p>
      ) : null}
      {order.figures && paisaOf(order.figures.cancelled_total) > 0n ? (
        <p className="flex justify-between text-[13.5px] text-ink-secondary" data-testid="order-cancelled-line">
          <span>Cancelled items</span>
          <span className="tabular-nums">−{formatMoney(order.figures.cancelled_total)}</span>
        </p>
      ) : null}
      {order.figures && paisaOf(order.figures.discount_total) > 0n ? (
        <p className="flex justify-between text-[13.5px] text-ink-secondary" data-testid="order-discount-line">
          <span>Discount</span>
          <span className="tabular-nums">−{formatMoney(order.figures.discount_total)}</span>
        </p>
      ) : null}
      {order.figures?.tax && taxLines && taxLines.length > 1 ? (
        taxLineTexts(order.figures.tax, taxLines).map(line => (
          <p key={line.label} className="flex justify-between text-[13.5px] text-ink-secondary" data-testid="order-tax-rate">
            <span>{line.label}</span>
            <span className="tabular-nums">{line.amount}</span>
          </p>
        ))
      ) : order.figures?.tax ? (
        <p className="flex justify-between text-[13.5px] text-ink-secondary">
          <span>{order.figures.tax.mode === 'EXCLUSIVE' ? `${order.figures.tax.label} ${formatMoney(order.figures.tax.rate)}%` : `Includes ${order.figures.tax.label}`}</span>
          <span className="tabular-nums">{formatMoney(order.figures.tax.amount)}</span>
        </p>
      ) : null}
      <p className="flex justify-between border-t border-line pt-2 text-[16px] font-bold text-ink">
        <span>Total</span>
        <span className="tabular-nums" data-testid="order-total">
          {/* POS-5 (6.2): the order's money now (cancellations and discounts before tax); a POS-4 answer without figures: items + charge. */}
          {formatMoney(order.figures ? order.figures.bill_total : order.delivery_area ? sumMoney([order.items_total, order.delivery_charge]) : order.items_total)}
        </span>
      </p>
    </div>
  );
}

function LineRow({ line, ticket }: { line: OrderLine & { cancelled_quantity?: number; left_quantity?: number }; ticket: OrderTicket | undefined }) {
  const part = line.kind === 'DEAL_PART';
  // POS-5 (14.3): a cancelled quantity "2 → 1"; a line fully cancelled is struck through.
  const cancelled = line.cancelled_quantity ?? 0;
  const gone = line.status === 'CANCELLED' || (cancelled > 0 && (line.left_quantity ?? line.quantity) === 0);
  return (
    <li className={`flex items-start gap-2 py-1.5 text-[13.5px] ${part ? 'pl-5' : ''} ${gone ? 'text-ink-muted line-through' : ''}`} data-cancelled={cancelled > 0 || undefined}>
      <span className="w-5 shrink-0" aria-hidden={line.status !== 'READY'}>
        {line.status === 'READY' ? <CheckIcon className="h-4 w-4 text-success-600" aria-label="Ready" /> : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className={`font-semibold ${gone ? '' : 'text-ink'}`}>
          {cancelled > 0 && !gone ? `${line.quantity} → ${line.left_quantity ?? line.quantity}` : line.quantity} × {part && line.part_label ? `${line.part_label}: ` : ''}
          {line.item_name}
          {line.size_name !== 'Regular' ? ` ${line.size_name}` : ''}
          {/* Mahir 3.2 (D-5): the option's extra amount per unit. */}
          {part && paisaOf(line.unit_price) > 0n ? <span className="ml-1.5 tabular-nums text-ink-secondary">+{formatRs(line.unit_price)}</span> : null}
        </span>{' '}
        <Urdu className="text-ink-secondary">{line.item_name_ur}</Urdu>
        {line.addons.length > 0 ? <span className="block text-[12.5px] text-ink-secondary">+ {line.addons.map(addon => addon.name).join(', ')}</span> : null}
        {line.instruction ? <span className="block text-[12.5px] font-medium text-warning-700">“{line.instruction}”</span> : null}
        {ticket ? <span className="block text-[11.5px] text-ink-muted">{ticket.department_name}</span> : null}
        {cancelled > 0 ? <span className="block text-[11.5px] font-semibold text-danger-700 no-underline">{gone ? 'Cancelled' : `${cancelled} cancelled`}</span> : null}
      </span>
      {line.kind !== 'DEAL_PART' || line.line_total !== '0.00' ? (
        <span className="shrink-0 tabular-nums text-ink">{formatMoney(line.line_total)}</span>
      ) : null}
    </li>
  );
}

/** POS-4 (pos-4-contract 14.2a, 14.3). */
export interface DeliveryActions {
  /** `pos.delivery.charge.edit`. */
  canEditCharge: boolean;
  /** The rider's name for an order's `rider_id` (POS_RIDER rows the Counter holds). */
  riderName?: ((id: string) => string | undefined) | undefined;
  /** "Hand over to rider" (`pos.delivery.handover`). */
  onHandOverRider?: ((order: PosOrder) => void) | undefined;
  /** A saved delivery charge change (the board row is republished too). */
  onSaved: (order: PosOrder) => void;
}

/** 14.2a: only an unpaid delivery order with an area, not handed to a rider, no credit approval waiting, with a charge to lower. */
export function chargeEditable(order: PosOrder): boolean {
  return (
    isDeliveryLike(order.order_type) &&
    order.delivery_area !== null &&
    order.payment_state === 'UNPAID' &&
    !order.rider_handover &&
    !order.rider_id &&
    !order.in_due_since &&
    paisaOf(order.area_delivery_charge) > 0n
  );
}

/** The order's delivery area and charge, each change of it (PKQ-41) and its rider (R-60). */
function DeliveryBlock({
  order,
  riderName,
  onChangeCharge,
  notice,
}: {
  order: PosOrder;
  riderName: ((id: string) => string | undefined) | undefined;
  onChangeCharge: (() => void) | undefined;
  notice: string | null;
}) {
  const handover = order.rider_handover;
  // Review fix MINOR-1 (22): without pos.rider.view the hand-over is only { rider_id, status } (no name, slip or amount).
  const full = isHandoverBrief(handover) ? handover : null;
  const rider = handover ? (riderName?.(handover.rider_id) ?? full?.rider_name) : order.rider_id ? riderName?.(order.rider_id) : undefined;
  return (
    <section aria-label="Delivery" className="mt-4 flex flex-col gap-2 rounded-control border border-line px-3 py-3" data-testid="delivery-block">
      <h3 className="text-[13px] font-bold uppercase tracking-wide text-ink-secondary">Delivery</h3>
      {order.delivery_area ? (
        <p className="text-[14px] text-ink">
          <span className="font-semibold">{order.delivery_area.name}</span> <Urdu className="text-ink-secondary">{order.delivery_area.name_ur}</Urdu> · area charge{' '}
          {formatRs(order.area_delivery_charge)} · charge now <strong data-testid="detail-charge-now">{formatRs(order.delivery_charge)}</strong>
        </p>
      ) : (
        <p className="text-[13px] text-ink-secondary">No delivery area (taken before delivery areas existed).</p>
      )}
      {order.delivery_charge_changes.length > 0 ? (
        <ul className="flex flex-col text-[13px] text-ink-secondary" aria-label="Delivery charge changes">
          {order.delivery_charge_changes.map(change => (
            <li key={change.change_no}>
              Delivery charge {formatMoney(change.old_charge)} → {formatMoney(change.new_charge)} · {change.changed_by_name} · {change.reason} ·{' '}
              {formatTime(change.changed_at)}
            </li>
          ))}
        </ul>
      ) : null}
      {order.delivery_corrections && order.delivery_corrections.length > 0 ? (
        // Mahir 1.11 (F-5): the area / address corrections after send, oldest first.
        <ul className="flex flex-col text-[13px] text-ink-secondary" aria-label="Delivery corrections" data-testid="detail-corrections">
          {order.delivery_corrections.map(correction => (
            <li key={correction.id}>
              {correction.new_area_id !== correction.old_area_id
                ? CUSTOMER_DELIVERY_TEXT.correctionAreaLine(correction.old_area_name, correction.new_area_name, formatRs(correction.old_delivery_charge), formatRs(correction.new_area_charge))
                : CUSTOMER_DELIVERY_TEXT.correctionAddressLine}{' '}
              · {correction.corrected_by_name} · {correction.reason} · {formatTime(correction.corrected_at)}
            </li>
          ))}
        </ul>
      ) : null}
      {onChangeCharge ? (
        <div>
          <Button size="sm" variant="secondary" onClick={onChangeCharge}>
            Change delivery charge
          </Button>
        </div>
      ) : null}
      {notice ? (
        <p role="alert" className="text-[12.5px] font-medium text-danger-700">
          {notice}
        </p>
      ) : null}
      {handover && !full ? (
        <p className="text-[13.5px] text-ink" data-testid="detail-rider">
          {handover.status === 'OUT' ? (
            <>
              With <strong>{rider ?? 'a rider'}</strong> — the rider pays at any POS.
            </>
          ) : (
            <>
              Delivered by <strong>{rider ?? 'a rider'}</strong>.
            </>
          )}
        </p>
      ) : null}
      {full ? (
        <p className="text-[13.5px] text-ink" data-testid="detail-rider">
          {full.status === 'OUT' ? (
            <>
              With <strong>{rider}</strong> · slip {full.slip_number} · handed {formatTime(full.handed_at)} by {full.handed_by_name} ·{' '}
              {full.returned_at ? `wapas ${formatTime(full.returned_at)}` : `due ${formatTime(full.due_at)}`} · {full.paid_before ? `paid before · collect ${formatRs('0.00')}` : `collect ${formatRs(full.amount_due)}`}
            </>
          ) : (
            <>
              Delivered by <strong>{rider}</strong> (slip {full.slip_number})
              {full.receipt ? ` · received at ${full.receipt.counter_name} by ${full.receipt.received_by_name} (rider receipt ${full.receipt.receipt_number})` : ''}
            </>
          )}
        </p>
      ) : null}
    </section>
  );
}

export interface PaymentActions {
  /** `pos.payment.take`. */
  canPay: boolean;
  /** Why Pay cannot be pressed now (e.g. "Open your shift to take payments"), or null. */
  payBlocked: string | null;
  canReprint: boolean;
  onPay: (order: PosOrder) => void;
  /** UI Counter 7: the Due window. */
  onDue?: (order: PosOrder) => void;
  print: (node: ReactNode) => void;
}

function PaymentBlock({
  order,
  actions,
  riderName,
  onUnpaidPrinted,
  onTaxLines,
}: {
  order: PosOrder;
  actions: PaymentActions;
  riderName?: string | undefined;
  /** POS-5 (6.15, M-3): the recorded print (time and total). */
  onUnpaidPrinted?: ((print: UnpaidPrint) => void) | undefined;
  /** The paid bill's tax per rate (Mahir 11.3); a stable function. */
  onTaxLines: (lines: TaxLine[] | undefined) => void;
}) {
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
        if (ignore) return;
        setBill(answer.bill);
        onTaxLines(answer.bill?.tax_lines);
      },
      () => {},
    );
    return () => {
      ignore = true;
    };
  }, [paid, order.id, billId, onTaxLines]);

  async function printUnpaidBill() {
    setBusy('bill');
    setProblem(null);
    try {
      // POS-5 (6.15): every unpaid-bill print goes through the recording route (M-3).
      const answer = await recordUnpaidPrint(order.id);
      actions.print(<BillReceipt receipt={answer.receipt} />);
      onUnpaidPrinted?.({ printed_at: answer.receipt.printed_at, total: answer.receipt.total });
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
      // POS-5 (13): a reprint of a refunded bill carries "REFUNDED" / "Refunded Rs 300 (Refund 12)".
      actions.print(<BillReceipt receipt={answer.receipt} refunds={answer.bill} />);
    } catch (error) {
      setProblem(describePosError(error));
    } finally {
      setBusy(null);
    }
  }

  // Mahir 1.4 (F-8): whenever the order has a token (a dine-in order without a table has one too).
  const tokenButton =
    order.token_no !== null ? (
      <Button size="sm" variant="ghost" onClick={() => actions.print(<TokenSlip token={order} />)}>
        <PrinterIcon className="h-4 w-4" /> Print token
      </Button>
    ) : null;
  const request = order.credit_request;
  const withRider = isHandoverBrief(order.rider_handover) ? order.rider_handover : null;
  const dueButton = actions.onDue && dueOffered(order, actions.canPay) ? (
    <Button size="sm" variant="secondary" className="self-start" onClick={() => actions.onDue?.(order)}>
      <LockIcon className="h-4 w-4" /> Due
    </Button>
  ) : null;

  return (
    <section aria-label="Payment" className="mt-4 flex flex-col gap-2 rounded-control border border-line px-3 py-3" data-testid="payment-block">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-[13px] font-bold uppercase tracking-wide text-ink-secondary">Payment</h3>
        <PaymentBadge state={order.payment_state} riderName={riderName} due={Boolean(order.in_due_since)} />
        <PendingApprovalBadge kind={order.pending_approval} />
      </div>
      {order.payment_state === 'CANCELLED' ? (
        <p className="rounded-control bg-danger-50 px-3 py-2 text-[13.5px] font-semibold text-danger-700" data-testid="detail-cancelled">
          Order cancelled — nothing to pay.
        </p>
      ) : order.payment_state === 'WRITTEN_OFF' ? (
        <p className="rounded-control bg-danger-50 px-3 py-2 text-[13.5px] font-semibold text-danger-700" data-testid="detail-written-off">
          Written off with the rider{riderName ? ` (${riderName})` : ''} — it can no longer be paid.
        </p>
      ) : order.payment_state === 'WITH_RIDER' ? (
        // POS-4 (3.8): an order out with a rider is paid only through his rider receipt.
        <>
        <p className="rounded-control bg-info-50 px-3 py-2 text-[13.5px] font-semibold text-info-700" data-testid="detail-with-rider">
          {withRider?.returned_at ? 'With' : 'Out with'} {riderName ?? withRider?.rider_name ?? 'a rider'}
          {withRider?.returned_at ? ` (wapas ${formatTime(withRider.returned_at)})` : ''}
          {/* QA MINOR-4 (22): what the rider collects (the slip's amount: bill total with the delivery charge). */}
          {withRider?.status === 'OUT' ? ` · Collect ${formatRs(withRider.amount_due)}` : ''} — the
          rider pays at any POS (Riders → Payment received).
        </p>
        {dueButton}
        </>
      ) : paid ? (
        <>
          <p className="text-[14px] font-semibold text-ink">
            Bill {billNumberText(order.bill ?? bill ?? { bill_number: null })} · {formatRs(order.bill?.total ?? bill?.total ?? order.items_total)}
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
              <Button onClick={() => actions.onPay(order)} disabled={actions.payBlocked !== null || order.pending_approval !== null} className="min-h-11">
                {order.payment_state === 'APPROVAL_PENDING' ? 'Pay by cash / card instead' : 'Pay'}
              </Button>
            ) : null}
            <Button size="sm" variant="secondary" onClick={() => void printUnpaidBill()} loading={busy === 'bill'}>
              <PrinterIcon className="h-4 w-4" /> Print bill (unpaid)
            </Button>
            {dueButton}
            {tokenButton}
          </div>
          {order.in_due_since ? (
            <p className="text-[12.5px] font-medium text-ink-secondary" data-testid="detail-due">
              {formatDateTime(order.in_due_since)} se Due orders mein.{order.rider_id ? ' Rider ki parchi wali raqam hi rahegi.' : ' Items, discount ya charge badalne ho to pehle Due se nikalein.'}
            </p>
          ) : null}
          {actions.canPay && actions.payBlocked ? <p className="text-[12.5px] font-medium text-warning-700">{actions.payBlocked}</p> : null}
          {actions.canPay && !actions.payBlocked && order.pending_approval !== null ? (
            <p className="text-[12.5px] font-medium text-warning-700">A request waits for an Owner / Manager: pay after the decision.</p>
          ) : null}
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
