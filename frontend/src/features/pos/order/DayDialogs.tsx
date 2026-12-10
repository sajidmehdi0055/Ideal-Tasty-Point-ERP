import { useEffect, useState } from 'react';
import { Button, Modal, useToast } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { closeDay, listDays, startDay } from '../api';
import { describePosError } from '../messages';
import { formatMoney } from '../money';
import type { BusinessDay, PosOrder, PosOrderRow } from '../types';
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
}: {
  day: BusinessDay;
  onClosed: (day: BusinessDay) => void;
  /** An order handed over from this dialog (to update the board). */
  onOrderDone?: (order: PosOrder) => void;
  onClose: () => void;
}) {
  const toast = useToast();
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
  const [blocking, setBlocking] = useState<{ count: number; orders: PosOrderRow[] } | null>(null);
  const handOver = useHandOver(order => {
    setBlocking(current =>
      current ? { count: Math.max(0, current.count - 1), orders: current.orders.filter(row => row.id !== order.id) } : current,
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
      if (error instanceof ApiError && error.code === 'DAY_HAS_OPEN_ORDERS') {
        const orders = Array.isArray(error.details?.orders) ? (error.details.orders as PosOrderRow[]) : [];
        const count = typeof error.details?.count === 'number' ? error.details.count : orders.length;
        setBlocking({ count, orders });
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
            <div className="flex flex-col gap-2" role="alert">
              <p className="font-semibold text-warning-700">
                {blocking.count > 0
                  ? `${blocking.count} ${blocking.count === 1 ? 'order is' : 'orders are'} not Done yet. Hand ${blocking.count === 1 ? 'it' : 'them'} over first.`
                  : 'Every listed order is Done now. Close the day again.'}
              </p>
              <ul className="flex flex-col divide-y divide-line" aria-label="Orders not Done">
                {blocking.orders.map(row => (
                  <li key={row.id} className="flex items-center gap-2 py-1.5">
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold text-ink">{orderLabel(row)}</span>
                      <span className="block text-[12px]">
                        {ORDER_TYPE_LABELS[row.order_type]} · {row.tickets_ready} of {row.tickets_total} ready · {formatMoney(row.items_total)}
                      </span>
                    </span>
                    <Button
                      size="sm"
                      onClick={() => handOver.start({ id: row.id, label: orderLabel(row) })}
                      loading={handOver.busyId === row.id}
                      aria-label={`Done: hand over ${orderLabel(row)}`}
                    >
                      Done
                    </Button>
                  </li>
                ))}
              </ul>
              {blocking.count > blocking.orders.length ? (
                <p className="text-[12px]">Showing {blocking.orders.length} of {blocking.count}; the rest are on the order board.</p>
              ) : null}
            </div>
          ) : null}
        </div>
      </Modal>
      {handOver.dialog}
    </>
  );
}
