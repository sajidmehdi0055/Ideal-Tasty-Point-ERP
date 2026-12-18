import { useEffect, useState, type ReactNode } from 'react';
import { Badge, Button, EmptyState, ErrorState, LoadingState, LoadMore } from '../../../design-system/components';
import { formatDate, formatTime, minutesSince } from '../../../lib/format';
import { CancelledList } from '../lists/CancelledList';
import { formatMoney, formatRs } from '../money';
import { riderCanTake } from '../order-types';
import type { PosOrderRow } from '../types';
import { DineInNote, ORDER_TYPE_LABELS, orderHandle, PaymentBadge, PendingApprovalBadge, ReferenceNote } from './shared';
import { isCarried, type Board } from './use-board';

/** Mahir 2.2: + CANCELLED (the day's cancellations, read only). */
export type BoardTab = 'IN_KITCHEN' | 'READY' | 'DONE' | 'UNPAID' | 'CANCELLED';

/**
 * The order board on the Counter (docs/engineering/pos-2-contract.md 11.3):
 * tabs In kitchen (n) · Ready (n) · Done (paged, newest first). A row shows
 * the token or table large, the type, the customer name, "1 of 3 ready",
 * minutes since sent (server clock) and the total. Ready rows have a quick
 * "Done" for the hand-over. POS-3 (pos-3-contract 13.5): an Unpaid (n) tab
 * (`GET /api/pos/orders/unpaid`, then live: a row arriving PAID leaves, a new
 * unpaid row enters) and a payment badge on every row; Unpaid rows have a
 * quick "Pay".
 */
export function OrderBoard({
  board,
  tab,
  onTab,
  clockOffsetMs,
  canHandOver,
  handOverBusyId,
  onOpen,
  onHandOver,
  canPay = false,
  onPay,
  riderName,
  collectOf,
  onHandOverRider,
  onOpenOrder,
}: {
  board: Board;
  tab: BoardTab;
  onTab: (tab: BoardTab) => void;
  clockOffsetMs: number;
  canHandOver: boolean;
  handOverBusyId: string | null;
  onOpen: (row: PosOrderRow) => void;
  onHandOver: (row: PosOrderRow) => void;
  /** POS-3: the caller can take a payment now (permission and an open shift). */
  canPay?: boolean;
  onPay?: (row: PosOrderRow) => void;
  /** POS-4 (11.1): the rider's name of a row's `rider_id`, from the POS_RIDER rows the Counter holds. */
  riderName?: ((id: string) => string | undefined) | undefined;
  /** QA MINOR-4 (pos-4-contract 22): what the rider collects for an order he has OUT (else undefined: the items total). */
  collectOf?: ((orderId: string) => string | undefined) | undefined;
  /** POS-4 (14.3): a Ready delivery order's quick action opens the hand-over dialog (`pos.delivery.handover`). */
  onHandOverRider?: ((row: PosOrderRow) => void) | undefined;
  /** Mahir 2.2: View of a cancellation opens its order's detail. */
  onOpenOrder?: ((orderId: string) => void) | undefined;
}) {
  const now = useMinuteClock();
  const { loadDone, doneState, loadUnpaid, unpaidState } = board;
  useEffect(() => {
    if (tab === 'DONE' && doneState.status === 'idle') loadDone();
    if (tab === 'UNPAID' && unpaidState.status === 'idle') loadUnpaid();
  }, [tab, doneState.status, loadDone, unpaidState.status, loadUnpaid]);

  const tabs: { id: BoardTab; label: string; count: number | null }[] = [
    { id: 'IN_KITCHEN', label: 'In kitchen', count: board.inKitchen.length },
    { id: 'READY', label: 'Ready', count: board.ready.length },
    { id: 'DONE', label: 'Done', count: null },
    { id: 'UNPAID', label: 'Unpaid', count: board.unpaidCount },
    { id: 'CANCELLED', label: 'Cancelled', count: null },
  ];
  const rows = tab === 'IN_KITCHEN' ? board.inKitchen : tab === 'READY' ? board.ready : tab === 'DONE' ? board.done : board.unpaid;
  const paged = tab === 'DONE' ? doneState : tab === 'UNPAID' ? unpaidState : null;

  let body;
  if (tab === 'CANCELLED') {
    body = <CancelledList dayId={board.dayId} onView={onOpenOrder} />;
  } else if (paged && (paged.status === 'loading' || paged.status === 'idle') && rows.length === 0) {
    body = <LoadingState label={tab === 'DONE' ? 'Loading done orders…' : 'Loading unpaid orders…'} rows={4} />;
  } else if (paged && paged.status === 'error') {
    body = (
      <ErrorState
        title={tab === 'DONE' ? "Couldn't load done orders" : "Couldn't load unpaid orders"}
        message="Check the connection and try again."
        onRetry={tab === 'DONE' ? loadDone : loadUnpaid}
      />
    );
  } else if (rows.length === 0) {
    body = (
      <EmptyState
        title={
          tab === 'IN_KITCHEN' ? 'Nothing in the kitchen' : tab === 'READY' ? 'Nothing ready to hand over' : tab === 'DONE' ? 'No order is done yet' : 'Every order is paid'
        }
        message={tab === 'IN_KITCHEN' ? 'Sent orders appear here until every department marks them Ready.' : 'Orders appear here by themselves.'}
      />
    );
  } else {
    body = (
      <div className="overflow-x-auto rounded-card border border-line">
        <table className="w-full border-collapse text-left text-[13.5px]" aria-label={`${tabs.find(entry => entry.id === tab)?.label ?? ''} orders`}>
          <thead className="bg-canvas-sunken">
            <tr>
              <ResizableHeader>Token</ResizableHeader>
              <ResizableHeader>Type</ResizableHeader>
              <ResizableHeader>Customer</ResizableHeader>
              <ResizableHeader>Status</ResizableHeader>
              <ResizableHeader>Payment</ResizableHeader>
              <ResizableHeader align="right">Amount</ResizableHeader>
              <ResizableHeader align="right">Actions</ResizableHeader>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map(row => (
              <BoardRow
                key={row.id}
                row={row}
                now={now}
                clockOffsetMs={clockOffsetMs}
                highlighted={board.highlighted.has(row.id)}
                canHandOver={canHandOver && row.kitchen_status === 'READY'}
                busy={handOverBusyId === row.id}
                onOpen={() => onOpen(row)}
                onHandOver={() => onHandOver(row)}
                riderName={row.rider_id ? riderName?.(row.rider_id) : undefined}
                collect={row.rider_id ? collectOf?.(row.id) : undefined}
                carried={isCarried(row, board.dayId)}
                onRider={
                  onHandOverRider && riderCanTake(row.order_type, row.payment_state) && !row.rider_id && row.kitchen_status === 'READY' && row.payment_state !== 'APPROVAL_PENDING'
                    ? () => onHandOverRider(row)
                    : undefined
                }
                payable={tab === 'UNPAID' && canPay && row.payment_state === 'UNPAID' && !row.pending_approval && onPay !== undefined}
                onPay={() => onPay?.(row)}
              />
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <section aria-label="Order board" className="flex flex-col gap-3 rounded-card border border-line bg-canvas p-3 shadow-card">
      <div role="tablist" aria-label="Order board" className="flex flex-wrap items-center gap-2">
        {tabs.map(entry => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={tab === entry.id}
            onClick={() => onTab(entry.id)}
            className={`min-h-9 rounded-full border px-4 text-[13.5px] font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
              tab === entry.id ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
            }`}
          >
            {entry.label}
            {entry.count !== null ? <span className="ml-1.5 tabular-nums" data-testid={`board-count-${entry.id}`}>({entry.count})</span> : null}
          </button>
        ))}
      </div>
      {board.truncated && tab !== 'DONE' && tab !== 'CANCELLED' ? (
        <p className="text-[12.5px] text-warning-700">Showing the oldest 500 orders of this tab. Hand over older orders to see the rest.</p>
      ) : null}
      {body}
      {tab === 'DONE' && doneState.nextCursor ? <LoadMore noun="orders" state={doneState.more} onLoadMore={board.loadMoreDone} /> : null}
      {tab === 'UNPAID' && unpaidState.nextCursor ? <LoadMore noun="orders" state={unpaidState.more} onLoadMore={board.loadMoreUnpaid} /> : null}
    </section>
  );
}

function BoardRow({
  row,
  now,
  clockOffsetMs,
  highlighted,
  canHandOver,
  busy,
  onOpen,
  onHandOver,
  payable,
  onPay,
  riderName,
  collect,
  onRider,
  carried = false,
}: {
  row: PosOrderRow;
  now: number;
  clockOffsetMs: number;
  highlighted: boolean;
  canHandOver: boolean;
  busy: boolean;
  onOpen: () => void;
  onHandOver: () => void;
  payable: boolean;
  onPay: () => void;
  riderName?: string | undefined;
  /** QA MINOR-4 (22): an order OUT with a rider shows what he collects ("Collect Rs 1,850"; "Rs 0" when paid before). */
  collect?: string | undefined;
  onRider?: (() => void) | undefined;
  /** POS-4 (6.4, PKQ-43): an earlier day's order still out with a rider (Unpaid tab only). */
  carried?: boolean;
}) {
  const minutes = minutesSince(row.created_at, clockOffsetMs, now);
  const cell = 'px-3 py-2 align-middle';
  return (
    <tr
      data-testid={`board-row-${row.id}`}
      data-highlighted={highlighted || undefined}
      className={`transition-colors ${highlighted ? 'bg-success-50' : 'hover:bg-canvas-hover'}`}
    >
      <td className={cell}>
        <button
          type="button"
          onClick={onOpen}
          className="flex min-h-11 flex-col justify-center rounded-control text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
          aria-label={`Open ${orderHandle(row)}, order ${row.order_number}`}
        >
          <span className="text-[16px] font-extrabold leading-tight text-ink">{orderHandle(row)}</span>
          <span className="text-[12px] text-ink-muted">#{row.order_number}</span>
          <ReferenceNote type={row.order_type} reference={row.order_reference} />
          <DineInNote waiterName={row.waiter_name} covers={row.covers} />
        </button>
      </td>
      <td className={cell}>
        <Badge tone="info">{ORDER_TYPE_LABELS[row.order_type]}</Badge>
        {carried ? (
          <span className="ml-1">
            <Badge tone="warning">From {formatDate(row.created_at)}</Badge>
          </span>
        ) : null}
      </td>
      <td className={`${cell} text-ink`}>{row.customer_name ? <span className="font-medium">{row.customer_name}</span> : <span className="text-ink-muted">—</span>}</td>
      <td className={`${cell} text-[12.5px] text-ink-secondary`}>
        {row.kitchen_status === 'DONE' ? (
          <span>Done {row.done_at ? formatTime(row.done_at) : ''}</span>
        ) : (
          <span className="flex flex-wrap items-center gap-1.5">
            <Badge tone={row.tickets_ready === row.tickets_total ? 'success' : 'warning'} dot>
              {row.tickets_ready} of {row.tickets_total} ready
            </Badge>
            <span data-testid="board-minutes">{minutes} min</span>
          </span>
        )}
      </td>
      <td className={cell}>
        <span className="flex flex-wrap items-center gap-1">
          <PaymentBadge state={row.payment_state} riderName={riderName} />
          <PendingApprovalBadge kind={row.pending_approval} />
          {row.payment_state === 'PAID' && row.rider_id && riderName ? <Badge tone="info">Rider {riderName}</Badge> : null}
        </span>
      </td>
      <td className={`${cell} text-right`}>
        {collect !== undefined ? (
          <span className="whitespace-nowrap text-[14px] font-bold tabular-nums text-info-700" data-testid="board-collect">
            Collect {formatRs(collect)}
          </span>
        ) : (
          <span className="text-[14px] font-bold tabular-nums text-ink">{formatMoney(row.items_total)}</span>
        )}
      </td>
      <td className={`${cell} whitespace-nowrap text-right`}>
        <span className="inline-flex items-center gap-1.5">
          {payable ? (
            <Button size="sm" onClick={onPay} aria-label={`Pay ${orderHandle(row)}`}>
              Pay
            </Button>
          ) : null}
          {onRider ? (
            <Button size="sm" onClick={onRider} aria-label={`Hand over ${orderHandle(row)} to a rider`}>
              Hand over
            </Button>
          ) : canHandOver ? (
            <Button size="sm" onClick={onHandOver} loading={busy} aria-label={`Done: hand over ${orderHandle(row)}`}>
              Done
            </Button>
          ) : null}
        </span>
      </td>
    </tr>
  );
}

/** A table header cell whose width the cashier can drag (CSS `resize: horizontal`, no library). */
export function ResizableHeader({ children, align = 'left' }: { children: ReactNode; align?: 'left' | 'right' }) {
  return (
    <th scope="col" className="border-b border-r border-dashed border-line p-0 text-[12px] font-bold text-ink-muted last:border-r-0">
      <div className={`min-w-[50px] resize-x overflow-hidden px-3 py-2 ${align === 'right' ? 'text-right' : ''}`}>{children}</div>
    </th>
  );
}

/** Re-renders every 30 s so "n min" stays current. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
