import { z } from 'zod';
import { positiveDecimalSchema } from '../../platform/validation/schemas.js';
import { cursorParam, dateParam, limitParam, searchParam, timestampText } from './paging.js';
import { isValidCalendarDate } from './purchase-record.js';
import { billInputSchema, type BillLineShares, type PaymentStatus, type PurchaseBillView } from './purchase-bill.js';

// ADR-0009 (owner decisions 2026-09-27). Quantities and rates travel as
// decimal strings end to end (never JSON numbers), matching NUMERIC(18,6).

// Format and calendar validity are checked here; "not in the future" and
// "not before opening stock" are checked in the database transaction against
// the Asia/Karachi business date (ADR-0009 A-01).
const receiptDateSchema = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'receipt_date must be a plain calendar date string, e.g. "2026-09-27"')
  .refine(isValidCalendarDate, 'receipt_date must be a valid calendar date');

export const MAX_RECEIPT_LINES = 100;

export const goodsReceiptLineInputSchema = z.object({
  item_id: z.uuid(),
  brand_id: z.uuid(),
  pack_variant_id: z.uuid(),
  pack_quantity: positiveDecimalSchema('pack_quantity'),
  rate: positiveDecimalSchema('rate'),
  // S-06 (ADR-0010 O-02): required on every line of a PO-linked receipt, absent on a direct receipt.
  purchase_order_line_id: z.uuid().optional(),
}).strict();

export const goodsReceiptInputSchema = z.object({
  supplier_id: z.uuid(),
  location_id: z.uuid(),
  receipt_date: receiptDateSchema,
  supplier_bill_no: z.string().trim().min(1).max(100).refine(value => !value.includes('\u0000'), 'NUL characters are invalid').optional(),
  // S-06 (ADR-0010 O-02): optional link to a Purchase Order; without it this is an S-05 direct receipt.
  purchase_order_id: z.uuid().optional(),
  lines: z.array(goodsReceiptLineInputSchema).min(1, 'A receipt needs at least one line').max(MAX_RECEIPT_LINES),
  // Mahir 4.2 (contract 5.1, D-8): discount, tax, other charges and payment; absent -> a zero bill.
  bill: billInputSchema.optional(),
}).strict().superRefine((receipt, ctx) => {
  const linked = receipt.purchase_order_id !== undefined;
  const seen = new Set<string>();
  receipt.lines.forEach((line, i) => {
    const path = ['lines', i, 'purchase_order_line_id'];
    if (linked && line.purchase_order_line_id === undefined) {
      ctx.addIssue({ code: 'custom', path, message: 'Every line of a purchase order receipt needs purchase_order_line_id (ADR-0010 A-03)' });
    }
    if (!linked && line.purchase_order_line_id !== undefined) {
      ctx.addIssue({ code: 'custom', path, message: 'purchase_order_line_id needs purchase_order_id on the receipt' });
    }
    if (line.purchase_order_line_id !== undefined) {
      if (seen.has(line.purchase_order_line_id)) ctx.addIssue({ code: 'custom', path, message: 'A purchase order line can appear only once per receipt' });
      seen.add(line.purchase_order_line_id);
    }
  });
});

export const goodsReceiptIdSchema = z.uuid();
export type GoodsReceiptInput = z.infer<typeof goodsReceiptInputSchema>;
export type GoodsReceiptLineInput = z.infer<typeof goodsReceiptLineInputSchema>;

export interface GoodsReceiptLine {
  id: string;
  line_no: number;
  item_id: string;
  brand_id: string;
  pack_variant_id: string;
  pack_quantity: string;
  conversion_factor: string;
  base_quantity: string;
  rate: string;
  purchase_record_id: string;
  stock_movement_id: string;
  purchase_order_line_id: string | null;
}

export interface GoodsReceipt {
  id: string;
  supplier_id: string;
  location_id: string;
  receipt_date: string;
  supplier_bill_no: string | null;
  purchase_order_id: string | null;
  created_at: string;
  lines: GoodsReceiptLine[];
}

export interface GoodsReceiptSummary {
  id: string;
  supplier_id: string;
  supplier_name: string;
  location_id: string;
  location_name: string;
  receipt_date: string;
  supplier_bill_no: string | null;
  purchase_order_id: string | null;
  po_number: string | null;
  line_count: number;
  created_at: string;
  /** Mahir 4.2 (5.2): purchase.view only; absent for receipts saved before slice 4.2. */
  gr_number?: string;
  bill_total?: string;
  payment_status?: PaymentStatus;
}

/**
 * Mahir 4.1 (contract 5.5): the line's effect on the item's average cost (from its history row), per base unit.
 * Mahir 4.2 (5.2): `unit_rate` is the landed unit cost (history line_value ÷ quantity).
 * Only for callers with item.cost.view; absent for receipts made before slice 4.1.
 */
export interface GoodsReceiptLineCost {
  unit_rate: string;
  avg_before: string | null;
  avg_after: string;
}

/** ADR-0021 (audit A5): names on every receipt answer (get, create), so the screen needs no item / pack lookups. */
export interface GoodsReceiptLineView extends GoodsReceiptLine {
  item_code: string;
  item_name: string;
  base_uom: string;
  brand_name: string;
  pack_uom_name: string;
  /** Mahir 4.2 (5.2): round(pack_quantity × rate, 6), shown with the rate. */
  amount: string;
  /** Mahir 4.3 (5.4): packs of this line already returned to the supplier ("0.000000" when none). */
  returned_pack_quantity: string;
  cost?: GoodsReceiptLineCost;
  /** Mahir 4.2 (5.2): purchase.view only; absent for receipts saved before slice 4.2. */
  bill_shares?: BillLineShares;
}

export interface GoodsReceiptView extends Omit<GoodsReceipt, 'lines'> {
  supplier_name: string;
  location_name: string;
  po_number: string | null;
  lines: GoodsReceiptLineView[];
  /** Mahir 4.2 (5.2): purchase.view only; absent for receipts saved before slice 4.2. */
  bill?: PurchaseBillView;
}

/**
 * GET /api/inventory/receipts (ADR-0021, A5). Without `limit` / `cursor`
 * every receipt as before; with either, one page (default 100) and
 * X-Next-Cursor. Order: receipt_date, created_at, id, newest first.
 */
export const goodsReceiptListQuerySchema = z.object({
  supplier_id: z.uuid().optional(),
  location_id: z.uuid().optional(),
  purchase_order_id: z.uuid().optional(),
  /** ADR-0021 batch 2: received against a purchase order, or direct. */
  origin: z.enum(['po', 'direct']).optional(),
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
  /** Supplier name, bill number or PO number (case-insensitive substring). */
  search: searchParam.optional(),
  limit: limitParam.optional(),
  cursor: cursorParam(z.tuple([dateParam, timestampText, z.uuid()])).optional(),
  /** `true` adds `X-Receipt-Summary` (tiles) to the answer. */
  summary: z.enum(['true', 'false']).transform(value => value === 'true').optional(),
}).strict().refine(
  value => !value.date_from || !value.date_to || value.date_from <= value.date_to,
  { message: 'date_from must not be after date_to', path: ['date_from'] },
);
export type GoodsReceiptListQuery = z.infer<typeof goodsReceiptListQuerySchema>;

export const RECEIPT_SUMMARY_HEADER = 'x-receipt-summary';
/**
 * `X-Receipt-Summary` (JSON, `?summary=true`): the branch's receipts for the
 * Goods Receiving tiles, whatever the filters. `this_month` uses the
 * Asia/Karachi calendar month of today.
 */
export interface GoodsReceiptCounts {
  total: number;
  this_month: number;
  against_po: number;
  suppliers: number;
  latest: { receipt_date: string; supplier_name: string } | null;
}
