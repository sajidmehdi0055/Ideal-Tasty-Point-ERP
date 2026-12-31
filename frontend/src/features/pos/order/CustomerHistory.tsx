import { useEffect, useState } from 'react';
import { Badge, Button, ErrorState, LoadingState, Modal } from '../../../design-system/components';
import { formatDate } from '../../../lib/format';
import { getCustomerHistory } from '../api';
import { LevelBadge } from '../customer-labels';
import { describePosError } from '../messages';
import { formatRs } from '../money';
import type { CounterCustomer, CustomerHistory as History, CustomerStats, HistoryOrder } from '../types';
import { ORDER_TYPE_LABELS } from './shared';

/**
 * Mahir 1.2 (mahir-1.2-customer-address-contract.md 3 A6, 6.5): the
 * FIRST ORDER / LAST ORDER / NO OF ORDERS row and the "Pichle orders" popup —
 * the stats and the last 3 orders, each with "Dobara order" (a new cart at
 * today's prices, built by the caller with repeat-order.ts).
 */
export function statsFigures(stats: CustomerStats): { first: string; last: string; count: string } {
  return {
    first: stats.first_order_at ? formatDate(stats.first_order_at) : '—',
    last: stats.last_order_at ? formatDate(stats.last_order_at) : '—',
    count: String(stats.order_count),
  };
}

/** The cart's stats row (the design's FIRST ORDER / LAST ORDER / NO OF ORDERS). Mahir 9.4: with the level and group, display only. */
export function CustomerStatsRow({ customer, compact = false }: { customer: Pick<CounterCustomer, 'stats' | 'level' | 'group_name'>; compact?: boolean }) {
  const figures = statsFigures(customer.stats);
  if (compact) {
    // UI Counter 3: the cart's one-line form (same words and figures).
    const cell = 'flex min-w-0 items-baseline gap-1.5';
    const figure = 'text-[12.5px] font-semibold tracking-normal tabular-nums text-ink';
    return (
      <div
        className="flex shrink-0 flex-wrap items-center gap-x-3.5 rounded-control bg-canvas-hover px-2.5 py-1 text-[11px] leading-4 font-bold tracking-[.03em] text-ink-secondary"
        data-testid="customer-stats"
      >
        <span className={cell}>
          FIRST ORDER <span className={figure}>{figures.first}</span>
        </span>
        <span className={cell}>
          LAST ORDER <span className={figure}>{figures.last}</span>
        </span>
        <span className={cell}>
          NO OF ORDERS <span className={figure}>{figures.count}</span>
          {customer.level || customer.group_name ? (
            <span className="flex min-w-0 items-center gap-1.5 text-[12px] font-semibold tracking-normal text-ink" data-testid="customer-labels">
              <LevelBadge level={customer.level} />
              {customer.group_name ? (
                <span className="min-w-0 truncate" title={customer.group_name}>
                  {customer.group_name}
                </span>
              ) : null}
            </span>
          ) : null}
        </span>
      </div>
    );
  }
  return (
    <div className="shrink-0 rounded-control bg-canvas-hover px-3 py-1.5" data-testid="customer-stats">
      <div className="grid grid-cols-3 text-[11.5px] leading-4 font-bold tracking-[.04em] text-ink-secondary">
        <span>FIRST ORDER</span>
        <span>LAST ORDER</span>
        <span>NO OF ORDERS</span>
      </div>
      <div className="grid grid-cols-3 text-[15px] leading-5 font-semibold tabular-nums text-ink">
        <span>{figures.first}</span>
        <span>{figures.last}</span>
        <span className="flex min-w-0 items-center gap-1.5">
          {figures.count}
          {customer.level || customer.group_name ? (
            <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-semibold" data-testid="customer-labels">
              <LevelBadge level={customer.level} />
              {customer.group_name ? (
                <span className="min-w-0 truncate" title={customer.group_name}>
                  {customer.group_name}
                </span>
              ) : null}
            </span>
          ) : null}
        </span>
      </div>
    </div>
  );
}

type HistoryState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; history: History };

/** A6: the customer's stats and last 3 orders, read once per customer (`retry` reads again); nothing is read without an id. */
export function useCustomerHistory(customerId: string | null): { state: HistoryState; retry: () => void } {
  const [answer, setAnswer] = useState<{ key: string; state: HistoryState } | null>(null);
  const [token, setToken] = useState(0);
  const key = `${customerId ?? ''}:${token}`;
  useEffect(() => {
    if (!customerId) return undefined;
    let ignore = false;
    getCustomerHistory(customerId).then(
      history => {
        if (!ignore) setAnswer({ key, state: { status: 'live', history } });
      },
      (failure: unknown) => {
        if (!ignore) setAnswer({ key, state: { status: 'error', message: describePosError(failure) } });
      },
    );
    return () => {
      ignore = true;
    };
  }, [customerId, key]);
  return { state: answer?.key === key ? answer.state : { status: 'loading' }, retry: () => setToken(value => value + 1) };
}

/**
 * CRM-6 (R-5): "Pichli dafa kaha tha" — the newest of the last orders that had a kitchen remark or an item
 * instruction: the remark, then `item: instruction` per line, joined by ", " (an order cancelled whole counts).
 */
export function lastSaid(orders: readonly HistoryOrder[]): { at: string; text: string } | null {
  for (const order of [...orders].sort((a, b) => b.created_at.localeCompare(a.created_at))) {
    const remark = (order.kitchen_remark ?? '').trim();
    const parts = [
      ...(remark ? [remark] : []),
      ...order.lines.filter(line => (line.instruction ?? '').trim() !== '').map(line => `${line.item_name}: ${(line.instruction ?? '').trim()}`),
    ];
    if (parts.length > 0) return { at: order.created_at, text: parts.join(', ') };
  }
  return null;
}

function itemsText(order: HistoryOrder): string {
  return order.lines
    .filter(line => line.line_kind !== 'DEAL_PART')
    .map(line => `${line.quantity} × ${line.item_name}${line.size_name && line.size_name !== 'Regular' ? ` ${line.size_name}` : ''}`)
    .join(', ');
}

export function CustomerHistoryPopup({
  customer,
  onRepeat,
  repeatNote,
  onClose,
}: {
  customer: CounterCustomer;
  /** "Dobara order" (absent while it cannot be used, e.g. adding to a sent order). */
  onRepeat: ((order: HistoryOrder) => void) | null;
  /** e.g. "The cart's 2 items will be replaced." */
  repeatNote: string | null;
  onClose: () => void;
}) {
  const { state, retry } = useCustomerHistory(customer.id);

  let body;
  if (state.status === 'loading') body = <LoadingState label="Pichle orders aa rahe hain…" rows={3} />;
  else if (state.status === 'error')
    body = (
      <ErrorState
        title="Pichle orders nahi mile"
        message={state.message}
        onRetry={retry}
      />
    );
  else {
    const figures = statsFigures(state.history.stats);
    body = (
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-3 gap-2 text-[13px] text-ink-secondary" data-testid="history-stats">
          <span>
            Pehla order
            <b className="block text-[15px] text-ink">{figures.first}</b>
          </span>
          <span>
            Aakhri order
            <b className="block text-[15px] text-ink">{figures.last}</b>
          </span>
          <span>
            Kul orders
            <b className="block text-[15px] text-ink">{figures.count}</b>
          </span>
        </div>
        {state.history.last_orders.length === 0 ? (
          <p className="rounded-control border border-line px-3 py-4 text-center text-[13.5px] text-ink-muted">Is customer ka abhi koi order nahi.</p>
        ) : (
          <ul className="flex flex-col gap-2" aria-label="Last orders">
            {state.history.last_orders.map(order => (
              <li key={order.order_id} className="flex items-center gap-3 rounded-[10px] border border-line px-3 py-2.5" data-testid={`history-order-${order.order_number}`}>
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] text-ink-secondary">
                    {formatDate(order.created_at)} · {ORDER_TYPE_LABELS[order.order_type]} · #{order.order_number}{' '}
                    {order.cancelled_whole ? <Badge tone="danger">Cancelled</Badge> : null}
                  </div>
                  <div className="text-[15px] font-semibold text-ink">{itemsText(order)}</div>
                </div>
                <b className="shrink-0 text-[15px] tabular-nums">{formatRs(order.items_total)}</b>
                {onRepeat ? (
                  <Button size="sm" onClick={() => onRepeat(order)}>
                    Dobara order
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <p className="text-[13px] text-ink-secondary">Dobara order aaj ki qeemat par naya order banata hai; qeemat badli ho to line par nishan aata hai.</p>
        {repeatNote && onRepeat && state.history.last_orders.length > 0 ? <p className="text-[13px] font-semibold text-warning-700">{repeatNote}</p> : null}
      </div>
    );
  }

  return (
    <Modal
      open
      size="medium"
      title={`Pichle orders · ${customer.name}`}
      onClose={onClose}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Band karein
        </Button>
      }
    >
      {body}
    </Modal>
  );
}
