import type { Booking, BookingDetail, BookingState, BookingStatus, Floor, FloorTable, FreeTable } from '../bookings/types';
import type { HallRow, TableRow, WaiterRow } from '../types';

/** Mahir 9.2 test data (no real names): the boards' evening, 24 Dec 2026, 7:25 PM in Karachi. */
export const NOW = '2026-12-24T14:25:00.000Z';
const at = (time: string, day = '2026-12-24') => new Date(`${day}T${time}:00+05:00`).toISOString();
const base = { active: true, created_at: at('10:00'), updated_at: at('10:00') };

export const HALLS: HallRow[] = ['Gents', 'Family', 'Ladies', 'Open'].map((name, index) => ({ ...base, id: `h${index + 1}`, name, sort_order: index + 1, active_table_count: index === 3 ? 12 : 16 }));
export const WAITER_ROWS: WaiterRow[] = [
  { ...base, id: 'w1', name: 'Waiter 1', sort_order: 1, halls: [{ id: 'h1', name: 'Gents' }] },
  { ...base, id: 'w2', name: 'Waiter 2', sort_order: 2, halls: [{ id: 'h2', name: 'Family' }, { id: 'h3', name: 'Ladies' }] },
];
export const TABLES: TableRow[] = Array.from({ length: 60 }, (_, index) => {
  const hall = HALLS[Math.min(3, Math.floor(index / 16))]!;
  return { ...base, id: `t${index + 1}`, name: `Table ${index + 1}`, sort_order: (index % 16) + 1, hall_id: hall.id, hall_name: hall.name, seats: index === 19 ? 8 : 4, active: index !== 22 };
});

export function booking(id: string, letter: string, time: string, state: BookingState, over: Partial<Booking> = {}): Booking {
  const starts = over.starts_at ?? at(time);
  const stay = over.stay_minutes ?? 90;
  const status: BookingStatus = state === 'LAPSED' ? 'BOOKED' : state;
  return {
    id, state, status, starts_at: starts, ends_at: new Date(Date.parse(starts) + stay * 60_000).toISOString(), stay_minutes: stay, guests: 4,
    guest_name: `Customer ${letter}`, guest_phone: `0300-00000${id.slice(1).padStart(2, '0')}`, customer_id: null, kind: 'REGULAR', request: null,
    tables: [{ id: 't21', name: 'Table 21', seats: 4 }], version: 1, created_at: at('10:00'), ...over,
  };
}
const tables = (...numbers: number[]) => numbers.map(number => ({ id: `t${number}`, name: `Table ${number}`, seats: TABLES[number - 1]!.seats }));

export const BOOKINGS: Booking[] = [
  booking('b9', 'J', '13:00', 'DONE', { tables: tables(5) }),
  booking('b10', 'K', '14:00', 'LAPSED', { tables: tables(41, 42), guests: 8, kind: 'EVENT', stay_minutes: 120 }),
  booking('b11', 'L', '19:00', 'SEATED', { tables: tables(19), guests: 3 }),
  booking('b8', 'H', '20:00', 'BOOKED', { tables: tables(20), guests: 7, request: 'Birthday, kursi bachay ke liye' }),
  booking('b12', 'M', '20:30', 'BOOKED', { tables: tables(21) }),
  booking('b13', 'N', '21:00', 'WAITING', { tables: [], guests: 5 }),
];
export const BOOKED = BOOKINGS[3]!;
export const SUMMARY = { guests: 31, bookings: 6, next_at: BOOKED.starts_at, missed: 1 };
export const detail = (row: Booking): BookingDetail => ({
  ...row,
  history: [
    { event_no: 1, at: at('10:00'), by_name: 'Cashier 1', action: 'CREATED', note: null },
    { event_no: 2, at: at('11:00'), by_name: 'Manager 1', action: 'CHANGED', note: 'Ek mehman barha' },
  ],
});

export function floorTable(number: number, over: Partial<FloorTable> = {}): FloorTable {
  const row = TABLES[number - 1]!;
  return { id: row.id, name: row.name, hall_id: row.hall_id, seats: row.seats, state: 'FREE', order: null, booking: null, ...over };
}
const running = (number: number, guests: number | null, minutes: number, over: Partial<FloorTable> = {}) =>
  floorTable(number, { state: 'ORDER', order: { id: `o${number}`, order_number: 1000 + number, guests, since: new Date(Date.parse(NOW) - minutes * 60_000).toISOString() }, ...over });
const STATES = new Map<number, FloorTable>([
  [3, running(3, null, 12)],
  [18, running(18, 6, 25)],
  [19, running(19, 3, 48, { booking: booking('b14', 'P', '22:00', 'BOOKED', { tables: tables(19) }) })],
  [20, floorTable(20, { state: 'HELD', booking: BOOKED })],
  [21, floorTable(21, { state: 'HELD', booking: BOOKINGS[4]! })],
  [22, running(22, 2, 5)],
  [24, floorTable(24, { state: 'SEATED', booking: { ...BOOKINGS[2]!, tables: tables(24) } })],
]);
export const floor = (over: Partial<Floor> = {}): Floor => ({
  server_time: NOW,
  counts: { free: 53, tables: 60, order: 4, held: 2, upcoming: 3 },
  halls: HALLS.map(({ id, name }) => ({ id, name })),
  tables: TABLES.map((_, index) => STATES.get(index + 1) ?? floorTable(index + 1)),
  ...over,
});

export const FREE_TABLES: FreeTable[] = Array.from({ length: 10 }, (_, index) => {
  const row = TABLES[index + 16]!;
  return { id: row.id, name: row.name, seats: row.seats, state: index === 1 || index === 2 ? 'BUSY' : index === 4 ? 'BOOKED' : 'FREE' };
});
