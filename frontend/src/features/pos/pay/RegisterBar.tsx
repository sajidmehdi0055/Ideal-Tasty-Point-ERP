import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, useToast } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { formatTime } from '../../../lib/format';
import { useLiveRows } from '../../../lib/live';
import { getCurrentShift } from '../api';
import { CUSTOMER_DELIVERY_TEXT, describePosError, TOP_BAR_TEXT } from '../messages';
import { formatMoney, formatRs, paisaOf } from '../money';
import { BlacklistDialog } from '../order/BlacklistDialog';
import { CustomerAddressesDialog } from '../order/CustomerAddressesDialog';
import { RiderAreaDialog } from '../riders/RiderAreaDialog';
import type { DeliveryArea, HandoverCandidate, PosOrderRow, RiderRow, ShiftDetail } from '../types';
import { ExpenseListDialog } from './ExpenseListDialog';
import { RegisterDetailDialog } from './RegisterDetailDialog';
import { CashEntryDialog, type CorrectionTarget } from './shift-parts';

/**
 * Mahir 1.10 (docs/engineering/mahir-1.10-top-bar-contract.md 9 F-1; owner-approved Counter design, the "Register"
 * toolbar under the header): "Register · {cashier} · Shift {hh:mm} se", the buttons + Add Expense, Expense List,
 * Cash Handover, Register Detail, and "Drawer mein cash" on the right. The drawer figure is the caller's open shift
 * (`GET /api/pos/shifts/current`), read again on `refreshKey` (this Counter's own saves) and after a live order row (a
 * payment, a refund a Manager approved elsewhere), and replaced by the answer of every save (ADR-0021). Add Expense / Cash Handover: `pos.cash.inout`, disabled without an open shift. Expense List:
 * `pos.shift.own` or `pos.shift.manage`. Register Detail: `pos.shift.own` (and `pos.shift.manage` for the picker).
 * No bar for a session with none of them.
 *
 * Mahir 1.11 (mahir-1.11-customer-delivery-contract.md 6 F-1): after Register Detail, Blacklist and Customer
 * addresses (`customer.view`) and Rider aur area (`pos.delivery.handover`); none needs an open shift. One dialog at a time.
 */
/** A burst of live order rows gives one read of the drawer. */
export const DRAWER_LIVE_DEBOUNCE_MS = 600;

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; shift: ShiftDetail | null };
type Dialog =
  | { kind: 'EXPENSE' } | { kind: 'HANDOVER' } | { kind: 'LIST' } | { kind: 'DETAIL' } | { kind: 'CORRECTION'; target: CorrectionTarget }
  | { kind: 'BLACKLIST' } | { kind: 'ADDRESSES' } | { kind: 'RIDER_AREA' };

/** Mahir 1.11: what the Counter gives the customer / delivery windows (riders live, the start data's areas, the hand-over). */
export interface RegisterBarDelivery {
  riders: readonly RiderRow[];
  areas: readonly DeliveryArea[];
  /** The board's In-kitchen rows (live): Rider aur area lists their delivery orders too (B5 has Ready / Done only). */
  inKitchen?: readonly PosOrderRow[] | undefined;
  onHandOver?: ((row: HandoverCandidate) => void) | undefined;
}

export function RegisterBar({
  refreshKey = '',
  shiftOpen = true,
  delivery,
}: {
  refreshKey?: string | number;
  /** Mahir 1.11 (F-1, F-4): the Counter's riders, areas and hand-over (absent: no riders, areas read by the window, no Hand over). */
  delivery?: RegisterBarDelivery | undefined;
  /** The Counter's start data says whether the caller has an open shift: without one nothing is read. */
  shiftOpen?: boolean;
}) {
  const user = useCurrentUser();
  const toast = useToast();
  const canCash = can(user, 'pos.cash.inout');
  const canOwn = can(user, 'pos.shift.own');
  const reads = canOwn && shiftOpen;
  const canManage = can(user, 'pos.shift.manage');
  const canCustomers = can(user, 'customer.view');
  const canRiderArea = can(user, 'pos.delivery.handover');
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  /** Read again by the Expense List after a correction. */
  const [listToken, setListToken] = useState(0);

  /** Counts reads and saves: an answer older than the last save must not bring the old figure back. */
  const turn = useRef(0);
  useEffect(() => {
    if (!reads) return undefined;
    let ignore = false;
    turn.current += 1;
    const mine = turn.current;
    getCurrentShift().then(
      answer => {
        if (!ignore && mine === turn.current) setLoad({ status: 'live', shift: answer.shift });
      },
      (error: unknown) => {
        // A live re-read that fails keeps the figure on screen.
        if (!ignore) setLoad(current => (current.status === 'live' ? current : { status: 'error', message: describePosError(error) }));
      },
    );
    return () => {
      ignore = true;
    };
  }, [reads, refreshKey, token]);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToken(value => value + 1), DRAWER_LIVE_DEBOUNCE_MS);
  }, []);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  useLiveRows('POS_ORDER', { onData: refresh, onReset: refresh });

  if (!canCash && !canOwn && !canManage && !canCustomers && !canRiderArea) return null;
  // Without pos.shift.own, or without an open shift, there is no own shift to read.
  const shift = reads && load.status === 'live' ? load.shift : null;
  const open = shift !== null && shift.status === 'OPEN';
  const noShift = open ? undefined : TOP_BAR_TEXT.noShift;
  const saved = (next: ShiftDetail) => {
    turn.current += 1;
    setLoad({ status: 'live', shift: next });
  };
  const buttonClass = 'pos-3d min-h-8 px-2.5! text-[12.5px]!'; // UI Counter 1: smaller, raised

  return (
    <div role="toolbar" aria-label={TOP_BAR_TEXT.register} className="flex flex-wrap items-center gap-2 rounded-card border border-line bg-canvas px-3 py-2 shadow-card" data-testid="register-bar">
      <span className="mr-1 text-[13px] text-ink-muted" data-testid="register-line">
        {TOP_BAR_TEXT.register} · {open ? shift.cashier_name : (user?.display_name ?? '')} · {open ? TOP_BAR_TEXT.shiftSince(formatTime(shift.opened_at)) : TOP_BAR_TEXT.noShift}
      </span>
      {canCash ? (
        <Button size="sm" variant="secondary" className={buttonClass} disabled={!open} title={noShift} onClick={() => setDialog({ kind: 'EXPENSE' })}>
          {TOP_BAR_TEXT.addExpense}
        </Button>
      ) : null}
      {canOwn || canManage ? (
        <Button size="sm" variant="secondary" className={buttonClass} onClick={() => setDialog({ kind: 'LIST' })}>
          {TOP_BAR_TEXT.expenseList}
        </Button>
      ) : null}
      {canCash ? (
        <Button size="sm" variant="secondary" className={buttonClass} disabled={!open} title={noShift} onClick={() => setDialog({ kind: 'HANDOVER' })}>
          {TOP_BAR_TEXT.cashHandover}
        </Button>
      ) : null}
      {canOwn || canManage ? (
        <Button size="sm" variant="secondary" className={buttonClass} disabled={!open && !canManage} title={open || canManage ? undefined : TOP_BAR_TEXT.noShift} onClick={() => setDialog({ kind: 'DETAIL' })}>
          {TOP_BAR_TEXT.registerDetail}
        </Button>
      ) : null}
      {canCustomers ? (
        <Button size="sm" variant="secondary" className={buttonClass} onClick={() => setDialog({ kind: 'BLACKLIST' })}>
          {CUSTOMER_DELIVERY_TEXT.blacklistButton}
        </Button>
      ) : null}
      {canCustomers ? (
        <Button size="sm" variant="secondary" className={buttonClass} onClick={() => setDialog({ kind: 'ADDRESSES' })}>
          {CUSTOMER_DELIVERY_TEXT.addressesButton}
        </Button>
      ) : null}
      {canRiderArea ? (
        <Button size="sm" variant="secondary" className={buttonClass} onClick={() => setDialog({ kind: 'RIDER_AREA' })}>
          {CUSTOMER_DELIVERY_TEXT.riderAreaButton}
        </Button>
      ) : null}
      <span className="flex-1" />
      {reads && load.status === 'error' ? (
        <span className="flex items-center gap-2 text-[13px] text-danger-700" role="alert">
          {TOP_BAR_TEXT.drawer}: — {load.message}
          <Button size="xs" variant="secondary" onClick={() => setToken(value => value + 1)}>
            Try again
          </Button>
        </span>
      ) : open ? (
        <span className="text-[13px] font-bold tabular-nums text-ink" data-testid="drawer-cash">
          {TOP_BAR_TEXT.drawer}: {formatMoney(shift.figures.expected_cash)} Rs
        </span>
      ) : load.status === 'loading' && reads ? (
        <span className="text-[13px] text-ink-muted" role="status">
          {TOP_BAR_TEXT.drawer}: …
        </span>
      ) : null}

      {dialog?.kind === 'EXPENSE' && open ? (
        <CashEntryDialog
          shift={shift}
          purpose="EXPENSE"
          onSaved={next => {
            const spent = paisaOf(shift.figures.expected_cash) - paisaOf(next.figures.expected_cash);
            saved(next);
            setDialog(null);
            toast.success({ title: TOP_BAR_TEXT.expenseSaved(formatRs(spent < 0n ? 0n : spent)) });
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'HANDOVER' && open ? (
        <CashEntryDialog
          shift={shift}
          purpose="HANDOVER"
          onSaved={next => {
            const given = paisaOf(shift.figures.expected_cash) - paisaOf(next.figures.expected_cash);
            saved(next);
            setDialog(null);
            toast.success({ title: TOP_BAR_TEXT.handoverSaved(formatRs(given < 0n ? 0n : given)) });
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'CORRECTION' && open ? (
        <CashEntryDialog
          shift={shift}
          purpose="CORRECTION"
          correction={dialog.target}
          onSaved={next => {
            saved(next);
            setListToken(value => value + 1);
            setDialog({ kind: 'LIST' });
            toast.success({ title: TOP_BAR_TEXT.correctionSaved });
          }}
          onClose={() => setDialog({ kind: 'LIST' })}
        />
      ) : null}
      {dialog?.kind === 'LIST' ? (
        <ExpenseListDialog
          openShift={open ? shift : null}
          canCorrect={canCash}
          canManage={canManage}
          refreshToken={listToken}
          onCorrect={target => setDialog({ kind: 'CORRECTION', target })}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'DETAIL' ? <RegisterDetailDialog ownShift={open ? shift : null} canManage={canManage} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'BLACKLIST' ? <BlacklistDialog onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'ADDRESSES' ? <CustomerAddressesDialog areas={delivery?.areas} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'RIDER_AREA' ? (
        <RiderAreaDialog
          riders={delivery?.riders ?? []}
          areas={delivery?.areas ?? []}
          inKitchen={delivery?.inKitchen}
          onHandOver={
            delivery?.onHandOver
              ? row => {
                  setDialog(null);
                  delivery.onHandOver?.(row);
                }
              : undefined
          }
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}
