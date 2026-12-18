import type { PoolClient } from 'pg';
import { AppError } from '../../errors.js';
import type { Dispatcher, DispatcherOrder, DispatcherRider } from '../domain/rider-types.js';
import { listRiderRows } from './rider-sql.js';
import { ts } from './sql-time.js';

type Db = Pick<PoolClient, 'query'>;

/**
 * Mahir parity 2.8, the Dispatcher read (docs/engineering/mahir-2-order-lists-contract.md, slice 2.8): every time
 * comes from the existing records (order placed / kitchen ready on pos_order, rider out on the rider slip, due_at and
 * Delivered on the hand-over, rider back = the receipt's settled_at); what a rider owes is the existing outstanding
 * (listRiderRows, POS-4 5.3: never stored). Branch from the caller's session ($1), never from the request. Read only.
 */
interface Row extends Omit<DispatcherOrder, 'late' | 'late_minutes' | 'round_trip_minutes' | 'delivery_minutes' | 'order_number'> {
  rider_id: string; order_number: string; day_handover: boolean;
  late_seconds: number | null; round_trip_seconds: number | null; delivery_seconds: number | null;
}

const minutes = (seconds: number | null): number | null => (seconds === null ? null : Math.max(0, Math.floor(seconds / 60)));
const average = (values: number[]): number | null => (values.length === 0 ? null : Math.round(values.reduce((a, b) => a + b, 0) / values.length / 60));

export async function readDispatcher(db: Db, branchId: string, dayId: string | undefined): Promise<Dispatcher> {
  const day = (await db.query<{ id: string; business_date: string; open: boolean }>({
    name: 'mahir28-dispatcher-day',
    text: `SELECT id, to_char(business_date, 'YYYY-MM-DD') AS business_date, status = 'OPEN' AS open FROM pos_business_day
           WHERE branch_id = $1 AND ($2::uuid IS NULL OR id = $2) ORDER BY (status = 'OPEN') DESC, opened_at DESC, id DESC LIMIT 1`,
    values: [branchId, dayId ?? null],
  })).rows[0];
  const now = (await db.query<{ t: string }>({ name: 'pos4-server-time', text: `SELECT ${ts('clock_timestamp()')} AS t` })).rows[0]!.t;
  if (!day) {
    if (dayId !== undefined) throw new AppError(404, 'POS_BUSINESS_DAY_NOT_FOUND', 'Business day not found');
    return { business_day_id: null, business_date: null, day_open: false, riders: [], avg_delivery_minutes: null, delivered_count: 0,
      riders_out: 0, riders_back: 0, server_time: now };
  }
  const rows = (await db.query<Row>({
    name: 'mahir28-dispatcher-handovers',
    text: `SELECT h.id AS handover_id, h.slip_id, sl.slip_number::int AS slip_number, h.rider_id, h.order_id, o.order_number::text AS order_number,
                  o.token_no, o.order_type, o.customer_name, o.customer_phone, o.delivery_address,
                  jsonb_build_object('id', a.id, 'name', a.name, 'name_ur', a.name_ur) AS area,
                  ${ts('o.created_at')} AS placed_at, ${ts('o.ready_at')} AS ready_at, ${ts('sl.handed_at')} AS handed_at,
                  ${ts('h.delivered_at')} AS delivered_at, dvu.display_name AS delivered_by_name, ${ts('h.due_at')} AS due_at,
                  ${ts('h.settled_at')} AS back_at, ${ts('h.closed_at')} AS closed_at, h.status,
                  CASE h.status WHEN 'OUT' THEN extract(epoch FROM n.now - h.due_at)::float8
                                WHEN 'SETTLED' THEN extract(epoch FROM h.settled_at - h.due_at)::float8 END AS late_seconds,
                  CASE WHEN h.status = 'SETTLED' THEN extract(epoch FROM h.settled_at - sl.handed_at)::float8 END AS round_trip_seconds,
                  extract(epoch FROM h.delivered_at - sl.handed_at)::float8 AS delivery_seconds,
                  h.paid_before,
                  (CASE WHEN h.paid_before THEN COALESCE(b.total, 0) ELSE h.amount_due END)::numeric(14,2)::text AS amount,
                  (CASE WHEN h.status = 'OUT' AND NOT h.paid_before THEN h.amount_due ELSE 0 END)::numeric(14,2)::text AS to_collect,
                  COALESCE((SELECT sum(p.amount) FROM pos_payment p WHERE p.bill_id = b.id AND p.method_kind = 'CREDIT'), 0)::numeric(14,2)::text
                    AS credit_amount,
                  h.business_day_id <> $2 AS carried, h.business_day_id = $2 AS day_handover
           FROM pos_rider_handover h
           CROSS JOIN (SELECT clock_timestamp() AS now) n
           JOIN pos_rider_slip sl ON sl.id = h.slip_id
           JOIN pos_order o ON o.id = h.order_id
           JOIN pos_delivery_area a ON a.id = h.delivery_area_id
           LEFT JOIN pos_bill b ON b.order_id = h.order_id
           LEFT JOIN app_user dvu ON dvu.id = h.delivered_by
           WHERE h.branch_id = $1 AND (h.business_day_id = $2 OR ($3::boolean AND h.status = 'OUT'))
           ORDER BY sl.handed_at, o.order_number, h.id`,
    values: [branchId, day.id, day.open],
  })).rows;
  const riderIds = new Set(rows.map(row => row.rider_id));
  const riderRows = (await listRiderRows(db, branchId, 'ALL')).filter(rider => riderIds.has(rider.id));
  const riders: DispatcherRider[] = riderRows.map(rider => {
    const mine = rows.filter(row => row.rider_id === rider.id);
    const orders: DispatcherOrder[] = mine.map(({ rider_id: _r, day_handover: _d, late_seconds, round_trip_seconds, delivery_seconds, order_number, ...row }) => {
      void _r; void _d;
      return {
        ...row, order_number: Number(order_number), late: late_seconds !== null && late_seconds > 0,
        late_minutes: minutes(late_seconds), round_trip_minutes: minutes(round_trip_seconds), delivery_minutes: minutes(delivery_seconds),
      };
    });
    const out = orders.filter(order => order.status === 'OUT');
    const ofDay = mine.filter(row => row.day_handover);
    return {
      rider: { id: rider.id, name: rider.name, phone: rider.phone, active: rider.active },
      state: out.some(order => order.late) ? 'LATE' : out.length > 0 ? 'OUT' : 'BACK',
      trips: new Set(ofDay.map(row => row.slip_id)).size,
      avg_round_trip_minutes: average(ofDay.flatMap(row => (row.round_trip_seconds === null ? [] : [row.round_trip_seconds]))),
      orders_due: rider.orders_due, change_out: rider.change_out, outstanding: rider.outstanding, orders,
    };
  });
  const rank = { LATE: 0, OUT: 1, BACK: 2 } as const;
  riders.sort((a, b) => rank[a.state] - rank[b.state] || a.rider.name.toLowerCase().localeCompare(b.rider.name.toLowerCase()) ||
    (a.rider.id < b.rider.id ? -1 : 1));
  const delivered = rows.filter(row => row.day_handover && row.delivery_seconds !== null).map(row => row.delivery_seconds!);
  return {
    business_day_id: day.id, business_date: day.business_date, day_open: day.open, riders,
    avg_delivery_minutes: average(delivered), delivered_count: delivered.length,
    riders_out: riders.filter(r => r.state !== 'BACK').length, riders_back: riders.filter(r => r.state === 'BACK').length, server_time: now,
  };
}
