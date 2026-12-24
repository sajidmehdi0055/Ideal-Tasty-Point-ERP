import { Link, useNavigate } from 'react-router-dom';
import { EmptyState, ErrorState, LoadingState } from '../../../design-system/components';
import { clock, count, dayMonth, dayText, oneDecimal, rangeText } from '../reports/sales-format';
import { Card, Note, Sheet, useReport } from '../reports/sales-parts';
import { getRiderPerformance, getRiderReturned, type RiderPerformance, type RiderPerformanceReport, type RiderReturned, type RiderReturnedReport } from './api';
import { tripsOf } from './hub-math';
import { TRIP_COLOURS, TripsSheet, useDispatcherDay } from './TripsTab';

type Days = { from: string; to: string } | null;
const keyOf = (days: Days) => (days === null ? null : `${days.from} ${days.to}`);
const when = (iso: string) => <span className="whitespace-nowrap">{`${dayMonth(iso)}, ${clock(iso)}`}</span>;

/** R-6: hand-overs whose order was cancelled after it left. */
export function ReturnedTab({ days }: { days: Days }) {
  const { load, retry } = useReport<RiderReturnedReport>(keyOf(days), () => getRiderReturned(days!));
  if (load.status === 'loading') return <LoadingState label="Wapas aaye orders aa rahe hain…" rows={4} />;
  if (load.status === 'error') return <ErrorState title="Wapas aaye orders nahi khul sake" message={load.message} onRetry={retry} />;
  const { from, to, items, truncated } = load.report;
  const about = 'Yahan sirf woh orders hain jo rider ke saath jane ke baad cancel hue. Software mein wapsi ka koi aur record nahi.';
  return (
    <Card title={`${rangeText(from, to)} · ${items.length}${truncated ? '+' : ''} ${items.length === 1 ? 'order' : 'orders'}`}>
      <p className="mb-2.5 text-ink-secondary">{about}</p>
      {items.length === 0 ? (
        <EmptyState title="Koi order wapas nahi aaya" message="In dinon mein rider ke jane ke baad koi order cancel nahi hua." />
      ) : (
        <Sheet<RiderReturned>
          label="Wapas aaye orders"
          minWidth="min-w-[760px]"
          rows={items}
          rowKey={row => row.handover_id}
          columns={[
            { label: 'Order', width: '9%', render: row => <span className="font-semibold">{row.order_number}</span> },
            { label: 'Rider', width: '14%', render: row => row.rider_name },
            { label: 'Area', width: '13%', render: row => row.area_name },
            { label: 'Gaya', width: '14%', render: row => when(row.handed_at) },
            { label: 'Cancel hua', width: '14%', render: row => when(row.cancelled_at) },
            { label: 'Wajah', width: '22%', render: row => <span className="break-words">{row.reason}</span> },
            { label: 'Kis ne kiya', width: '14%', render: row => row.cancelled_by_name },
          ]}
        />
      )}
      {truncated ? <Note testId="truncated">Sirf naye {items.length} orders dikh rahe hain. Baqi ke liye chhoti muddat chunein.</Note> : null}
    </Card>
  );
}

const riderPath = (id: string) => `/pos/rider-hub?tab=karkardagi&rider=${encodeURIComponent(id)}`;

/** One row per rider; a row opens that rider's trips of today below (`&rider=`). */
export function PerformanceTab({ days, riderId }: { days: Days; riderId: string | null }) {
  const navigate = useNavigate();
  const { load, retry } = useReport<RiderPerformanceReport>(keyOf(days), () => getRiderPerformance(days!));
  const riders = load.status === 'live' ? load.report.riders : [];
  const figure = (label: string, width: string, render: (row: RiderPerformance) => string) => ({ label, width, numeric: true, render });
  return (
    <>
      {load.status === 'loading' ? (
        <LoadingState label="Karkardagi aa rahi hai…" rows={5} />
      ) : load.status === 'error' ? (
        <ErrorState title="Karkardagi nahi khul saki" message={load.message} onRetry={retry} />
      ) : riders.length === 0 ? (
        <EmptyState title="Koi chakkar poora nahi hua" message={`${rangeText(load.report.from, load.report.to)}: kisi rider ka order wapas darj nahi hua.`} />
      ) : (
        <Card title={rangeText(load.report.from, load.report.to)}>
          <Sheet<RiderPerformance>
            label="Karkardagi"
            minWidth="min-w-[760px]"
            rows={riders}
            rowKey={row => row.rider_id}
            onRow={row => void navigate(riderPath(row.rider_id))}
            columns={[
              {
                label: 'Rider',
                width: '20%',
                render: row => (
                  <>
                    <Link to={riderPath(row.rider_id)} onClick={event => event.stopPropagation()} aria-current={row.rider_id === riderId ? 'true' : undefined} className="font-bold text-info-700 hover:underline">
                      {row.name}
                    </Link>
                    {row.active ? null : <span className="text-ink-secondary"> (band)</span>}
                  </>
                ),
              },
              figure('Pohnche', '12%', row => count(row.settled)),
              figure('Waqt par', '12%', row => count(row.on_time)),
              figure('Dair se', '12%', row => count(row.late)),
              figure('Waqt par %', '16%', row => (row.on_time_percent === null ? '—' : `${oneDecimal(row.on_time_percent)}%`)),
              figure('Wapas aaye', '14%', row => count(row.returned)),
              figure('Ausat chakkar', '14%', row => (row.avg_round_trip_minutes === null ? '—' : `${row.avg_round_trip_minutes} min`)),
            ]}
          />
        </Card>
      )}
      {riderId ? <RiderToday riderId={riderId} name={riders.find(row => row.rider_id === riderId)?.name} /> : null}
      <p className="text-[13px] text-ink-secondary">
        Waqt par = area ke tay kiye wapsi ke waqt ke andar (Delivery setup se).{riderId ? ` ${TRIP_COLOURS}` : ' Rider dabayein to us ke aaj ke chakkar khulte hain.'}
      </p>
    </>
  );
}

function RiderToday({ riderId, name }: { riderId: string; name: string | undefined }) {
  const { load, retry, now } = useDispatcherDay('today');
  if (load.status === 'loading') return <LoadingState label="Aaj ke chakkar aa rahe hain…" rows={3} />;
  if (load.status === 'error') return <ErrorState title="Aaj ke chakkar nahi khul sake" message={load.message} onRetry={retry} />;
  const { data, offsetMs } = load.report;
  const trips = tripsOf(data, { offsetMs, now }, riderId);
  const day = data.day_open || data.business_date === null ? 'aaj' : dayText(data.business_date);
  return (
    <Card title={`${name ?? data.riders.find(row => row.rider.id === riderId)?.rider.name ?? 'Rider'} ke chakkar, ${day}`}>
      {trips.length === 0 ? <p className="text-ink-secondary">Koi chakkar nahi.</p> : <TripsSheet label="Rider ke chakkar" trips={trips} withRider={false} serverTime={data.server_time} />}
    </Card>
  );
}
