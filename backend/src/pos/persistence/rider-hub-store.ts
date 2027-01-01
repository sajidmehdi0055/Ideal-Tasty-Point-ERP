import type { PoolClient } from 'pg';
import {
  performanceRows, RIDER_RETURNED_MAX, type RiderCounts, type RiderHubQuery, type RiderPerformanceReport, type RiderReturned, type RiderReturnedReport,
} from '../domain/rider-hub.js';
import { ts } from './sql-time.js';

/**
 * Mahir parity 9.3 (docs/engineering/mahir-9.3-rider-hub-contract.md): the rider hub's reads, from the existing
 * hand-overs. The period is the hand-over's business day (R-8); the branch is the caller's ($1), never the request's.
 */
type Db = Pick<PoolClient, 'query'>;

const IN_PERIOD = `FROM pos_rider_handover h
  JOIN pos_business_day d ON d.id = h.business_day_id
  JOIN pos_rider_slip sl ON sl.id = h.slip_id
  JOIN pos_rider r ON r.id = h.rider_id`;
const WHERE_PERIOD = `h.branch_id = $1 AND d.branch_id = $1 AND d.business_date BETWEEN $2::date AND $3::date`;

export async function readRiderPerformance(db: Db, branchId: string, { from, to }: RiderHubQuery): Promise<RiderPerformanceReport> {
  const rows = (await db.query<RiderCounts>({
    name: 'uic8-performance',
    text: `SELECT h.rider_id, r.name, r.active, (count(*) FILTER (WHERE h.status = 'SETTLED'))::int AS settled,
                  (count(*) FILTER (WHERE h.status = 'SETTLED' AND COALESCE(h.returned_at, h.settled_at) <= h.due_at))::int AS on_time,
                  (count(*) FILTER (WHERE h.status = 'CANCELLED'))::int AS returned,
                  round(avg(extract(epoch FROM COALESCE(h.returned_at, h.settled_at) - sl.handed_at)) FILTER (WHERE h.status = 'SETTLED') / 60)::int AS avg_round_trip_minutes
           ${IN_PERIOD}
           WHERE ${WHERE_PERIOD} AND h.status IN ('SETTLED', 'CANCELLED')
           GROUP BY h.rider_id, r.name, r.active`,
    values: [branchId, from, to],
  })).rows;
  return { from, to, riders: performanceRows(rows) };
}

export async function readRiderReturned(db: Db, branchId: string, { from, to }: RiderHubQuery): Promise<RiderReturnedReport> {
  const rows = (await db.query<RiderReturned>({
    name: 'mahir93-returned',
    text: `SELECT h.id AS handover_id, h.order_id, o.order_number::int AS order_number, h.rider_id, r.name AS rider_name, a.name AS area_name,
                  ${ts('sl.handed_at')} AS handed_at, ${ts('h.closed_at')} AS cancelled_at, c.reason, u.display_name AS cancelled_by_name
           ${IN_PERIOD}
           JOIN pos_order o ON o.id = h.order_id
           JOIN pos_delivery_area a ON a.id = h.delivery_area_id
           JOIN pos_cancellation c ON c.id = h.cancellation_id
           JOIN app_user u ON u.id = c.requested_by
           WHERE ${WHERE_PERIOD} AND h.status = 'CANCELLED'
           ORDER BY h.closed_at DESC, h.id DESC LIMIT $4`,
    values: [branchId, from, to, RIDER_RETURNED_MAX + 1],
  })).rows;
  return { from, to, items: rows.slice(0, RIDER_RETURNED_MAX), truncated: rows.length > RIDER_RETURNED_MAX };
}
