import { apiClient, downloadCsv } from '../../../lib/api-client';
import { queryString } from '../../../lib/paging';

/** Mahir 9.3 (docs/engineering/mahir-9.3-rider-hub-contract.md 3): the rider hub's own reads, `pos.rider.view`. */
export interface RiderPerformance {
  rider_id: string; name: string; active: boolean; settled: number; on_time: number; late: number;
  on_time_percent: string | null; returned: number; avg_round_trip_minutes: number | null;
}
export interface RiderPerformanceReport { from: string; to: string; riders: RiderPerformance[] }
export interface RiderReturned {
  handover_id: string; order_id: string; order_number: number; rider_id: string; rider_name: string; area_name: string;
  handed_at: string; cancelled_at: string; reason: string; cancelled_by_name: string;
}
export interface RiderReturnedReport { from: string; to: string; items: RiderReturned[]; truncated: boolean }

/** The server's limit of a period, in business days. */
export const RIDER_HUB_MAX_DAYS = 92;
type Days = { from: string; to: string };
const BASE = '/api/pos/rider-hub';

export const getRiderPerformance = (days: Days) => apiClient.get<RiderPerformanceReport>(`${BASE}/performance${queryString({ ...days })}`);
export const downloadRiderPerformance = (days: Days) => downloadCsv(`${BASE}/performance.csv${queryString({ ...days })}`, 'rider-performance.csv');
export const getRiderReturned = (days: Days) => apiClient.get<RiderReturnedReport>(`${BASE}/returned${queryString({ ...days })}`);
