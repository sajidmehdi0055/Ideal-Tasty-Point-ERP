import { apiClient } from '../../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../../lib/paging';
import type { StockTransfer } from '../transfers/types';
import type {
  Requisition, RequisitionCounts, RequisitionCreateInput, RequisitionDecisionInput, RequisitionListQuery, RequisitionSendInput,
  RequisitionSummary,
} from './types';

const PATH = '/api/inventory/requisitions';
const demandPath = (id: string) => `${PATH}/${encodeURIComponent(id)}`;

/** `GET /api/inventory/requisitions` — newest first; a Kitchen user gets only their kitchen (requisition.view). */
export function listDemands(): Promise<RequisitionSummary[]> {
  return apiClient.get<RequisitionSummary[]>(PATH);
}

/**
 * `GET /api/inventory/requisitions` — one page of a tab, filtered on the server
 * (ADR-0021 batch 2). `summary: true` adds the tab counts.
 */
export async function listDemandPage(
  query: RequisitionListQuery = {},
): Promise<PageResult<RequisitionSummary> & { counts: RequisitionCounts | null }> {
  const page = await getPage<RequisitionSummary>(`${PATH}${queryString({ ...query })}`);
  const header = page.headers.get('X-Requisition-Summary');
  return { rows: page.rows, nextCursor: page.nextCursor, counts: header ? (JSON.parse(header) as RequisitionCounts) : null };
}

/** `GET /api/inventory/requisitions/:id` — lines with derived progress and the linked transfers (requisition.view). */
export function getDemand(id: string): Promise<Requisition> {
  return apiClient.get<Requisition>(demandPath(id));
}

/** `POST /api/inventory/requisitions` (requisition.create). */
export function createDemand(input: RequisitionCreateInput): Promise<Requisition> {
  return apiClient.post<Requisition>(PATH, input);
}

/** `POST …/decisions` — approve (full or lower) or reject with a reason; final (requisition.approve). */
export function decideDemand(id: string, input: RequisitionDecisionInput): Promise<Requisition> {
  return apiClient.post<Requisition>(`${demandPath(id)}/decisions`, input);
}

/** `POST …/send` — a transfer from the demand, ADR-0018 negative-stock rules apply (requisition.fulfil). */
export function sendFromDemand(id: string, input: RequisitionSendInput): Promise<{ requisition: Requisition; transfer: StockTransfer }> {
  return apiClient.post<{ requisition: Requisition; transfer: StockTransfer }>(`${demandPath(id)}/send`, input);
}

/** `POST …/close-lines` — "the rest is not coming", with a reason (requisition.fulfil). */
export function closeDemandLines(id: string, lines: { line_id: string; reason: string }[]): Promise<Requisition> {
  return apiClient.post<Requisition>(`${demandPath(id)}/close-lines`, { lines });
}

/** `POST …/cancel` — only while nothing is sent; the creator or requisition.cancel. */
export function cancelDemand(id: string, reason: string): Promise<Requisition> {
  return apiClient.post<Requisition>(`${demandPath(id)}/cancel`, { reason });
}
