import { z } from 'zod';
import type { Requisition, RequisitionSummary } from './requisition.js';
import type { StockTransferSummary, StockTransferView } from './stock-transfer.js';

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

/** The list row of a transfer from its labelled answer, without a query (same columns as the list SQL). */
export function transferRowOf(transfer: StockTransferView): StockTransferSummary {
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
