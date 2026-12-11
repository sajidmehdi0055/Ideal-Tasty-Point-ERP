import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button, Modal, useToast } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { formatTime } from '../../../lib/format';
import { closeDay, listDays, startDay } from '../api';
import { describePosError } from '../messages';
import { formatMoney } from '../money';
import type { BusinessDay, DayCloseBlockers, PosOrder, PosOrderRow, ShiftSummary } from '../types';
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
}: {
  day: BusinessDay;
  onClosed: (day: BusinessDay) => void;
  /** An order handed over from this dialog (to update the board). */
  onOrderDone?: (order: PosOrder) => void;
  onClose: () => void;
  /** POS-3: Pay an unpaid order from the list (the Counter, with the closer's open shift). */
  onPay?: ((row: PosOrderRow) => void) | undefined;
}) {
  const toast = useToast();
  const user = useCurrentUser();
  const canManageShifts = can(user, 'pos.shift.manage');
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
  const [closing, setClosing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [blocking, setBlocking] = useState<DayCloseBlockers | null>(null);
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

  async function close() {
    setClosing(true);
    setProblem(null);
    try {
      const closed = await closeDay(day.id);
      toast.success({ title: 'Day closed', detail: `Business day ${shortDate(closed.business_date)} is closed. The next day's tokens start at 1.` });
      onClosed(closed);
    } catch (error) {
      if (error instanceof ApiError && (error.code === 'DAY_HAS_OPEN_ORDERS' || error.code === 'DAY_HAS_UNPAID_ORDERS' || error.code === 'DAY_HAS_OPEN_SHIFTS')) {
        setBlocking(blockersOf(error));
      } else {
        setProblem(describePosError(error));
      }
    } finally {
      setClosing(false);
    }
  }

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
          {problem ? (
            <p role="alert" className="font-medium text-danger-700">
              {problem}
            </p>
          ) : null}
          {blocking ? (
            <div className="flex flex-col gap-3" role="alert">
              {blocking.open_orders.count > 0 || blocking.open_orders.orders.length > 0 || (blocking.unpaid_orders.count === 0 && blocking.open_shifts.length === 0) ? (
                <BlockList
                  title={
                    blocking.open_orders.count > 0
                      ? `${blocking.open_orders.count} ${blocking.open_orders.count === 1 ? 'order is' : 'orders are'} not Done yet. Hand ${blocking.open_orders.count === 1 ? 'it' : 'them'} over first.`
                      : blocking.unpaid_orders.count === 0 && blocking.open_shifts.length === 0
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
              {blocking.unpaid_orders.count > 0 ? (
                <BlockList
                  title={`${blocking.unpaid_orders.count} unpaid ${blocking.unpaid_orders.count === 1 ? 'order' : 'orders'}. Take the payment first.`}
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
            </div>
          ) : null}
        </div>
      </Modal>
      {handOver.dialog}
    </>
  );
}

/** The three lists of a day-close refusal; a POS-2 style answer (`count`, `orders`) is read too. */
export function blockersOf(error: ApiError): DayCloseBlockers {
  const details = error.details ?? {};
  const blockers = details.blockers as Partial<DayCloseBlockers> | undefined;
  const list = (value: unknown) => {
    const entry = value as { count?: unknown; orders?: unknown } | undefined;
    const orders = Array.isArray(entry?.orders) ? (entry.orders as PosOrderRow[]) : [];
    return { count: typeof entry?.count === 'number' ? entry.count : orders.length, orders };
  };
  if (!blockers) {
    return { open_orders: list(details), unpaid_orders: { count: 0, orders: [] }, open_shifts: [] };
  }
  return {
    open_orders: list(blockers.open_orders),
    unpaid_orders: list(blockers.unpaid_orders),
    open_shifts: Array.isArray(blockers.open_shifts) ? blockers.open_shifts : [],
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
                {ORDER_TYPE_LABELS[row.order_type]} · {row.tickets_ready} of {row.tickets_total} ready · {formatMoney(row.items_total)}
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
