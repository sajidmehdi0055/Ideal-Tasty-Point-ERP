import { z } from 'zod';
import { cursorParam, dateParam, enumListParam, limitParam, PAGE_DEFAULT_LIMIT, timestampText } from '../../inventory/domain/paging.js';
import { AppError } from '../../errors.js';
import { nameText } from '../../platform/text/plain-text.js';
import { optionalNote, phoneText } from './pay-schemas.js';
import { idSchema } from './schemas.js';

/**
 * Mahir 9.2, floor and bookings (docs/engineering/mahir-9.2-halls-bookings-contract.md 3, 4, 7): the fixed lists, the
 * request schemas (strict), the answer shapes and the rules that need no database. The guards of migration 202612310610
 * repeat the rules.
 */
export const BOOKING_STATUSES = ['WAITING', 'BOOKED', 'SEATED', 'DONE', 'CANCELLED', 'NO_SHOW'] as const;
/** LAPSED is computed (B-6), never stored. */
export const BOOKING_STATES = [...BOOKING_STATUSES, 'LAPSED'] as const;
export const BOOKING_KINDS = ['REGULAR', 'HI_TEA', 'BUFFET', 'EVENT'] as const;
export const BOOKING_STAYS = [60, 90, 120, 180] as const;
export type BookingStatus = typeof BOOKING_STATUSES[number];
export type BookingState = typeof BOOKING_STATES[number];
export type BookingKind = typeof BOOKING_KINDS[number];

const MINUTE = 60_000;
/** B-6 (OWNER, PKQ-236). */
export const LAPSE_MINUTES = 15;
/** 3 (DEFAULT): a table is HELD from this long before the start; BUSY in the picker for a start within it. */
export const HELD_BEFORE_MINUTES = 60;
/** B-7 (DEFAULT). */
export const SEAT_EARLY_MINUTES = 120;
export const BOOK_AHEAD_DAYS = 365;
export const BOOKING_LIST_MAX_DAYS = 62;

/** B-5: the only moves. */
export const BOOKING_MOVES: Readonly<Record<BookingStatus, readonly BookingStatus[]>> = {
  WAITING: ['BOOKED', 'SEATED', 'CANCELLED', 'NO_SHOW'],
  BOOKED: ['WAITING', 'SEATED', 'CANCELLED', 'NO_SHOW'],
  SEATED: ['DONE', 'BOOKED'],
  NO_SHOW: ['SEATED'],
  DONE: [],
  CANCELLED: [],
};

/* ---------- answers ---------- */

export interface BookingRow {
  id: string; state: BookingState; status: BookingStatus; starts_at: string; ends_at: string; stay_minutes: number; guests: number;
  guest_name: string; guest_phone: string; customer_id: string | null; kind: BookingKind; request: string | null;
  tables: { id: string; name: string; seats: number | null }[]; version: number; created_at: string;
}
export interface BookingDetail extends BookingRow {
  history: { event_no: number; at: string; by_name: string; action: string; note: string | null; after: Record<string, unknown> }[];
}
export interface BookingSummary { guests: number; bookings: number; next_at: string | null; missed: number }
export type FloorState = 'ORDER' | 'SEATED' | 'HELD' | 'FREE';
export interface FloorTable {
  id: string; name: string; hall_id: string | null; seats: number | null; state: FloorState;
  /** The oldest running order; `guests` = the covers of all of them, null when none has covers. */
  order: { id: string; order_number: number; guests: number | null; since: string } | null;
  booking: BookingRow | null;
}
export interface Floor {
  server_time: string; counts: { free: number; tables: number; order: number; held: number; upcoming: number };
  halls: { id: string; name: string }[]; tables: FloorTable[];
}
export interface FreeTable {
  id: string; name: string; hall_id: string | null; hall_name: string | null; seats: number | null; state: 'FREE' | 'BOOKED' | 'BUSY';
  booking: { starts_at: string; ends_at: string } | null;
}

/* ---------- requests ---------- */

const timeOfDay = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'time: HH:MM');
const stayMinutes = z.number().int().refine(value => (BOOKING_STAYS as readonly number[]).includes(value), 'stay_minutes: 60, 90, 120 or 180');
const tableIds = z.array(idSchema).max(20).refine(ids => new Set(ids).size === ids.length, 'table_ids: each table once');
const version = z.number().int().min(1).max(2147483647);
const fields = {
  date: dateParam, time: timeOfDay, stay_minutes: stayMinutes, guests: z.number().int().min(1).max(500), guest_name: nameText(60), guest_phone: phoneText,
  kind: z.enum(BOOKING_KINDS), request: optionalNote(1, 500, 'Request'),
};

export const bookingCreateSchema = z.object({ ...fields, table_ids: tableIds }).strict();
export type BookingCreateInput = z.infer<typeof bookingCreateSchema>;

export const bookingPatchSchema = z.object({
  expected_version: version, date: fields.date.optional(), time: fields.time.optional(), stay_minutes: fields.stay_minutes.optional(),
  guests: fields.guests.optional(), guest_name: fields.guest_name.optional(), guest_phone: fields.guest_phone.optional(), kind: fields.kind.optional(),
  request: fields.request, table_ids: tableIds.optional(),
}).strict();
export type BookingPatchInput = z.infer<typeof bookingPatchSchema>;

export const bookingStepSchema = z.object({
  expected_version: version, status: z.enum(BOOKING_STATUSES), note: optionalNote(1, 500, 'Note'), table_ids: tableIds.optional(), allow_busy: z.boolean().optional(),
}).strict().refine(value => value.table_ids === undefined || value.status === 'BOOKED' || value.status === 'SEATED',
  { message: 'Tables only with BOOKED or SEATED', path: ['table_ids'] });
export type BookingStepInput = z.infer<typeof bookingStepSchema>;

const days = { from: dateParam, to: dateParam };
const DAY = 86_400_000;
const wholePeriod = (value: { from: string; to: string }) => {
  const span = (Date.parse(value.to) - Date.parse(value.from)) / DAY + 1;
  return span >= 1 && span <= BOOKING_LIST_MAX_DAYS;
};
const PERIOD_MESSAGE = { message: `from not after to, at most ${BOOKING_LIST_MAX_DAYS} days`, path: ['to'] };
export const bookingSummarySchema = z.object(days).strict().refine(wholePeriod, PERIOD_MESSAGE);
export type BookingPeriod = z.infer<typeof bookingSummarySchema>;
/** The days, or (CRM-1, the customer page) one customer: all his bookings, the newest start first. */
export const bookingListSchema = z.object({
  from: dateParam.optional(), to: dateParam.optional(), customer_id: idSchema.optional(), state: enumListParam(BOOKING_STATES).optional(), limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict().refine(({ from, to, customer_id }) => (customer_id === undefined
  ? from !== undefined && to !== undefined && wholePeriod({ from, to }) : from === undefined && to === undefined), PERIOD_MESSAGE);
export type BookingListQuery = z.infer<typeof bookingListSchema>;
export const freeTablesSchema = z.object({
  date: dateParam, time: timeOfDay, stay_minutes: z.string().regex(/^[0-9]{1,3}$/).transform(Number).pipe(stayMinutes), booking_id: idSchema.optional(),
}).strict();
export type FreeTablesQuery = z.infer<typeof freeTablesSchema>;

/* ---------- errors and rules ---------- */

export const bookingNotFound = () => new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
export const bookingTimeInvalid = (message = `A booking starts in the future, at most ${BOOK_AHEAD_DAYS} days ahead`) => new AppError(400, 'BOOKING_TIME_INVALID', message);
export const bookingStatusInvalid = (message: string, state?: BookingState) =>
  new AppError(409, 'BOOKING_STATUS_INVALID', message, state === undefined ? undefined : { state });
export const bookingTablesRequired = () => new AppError(400, 'BOOKING_TABLES_REQUIRED', 'Choose at least one table');
export const bookingNoteRequired = () => new AppError(400, 'BOOKING_NOTE_REQUIRED', 'Write a note to cancel a booking or to take a seating back');
export const bookingTooEarly = (message: string) => new AppError(409, 'BOOKING_TOO_EARLY', message);
export const bookingOver = () => new AppError(409, 'BOOKING_OVER', 'The planned end of this booking has passed; write a new one');

/** The stored part of a booking the rules look at; times in milliseconds. */
export interface BookingFacts { status: BookingStatus; starts: number; ends: number }

export const isLapsed = (booking: BookingFacts, now: number): boolean =>
  (booking.status === 'WAITING' || booking.status === 'BOOKED') && now >= booking.starts + LAPSE_MINUTES * MINUTE;

/** B-2: a new start. */
export function checkStart(starts: number, now: number): void {
  if (!(starts > now && starts <= now + BOOK_AHEAD_DAYS * DAY)) throw bookingTimeInvalid();
}

/** B-5, B-6, B-7: whether the step is allowed now; the tables are checked by the store. */
export function checkStep(booking: BookingFacts, step: Pick<BookingStepInput, 'status' | 'note'>, now: number): void {
  const lapsed = isLapsed(booking, now);
  if (!BOOKING_MOVES[booking.status].includes(step.status)) {
    throw bookingStatusInvalid(`A booking cannot go from ${booking.status} to ${step.status}`, lapsed ? 'LAPSED' : booking.status);
  }
  if (!step.note && (step.status === 'CANCELLED' || (booking.status === 'SEATED' && step.status === 'BOOKED'))) throw bookingNoteRequired();
  if (step.status === 'BOOKED' && booking.status === 'WAITING' && lapsed) throw bookingTimeInvalid('The time of this booking has passed; give a new time');
  if (step.status === 'NO_SHOW' && now < booking.starts) throw bookingTooEarly('A guest is a no-show only from the start on');
  if (step.status === 'SEATED' && now < booking.starts - SEAT_EARLY_MINUTES * MINUTE) {
    throw bookingTooEarly('Guests are seated at the earliest 2 hours before the start');
  }
  if ((step.status === 'SEATED' || (booking.status === 'SEATED' && step.status === 'BOOKED')) && now >= booking.ends) throw bookingOver();
}

/**
 * B-10: whether the booking may change as asked now, and the status it has after it: tables given make WAITING BOOKED, all
 * taken off make BOOKED WAITING. `details`: another field than the tables changes.
 */
export function statusAfterPatch(booking: BookingFacts, change: { details: boolean; starts: number; tables: readonly string[] | undefined }, now: number): BookingStatus {
  if (booking.status === 'SEATED') {
    if (change.details) throw bookingStatusInvalid('Only the tables of seated guests change', booking.status);
    if (change.tables?.length === 0) throw bookingTablesRequired();
    if (now >= booking.ends) throw bookingOver();
    return 'SEATED';
  }
  if (booking.status !== 'WAITING' && booking.status !== 'BOOKED') throw bookingStatusInvalid('This booking is finished and does not change', booking.status);
  if (change.starts !== booking.starts) checkStart(change.starts, now);
  else if (isLapsed(booking, now)) throw bookingTimeInvalid('The time of this booking has passed; give a new time');
  if (change.tables === undefined) return booking.status;
  return change.tables.length > 0 ? 'BOOKED' : 'WAITING';
}
