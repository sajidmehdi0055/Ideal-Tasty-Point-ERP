import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Badge, Button, EmptyState, ErrorState, LoadingState, type BadgeTone } from '../../../design-system/components';
import { formatTime, minutesSince } from '../../../lib/format';
import { useLiveRows } from '../../../lib/live';
import { getDispatcher, listHandoverCandidates } from '../api';
import { CUSTOMER_DELIVERY_TEXT, describePosError } from '../messages';
import { formatRs, paisaOf } from '../money';
import { orderHandle, ORDER_TYPE_LABELS } from '../order/shared';
import type { Dispatcher as DispatcherData, DispatcherOrder, DispatcherRider, PosOrderRow } from '../types';
import { OrderCard } from './card-parts';
import { telHref, useMarkDelivered, whatsappHref } from './delivered';
import { useOrderPrints, useRiderSlipPrint } from './order-actions';

/**
 * Mahir parity 2.8 — Dispatcher (docs/requirements/mahir-parity/2.2-2.8-order-lists.md; contract
 * docs/engineering/mahir-2-order-lists-contract.md, owner answer 4): the business day's riders (GET
 * /api/pos/dispatcher, pos.rider.view), each with an order card per hand-over and its times (order, ready, out,
 * delivered, back, round trip, late minutes), and the delivery orders Ready and waiting for a rider (the existing
 * hand-over candidates). Buttons: Call (tel:), WhatsApp (wa.me, no message), Bill (the existing reprint, or the
 * rider slip while out unpaid), Delivered (pos.delivery.handover, out and not yet delivered), Paisay lo (the existing
 * receive dialog), on the rider's head "Rider wapas" (UI Counter 8: his return, no money) and Rider out (the existing hand-over dialog). Live POS_RIDER / POS_ORDER rows re-read both lists
 * (debounced) — never a page reload (ADR-0021).
 */
export const DISPATCHER_LIVE_DEBOUNCE_MS = 400;

const STATE: Record<DispatcherRider['state'], { label: string; tone: BadgeTone }> = {
  LATE: { label: 'Late', tone: 'danger' },
  OUT: { label: 'Out', tone: 'info' },
  BACK: { label: 'Back', tone: 'success' },
};

const time = (iso: string | null) => (iso ? formatTime(iso) : '—');
const minutes = (value: number | null) => (value === null ? '—' : `${value} min`);
const handleOf = (order: DispatcherOrder) => orderHandle({ order_type: order.order_type, token_no: order.token_no, table_name: null });

/** The money line of a hand-over: what it is worth and how it is settled. */
function moneyNote(order: DispatcherOrder): { text: string; tone: string } {
  if (order.status === 'CANCELLED') return { text: 'Cancelled', tone: 'text-danger-700' };
  if (order.status === 'WRITTEN_OFF') return { text: 'Written off', tone: 'text-danger-700' };
  if (order.status === 'DUE') return { text: 'Due orders mein', tone: 'text-warning-700' };
  if (paisaOf(order.credit_amount) > 0n) return { text: `Udhaar ${formatRs(order.credit_amount)}`, tone: 'text-info-700' };
  if (order.paid_before) return { text: 'Paid', tone: 'text-success-700' };
  if (order.status === 'SETTLED') return { text: 'Received', tone: 'text-success-700' };
  return { text: `Collect ${formatRs(order.to_collect)}`, tone: 'text-warning-700' };
}

/** "+8 min late" (red) / "On time". */
function lateNote(order: DispatcherOrder): ReactNode {
  if (order.late_minutes === null) return null;
  if (order.late || order.late_minutes > 0) {
    return (
      <span className="whitespace-nowrap text-[13px] font-bold tabular-nums text-danger-700" data-testid="dispatch-late">
        +{Math.max(1, order.late_minutes)} min late
      </span>
    );
  }
  return (
    <span className="whitespace-nowrap text-[13px] font-bold text-success-700" data-testid="dispatch-late">
      On time
    </span>
  );
}

export function Dispatcher({
  dayId,
  now,
  offsetMs,
  canMarkDelivered,
  canReprint,
  print,
  receiptText,
  onRiderOut,
  onRiderBack,
  onReturn,
  riders = [],
}: {
  /** Mahir 1.11 (F-6): the POS_RIDER rows, to name a waiting order's planned rider ("Rider tay: Asif"). */
  riders?: readonly { id: string; name: string }[];
  /** The OPEN business day (null: the server's OPEN day). */
  dayId: string | null;
  now: number;
  offsetMs: number;
  /** `pos.delivery.handover`. */
  canMarkDelivered: boolean;
  /** `pos.bill.reprint` (a paid order's bill is the counted reprint). */
  canReprint: boolean;
  print: (node: ReactNode) => void;
  receiptText: { header: string | null; footer: string | null };
  /** `pos.delivery.handover`: the hand-over dialog for a waiting order (absent otherwise). */
  onRiderOut?: ((row: PosOrderRow) => void) | undefined;
  /** The receive dialog of a rider. */
  onRiderBack: (rider: { id: string; name: string }) => void;
  /** `pos.delivery.handover`: the window "Rider wapas". */
  onReturn?: ((rider: { id: string; name: string }) => void) | undefined;
}) {
  const prints = useOrderPrints(print);
  const printRiderSlip = useRiderSlipPrint(print, receiptText);
  const [state, setState] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; data: DispatcherData }>({ status: 'loading' });
  const [waiting, setWaiting] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; rows: PosOrderRow[] }>({ status: 'loading' });
  const [token, setToken] = useState(0);

  useEffect(() => {
    let ignore = false;
    getDispatcher(dayId).then(
      data => !ignore && setState({ status: 'live', data }),
      // A failed re-read keeps the cards shown; only the first read shows the error.
      (error: unknown) => !ignore && setState(current => (current.status === 'live' ? current : { status: 'error', message: describePosError(error) })),
    );
    listHandoverCandidates().then(
      rows => !ignore && setWaiting({ status: 'live', rows }),
      (error: unknown) => !ignore && setWaiting(current => (current.status === 'live' ? current : { status: 'error', message: describePosError(error) })),
    );
    return () => {
      ignore = true;
    };
  }, [dayId, token]);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      setToken(value => value + 1);
    }, DISPATCHER_LIVE_DEBOUNCE_MS);
  }, []);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  useLiveRows('POS_RIDER', { onData: refresh, onReset: refresh });
  useLiveRows('POS_ORDER', { onData: refresh, onReset: refresh });

  const deliver = useMarkDelivered(handover =>
    setState(current =>
      current.status !== 'live'
        ? current
        : {
            status: 'live',
            data: {
              ...current.data,
              riders: current.data.riders.map(rider => ({
                ...rider,
                orders: rider.orders.map(order =>
                  order.handover_id === handover.id ? { ...order, delivered_at: handover.delivered_at, delivered_by_name: handover.delivered_by_name } : order,
                ),
              })),
            },
          },
    ),
  );

  function orderCard(rider: DispatcherRider, order: DispatcherOrder) {
    const handle = handleOf(order);
    const money = moneyNote(order);
    const tel = telHref(order.customer_phone);
    const whatsapp = whatsappHref(order.customer_phone);
    const paid = order.paid_before || order.status === 'SETTLED';
    const out = order.status === 'OUT';
    // Paid before he left: nothing to collect, the receive dialog only ends his slip (the word of the Delivery list).
    const takes = order.paid_before ? 'Rider enter' : 'Paisay lo';
    const late = out ? order.late : (order.late_minutes ?? 0) > 0;
    return (
      <OrderCard key={order.handover_id} late={late} testId={`dispatch-order-${order.handover_id}`} label={`${handle} · #${order.order_number}`}>
        <div className="flex items-start justify-between gap-2">
          <span className="min-w-0">
            <span className="block text-[15px] font-extrabold text-ink">
              {handle} <span className="text-[12px] font-semibold text-ink-muted">#{order.order_number}</span>
            </span>
            <span className="block break-words text-[12.5px] text-ink-secondary">
              {[order.customer_name, order.area.name].filter(Boolean).join(' · ')}
              {order.order_type !== 'DELIVERY' ? ` · ${ORDER_TYPE_LABELS[order.order_type]}` : ''}
            </span>
            {order.delivery_address ? (
              <span className="block break-words text-[12.5px] text-ink-secondary" data-testid="dispatch-address">
                {order.delivery_address}
              </span>
            ) : null}
            {order.carried ? <span className="block text-[12px] font-semibold text-warning-700">From an earlier day</span> : null}
          </span>
          {lateNote(order)}
        </div>
        <dl className="grid grid-cols-3 gap-x-3 gap-y-1 text-[12.5px]" data-testid="dispatch-times">
          {(
            [
              ['OT', time(order.placed_at)],
              ['Ready', time(order.ready_at)],
              ['Out', time(order.handed_at)],
              ['Delivered', time(order.delivered_at)],
              ['Back', time(order.back_at)],
              ['Round', minutes(order.round_trip_minutes)],
            ] as const
          ).map(([label, value]) => (
            <div key={label} className="flex flex-col">
              <dt className="text-[11px] font-semibold text-ink-muted">{label}</dt>
              <dd className="font-bold tabular-nums text-ink" data-time={label}>
                {value}
              </dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2">
          <span className="text-[15px] font-extrabold tabular-nums text-ink">{formatRs(order.amount)}</span>
          <span className={`text-[12.5px] font-bold ${money.tone}`} data-testid="dispatch-money">
            {money.text}
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {tel ? (
            <a href={tel} aria-label={`Call: ${handle}`} className="inline-flex min-h-8 items-center rounded-control border border-line-strong px-2.5 text-[12.5px] font-semibold text-ink hover:bg-canvas-hover">
              Call
            </a>
          ) : null}
          {whatsapp ? (
            <a
              href={whatsapp}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`WhatsApp: ${handle}`}
              className="inline-flex min-h-8 items-center rounded-control border border-line-strong px-2.5 text-[12.5px] font-semibold text-ink hover:bg-canvas-hover"
            >
              WhatsApp
            </a>
          ) : null}
          {paid && order.status !== 'CANCELLED' && order.status !== 'WRITTEN_OFF' ? (
            canReprint ? (
              <Button
                size="xs"
                variant="secondary"
                onClick={() => void prints.printBill({ id: order.order_id, payment_state: 'PAID', order_type: order.order_type, token_no: order.token_no, table_name: null, order_number: order.order_number })}
                loading={prints.busy === `bill-${order.order_id}`}
                disabled={prints.busy !== null}
                aria-label={`Bill print: ${handle}`}
              >
                Bill
              </Button>
            ) : null
          ) : out ? (
            <Button size="xs" variant="secondary" onClick={() => void printRiderSlip(order.slip_id, `slip ${order.slip_number}`)} aria-label={`Rider slip print: ${handle}`}>
              Slip
            </Button>
          ) : null}
          {canMarkDelivered && out && !order.delivered_at && !order.back_at ? (
            <Button
              size="xs"
              onClick={() => void deliver.mark(order.handover_id, handle)}
              loading={deliver.busyId === order.handover_id}
              disabled={deliver.busyId !== null}
              aria-label={`Delivered: ${handle}`}
            >
              Delivered
            </Button>
          ) : null}
          {out ? (
            <Button size="xs" variant="secondary" onClick={() => onRiderBack({ id: rider.rider.id, name: rider.rider.name })} aria-label={`${takes}: ${handle}`}>
              {takes}
            </Button>
          ) : null}
        </div>
      </OrderCard>
    );
  }

  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading the dispatcher…" rows={4} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load the dispatcher" message={state.message} onRetry={() => setToken(value => value + 1)} />;
  else if (state.data.riders.length === 0) body = <EmptyState title="No rider out today" message="Riders appear here with their first hand-over of the day." />;
  else
    body = (
      <div className="flex flex-col gap-3">
        {state.data.riders.map(rider => (
          <section
            key={rider.rider.id}
            aria-label={`Rider ${rider.rider.name}`}
            data-testid={`dispatch-rider-${rider.rider.id}`}
            className={`flex flex-col gap-2 rounded-card border p-3 ${rider.state === 'LATE' ? 'border-danger-600' : 'border-line'} bg-canvas-sunken`}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[15px] font-extrabold text-ink">{rider.rider.name}</span>
              <span className="tabular-nums text-[13px] text-ink-secondary">{rider.rider.phone}</span>
              <Badge tone={STATE[rider.state].tone} dot>
                {STATE[rider.state].label}
              </Badge>
              {onReturn && rider.state !== 'BACK' ? (
                <Button size="xs" variant="secondary" onClick={() => onReturn({ id: rider.rider.id, name: rider.rider.name })} aria-label={`Rider wapas: ${rider.rider.name}`}>
                  Rider wapas ✓
                </Button>
              ) : null}
              <span className="ml-auto text-[12.5px] text-ink-secondary" data-testid="dispatch-rider-figures">
                Avg {minutes(rider.avg_round_trip_minutes)} · {rider.trips} trips · with him {formatRs(rider.outstanding)}
              </span>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">{rider.orders.map(order => orderCard(rider, order))}</div>
          </section>
        ))}
      </div>
    );

  let waitingBody;
  if (waiting.status === 'loading') waitingBody = <p className="text-[12.5px] text-ink-muted">Loading…</p>;
  else if (waiting.status === 'error') waitingBody = <p className="text-[12.5px] text-danger-700">{waiting.message}</p>;
  else if (waiting.rows.length === 0) waitingBody = <p className="text-[12.5px] text-ink-muted">No order is waiting for a rider.</p>;
  else
    waitingBody = (
      <ul className="flex flex-col divide-y divide-line" aria-label="Waiting for a rider">
        {waiting.rows.map(row => (
          <li key={row.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 py-1.5 text-[13px]" data-testid={`dispatch-waiting-${row.id}`}>
            <span className="font-bold text-ink">{orderHandle(row)}</span>
            <span className="flex-1 text-ink-secondary">#{row.order_number}</span>
            {row.planned_rider_id ? (
              <span className="shrink-0 font-semibold text-info-700" data-testid="dispatch-plan">
                {CUSTOMER_DELIVERY_TEXT.planLabel(riders.find(rider => rider.id === row.planned_rider_id)?.name ?? '—')}
              </span>
            ) : null}
            <span className="tabular-nums text-ink-secondary">{minutesSince(row.created_at, offsetMs, now)} min</span>
            {onRiderOut ? (
              <Button size="xs" onClick={() => onRiderOut(row)} aria-label={`Rider out: ${orderHandle(row)}`}>
                Rider out
              </Button>
            ) : null}
            {/* A line of its own: beside the button the name was cut after a few letters. */}
            {row.customer_name ? <span className="basis-full break-words text-ink-secondary">{row.customer_name}</span> : null}
          </li>
        ))}
      </ul>
    );

  const head = state.status === 'live' ? state.data : null;
  return (
    <section aria-label="Dispatcher" className="flex flex-col gap-3 rounded-card border border-line bg-canvas p-3 shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto min-w-0">
          <h2 className="text-[16px] font-extrabold text-ink">Dispatcher</h2>
          {head ? (
            <p className="text-[12.5px] text-ink-secondary" data-testid="dispatch-head">
              Avg delivery {minutes(head.avg_delivery_minutes)}
              {head.delivered_count > 0 ? ` (${head.delivered_count} delivered)` : ''} · {head.riders_out} riders out · {head.riders_back} back
            </p>
          ) : null}
        </div>
      </div>
      <p className="text-[12px] text-ink-muted" data-testid="dispatch-legend">
        OT = order time · Ready = kitchen ready · Out = rider left · Delivered = marked delivered · Back = rider back · Round = out to back · Avg = the rider's average round
      </p>
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_320px]">
        {body}
        <aside aria-label="Ready, rider ka intezar" className="flex flex-col gap-2 self-start rounded-card border border-line p-3">
          <h3 className="text-[14px] font-extrabold text-ink">Ready, rider ka intezar{waiting.status === 'live' ? ` (${waiting.rows.length})` : ''}</h3>
          {waitingBody}
        </aside>
      </div>
      {prints.overlay}
    </section>
  );
}
