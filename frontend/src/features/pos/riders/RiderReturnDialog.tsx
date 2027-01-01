import { useEffect, useState } from 'react';
import { Button, ErrorState, LoadingState, Modal, useToast } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { formatTime } from '../../../lib/format';
import { getRiderOutstanding, returnRider } from '../api';
import { describePosError } from '../messages';
import { formatRs, fromPaisa, paisaOf } from '../money';
import { orderHandle } from '../order/shared';
import type { RiderHandover, RiderOutstanding, RiderRow } from '../types';
import { minutesPast, sumMoney } from './rider-math';

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; out: RiderOutstanding; away: RiderHandover[]; offsetMs: number };

/**
 * UI Counter 8, "Rider wapas" (docs/engineering/ui-counter-8-rider-return-contract.md 4; `pos.delivery.handover`): asks, then
 * writes only when he came back, on every order he is out with. No money: what he owes stays on him. Reads the orders fresh and
 * sends the ones it showed; when he left again with another order since (409 RIDER_OUT_CHANGED) it reads and asks again.
 */
export function RiderReturnDialog({ rider, onDone, onClose }: { rider: { id: string; name: string }; onDone: (row: RiderRow) => void; onClose: () => void }) {
  const toast = useToast();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let ignore = false;
    getRiderOutstanding(rider.id).then(
      out => !ignore && setLoad({ status: 'live', out, away: out.handovers.filter(h => h.returned_at === null), offsetMs: Date.parse(out.server_time) - Date.now() || 0 }),
      (error: unknown) => !ignore && setLoad({ status: 'error', message: describePosError(error) }),
    );
    return () => {
      ignore = true;
    };
  }, [rider.id, token]);

  async function save(away: readonly RiderHandover[]) {
    setSaving(true);
    setProblem(null);
    try {
      const row = await returnRider(rider.id, away.map(h => h.id));
      toast.success({ title: `${rider.name} wapas${row.returned_at ? ` · ${formatTime(row.returned_at)}` : ''}`, detail: `Us ke paas ${formatRs(row.outstanding)}.` });
      onDone(row);
    } catch (error) {
      setProblem(describePosError(error));
      if (error instanceof ApiError && error.code === 'RIDER_OUT_CHANGED') setToken(value => value + 1);
    } finally {
      setSaving(false);
    }
  }

  let content;
  if (load.status === 'loading') content = <LoadingState label="Loading his orders…" rows={3} />;
  else if (load.status === 'error') content = <ErrorState title="Couldn't load the rider's orders" message={load.message} onRetry={() => setToken(value => value + 1)} />;
  else if (load.away.length === 0) content = <p className="text-[14px] text-ink-secondary">{rider.name} ke paas koi bahar wala order nahi: wapsi pehle se likhi hai.</p>;
  else {
    const since = load.out.rider.away_since;
    const older = paisaOf(load.out.rider.outstanding) - paisaOf(sumMoney(load.away.map(h => h.amount_due)));
    const line = 'flex justify-between gap-3 border-t border-line py-1.5';
    content = (
      <>
        <p className="flex flex-wrap items-baseline justify-between gap-2 rounded-control bg-canvas-sunken px-3 py-2.5">
          <span className="text-[15px] font-extrabold text-ink">{rider.name}</span>
          {since ? (
            <span className="text-[13px] font-semibold text-ink-secondary">
              {formatTime(since)} par nikla · {minutesPast(since, load.offsetMs)} min
            </span>
          ) : null}
        </p>
        <ul className="max-h-60 overflow-y-auto text-[13.5px] text-ink" aria-label="Bahar wale orders">
          {load.away.map(h => (
            <li key={h.id} className={line}>
              <span className="min-w-0 break-words">{[orderHandle({ order_type: 'DELIVERY', token_no: h.token_no, table_name: null }), h.customer_name].filter(Boolean).join(' · ')}</span>
              <span className="whitespace-nowrap font-bold tabular-nums">{h.paid_before ? 'Paid' : formatRs(h.amount_due)}</span>
            </li>
          ))}
          {older > 0n ? (
            <li className={`${line} text-ink-secondary`}>
              <span>Pehle ke bills aur change</span>
              <span className="whitespace-nowrap font-bold tabular-nums">{formatRs(fromPaisa(older))}</span>
            </li>
          ) : null}
        </ul>
        <p className="flex justify-between gap-3 border-t-2 border-ink pt-1.5 text-[14.5px] font-extrabold text-ink" data-testid="return-stays">
          <span>Us ke paas rahenge</span>
          <span className="tabular-nums">{formatRs(load.out.rider.outstanding)}</span>
        </p>
        <p className="rounded-control bg-info-50 px-3 py-2.5 text-[13px] font-semibold text-info-700">
          Sirf wapsi ka waqt likha jayega.
          {paisaOf(load.out.rider.outstanding) > 0n ? ' Paisa abhi nahi liya ja raha: woh rider ke zimme rahega, aur har bill ka paisa us ki line se liya jayega.' : ''}
        </p>
      </>
    );
  }

  const ready = load.status === 'live' && load.away.length > 0 ? load.away : null;
  return (
    <Modal
      open
      size="small"
      title="Rider wapas aa gaya?"
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {ready ? 'Cancel' : 'Band karein'}
          </Button>
          {ready ? (
            <Button onClick={() => void save(ready)} loading={saving}>
              Haan, wapas aa gaya
            </Button>
          ) : null}
        </>
      }
    >
      <div className="flex flex-col gap-3" data-testid="rider-return-dialog">
        {content}
        {problem ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {problem}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
