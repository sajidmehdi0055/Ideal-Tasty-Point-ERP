import { z } from 'zod';
import { AppError } from '../../errors.js';
import { plainText } from '../../platform/text/plain-text.js';
import { positiveDecimalSchema } from '../../platform/validation/schemas.js';
import { cursorParam, dateParam, limitParam, searchParam, timestampText } from './paging.js';

/**
 * Mahir parity slice 4.3, purchase return (docs/engineering/mahir-4.3-purchase-demand-return-contract.md D-8..D-14,
 * 5.3): goods of a saved receipt sent back to its supplier, part of a line allowed (PKQ-141). Value = the bill line's
 * goods after its discount share plus its tax share, charges not refunded (PKQ-143); goods leave at the line's
 * landed cost (PKQ-144); the supplier balance goes down (PKQ-142). Owner and Manager only (PKQ-145). Insert-only.
 * Every figure is read from purchase_bill_line and computed in PostgreSQL (persistence/purchase-return.ts).
 */

export const MAX_PURCHASE_RETURN_LINES = 100;

export const purchaseReturnLineInputSchema = z.object({
  goods_receipt_line_id: z.uuid(),
  /** In the receipt line's packs (part allowed, 6 decimals). */
  pack_quantity: positiveDecimalSchema('pack_quantity'),
  // Mahir 4.7 PKQ-208 (mahir-4.7-closing-contract.md 8): the shared plain-text rule refuses hidden characters.
  reason: plainText('Reason', 1, 500),
}).strict();

export const purchaseReturnInputSchema = z.object({
  receipt_id: z.uuid(),
  lines: z.array(purchaseReturnLineInputSchema).min(1, 'A return needs at least one line').max(MAX_PURCHASE_RETURN_LINES),
}).strict();
export type PurchaseReturnInput = z.infer<typeof purchaseReturnInputSchema>;

export const purchaseReturnDraftQuerySchema = z.object({ receipt_id: z.uuid() }).strict();
export const purchaseReturnIdSchema = z.uuid();

export const purchaseReturnListQuerySchema = z.object({
  supplier_id: z.uuid().optional(),
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
  /** RT number, GR number or item name / code. */
  search: searchParam.optional(),
  limit: limitParam.optional(),
  cursor: cursorParam(z.tuple([dateParam, timestampText, z.uuid()])).optional(),
  /** `true` adds `X-Purchase-Return-Summary`. */
  summary: z.enum(['true', 'false']).transform(value => value === 'true').optional(),
}).strict().refine(
  value => !value.date_from || !value.date_to || value.date_from <= value.date_to,
  { message: 'date_from must not be after date_to', path: ['date_from'] },
);
export type PurchaseReturnListQuery = z.infer<typeof purchaseReturnListQuerySchema>;

export type InvalidReturnReason = 'LINE_NOT_OF_RECEIPT' | 'DUPLICATE_LINE' | 'QUANTITY_OVER_RETURNABLE' | 'QUANTITY_TOO_SMALL';

const MESSAGES: Record<InvalidReturnReason, string> = {
  LINE_NOT_OF_RECEIPT: 'This line is not a line of the receipt',
  DUPLICATE_LINE: 'A receipt line can be on a return only once',
  QUANTITY_OVER_RETURNABLE: 'More cannot be returned than was received less what was already returned',
  QUANTITY_TOO_SMALL: 'The quantity is too small to return',
};

export function invalidReturn(reason: InvalidReturnReason, details: Record<string, unknown> = {}): AppError {
  return new AppError(400, 'INVALID_RETURN', MESSAGES[reason], { reason, ...details });
}

/** `RT-000123` (D-8). */
export function formatReturnNumber(returnNumber: string | number): string {
  return `RT-${String(returnNumber).padStart(6, '0')}`;
}

/** "RT-000012", "rt12" → 12; null for any other text (a bare number is read as a GR number). */
export function returnNumberOf(search: string): string | null {
  const match = /^RT-?0*([0-9]{1,18})$/i.exec(search.trim());
  return match ? match[1]! : null;
}

/** Per pack of a receipt line (draft, preview only): rate, its discount and tax share, charges not refunded, value. */
export interface ReturnPerPack { rate: string; discount: string; tax: string; charges_not_refunded: string; return_value: string }

export interface PurchaseReturnDraftLine {
  goods_receipt_line_id: string;
  line_no: number;
  item: { id: string; item_code: string; item_name: string; base_uom: string };
  brand: { id: string; name: string };
  pack: { id: string; pack_uom_name: string; conversion_factor: string };
  pack_quantity: string;
  base_quantity: string;
  returned_pack_quantity: string;
  returnable_pack_quantity: string;
  /** The item's balance at the receipt's location now (base unit). */
  location_balance_base: string;
  per_pack: ReturnPerPack;
  /** item.cost.view: the line's landed unit cost (landed amount ÷ base quantity). */
  landed_unit_cost?: string;
}

export interface PurchaseReturnDraft {
  receipt: {
    id: string; gr_number: string; receipt_date: string; supplier: { id: string; name: string }; location: { id: string; name: string };
    supplier_bill_no: string | null; bill_total: string; amount_paid: string; net_balance: string;
  };
  lines: PurchaseReturnDraftLine[];
}

export interface PurchaseReturnLineView {
  id: string;
  line_no: number;
  goods_receipt_line_id: string;
  item: { id: string; item_code: string; item_name: string; base_uom: string };
  brand: { id: string; name: string };
  pack: { id: string; pack_uom_name: string; conversion_factor: string };
  pack_quantity: string;
  base_quantity: string;
  goods_amount: string;
  discount_amount: string;
  tax_amount: string;
  return_value: string;
  reason: string;
  /** item.cost.view: the landed cost that left stock (cost_value) and the average before / after. */
  cost?: { cost_value: string; avg_before: string | null; avg_after: string };
}

export interface PurchaseReturnView {
  id: string;
  return_number: string;
  return_date: string;
  receipt: { id: string; gr_number: string; receipt_date: string; supplier_bill_no: string | null };
  supplier: { id: string; name: string };
  location: { id: string; name: string };
  lines: PurchaseReturnLineView[];
  goods_amount: string;
  discount_amount: string;
  tax_amount: string;
  return_value: string;
  /** The bill's net balance after every return up to and including this one (balance − returns; below 0 = supplier owes us). */
  bill_net_balance_after: string;
  created_by_name: string | null;
  created_role: string;
  created_at: string;
}

export interface PurchaseReturnRow {
  id: string;
  return_number: string;
  return_date: string;
  supplier_id: string;
  supplier_name: string;
  receipt_id: string;
  gr_number: string;
  items_text: string;
  return_value: string;
  reasons_text: string;
  created_by_name: string | null;
  created_role: string;
}

export const PURCHASE_RETURN_SUMMARY_HEADER = 'x-purchase-return-summary';
/** `X-Purchase-Return-Summary`: Σ return value of the current Asia/Karachi month (other filters applied). */
export interface PurchaseReturnSummary { month_total: string }
