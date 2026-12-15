import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button, EmptyState, ErrorState, LoadingState, NoAccessState, PageIntro, useToast } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDateTime, formatTime } from '../../../lib/format';
import { getCurrentShift, getPosStart } from '../api';
import { describePosError } from '../messages';
import { formatRs } from '../money';
import type { PosStart, ShiftDetail } from '../types';
import { PrintPortal } from './receipt/print';
import { ShiftReport } from './receipt/Receipts';
import { CashEntryDialog, CloseShiftDialog, OpenShiftDialog, ShiftFiguresView } from './shift-parts';
import { PurchaserAdvanceDialog } from './PurchaserAdvanceDialog';

/**
 * My shift (`/pos/shift`, docs/engineering/pos-3-contract.md 13.6, 8;
 * `pos.shift.own`): one request (`GET /api/pos/shifts/current`). The cashier
 * sees his figures ("Hisaab dekh kar", PKQ-06): expected cash in the drawer,
 * cash sales, collections, cash in / out, float, sales per method, bills,
 * pending credit requests, and the entries. Cash in / out with a reason, and
 * Close shift (counted vs expected; a reason for a difference, PKQ-36); after
 * the close a summary and Print shift report. Every save updates the page
 * from its own answer (ADR-0021).
 */
export function MyShiftPage() {
  const user = useCurrentUser();
  if (!can(user, 'pos.shift.own')) {
    return <NoAccessState title="You don't have access to My shift" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <MyShiftScreen />;
}

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; shift: ShiftDetail | null };

function MyShiftScreen() {
  const user = useCurrentUser();
  const toast = useToast();
  const canCash = can(user, 'pos.cash.inout');
  // PUR-2 (pur-2-contract 13.4, PKQ-83): a drawer advance to a purchaser, beside Cash out.
  const canAdvance = canCash && can(user, 'purchaser.advance.drawer');
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [token, setToken] = useState(0);
  /** The shift this page just closed (the current shift is then null): its summary and report. */
  const [closed, setClosed] = useState<ShiftDetail | null>(null);
  const [dialog, setDialog] = useState<'CASH_IN' | 'CASH_OUT' | 'CLOSE' | 'OPEN' | 'PURCHASER_ADVANCE' | null>(null);
  const [start, setStart] = useState<PosStart | null>(null);
  const [printing, setPrinting] = useState<ReactNode | null>(null);
  const donePrinting = useCallback(() => setPrinting(null), []);

  useEffect(() => {
    let ignore = false;
    getCurrentShift().then(
      answer => {
        if (!ignore) setLoad({ status: 'live', shift: answer.shift });
      },
      (error: unknown) => {
        if (!ignore) setLoad(current => (current.status === 'live' ? current : { status: 'error', message: describePosError(error) }));
      },
    );
    return () => {
      ignore = true;
    };
  }, [token]);

  // Open shift needs the counters with their open shifts (only in the start data): read when the dialog opens.
  useEffect(() => {
    if (dialog !== 'OPEN' || start) return undefined;
    let ignore = false;
    getPosStart().then(
      answer => {
        if (!ignore) setStart(answer);
      },
      (error: unknown) => {
        if (!ignore) {
          toast.error({ title: "Couldn't read the counters", detail: describePosError(error) });
          setDialog(null);
        }
      },
    );
    return () => {
      ignore = true;
    };
  }, [dialog, start, toast]);

  const shift = load.status === 'live' ? load.shift : null;
  const setShift = (next: ShiftDetail | null) => setLoad({ status: 'live', shift: next });

  let body: ReactNode;
  if (load.status === 'loading') body = <LoadingState label="Loading your shift…" rows={4} />;
  else if (load.status === 'error') body = <ErrorState title="Couldn't load your shift" message={load.message} onRetry={() => setToken(value => value + 1)} />;
  else if (closed && !shift) {
    body = (
      <div className="flex flex-col gap-4" data-testid="closed-summary">
        <p role="status" className="rounded-card border border-success-50 bg-success-50 px-4 py-3 text-[15px] font-semibold text-success-700">
          Shift closed at {closed.closed_at ? formatTime(closed.closed_at) : ''}. A Manager reviews it later. You can still take orders without payment; payments need a new shift.
        </p>
        <ShiftFiguresView shift={closed} />
      </div>
    );
  } else if (!shift) {
    body = (
      <EmptyState
        title="No open shift"
        message="Open your shift with the float in the drawer to take payments."
        action={<Button onClick={() => setDialog('OPEN')}>Open shift</Button>}
      />
    );
  } else body = <ShiftFiguresView shift={shift} />;

  const actions = shift ? (
    <div className="flex flex-wrap gap-2">
      {canCash ? (
        <>
          <Button variant="secondary" className="min-h-11" onClick={() => setDialog('CASH_IN')}>
            Cash in
          </Button>
          <Button variant="secondary" className="min-h-11" onClick={() => setDialog('CASH_OUT')}>
            Cash out
          </Button>
          {canAdvance ? (
            <Button variant="secondary" className="min-h-11" onClick={() => setDialog('PURCHASER_ADVANCE')}>
              Purchaser advance
            </Button>
          ) : null}
        </>
      ) : null}
      <Button variant="danger" className="min-h-11" onClick={() => setDialog('CLOSE')}>
        Close shift
      </Button>
    </div>
  ) : closed ? (
    <div className="flex flex-wrap gap-2">
      <Button className="min-h-11" onClick={() => setPrinting(<ShiftReport shift={closed} />)}>
        Print shift report
      </Button>
      <Button variant="secondary" className="min-h-11" onClick={() => setDialog('OPEN')}>
        Open a new shift
      </Button>
    </div>
  ) : null;

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="My shift"
        description={
          shift
            ? `${shift.counter_name} · opened ${formatDateTime(shift.opened_at)} · expected cash ${formatRs(shift.figures.expected_cash)}`
            : 'Your cash account at the counter: float, sales, collections, cash in and out.'
        }
        actions={actions}
      />
      {body}
      <p className="text-[13px]">
        <Link to="/pos" className="font-semibold text-primary-700 hover:underline">
          Back to the Counter
        </Link>
      </p>

      {shift && (dialog === 'CASH_IN' || dialog === 'CASH_OUT') ? (
        <CashEntryDialog
          shift={shift}
          kind={dialog}
          onSaved={next => {
            setShift(next);
            setDialog(null);
            toast.success({ title: dialog === 'CASH_IN' ? 'Cash in saved' : 'Cash out saved', detail: `Expected cash now ${formatRs(next.figures.expected_cash)}.` });
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {shift && dialog === 'CLOSE' ? (
        <CloseShiftDialog
          shift={shift}
          closingOther={false}
          onClosed={detail => {
            setClosed(detail);
            setShift(null);
            setDialog(null);
            toast.success({ title: 'Shift closed' });
          }}
          onFigures={figures => setShift({ ...shift, figures })}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === 'OPEN' && start ? (
        <OpenShiftDialog
          counters={start.counters.map(counter => ({ id: counter.id, name: counter.name, open_shift: counter.open_shift ?? null }))}
          defaultCounterId={null}
          onOpened={() => {
            setDialog(null);
            setStart(null);
            setClosed(null);
            setToken(value => value + 1);
            toast.success({ title: 'Shift open' });
          }}
          onClose={() => {
            setDialog(null);
            setStart(null);
          }}
        />
      ) : null}
      {shift && dialog === 'PURCHASER_ADVANCE' ? (
        <PurchaserAdvanceDialog
          shift={shift}
          onGiven={name => {
            setDialog(null);
            setToken(value => value + 1);
            toast.success({ title: `Advance given to ${name}` });
          }}
          onShiftNotOpen={() => {
            toast.error({ title: 'Your shift is not open' });
            setToken(value => value + 1);
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {printing ? <PrintPortal onDone={donePrinting}>{printing}</PrintPortal> : null}
    </div>
  );
}
