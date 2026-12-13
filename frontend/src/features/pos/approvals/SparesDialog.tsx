import { useEffect, useState } from 'react';
import { Button, EmptyState, ErrorState, LoadingState, Modal } from '../../../design-system/components';
import { formatTime } from '../../../lib/format';
import { listSpares, wasteSpare } from '../api';
import { describePosError } from '../messages';
import type { Spare } from '../types';
import { ReasonField, reasonError } from './parts';

/** 5.3 quick reasons [DEFAULT texts]. */
const WASTE_REASON_CHIPS = ['Went cold', 'Dropped', 'Spoiled'] as const;

/**
 * Counter → Spares (docs/engineering/pos-5-contract.md 5.3, 6.13, 14.5; PKQ-69): the OPEN spares of the day —
 * food made for a cancelled line, kept for another customer. A holder of `pos.cancel.approve` marks one Wasted
 * with a reason; spares left at the day close are wasted by the close ("Unused at day close").
 */
export function SparesDialog({ dayId, canWaste, onClose }: { dayId: string | null; canWaste: boolean; onClose: () => void }) {
  const [spares, setSpares] = useState<Spare[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState(0);
  const [wasting, setWasting] = useState<Spare | null>(null);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let ignore = false;
    listSpares({ ...(dayId ? { day_id: dayId } : {}), status: 'OPEN' }).then(
      rows => {
        if (!ignore) setSpares(rows);
      },
      (failure: unknown) => {
        if (!ignore) setError(describePosError(failure));
      },
    );
    return () => {
      ignore = true;
    };
  }, [dayId, token]);

  async function waste() {
    setTouched(true);
    if (!wasting || reasonError(reason)) return;
    setBusy(true);
    setProblem(null);
    try {
      await wasteSpare(wasting.id, reason.trim());
      setWasting(null);
      setReason('');
      setTouched(false);
      setToken(value => value + 1);
    } catch (failure) {
      setProblem(describePosError(failure));
      setToken(value => value + 1);
    } finally {
      setBusy(false);
    }
  }

  let body;
  if (error) body = <ErrorState title="Couldn't load the spares" message={error} onRetry={() => setToken(value => value + 1)} />;
  else if (!spares) body = <LoadingState label="Loading spares…" rows={2} />;
  else if (spares.length === 0) body = <EmptyState title="No spare" message="Food made for a cancelled item appears here until another order uses it." />;
  else
    body = (
      <ul className="flex flex-col divide-y divide-line" aria-label="Open spares" data-testid="spares-list">
        {spares.map(spare => (
          <li key={spare.id} className="flex flex-wrap items-center gap-2 py-2 text-[14px]">
            <span className="min-w-0 flex-1">
              <span className="block font-semibold text-ink">
                Spare: {spare.quantity - spare.used} × {spare.item_name}
                {spare.size_name !== 'Regular' ? ` ${spare.size_name}` : ''} (cancelled #{spare.order_number})
              </span>
              <span className="block text-[12.5px] text-ink-secondary">since {formatTime(spare.created_at)}</span>
            </span>
            {canWaste ? (
              <Button size="sm" variant="secondary" onClick={() => setWasting(spare)}>
                Mark wasted
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    );

  return (
    <Modal open size="medium" title="Spares" onClose={onClose} dismissible={!busy}>
      <div className="flex flex-col gap-3">
        <p className="text-[13px] text-ink-secondary">A cancelled item is not wastage: the department uses it for the next order of the same item (Use spare). Only a wasted spare counts as wastage.</p>
        {body}
        {wasting ? (
          <div className="flex flex-col gap-2 rounded-control border border-warning-600 bg-warning-50 px-3 py-2" data-testid="waste-spare">
            <p className="text-[14px] font-semibold text-ink">
              Mark {wasting.quantity - wasting.used} × {wasting.item_name} wasted?
            </p>
            <ReasonField value={reason} onChange={setReason} chips={WASTE_REASON_CHIPS} showError={touched} disabled={busy} />
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" onClick={() => setWasting(null)} disabled={busy}>
                Back
              </Button>
              <Button size="sm" variant="danger" onClick={() => void waste()} loading={busy}>
                Mark wasted
              </Button>
            </div>
          </div>
        ) : null}
        {problem ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {problem}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
