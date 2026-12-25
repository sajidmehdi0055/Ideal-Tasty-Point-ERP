import { apiClient } from '../../lib/api-client';
import type { KdsBoard, KdsTicket, Spare } from './types';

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
  // POS-5 (pos-5-contract 6.8, 6.13): "Seen" and "Use spare" (both in STATION_ALLOWED_ROUTES).
  ackCancel: (id: string) => `/api/kds/tickets/${encodeURIComponent(id)}/ack-cancel`,
  spareUse: (id: string) => `/api/kds/spares/${encodeURIComponent(id)}/use`,
  // Mahir 4.5 (issuance contract 4.4): "Mera stock", read-only, in STATION_ALLOWED_ROUTES.
  stationStock: '/api/inventory/station-stock',
} as const;

/** Mahir 4.5 (issuance contract 4.4): today's stock of the station's own location; never a price or another location. */
export interface StationStockRow {
  item_id: string;
  item_name: string;
  item_name_ur: string | null;
  base_uom: string;
  category_name: string | null;
  received_today: string;
  used_today: string;
  now: string;
}

export interface StationStock {
  department_name: string;
  /** null: the department has no stock location linked (rows are then empty). */
  location_name: string | null;
  day: string;
  categories_set: boolean;
  rows: StationStockRow[];
}

/** The caller's own department only: no parameter can name another department or location. */
export function getStationStock(): Promise<StationStock> {
  return apiClient.get<StationStock>(KDS_PATHS.stationStock);
}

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

/** POS-5 6.8: "Seen" — `ticket: null` when the ticket is CANCELLED (the card leaves the board). Nothing unseen → 200, nothing written. */
export function ackCancel(id: string): Promise<{ ticket: KdsTicket | null }> {
  return apiClient.post<{ ticket: KdsTicket | null }>(KDS_PATHS.ackCancel(id), {});
}

/** POS-5 6.13: "Use spare" — the NEW line goes Ready from the spare (PKQ-69). */
export function takeSpare(spareId: string, lineId: string): Promise<{ ticket: KdsTicket; spare: Spare }> {
  return apiClient.post<{ ticket: KdsTicket; spare: Spare }>(KDS_PATHS.spareUse(spareId), { line_id: lineId });
}
