import { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, ErrorState, LoadingState, type BadgeTone } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { minutesSince } from '../../../lib/format';
import { LIVE_REFETCH_DEBOUNCE_MS, useLiveRows } from '../../../lib/live';
import { useExtraLiveTopics } from '../../notifications/NotificationsProvider';
import { getDispatcher, listHandoverCandidates, listRiders } from '../api';
import { telHref } from '../lists/delivered';
import { describePosError } from '../messages';
import { dayText } from '../reports/sales-format';
import { Card, Note, Sheet, type Load } from '../reports/sales-parts';
import { useMinuteTick } from '../riders/use-riders';
import type { Dispatcher, HandoverCandidate, RiderRow } from '../types';
import { averageRound, ridersNow, timeBeside, type RiderNow } from './hub-math';

/** The server answers at most this many waiting orders. */
const WAITING_MAX = 50;
interface Board { data: Dispatcher; active: RiderRow[]; waiting: HandoverCandidate[] | null; offsetMs: number }

/** The three existing reads together, again (debounced) after every live rider or order row; a failed re-read keeps what is shown. */
function useBoard(canSeeWaiting: boolean): { load: Load<Board>; retry: () => void } {
  const [load, setLoad] = useState<Load<Board>>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const again = useCallback(() => setToken(value => value + 1), []);
  useEffect(() => {
    let ignore = false;
    Promise.all([getDispatcher(), listRiders({ active: true }), canSeeWaiting ? listHandoverCandidates() : null]).then(
      ([data, active, waiting]) => {
        if (!ignore) setLoad({ status: 'live', report: { data, active, waiting, offsetMs: Date.parse(data.server_time) - Date.now() || 0 } });
      },
      (error: unknown) => {
        if (!ignore) setLoad(current => (current.status === 'live' ? current : { status: 'error', message: describePosError(error) }));
      },
    );
    return () => {
      ignore = true;
    };
  }, [token, canSeeWaiting]);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(again, LIVE_REFETCH_DEBOUNCE_MS);
  }, [again]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  useLiveRows('POS_RIDER', { onData: refresh, onReset: refresh });
  useLiveRows('POS_ORDER', { onData: refresh, onReset: refresh });
  useExtraLiveTopics(['POS_RIDER', 'POS_ORDER'], hello => {
    if (hello.fresh) refresh();
  });
  return {
    load,
    retry: () => {
      setLoad({ status: 'loading' });
      again();
    },
  };
}

const minutes = (value: number | null) => (value === null ? '—' : `${value} min`);

/** R-9: over 10 minutes red, over 5 amber. */
export const waitingTone = (waited: number): BadgeTone => (waited > 10 ? 'danger' : waited > 5 ? 'warning' : 'neutral');

function RiderState({ row, serverTime, now, offsetMs }: { row: RiderNow; serverTime: string; now: number; offsetMs: number }) {
  if (row.state === 'NONE') return <Badge>Aaj koi chakkar nahi</Badge>;
  const since = row.since === null ? null : row.state === 'BACK' ? `${minutesSince(row.since, offsetMs, now)} min se` : `${timeBeside(row.since, serverTime)} se${row.state === 'LATE' ? ' bahar' : ''}`;
  return (
    <>
      {row.state === 'LATE' ? <Badge tone="danger">Dair, {row.late} min</Badge> : row.state === 'OUT' ? <Badge tone="info">Bahar</Badge> : <Badge tone="success">Dukaan par</Badge>}
      {since ? <div className="mt-0.5 text-[13px] text-ink-secondary">{since}</div> : null}
    </>
  );
}

export function NowTab() {
  const canSeeWaiting = can(useCurrentUser(), 'pos.delivery.handover');
  const { load, retry } = useBoard(canSeeWaiting);
  const now = useMinuteTick();
  if (load.status === 'loading') return <LoadingState label="Riders aa rahe hain…" rows={5} />;
  if (load.status === 'error') return <ErrorState title="Rider hub nahi khul saka" message={load.message} onRetry={retry} />;
  const { data, active, waiting, offsetMs } = load.report;
  const riders = ridersNow(data, active, { offsetMs, now });
  const readyAt = (row: HandoverCandidate) => row.ready_at ?? row.done_at;
  const queue = waiting === null ? null : [...waiting].sort((a, b) => Date.parse(readyAt(a) ?? '') - Date.parse(readyAt(b) ?? '') || a.order_number - b.order_number);
  const tiles: [string, string][] = [
    ['Bahar', String(riders.filter(row => row.state === 'LATE' || row.state === 'OUT').length)],
    ['Dukaan par', String(riders.filter(row => row.state === 'BACK').length)],
    ['Rider ke intezar mein', queue === null ? '—' : queue.length >= WAITING_MAX ? `${WAITING_MAX}+` : String(queue.length)],
    ['Aaj pohnche', String(riders.reduce((sum, row) => sum + row.delivered, 0))],
    ['Ausat chakkar', minutes(averageRound(data))],
  ];
  return (
    <>
      {data.day_open ? null : (
        <p role="status" className="text-[13px] font-medium text-warning-700">
          {data.business_date ? `Din khula nahi. Yeh ${dayText(data.business_date)} ka hisaab hai.` : 'Abhi koi din khula nahi.'}
        </p>
      )}
      <dl aria-label="Riders ka hisaab" className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-3">
        {tiles.map(([label, value]) => (
          <div key={label} className="rounded-card border border-line bg-canvas px-4 py-3.5 shadow-card" data-testid={`tile-${label}`}>
            <dt className="text-[13px] text-ink-secondary">{label}</dt>
            <dd className="text-[24px] leading-snug font-bold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-[999_1_640px] max-sm:basis-full">
          <Card title="Riders">
            {riders.length === 0 ? (
              <p className="text-ink-secondary">Abhi koi rider nahi.</p>
            ) : (
              <Sheet<RiderNow>
                label="Riders"
                minWidth="min-w-[700px]"
                rows={riders}
                rowKey={row => row.id}
                columns={[
                  { label: 'Rider', width: '22%', render: row => <span className="font-semibold">{row.name}</span> },
                  { label: 'Abhi', width: '26%', render: row => <RiderState row={row} serverTime={data.server_time} now={now} offsetMs={offsetMs} /> },
                  { label: 'Orders', width: '12%', render: row => row.out },
                  { label: 'Aaj pohnche', width: '14%', render: row => row.delivered },
                  { label: 'Ausat chakkar', width: '14%', render: row => minutes(row.average) },
                  {
                    label: '',
                    width: '12%',
                    render: row => {
                      const tel = telHref(row.phone);
                      return tel ? (
                        <a href={tel} aria-label={`Call: ${row.name}`} className="font-semibold text-info-700 underline">
                          Call
                        </a>
                      ) : null;
                    },
                  },
                ]}
              />
            )}
          </Card>
        </div>
        <div className="min-w-0 flex-[1_1_320px] max-sm:basis-full">
          <Card title="Rider ke intezar mein">
            {queue === null ? (
              <p className="text-ink-secondary">Yeh list sirf order rider ko dene ki ijazat walon ko dikhti hai.</p>
            ) : queue.length === 0 ? (
              <p className="text-ink-secondary">Koi order rider ke intezar mein nahi.</p>
            ) : (
              <Sheet<HandoverCandidate>
                label="Rider ke intezar mein"
                rows={queue}
                rowKey={row => row.id}
                columns={[
                  { label: 'Order', width: '30%', render: row => <span className="font-semibold">{row.order_number}</span> },
                  { label: 'Area', width: '38%', render: row => row.delivery_area_name ?? '—' },
                  {
                    label: 'Tayyar hue',
                    width: '32%',
                    render: row => {
                      const ready = readyAt(row);
                      if (ready === null) return '—';
                      const waited = minutesSince(ready, offsetMs, now);
                      return <Badge tone={waitingTone(waited)}>{waited} min</Badge>;
                    },
                  },
                ]}
              />
            )}
            <Note>Hand-over maujooda Dispatcher se. Yeh screen sirf dikhati hai.</Note>
          </Card>
        </div>
      </div>
    </>
  );
}
