import { z } from 'zod';
import { positiveDecimalSchema } from '../../platform/validation/schemas.js';
import { isValidCalendarDate } from './calendar-date.js';
import { cursorParam, dateParam, limitParam, searchParam, timestampText } from './paging.js';

// ADR-0010 (owner decisions 2026-09-27). Quantities and rates travel as
// decimal strings end to end (never JSON numbers), matching NUMERIC(18,6).

// Format and calendar validity here; "not in the future" is checked in the
// database transaction against the Asia/Karachi business date (ADR-0010 A-01).
const orderDateSchema = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'order_date must be a plain calendar date string, e.g. "2026-09-27"')
  .refine(isValidCalendarDate, 'order_date must be a valid calendar date');

export const MAX_PURCHASE_ORDER_LINES = 100;
export const PURCHASE_ORDER_STATUSES = ['ISSUED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED'] as const;
export type PurchaseOrderStatus = typeof PURCHASE_ORDER_STATUSES[number];

export const purchaseOrderLineInputSchema = z.object({
  item_id: z.uuid(),
  brand_id: z.uuid(),
  pack_variant_id: z.uuid(),
  ordered_quantity: positiveDecimalSchema('ordered_quantity'),
  // Optional estimate (owner decision O-04); the actual rate is entered on the receipt.
  rate: positiveDecimalSchema('rate').optional(),
}).strict();

/** Mahir 4.3 (contract 5.2, D-4): a create line may name the demand lines it covers (same item; 1 … 20, unique). */
export const purchaseOrderCreateLineInputSchema = purchaseOrderLineInputSchema.extend({
  demand_line_ids: z.array(z.uuid()).min(1).max(20)
    .refine(ids => new Set(ids.map(id => id.toLowerCase())).size === ids.length, 'Each demand line may appear only once').optional(),
}).strict();

function linesSchema<T extends z.ZodType<z.infer<typeof purchaseOrderLineInputSchema>>>(line: T) {
  return z.array(line)
    .min(1, 'A purchase order needs at least one line')
    .max(MAX_PURCHASE_ORDER_LINES)
    .superRefine((lines, ctx) => {
      // One pack variant at most once per PO (ADR-0010 A-03), so receipts match a single line.
      const seen = new Set<string>();
      // Mahir 4.3: a demand line at most once per PO (one link per demand line and order).
      const demandLines = new Set<string>();
      lines.forEach((value, i) => {
        if (seen.has(value.pack_variant_id)) {
          ctx.addIssue({ code: 'custom', path: [i, 'pack_variant_id'], message: 'The same pack variant appears more than once; combine the quantities into one line' });
        }
        seen.add(value.pack_variant_id);
        for (const id of (value as { demand_line_ids?: string[] }).demand_line_ids ?? []) {
          if (demandLines.has(id.toLowerCase())) {
            ctx.addIssue({ code: 'custom', path: [i, 'demand_line_ids'], message: 'A demand line can be on only one line of a purchase order' });
          }
          demandLines.add(id.toLowerCase());
        }
      });
    });
}

export const purchaseOrderInputSchema = z.object({
  supplier_id: z.uuid(),
  order_date: orderDateSchema,
  lines: linesSchema(purchaseOrderCreateLineInputSchema),
  /** Mahir 4.4 Part C (contract 4, D-8): confirms today's draft of a repeating order in the PO's own transaction. */
  repeat_draft_id: z.uuid().optional(),
}).strict();

/** Edit (only while no receipt exists): nonempty subset; `lines` replaces the whole line set. */
export const purchaseOrderPatchSchema = z.object({
  supplier_id: z.uuid().optional(),
  order_date: orderDateSchema.optional(),
  lines: linesSchema(purchaseOrderLineInputSchema).optional(),
}).strict().refine(value => Object.keys(value).length > 0, 'At least one of supplier_id, order_date, lines is required');

export const purchaseOrderReasonSchema = z.object({
  reason: z.string().trim().min(1, 'reason is required').max(500)
    .refine(value => !value.includes('\u0000'), 'NUL characters are invalid'),
}).strict();

/**
 * GET /api/inventory/purchase-orders. ADR-0021 (audit slice A3): optional
 * supplier / order-date / search filters and paging (limit / cursor ->
 * X-Next-Cursor). Without limit and cursor every matching PO is returned, as
 * before (the receive-goods dialog still reads the whole list).
 */
export const purchaseOrderListQuerySchema = z.object({
  status: z.enum(PURCHASE_ORDER_STATUSES).optional(),
  supplier_id: z.uuid().optional(),
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
  /** PO number or supplier name (case-insensitive substring). */
  search: searchParam.optional(),
  limit: limitParam.optional(),
  cursor: cursorParam(z.tuple([dateParam, timestampText, z.uuid()])).optional(),
  /** `true`: also send the branch's PO count per status in the X-Purchase-Order-Summary header (the screen's tiles). */
  summary: z.enum(['true', 'false']).transform(value => value === 'true').optional(),
}).strict().refine(
  value => !value.date_from || !value.date_to || value.date_from <= value.date_to,
  { message: 'date_from must not be after date_to', path: ['date_from'] },
);

export const purchaseOrderIdSchema = z.uuid();
export type PurchaseOrderInput = z.infer<typeof purchaseOrderInputSchema>;
export type PurchaseOrderPatch = z.infer<typeof purchaseOrderPatchSchema>;
export type PurchaseOrderLineInput = z.infer<typeof purchaseOrderCreateLineInputSchema>;
export type PurchaseOrderListQuery = z.infer<typeof purchaseOrderListQuerySchema>;

export interface PurchaseOrderLine {
  id: string;
  line_no: number;
  item_id: string;
  brand_id: string;
  pack_variant_id: string;
  ordered_quantity: string;
  rate: string | null;
  /** Derived from linked receipt lines, in packs (ADR-0010 D-04). */
  received_quantity: string;
  pending_quantity: string;
  excess_quantity: string;
}

/** A PO line with the display fields the screens need (ADR-0021 D-01.2). */
export interface PurchaseOrderLineView extends PurchaseOrderLine {
  item_code: string;
  item_name: string;
  base_uom: string;
  brand_name: string;
  pack_uom_name: string;
  conversion_factor: string;
}

export interface PurchaseOrderReceiptRef {
  id: string;
  receipt_date: string;
  supplier_bill_no: string | null;
  created_at: string;
}

export interface PurchaseOrder {
  id: string;
  po_number: string;
  branch_id: string;
  supplier_id: string;
  order_date: string;
  status: PurchaseOrderStatus;
  status_reason: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
  lines: PurchaseOrderLine[];
  receipts: PurchaseOrderReceiptRef[];
}

export const PURCHASE_ORDER_SUMMARY_HEADER = 'x-purchase-order-summary';
/** `X-Purchase-Order-Summary` (JSON): number of the branch's POs in each status, every status present. */
export type PurchaseOrderStatusCounts = Record<PurchaseOrderStatus, number>;

/** Mahir 4.3 (5.2): a demand line this PO covers (PO line no, DM number, base quantity covered). */
export interface PurchaseOrderDemandLink { line_no: number; demand_number: string; demand_line_id: string; quantity_base: string }

/** Every PO detail response (get, create, edit, cancel, close) carries the supplier name and line labels. */
export interface PurchaseOrderView extends Omit<PurchaseOrder, 'lines'> {
  supplier_name: string;
  lines: PurchaseOrderLineView[];
  /** Mahir 4.3 (5.2): empty when the PO was not made from a demand. */
  demand_links: PurchaseOrderDemandLink[];
}

export interface PurchaseOrderSummary {
  id: string;
  po_number: string;
  supplier_id: string;
  supplier_name: string;
  order_date: string;
  status: PurchaseOrderStatus;
  line_count: number;
  receipt_count: number;
  created_at: string;
  updated_at: string;
}
