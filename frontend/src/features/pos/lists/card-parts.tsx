import { useEffect, useMemo, type ReactNode } from 'react';
import { owesMoney, type Board } from '../order/use-board';
import { KitchenStatusBadge } from '../order/shared';
import type { KitchenStatus, OrderType, PosOrder, PosOrderRow } from '../types';

/** Shared bits of the Dine-in and Delivery card lists (Mahir 2.6, 2.7). */

/**
 * The open orders of some types from the board the Counter already follows live: In kitchen, Ready, and the
 * Unpaid / Done rows (loaded once here if the board has not yet). Cancelled and written-off orders are left out;
 * `open` decides the rest. Oldest first.
 */
export function useOpenOrders(board: Board, types: readonly OrderType[], open: (row: PosOrderRow) => boolean, withDone = false): PosOrderRow[] {
  const { unpaidState, loadUnpaid, doneState, loadDone } = board;
  useEffect(() => {
    if (unpaidState.status === 'idle') loadUnpaid();
  }, [unpaidState.status, loadUnpaid]);
  useEffect(() => {
    if (withDone && doneState.status === 'idle') loadDone();
  }, [withDone, doneState.status, loadDone]);
  return useMemo(() => {
    const byId = new Map<string, PosOrderRow>();
    for (const row of [...board.inKitchen, ...board.ready, ...board.unpaid, ...(withDone ? board.done : [])]) {
      if (!types.includes(row.order_type)) continue;
      if (row.payment_state === 'CANCELLED' || row.payment_state === 'WRITTEN_OFF') continue;
      if (!open(row)) continue;
      byId.set(row.id, row);
    }
    return [...byId.values()].sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1));
  }, [board.inKitchen, board.ready, board.unpaid, board.done, types, open, withDone]);
}

/** Still being served or still owing: kitchen not done, or money still due (an order put in Due orders is settled with the guest; floor-sql.ts `running`). */
export function stillOpen(row: PosOrderRow): boolean {
  return row.kitchen_status !== 'DONE' || (owesMoney(row.payment_state) && !row.in_due_since);
}

/** A line's kitchen state for the card: its own (a deal from its parts); a done order's lines are Done. */
function lineState(order: PosOrder, line: PosOrder['lines'][number]): KitchenStatus {
  if (order.kitchen_status === 'DONE') return 'DONE';
  if (line.kind === 'DEAL') {
    const parts = order.lines.filter(part => part.parent_line_id === line.id && part.left_quantity > 0);
    return parts.length > 0 && parts.every(part => part.status === 'READY') ? 'READY' : 'IN_KITCHEN';
  }
  return line.status === 'READY' ? 'READY' : 'IN_KITCHEN';
}

/** The order's lines still on it (not deal parts, not fully cancelled), each with its kitchen state. */
export function CardLines({ order, withState = true }: { order: PosOrder; withState?: boolean }) {
  const lines = order.lines.filter(line => line.parent_line_id === null && line.left_quantity > 0);
  if (lines.length === 0) return <p className="text-[12.5px] text-ink-muted">No items left.</p>;
  return (
    <ul className="flex flex-col gap-1" aria-label="Items">
      {lines.map(line => (
        <li key={line.id} className="flex items-center justify-between gap-2 text-[13px] text-ink">
          <span className="min-w-0 truncate">
            {line.left_quantity} x {line.item_name}
            {line.size_name ? <span className="text-ink-muted"> ({line.size_name})</span> : null}
          </span>
          {withState ? <KitchenStatusBadge status={lineState(order, line)} /> : null}
        </li>
      ))}
    </ul>
  );
}

/** A card of the lists; a late order gets a red border. */
export function OrderCard({ late, testId, label, children }: { late: boolean; testId: string; label: string; children: ReactNode }) {
  return (
    <article
      aria-label={label}
      data-testid={testId}
      data-late={late || undefined}
      className={`flex flex-col gap-2 rounded-card border bg-canvas p-3 shadow-card ${late ? 'border-danger-600' : 'border-line'}`}
    >
      {children}
    </article>
  );
}

/** "12 min" in green, red once late. */
export function Timer({ minutes, late, target }: { minutes: number; late: boolean; target?: number | null | undefined }) {
  return (
    <span className={`whitespace-nowrap text-[13px] font-bold tabular-nums ${late ? 'text-danger-700' : 'text-success-700'}`} data-testid="card-timer">
      {minutes} min{target !== undefined && target !== null ? ` / ${target} min` : ''}
    </span>
  );
}
