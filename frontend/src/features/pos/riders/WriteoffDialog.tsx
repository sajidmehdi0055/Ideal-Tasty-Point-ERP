import { useEffect, useState } from 'react';
import { Badge, Button, ErrorState, LoadingState, Modal } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { formatTime } from '../../../lib/format';
import { getRiderOutstanding, writeOffRider } from '../api';
import { ReasonField, reasonError, useActionKey } from '../approvals/parts';
import { describePosError } from '../messages';
import { formatRs, paisaOf } from '../money';
import type { RiderOutstanding, RiderRow, RiderWriteoff } from '../types';
import { sumMoney } from './rider-math';

/** 14.7 quick reasons [DEFAULT texts]. */
const WRITEOFF_REASON_CHIPS = ['Rider did not come back', 'Rider left the job', 'Money lost'] as const;

/**
 * "Write off…" (docs/engineering/pos-5-contract.md 5.5, 6.9, 14.7; POS-4 O-21, PKQ-70): `pos.rider.writeoff`
 * (Owner, Manager). The rider's OUT orders not paid before and his change not back, ticked one by one, with the
 * totals — "Rs 1,150 will be written off and become Imran's debt"; orders not yet due are marked "Not due yet"
 * and need the tick "Write off before due time"; a reason; a second confirmation. `Idempotency-Key`.
 */
export function WriteoffDialog({ rider, onDone, onClose }: { rider: Pick<RiderRow, 'id' | 'name'>; onDone: (result: { writeoff: RiderWriteoff; rider: RiderRow }) => void; onClose: () => void }) {
  const [data, setData] = useState<RiderOutstanding | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [token, setToken] = useState(0);
  const [handovers, setHandovers] = useState<Set<string>>(new Set());
  const [slips, setSlips] = useState<Set<string>>(new Set());
  const [beforeDue, setBeforeDue] = useState(false);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const keyFor = useActionKey();

  useEffect(() => {
    let ignore = false;
    getRiderOutstanding(rider.id).then(
      answer => {
        if (ignore) return;
        setData(answer);
        setLoadError(null);
        setHandovers(new Set());
        setSlips(new Set());
      },
      (error: unknown) => {
        if (!ignore) setLoadError(describePosError(error));
      },
    );
    return () => {
      ignore = true;
    };
  }, [rider.id, token]);

  // The server's clock of the read (due times are compared on it, not this device's).
  const now = data ? Date.parse(data.server_time) : 0;
  const owed = data ? data.handovers.filter(handover => !handover.paid_before) : [];
  const chosenOrders = owed.filter(handover => handovers.has(handover.id));
  const chosenChange = data ? data.change.filter(slip => slips.has(slip.slip_id)) : [];
  const notDue = chosenOrders.some(handover => Date.parse(handover.due_at) > now);
  const total = sumMoney([...chosenOrders.map(handover => handover.amount_due), ...chosenChange.map(slip => slip.amount)]);
  const nothing = chosenOrders.length === 0 && chosenChange.length === 0;

  function toggle(set: Set<string>, id: string, update: (next: Set<string>) => void) {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    update(next);
    setConfirming(false);
  }

  function check(): boolean {
    setTouched(true);
    if (nothing || reasonError(reason)) return false;
    if (notDue && !beforeDue) {
      setProblem("Not due yet — tick 'Write off before due time' to go on.");
      return false;
    }
    setProblem(null);
    return true;
  }

  async function submit() {
    if (!check()) return;
    const body = {
      handover_ids: chosenOrders.map(handover => handover.id),
      change_slip_ids: chosenChange.map(slip => slip.slip_id),
      reason: reason.trim(),
      expected_total: total,
      ...(notDue && beforeDue ? { before_due_confirmed: true } : {}),
    };
    setSaving(true);
    try {
      onDone(await writeOffRider(rider.id, body, keyFor(body)));
    } catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      setConfirming(false);
      setProblem(describePosError(error));
      if (code === 'RIDER_TOTAL_CHANGED' || code === 'HANDOVER_NOT_OUT' || code === 'CHANGE_NOT_OUT' || code === 'HANDOVER_PAID_BEFORE') setToken(value => value + 1);
    } finally {
      setSaving(false);
    }
  }

  let body;
  if (loadError) body = <ErrorState title="Couldn't read what the rider owes" message={loadError} onRetry={() => setToken(value => value + 1)} />;
  else if (!data) body = <LoadingState label="Reading what the rider owes…" rows={3} />;
  else
    body = (
      <div className="flex flex-col gap-3" data-testid="writeoff-dialog">
        <p className="text-[13.5px] text-ink-secondary">
          Only for a rider who never came back. The orders stay sold and unpaid; the amount becomes {rider.name}&apos;s debt until he pays it at any POS.
        </p>
        {data.handovers.length + data.change.length === 0 ? <p className="text-[14px] text-ink">Nothing is out with {rider.name}.</p> : null}
        <ul className="flex flex-col divide-y divide-line rounded-control border border-line" aria-label="Orders and change out">
          {data.handovers.map(handover => {
            const due = Date.parse(handover.due_at) > now;
            return (
              <li key={handover.id} className="flex items-center gap-3 px-3 py-2">
                <input
                  type="checkbox"
                  className="h-6 w-6"
                  aria-label={`Write off order #${handover.order_number}`}
                  checked={handovers.has(handover.id)}
                  disabled={handover.paid_before || saving}
                  onChange={() => toggle(handovers, handover.id, setHandovers)}
                />
                <span className="min-w-0 flex-1 text-[13.5px]">
                  <span className="block font-semibold text-ink">
                    {handover.token_no !== null ? `Token ${handover.token_no} · ` : ''}#{handover.order_number} · {handover.customer_name} · {handover.area.name}
                  </span>
                  <span className="block text-[12px] text-ink-secondary">
                    slip {handover.slip_number} · handed {formatTime(handover.handed_at)} · due {formatTime(handover.due_at)}
                  </span>
                </span>
                {handover.paid_before ? <Badge tone="neutral">Paid before — nothing owed</Badge> : due ? <Badge tone="warning">Not due yet</Badge> : <Badge tone="danger">Late</Badge>}
                <span className="w-24 text-right text-[14px] font-bold tabular-nums text-ink">{formatRs(handover.amount_due)}</span>
              </li>
            );
          })}
          {data.change.map(slip => (
            <li key={slip.slip_id} className="flex items-center gap-3 px-3 py-2">
              <input
                type="checkbox"
                className="h-6 w-6"
                aria-label={`Write off change of slip ${slip.slip_number}`}
                checked={slips.has(slip.slip_id)}
                disabled={saving}
                onChange={() => toggle(slips, slip.slip_id, setSlips)}
              />
              <span className="min-w-0 flex-1 text-[13.5px] font-semibold text-ink">
                Change of slip {slip.slip_number} · given {formatTime(slip.handed_at)} at {slip.counter_name}
              </span>
              <span className="w-24 text-right text-[14px] font-bold tabular-nums text-ink">{formatRs(slip.amount)}</span>
            </li>
          ))}
        </ul>
        <p className="text-[16px] font-extrabold text-ink" data-testid="writeoff-total">
          {formatRs(total)} will be written off and become {rider.name}&apos;s debt
        </p>
        {notDue ? (
          <label className="inline-flex min-h-11 items-center gap-2 rounded-control border-2 border-warning-600 bg-warning-50 px-3 text-[14px] font-bold text-warning-700">
            <input type="checkbox" className="h-6 w-6" checked={beforeDue} onChange={event => setBeforeDue(event.target.checked)} />
            Write off before due time
          </label>
        ) : null}
        <ReasonField value={reason} onChange={setReason} chips={WRITEOFF_REASON_CHIPS} showError={touched} disabled={saving} />
        {touched && nothing ? <p className="text-[13px] font-medium text-warning-700">Tick what to write off.</p> : null}
        {confirming ? (
          <div role="alertdialog" aria-label="Confirm write-off" className="flex flex-col gap-2 rounded-control border-2 border-danger-600 bg-danger-50 px-3 py-3" data-testid="writeoff-confirm">
            <p className="text-[14px] font-bold text-danger-700">
              Write off {formatRs(total)} for {rider.name}? It is recorded with your name and the reason, the Owners are told, and it becomes his debt.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => setConfirming(false)} disabled={saving}>
                Back
              </Button>
              <Button size="sm" variant="danger" onClick={() => void submit()} loading={saving}>
                Yes, write off {formatRs(total)}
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
    );

  return (
    <Modal
      open
      size="medium"
      title={`Write off — ${rider.name}`}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Close
          </Button>
          <Button variant="danger" onClick={() => setConfirming(check())} disabled={!data || confirming || paisaOf(total) <= 0n}>
            Write off…
          </Button>
        </>
      }
    >
      {body}
    </Modal>
  );
}
