import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Button, Modal, Select } from '../../../design-system/components';
import { formatTime } from '../../../lib/format';
import { getCurrentShift, getShift, listShifts } from '../api';
import { describePosError, TOP_BAR_TEXT } from '../messages';
import type { ShiftDetail, ShiftSummary } from '../types';
import { PrintPortal } from './receipt/print';
import { ShiftReport } from './receipt/Receipts';
import { ShiftFiguresView } from './shift-parts';

/**
 * Mahir 1.10 Register Detail (docs/engineering/mahir-1.10-top-bar-contract.md 9 F-6, D-11; design `dReg`): the open
 * shift's figures in a top-bar popup — the My shift `ShiftFiguresView` (compact) with the split cash out lines —
 * read again when it opens and whenever the bar's figure changes — and Print (80 mm) = the existing `ShiftReport`. A holder of `pos.shift.manage` may pick any open shift of the
 * branch (`GET /api/pos/shifts?status=OPEN`, then `GET /api/pos/shifts/:id`): his own by default, else the first.
 */
type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; shift: ShiftDetail | null };

export function RegisterDetailDialog({ ownShift, canManage, onClose }: { ownShift: ShiftDetail | null; canManage: boolean; onClose: () => void }) {
  const [openShifts, setOpenShifts] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; rows: ShiftSummary[] }>({ status: 'loading' });
  const [picked, setPicked] = useState<string | null>(null);
  /** The detail of the shift shown, keyed by its id. */
  const [detail, setDetail] = useState<{ id: string; load: Load } | null>(null);
  const [token, setToken] = useState(0);
  const [printing, setPrinting] = useState<ReactNode | null>(null);
  const donePrinting = useCallback(() => setPrinting(null), []);

  useEffect(() => {
    if (!canManage) return undefined;
    let ignore = false;
    listShifts({ status: 'OPEN', limit: 50 }).then(
      page => {
        if (!ignore) setOpenShifts({ status: 'live', rows: page.rows });
      },
      (error: unknown) => {
        if (!ignore) setOpenShifts({ status: 'error', message: describePosError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [canManage, token]);

  // His own shift by default, else the first open shift of the branch.
  const firstOpen = openShifts.status === 'live' ? (openShifts.rows[0]?.id ?? null) : null;
  const pickedId = picked ?? ownShift?.id ?? firstOpen;
  const showingOwn = ownShift !== null && pickedId === ownShift.id;
  const ownFigures = showingOwn ? ownShift.figures.expected_cash : null;

  useEffect(() => {
    if (!pickedId) return undefined;
    let ignore = false;
    (showingOwn ? getCurrentShift().then(answer => answer.shift) : getShift(pickedId)).then(
      shift => {
        if (!ignore) setDetail({ id: pickedId, load: { status: 'live', shift } });
      },
      (error: unknown) => {
        if (!ignore) setDetail({ id: pickedId, load: { status: 'error', message: describePosError(error) } });
      },
    );
    return () => {
      ignore = true;
    };
  }, [pickedId, showingOwn, ownFigures, token]);

  let load: Load;
  if (pickedId) load = detail?.id === pickedId ? detail.load : { status: 'loading' };
  else if (!canManage) load = { status: 'live', shift: null };
  else if (openShifts.status === 'error') load = openShifts;
  else load = openShifts.status === 'loading' ? { status: 'loading' } : { status: 'live', shift: null };

  const shift = load.status === 'live' ? load.shift : null;
  let body: ReactNode;
  if (load.status === 'loading')
    body = (
      <p className="py-6 text-center text-[13.5px] text-ink-muted" role="status">
        Loading the register…
      </p>
    );
  else if (load.status === 'error')
    body = (
      <p role="alert" className="flex flex-wrap items-center justify-center gap-2 py-6 text-[13.5px] font-medium text-danger-700">
        {load.message}
        <Button
          size="xs"
          variant="secondary"
          onClick={() => {
            setDetail(null);
            setToken(value => value + 1);
          }}
        >
          Try again
        </Button>
      </p>
    );
  else if (!shift) body = <p className="py-6 text-center text-[13.5px] text-ink-muted">{canManage ? TOP_BAR_TEXT.noOpenShifts : TOP_BAR_TEXT.noShift}</p>;
  else
    body = (
      <>
        <p className="text-[13px] text-ink-muted" data-testid="register-detail-line">
          {shift.cashier_name} · {shift.counter_name} · {TOP_BAR_TEXT.shiftSince(formatTime(shift.opened_at))} {shift.status === 'OPEN' ? TOP_BAR_TEXT.openTag : ''}
        </p>
        <ShiftFiguresView shift={shift} compact />
      </>
    );

  return (
    <Modal
      open
      size="lg"
      title={TOP_BAR_TEXT.detailTitle}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {TOP_BAR_TEXT.close}
          </Button>
          <Button variant="secondary" disabled={!shift} onClick={() => shift && setPrinting(<ShiftReport shift={shift} />)}>
            {TOP_BAR_TEXT.printSlip}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3" data-testid="register-detail">
        {canManage && openShifts.status === 'live' && openShifts.rows.length > 0 ? (
          <Select
            label={TOP_BAR_TEXT.pickShift}
            value={pickedId ?? ''}
            onChange={event => setPicked(event.target.value)}
            options={openShifts.rows.map(row => ({ value: row.id, label: `${row.counter_name} · ${row.cashier_name} · ${formatTime(row.opened_at)}` }))}
          />
        ) : null}
        {body}
      </div>
      {printing ? <PrintPortal onDone={donePrinting}>{printing}</PrintPortal> : null}
    </Modal>
  );
}
