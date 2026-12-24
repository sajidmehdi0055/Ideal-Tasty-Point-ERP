import type { z } from 'zod';
import { csvFile, num, text } from '../../platform/text/csv.js';
import { perDay, range } from './sales-report.js';

/**
 * Mahir parity 9.3 (docs/engineering/mahir-9.3-rider-hub-contract.md 2, 3): the rider hub's two reads. Periods are
 * business days, both ends included. No amount and no customer name, phone or address (R-1, AC-5).
 */
export const RIDER_HUB_MAX_DAYS = 92;
/** `returned` answers at most this many hand-overs, newest first. */
export const RIDER_RETURNED_MAX = 500;

export const riderHubQuerySchema = range({}, RIDER_HUB_MAX_DAYS);
export type RiderHubQuery = z.infer<typeof riderHubQuerySchema>;

/** The hand-overs of one rider: settled = on_time + late (R-3, R-4), returned = CANCELLED (R-6). */
export interface RiderCounts {
  rider_id: string; name: string; active: boolean; settled: number; on_time: number; returned: number;
  /** R-5: whole minutes, rounded to the nearest as on the Dispatcher; null when none is settled. */
  avg_round_trip_minutes: number | null;
}
export interface RiderPerformance extends RiderCounts {
  late: number;
  /** On time of the settled ones, one decimal ("86.3"); null when none is settled. */
  on_time_percent: string | null;
}
export interface RiderPerformanceReport { from: string; to: string; riders: RiderPerformance[] }

export interface RiderReturned {
  handover_id: string; order_id: string; order_number: number; rider_id: string; rider_name: string; area_name: string;
  handed_at: string; cancelled_at: string; reason: string; cancelled_by_name: string;
}
export interface RiderReturnedReport { from: string; to: string; items: RiderReturned[]; truncated: boolean }

/** R-4 and the order of the list: best % first (none settled last), then the name. */
export function performanceRows(counts: readonly RiderCounts[]): RiderPerformance[] {
  const rows = counts.map(({ settled, on_time, returned, avg_round_trip_minutes, ...rider }) => ({
    // perDay: a ratio to one decimal, null for a zero divisor.
    ...rider, settled, on_time, late: settled - on_time, on_time_percent: perDay(on_time * 100, settled), returned, avg_round_trip_minutes,
  }));
  const rank = (row: RiderPerformance) => (row.on_time_percent === null ? -1 : Number(row.on_time_percent));
  return rows.sort((a, b) => rank(b) - rank(a) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || (a.rider_id < b.rider_id ? -1 : 1));
}

export const PERFORMANCE_COLUMNS = ['rider', 'active', 'settled', 'on_time', 'late', 'on_time_percent', 'returned', 'avg_round_trip_minutes'] as const;
export function performanceCsv(report: RiderPerformanceReport): string {
  return csvFile(PERFORMANCE_COLUMNS, report.riders.map(x => [
    text(x.name), text(x.active ? 'yes' : 'no'), num(x.settled), num(x.on_time), num(x.late), num(x.on_time_percent), num(x.returned),
    num(x.avg_round_trip_minutes),
  ]));
}
