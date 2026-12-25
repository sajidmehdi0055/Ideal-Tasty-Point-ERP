import { z } from 'zod';
import type { Requisition, RequisitionSummary } from './requisition.js';
import type { StockTransferSummary, StockTransferView } from './stock-transfer.js';
import { COUNT_TYPES, STOCK_COUNT_STATUSES, type StockCountRecord, type StockCountSummary } from './stock-count.js';

/**
 * Fields of the Inventory live data changes (ADR-0021 D-02; design 5.3): the
 * list row of the screen, strict (unknown keys refused). Only what every
 * holder of the view permission, in scope, may always see: never a balance,
 * a price or a typed reason.
 */
const id = z.uuid();
const at = z.iso.datetime({ offset: true });
const version = z.string().regex(/^\d{1,19}$/);

export const transferLiveFields = z.object({
  id, transfer_number: z.string(), status: z.enum(['SENT', 'RECEIVED', 'CANCELLED']),
  from_location_id: id, from_location_name: z.string(), to_location_id: id, to_location_name: z.string(),
  requisition_number: z.string().nullable(), line_count: z.number().int().min(0),
  created_at: at, updated_at: at, live_version: version,
}).strict();

export const requisitionLiveFields = z.object({
  id, requisition_number: z.string(), status: z.enum(['OPEN', 'PARTLY_SENT', 'SENT', 'CLOSED', 'CANCELLED']),
  kitchen_location_id: id, kitchen_location_name: z.string(), needed_by: at.nullable(),
  line_count: z.number().int().min(0), lines_waiting: z.number().int().min(0), lines_ready: z.number().int().min(0),
  created_by: z.string(), created_by_name: z.string().nullable(), created_at: at, updated_at: at, live_version: version,
}).strict();

/**
 * COUNT (design 5.3, blind count 5.6): the Counts list row. **No quantity of
 * any kind** (counted, book, difference, balance): `counted_line_count` is
 * how many lines have a value, not a value. Every holder of `count.view` in
 * scope may see it, counters included.
 */
export const countLiveFields = z.object({
  id, count_number: z.string(), location_id: id, location_name: z.string(), scope: z.enum(['ALL', 'SELECTED', 'LIST']),
  status: z.enum(STOCK_COUNT_STATUSES), round: z.number().int().min(1),
  // Mahir 4.7 D-1 (null on a count started before 4.7). The four difference figures of the list are never sent live.
  count_type: z.enum(COUNT_TYPES).nullable(), business_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  line_count: z.number().int().min(0),
  counted_line_count: z.number().int().min(0), started_by: z.string(), started_by_name: z.string().nullable(),
  created_at: at, updated_at: at, submitted_at: at.nullable(), finalised_at: at.nullable(), live_version: version,
}).strict();

/**
 * WASTAGE (Mahir 5.5, mahir-5.5-wastage-contract.md 4; the COUNT pattern): the
 * entry's id, status and location only — no item, quantity, value or note. The
 * screen reloads its page and cards when it arrives.
 */
export const wastageLiveFields = z.object({
  id, status: z.enum(['PENDING', 'APPROVED', 'REJECTED']), location_ids: z.array(id).length(1), live_version: version,
}).strict();

/**
 * STOCK_POSITION (design 4.2, 5.3; `stock.view` only): built in SQL by the
 * writer from the pair's final state; this schema documents and tests it.
 */
export const stockPositionLiveFields = z.object({
  item_id: id, location_id: id, quantity: z.string().regex(/^-?\d+(\.\d+)?$/), ledger_seq: version, live_version: version,
}).strict();

/** The Counts list row of a count from its answer (read in this transaction after its writes), without a query. */
export function countRowOf(count: StockCountRecord): Omit<StockCountSummary, 'difference_line_count' | 'short_value' | 'over_value' | 'value_estimated'> {
  return {
    id: count.id, count_number: count.count_number, location_id: count.location_id, location_name: count.location_name,
    scope: count.scope, status: count.status, round: count.round, count_type: count.count_type, business_date: count.business_date,
    line_count: count.lines.length,
    counted_line_count: count.lines.filter(line => line.counted_quantity !== null).length,
    started_by: count.started_by, started_by_name: count.started_by_name, created_at: count.created_at,
    updated_at: count.updated_at, submitted_at: count.submitted_at, finalised_at: count.finalised_at,
    live_version: count.live_version,
  };
}

const OPEN_STATUSES = new Set(['OPEN', 'PARTLY_SENT']);
const positive = (quantity: string) => Number(quantity) > 0;

/**
 * The list row of a demand from its full answer, without a query (live data
 * design 8.4: the list row SQL costs about 5 ms of planning per save). Same
 * rules as the list SQL (REQUISITION_ROW_SELECT): the answer's lines come from
 * the same progress view; a test compares both for every write route.
 */
export function requisitionRowOf(requisition: Requisition): RequisitionSummary {
  const open = OPEN_STATUSES.has(requisition.status);
  return {
    id: requisition.id,
    requisition_number: requisition.requisition_number,
    kitchen_location_id: requisition.kitchen_location_id,
    kitchen_location_name: requisition.kitchen_location_name,
    needed_by: requisition.needed_by,
    status: requisition.status,
    line_count: requisition.lines.length,
    lines_waiting: open ? requisition.lines.filter(line => line.approval_state === 'WAITING' && !line.closed).length : 0,
    lines_ready: open ? requisition.lines.filter(line => positive(line.can_send_quantity)).length : 0,
    created_by: requisition.created_by,
    created_by_name: requisition.created_by_name,
    created_at: requisition.created_at,
    updated_at: requisition.updated_at,
    live_version: requisition.live_version,
  };
}

/**
 * A transfer's live-data row: the list row without the Mahir 4.5 columns (created_by_name, status_reason, settled_at), which
 * are not live-data fields (mahir-4.5-issuance-contract.md 1: live-data types are not touched).
 */
export type TransferLiveRow = Omit<StockTransferSummary, 'created_by_name' | 'status_reason' | 'settled_at'>;

/** The live row of a transfer from its labelled answer, without a query (same columns as the list SQL). */
export function transferRowOf(transfer: StockTransferView): TransferLiveRow {
  return {
    id: transfer.id,
    transfer_number: transfer.transfer_number,
    from_location_id: transfer.from_location_id,
    from_location_name: transfer.from_location_name,
    to_location_id: transfer.to_location_id,
    to_location_name: transfer.to_location_name,
    status: transfer.status,
    requisition_number: transfer.requisition_number,
    line_count: transfer.lines.length,
    created_at: transfer.created_at,
    updated_at: transfer.updated_at,
    live_version: transfer.live_version,
  };
}
