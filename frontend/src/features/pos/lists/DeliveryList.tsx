import { useCallback, useState, type ReactNode } from 'react';
import { Badge, Button, EmptyState, ErrorState, LoadingState, type BadgeTone } from '../../../design-system/components';
import { formatTime, minutesSince } from '../../../lib/format';
import { billNumberText, formatMoney, formatRs, paisaOf } from '../money';
import { ORDER_TYPE_LABELS, orderHandle, PaymentBadge, PendingApprovalBadge } from '../order/shared';
import { owesMoney, type Board } from '../order/use-board';
import { isHandoverBrief, type DeliveryArea, type OrderType, type PosOrder, type PosOrderRow, type RiderRow } from '../types';
import { CardLines, OrderCard, Timer, useOpenOrders } from './card-parts';
import { billPrintAllowed, riderAssignable, useOrderPrints } from './order-actions';
import { useMarkDelivered } from './delivered';
import { useOrderDetails } from './use-order-details';

/**
 * Mahir parity 2.7 — Delivery list (docs/requirements/mahir-parity/2.2-2.8-order-lists.md): one card per open
 * Delivery and Market Delivery order from the board the Counter follows live (and its detail, read again only when
 * the order changes): token, order and bill number, type, state (Kitchen / Ready / With rider / Late), customer and
 * phone and address as the order detail shows them, area, rider and his phone, items, discount, total, and a timer
 * against the area's return minutes (with a rider: since the hand-over, late after its `due_at`). The buttons are the
 * existing actions: Add items (before payment), Bill print, Rider chunein (hand-over) or Rider wapas (receive).
 * Part B (2.8, owner answer 4): "Delivered" on a card out with a rider (pos.delivery.handover, hand-over OUT and not
 * yet delivered); the delivered time shows after.
 */
const DELIVERY_TYPES: readonly OrderType[] = ['DELIVERY', 'MARKET_DELIVERY'];

export type DeliveryState = 'KITCHEN' | 'READY' | 'WITH_RIDER' | 'LATE';
export type DeliveryPill = 'ALL' | 'KITCHEN' | 'READY' | 'WITH_RIDER' | 'LATE';

const STATE: Record<DeliveryState, { label: string; tone: BadgeTone }> = {
  KITCHEN: { label: 'Kitchen', tone: 'warning' },
  READY: { label: 'Ready', tone: 'success' },
  WITH_RIDER: { label: 'With rider', tone: 'info' },
  LATE: { label: 'Late', tone: 'danger' },
};
const PILLS: { id: DeliveryPill; label: string }[] = [
  { id: 'ALL', label: 'All' },
  { id: 'KITCHEN', label: 'Kitchen' },
  { id: 'READY', label: 'Ready, no rider' },
  { id: 'WITH_RIDER', label: 'With rider' },
  { id: 'LATE', label: 'Late' },
];

/** Open: not yet out of the kitchen, still owing, or out with a rider (an order paid before the hand-over too). */
export function deliveryOpen(row: PosOrderRow, isOut: (orderId: string) => boolean): boolean {
  return row.kitchen_status !== 'DONE' || owesMoney(row.payment_state) || (row.rider_id !== null && isOut(row.id));
}

export interface DeliveryTiming {
  state: DeliveryState;
  minutes: number;
  /** The area's return minutes (the hand-over's once handed); null when unknown. */
  target: number | null;
}

/**
 * The card's state and timer. With a rider (hand-over OUT, or the row WITH_RIDER): minutes since the hand-over,
 * late after its `due_at`. Before: minutes since the order, late after the area's return minutes.
 */
export function deliveryTiming(row: PosOrderRow, order: PosOrder | undefined, areas: readonly DeliveryArea[], offsetMs: number, now: number): DeliveryTiming {
  const handover = order?.rider_handover;
  const out = (handover && handover.status === 'OUT') || row.payment_state === 'WITH_RIDER';
  if (out && isHandoverBrief(handover)) {
    const minutes = minutesSince(handover.handed_at, offsetMs, now);
    const late = Date.parse(handover.due_at) < now + offsetMs;
    return { state: late ? 'LATE' : 'WITH_RIDER', minutes, target: handover.return_minutes };
  }
  const area = order?.delivery_area ? areas.find(entry => entry.id === order.delivery_area?.id) : undefined;
  const minutes = minutesSince(row.created_at, offsetMs, now);
  if (out) return { state: 'WITH_RIDER', minutes, target: area?.return_minutes ?? null };
  const target = area?.return_minutes ?? null;
  const base: DeliveryState = row.kitchen_status === 'IN_KITCHEN' ? 'KITCHEN' : 'READY';
  return { state: target !== null && minutes >= target ? 'LATE' : base, minutes, target };
}

/** Which pill a card counts under ("Late" is its own; "Ready, no rider" only without a rider). */
function inPill(pill: DeliveryPill, timing: DeliveryTiming, row: PosOrderRow): boolean {
  if (pill === 'ALL') return true;
  if (pill === 'LATE') return timing.state === 'LATE';
  if (pill === 'WITH_RIDER') return timing.state === 'WITH_RIDER' || (timing.state === 'LATE' && row.rider_id !== null);
  if (pill === 'READY') return row.kitchen_status !== 'IN_KITCHEN' && row.rider_id === null && timing.state !== 'WITH_RIDER';
  return row.kitchen_status === 'IN_KITCHEN';
}

export function DeliveryList({
  board,
  now,
  offsetMs,
  areas,
  rider,
  isOut,
  canAddItems,
  onAddItems,
  canReprint,
  print,
  onRider,
  onRiderBack,
  canMarkDelivered = false,
  onView,
}: {
  board: Board;
  now: number;
  offsetMs: number;
  areas: readonly DeliveryArea[];
  /** The rider of an id (`pos.rider.view`; undefined without). */
  rider: (id: string) => RiderRow | undefined;
  /** The order is OUT with a rider (the hand-overs read with pos.rider.view; always false without). */
  isOut: (orderId: string) => boolean;
  /** `pos.order.create`. */
  canAddItems: boolean;
  onAddItems: (order: PosOrder) => void;
  canReprint: boolean;
  print: (node: ReactNode) => void;
  /** `pos.delivery.handover` with `pos.rider.view` (absent otherwise). */
  onRider?: ((row: PosOrderRow) => void) | undefined;
  /** `pos.rider.view`: the receive dialog of the rider (absent otherwise). */
  onRiderBack?: ((rider: { id: string; name: string }) => void) | undefined;
  /** `pos.delivery.handover` (with pos.rider.view): the Delivered button. */
  canMarkDelivered?: boolean;
  onView: (row: PosOrderRow) => void;
}) {
  const open = useCallback((row: PosOrderRow) => deliveryOpen(row, isOut), [isOut]);
  const rows = useOpenOrders(board, DELIVERY_TYPES, open, true);
  const details = useOrderDetails(rows);
  const prints = useOrderPrints(print);
  const [pill, setPill] = useState<DeliveryPill>('ALL');
  // Delivered answers shown at once (the order's live row re-reads the detail too).
  const [delivered, setDelivered] = useState<ReadonlyMap<string, string>>(() => new Map());
  const deliver = useMarkDelivered(handover => {
    if (handover.delivered_at) setDelivered(current => new Map(current).set(handover.id, handover.delivered_at!));
  });

  const cards = rows.map(row => {
    const order = details.detail(row.id);
    return { row, order, timing: deliveryTiming(row, order, areas, offsetMs, now) };
  });
  const counts = Object.fromEntries(PILLS.map(entry => [entry.id, cards.filter(card => inPill(entry.id, card.timing, card.row)).length])) as Record<DeliveryPill, number>;
  const shown = cards.filter(card => inPill(pill, card.timing, card.row));

  let body;
  if (rows.length === 0 && board.unpaidState.status !== 'live' && board.unpaidState.status !== 'error') {
    body = <LoadingState label="Loading delivery orders…" rows={3} />;
  } else if (shown.length === 0) {
    body = <EmptyState title={pill === 'ALL' ? 'No delivery order open' : 'No order here'} message="Open delivery orders appear here by themselves." />;
  } else {
    body = (
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {shown.map(({ row, order, timing }) => {
          const handle = orderHandle(row);
          const handover = order?.rider_handover;
          const riderId = row.rider_id ?? handover?.rider_id ?? null;
          const riderRow = riderId ? rider(riderId) : undefined;
          const riderName = riderRow?.name ?? (isHandoverBrief(handover) ? handover.rider_name : undefined);
          const out = timing.state === 'WITH_RIDER' || (timing.state === 'LATE' && riderId !== null);
          const late = timing.state === 'LATE';
          const discount = order ? paisaOf(order.figures.discount_total) : 0n;
          const brief = isHandoverBrief(handover) ? handover : null;
          const deliveredAt = brief ? (brief.delivered_at ?? delivered.get(brief.id) ?? null) : null;
          return (
            <OrderCard key={row.id} late={late} testId={`delivery-card-${row.id}`} label={`${handle} · #${row.order_number}`}>
              <div className="flex items-start justify-between gap-2">
                <button type="button" onClick={() => onView(row)} className="min-w-0 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus">
                  <span className="block text-[16px] font-extrabold text-ink">{handle}</span>
                  <span className="block text-[12px] text-ink-muted">
                    #{row.order_number}
                    {order?.bill ? ` · ${billNumberText(order.bill, 'B-')}` : ''} · {ORDER_TYPE_LABELS[row.order_type]}
                  </span>
                </button>
                <Badge tone={STATE[timing.state].tone} dot>
                  {STATE[timing.state].label}
                </Badge>
              </div>
              <div className="flex flex-col gap-0.5 text-[12.5px] text-ink-secondary">
                {row.customer_name || order?.customer_phone ? (
                  <span className="font-semibold text-ink">{[row.customer_name, order?.customer_phone].filter(Boolean).join(' · ')}</span>
                ) : null}
                {order?.delivery_address || order?.delivery_area ? (
                  <span>{[order.delivery_address, order.delivery_area ? `Area: ${order.delivery_area.name}` : null].filter(Boolean).join(' · ')}</span>
                ) : null}
                <span data-testid="delivery-rider">
                  Rider: {riderName ? [riderName, riderRow?.phone].filter(Boolean).join(' · ') : riderId ? 'Rider' : '—'}
                </span>
                {deliveredAt ? (
                  <span className="font-semibold text-success-700" data-testid="delivery-delivered">
                    Delivered {formatTime(deliveredAt)}
                  </span>
                ) : null}
              </div>
              {order ? (
                <CardLines order={order} withState={false} />
              ) : details.failed(row.id) ? (
                <ErrorState title="Couldn't load the items" message="They load again with the next change." />
              ) : (
                <p className="text-[12.5px] text-ink-muted">Loading items…</p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2">
                <span className="text-[12.5px] text-ink-secondary">Discount {discount > 0n && order ? `-${formatMoney(order.figures.discount_total)}` : '0'}</span>
                <span className="text-[15px] font-extrabold tabular-nums text-ink">{formatRs(order?.figures.bill_total ?? row.items_total)}</span>
                <Timer minutes={timing.minutes} late={late} target={timing.target} />
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <PaymentBadge state={row.payment_state} riderName={riderName} />
                <PendingApprovalBadge kind={row.pending_approval} />
              </div>
              <div className="flex flex-wrap gap-1.5">
                {canAddItems && order && row.kitchen_status !== 'DONE' && row.payment_state === 'UNPAID' ? (
                  <Button size="xs" variant="secondary" onClick={() => onAddItems(order)} aria-label={`Add items: ${handle}`}>
                    + Items
                  </Button>
                ) : null}
                {billPrintAllowed(row, canReprint) ? (
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() => void prints.printBill(row)}
                    loading={prints.busy === `bill-${row.id}`}
                    disabled={prints.busy !== null}
                    aria-label={`Bill print: ${handle}`}
                  >
                    Bill print
                  </Button>
                ) : null}
                {onRider && !out && riderAssignable(row) ? (
                  <Button size="xs" onClick={() => onRider(row)} aria-label={`Rider chunein: ${handle}`}>
                    Rider chunein
                  </Button>
                ) : null}
                {canMarkDelivered && brief && brief.status === 'OUT' && !deliveredAt ? (
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() => void deliver.mark(brief.id, handle)}
                    loading={deliver.busyId === brief.id}
                    disabled={deliver.busyId !== null}
                    aria-label={`Delivered: ${handle}`}
                  >
                    Delivered
                  </Button>
                ) : null}
                {onRiderBack && out && riderId && riderName ? (
                  <Button size="xs" onClick={() => onRiderBack({ id: riderId, name: riderName })} aria-label={`Rider wapas: ${handle}`}>
                    Rider wapas
                  </Button>
                ) : null}
              </div>
            </OrderCard>
          );
        })}
      </div>
    );
  }

  return (
    <section aria-label="Delivery list" className="flex flex-col gap-3 rounded-card border border-line bg-canvas p-3 shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-2 text-[16px] font-extrabold text-ink">Delivery</h2>
        <div role="tablist" aria-label="Delivery list" className="flex flex-wrap gap-1.5">
          {PILLS.map(entry => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={pill === entry.id}
              onClick={() => setPill(entry.id)}
              className={`min-h-9 rounded-full border px-4 text-[13.5px] font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
                pill === entry.id
                  ? entry.id === 'LATE'
                    ? 'border-danger-600 bg-danger-50 text-danger-700'
                    : 'border-action bg-action text-on-action'
                  : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
              }`}
            >
              {entry.label} <span className="tabular-nums">({counts[entry.id]})</span>
            </button>
          ))}
        </div>
      </div>
      {body}
      <p className="text-[12px] text-ink-muted">Target = the area's return minutes. With a rider the timer runs from the hand-over and turns red after its due time.</p>
      {prints.overlay}
    </section>
  );
}
