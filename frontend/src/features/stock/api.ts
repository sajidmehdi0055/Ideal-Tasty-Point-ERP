import { apiClient } from '../../lib/api-client';
import { getMaster, patchMaster } from '../../lib/master-data';
import { getPage, queryString, type PageResult } from '../../lib/paging';
import type {
  NegativeStockBalance,
  OpeningStockInput,
  StockBalance,
  StockLocation,
  StockLocationInput,
  StockLocationPatch,
  MovementType,
  SalesUsage,
  SalesUsageQuery,
  StockMovement,
  StockQuery,
  StockTransferStatus,
  StockTransferSummary,
} from './types';

const LOCATIONS_PATH = '/api/inventory/locations';
const STOCK_PATH = '/api/inventory/stock';
const TRANSFERS_PATH = '/api/inventory/transfers';

/** Session-cached, revalidated with its ETag on every read (ADR-0021 D, lib/master-data.ts). */
export function listLocations(): Promise<StockLocation[]> {
  return getMaster<StockLocation[]>('locations');
}

export async function createLocation(input: StockLocationInput): Promise<StockLocation> {
  const saved = await apiClient.post<StockLocation>(LOCATIONS_PATH, input);
  patchMaster('locations', saved);
  return saved;
}

export async function updateLocation(id: string, patch: StockLocationPatch): Promise<StockLocation> {
  const saved = await apiClient.patch<StockLocation>(`${LOCATIONS_PATH}/${encodeURIComponent(id)}`, patch);
  patchMaster('locations', saved);
  return saved;
}

/** Only the two filters the server accepts (`.strict()` query schema) are ever sent. */
function toQueryString(query: StockQuery): string {
  const params = new URLSearchParams();
  if (query.item_id) params.set('item_id', query.item_id);
  if (query.location_id) params.set('location_id', query.location_id);
  const text = params.toString();
  return text ? `?${text}` : '';
}

export function listBalances(query: StockQuery = {}): Promise<StockBalance[]> {
  return apiClient.get<StockBalance[]>(`${STOCK_PATH}/balances${toQueryString(query)}`);
}

/** A ledger row as `GET /stock/movements` sends it: with the names the screen shows (ADR-0021). */
export interface StockMovementRow extends StockMovement {
  /** Ledger order number (bigint as a string); null for rows written before it existed. */
  ledger_seq: string | null;
  item_code: string;
  item_name: string;
  base_uom: string;
  location_name: string;
  /**
   * RCP-1 / PRD-0 8.8: the batch number (`PB-000123`) of a PRODUCTION_OUTPUT /
   * PRODUCTION_REVERSAL row ("the row's document reference"); null for every
   * other row. Master-agreed addition (contract 8.8, 20): the backend always
   * sends the field.
   */
  batch_number: string | null;
  /** Mahir 5.5 (mahir-5.5-wastage-contract 4 "Ledger"): the entry number (`WST-000001`) of a WASTAGE row; absent / null otherwise. */
  wastage_number?: string | null;
  /** Mahir 4.3 (contract 5.4): the return number (`RT-000001`) of a PURCHASE_RETURN row; absent / null otherwise. */
  return_number?: string | null;
  /** Mahir 4.6 (mahir-4.6-adjustment-contract 5): the document of an ADJUSTMENT row written by 4.6; absent / null otherwise (old free-text rows, counts). */
  adjustment?: { id: string; number: string; reason_name: string; note: string | null } | null;
}

/** Server filters of the movements list; `cursor` asks for the page after an earlier one. */
export interface MovementQuery extends StockQuery {
  movement_type?: MovementType;
  /** Item name or code, case-insensitive. */
  search?: string;
  cursor?: string;
  /** 1–500; the server sends 100 when left out. */
  limit?: number;
}

/**
 * `GET /api/inventory/stock/movements` — one page, newest first by ledger
 * order (stock.view); `nextCursor` when more rows follow.
 */
export function listMovementPage(query: MovementQuery = {}): Promise<PageResult<StockMovementRow>> {
  return getPage<StockMovementRow>(`${STOCK_PATH}/movements${queryString({ ...query })}`);
}

/**
 * The newest movements only (the server sends one page, 100 rows by default).
 * Screens use listMovementPage, which can ask for the following pages.
 */
export function listMovements(query: StockQuery = {}): Promise<StockMovementRow[]> {
  return apiClient.get<StockMovementRow[]>(`${STOCK_PATH}/movements${toQueryString(query)}`);
}

/**
 * ADR-0018 D-03: items + locations of the branch below zero (`stock.negative.view`). Path as named in the ADR.
 * With `item_id` + `location_id` (live data L2): only that pair's row (empty when it is not below zero).
 */
export function listNegativeBalances(pair: StockQuery = {}): Promise<NegativeStockBalance[]> {
  return apiClient.get<NegativeStockBalance[]>(`/api/stock/negative-balances${toQueryString(pair)}`);
}

/** Opening answer: the movement and the item + location balance right after it (ADR-0021). */
export interface SavedStockMovement extends StockMovement {
  balance_after: string;
}

/** Opening stock must be the first entry for an item + location (ADR-0008 D-03, S-05 O-07). */
export function createOpening(input: OpeningStockInput): Promise<SavedStockMovement> {
  return apiClient.post<SavedStockMovement>(`${STOCK_PATH}/opening`, input);
}

/**
 * Stock Ledger "Transfers in transit" tile (ADR-0021 batch 2): one row and the
 * `X-Transfer-Summary` count header instead of every transfer in transit. An
 * older server without the header answers the full SENT list; its length is used.
 */
export async function countTransfersInTransit(): Promise<number> {
  const { data, headers } = await apiClient.getWithHeaders<StockTransferSummary[]>(`${TRANSFERS_PATH}?status=SENT&limit=1&summary=true`);
  if (!Array.isArray(data)) throw new Error('Unexpected transfers response');
  const header = headers.get('X-Transfer-Summary');
  if (header) return (JSON.parse(header) as Record<StockTransferStatus, number>).SENT ?? 0;
  if (headers.get('X-Next-Cursor')) throw new Error('No transfer counts');
  return data.length;
}

/**
 * `GET /api/inventory/transfers?status=…` — array of transfer summaries
 * (Owner/Manager, ADR-0011). The server query schema is strict: only `status` is sent.
 */
export function listTransfers(query: { status?: StockTransferStatus } = {}): Promise<StockTransferSummary[]> {
  const suffix = query.status ? `?status=${encodeURIComponent(query.status)}` : '';
  return apiClient.get<StockTransferSummary[]>(`${TRANSFERS_PATH}${suffix}`);
}

/**
 * POS-6 7.2: `GET /api/inventory/sales-usage` (`stock.view`, kitchen scope) — what sales took from each
 * department location in the range (`to − from` ≤ 31 days), by the location stored on each sale.
 */
export function getSalesUsage(query: SalesUsageQuery): Promise<SalesUsage> {
  return apiClient.get<SalesUsage>(`/api/inventory/sales-usage${queryString({ ...query })}`);
}
