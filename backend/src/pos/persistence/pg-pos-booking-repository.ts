import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { toPage, type Page } from '../../inventory/domain/paging.js';
import { readerFor, withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import { fieldOf, mapRaisedPrefix } from '../../platform/pg-errors.js';
import type { PosBookingRepository, SavedBooking } from '../application/booking-service.js';
import {
  bookingNoteRequired, bookingNotFound, bookingOver, bookingStatusInvalid, bookingTablesRequired, bookingTimeInvalid, bookingTooEarly, checkStart, checkStep,
  statusAfterPatch,
  type BookingCreateInput, type BookingDetail, type BookingKind, type BookingListQuery, type BookingPatchInput, type BookingPeriod, type BookingRow,
  type BookingStatus, type BookingStepInput, type BookingSummary, type FreeTablesQuery,
} from '../domain/booking-schemas.js';
import { phoneOwner } from './customer-store.js';
import {
  BOOKING_COLUMNS, BOOKING_LAPSED, BOOKING_STATE, BOOKING_WITH, HOLD_IN_THE_WAY, readBusyTables, readFloor, readFreeTables, TABLE_HALL_JOIN,
  TABLE_ORDER,
} from './floor-sql.js';
import type { Db } from './order-sql.js';
import { ts } from './sql-time.js';

const NOW = 'clock_timestamp()';
const EXCLUSION_VIOLATION = '23P01';

const tableInvalid = (table_ids: string[]) =>
  new AppError(400, 'BOOKING_TABLE_INVALID', 'A chosen table was not found or is switched off; choose again', table_ids.length > 0 ? { table_ids } : undefined);
const tableTaken = (tables: { id: string; name: string; starts_at: string; ends_at: string }[]) =>
  new AppError(409, 'BOOKING_TABLE_TAKEN', 'A chosen table is booked at this time; choose another table or time', { tables });
const tableBusy = (tables: { id: string; name: string }[]) =>
  new AppError(409, 'BOOKING_TABLE_BUSY', 'An order is running on a chosen table; confirm to seat the guests there', { tables });

/** The guards of migration 202612310610 (the moment passed a limit between the check here and the write). */
const RAISED: Readonly<Record<string, (message: string) => AppError>> = {
  BOOKING_TIME_INVALID: () => bookingTimeInvalid(),
  BOOKING_STATUS_INVALID: () => bookingStatusInvalid('This booking cannot change like this any more; look at it again'),
  BOOKING_NOTE_REQUIRED: () => bookingNoteRequired(),
  BOOKING_TOO_EARLY: () => bookingTooEarly('It is too early for this step'),
  BOOKING_OVER: () => bookingOver(),
  BOOKING_TABLE_INVALID: () => tableInvalid([]),
};

/** A stored booking under its lock. Times in milliseconds; `date` and `time` in Asia/Karachi. */
interface Stored {
  id: string; status: BookingStatus; version: number; now: number; starts: number; ends: number; date: string; time: string; stay_minutes: number;
  guests: number; guest_name: string; guest_phone: string; customer_id: string | null; kind: BookingKind; request: string | null; released: boolean; tables: string[];
}
const ms = (expression: string) => `(extract(epoch FROM ${expression}) * 1000)::float8`;

/** This moment and a Karachi date and time (B-11), both in milliseconds. */
async function moments(db: Db, date: string, time: string): Promise<{ now: number; starts: number }> {
  return (await db.query<{ now: number; starts: number }>(
    `SELECT ${ms(NOW)} AS now, ${ms(`($1::date + $2::time) AT TIME ZONE 'Asia/Karachi'`)} AS starts`, [date, time])).rows[0]!;
}

async function readDetail(db: Db, branchId: string, id: string): Promise<BookingDetail> {
  const row = (await db.query<BookingDetail>(
    `${BOOKING_WITH} SELECT ${BOOKING_COLUMNS},
       (SELECT jsonb_agg(jsonb_build_object('event_no', e.event_no, 'at', ${ts('e.created_at')}, 'by_name', u.display_name, 'action', e.action,
                 'note', e.note, 'after', e.after_data) ORDER BY e.event_no)
        FROM pos_booking_event e JOIN app_user u ON u.id = e.created_by WHERE e.booking_id = b.id) AS history
     FROM pos_booking b WHERE b.branch_id = $1 AND b.id = $3`, [branchId, null, id])).rows[0];
  if (!row) throw bookingNotFound();
  return row;
}

/** The booking, locked (the branch's booking lock is held): 404, or 409 BOOKING_CHANGED for another version. */
async function lockBooking(client: PoolClient, branchId: string, id: string, expectedVersion: number): Promise<Stored> {
  const row = (await client.query<Stored>(
    `SELECT b.id, b.status, b.version, ${ms(NOW)} AS now, ${ms('b.starts_at')} AS starts, ${ms('b.ends_at')} AS ends,
       to_char(b.starts_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD') AS date, to_char(b.starts_at AT TIME ZONE 'Asia/Karachi', 'HH24:MI') AS time,
       b.stay_minutes::int AS stay_minutes, b.guests::int AS guests, b.guest_name, b.guest_phone, b.customer_id, b.kind, b.request,
       b.released_at IS NOT NULL AS released,
       ARRAY(SELECT x.pos_table_id::text FROM pos_booking_table x WHERE x.booking_id = b.id AND x.chosen ORDER BY x.position, x.pos_table_id) AS tables
     FROM pos_booking b WHERE b.id = $1 AND b.branch_id = $2 FOR UPDATE`, [id, branchId])).rows[0];
  if (!row) throw bookingNotFound();
  if (row.version !== expectedVersion) {
    throw new AppError(409, 'BOOKING_CHANGED', 'Someone else changed this booking; look at it again', { current: await readDetail(client, branchId, id) });
  }
  return row;
}

async function insertEvent(client: PoolClient, auth: AuthContext, bookingId: string, version: number, action: string, note: string | null): Promise<void> {
  await client.query('INSERT INTO pos_booking_event (id, branch_id, booking_id, event_no, action, note, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [randomUUID(), auth.branchId, bookingId, version, action, note, auth.userId]);
}

const letGo = (client: PoolClient, bookingId: string) => client.query('UPDATE pos_booking_table SET held = false WHERE booking_id = $1 AND held', [bookingId]);

/** B-6: gives free the tables that lapsed bookings still hold in the way; the person of this save is written in their history. */
async function releaseLapsed(client: PoolClient, auth: AuthContext, bookingId: string, tables: readonly string[], from: string, until: string): Promise<void> {
  const lapsed = (await client.query<{ id: string; version: number }>(
    `SELECT b.id, b.version FROM pos_booking b WHERE b.branch_id = $1 AND b.id <> $2 AND b.status = 'BOOKED' AND ${BOOKING_LAPSED(NOW)}
       AND EXISTS (SELECT 1 FROM pos_booking_table bt WHERE bt.booking_id = b.id AND bt.held AND bt.pos_table_id = ANY($3::uuid[])
                     AND bt.hold_from < $5::timestamptz AND bt.hold_until > $4::timestamptz)
     ORDER BY b.id FOR UPDATE`, [auth.branchId, bookingId, tables, from, until])).rows;
  for (const booking of lapsed) {
    await client.query(`UPDATE pos_booking SET released_at = ${NOW}, version = version + 1 WHERE id = $1`, [booking.id]);
    await letGo(client, booking.id);
    await insertEvent(client, auth, booking.id, booking.version + 1, 'RELEASED', null);
  }
}

/**
 * Makes `tables` the held tables of a BOOKED or SEATED booking whose header is already written: active tables only, lapsed
 * holders released, a taken table refused by name; the constraint pos_booking_table_no_double is what guarantees it. `keep`:
 * a table held already keeps the beginning of its hold (only the end follows the header).
 */
async function holdTables(client: PoolClient, auth: AuthContext, bookingId: string, tables: readonly string[], keep: boolean): Promise<void> {
  if (tables.length === 0) throw bookingTablesRequired();
  const active = (await client.query<{ id: string }>(
    'SELECT id FROM pos_table WHERE branch_id = $1 AND id = ANY($2::uuid[]) AND active ORDER BY id FOR SHARE', [auth.branchId, tables])).rows.map(row => row.id);
  const invalid = tables.filter(id => !active.includes(id));
  if (invalid.length > 0) throw tableInvalid(invalid);
  // B-7: seating moves the beginning to now; a booking holds from its start (from now, when that has passed).
  const span = (await client.query<{ hold_from: string; hold_until: string }>(
    `SELECT (CASE WHEN status = 'SEATED' THEN ${NOW} ELSE GREATEST(starts_at, ${NOW}) END)::text AS hold_from, ends_at::text AS hold_until
     FROM pos_booking WHERE id = $1`, [bookingId])).rows[0]!;
  await releaseLapsed(client, auth, bookingId, tables, span.hold_from, span.hold_until);
  const taken = (await client.query<{ id: string; name: string; starts_at: string; ends_at: string }>(
    `SELECT t.id, t.name, ${ts('b.starts_at')} AS starts_at, ${ts('b.ends_at')} AS ends_at
     FROM pos_booking_table bt JOIN pos_booking b ON b.id = bt.booking_id JOIN pos_table t ON t.id = bt.pos_table_id ${TABLE_HALL_JOIN}
     WHERE bt.pos_table_id = ANY($2::uuid[]) AND ${HOLD_IN_THE_WAY(NOW, '$3::timestamptz', '$4::timestamptz', '$1::uuid')}
     ORDER BY ${TABLE_ORDER}, b.starts_at`, [bookingId, tables, span.hold_from, span.hold_until])).rows;
  if (taken.length > 0) throw tableTaken(taken);
  await client.query('UPDATE pos_booking_table SET chosen = false, held = false WHERE booking_id = $1 AND (chosen OR held) AND NOT (pos_table_id = ANY($2::uuid[]))',
    [bookingId, tables]);
  await client.query(
    `INSERT INTO pos_booking_table AS bt (id, branch_id, booking_id, pos_table_id, position, chosen, held, hold_from, hold_until)
     SELECT gen_random_uuid(), $1, $2, n.id, n.ord, true, true, $4::timestamptz, $5::timestamptz FROM unnest($3::uuid[]) WITH ORDINALITY AS n(id, ord)
     ON CONFLICT (booking_id, pos_table_id) DO UPDATE SET position = EXCLUDED.position, chosen = true, held = true,
       hold_from = CASE WHEN $6::boolean AND bt.held THEN bt.hold_from ELSE EXCLUDED.hold_from END, hold_until = EXCLUDED.hold_until`,
    [auth.branchId, bookingId, tables, span.hold_from, span.hold_until, keep]);
}

/** B-11: bookings that start on the Karachi calendar days $3 to $4. */
const PERIOD = `b.starts_at >= ($3::date::timestamp AT TIME ZONE 'Asia/Karachi') AND b.starts_at < (($4::date + 1)::timestamp AT TIME ZONE 'Asia/Karachi')`;

/** Mahir 9.2 on PostgreSQL (docs/engineering/mahir-9.2-halls-bookings-contract.md 4, 5, 7); the guards of the tables repeat the rules. */
export class PgPosBookingRepository implements PosBookingRepository {
  constructor(private readonly pool: Pool) {}

  floor(auth: AuthContext) {
    return readFloor(readerFor(this.pool), auth.branchId);
  }

  freeTables(query: FreeTablesQuery, auth: AuthContext) {
    return readFreeTables(readerFor(this.pool), auth.branchId, query);
  }

  get(id: string, auth: AuthContext): Promise<BookingDetail> {
    return readDetail(readerFor(this.pool), auth.branchId, id);
  }

  async list(query: BookingListQuery, auth: AuthContext): Promise<Page<BookingRow>> {
    const ofCustomer = query.customer_id !== undefined;
    const [after, order] = ofCustomer ? ['<', 'DESC'] : ['>', 'ASC'];
    const { rows } = await readerFor(this.pool).query<BookingRow & { sort_text: string }>(
      `${BOOKING_WITH} SELECT * FROM (SELECT ${BOOKING_COLUMNS}, b.starts_at::text AS sort_text, b.starts_at AS sort_at FROM pos_booking b
         WHERE b.branch_id = $1 AND ${ofCustomer ? 'b.customer_id = $3::uuid AND $4::text IS NULL' : PERIOD}
           AND ($6::timestamptz IS NULL OR (b.starts_at, b.id) ${after} ($6::timestamptz, $7::uuid))) x
       WHERE $5::text[] IS NULL OR x.state = ANY($5::text[]) ORDER BY x.sort_at ${order}, x.id ${order} LIMIT $8`,
      [auth.branchId, null, query.customer_id ?? query.from, query.to ?? null, query.state ?? null, query.cursor?.[0] ?? null, query.cursor?.[1] ?? null, query.limit + 1]);
    return toPage(rows, query.limit, row => [row.sort_text, row.id], row => {
      const { sort_text: _text, sort_at: _at, ...booking } = row as typeof row & { sort_at: Date };
      void _text; void _at;
      return booking;
    });
  }

  async summary(period: BookingPeriod, auth: AuthContext): Promise<BookingSummary> {
    const missed = `x.state IN ('NO_SHOW', 'LAPSED', 'CANCELLED')`;
    return (await readerFor(this.pool).query<BookingSummary>(
      `${BOOKING_WITH} SELECT COALESCE(sum(x.guests) FILTER (WHERE NOT ${missed}), 0)::int AS guests, count(*) FILTER (WHERE NOT ${missed})::int AS bookings,
         ${ts(`min(x.starts_at) FILTER (WHERE x.state IN ('WAITING', 'BOOKED'))`)} AS next_at, count(*) FILTER (WHERE ${missed})::int AS missed
       FROM (SELECT b.guests, b.starts_at, ${BOOKING_STATE} AS state FROM pos_booking b WHERE b.branch_id = $1 AND ${PERIOD}) x`,
      [auth.branchId, null, period.from, period.to])).rows[0]!;
  }

  create(input: BookingCreateInput, retry: { key: string; hash: string }, auth: AuthContext): Promise<SavedBooking> {
    return this.write(auth, async client => {
      const stored = (await client.query<{ id: string; request_hash: string }>(
        'SELECT id, request_hash FROM pos_booking WHERE branch_id = $1 AND created_by = $2 AND request_key = $3', [auth.branchId, auth.userId, retry.key])).rows[0];
      if (stored) {
        assertSameRequest(stored.request_hash, retry.hash);
        return { value: await readDetail(client, auth.branchId, stored.id), replay: true };
      }
      const { now, starts } = await moments(client, input.date, input.time);
      checkStart(starts, now);
      const id = randomUUID();
      const status: BookingStatus = input.table_ids.length > 0 ? 'BOOKED' : 'WAITING';
      await client.query(
        `INSERT INTO pos_booking (id, branch_id, status, starts_at, stay_minutes, guests, guest_name, guest_phone, customer_id, kind, request, request_key,
           request_hash, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [id, auth.branchId, status, new Date(starts).toISOString(), input.stay_minutes, input.guests, input.guest_name, input.guest_phone,
          await phoneOwner(client, auth.branchId, input.guest_phone, null), input.kind, input.request ?? null, retry.key, retry.hash, auth.userId]);
      if (status === 'BOOKED') await holdTables(client, auth, id, input.table_ids, false);
      await insertEvent(client, auth, id, 1, 'CREATED', null);
      return { value: await readDetail(client, auth.branchId, id), replay: false };
    });
  }

  change(id: string, input: BookingPatchInput, auth: AuthContext): Promise<BookingDetail> {
    return this.write(auth, async client => {
      const old = await lockBooking(client, auth.branchId, id, input.expected_version);
      const [date, time] = [input.date ?? old.date, input.time ?? old.time];
      const moved = date !== old.date || time !== old.time;
      const starts = moved ? (await moments(client, date, time)).starts : old.starts;
      const next = {
        stay_minutes: input.stay_minutes ?? old.stay_minutes, guests: input.guests ?? old.guests, guest_name: input.guest_name ?? old.guest_name,
        guest_phone: input.guest_phone ?? old.guest_phone, kind: input.kind ?? old.kind, request: input.request === undefined ? old.request : input.request,
      };
      const details = moved || (Object.keys(next) as (keyof typeof next)[]).some(field => next[field] !== old[field]);
      const tables = input.table_ids && input.table_ids.join() !== old.tables.join() ? input.table_ids : undefined;
      if (!details && !tables) return readDetail(client, auth.branchId, id);
      const status = statusAfterPatch(old, { details, starts, tables }, old.now);
      const customerId = next.guest_phone === old.guest_phone ? old.customer_id : await phoneOwner(client, auth.branchId, next.guest_phone, null);
      await client.query(
        `UPDATE pos_booking SET status = $2, starts_at = COALESCE($3::timestamptz, starts_at), stay_minutes = $4, guests = $5, guest_name = $6, guest_phone = $7,
           customer_id = $8, kind = $9, request = $10, released_at = NULL, version = version + 1 WHERE id = $1`,
        [id, status, moved ? new Date(starts).toISOString() : null, next.stay_minutes, next.guests, next.guest_name, next.guest_phone, customerId, next.kind, next.request]);
      if (status === 'WAITING') await this.takeTablesOff(client, id);
      else await holdTables(client, auth, id, tables ?? old.tables, status === old.status && !moved);
      await insertEvent(client, auth, id, old.version + 1, status === old.status ? 'CHANGED' : status, null);
      return readDetail(client, auth.branchId, id);
    });
  }

  step(id: string, input: BookingStepInput, auth: AuthContext): Promise<BookingDetail> {
    return this.write(auth, async client => {
      const old = await lockBooking(client, auth.branchId, id, input.expected_version);
      checkStep(old, input, old.now);
      await client.query('UPDATE pos_booking SET status = $2, released_at = NULL, version = version + 1 WHERE id = $1', [id, input.status]);
      if (input.status === 'BOOKED' || input.status === 'SEATED') {
        const tables = input.table_ids ?? old.tables;
        await holdTables(client, auth, id, tables, false);
        if (input.status === 'SEATED' && !input.allow_busy) {
          const busy = await readBusyTables(client, auth.branchId, tables);
          if (busy.length > 0) throw tableBusy(busy);
        }
      } else if (input.status === 'WAITING') await this.takeTablesOff(client, id);
      else await letGo(client, id);
      await insertEvent(client, auth, id, old.version + 1, input.status, input.note ?? null);
      return readDetail(client, auth.branchId, id);
    });
  }

  private takeTablesOff(client: PoolClient, id: string) {
    return client.query('UPDATE pos_booking_table SET chosen = false, held = false WHERE booking_id = $1 AND (chosen OR held)', [id]);
  }

  /** One booking write: the branch's booking lock first (clean answers, no deadlocks), then `work`. */
  private async write<T>(auth: AuthContext, work: (client: PoolClient) => Promise<T>): Promise<T> {
    try {
      return await withRetriedTransaction(this.pool, async client => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`pos_booking:${auth.branchId}`]);
        return work(client);
      });
    } catch (error) {
      if (fieldOf(error, 'code') === EXCLUSION_VIOLATION && fieldOf(error, 'constraint') === 'pos_booking_table_no_double') throw tableTaken([]);
      if (fieldOf(error, 'constraint') === 'pos_booking_table_period') throw bookingOver();
      throw mapRaisedPrefix(error, RAISED);
    }
  }
}
