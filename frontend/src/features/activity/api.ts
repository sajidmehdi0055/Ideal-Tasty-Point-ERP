import { ApiError, apiClient, codeSuffix, downloadCsv } from '../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../lib/paging';
import type { ActivityCounts, ActivityFilters, ActivityPerson, ActivityRow, OrderTrail } from './types';

/** Mahir 11.1 (docs/engineering/mahir-11.1-activity-contract.md 7, 8): read only. */
export const ACTIVITY_PAGE_SIZE = 50;

export const listActivity = (filters: ActivityFilters, cursor: string | null): Promise<PageResult<ActivityRow>> =>
  getPage<ActivityRow>(`/api/activity${queryString({ ...filters, limit: ACTIVITY_PAGE_SIZE, cursor })}`);
export const readCounts = ({ from, to, kind, person }: Omit<ActivityFilters, 'section' | 'search'>) =>
  apiClient.get<ActivityCounts>(`/api/activity/counts${queryString({ from, to, kind, person })}`);
export const listPeople = () => apiClient.get<ActivityPerson[]>('/api/activity/people');
export const downloadActivity = (filters: ActivityFilters) => downloadCsv(`/api/activity/export.csv${queryString({ ...filters })}`, 'activity.csv');
export const readOrderTrail = (number: string) => apiClient.get<OrderTrail>(`/api/activity/order-trail${queryString({ number })}`);

export function describeActivityError(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Kuch ghalat ho gaya, dobara koshish karein.';
  if (error.code === 'NETWORK_ERROR') return error.message;
  if (error.status === 401) return 'Login khatam ho gaya, dobara login karein.';
  if (error.status === 403) return 'Aap ko yeh dekhne ki ijazat nahi.';
  if (error.code === 'ACTIVITY_EXPORT_TOO_LARGE') return 'Aik file mein 5,000 se zyada kaam nahi aate: din kam karein ya filter lagayein.';
  if (error.code === 'POS_ORDER_NOT_FOUND') return 'Is number ka koi order ya bill nahi mila.';
  // The server's own words: "Naam se talash 7 din tak".
  if (error.code === 'VALIDATION_ERROR' && error.message.startsWith('Naam se talash')) return `${error.message}: din kam karein, ya number se talash karein.`;
  return `Yeh nahi aa saka, dobara koshish karein. ${codeSuffix(error)}`;
}
