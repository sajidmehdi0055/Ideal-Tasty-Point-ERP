import { useState, type ReactNode } from 'react';
import { Badge, EmptyState, ErrorState, LoadingState } from '../../../design-system/components';
import { getDispatcher, listDays } from '../api';
import { dayText } from '../reports/sales-format';
import { Card, CompactChoice, Note, Sheet, useReport } from '../reports/sales-parts';
import { useMinuteTick } from '../riders/use-riders';
import type { BusinessDay, Dispatcher } from '../types';
import { RIDER_HUB_MAX_DAYS } from './api';
import { timeBeside, tripsOf, type Trip } from './hub-math';

/** The Dispatcher read of a day (null: the open day, else the newest) with the server's clock. */
export function useDispatcherDay(key: string | null) {
  const now = useMinuteTick();
  const { load, retry } = useReport<{ data: Dispatcher; offsetMs: number }>(key, async () => {
    const data = await getDispatcher(key === 'today' ? null : key);
    return { data, offsetMs: Date.parse(data.server_time) - Date.now() || 0 };
  });
  return { load, retry, now };
}

/** The business day of the Chakkar tab: the open day (else the newest) until another is chosen. */
export function useDayChoice(wanted: boolean): { dayId: string | null; problem: 'none' | string | null; retry: () => void; field: ReactNode } {
  const [chosen, setChosen] = useState<string | null>(null);
  const { load, retry } = useReport<BusinessDay[]>(wanted ? 'days' : null, async () => (await listDays({ limit: RIDER_HUB_MAX_DAYS })).rows);
  const days = load.status === 'live' ? load.report : [];
  const dayId = chosen ?? (days.find(day => day.status === 'OPEN') ?? days[0])?.id ?? null;
  return {
    dayId,
    problem: load.status === 'error' ? load.message : load.status === 'live' && days.length === 0 ? 'none' : null,
    retry,
    field:
      dayId === null ? null : (
        <CompactChoice label="Din" value={dayId} onChange={setChosen} options={days.map(day => ({ value: day.id, label: `${dayText(day.business_date)}${day.status === 'OPEN' ? ' (khula hai)' : ''}` }))} />
      ),
  };
}

/** R-7: out and late red, out blue, back late amber, back on time green. */
function TripLength({ trip }: { trip: Trip }) {
  if (trip.out) return trip.late > 0 ? <Badge tone="danger">Dair, {trip.late} min</Badge> : <Badge tone="info">Bahar</Badge>;
  if (trip.minutes === null) return <>—</>;
  return (
    <Badge tone={trip.late > 0 ? 'warning' : 'success'} className="relative">
      {trip.minutes} min{trip.late > 0 ? <span className="sr-only">, dair se</span> : null}
    </Badge>
  );
}

export function TripsSheet({ label, trips, withRider, serverTime }: { label: string; trips: Trip[]; withRider: boolean; serverTime: string }) {
  const gone = (trip: Trip) => <span className={`whitespace-nowrap ${withRider ? '' : 'font-semibold'}`}>{timeBeside(trip.handedAt, withRider ? trip.handedAt : serverTime)}</span>;
  return (
    <Sheet<Trip>
      label={label}
      minWidth="min-w-[700px]"
      rows={trips}
      rowKey={trip => trip.slipId}
      columns={[
        ...(withRider ? [{ label: 'Rider', width: '20%', render: (trip: Trip) => <span className="font-semibold">{trip.riderName}</span> }] : []),
        { label: 'Gaya', width: '14%', render: gone },
        { label: 'Wapas', width: '14%', render: trip => (trip.out ? 'bahar hai' : trip.backAt ? timeBeside(trip.backAt, trip.handedAt) : '—') },
        { label: 'Orders', width: withRider ? '20%' : '30%', render: trip => trip.orders.join(', ') },
        { label: 'Areas', width: withRider ? '17%' : '22%', render: trip => trip.areas.join(', ') },
        { label: 'Chakkar', width: withRider ? '15%' : '20%', render: trip => <TripLength trip={trip} /> },
      ]}
    />
  );
}
export const TRIP_COLOURS = 'Chakkar ka rang: hara waqt par, peela dair se wapas, laal abhi bahar aur dair.';

export function TripsTab({ dayId, problem, onRetry }: { dayId: string | null; problem: 'none' | string | null; onRetry: () => void }) {
  const { load, retry, now } = useDispatcherDay(dayId);
  if (problem === 'none') return <EmptyState title="Koi din nahi" message="Pehla din shuru hone ke baad chakkar yahan aate hain." />;
  if (problem !== null) return <ErrorState title="Din nahi khul sake" message={problem} onRetry={onRetry} />;
  if (load.status === 'loading') return <LoadingState label="Chakkar aa rahe hain…" rows={5} />;
  if (load.status === 'error') return <ErrorState title="Chakkar nahi khul sake" message={load.message} onRetry={retry} />;
  const { data, offsetMs } = load.report;
  const trips = tripsOf(data, { offsetMs, now });
  if (trips.length === 0) return <EmptyState title="Koi chakkar nahi" message="Is din koi order rider ke saath nahi gaya." />;
  return (
    <Card title={`${data.business_date ? dayText(data.business_date) : ''} · ${trips.length} chakkar`}>
      <TripsSheet label="Chakkar" trips={trips} withRider serverTime={data.server_time} />
      <Note>{TRIP_COLOURS}</Note>
    </Card>
  );
}
