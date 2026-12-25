import { z } from 'zod';
import { idSchema } from '../../platform/validation/schemas.js';
import { cursorParam, dateParam, limitParam, searchParam, timestampText } from './paging.js';

// ADR-0011 (owner decisions 2026-09-27). Quantities are in the item's Base
// UOM and travel as decimal strings end to end (never JSON numbers),
// matching NUMERIC(18,6) storage.
const DECIMAL = /^\d{1,12}(\.\d{1,6})?$/;

const sentQuantitySchema = z.string()
  .regex(DECIMAL, 'quantity must be a plain decimal string, e.g. "10" or "10.5"')
  .refine(value => Number(value) > 0, 'quantity must be greater than 0');

// 0 is allowed on receive: everything lost/damaged, recorded as variance.
const receivedQuantitySchema = z.string()
  .regex(DECIMAL, 'received_quantity must be a plain decimal string, e.g. "10" or "0"');

// Ids are compared with the lowercase text PostgreSQL returns, so uppercase
// (still valid) UUIDs are normalised here instead of silently not matching.

const reasonSchema = z.string().trim().min(1, 'reason is required').max(500)
  .refine(value => !value.includes('\u0000'), 'NUL characters are invalid');

export const MAX_TRANSFER_LINES = 100;
export const STOCK_TRANSFER_STATUSES = ['SENT', 'RECEIVED', 'CANCELLED'] as const;
export type StockTransferStatus = typeof STOCK_TRANSFER_STATUSES[number];

export const stockTransferLineInputSchema = z.object({
  item_id: idSchema,
  quantity: sentQuantitySchema,
}).strict();

/**
 * ADR-0018 D-02: set only after the user saw the 409 STOCK_WILL_GO_NEGATIVE
 * warning and chose "save anyway". The ADR names the field `confirmNegative`.
 */
const confirmNegativeSchema = z.boolean().optional();

export const stockTransferInputSchema = z.object({
  from_location_id: idSchema,
  to_location_id: idSchema,
  confirmNegative: confirmNegativeSchema,
  lines: z.array(stockTransferLineInputSchema)
    .min(1, 'A transfer needs at least one line')
    .max(MAX_TRANSFER_LINES)
    .superRefine((lines, ctx) => {
      const seen = new Set<string>();
      lines.forEach((line, i) => {
        if (seen.has(line.item_id)) {
          ctx.addIssue({ code: 'custom', path: [i, 'item_id'], message: 'The same item appears more than once; combine the quantities into one line' });
        }
        seen.add(line.item_id);
      });
    }),
}).strict().refine(value => value.from_location_id !== value.to_location_id, {
  path: ['to_location_id'], message: 'to_location_id must be different from from_location_id',
});

export const stockTransferReceiveLineSchema = z.object({
  line_id: idSchema,
  received_quantity: receivedQuantitySchema,
  variance_reason: reasonSchema.optional(),
}).strict();

/** Receive covers every line of the transfer exactly once (ADR-0011 A-04). */
export const stockTransferReceiveSchema = z.object({
  confirmNegative: confirmNegativeSchema,
  lines: z.array(stockTransferReceiveLineSchema).min(1).max(MAX_TRANSFER_LINES)
    .superRefine((lines, ctx) => {
      const seen = new Set<string>();
      lines.forEach((line, i) => {
        if (seen.has(line.line_id)) ctx.addIssue({ code: 'custom', path: [i, 'line_id'], message: 'Each transfer line may appear only once' });
        seen.add(line.line_id);
      });
    }),
}).strict();

export const stockTransferCancelSchema = z.object({ reason: reasonSchema }).strict();

/**
 * GET /api/inventory/transfers. ADR-0021 (audit A6): optional `origin`
 * (`demand` / `direct`), `search` (transfer or demand number, source or
 * destination name), paging (`limit` / `cursor` -> X-Next-Cursor; order
 * created_at, id, newest first) and `summary=true` (count per status in
 * X-Transfer-Summary). Without limit / cursor every match, as before.
 */
/**
 * The filters of the transfer list and of its 4.5 views (docs/engineering/mahir-4.5-issuance-contract.md 4.1): from / to
 * location and the calendar days (Asia/Karachi) of created_at. `search` is the list's (transfer or demand number, source or
 * destination name); the per-item view searches item code / name instead.
 */
const transferFilterShape = {
  status: z.enum(STOCK_TRANSFER_STATUSES).optional(),
  /** ADR-0019 D-03: only the transfers sent from this kitchen demand. */
  requisition_id: idSchema.optional(),
  origin: z.enum(['demand', 'direct']).optional(),
  from_location_id: idSchema.optional(),
  to_location_id: idSchema.optional(),
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
  search: searchParam.optional(),
};

export const stockTransferListQuerySchema = z.object({
  ...transferFilterShape,
  limit: limitParam.optional(),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
  summary: z.enum(['true', 'false']).transform(value => value === 'true').optional(),
}).strict();

/** 4.1b / 4.1c: the same filters, every match (aggregated); dates default to today. */
export const stockTransferViewQuerySchema = z.object(transferFilterShape).strict();
/** 4.1 CSV: `view` = transfer (the list rows), item (4.1b) or pair (4.1c). */
export const stockTransferExportQuerySchema = z.object({
  ...transferFilterShape,
  view: z.enum(['transfer', 'item', 'pair']).optional(),
}).strict();
export type StockTransferFilters = z.infer<typeof stockTransferViewQuerySchema>;

export const TRANSFER_SUMMARY_HEADER = 'x-transfer-summary';
/**
 * `X-Transfer-Summary` (JSON): the caller's visible transfers per status (Kitchen scope applies) and, Mahir 4.5,
 * `received_today`: RECEIVED transfers whose settlement is today (Asia/Karachi).
 */
export type StockTransferStatusCounts = Record<StockTransferStatus, number> & { received_today: number };

export const stockTransferIdSchema = idSchema;

export type StockTransferInput = z.infer<typeof stockTransferInputSchema>;
export type StockTransferReceiveInput = z.infer<typeof stockTransferReceiveSchema>;
export type StockTransferListQuery = z.infer<typeof stockTransferListQuerySchema>;

export interface StockTransferLine {
  id: string;
  line_no: number;
  item_id: string;
  sent_quantity: string;
  out_movement_id: string;
  /** null until the transfer is received (and for a cancelled transfer). */
  received_quantity: string | null;
  variance_quantity: string | null;
  variance_reason: string | null;
  in_movement_id: string | null;
  return_movement_id: string | null;
  /** ADR-0018: received - sent when more arrived than was sent (taken out of the source); null otherwise. */
  excess_quantity: string | null;
  /** The TRANSFER_EXCESS_OUT movement at the source for excess_quantity; null when there is none. */
  excess_movement_id: string | null;
  /** ADR-0019 D-03: the kitchen demand line this line was sent for; null on a direct transfer. */
  stock_requisition_line_id: string | null;
}

/**
 * ADR-0018 D-02: one line of the 409 STOCK_WILL_GO_NEGATIVE warning, and of
 * the confirmation stored in the transfer audit row. `line_no` is the
 * transfer line number (1-based position in the request for a send).
 */
export interface NegativeStockLine {
  line_no: number;
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  location_id: string;
  location_name: string;
  current_balance: string;
  balance_after: string;
}

/**
 * The line of a 409 STOCK_WILL_GO_NEGATIVE as the caller sees it: without
 * `stock.view` the balances are left out and `will_go_negative: true` says
 * only that the balance goes below zero (security review 2026-12-09).
 */
export type NegativeStockWarningLine = NegativeStockLine
  | (Omit<NegativeStockLine, 'current_balance' | 'balance_after'> & { will_go_negative: true });

export interface StockTransfer {
  id: string;
  transfer_number: string;
  branch_id: string;
  from_location_id: string;
  to_location_id: string;
  status: StockTransferStatus;
  status_reason: string | null;
  /** ADR-0019 D-03: the kitchen demand this transfer was sent from; null on a direct transfer. */
  stock_requisition_id: string | null;
  requisition_number: string | null;
  created_at: string;
  updated_at: string;
  /** ADR-0021 D-02 (live data L1): grows with every change; a screen drops an event or answer that is not newer. */
  live_version: string;
  lines: StockTransferLine[];
}

/** ADR-0021 (A6): every transfer answer (get, send, receive, cancel) names its locations and line items. */
export interface StockTransferLineView extends StockTransferLine {
  item_code: string;
  item_name: string;
  base_uom: string;
}

export interface StockTransferView extends Omit<StockTransfer, 'lines'> {
  from_location_name: string;
  to_location_name: string;
  lines: StockTransferLineView[];
}

export interface StockTransferSummary {
  id: string;
  transfer_number: string;
  from_location_id: string;
  from_location_name: string;
  to_location_id: string;
  to_location_name: string;
  status: StockTransferStatus;
  requisition_number: string | null;
  line_count: number;
  /** Mahir 4.5: who sent it (the actor of the CREATE audit row); null when that user is unknown. */
  created_by_name: string | null;
  /** The cancel reason; null unless CANCELLED. */
  status_reason: string | null;
  /** Newest settlement (receive or cancel); null while SENT. */
  settled_at: string | null;
  created_at: string;
  updated_at: string;
  live_version: string;
}
