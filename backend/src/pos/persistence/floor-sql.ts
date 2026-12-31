import type { PoolClient } from 'pg';
import {
  HELD_BEFORE_MINUTES, LAPSE_MINUTES, type Floor, type FloorTable, type FreeTable,
} from '../domain/booking-schemas.js';
import { ts } from './sql-time.js';

/**
 * Mahir 9.2 (docs/engineering/mahir-9.2-halls-bookings-contract.md 3, 4): the read SQL of the floor, the free tables and the
 * computed state of a booking. Nothing computed is stored. Every statement starts with BOOKING_WITH: $1 = the caller's
 * branch, $2 = the moment it is worked out for (null = now; a fixed one only in tests of the exact limits).
 */
type Db = Pick<PoolClient, 'query'>;

/**
 * The one order of every list of tables: hall by hall (the hall's order, then its name), tables without a hall last, then the
 * table's order, name and id. `t` = the table, `h` = its hall (TABLE_HALL_JOIN). No part is ever null, so the same columns are
 * the keyset of the setup list. Without halls it is the table's order, name and id alone.
 */
export const TABLE_HALL_JOIN = 'LEFT JOIN pos_hall h ON h.id = t.hall_id';
export const TABLE_NO_HALL_ORDER = 10_000; // above every sort_order (0 … 9999)
export const TABLE_HALL_KEYS = [`COALESCE(h.sort_order, ${TABLE_NO_HALL_ORDER})`, `COALESCE(lower(h.name), '')`] as const;
export const TABLE_ORDER = `${TABLE_HALL_KEYS.join(', ')}, t.sort_order, lower(t.name), t.id`;

/** B-6: the booking `b` has lapsed at `at`. */
export const BOOKING_LAPSED = (at: string) => `(b.status IN ('WAITING', 'BOOKED') AND ${at} >= b.starts_at + interval '${LAPSE_MINUTES} minutes')`;
const T = '(SELECT t FROM clock)';
const HELD_LIMIT = `${T} + interval '${HELD_BEFORE_MINUTES} minutes'`;

/**
 * `running`: the dine-in orders of the OPEN business day on a table that are not cancelled and either not Done in the kitchen
 * or not paid (a Due order counts as settled with the guest: UI Counter 7; the rule of the Dine-in list, frontend card-parts.tsx `stillOpen`).
 */
export const BOOKING_WITH = `WITH clock AS MATERIALIZED (SELECT COALESCE($2::timestamptz, clock_timestamp()) AS t),
running AS MATERIALIZED (
  SELECT o.id, o.pos_table_id, o.order_number, o.covers, o.created_at
  FROM pos_order o JOIN pos_business_day d ON d.id = o.business_day_id AND d.status = 'OPEN'
  WHERE o.branch_id = $1 AND o.order_type = 'DINE_IN' AND o.pos_table_id IS NOT NULL AND (o.kitchen_status <> 'DONE' OR (o.paid_at IS NULL AND NOT pos_order_is_due(o.id)))
    AND NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = o.id AND c.scope = 'ORDER'))`;

/** B-6, B-9: LAPSED, or DONE after the planned end when no order runs on its tables. */
export const BOOKING_STATE = `CASE WHEN ${BOOKING_LAPSED(T)} THEN 'LAPSED'
  WHEN b.status = 'SEATED' AND ${T} >= b.ends_at AND NOT EXISTS (SELECT 1 FROM pos_booking_table sb
    WHERE sb.booking_id = b.id AND sb.chosen AND sb.pos_table_id IN (SELECT r.pos_table_id FROM running r)) THEN 'DONE'
  ELSE b.status END`;

/** The columns of a BookingRow of `b`. */
export const BOOKING_COLUMNS = `b.id, ${BOOKING_STATE} AS state, b.status, ${ts('b.starts_at')} AS starts_at, ${ts('b.ends_at')} AS ends_at,
  b.stay_minutes::int AS stay_minutes, b.guests::int AS guests, b.guest_name, b.guest_phone, b.customer_id, b.kind, b.request,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('id', bt.id, 'name', bt.name, 'seats', bt.seats) ORDER BY x.position, bt.id)
            FROM pos_booking_table x JOIN pos_table bt ON bt.id = x.pos_table_id WHERE x.booking_id = b.id AND x.chosen), '[]'::jsonb) AS tables,
  b.version, ${ts('b.created_at')} AS created_at`;

/** The Karachi calendar day of a moment (B-11). */
const dayOf = (expression: string) => `(${expression} AT TIME ZONE 'Asia/Karachi')::date`;

interface FloorDb extends Omit<FloorTable, 'order'> { order_id: string | null; order_number: string | null; order_guests: number | null; order_since: string | null }

/** Section 3: one state per active table, the first that fits: ORDER, SEATED, HELD, FREE. */
export async function readFloor(db: Db, branchId: string, at: string | null = null): Promise<Floor> {
  const row = (await db.query<{ server_time: string; upcoming: number; halls: Floor['halls']; tables: FloorDb[] }>({
    name: 'mahir92-floor',
    text: `${BOOKING_WITH},
near AS MATERIALIZED (
  SELECT ${BOOKING_COLUMNS}, b.starts_at AS start_time, b.seated_at FROM pos_booking b
  WHERE b.branch_id = $1 AND ((b.status = 'BOOKED' AND NOT ${BOOKING_LAPSED(T)}
        AND (${dayOf('b.starts_at')} = ${dayOf(T)} OR b.starts_at <= ${HELD_LIMIT}))
     OR (b.status = 'SEATED' AND (b.ends_at > ${T} OR EXISTS (SELECT 1 FROM pos_booking_table sb JOIN running r ON r.pos_table_id = sb.pos_table_id
        WHERE sb.booking_id = b.id AND sb.chosen))))),
orders AS (
  SELECT DISTINCT ON (r.pos_table_id) r.pos_table_id, r.id, r.order_number::text AS order_number, r.created_at,
         (sum(r.covers) OVER (PARTITION BY r.pos_table_id))::int AS guests
  FROM running r ORDER BY r.pos_table_id, r.created_at, r.id),
floor AS (
  SELECT t.id, t.name, t.hall_id, t.seats::int AS seats, t.sort_order,
         CASE WHEN o.id IS NOT NULL THEN 'ORDER' WHEN s.id IS NOT NULL THEN 'SEATED' WHEN n.start_time <= ${HELD_LIMIT} THEN 'HELD' ELSE 'FREE' END AS state,
         o.id AS order_id, o.order_number, o.guests AS order_guests, ${ts('o.created_at')} AS order_since,
         CASE WHEN o.id IS NOT NULL THEN n.row WHEN s.id IS NOT NULL THEN s.row WHEN n.start_time <= ${HELD_LIMIT} THEN n.row END AS booking
  FROM pos_table t
  LEFT JOIN orders o ON o.pos_table_id = t.id
  LEFT JOIN LATERAL (SELECT nb.id, to_jsonb(nb) - 'start_time' - 'seated_at' AS row FROM pos_booking_table bt JOIN near nb ON nb.id = bt.booking_id
                     WHERE bt.pos_table_id = t.id AND bt.held AND nb.status = 'SEATED' ORDER BY nb.seated_at DESC, nb.id LIMIT 1) s ON true
  LEFT JOIN LATERAL (SELECT nb.id, nb.start_time, to_jsonb(nb) - 'start_time' - 'seated_at' AS row FROM pos_booking_table bt JOIN near nb ON nb.id = bt.booking_id
                     WHERE bt.pos_table_id = t.id AND bt.held AND nb.status = 'BOOKED' ORDER BY nb.start_time, nb.id LIMIT 1) n ON true
  WHERE t.branch_id = $1 AND t.active)
SELECT ${ts(T)} AS server_time,
  (SELECT count(*)::int FROM pos_booking b WHERE b.branch_id = $1 AND b.status IN ('WAITING', 'BOOKED') AND NOT ${BOOKING_LAPSED(T)}
     AND b.starts_at >= ${dayOf(T)}::timestamp AT TIME ZONE 'Asia/Karachi' AND b.starts_at < (${dayOf(T)} + 1)::timestamp AT TIME ZONE 'Asia/Karachi') AS upcoming,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('id', h.id, 'name', h.name) ORDER BY h.sort_order, lower(h.name), h.id)
            FROM pos_hall h WHERE h.branch_id = $1 AND h.active), '[]'::jsonb) AS halls,
  COALESCE((SELECT jsonb_agg(to_jsonb(t) - 'sort_order' ORDER BY ${TABLE_ORDER}) FROM floor t ${TABLE_HALL_JOIN}), '[]'::jsonb) AS tables`,
    values: [branchId, at],
  })).rows[0]!;
  const tables = row.tables.map(({ order_id, order_number, order_guests, order_since, ...table }): FloorTable => ({
    ...table, order: order_id === null ? null : { id: order_id, order_number: Number(order_number), guests: order_guests, since: order_since! },
  }));
  const of = (state: FloorTable['state']) => tables.filter(table => table.state === state).length;
  return {
    server_time: row.server_time, counts: { free: of('FREE'), tables: tables.length, order: of('ORDER'), held: of('HELD'), upcoming: row.upcoming },
    halls: row.halls, tables,
  };
}

/**
 * The holds of `bt` / `b` in the way of a booking from `from` until `until` (SQL texts): another booking's, not lapsed. One
 * rule for the picker and for the save.
 */
export const HOLD_IN_THE_WAY = (at: string, from: string, until: string, self: string) =>
  `bt.held AND bt.hold_from < ${until} AND bt.hold_until > ${from} AND b.id IS DISTINCT FROM ${self} AND NOT ${BOOKING_LAPSED(at)}`;

/** Section 7: FREE, BOOKED (cannot be chosen) or BUSY (an order is running and the start is within 60 minutes: warned). */
export async function readFreeTables(db: Db, branchId: string, asked: { date: string; time: string; stay_minutes: number; booking_id?: string | undefined },
  at: string | null = null): Promise<{ tables: FreeTable[] }> {
  const { rows } = await db.query<FreeTable>({
    name: 'mahir92-free-tables',
    text: `${BOOKING_WITH},
wanted AS MATERIALIZED (SELECT s.start_time, s.start_time + $5::int * interval '1 minute' AS end_time
  FROM (SELECT ($3::date + $4::time) AT TIME ZONE 'Asia/Karachi' AS start_time) s),
span AS MATERIALIZED (SELECT start_time, end_time, CASE WHEN start_time < ${T} AND ${T} < end_time THEN ${T} ELSE start_time END AS from_time FROM wanted)
SELECT t.id, t.name, t.hall_id, h.name AS hall_name, t.seats::int AS seats,
  CASE WHEN hold.starts_at IS NOT NULL THEN 'BOOKED'
       WHEN span.start_time <= ${HELD_LIMIT} AND t.id IN (SELECT r.pos_table_id FROM running r)
        AND NOT EXISTS (SELECT 1 FROM pos_booking_table own JOIN pos_booking ob ON ob.id = own.booking_id
                        WHERE own.booking_id = $6::uuid AND own.pos_table_id = t.id AND own.held AND ob.status = 'SEATED') THEN 'BUSY'
       ELSE 'FREE' END AS state,
  CASE WHEN hold.starts_at IS NOT NULL THEN jsonb_build_object('starts_at', hold.starts_at, 'ends_at', hold.ends_at) END AS booking
FROM pos_table t CROSS JOIN span ${TABLE_HALL_JOIN}
LEFT JOIN LATERAL (SELECT ${ts('b.starts_at')} AS starts_at, ${ts('b.ends_at')} AS ends_at FROM pos_booking_table bt JOIN pos_booking b ON b.id = bt.booking_id
  WHERE bt.pos_table_id = t.id AND ${HOLD_IN_THE_WAY(T, 'span.from_time', 'span.end_time', '$6::uuid')} ORDER BY b.starts_at LIMIT 1) hold ON true
WHERE t.branch_id = $1 AND t.active ORDER BY ${TABLE_ORDER}`,
    values: [branchId, at, asked.date, asked.time, asked.stay_minutes, asked.booking_id ?? null],
  });
  return { tables: rows };
}

/** Of these tables, those with a running order (B-7). */
export async function readBusyTables(db: Db, branchId: string, tableIds: readonly string[]): Promise<{ id: string; name: string }[]> {
  return (await db.query<{ id: string; name: string }>(
    `${BOOKING_WITH} SELECT t.id, t.name FROM pos_table t ${TABLE_HALL_JOIN} WHERE t.id = ANY($3::uuid[]) AND t.id IN (SELECT r.pos_table_id FROM running r)
     ORDER BY ${TABLE_ORDER}`, [branchId, null, tableIds])).rows;
}
