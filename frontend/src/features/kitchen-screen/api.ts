import { apiClient } from '../../lib/api-client';
import type { KdsBoard, KdsTicket } from './types';

/**
 * Department screen API (pos-2-contract 6.11). A STATION login may call only
 * these routes plus /api/auth/* and the stream (4.4); nothing else is called
 * from the kitchen screen.
 */
export const KDS_PATHS = {
  board: '/api/kds/board',
  ticket: (id: string) => `/api/kds/tickets/${encodeURIComponent(id)}`,
  ready: (id: string) => `/api/kds/tickets/${encodeURIComponent(id)}/ready`,
  recall: (id: string) => `/api/kds/tickets/${encodeURIComponent(id)}/recall`,
} as const;

/** `department_id` absent: a STATION's own department, or all departments for other callers. */
export function getKdsBoard(departmentId?: string | null): Promise<KdsBoard> {
  const query = departmentId ? `?department_id=${encodeURIComponent(departmentId)}` : '';
  return apiClient.get<KdsBoard>(`${KDS_PATHS.board}${query}`);
}

/** Always with `lines` (used after a live event with `lines_omitted`). */
export function getKdsTicket(id: string): Promise<KdsTicket> {
  return apiClient.get<KdsTicket>(KDS_PATHS.ticket(id));
}

/** `lineIds` absent = every NEW line of the ticket. A double tap answers 200 with the current card. */
export function markTicketReady(id: string, lineIds?: readonly string[]): Promise<KdsTicket> {
  return apiClient.post<KdsTicket>(KDS_PATHS.ready(id), lineIds ? { line_ids: [...lineIds] } : {});
}

/** Take back: `lineIds` absent = every READY line. Allowed until the order is Done. */
export function recallTicket(id: string, lineIds?: readonly string[]): Promise<KdsTicket> {
  return apiClient.post<KdsTicket>(KDS_PATHS.recall(id), lineIds ? { line_ids: [...lineIds] } : {});
}
