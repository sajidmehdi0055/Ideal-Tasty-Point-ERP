import { useMemo, useState, type ReactNode } from 'react';
import { Badge, Button, EmptyState, ErrorState, LoadingState, Select } from '../../../design-system/components';
import { minutesSince } from '../../../lib/format';
import { formatRs, fromPaisa, paisaOf } from '../money';
import { orderHandle, PaymentBadge, PendingApprovalBadge } from '../order/shared';
import { owesMoney, type Board } from '../order/use-board';
import type { OrderType, PosOrder, PosOrderRow } from '../types';
import { CardLines, OrderCard, stillOpen, Timer, useOpenOrders } from './card-parts';
import { billPrintAllowed, receivable, useOrderPrints } from './order-actions';
import { useOrderDetails } from './use-order-details';

/**
 * Mahir parity 2.6 — Dine-in list (docs/requirements/mahir-parity/2.2-2.8-order-lists.md): one card per open
 * dine-in order (kitchen not done, or not yet paid) from the board the Counter follows live: table (or "No table"),
 * order number, token, waiter and covers, minutes running (red after the kitchen's `late_after_minutes`), the
 * items with their kitchen state, the total and the payment state. The buttons are the existing actions with their
 * existing rules: Add items (before payment), Bill print, Pay (pay later), Done (hand-over of a Ready order).
 */
const DINE_IN: readonly OrderType[] = ['DINE_IN'];

export function DineInList({
  board,
  now,
  offsetMs,
  lateAfterMinutes,
  canAddItems,
  onAddItems,
  canReprint,
  print,
  canPay,
  onPay,
  canDone,
  doneBusyId,
  onDone,
  onView,
}: {
  board: Board;
  now: number;
  offsetMs: number;
  lateAfterMinutes: number;
  /** `pos.order.create`. */
  canAddItems: boolean;
  onAddItems: (order: PosOrder) => void;
  canReprint: boolean;
  print: (node: ReactNode) => void;
  /** `pos.payment.take` and an open shift. */
  canPay: boolean;
  onPay: (row: PosOrderRow) => void;
  /** `pos.order.done`. */
  canDone: boolean;
  doneBusyId: string | null;
  onDone: (row: PosOrderRow) => void;
  onView: (row: PosOrderRow) => void;
}) {
  const rows = useOpenOrders(board, DINE_IN, stillOpen);
  const details = useOrderDetails(rows);
  const prints = useOrderPrints(print);
  const [waiter, setWaiter] = useState('');
  const waiters = useMemo(() => {
    const names = new Map<string, string>();
    for (const row of rows) if (row.waiter_id && row.waiter_name) names.set(row.waiter_id, row.waiter_name);
    return [...names].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [rows]);
  const shown = waiter ? rows.filter(row => row.waiter_id === waiter) : rows;
  const covers = shown.reduce((sum, row) => sum + (row.covers ?? 0), 0);
  const due = shown.reduce((sum, row) => {
    const order = details.detail(row.id);
    return owesMoney(row.payment_state) ? sum + paisaOf(order?.figures.bill_total ?? row.items_total) : sum;
  }, 0n);

  let body;
  if (rows.length === 0 && board.unpaidState.status !== 'live' && board.unpaidState.status !== 'error') {
    body = <LoadingState label="Loading dine-in orders…" rows={3} />;
  } else if (shown.length === 0) {
    body = <EmptyState title="No dine-in order running" message="Open dine-in orders appear here by themselves." />;
  } else {
    body = (
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
        {shown.map(row => {
          const order = details.detail(row.id);
          const minutes = minutesSince(row.created_at, offsetMs, now);
          const late = row.kitchen_status !== 'DONE' && minutes >= lateAfterMinutes;
          const handle = row.table_name ? orderHandle(row) : 'No table';
          const name = orderHandle(row);
          return (
            <OrderCard key={row.id} late={late} testId={`dine-card-${row.id}`} label={`${handle} · #${row.order_number}`}>
              <div className="flex items-start justify-between gap-2">
                <button type="button" onClick={() => onView(row)} className="min-w-0 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus">
                  <span className="block text-[16px] font-extrabold text-ink">{handle}</span>
                  <span className="block text-[12px] text-ink-muted">
                    #{row.order_number}
                    {row.token_no !== null ? ` · Token ${row.token_no}` : ''}
                  </span>
                </button>
                <Timer minutes={minutes} late={late} />
              </div>
              <p className="text-[12.5px] text-ink-secondary">
                Waiter: {row.waiter_name ?? '—'} · Covers: {row.covers ?? '—'}
              </p>
              {order ? (
                <CardLines order={order} />
              ) : details.failed(row.id) ? (
                <ErrorState title="Couldn't load the items" message="They load again with the next change." />
              ) : (
                <p className="text-[12.5px] text-ink-muted">Loading items…</p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2">
                <span className="text-[15px] font-extrabold tabular-nums text-ink">{formatRs(order?.figures.bill_total ?? row.items_total)}</span>
                <span className="flex flex-wrap items-center gap-1">
                  <PaymentBadge state={row.payment_state} due={Boolean(row.in_due_since)} />
                  <PendingApprovalBadge kind={row.pending_approval} />
                  {row.payment_state === 'UNPAID' && order?.unpaid_bill_printed ? <Badge tone="info">Bill printed</Badge> : null}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {canAddItems && order && row.kitchen_status !== 'DONE' && row.payment_state === 'UNPAID' && !row.in_due_since ? (
                  <Button size="xs" variant="secondary" onClick={() => onAddItems(order)} aria-label={`Add items: ${name}`}>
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
                    aria-label={`Bill print: ${name}`}
                  >
                    Bill
                  </Button>
                ) : null}
                {receivable(row, canPay) ? (
                  <Button size="xs" onClick={() => onPay(row)} aria-label={`Pay ${name}`}>
                    Pay
                  </Button>
                ) : null}
                {canDone && row.kitchen_status === 'READY' ? (
                  <Button size="xs" onClick={() => onDone(row)} loading={doneBusyId === row.id} aria-label={`Done: hand over ${name}`}>
                    Done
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
    <section aria-label="Dine-in list" className="flex flex-col gap-3 rounded-card border border-line bg-canvas p-3 shadow-card">
      <div className="flex flex-wrap items-end gap-3">
        <div className="mr-auto">
          <h2 className="text-[16px] font-extrabold text-ink">Dine-in</h2>
          <p className="text-[12.5px] text-ink-secondary" data-testid="dine-summary">
            {shown.length} running · {covers} covers · {formatRs(fromPaisa(due))} due
          </p>
        </div>
        <div className="w-48">
          <Select label="Waiter" value={waiter} onChange={event => setWaiter(event.target.value)} options={[{ value: '', label: 'All' }, ...waiters]} />
        </div>
      </div>
      {body}
      <p className="text-[12px] text-ink-muted">The time turns red after the general kitchen limit ({lateAfterMinutes} min).</p>
      {prints.overlay}
    </section>
  );
}
