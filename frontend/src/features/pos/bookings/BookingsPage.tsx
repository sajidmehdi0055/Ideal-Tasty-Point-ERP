import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Button,
  EmptyState,
  ErrorState,
  getButtonClassName,
  LoadingState,
  LoadMore,
  Modal,
  NoAccessState,
  PageIntro,
  SearchField,
  StatusBadge,
  SummaryTiles,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '../../../design-system/components';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { karachiDayKey, karachiToday } from '../../../lib/format';
import { matchesSearch } from '../../../lib/live';
import { useMediaQuery } from '../../../lib/use-media-query';
import { getBooking, getBookingSummary, listBookings } from './api';
import { BookingActions, canSeat, useBookingSteps, type BookingSteps } from './BookingSteps';
import { ACTION_LABELS, clock, dayLabel, KIND_LABELS, RANGE_CHOICES, rangeLabel, rangeOf, startDay, STATE_BADGE, tablesText, timeRange, type RangeChoice } from './labels';
import { ChoiceChips, Panel, StaleNote } from './parts';
import type { Booking, DateRange } from './types';
import { useFreshRead } from './use-fresh-read';

/**
 * Bookings `/pos/bookings` (Mahir 9.2, docs/engineering/mahir-9.2-halls-bookings-contract.md 4, 8; design
 * docs/design/mahir-9.2/Reservations.dc.html): the bookings of a day or a few, by start. `booking.view`.
 */
export function BookingsPage() {
  if (!useCan()('booking.view')) return <NoAccessState title="You don't have access to Bookings" who="" message={NO_PERMISSION_MESSAGE} />;
  return <BookingsScreen />;
}

export const BOOKINGS_PAGE_SIZE = 100;

/** The first `pages` pages: a refresh reads again exactly what is on screen. */
async function readBookings(range: DateRange, pages: number) {
  const at = Date.now();
  const [summary, list] = await Promise.all([
    getBookingSummary(range),
    (async () => {
      const rows: Booking[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < pages; page += 1) {
        const answer = await listBookings(range, BOOKINGS_PAGE_SIZE, cursor);
        rows.push(...answer.rows);
        cursor = answer.nextCursor;
        if (!cursor) break;
      }
      return { rows, nextCursor: cursor };
    })(),
  ]);
  return { ...list, summary, pages, at };
}

/** The digits of a typed phone: "0300 1234567" finds "0300-1234567". */
const digits = (text: string) => text.replace(/\D/g, '');
const found = (search: string, booking: Booking) =>
  matchesSearch(search, [booking.guest_name, booking.guest_phone]) || (digits(search).length >= 3 && digits(booking.guest_phone).includes(digits(search)));

function BookingsScreen() {
  const can = useCan();
  const [choice, setChoice] = useState<RangeChoice>('TODAY');
  const [pages, setPages] = useState(1);
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const today = karachiToday();
  const range = rangeOf(choice, today);
  const { data, error, reload } = useFreshRead(JSON.stringify(range), () => readBookings(range, pages));
  const steps = useBookingSteps(reload);
  const wide = useMediaQuery('(min-width: 768px)');
  const oneDay = range.from === range.to;
  const now = data?.at ?? 0;
  const opened = data?.rows.find(row => row.id === openId);

  let body;
  if (data === null) {
    body = error ? <ErrorState title="Bookings nahi khul sakin" message={error} onRetry={reload} /> : <LoadingState label="Bookings aa rahi hain…" />;
  } else {
    const rows = data.rows.filter(row => found(search, row));
    const { summary } = data;
    const list = { rows, now, oneDay, steps, onOpen: (row: Booking) => setOpenId(row.id) };
    body = (
      <>
        <SummaryTiles
          ariaLabel="Bookings"
          phonePairs
          tiles={[
            { id: 'guests', label: choice === 'TODAY' ? 'Mehman aaj' : 'Mehman', value: summary.guests },
            { id: 'bookings', label: 'Bookings', value: summary.bookings },
            {
              id: 'next',
              label: 'Agli aamad',
              value: summary.next_at ? clock(summary.next_at) : '—',
              note: summary.next_at && karachiDayKey(summary.next_at) !== today ? startDay(summary.next_at, new Date(now)) : undefined,
            },
            { id: 'missed', label: 'Nahi aaye / mansookh', value: summary.missed },
          ]}
        />
        <StaleNote error={error} />
        <Panel label="Bookings ki list" className="!p-3">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5">
            <ChoiceChips
              label="Din"
              value={choice}
              options={RANGE_CHOICES}
              onChange={next => {
                setPages(1);
                setChoice(next);
              }}
            />
            <SearchField label="Talash" placeholder="Naam ya phone" value={search} onChange={event => setSearch(event.target.value)} onClear={() => setSearch('')} className="w-full sm:w-[260px]" />
          </div>
          {data.rows.length === 0 ? (
            <EmptyState title="Koi booking nahi" message={oneDay ? 'Is din ki koi booking nahi likhi gayi.' : 'In dinon ki koi booking nahi likhi gayi.'} />
          ) : rows.length === 0 ? (
            <p className="px-4 py-10 text-center text-[13px] text-ink-muted">Is naam ya phone ki booking nahi mili.</p>
          ) : wide ? (
            <BookingTable {...list} />
          ) : (
            <BookingCards {...list} />
          )}
          {data.nextCursor ? (
            <>
              {search.trim() ? <p className="mt-2 text-[13px] text-ink-muted">Talash sirf upar aayi hui {data.rows.length} bookings mein hai.</p> : null}
              <LoadMore
                noun="bookings"
                state={data.pages < pages ? (error ? 'error' : 'loading') : 'idle'}
                onLoadMore={() => {
                  setPages(data.pages + 1);
                  reload();
                }}
              />
            </>
          ) : null}
        </Panel>
      </>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title={`Bookings · ${rangeLabel(range)}`}
        actions={
          <>
            <Link to="/pos/floor" className={getButtonClassName({ variant: 'secondary' })}>
              Hall status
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
      {opened ? <BookingDialog booking={opened} now={now} steps={steps} onClose={() => setOpenId(null)} /> : null}
      {steps.dialog}
    </div>
  );
}

interface ListProps { rows: Booking[]; now: number; oneDay: boolean; steps: BookingSteps; onOpen: (row: Booking) => void }

/** The one step most likely next, as on the board. */
function RowAction({ booking, now, steps }: { booking: Booking; now: number; steps: BookingSteps }) {
  const can = useCan();
  const busy = steps.busyId !== null;
  const label = (text: string) => `${text}: ${booking.guest_name}`;
  if (booking.state === 'SEATED') {
    return can('pos.order.create') ? (
      <Button variant="secondary" onClick={() => steps.openCounter(booking)} aria-label={label('Order')}>
        Order
      </Button>
    ) : null;
  }
  if (!can('booking.manage')) return null;
  if (booking.state === 'WAITING') {
    return (
      <Button variant="secondary" disabled={busy} onClick={() => steps.ask({ kind: 'TABLES', booking, seat: false })} aria-label={label('Table chunein')}>
        Table chunein
      </Button>
    );
  }
  if (!canSeat(booking, now)) return null;
  return (
    <Button variant={booking.state === 'BOOKED' ? 'primary' : 'secondary'} loading={steps.busyId === booking.id} disabled={busy} onClick={() => steps.seat(booking)} aria-label={label('Aa gaye')}>
      Aa gaye
    </Button>
  );
}

function OpenButton({ booking, onOpen }: { booking: Booking; onOpen: (row: Booking) => void }) {
  return (
    <button type="button" onClick={() => onOpen(booking)} className="text-left font-bold text-ink underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus">
      {booking.guest_name}
    </button>
  );
}

function BookingTable({ rows, now, oneDay, steps, onOpen }: ListProps) {
  return (
    <Table>
      <TableHead>
        <TableRow>
          <TableHeaderCell className="w-[16%]">Waqt</TableHeaderCell>
          <TableHeaderCell className="w-[20%]">Mehman</TableHeaderCell>
          <TableHeaderCell className="w-[14%]">Table</TableHeaderCell>
          <TableHeaderCell className="w-[8%]">Log</TableHeaderCell>
          <TableHeaderCell className="w-[12%]">Qism</TableHeaderCell>
          <TableHeaderCell className="w-[14%]">Halat</TableHeaderCell>
          <TableHeaderCell className="w-[16%]">
            <span className="sr-only">Kaam</span>
          </TableHeaderCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.map(row => (
          <tr key={row.id} data-testid={`booking-${row.id}`}>
            <TableCell className="whitespace-nowrap font-semibold tabular-nums">
              {timeRange(row.starts_at, row.ends_at)}
              {oneDay ? null : <span className="block text-[13px] font-normal text-ink-muted">{dayLabel(karachiDayKey(row.starts_at))}</span>}
            </TableCell>
            <TableCell>
              <OpenButton booking={row} onOpen={onOpen} />
              <span className="block text-[13px] tabular-nums text-ink-muted">{row.guest_phone}</span>
            </TableCell>
            <TableCell>{tablesText(row.tables)}</TableCell>
            <TableCell className="tabular-nums">{row.guests}</TableCell>
            <TableCell>{KIND_LABELS[row.kind]}</TableCell>
            <TableCell>
              <StatusBadge {...STATE_BADGE[row.state]} />
            </TableCell>
            <TableCell>
              <RowAction booking={row} now={now} steps={steps} />
            </TableCell>
          </tr>
        ))}
      </TableBody>
    </Table>
  );
}

/** The same rows on a phone, without scrolling sideways to the button. */
function BookingCards({ rows, now, oneDay, steps, onOpen }: ListProps) {
  return (
    <ul className="flex flex-col divide-y divide-line">
      {rows.map(row => (
        <li key={row.id} data-testid={`booking-${row.id}`} className="flex items-center gap-3 py-3 text-[14px] text-ink">
          <div className="min-w-0 flex-1">
            <p className="font-semibold tabular-nums">
              {oneDay ? '' : `${dayLabel(karachiDayKey(row.starts_at))} · `}
              {timeRange(row.starts_at, row.ends_at)}
            </p>
            <OpenButton booking={row} onOpen={onOpen} />
            <p className="text-[13px] text-ink-muted">
              {row.guest_phone} · {tablesText(row.tables)} · {row.guests} log · {KIND_LABELS[row.kind]}
            </p>
            <StatusBadge {...STATE_BADGE[row.state]} />
          </div>
          <RowAction booking={row} now={now} steps={steps} />
        </li>
      ))}
    </ul>
  );
}

/** One booking: its request, every step it offers and its history. */
function BookingDialog({ booking, now, steps, onClose }: { booking: Booking; now: number; steps: BookingSteps; onClose: () => void }) {
  const { data, error, reload } = useFreshRead(`${booking.id}|${booking.version}`, () => getBooking(booking.id));
  const facts: [string, string][] = [
    ['Kab', `${dayLabel(karachiDayKey(booking.starts_at))}, ${timeRange(booking.starts_at, booking.ends_at)}`],
    ['Table', tablesText(booking.tables)],
    ['Mehman', `${booking.guests} log · ${booking.guest_phone}`],
    ['Qism', KIND_LABELS[booking.kind]],
    ['Farmaish', booking.request ?? '—'],
  ];
  return (
    <Modal open size="medium" title={booking.guest_name} onClose={onClose}>
      <div className="grid gap-5 text-[14px] text-ink sm:grid-cols-[minmax(0,1fr)_230px]">
        <div className="flex min-w-0 flex-col gap-4">
          <div>
            <StatusBadge {...STATE_BADGE[booking.state]} />
          </div>
          <dl className="grid grid-cols-[80px_minmax(0,1fr)] gap-2">
            {facts.map(([name, value]) => (
              <div key={name} className="contents">
                <dt className="text-[13px] text-ink-muted">{name}</dt>
                <dd className="break-words font-semibold">{value}</dd>
              </div>
            ))}
          </dl>
          <section aria-label="Tareekh" className="flex flex-col gap-1.5">
            <h3 className="text-[13px] font-bold text-ink-secondary">Kis ne kya kiya</h3>
            {data === null ? (
              error ? (
                <ErrorState title="Tafseel nahi khul saki" message={error} onRetry={reload} />
              ) : (
                <LoadingState label="Tafseel aa rahi hai…" rows={2} />
              )
            ) : (
              <ul className="flex flex-col gap-1.5 text-[13px]">
                {data.history.map(event => (
                  <li key={event.event_no}>
                    <b>{ACTION_LABELS[event.action]}</b>{' '}
                    <span className="text-ink-muted">
                      · {event.by_name} · {startDay(event.at, new Date(now))} {clock(event.at)}
                    </span>
                    {event.note ? <span className="block text-ink-secondary">{event.note}</span> : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        <BookingActions booking={booking} now={now} steps={steps} />
      </div>
    </Modal>
  );
}
