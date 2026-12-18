import { useCallback, useEffect, useRef } from 'react';
import { Badge, Button, EmptyState, ErrorState, LoadingState, LoadMore, type BadgeTone } from '../../../design-system/components';
import { formatTime } from '../../../lib/format';
import { useLiveRows } from '../../../lib/live';
import { usePagedList } from '../../../lib/paging';
import { listCancellations } from '../api';
import { describePosError } from '../messages';
import { formatMoney, formatRs, fromPaisa, paisaOf } from '../money';
import { orderHandle, ORDER_TYPE_LABELS } from '../order/shared';
import type { OrderCancellationRow, SpareState } from '../types';

/**
 * Mahir parity 2.2 — the Orders board's "Cancelled" pill (docs/engineering/mahir-2-order-lists-contract.md 4):
 * the day's whole-order and line cancellations (`GET /api/pos/orders/cancellations?day_id=`, paged) with what was
 * cancelled, the amount, reason, who asked, who approved and each spare's state. Read only; the cancel rules stay
 * POS-5's. Live POS_ORDER rows re-read the list (debounced; the rows stay on screen meanwhile, ADR-0021).
 */
export const CANCELLED_PAGE_SIZE = 100;
const LIVE_DEBOUNCE_MS = 500;

const SPARE: Record<SpareState, { label: string; tone: BadgeTone }> = {
  WASTED: { label: 'Wasted', tone: 'danger' },
  USED: { label: 'Used', tone: 'success' },
  OPEN: { label: 'Open', tone: 'warning' },
  NONE: { label: 'No spare', tone: 'neutral' },
};
const SPARE_ORDER: SpareState[] = ['WASTED', 'OPEN', 'USED', 'NONE'];

/** "Whole order (3 lines)" or "2 x Pepsi, 1 x Raita". */
export function cancelledWhat(row: OrderCancellationRow): string {
  if (row.scope === 'ORDER') return `Whole order (${row.lines.length} line${row.lines.length === 1 ? '' : 's'})`;
  return row.lines.map(line => `${line.quantity} x ${line.label}`).join(', ');
}

/** The distinct spare states of a cancellation's lines (wasted first). */
export function spareStates(row: OrderCancellationRow): SpareState[] {
  const seen = new Set(row.lines.map(line => line.spare_state));
  return SPARE_ORDER.filter(state => seen.has(state));
}

/** The two small totals: cancellations and their amount; the spare wasted (Σ the amounts of WASTED lines). */
export function cancelledTotals(rows: readonly OrderCancellationRow[]): { count: number; amount: string; wasted: string } {
  let amount = 0n;
  let wasted = 0n;
  for (const row of rows) {
    amount += paisaOf(row.amount);
    for (const line of row.lines) if (line.spare_state === 'WASTED') wasted += paisaOf(line.amount);
  }
  return { count: rows.length, amount: fromPaisa(amount), wasted: fromPaisa(wasted) };
}

export function CancelledList({ dayId, onView }: { dayId: string | null; onView?: ((orderId: string) => void) | undefined }) {
  const key = dayId ?? 'newest';
  const list = usePagedList<OrderCancellationRow>(
    key,
    cursor => listCancellations({ ...(dayId ? { day_id: dayId } : {}), limit: CANCELLED_PAGE_SIZE, cursor }),
    describePosError,
  );
  const { retry } = list;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      retry();
    }, LIVE_DEBOUNCE_MS);
  }, [retry]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  useLiveRows('POS_ORDER', { onData: refresh, onReset: refresh });

  if (list.state.status === 'loading') return <LoadingState label="Loading cancellations…" rows={4} />;
  if (list.state.status === 'error') return <ErrorState title="Couldn't load the cancellations" message={list.state.message} onRetry={list.retry} />;
  const rows = list.state.rows;
  if (rows.length === 0) return <EmptyState title="Nothing cancelled" message="Cancelled orders and lines of the day appear here." />;
  const totals = cancelledTotals(rows);
  const cell = 'px-3 py-2 align-middle';
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto rounded-card border border-line">
        <table className="w-full border-collapse text-left text-[13px]" aria-label="Cancelled">
          <thead className="bg-canvas-sunken text-[12px] font-bold text-ink-muted">
            <tr>
              {['Order', 'Type', 'Token', 'What was cancelled', 'Amount', 'Reason', 'By', 'Approved by', 'Spare', 'Time', ''].map((label, index) => (
                <th key={index} scope="col" className={`border-b border-line px-3 py-2 ${label === 'Amount' ? 'text-right' : ''}`}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map(row => (
              <tr key={row.id} data-testid={`cancel-row-${row.id}`} className="hover:bg-canvas-hover">
                <td className={`${cell} font-bold text-ink`}>#{row.order_number}</td>
                <td className={cell}>{ORDER_TYPE_LABELS[row.order_type]}</td>
                <td className={cell}>{row.token_no !== null ? orderHandle({ order_type: row.order_type, token_no: row.token_no, table_name: null }) : '—'}</td>
                <td className={`${cell} text-ink`}>{cancelledWhat(row)}</td>
                <td className={`${cell} text-right font-bold tabular-nums text-ink`}>{formatMoney(row.amount)}</td>
                <td className={`${cell} text-ink-secondary`}>{row.reason}</td>
                <td className={cell}>{row.requested_by_name}</td>
                <td className={cell}>{row.approved_by_name ?? '—'}</td>
                <td className={cell}>
                  <span className="flex flex-wrap gap-1">
                    {spareStates(row).map(state => (
                      <Badge key={state} tone={SPARE[state].tone}>
                        {SPARE[state].label}
                      </Badge>
                    ))}
                  </span>
                </td>
                <td className={`${cell} tabular-nums`}>{formatTime(row.created_at)}</td>
                <td className={`${cell} text-right`}>
                  {onView ? (
                    <Button size="xs" variant="secondary" onClick={() => onView(row.order_id)} aria-label={`View order ${row.order_number}`}>
                      View
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {list.state.nextCursor ? <LoadMore noun="cancellations" state={list.state.more} onLoadMore={list.loadMore} /> : null}
      <div className="flex flex-wrap gap-2 text-[13px]" data-testid="cancelled-totals">
        <span className="rounded-control border border-line bg-canvas-sunken px-3 py-1.5 font-bold text-ink">
          Cancelled: {totals.count} · {formatRs(totals.amount)}
        </span>
        <span className="rounded-control border border-danger-600 bg-danger-50 px-3 py-1.5 font-bold text-danger-700">Spare wasted {formatRs(totals.wasted)}</span>
        {list.state.nextCursor ? <span className="self-center text-[12px] text-ink-muted">Of the rows loaded.</span> : null}
      </div>
    </div>
  );
}
