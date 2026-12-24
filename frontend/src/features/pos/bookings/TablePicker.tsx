import { ErrorState, LoadingState } from '../../../design-system/components';
import { TouchButton } from '../order/shared';
import { getFreeTables } from './api';
import { seatsText } from './labels';
import type { FreeTable } from './types';
import { useFreshRead, type FreshRead } from './use-fresh-read';

/** B-2: a booking has at most 20 tables. */
export const TABLES_MAX = 20;

export interface Slot { date: string; time: string; stay_minutes: number }

/** The tables of a time, read again when the day, time or stay changes; `slot` null while it is not complete. */
export function useFreeTables(slot: Slot | null, bookingId?: string): FreshRead<FreeTable[]> {
  return useFreshRead(slot ? JSON.stringify([slot, bookingId]) : null, () => getFreeTables({ ...slot!, booking_id: bookingId }));
}

/** Chosen tables that another booking holds at this time. */
export const takenOf = (tables: readonly FreeTable[] | null, chosen: readonly string[]) =>
  (tables ?? []).filter(table => table.state === 'BOOKED' && chosen.includes(table.id));

/**
 * The tables to choose from (design NayiBooking): booked ones cannot be chosen, one with a running order can, with a
 * warning (contract 7). A chosen table that got booked meanwhile stays marked, so that it can be taken off.
 */
export function TablePicker({ free, value, onChange, guests }: { free: FreshRead<FreeTable[]>; value: string[]; onChange: (ids: string[]) => void; guests: number | null }) {
  const tables = free.data;
  if (tables === null) {
    return free.error ? <ErrorState title="Tables nahi aa sakin" message={free.error} onRetry={free.reload} /> : <LoadingState label="Tables aa rahi hain…" rows={2} />;
  }
  if (tables.length === 0) return <p className="text-[13px] text-ink-muted">Koi table nahi. POS setup › Tables mein banayein.</p>;
  const chosen = tables.filter(table => value.includes(table.id));
  const taken = takenOf(tables, value);
  const busy = chosen.filter(table => table.state === 'BUSY');
  const seats = chosen.reduce((sum, table) => sum + (table.seats ?? 0), 0);
  const names = (list: FreeTable[]) => list.map(table => table.name).join(', ');
  const note = (table: FreeTable) => (table.state === 'BOOKED' ? 'Booking hai' : table.state === 'BUSY' ? 'Lagi hui' : (seatsText(table.seats) ?? 'Khali'));
  return (
    <div className="flex flex-col gap-2.5">
      <div role="group" aria-label="Tables" className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-2">
        {tables.map(table => {
          const on = value.includes(table.id);
          return (
            <TouchButton
              key={table.id}
              pressed={on}
              disabled={!on && (table.state === 'BOOKED' || value.length >= TABLES_MAX)}
              onClick={() => onChange(on ? value.filter(id => id !== table.id) : [...value, table.id])}
              className="min-h-16 !text-center"
            >
              {table.name}
              <span className="block text-[13px] font-normal">{note(table)}</span>
            </TouchButton>
          );
        })}
      </div>
      {taken.length > 0 ? (
        <p role="alert" className="text-[13px] font-semibold text-danger-700">
          {names(taken)} us waqt kisi aur booking ke paas hai; hata kar doosri chunein.
        </p>
      ) : null}
      {busy.length > 0 ? <p className="text-[13px] font-medium text-warning-700">{names(busy)} par abhi order chal raha hai.</p> : null}
      {chosen.length > 0 && guests !== null && seats < guests ? (
        <p className="text-[13px] font-medium text-warning-700">
          {chosen.some(table => table.seats === null) ? `Kursiyan poori maloom nahi, mehman ${guests} hain.` : `Kursiyan ${seats}, mehman ${guests}: kam hain.`}
        </p>
      ) : null}
      {free.error ? <p className="text-[13px] text-warning-700">Tables taaza nahi ho sakin: {free.error}</p> : null}
    </div>
  );
}
