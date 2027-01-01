import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button, Modal, useToast } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { formatTime } from '../../../lib/format';
import { closeDay, getBillSettings, getDayReport, getDepartmentCounts, listDays, startDay, withdrawApprovalRequest } from '../api';
import { blacklistSubject, KIND_LABELS } from '../approvals/parts';
import { PrintPortal } from '../pay/receipt/print';
import { DaySummary80 } from '../reports/DaySummary80';
import { describePosError } from '../messages';
import { formatMoney, formatRs, paisaOf } from '../money';
import { carriedFrom, sumMoney } from '../riders/rider-math';
import { isFullApprovalRequest, type ApprovalRequest, type BusinessDay, type DayCloseBlockers, type DepartmentCountState, type PendingApprovalBrief, type PosOrder, type PosOrderRow, type RidersOut, type RidersOutConfirm, type ShiftSummary, type Spare } from '../types';
import { useHandOver } from './HandOver';
import { ORDER_TYPE_LABELS, orderLabel, shortDate } from './shared';

/**
 * Start and close the business day (docs/engineering/pos-2-contract.md 6.4,
 * 7.1, 5.5; `pos.day.manage`, Cashier included by the owner's O-2). Closing is
 * refused while any order is not Done: the dialog lists those orders with a
 * Done button each (the hand-over confirmation where needed). Closing signs no
 * department screen out, so the dialog says nothing about screens. The order
 * count is read again when the dialog opens (review fix MINOR-4, contract 20):
 * the day the page holds can be minutes old.
 *
 * POS-3 (pos-3-contract 6.11, 8.5, 13.11): every refusal carries three lists —
 * orders not Done (Done), unpaid orders (Pay, when the closer has an open
 * shift) and open shifts (Close shift, or "Ask a Manager to close Ali's
 * shift"). Close stays pressable; the server checks again.
 *
 * POS-4 (pos-4-contract 6.10, 10.2, 14.8; PKQ-43): a fourth list, riders
 * out (any day's), with Receive. A Manager / Owner (`can_close_with_riders_out`)
 * gets "Close the day — carry Rs X to tomorrow", a second confirmation naming
 * each rider, and the close then sends `riders_out_confirm` = the
 * `riders_out.confirm` figures shown, unchanged (with `out_digest`). A Cashier
 * reads "A Manager or the Owner can close the day with riders out".
 *
 * POS-6 (pos-6-contract 7.3, 11; R-108): on open, beside the day read, the
 * department locations' count state of this business day; a calm reminder of
 * the ones not counted ("count after the kitchen closes"). Names and state
 * only, never a quantity; it never disables Close; a failed read shows nothing.
 */
export function useStartDay(onStarted: (day: BusinessDay) => void): { start: () => void; starting: boolean } {
  const toast = useToast();
  const [starting, setStarting] = useState(false);
  async function start() {
    setStarting(true);
    try {
      const day = await startDay();
      toast.success({ title: 'Day started', detail: `Business day ${shortDate(day.business_date)}. Tokens start at 1.` });
      onStarted(day);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'DAY_ALREADY_OPEN') {
        const day = error.details?.day as BusinessDay | undefined;
        toast.success({ title: 'The day is already open', detail: day ? `Business day ${shortDate(day.business_date)}.` : undefined });
        if (day) onStarted(day);
      } else {
        toast.error({ title: "Couldn't start the day", detail: describePosError(error) });
      }
    } finally {
      setStarting(false);
    }
  }
  return { start: () => void start(), starting };
}

export function CloseDayDialog({
  day,
  onClosed,
  onOrderDone,
  onClose,
  onPay,
  onReceive,
}: {
  day: BusinessDay;
  onClosed: (day: BusinessDay) => void;
  /** An order handed over from this dialog (to update the board). */
  onOrderDone?: (order: PosOrder) => void;
  onClose: () => void;
  /** POS-3: Pay an unpaid order from the list (the Counter, with the closer's open shift). */
  onPay?: ((row: PosOrderRow) => void) | undefined;
  /** POS-4: Receive a rider's money from the riders-out list (the Counter). */
  onReceive?: ((rider: { id: string; name: string }) => void) | undefined;
}) {
  const toast = useToast();
  const user = useCurrentUser();
  const canManageShifts = can(user, 'pos.shift.manage');
  // POS-5 (14.8, 9.4): after the close a holder of pos.report.view gets "Open day report" and "Print summary"; a Cashier "Day closed".
  const canReport = can(user, 'pos.report.view');
  const [closedDay, setClosedDay] = useState<BusinessDay | null>(null);
  const [shown, setShown] = useState<BusinessDay>(day);
  useEffect(() => {
    let ignore = false;
    // The newest day is the open one; a failed read keeps the count the page had.
    listDays({ limit: 1 }).then(
      page => {
        const fresh = page.rows.find(row => row.id === day.id);
        if (!ignore && fresh) setShown(fresh);
      },
      () => {},
    );
    return () => {
      ignore = true;
    };
  }, [day.id]);
  const [counts, setCounts] = useState<DepartmentCountState[]>([]);
  useEffect(() => {
    let ignore = false;
    getDepartmentCounts(day.id).then(
      answer => {
        if (!ignore) setCounts(answer.locations);
      },
      () => {},
    );
    return () => {
      ignore = true;
    };
  }, [day.id]);
  const [closing, setClosing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [blocking, setBlocking] = useState<DayCloseBlockers | null>(null);
  /** PKQ-43: the riders-out figures the Manager / Owner confirmed (sent with every later Close press). */
  const [confirmed, setConfirmed] = useState<RidersOutConfirm | null>(null);
  const [carryStep, setCarryStep] = useState(false);
  /** QA MINOR-3 (pos-4-contract 22): the close was refused because what is out changed since the Manager confirmed. */
  const [stale, setStale] = useState(false);
  const handOver = useHandOver(order => {
    setBlocking(current =>
      current
        ? {
            ...current,
            open_orders: {
              count: Math.max(0, current.open_orders.count - 1),
              orders: current.open_orders.orders.filter(row => row.id !== order.id),
            },
          }
        : current,
    );
    onOrderDone?.(order);
  });

  async function close(confirm: RidersOutConfirm | null = confirmed) {
    setClosing(true);
    setProblem(null);
    setCarryStep(false);
    try {
      const closed = await closeDay(day.id, confirm ? { riders_out_confirm: confirm } : {});
      const carried = closed.riders_carried;
      toast.success({
        title: 'Day closed',
        detail: carried
          ? `Business day ${shortDate(closed.business_date)} is closed. ${carriedText(carried)} The next day's tokens start at 1.`
          : `Business day ${shortDate(closed.business_date)} is closed. The next day's tokens start at 1.`,
      });
      if (canReport) setClosedDay(closed);
      else onClosed(closed);
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.code === 'DAY_HAS_OPEN_ORDERS' ||
          error.code === 'DAY_HAS_UNPAID_ORDERS' ||
          error.code === 'DAY_HAS_OPEN_SHIFTS' ||
          error.code === 'DAY_HAS_RIDERS_OUT' ||
          error.code === 'DAY_HAS_PENDING_APPROVALS')
      ) {
        const next = blockersOf(error);
        setBlocking(next);
        // The riders out changed since they were confirmed (or nothing was confirmed): confirm the list again.
        if (error.code === 'DAY_HAS_RIDERS_OUT') {
          setConfirmed(null);
          setStale(confirm !== null);
        } else if (confirm && next.riders_out && !sameConfirm(confirm, next.riders_out.confirm)) {
          setConfirmed(null);
          setStale(true);
        }
      } else {
        setProblem(describePosError(error));
      }
    } finally {
      setClosing(false);
    }
  }

  if (closedDay) return <DayClosedDialog day={closedDay} onDone={() => onClosed(closedDay)} />;

  return (
    <>
      <Modal
        open
        size="small"
        title="Close the day?"
        onClose={onClose}
        dismissible={!closing}
        footer={
          <>
            <Button variant="secondary" onClick={onClose} disabled={closing}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void close()} loading={closing}>
              Close day
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-[13.5px] text-ink-secondary" data-testid="close-day-dialog">
          <p className="text-[15px] font-semibold text-ink">Close the day? Tokens start again at 1.</p>
          <p>
            Business day {shortDate(shown.business_date)} · {shown.order_count} {shown.order_count === 1 ? 'order' : 'orders'}.
          </p>
          {counts.length > 0 ? <CountReminder locations={counts} /> : null}
          {problem ? (
            <p role="alert" className="font-medium text-danger-700">
              {problem}
            </p>
          ) : null}
          {blocking ? (
            <div className="flex flex-col gap-3" role="alert">
              {blocking.open_orders.count > 0 ||
              blocking.open_orders.orders.length > 0 ||
              (blocking.unpaid_orders.count === 0 &&
                blocking.open_shifts.length === 0 &&
                (blocking.riders_out?.count ?? 0) === 0 &&
                blocking.pending_approvals.count === 0) ? (
                <BlockList
                  title={
                    blocking.open_orders.count > 0
                      ? `${blocking.open_orders.count} ${blocking.open_orders.count === 1 ? 'order is' : 'orders are'} not Done yet. Hand ${blocking.open_orders.count === 1 ? 'it' : 'them'} over first.`
                      : blocking.unpaid_orders.count === 0 && blocking.open_shifts.length === 0 && (blocking.riders_out?.count ?? 0) === 0 && blocking.pending_approvals.count === 0
                        ? 'Every listed order is Done now. Close the day again.'
                        : 'Every listed order is Done now.'
                  }
                  label="Orders not Done"
                  count={blocking.open_orders.count}
                  rows={blocking.open_orders.orders}
                  action={row => (
                    <Button size="sm" onClick={() => handOver.start({ id: row.id, label: orderLabel(row) })} loading={handOver.busyId === row.id} aria-label={`Done: hand over ${orderLabel(row)}`}>
                      Done
                    </Button>
                  )}
                />
              ) : null}
              {blocking.riders_out && blocking.riders_out.count > 0 ? (
                <RidersOutList
                  out={blocking.riders_out}
                  openDate={shown.business_date}
                  confirmed={confirmed}
                  stale={stale}
                  carryStep={carryStep}
                  closing={closing}
                  onReceive={onReceive}
                  onCarry={() => setCarryStep(true)}
                  onBack={() => setCarryStep(false)}
                  onConfirm={() => {
                    const confirm = blocking.riders_out?.confirm ?? null;
                    setStale(false);
                    setConfirmed(confirm);
                    void close(confirm);
                  }}
                />
              ) : null}
              {blocking.pending_approvals.count > 0 ? (
                <PendingRequests
                  pending={blocking.pending_approvals}
                  me={user.display_name}
                  onWithdrawn={id =>
                    setBlocking(current =>
                      current
                        ? {
                            ...current,
                            pending_approvals: {
                              count: Math.max(0, current.pending_approvals.count - 1),
                              requests: (current.pending_approvals.requests as (ApprovalRequest | PendingApprovalBrief)[]).filter(request => request.id !== id) as typeof current.pending_approvals.requests,
                            },
                          }
                        : current,
                    )
                  }
                />
              ) : null}
              {blocking.due_orders && blocking.due_orders.count > 0 ? (
                <p className="text-[13px] font-medium text-ink-secondary" data-testid="due-stays">
                  {blocking.due_orders.count} Due {blocking.due_orders.count === 1 ? 'order' : 'orders'} ({formatRs(blocking.due_orders.amount)}): Due orders mein rahenge, din band ho sakta hai.
                </p>
              ) : null}
              {blocking.unpaid_orders.count > 0 ? (
                <BlockList
                  title={`${blocking.unpaid_orders.count} unpaid ${blocking.unpaid_orders.count === 1 ? 'order' : 'orders'}. Take the payment first, or put it in Due (order → Due).`}
                  label="Unpaid orders"
                  count={blocking.unpaid_orders.count}
                  rows={blocking.unpaid_orders.orders}
                  action={row =>
                    row.payment_state === 'APPROVAL_PENDING' ? (
                      <span className="text-[12px] font-semibold text-warning-700">Waiting for approval</span>
                    ) : onPay ? (
                      <Button size="sm" onClick={() => onPay(row)} aria-label={`Pay ${orderLabel(row)}`}>
                        Pay
                      </Button>
                    ) : (
                      <span className="text-[12px]">Pay it on the Counter</span>
                    )
                  }
                />
              ) : null}
              {blocking.open_shifts.length > 0 ? (
                <section className="flex flex-col gap-1" aria-label="Open shifts">
                  <p className="font-semibold text-warning-700">
                    {blocking.open_shifts.length} {blocking.open_shifts.length === 1 ? 'shift is' : 'shifts are'} still open. Close every shift first.
                  </p>
                  <ul className="flex flex-col divide-y divide-line">
                    {blocking.open_shifts.map(shift => (
                      <li key={shift.id} className="flex items-center gap-2 py-1.5">
                        <span className="min-w-0 flex-1">
                          <span className="block font-semibold text-ink">
                            {shift.cashier_name} · {shift.counter_name}
                          </span>
                          <span className="block text-[12px]">open since {formatTime(shift.opened_at)}</span>
                        </span>
                        <ShiftAction shift={shift} mine={shift.cashier_id === user.id} canManage={canManageShifts} />
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {blocking.open_spares.count > 0 ? <UnusedSpares spares={blocking.open_spares.spares} count={blocking.open_spares.count} /> : null}
            </div>
          ) : null}
        </div>
      </Modal>
      {handOver.dialog}
    </>
  );
}

/** "Closed with 2 orders and Rs 500 change carried (Ahmed)" (14.8). */
export function carriedText(carried: NonNullable<BusinessDay['riders_carried']>): string {
  const parts: string[] = [];
  if (carried.handovers > 0) parts.push(`${carried.handovers} ${carried.handovers === 1 ? 'order' : 'orders'} (${formatRs(carried.orders_due)})`);
  if (carried.change_slips > 0) parts.push(`${formatRs(carried.change_out)} change`);
  return `Closed with ${parts.join(' and ') || 'riders out'} carried (${carried.confirmed_by_name}).`;
}

/** The figures of two confirmations match (the digest too, when both carry one). */
export function sameConfirm(a: RidersOutConfirm, b: RidersOutConfirm | null): boolean {
  if (b === null) return false;
  return (
    a.handovers === b.handovers &&
    a.change_slips === b.change_slips &&
    paisaOf(a.orders_due) === paisaOf(b.orders_due) &&
    paisaOf(a.change_out) === paisaOf(b.change_out) &&
    (a.out_digest ?? null) === (b.out_digest ?? null)
  );
}

/**
 * PKQ-43 (10.2, 14.8): who is out (rider, orders, amount, change, late since, "from 12 Dec"), Receive, and for a
 * Manager / Owner the carry button with its second confirmation; otherwise "A Manager or the Owner can close …".
 */
function RidersOutList({
  out,
  openDate,
  confirmed,
  stale = false,
  carryStep,
  closing,
  onReceive,
  onCarry,
  onBack,
  onConfirm,
}: {
  out: RidersOut;
  openDate: string;
  confirmed: RidersOutConfirm | null;
  /** QA MINOR-3 (22): the close was refused because what is out changed since the confirmation. */
  stale?: boolean;
  carryStep: boolean;
  closing: boolean;
  onReceive: ((rider: { id: string; name: string }) => void) | undefined;
  onCarry: () => void;
  onBack: () => void;
  onConfirm: () => void;
}) {
  // Review fix MINOR-1 (22): a caller without pos.rider.view gets only the count (no names, no amounts, nothing to confirm).
  if (out.confirm === null) {
    return (
      <section className="flex flex-col gap-1" aria-label="Riders out" data-testid="riders-out">
        <p className="font-semibold text-warning-700" data-testid="riders-out-count">
          {out.count} {out.count === 1 ? 'delivery or change is' : 'deliveries or change are'} still out with riders.
        </p>
        <p className="text-[12.5px] font-medium text-ink" data-testid="riders-out-manager">
          Riders are still out. A Manager or the Owner can close the day with riders out; what they owe carries to the next day.
        </p>
      </section>
    );
  }
  const carry = sumMoney([out.confirm.orders_due, out.confirm.change_out]);
  const lines = out.riders.map(rider => {
    const theirs = out.handovers.filter(handover => handover.rider_id === rider.rider_id);
    const firstDue = theirs.map(handover => handover.due_at).sort()[0] ?? null;
    const carried = [...new Set(theirs.map(handover => carriedFrom(handover.business_date, openDate)).filter((text): text is string => text !== null))];
    // QA MINOR-3 (22): which orders each rider has ("Token 23, #1044"), oldest due first.
    const orders = theirs.map(handover => (handover.token_no !== null ? `Token ${handover.token_no}` : `#${handover.order_number}`));
    return { rider, firstDue, carried, orders };
  });
  const summary = (rider: RidersOut['riders'][number]) =>
    `${rider.name}: ${rider.out_orders} ${rider.out_orders === 1 ? 'order' : 'orders'} ${formatRs(rider.orders_due)}${paisaOf(rider.change_out) > 0n ? ` + change ${formatRs(rider.change_out)}` : ''}`;
  return (
    <section className="flex flex-col gap-1" aria-label="Riders out" data-testid="riders-out">
      {stale ? (
        <p role="alert" className="rounded-control bg-danger-50 px-3 py-2 text-[13px] font-semibold text-danger-700" data-testid="riders-out-stale">
          What is out with riders changed since you confirmed — check and confirm again.
        </p>
      ) : null}
      <p className="font-semibold text-warning-700">
        {out.riders.length} {out.riders.length === 1 ? 'rider is' : 'riders are'} still out ({formatRs(carry)}).
      </p>
      <ul className="flex flex-col divide-y divide-line">
        {lines.map(({ rider, firstDue, carried, orders }) => (
          <li key={rider.rider_id} className="flex items-center gap-2 py-1.5" data-testid={`riders-out-${rider.rider_id}`}>
            <span className="min-w-0 flex-1">
              <span className="block font-semibold text-ink">{rider.name}</span>
              <span className="block text-[12px]">
                {rider.out_orders} {rider.out_orders === 1 ? 'order' : 'orders'} · {formatRs(rider.orders_due)}
                {paisaOf(rider.change_out) > 0n ? ` · change ${formatRs(rider.change_out)}` : ''}
                {firstDue ? ` · due since ${formatTime(firstDue)}` : ''}
                {carried.length > 0 ? ` · carried ${carried.join(', ')}` : ''}
              </span>
              {orders.length > 0 ? (
                <span className="block text-[12px] text-ink-secondary" data-testid={`riders-out-orders-${rider.rider_id}`}>
                  {orders.join(', ')}
                  {orders.length < rider.out_orders ? ` and ${rider.out_orders - orders.length} more` : ''}
                </span>
              ) : null}
            </span>
            {onReceive ? (
              <Button size="sm" variant="secondary" onClick={() => onReceive({ id: rider.rider_id, name: rider.name })} aria-label={`Receive from ${rider.name}`}>
                Receive
              </Button>
            ) : (
              <span className="text-[12px]">Receive on the Counter</span>
            )}
          </li>
        ))}
      </ul>
      {out.can_close_with_riders_out ? (
        confirmed ? (
          <p className="text-[12.5px] font-semibold text-ink" data-testid="carry-confirmed">
            Carry confirmed: {formatRs(carry)} to the next day. Close the day again when the other lists are clear.
          </p>
        ) : carryStep ? (
          <div className="flex flex-col gap-2 rounded-control border border-warning-600 bg-warning-50 px-3 py-2" data-testid="carry-confirm">
            <p className="font-semibold text-ink">Close the day and carry what the riders owe?</p>
            <ul className="list-disc pl-5 text-[13px] text-ink">
              {out.riders.map(rider => (
                <li key={rider.rider_id}>{summary(rider)}</li>
              ))}
            </ul>
            <p className="text-[13px]">This money will be received tomorrow (on the day the rider brings it).</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" onClick={onBack} disabled={closing}>
                Back
              </Button>
              <Button variant="danger" size="sm" onClick={onConfirm} loading={closing} data-autofocus>
                Yes, close and carry {formatRs(carry)}
              </Button>
            </div>
          </div>
        ) : (
          <div>
            <Button variant="danger" size="sm" onClick={onCarry} className="min-h-11">
              Close the day — carry {formatRs(carry)} to tomorrow
            </Button>
          </div>
        )
      ) : (
        <p className="text-[12.5px] font-medium text-ink" data-testid="riders-out-manager">
          Riders are still out. A Manager or the Owner can close the day with riders out; what they owe carries to the next day.
        </p>
      )}
    </section>
  );
}

/** The four lists of a day-close refusal; a POS-2 style answer (`count`, `orders`) is read too. */
export function blockersOf(error: ApiError): DayCloseBlockers {
  const details = error.details ?? {};
  const blockers = details.blockers as Partial<DayCloseBlockers> | undefined;
  const list = (value: unknown) => {
    const entry = value as { count?: unknown; orders?: unknown } | undefined;
    const orders = Array.isArray(entry?.orders) ? (entry.orders as PosOrderRow[]) : [];
    return { count: typeof entry?.count === 'number' ? entry.count : orders.length, orders };
  };
  // POS-5 (6.10): the fifth list (requests waiting) and the information list (unused spares); empty in an older answer.
  const pending = blockers?.pending_approvals;
  const spares = blockers?.open_spares;
  const pos5 = {
    pending_approvals: {
      count: typeof pending?.count === 'number' ? pending.count : 0,
      requests: Array.isArray(pending?.requests) ? pending.requests : [],
    },
    open_spares: { count: typeof spares?.count === 'number' ? spares.count : 0, spares: Array.isArray(spares?.spares) ? spares.spares : [] },
  };
  if (!blockers) {
    return { open_orders: list(details), unpaid_orders: { count: 0, orders: [] }, open_shifts: [], ...pos5 };
  }
  return {
    open_orders: list(blockers.open_orders),
    unpaid_orders: list(blockers.unpaid_orders),
    ...(blockers.due_orders ? { due_orders: blockers.due_orders } : {}),
    open_shifts: Array.isArray(blockers.open_shifts) ? blockers.open_shifts : [],
    ...pos5,
    ...(blockers.riders_out && typeof blockers.riders_out === 'object' ? { riders_out: blockers.riders_out } : {}),
  };
}

function BlockList({
  title,
  label,
  count,
  rows,
  action,
}: {
  title: string;
  label: string;
  count: number;
  rows: PosOrderRow[];
  action: (row: PosOrderRow) => ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1">
      <p className="font-semibold text-warning-700">{title}</p>
      <ul className="flex flex-col divide-y divide-line" aria-label={label}>
        {rows.map(row => (
          <li key={row.id} className="flex items-center gap-2 py-1.5">
            <span className="min-w-0 flex-1">
              <span className="block font-semibold text-ink">{orderLabel(row)}</span>
              <span className="block text-[12px]">
                {ORDER_TYPE_LABELS[row.order_type]} · {row.tickets_ready} of {row.tickets_total} ready · {formatMoney(row.grand_total)}
              </span>
            </span>
            {action(row)}
          </li>
        ))}
      </ul>
      {count > rows.length ? (
        <p className="text-[12px]">
          Showing {rows.length} of {count}; the rest are on the order board.
        </p>
      ) : null}
    </section>
  );
}

/** `shift` is a day-close blocker row: its `cash_out_total` may be null (21, N-2) and is not shown here. */
function ShiftAction({ shift, mine, canManage }: { shift: Pick<ShiftSummary, 'cashier_name'>; mine: boolean; canManage: boolean }) {
  if (mine) {
    return (
      <Link to="/pos/shift" className="rounded-control border border-line-strong px-3 py-1.5 text-[13px] font-semibold text-ink hover:bg-canvas-hover">
        Close my shift
      </Link>
    );
  }
  if (canManage) {
    return (
      <Link to="/pos/shifts" className="rounded-control border border-line-strong px-3 py-1.5 text-[13px] font-semibold text-ink hover:bg-canvas-hover">
        Close shift
      </Link>
    );
  }
  return <span className="text-[12px]">Ask a Manager to close {shift.cashier_name}'s shift</span>;
}

/**
 * POS-5 (6.10, 14.8): the fifth list — requests waiting (AR number, kind, order, requester, age). An approver gets
 * "Open" (the approvals page); the requester "Withdraw" on his own; a Cashier sees no amount, action or reason
 * (the reduced `PendingApprovalBrief`).
 */
function PendingRequests({
  pending,
  me,
  onWithdrawn,
}: {
  pending: DayCloseBlockers['pending_approvals'];
  me: string;
  onWithdrawn: (id: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const requests = pending.requests as (ApprovalRequest | PendingApprovalBrief)[];
  const approver = requests.some(request => isFullApprovalRequest(request as ApprovalRequest));
  async function withdraw(id: string) {
    setBusy(id);
    setProblem(null);
    try {
      await withdrawApprovalRequest(id);
      onWithdrawn(id);
    } catch (error) {
      setProblem(describePosError(error));
    } finally {
      setBusy(null);
    }
  }
  return (
    <section className="flex flex-col gap-1" aria-label="Requests waiting" data-testid="requests-waiting">
      <p className="font-semibold text-warning-700">
        {pending.count} {pending.count === 1 ? 'request is' : 'requests are'} waiting for an Owner or Manager. An Owner or Manager must decide them, or the cashier withdraws his own.
      </p>
      <ul className="flex flex-col divide-y divide-line">
        {requests.map(request => {
          const full = isFullApprovalRequest(request as ApprovalRequest) ? (request as ApprovalRequest) : null;
          const brief = full ? null : (request as PendingApprovalBrief);
          // Mahir 1.11 (13.1 E-7): the day close never lists a BLACKLIST request (no order); a full request without one is shown by its customer.
          const orderNumber = full ? (full.order?.order_number ?? null) : brief!.order_number;
          const token = full ? (full.order?.token_no ?? null) : brief!.token_no;
          const own = full ? full.requested_by_name === me : brief!.own;
          const subject = orderNumber === null ? blacklistSubject(full?.customer?.name) : `${token !== null ? `Token ${token} · ` : ''}#${orderNumber}`;
          return (
            <li key={request.id} className="flex items-center gap-2 py-1.5" data-testid={`waiting-${request.id}`}>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold text-ink">
                  AR-{request.request_number} · {request.kind === 'BLACKLIST' ? subject : `${KIND_LABELS[request.kind]} · ${subject}`}
                  {full && request.kind !== 'BLACKLIST' ? ` · ${formatRs(full.amount)}` : ''}
                </span>
                <span className="block text-[12px]">
                  {request.requested_by_name} · asked {formatTime(request.created_at)}
                  {full ? ` · ${full.reason}` : ''}
                </span>
              </span>
              {own ? (
                <Button size="sm" variant="secondary" onClick={() => void withdraw(request.id)} loading={busy === request.id}>
                  Withdraw
                </Button>
              ) : approver ? (
                <Link to={`/pos/approvals?open=${encodeURIComponent(request.id)}`} className="rounded-control border border-line-strong px-3 py-1.5 text-[13px] font-semibold text-ink hover:bg-canvas-hover">
                  Open
                </Link>
              ) : null}
            </li>
          );
        })}
      </ul>
      {pending.count > requests.length ? <p className="text-[12px]">Showing {requests.length} of {pending.count}; the rest are under Approvals.</p> : null}
      {problem ? (
        <p role="alert" className="text-[12.5px] font-medium text-danger-700">
          {problem}
        </p>
      ) : null}
    </section>
  );
}

const COUNT_STATE_LABELS: Record<NonNullable<DepartmentCountState['count']>['status'], string> = {
  COUNTING: 'Counting',
  SUBMITTED: 'Waiting for review',
  FINALISED: 'Finalised',
};

/** POS-6 (7.3, 11): "Not counted today: Pizza, Juice — count after the kitchen closes", then each location's state. */
function CountReminder({ locations }: { locations: DepartmentCountState[] }) {
  const missing = locations.filter(location => location.count === null);
  return (
    <section className="flex flex-col gap-1 rounded-control border border-line bg-canvas-muted px-3 py-2" aria-label="Department counts today" data-testid="count-reminder">
      <p className="font-semibold text-ink">
        {missing.length > 0
          ? `Not counted today: ${missing.map(location => location.location_name).join(', ')} — count after the kitchen closes.`
          : 'Every department location has a count today.'}
      </p>
      <ul className="flex flex-col text-[12.5px]">
        {locations.map(location => (
          <li key={location.location_id} data-testid={`count-state-${location.location_id}`}>
            {location.location_name}
            {location.department_names.length > 0 && location.department_names.join(', ') !== location.location_name ? ` (${location.department_names.join(', ')})` : ''}:{' '}
            {location.count ? `${COUNT_STATE_LABELS[location.count.status]} · ${location.count.count_number}` : 'not counted'}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** POS-5 (5.3, 14.8; PKQ-69): spares still open — not a blocker; the close counts them as wastage ("Unused at day close"). */
function UnusedSpares({ spares, count }: { spares: Spare[]; count: number }) {
  return (
    <section className="flex flex-col gap-1" aria-label="Unused spares" data-testid="unused-spares">
      <p className="font-semibold text-ink">
        {count} unused {count === 1 ? 'spare' : 'spares'} — will be counted as wastage when the day closes (not a blocker).
      </p>
      <ul className="flex flex-col text-[12.5px]">
        {spares.map(spare => (
          <li key={spare.id}>
            {spare.quantity - spare.used} × {spare.item_name}
            {spare.size_name !== 'Regular' ? ` ${spare.size_name}` : ''} (cancelled #{spare.order_number})
          </li>
        ))}
      </ul>
    </section>
  );
}

/** POS-5 (9.4, 14.8): after the close, a holder of `pos.report.view` opens the day report or prints the 80 mm summary. */
function DayClosedDialog({ day, onDone }: { day: BusinessDay; onDone: () => void }) {
  const user = useCurrentUser();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [printJob, setPrintJob] = useState<ReactNode>(null);
  const donePrinting = useCallback(() => setPrintJob(null), []);
  async function printSummary() {
    setBusy(true);
    setProblem(null);
    try {
      const [report, settings] = await Promise.all([getDayReport(day.id), getBillSettings().catch(() => null)]);
      setPrintJob(
        <DaySummary80 report={report} printedBy={user.display_name} printedAt={new Date().toISOString()} header={settings?.receipt_header ?? null} footer={settings?.receipt_footer ?? null} />,
      );
    } catch (error) {
      setProblem(describePosError(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      size="small"
      title="Day closed"
      onClose={onDone}
      footer={
        <>
          <Button variant="secondary" onClick={onDone}>
            Done
          </Button>
          <Button variant="secondary" onClick={() => void printSummary()} loading={busy}>
            Print summary
          </Button>
          <Link to={`/pos/reports/day?day=${encodeURIComponent(day.id)}`} className="inline-flex min-h-9 items-center rounded-control bg-action px-4 text-[13.5px] font-semibold text-on-action">
            Open day report
          </Link>
        </>
      }
    >
      <div className="flex flex-col gap-2 text-[14px] text-ink" data-testid="day-closed">
        <p>Business day {shortDate(day.business_date)} is closed. The next day&apos;s tokens start at 1.</p>
        {problem ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {problem}
          </p>
        ) : null}
      </div>
      {printJob ? <PrintPortal onDone={donePrinting}>{printJob}</PrintPortal> : null}
    </Modal>
  );
}
