import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button, EmptyState, ErrorState, IconButton, LoadingState, LoadMore, Modal, useToast } from '../../../design-system/components';
import { PrinterIcon, ReceiptTextIcon, TruckIcon } from '../../../design-system/icons';
import { formatTime } from '../../../lib/format';
import { getOrder, getOrderBill, printUnpaidBill as recordUnpaidPrint, reprintBill } from '../api';
import { describePosError } from '../messages';
import { formatMoney } from '../money';
import { BillReceipt } from '../pay/receipt/Receipts';
import { handoverCandidates } from '../riders/HandoverDialog';
import type { OrderTicket, OrderType, PosOrder, PosOrderRow } from '../types';
import { PrintSlip } from './KitchenSlip';
import { ResizableHeader } from './OrderBoard';
import { DineInNote, KitchenStatusBadge, ORDER_TYPE_LABELS, orderHandle, orderLabel, PaymentBadge, PendingApprovalBadge, ReferenceNote } from './shared';
import type { Board } from './use-board';

export type HistoryTab = 'ALL' | Extract<OrderType, 'DELIVERY' | 'TAKEAWAY' | 'MARKET_DELIVERY' | 'CAR_SERVICE'>;

/** Mahir 1.3 (F-12): + Market Delivery, + Car Service (shown while switched on, or when today has such orders). */
const TAB_TYPES: Exclude<HistoryTab, 'ALL'>[] = ['DELIVERY', 'TAKEAWAY', 'MARKET_DELIVERY', 'CAR_SERVICE'];

export function historyTabs(rows: readonly PosOrderRow[], carServiceEnabled: boolean): { id: HistoryTab; label: string }[] {
  const types = TAB_TYPES.filter(type => type !== 'CAR_SERVICE' || carServiceEnabled || rows.some(row => row.order_type === 'CAR_SERVICE'));
  return [{ id: 'ALL', label: 'All' }, ...types.map(type => ({ id: type, label: ORDER_TYPE_LABELS[type] }))];
}

/** The history tab's rows: today's orders, newest first, filtered by order type on the client. */
export function historyRows(rows: readonly PosOrderRow[], tab: HistoryTab): PosOrderRow[] {
  const shown = tab === 'ALL' ? rows : rows.filter(row => row.order_type === tab);
  return [...shown].sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

/**
 * "Rider chunein": a delivery order not yet with a rider — the hand-over dialog's own rule for the orders it takes —
 * and not cancelled or written off (review MINOR: the server would refuse those).
 */
export function riderAssignable(row: PosOrderRow): boolean {
  if (row.payment_state === 'CANCELLED' || row.payment_state === 'WRITTEN_OFF') return false;
  return handoverCandidates([row], new Set()).length > 0;
}

/** The bill print of a row: the stored bill's reprint once paid; the recorded unpaid bill before (as in the order detail). */
function billPrintKind(row: PosOrderRow): 'REPRINT' | 'UNPAID' | null {
  if (row.payment_state === 'PAID') return 'REPRINT';
  if (row.payment_state === 'UNPAID' || row.payment_state === 'APPROVAL_PENDING') return 'UNPAID';
  return null;
}

/**
 * Counter v2 Part 1 (docs/engineering/pos-counter-v2-part1-contract.md 6): today's orders — the board's
 * In kitchen and Ready rows and the day's Done rows (`GET /api/pos/orders?state=DONE&day_id=`, paged) —
 * with tabs All / Delivery / Takeaway (a filter in the browser). Each row's icons reuse the existing
 * actions: View (the order detail), Bill print (the bill reprint, or the recorded unpaid bill), Kitchen
 * slip print (the department slip), Receive bill (pay later). A delivery order without a rider has
 * "Rider chunein", which opens the existing hand-over dialog.
 */
export function OrderHistory({
  board,
  onView,
  canReprint,
  print,
  canPay,
  onPay,
  onRider,
  riderName,
  carServiceEnabled = false,
}: {
  board: Board;
  onView: (row: PosOrderRow) => void;
  /** `pos.bill.reprint` (a paid order's bill print is the counted reprint). */
  canReprint: boolean;
  print: (node: ReactNode) => void;
  /** `pos.payment.take` and an open shift. */
  canPay: boolean;
  onPay: (row: PosOrderRow) => void;
  /** `pos.delivery.handover` with `pos.rider.view` (absent otherwise). */
  onRider?: ((row: PosOrderRow) => void) | undefined;
  riderName?: ((id: string) => string | undefined) | undefined;
  /** Mahir 1.3 (D-8): Car Service is switched on for the branch. */
  carServiceEnabled?: boolean;
}) {
  const toast = useToast();
  const [tab, setTab] = useState<HistoryTab>('ALL');
  const [busy, setBusy] = useState<string | null>(null);
  const [slip, setSlip] = useState<{ order: PosOrder; ticket: OrderTicket } | null>(null);
  const [chooser, setChooser] = useState<PosOrder | null>(null);
  const { loadDone, doneState } = board;
  useEffect(() => {
    if (doneState.status === 'idle') loadDone();
  }, [doneState.status, loadDone]);

  const all = useMemo(() => {
    const byId = new Map<string, PosOrderRow>();
    for (const row of [...board.inKitchen, ...board.ready, ...board.done]) byId.set(row.id, row);
    return [...byId.values()];
  }, [board.inKitchen, board.ready, board.done]);
  const rows = useMemo(() => historyRows(all, tab), [all, tab]);
  const tabs = useMemo(() => historyTabs(all, carServiceEnabled), [all, carServiceEnabled]);
  const doneSlip = useCallback(() => setSlip(null), []);

  async function printBill(row: PosOrderRow) {
    const kind = billPrintKind(row);
    if (!kind) return;
    setBusy(`bill-${row.id}`);
    try {
      if (kind === 'UNPAID') {
        // POS-5 (6.15): every unpaid-bill print goes through the recording route (M-3).
        const answer = await recordUnpaidPrint(row.id);
        print(<BillReceipt receipt={answer.receipt} />);
      } else {
        const stored = await getOrderBill(row.id);
        if (!stored.bill) throw new Error('This order has no bill yet.');
        const answer = await reprintBill(stored.bill.id);
        print(<BillReceipt receipt={answer.receipt} refunds={answer.bill} />);
      }
    } catch (error) {
      toast.error({ title: `Couldn't print the bill of ${orderHandle(row)}`, detail: describePosError(error) });
    } finally {
      setBusy(null);
    }
  }

  async function printKitchenSlip(row: PosOrderRow) {
    setBusy(`slip-${row.id}`);
    try {
      const order = await getOrder(row.id);
      if (order.tickets.length === 1) setSlip({ order, ticket: order.tickets[0]! });
      else if (order.tickets.length > 1) setChooser(order);
      else toast.error({ title: `${orderHandle(row)} has no kitchen ticket` });
    } catch (error) {
      toast.error({ title: `Couldn't load ${orderHandle(row)}`, detail: describePosError(error) });
    } finally {
      setBusy(null);
    }
  }

  let body;
  if ((doneState.status === 'loading' || doneState.status === 'idle') && all.length === 0) {
    body = <LoadingState label="Loading today's orders…" rows={4} />;
  } else if (doneState.status === 'error' && all.length === 0) {
    body = <ErrorState title="Couldn't load today's orders" message="Check the connection and try again." onRetry={loadDone} />;
  } else if (rows.length === 0) {
    body = <EmptyState title="No order in this tab" message="Orders of today appear here by themselves." />;
  } else {
    body = (
      <div className="overflow-x-auto rounded-card border border-line">
        <table className="w-full border-collapse text-left text-[13.5px]" aria-label="Order history">
          <thead className="bg-canvas-sunken">
            <tr>
              <ResizableHeader>Token</ResizableHeader>
              <ResizableHeader>Type</ResizableHeader>
              <ResizableHeader>Customer</ResizableHeader>
              <ResizableHeader align="right">Amount</ResizableHeader>
              <ResizableHeader>Status</ResizableHeader>
              <ResizableHeader>Rider</ResizableHeader>
              <ResizableHeader>Payment</ResizableHeader>
              <ResizableHeader align="right">Actions</ResizableHeader>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map(row => {
              const handle = orderHandle(row);
              const rider = row.rider_id ? riderName?.(row.rider_id) : undefined;
              const billKind = billPrintKind(row);
              const billAllowed = billKind === 'UNPAID' || (billKind === 'REPRINT' && canReprint);
              const receivable = canPay && row.payment_state === 'UNPAID' && !row.pending_approval;
              const assignable = onRider !== undefined && riderAssignable(row);
              return (
                <tr key={row.id} data-testid={`history-row-${row.id}`} className="hover:bg-canvas-hover">
                  <td className="px-3 py-2 align-middle">
                    <span className="block text-[15px] font-extrabold text-ink">{handle}</span>
                    <span className="block text-[12px] text-ink-muted">
                      #{row.order_number} · {formatTime(row.created_at)}
                    </span>
                    <ReferenceNote type={row.order_type} reference={row.order_reference} className="block" />
                    <DineInNote waiterName={row.waiter_name} covers={row.covers} className="block" />
                  </td>
                  <td className="px-3 py-2 align-middle text-ink">{ORDER_TYPE_LABELS[row.order_type]}</td>
                  <td className="px-3 py-2 align-middle text-ink">{row.customer_name ?? <span className="text-ink-muted">—</span>}</td>
                  <td className="px-3 py-2 text-right align-middle font-bold tabular-nums text-ink">{formatMoney(row.items_total)}</td>
                  <td className="px-3 py-2 align-middle">
                    <KitchenStatusBadge status={row.kitchen_status} />
                  </td>
                  <td className="px-3 py-2 align-middle">
                    {assignable ? (
                      <Button size="xs" variant="secondary" onClick={() => onRider?.(row)} aria-label={`Rider chunein: ${handle}`}>
                        <TruckIcon className="h-4 w-4" /> Rider chunein
                      </Button>
                    ) : row.rider_id ? (
                      <span className="font-semibold text-ink">{rider ?? 'Rider'}</span>
                    ) : (
                      <span className="text-ink-muted">—</span>
                    )}
                  </td>
                  <td className="px-3 py-2 align-middle">
                    <span className="flex flex-wrap items-center gap-1">
                      <PaymentBadge state={row.payment_state} riderName={rider} />
                      <PendingApprovalBadge kind={row.pending_approval} />
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right align-middle">
                    <span className="inline-flex items-center gap-1">
                      <IconButton label={`View ${handle}`} tooltip="View" icon={<EyeIcon />} onClick={() => onView(row)} className="border border-line-strong" />
                      <IconButton
                        label={`Bill print: ${handle}`}
                        tooltip="Bill print"
                        icon={<ReceiptTextIcon />}
                        onClick={() => void printBill(row)}
                        disabled={!billAllowed || busy !== null}
                        aria-busy={busy === `bill-${row.id}` || undefined}
                        className="border border-line-strong"
                      />
                      <IconButton
                        label={`Kitchen slip print: ${handle}`}
                        tooltip="Kitchen slip print"
                        icon={<PrinterIcon />}
                        onClick={() => void printKitchenSlip(row)}
                        disabled={busy !== null}
                        aria-busy={busy === `slip-${row.id}` || undefined}
                        className="border border-line-strong"
                      />
                      <IconButton
                        label={`Receive bill: ${handle}`}
                        tooltip="Receive bill"
                        icon={<WalletIcon />}
                        onClick={() => onPay(row)}
                        disabled={!receivable}
                        className="border border-line-strong"
                      />
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <section aria-label="Order history" className="flex flex-col gap-3 rounded-card border border-line bg-canvas p-3 shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-2 text-[16px] font-extrabold text-ink">Order history</h2>
        <div role="tablist" aria-label="Order history" className="flex flex-wrap gap-1.5">
          {tabs.map(entry => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={tab === entry.id}
              onClick={() => setTab(entry.id)}
              className={`min-h-9 rounded-control border px-4 text-[13.5px] font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
                tab === entry.id ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
              }`}
            >
              {entry.label}
            </button>
          ))}
        </div>
      </div>
      {body}
      {doneState.nextCursor ? <LoadMore noun="orders" state={doneState.more} onLoadMore={board.loadMoreDone} /> : null}
      {slip ? <PrintSlip order={slip.order} ticket={slip.ticket} onDone={doneSlip} /> : null}
      {chooser ? (
        <Modal open size="small" title={`Kitchen slips — ${orderLabel(chooser)}`} onClose={() => setChooser(null)}>
          <ul className="flex flex-col gap-2" aria-label="Kitchen tickets">
            {chooser.tickets.map(ticket => (
              <li key={ticket.id}>
                <Button
                  variant="secondary"
                  className="w-full justify-start"
                  onClick={() => {
                    setSlip({ order: chooser, ticket });
                    setChooser(null);
                  }}
                  aria-label={`Print kitchen slip: ${ticket.department_name}${ticket.batch_no > 1 ? ` (batch ${ticket.batch_no})` : ''}`}
                >
                  <PrinterIcon className="h-4 w-4" /> {ticket.department_name}
                  {ticket.batch_no > 1 ? ` · Added items (batch ${ticket.batch_no})` : ''}
                </Button>
              </li>
            ))}
          </ul>
        </Modal>
      ) : null}
    </section>
  );
}

/** lucide "eye" (vendored path data, as in design-system/icons). */
function EyeIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

/** lucide "wallet" (vendored path data, as in design-system/icons). */
function WalletIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1" />
      <path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4" />
    </svg>
  );
}
