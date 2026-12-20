// Mirrors `/api/inventory/purchase-returns` (docs/engineering/mahir-4.3-purchase-demand-return-contract.md 5.3).
// Every Rs figure comes from the server (D-10, read from the bill line, never
// recomputed here); decimals are strings, never JSON numbers.
import type { Role } from '../../../lib/auth-types';

/** D-8: reason per line, 1–500 characters. */
export const PURCHASE_RETURN_REASON_MAX = 500;
/** O-4 DEFAULT: quick-pick chips only fill the free-text reason; no coded list. */
export const RETURN_REASON_CHIPS = ['Damaged', 'Expired', 'Wrong item', 'Quality', 'Excess'] as const;

interface Named {
  id: string;
  name: string;
}

export interface ReturnItem {
  id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
}

export interface ReturnPack {
  id: string;
  pack_uom_name: string;
  conversion_factor: string;
}

/** Per pack of the receipt line (D-10): rate − discount + tax; the charges share is shown but not refunded. */
export interface ReturnPerPack {
  rate: string;
  discount: string;
  tax: string;
  charges_not_refunded: string;
  return_value: string;
}

export interface PurchaseReturnDraftLine {
  goods_receipt_line_id: string;
  line_no: number;
  item: ReturnItem;
  brand: Named;
  pack: ReturnPack;
  pack_quantity: string;
  base_quantity: string;
  returned_pack_quantity: string;
  returnable_pack_quantity: string;
  /** The receipt location's balance of the item now (base unit). */
  location_balance_base: string;
  per_pack: ReturnPerPack;
  /** item.cost.view: the receipt line's landed cost per base unit (PKQ-144). */
  landed_unit_cost?: string;
}

/** `GET /api/inventory/purchase-returns/draft?receipt_id=` (purchase.return). */
export interface PurchaseReturnDraft {
  receipt: {
    id: string;
    gr_number: string | number;
    receipt_date: string;
    supplier: Named;
    location: Named;
    supplier_bill_no: string | null;
    bill_total: string;
    amount_paid: string;
    /** The bill's balance net of earlier returns (D-12); below zero = the supplier owes us. */
    net_balance: string;
  };
  lines: PurchaseReturnDraftLine[];
}

export interface PurchaseReturnInput {
  receipt_id: string;
  lines: { goods_receipt_line_id: string; pack_quantity: string; reason: string }[];
}

export interface PurchaseReturnLineView {
  goods_receipt_line_id: string;
  line_no?: number;
  item: ReturnItem;
  brand?: Named;
  pack?: ReturnPack;
  pack_quantity: string;
  base_quantity: string;
  goods_amount: string;
  discount_amount: string;
  tax_amount: string;
  return_value: string;
  reason: string;
  /** item.cost.view: the landed cost that left stock and the item's average before / after (PKQ-144). */
  cost?: { cost_value: string; avg_before: string | null; avg_after: string };
}

export interface PurchaseReturnView {
  id: string;
  /** "RT-000014" */
  return_number: string;
  return_date: string;
  receipt: { id?: string; gr_number: string | number };
  supplier: Named;
  location: Named;
  lines: PurchaseReturnLineView[];
  goods_amount: string;
  discount_amount: string;
  tax_amount: string;
  return_value: string;
  bill_net_balance_after: string;
  created_by_name: string;
}

export interface PurchaseReturnSummary {
  id: string;
  return_number: string;
  return_date: string;
  supplier_name: string;
  gr_number: string | number;
  items_text: string;
  return_value: string;
  reasons_text: string;
  created_by_name: string;
  created_role: Role;
}

/** `X-Purchase-Return-Summary` (with `summary=true`). */
export interface PurchaseReturnTotals {
  month_total: string;
}

export interface PurchaseReturnListQuery {
  supplier_id?: string;
  date_from?: string;
  date_to?: string;
  search?: string;
  limit?: number;
  cursor?: string;
  summary?: boolean;
}
