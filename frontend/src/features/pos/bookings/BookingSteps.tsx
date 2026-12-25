import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, FormField, Modal, useToast } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCan } from '../../../lib/auth';
import { describePosError } from '../messages';
import { counterState } from '../order/dine-in-handoff';
import { COVERS_MAX } from '../order-types';
import { ErrorBanner } from '../setup/shared';
import { stepBooking, updateBooking } from './api';
import { clock, counterNote, slotOf, tablesText } from './labels';
import { takenOf, TablePicker, useFreeTables } from './TablePicker';
import type { Booking, BookingStep } from './types';

/**
 * Mahir 9.2 (contract 4, B-5 … B-9): the steps of a booking, one set of buttons and dialogs for the floor, the list and
 * the booking's own window.
 */

type Dialog =
  | { kind: 'TABLES'; booking: Booking; seat: boolean; message?: string }
  | { kind: 'NOTE'; booking: Booking; status: 'CANCELLED' | 'BOOKED' }
  | { kind: 'BUSY'; booking: Booking; tableIds: string[] | undefined; message: string };

export interface BookingSteps {
  seat: (booking: Booking) => void;
  mark: (booking: Booking, status: 'DONE' | 'NO_SHOW') => void;
  ask: (dialog: Dialog) => void;
  openCounter: (booking: Booking) => void;
  busyId: string | null;
  dialog: ReactNode;
}

/** `onChanged`: something was saved, or the booking was changed by someone else — read again. */
export function useBookingSteps(onChanged: () => void): BookingSteps {
  const navigate = useNavigate();
  const toast = useToast();
  const canSell = useCan()('pos.order.create');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  /** B-8: the Counter with the first table and the guests as covers; the name and request only as a notice. */
  function openCounter(booking: Booking) {
    const table = booking.tables[0];
    if (!table || !canSell) return;
    navigate('/pos', { state: counterState({ tableId: table.id, guests: booking.guests <= COVERS_MAX ? booking.guests : undefined, note: counterNote(booking) }) });
  }

  const fail = (error: unknown) => toast.error({ title: 'Booking save nahi hui', detail: describePosError(error) });

  /** Sends one save; a refusal is thrown to the caller, except "changed by someone else": that closes the dialog. */
  async function save(booking: Booking, send: () => Promise<Booking>, done: string): Promise<Booking | null> {
    setBusyId(booking.id);
    try {
      const saved = await send();
      setDialog(null);
      toast.success({ title: done });
      onChanged();
      return saved;
    } catch (error) {
      // Any refusal can mean that the booking or its tables are not as shown any more.
      onChanged();
      if (error instanceof ApiError && error.code === 'BOOKING_CHANGED') {
        setDialog(null);
        fail(error);
        return null;
      }
      throw error;
    } finally {
      setBusyId(null);
    }
  }
  const step = (booking: Booking, body: Omit<BookingStep, 'expected_version'>, done: string) =>
    save(booking, () => stepBooking(booking.id, { expected_version: booking.version, ...body }), done);

  async function seat(booking: Booking, { tableIds, allowBusy = false, fromPicker = false }: { tableIds?: string[] | undefined; allowBusy?: boolean; fromPicker?: boolean } = {}) {
    if (booking.tables.length === 0 && !tableIds) {
      setDialog({ kind: 'TABLES', booking, seat: true });
      return;
    }
    try {
      const saved = await step(booking, { status: 'SEATED', ...(tableIds ? { table_ids: tableIds } : {}), ...(allowBusy ? { allow_busy: true } : {}) }, `${booking.guest_name}: mehman bitha diye`);
      if (saved) openCounter(saved);
    } catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      if (code === 'BOOKING_TABLE_BUSY') setDialog({ kind: 'BUSY', booking, tableIds, message: describePosError(error) });
      else if (code === 'BOOKING_TABLE_TAKEN' || code === 'BOOKING_TABLES_REQUIRED' || code === 'BOOKING_TABLE_INVALID') {
        if (fromPicker) throw error;
        setDialog({ kind: 'TABLES', booking, seat: true, message: describePosError(error) });
      } else {
        setDialog(null);
        fail(error);
      }
    }
  }

  /** WAITING gets its tables with the step BOOKED (B-5); a booked or seated booking changes its tables (B-10). */
  const giveTables = (booking: Booking, tableIds: string[]) =>
    booking.status === 'WAITING'
      ? step(booking, { status: 'BOOKED', table_ids: tableIds }, `${booking.guest_name}: booking pakki ho gayi`)
      : save(booking, () => updateBooking(booking.id, { expected_version: booking.version, table_ids: tableIds }), `${booking.guest_name}: table badal di`);

  return {
    seat: booking => void seat(booking),
    mark: (booking, status) =>
      void step(booking, { status }, `${booking.guest_name}: ${status === 'DONE' ? 'booking ho gayi, table khali' : 'nahi aaye'}`).catch(fail),
    ask: setDialog,
    openCounter,
    busyId,
    dialog:
      dialog === null ? null : dialog.kind === 'TABLES' ? (
        <TablesDialog
          booking={dialog.booking}
          seat={dialog.seat}
          message={dialog.message}
          onSave={ids => (dialog.seat ? seat(dialog.booking, { tableIds: ids, fromPicker: true }) : giveTables(dialog.booking, ids))}
          onClose={() => setDialog(null)}
        />
      ) : dialog.kind === 'NOTE' ? (
        <NoteDialog
          booking={dialog.booking}
          status={dialog.status}
          onSave={note => step(dialog.booking, { status: dialog.status, note }, `${dialog.booking.guest_name}: ${dialog.status === 'CANCELLED' ? 'booking mansookh' : 'booking wapas'}`)}
          onClose={() => setDialog(null)}
        />
      ) : (
        <Modal
          open
          size="small"
          title="Table par order chal raha hai"
          onClose={() => setDialog(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setDialog({ kind: 'TABLES', booking: dialog.booking, seat: true })}>
                Doosri table
              </Button>
              <Button loading={busyId === dialog.booking.id} onClick={() => void seat(dialog.booking, { tableIds: dialog.tableIds, allowBusy: true })}>
                Phir bhi bithayein
              </Button>
            </>
          }
        >
          <p className="text-[13.5px] text-ink-secondary">{dialog.message}</p>
        </Modal>
      ),
  };
}

const headline = (booking: Booking) => `${clock(booking.starts_at)} · ${booking.guest_name} · ${booking.guests} log`;

function TablesDialog({ booking, seat, message, onSave, onClose }: { booking: Booking; seat: boolean; message?: string | undefined; onSave: (ids: string[]) => Promise<unknown>; onClose: () => void }) {
  const free = useFreeTables(slotOf(booking), booking.id);
  const [ids, setIds] = useState(() => booking.tables.map(table => table.id));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(message);
  async function save() {
    if (ids.length === 0) return setError('Pehle table chunein.');
    if (takenOf(free.data, ids).length > 0) return setError(undefined);
    setSaving(true);
    setError(undefined);
    try {
      await onSave(ids);
    } catch (failure) {
      setError(describePosError(failure));
      free.reload();
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal
      open
      size="medium"
      title={seat || booking.tables.length === 0 ? 'Table chunein' : 'Table badlein'}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Rehne dein
          </Button>
          <Button onClick={() => void save()} loading={saving}>
            {seat ? 'Bithayein' : 'Save karein'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[13.5px] text-ink-secondary">{headline(booking)}</p>
        <TablePicker free={free} value={ids} onChange={setIds} guests={booking.guests} />
        <ErrorBanner>{error}</ErrorBanner>
      </div>
    </Modal>
  );
}

function NoteDialog({ booking, status, onSave, onClose }: { booking: Booking; status: 'CANCELLED' | 'BOOKED'; onSave: (note: string) => Promise<unknown>; onClose: () => void }) {
  const [note, setNote] = useState('');
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const cancel = status === 'CANCELLED';
  async function save() {
    if (note.trim() === '') return setError('Wajah likhein.');
    setSaving(true);
    try {
      await onSave(note.trim());
    } catch (failure) {
      setError(describePosError(failure));
      setSaving(false);
    }
  }
  return (
    <Modal
      open
      size="small"
      title={cancel ? 'Booking mansookh karein?' : 'Booking wapas karein?'}
      onClose={onClose}
      dirty={note.trim() !== ''}
      dismissible={!saving}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={saving}>
            Rehne dein
          </Button>
          <Button variant={cancel ? 'danger' : 'primary'} onClick={() => void save()} loading={saving}>
            {cancel ? 'Mansookh karein' : 'Wapas karein'}
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3 text-[13.5px] text-ink-secondary">
        <p>
          {headline(booking)} · {tablesText(booking.tables)}
        </p>
        <p>{cancel ? 'Table foran chhoot jayegi. Mansookh booking wapas nahi khulti.' : 'Ghalti se bithaya tha: booking dobara "Pakki" ho jayegi.'}</p>
        <FormField label="Wajah" required error={error}>
          {({ id, describedBy }) => (
            <textarea
              id={id}
              aria-describedby={describedBy}
              data-autofocus
              rows={2}
              maxLength={200}
              value={note}
              onChange={event => setNote(event.target.value)}
              className="rounded-control border border-line-strong bg-canvas px-3 py-2 text-[13px] text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100"
            />
          )}
        </FormField>
      </div>
    </Modal>
  );
}

const SEAT_EARLY_MS = 2 * 60 * 60_000;
/** B-7: at the earliest 2 hours before the start, at the latest before the planned end (the server decides). */
export function canSeat(booking: Booking, now: number): boolean {
  if (!['WAITING', 'BOOKED', 'LAPSED', 'NO_SHOW'].includes(booking.state)) return false;
  return now >= Date.parse(booking.starts_at) - SEAT_EARLY_MS && now < Date.parse(booking.ends_at);
}

/** Every step the booking's state offers (B-5), one under the other as on the Floor board. */
export function BookingActions({ booking, now, steps }: { booking: Booking; now: number; steps: BookingSteps }) {
  const navigate = useNavigate();
  const can = useCan();
  const canManage = can('booking.manage');
  const { state } = booking;
  const seated = state === 'SEATED';
  const open = state === 'WAITING' || state === 'BOOKED' || state === 'LAPSED';
  const started = now >= Date.parse(booking.starts_at);
  const busy = steps.busyId !== null;
  if (!seated && !canManage) return null;
  return (
    <div className="flex flex-col gap-2">
      {canManage && canSeat(booking, now) ? (
        <Button loading={steps.busyId === booking.id} disabled={busy} onClick={() => steps.seat(booking)}>
          Mehman aa gaye, bithayein
        </Button>
      ) : null}
      {seated && can('pos.order.create') ? <Button onClick={() => steps.openCounter(booking)}>Order</Button> : null}
      {canManage && seated ? (
        <Button variant="secondary" disabled={busy} onClick={() => steps.mark(booking, 'DONE')}>
          Ho gayi
        </Button>
      ) : null}
      {canManage && (state === 'WAITING' || state === 'BOOKED' || seated) ? (
        <Button variant="secondary" disabled={busy} onClick={() => steps.ask({ kind: 'TABLES', booking, seat: false })}>
          {booking.tables.length === 0 ? 'Table chunein' : 'Table badlein'}
        </Button>
      ) : null}
      {canManage && open ? (
        <>
          <Button variant="secondary" disabled={busy || !started} onClick={() => steps.mark(booking, 'NO_SHOW')}>
            Nahi aaye
          </Button>
          {started ? null : <p className="text-[12.5px] text-ink-muted">&quot;Nahi aaye&quot; {clock(booking.starts_at)} se lagta hai.</p>}
          <Button variant="secondary" disabled={busy} onClick={() => navigate(`/pos/bookings/${encodeURIComponent(booking.id)}`)}>
            Badlein
          </Button>
          <Button variant="danger-text" disabled={busy} onClick={() => steps.ask({ kind: 'NOTE', booking, status: 'CANCELLED' })}>
            Mansookh
          </Button>
        </>
      ) : null}
      {canManage && seated ? (
        <Button variant="ghost" disabled={busy} onClick={() => steps.ask({ kind: 'NOTE', booking, status: 'BOOKED' })}>
          Wapas (ghalti se bithaya)
        </Button>
      ) : null}
    </div>
  );
}
