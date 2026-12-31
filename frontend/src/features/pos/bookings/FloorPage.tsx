import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button, EmptyState, ErrorState, getButtonClassName, LoadingState, NoAccessState, PageIntro, SummaryTiles } from '../../../design-system/components';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { minutesSince } from '../../../lib/format';
import { LIVE_REFETCH_DEBOUNCE_MS, useLiveRows } from '../../../lib/live';
import { useMediaQuery } from '../../../lib/use-media-query';
import { useExtraLiveTopics } from '../../notifications/NotificationsProvider';
import { counterState } from '../order/dine-in-handoff';
import { BookingActions, useBookingSteps, type BookingSteps } from './BookingSteps';
import { getFloor } from './api';
import { clock, FLOOR_LABELS, seatsText, startDay } from './labels';
import { ChoiceChips, Panel, StaleNote } from './parts';
import type { FloorState, FloorTable } from './types';
import { useFreshRead } from './use-fresh-read';

/**
 * Hall abhi `/pos/floor` (Mahir 9.2, docs/engineering/mahir-9.2-halls-bookings-contract.md 3, 8; design
 * docs/design/mahir-9.2/Floor.dc.html): what every table is doing now. `booking.view`; the states are the server's.
 */
export function FloorPage() {
  if (!useCan()('booking.view')) return <NoAccessState title="You don't have access to Hall status" who="" message={NO_PERMISSION_MESSAGE} />;
  return <FloorScreen />;
}

const ALL = '';
const NO_HALL = 'none';

const TILE: Record<FloorState, { box: string; text: string }> = {
  FREE: { box: 'border-line-strong bg-canvas', text: 'text-success-700' },
  ORDER: { box: 'border-warning-600/40 bg-warning-50', text: 'text-warning-700' },
  SEATED: { box: 'border-success-600/40 bg-success-50', text: 'text-success-700' },
  HELD: { box: 'border-info-600/40 bg-info-50', text: 'text-info-700' },
};

/** "6 log · 25 min" of a running order; the guests only when the cashier typed them. */
const orderText = (table: FloorTable, now: number) =>
  table.order ? [table.order.guests ? `${table.order.guests} log` : null, `${minutesSince(table.order.since, 0, now)} min`].filter(Boolean).join(' · ') : null;

function FloorScreen() {
  const can = useCan();
  const navigate = useNavigate();
  const canSell = can('pos.order.create');
  const { data: floor, error, reload } = useFreshRead('floor', getFloor);
  const steps = useBookingSteps(reload);
  const [hall, setHall] = useState(ALL);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // F: an order placed, paid or finished anywhere changes the floor (rows arrive only while this page is open).
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(reload, LIVE_REFETCH_DEBOUNCE_MS);
  }, [reload]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  useExtraLiveTopics(['POS_ORDER'], hello => {
    if (hello.fresh) refresh();
  });
  useLiveRows('POS_ORDER', { onData: refresh, onReset: refresh });

  // On a phone the panel is under the tables: a tap takes the person there.
  const wide = useMediaQuery('(min-width: 1024px)');
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selectedId !== null && !wide) panel.current?.focus();
  }, [selectedId, wide]);

  const openTable = (tableId: string) => navigate('/pos', { state: counterState({ tableId }) });
  function tap(table: FloorTable) {
    if (table.state === 'FREE' && canSell) openTable(table.id);
    else setSelectedId(table.id);
  }

  let body;
  if (floor === null) {
    body = error ? <ErrorState title="Hall nahi khul saka" message={error} onRetry={reload} /> : <LoadingState label="Tables aa rahi hain…" />;
  } else if (floor.tables.length === 0) {
    body = (
      <EmptyState
        title="Koi table nahi"
        message="Pehle halls aur tables banayein."
        action={
          can('pos.setup') ? (
            <Link to="/pos-setup/tables" className={getButtonClassName()}>
              Halls aur tables
            </Link>
          ) : undefined
        }
      />
    );
  } else {
    const now = Date.parse(floor.server_time);
    const { counts } = floor;
    const shown = floor.tables.filter(table => hall === ALL || (hall === NO_HALL ? table.hall_id === null : table.hall_id === hall));
    const selected = floor.tables.find(table => table.id === selectedId);
    const halls = [
      { value: ALL, label: 'Sab' },
      ...floor.halls.map(entry => ({ value: entry.id, label: entry.name })),
      ...(floor.halls.length > 0 && floor.tables.some(table => table.hall_id === null) ? [{ value: NO_HALL, label: 'Hall nahi' }] : []),
    ];
    body = (
      <>
        <SummaryTiles
          ariaLabel="Hall status"
          phonePairs
          tiles={[
            { id: 'free', label: 'Khali', value: `${counts.free} / ${counts.tables}` },
            { id: 'order', label: 'Order chal raha hai', value: counts.order },
            { id: 'held', label: 'Booking ke liye roki', value: counts.held },
            { id: 'upcoming', label: 'Aaj aur aane wale', value: counts.upcoming },
          ]}
        />
        <StaleNote error={error} />
        <div className="flex flex-wrap items-start gap-4">
          <Panel label="Tables" className="flex-[999_1_640px] basis-full lg:basis-[640px]">
            <div className="mb-3.5">
              <ChoiceChips label="Hall" value={hall} options={halls} onChange={setHall} />
            </div>
            {shown.length === 0 ? <p className="py-8 text-center text-[13px] text-ink-muted">Is hall mein koi chalu table nahi.</p> : null}
            <div className="grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-2.5 sm:grid-cols-[repeat(auto-fill,minmax(165px,1fr))]">
              {shown.map(table => (
                <button
                  key={table.id}
                  type="button"
                  onClick={() => tap(table)}
                  aria-pressed={table.id === selectedId}
                  data-testid={`floor-${table.id}`}
                  className={`flex min-h-[92px] flex-col items-start rounded-card border p-3 text-left text-[14px] text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus aria-pressed:ring-2 aria-pressed:ring-action ${TILE[table.state].box}`}
                >
                  <strong className="text-[16px]">{table.name}</strong>
                  <span className="text-[13px] text-ink-muted">{orderText(table, now) ?? seatsText(table.seats) ?? '—'}</span>
                  <span className={`text-[13px] font-semibold ${TILE[table.state].text}`}>
                    {FLOOR_LABELS[table.state]}
                    {table.state === 'HELD' && table.booking ? ` ${clock(table.booking.starts_at)}` : ''}
                  </span>
                  {table.booking && table.state === 'ORDER' ? (
                    <span className="text-[12.5px] font-medium text-info-700">Booking {clock(table.booking.starts_at)}</span>
                  ) : null}
                </button>
              ))}
            </div>
          </Panel>
          <div ref={panel} tabIndex={-1} className="min-w-0 flex-[1_1_300px] outline-none">
            <Panel label="Chuni hui table">
              {selected ? (
                <TablePanel table={selected} now={now} steps={steps} onWalkIn={canSell ? () => openTable(selected.id) : null} />
              ) : (
                <h2 className="mb-1 text-[16px] font-bold text-ink">Table chunein</h2>
              )}
              <p className="mt-3.5 text-[13px] text-ink-muted">
                {canSell
                  ? 'Bithane par counter par is table ka dine-in order khulta hai. Khali table par tap karne se bhi naya order.'
                  : 'Table par tap karein: order, mehman aur booking yahan dikhte hain.'}
              </p>
            </Panel>
          </div>
        </div>
      </>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Hall status"
        actions={
          <>
            <Link to="/pos/bookings" className={getButtonClassName({ variant: 'secondary' })}>
              Bookings
            </Link>
            {can('booking.manage') ? (
              <Link to="/pos/bookings/new" className={getButtonClassName()}>
                + Booking
              </Link>
            ) : null}
          </>
        }
      />
      {body}
      {steps.dialog}
    </div>
  );
}

function TablePanel({ table, now, steps, onWalkIn }: { table: FloorTable; now: number; steps: BookingSteps; onWalkIn: (() => void) | null }) {
  const { order, booking } = table;
  const reserved = booking !== null && (table.state === 'HELD' || table.state === 'SEATED');
  return (
    <>
      <h2 className="mb-3 text-[16px] font-bold text-ink">{[table.name, seatsText(table.seats)].filter(Boolean).join(' · ')}</h2>
      {order ? (
        <div className="mb-3.5 flex flex-col gap-2">
          <div>
            <p className="text-[20px] font-bold text-ink">Order #{order.order_number}</p>
            <p className="text-[14px] text-ink-secondary">{orderText(table, now)} · order chal raha hai</p>
          </div>
          <Link to="/pos" className={getButtonClassName({ variant: 'secondary' })}>
            Counter par dekhein
          </Link>
        </div>
      ) : null}
      {booking ? (
        <div className="flex flex-col gap-3.5">
          <div>
            <p className="text-[20px] font-bold text-ink">
              {startDay(booking.starts_at, new Date(now))} {clock(booking.starts_at)} · {booking.guests} log
            </p>
            <p className="mt-1 text-[14px] text-ink">
              {booking.guest_name} · {booking.guest_phone}
            </p>
            {booking.request ? <p className="text-[13px] text-ink-muted">{booking.request}</p> : null}
            {booking.state === 'SEATED' ? <p className="text-[13px] font-semibold text-success-700">{FLOOR_LABELS.SEATED}</p> : null}
          </div>
          <BookingActions booking={booking} now={now} steps={steps} />
        </div>
      ) : null}
      {reserved && onWalkIn ? (
        // F-1: a walk-in is warned with the booking's time and name, never stopped.
        <div className="mt-3.5 flex flex-col gap-2 border-t border-line pt-3.5">
          <p className="text-[13px] font-medium text-warning-700">
            {table.name} {clock(booking.starts_at)} ki booking ({booking.guest_name}) {table.state === 'SEATED' ? 'ke mehmanon ke paas hai.' : 'ke liye roki hai.'}
          </p>
          <Button variant="secondary" onClick={onWalkIn}>
            Phir bhi order kholein
          </Button>
        </div>
      ) : null}
      {!order && !booking ? <p className="text-[14px] font-semibold text-success-700">{FLOOR_LABELS[table.state]}</p> : null}
    </>
  );
}
