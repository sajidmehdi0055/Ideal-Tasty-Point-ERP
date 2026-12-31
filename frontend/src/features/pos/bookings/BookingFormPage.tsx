import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Button, ErrorState, Input, LoadingState, NoAccessState, PageIntro, Select, useToast } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { ChangedElsewhereBar } from '../../../lib/changed-elsewhere-bar';
import { addDays, isValidCalendarDate, karachiToday } from '../../../lib/format';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { LeaveDialog, useLeaveGuard } from '../../../lib/leave-guard';
import { useDebouncedValue } from '../../../lib/paging';
import { lookupCustomers } from '../api';
import { describePosError } from '../messages';
import { PHONE_PATTERN } from '../order/cart';
import { dayMonth } from '../reports/sales-format';
import { ErrorBanner } from '../setup/shared';
import type { CustomerStats } from '../types';
import { createBooking, getBooking, updateBooking } from './api';
import { clock, dayLabel, karachiInstant, KIND_OPTIONS, seatsText, slotOf, startDay, STATE_BADGE, STAY_DEFAULT, stayOptions, timeRange } from './labels';
import { Panel } from './parts';
import { takenOf, TablePicker, useFreeTables } from './TablePicker';
import type { Booking, BookingDetail, BookingInput, BookingKind } from './types';

/**
 * Nayi booking `/pos/bookings/new` and Booking badlein `/pos/bookings/:id` (Mahir 9.2,
 * docs/engineering/mahir-9.2-halls-bookings-contract.md B-2 … B-11, 8; design docs/design/mahir-9.2/NayiBooking.dc.html).
 * `booking.manage`. The tables are read again when the time changes and checked again by the server at the save.
 */
export function BookingFormPage() {
  const { id } = useParams();
  if (!useCan()('booking.manage')) return <NoAccessState title={`You don't have access to ${id ? 'Edit booking' : 'New booking'}`} who="" message={NO_PERMISSION_MESSAGE} />;
  return id ? <EditBooking key={id} id={id} /> : <BookingForm booking={null} onReload={() => undefined} />;
}

function EditBooking({ id }: { id: string }) {
  const [load, setLoad] = useState<{ booking: BookingDetail } | { message: string } | null>(null);
  const [token, setToken] = useState(0);
  useEffect(() => {
    let ignore = false;
    getBooking(id).then(
      booking => !ignore && setLoad({ booking }),
      (error: unknown) => !ignore && setLoad({ message: describePosError(error) }),
    );
    return () => {
      ignore = true;
    };
  }, [id, token]);
  const reload = () => {
    setLoad(null);
    setToken(value => value + 1);
  };
  if (load === null) return <LoadingState label="Booking aa rahi hai…" />;
  if ('message' in load) return <ErrorState title="Booking nahi khul saki" message={load.message} onRetry={reload} />;
  return <BookingForm key={load.booking.version} booking={load.booking} onReload={reload} />;
}

const NAME_MAX = 60;
const REQUEST_MAX = 500;
const GUESTS_MAX = 500;
const DAYS_AHEAD = 365;

interface Fields { date: string; time: string; stay: string; guests: string; phone: string; name: string; kind: BookingKind; request: string; tableIds: string[] }
type Errors = Partial<Record<keyof Fields, string>>;

const fieldsOf = (booking: Booking | null): Fields => {
  if (!booking) return { date: karachiToday(), time: '', stay: String(STAY_DEFAULT), guests: '', phone: '', name: '', kind: 'REGULAR', request: '', tableIds: [] };
  const slot = slotOf(booking);
  return {
    date: slot.date, time: slot.time, stay: String(slot.stay_minutes), guests: String(booking.guests), phone: booking.guest_phone, name: booking.guest_name,
    kind: booking.kind, request: booking.request ?? '', tableIds: booking.tables.map(table => table.id),
  };
};
const guestsOf = (text: string) => (/^\d{1,3}$/.test(text.trim()) && Number(text) >= 1 && Number(text) <= GUESTS_MAX ? Number(text) : null);
const isPast = (moment: Date) => moment.getTime() <= Date.now();
const digits = (text: string) => text.replace(/\D/g, '');

/** The fields as the API takes them (`table_ids` as chosen). */
const bodyOf = (fields: Fields): BookingInput => ({
  date: fields.date, time: fields.time, stay_minutes: Number(fields.stay), guests: guestsOf(fields.guests) ?? 0,
  guest_name: fields.name.trim(), guest_phone: fields.phone.trim(), kind: fields.kind, request: fields.request.trim() || null, table_ids: fields.tableIds,
});

function BookingForm({ booking, onReload }: { booking: Booking | null; onReload: () => void }) {
  const can = useCan();
  const navigate = useNavigate();
  const toast = useToast();
  const [initial] = useState(() => fieldsOf(booking));
  const [fields, setFields] = useState(initial);
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<string>();
  const [changed, setChanged] = useState(false);
  const [saving, setSaving] = useState<'TABLES' | 'WAIT' | null>(null);
  const guard = useLeaveGuard(JSON.stringify(fields) !== JSON.stringify(initial) && saving === null);
  /** One key per body: a lost answer sent again gives one booking. */
  const key = useRef<{ key: string; body: string } | null>(null);

  // B-10: everything while waiting or booked, only the tables while seated, nothing at the end.
  const seated = booking?.state === 'SEATED';
  const open = !booking || booking.status === 'WAITING' || booking.status === 'BOOKED';
  const start = isValidCalendarDate(fields.date) ? karachiInstant(fields.date, fields.time) : null;
  const slot = start ? { date: fields.date, time: fields.time, stay_minutes: Number(fields.stay) } : null;
  const free = useFreeTables(slot, booking?.id);
  const guests = guestsOf(fields.guests);
  const chosen = (free.data ?? []).filter(table => fields.tableIds.includes(table.id));

  // The guest's phone first: a known customer fills the name and shows his orders (`customer.view`).
  const phone = useDebouncedValue(fields.phone.trim(), 300);
  const [known, setKnown] = useState<{ phone: string; name: string; stats: CustomerStats } | null>(null);
  const lookup = can('customer.view') && open && PHONE_PATTERN.test(phone);
  useEffect(() => {
    if (!lookup) return undefined;
    let ignore = false;
    lookupCustomers(phone).then(
      found => {
        const customer = ignore ? undefined : found.find(entry => digits(entry.phone) === digits(phone));
        if (!customer) return;
        setKnown({ phone, name: customer.name, stats: customer.stats });
        setFields(current => (current.name.trim() === '' ? { ...current, name: customer.name.slice(0, NAME_MAX) } : current));
      },
      // Only a help: the name can be typed; a refused session shows itself at the save.
      () => undefined,
    );
    return () => {
      ignore = true;
    };
  }, [lookup, phone]);
  const past = known && known.phone === fields.phone.trim() ? known.stats : null;

  function change(next: Partial<Fields>) {
    setFields(current => ({ ...current, ...next }));
    setErrors(current => Object.fromEntries(Object.entries(current).filter(([name]) => !(name in next))));
    setFailure(undefined);
  }

  function check(withTables: boolean): Errors {
    const next: Errors = {};
    if (open) {
      const moved = !booking || booking.state === 'LAPSED' || fields.date !== initial.date || fields.time !== initial.time;
      if (!isValidCalendarDate(fields.date)) next.date = 'Din chunein.';
      else if (fields.date > addDays(karachiToday(), DAYS_AHEAD)) next.date = `Zyada se zyada ${DAYS_AHEAD} din aage ki booking.`;
      if (!start) next.time = 'Waqt likhein.';
      else if (moved && isPast(start)) next.time = 'Aane ka waqt abhi se aage ka hona chahiye.';
      if (guests === null) next.guests = `1 se ${GUESTS_MAX} tak.`;
      if (!PHONE_PATTERN.test(fields.phone.trim())) next.phone = 'Phone 0300-1234567 ki tarah likhein.';
      if (fields.name.trim() === '' || fields.name.trim().length > NAME_MAX) next.name = `Naam likhein (${NAME_MAX} huroof tak).`;
      if (fields.request.trim().length > REQUEST_MAX) next.request = `${REQUEST_MAX} huroof tak.`;
    }
    if (withTables && fields.tableIds.length === 0) next.tableIds = open ? 'Pakki booking ke liye table chunein, ya "Intezar mein rakhein".' : 'Kam se kam ek table chunein.';
    return next;
  }

  /** `withTables` false = "Intezar mein rakhein": saved without tables, nothing is held (B-3). */
  async function save(withTables: boolean) {
    const problems = check(withTables);
    setErrors(problems);
    setFailure(undefined);
    if (Object.keys(problems).length > 0) return;
    // The picker already marks a chosen table that another booking holds.
    if (withTables && takenOf(free.data, fields.tableIds).length > 0) return;
    setSaving(withTables ? 'TABLES' : 'WAIT');
    try {
      const body: BookingInput = { ...bodyOf(fields), table_ids: withTables ? fields.tableIds : [] };
      const saved = booking ? await saveChanges(booking, body) : await saveNew(body);
      guard.allowLeave();
      toast.success({
        title: `${saved.guest_name}: ${saved.state === 'WAITING' ? 'booking intezar mein hai' : seated ? 'table badal di' : 'booking pakki ho gayi'}`,
        detail: `${dayLabel(slotOf(saved).date)}, ${clock(saved.starts_at)}`,
      });
      navigate('/pos/bookings');
    } catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      const message = describePosError(error);
      if (code === 'BOOKING_CHANGED') setChanged(true);
      else if (code === 'BOOKING_TIME_INVALID') setErrors({ time: message });
      else setFailure(message);
      // Somebody was faster: the form stays and the picker marks the table.
      if (code.startsWith('BOOKING_TABLE')) free.reload();
      setSaving(null);
    }
  }

  function saveNew(body: BookingInput) {
    const text = JSON.stringify(body);
    if (key.current?.body !== text) key.current = { key: newIdempotencyKey(), body: text };
    return createBooking(body, key.current.key);
  }

  /** Only what changed; the tables come with them (none = back to waiting). */
  async function saveChanges(before: Booking, body: BookingInput): Promise<Booking> {
    const old = { ...bodyOf(initial) };
    const patch = Object.fromEntries(
      Object.entries(body).filter(([name, value]) => JSON.stringify(value) !== JSON.stringify(old[name as keyof BookingInput])),
    ) as Partial<BookingInput>;
    if (Object.keys(patch).length === 0) return before;
    return updateBooking(before.id, { expected_version: before.version, ...patch });
  }

  const title = booking ? 'Edit booking' : 'New booking';
  if (booking && !open && !seated) {
    return (
      <div className="flex flex-col gap-4">
        <PageIntro title={title} />
        <Panel>
          <p className="text-[14px] text-ink-secondary">
            {booking.guest_name} ki booking &quot;{STATE_BADGE[booking.state].label}&quot; hai; ab is mein kuch nahi badalta.
          </p>
        </Panel>
      </div>
    );
  }

  const end = start ? new Date(start.getTime() + Number(fields.stay) * 60_000) : null;
  const summary: [string, string][] = [
    ['Kab', start && end ? `${startDay(start.toISOString(), new Date())} ${timeRange(start.toISOString(), end.toISOString())}` : '—'],
    ['Table', chosen.map(table => [table.name, table.seats === null ? null : `(${seatsText(table.seats)})`].filter(Boolean).join(' ')).join(', ') || '—'],
    ['Mehman', [fields.name.trim(), guests === null ? null : `${guests} log`].filter(Boolean).join(', ') || '—'],
  ];

  return (
    <div className="flex flex-col gap-4">
      <PageIntro title={title} />
      {changed ? <ChangedElsewhereBar onReload={onReload} /> : null}
      {booking?.state === 'LAPSED' ? (
        <p role="status" className="rounded-control bg-warning-50 px-3 py-2 text-[13px] font-medium text-warning-700">
          Mehman waqt par nahi aaye aur table chhoot gayi. Badalne ke liye naya waqt likhein.
        </p>
      ) : null}
      <div className="flex flex-wrap items-start gap-4">
        <Panel label={title} className="flex-[999_1_560px] basis-full lg:basis-[560px]">
          <fieldset disabled={!open} className="mb-4 flex min-w-0 flex-col gap-3.5">
            <div className="grid grid-cols-2 items-start gap-2.5 md:grid-cols-[5fr_3fr_3fr_2fr]">
              <Input
                label="Din"
                type="date"
                required
                min={karachiToday()}
                value={fields.date}
                hint={isValidCalendarDate(fields.date) ? `${dayLabel(fields.date)} ${fields.date.slice(0, 4)}` : undefined}
                onChange={event => change({ date: event.target.value })}
                error={errors.date}
              />
              <Input label="Aayenge" type="time" required value={fields.time} onChange={event => change({ time: event.target.value })} error={errors.time} />
              <Select label="Kitni dair" options={stayOptions(Number(initial.stay))} value={fields.stay} onChange={event => change({ stay: event.target.value })} />
              <Input label="Log" required inputMode="numeric" maxLength={3} value={fields.guests} onChange={event => change({ guests: event.target.value })} error={errors.guests} className="w-full" />
            </div>
            <div className="grid items-start gap-2.5 md:grid-cols-2">
              <Input label="Phone (pehle)" required inputMode="tel" autoComplete="off" value={fields.phone} onChange={event => change({ phone: event.target.value })} error={errors.phone} />
              <Input label="Naam" required autoComplete="off" value={fields.name} onChange={event => change({ name: event.target.value })} error={errors.name} />
            </div>
            <div className="grid items-start gap-2.5 md:grid-cols-[1fr_2fr]">
              <Select label="Qism" options={KIND_OPTIONS} value={fields.kind} onChange={event => change({ kind: event.target.value as BookingKind })} />
              <Input label="Mehman ki farmaish" placeholder="Birthday, bachay ki kursi" autoComplete="off" value={fields.request} onChange={event => change({ request: event.target.value })} error={errors.request} />
            </div>
          </fieldset>
          <h2 className="text-[16px] font-bold text-ink">Table</h2>
          <p className="mb-3 text-[13px] text-ink-muted">Us waqt jo khali hain. Aik se zyada bhi chun sakte hain.</p>
          {slot ? (
            <TablePicker free={free} value={fields.tableIds} onChange={tableIds => change({ tableIds })} guests={guests} />
          ) : (
            <p className="text-[13px] text-ink-muted">Pehle din aur waqt likhein.</p>
          )}
          {errors.tableIds ? (
            <p role="alert" className="mt-2 text-xs font-medium text-danger-600">
              {errors.tableIds}
            </p>
          ) : null}
        </Panel>
        <Panel label="Booking" className="flex-[1_1_280px]">
          <h2 className="mb-3 text-[16px] font-bold text-ink">Booking</h2>
          <dl className="grid grid-cols-[90px_minmax(0,1fr)] gap-2.5 text-[14px] text-ink">
            {summary.map(([name, value]) => (
              <div key={name} className="contents">
                <dt className="text-[13px] text-ink-muted">{name}</dt>
                <dd className="break-words font-semibold">{value}</dd>
              </div>
            ))}
            {past ? (
              <div className="contents">
                <dt className="text-[13px] text-ink-muted">Pehle</dt>
                <dd>
                  {past.order_count} {past.order_count === 1 ? 'order' : 'orders'}
                  {past.last_order_at ? `, aakhri ${dayMonth(past.last_order_at)}` : ''}
                </dd>
              </div>
            ) : null}
          </dl>
          <div className="mt-[18px] flex flex-col gap-2">
            <ErrorBanner>{failure}</ErrorBanner>
            <Button loading={saving === 'TABLES'} disabled={saving !== null || changed} onClick={() => void save(true)}>
              {seated ? 'Table save karein' : 'Booking pakki karein'}
            </Button>
            {seated ? null : (
              <Button variant="secondary" loading={saving === 'WAIT'} disabled={saving !== null || changed} onClick={() => void save(false)}>
                Intezar mein rakhein
              </Button>
            )}
          </div>
          <p className="mt-3.5 text-[13px] text-ink-muted">Save par table dobara check hoti hai, taake do bookings aik table par na hon. Advance abhi nahi.</p>
        </Panel>
      </div>
      <LeaveDialog guard={guard} message="Yeh booking abhi save nahi hui." />
    </div>
  );
}
