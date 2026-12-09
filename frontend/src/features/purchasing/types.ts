// Types mirror the backend contract on main exactly (S-03 Supplier / Purchase
// Record / Rate Comparison, S-06 Purchase Order, ADR-0010):
// backend/src/inventory/domain/{supplier,purchase-record,purchase-order,brand,pack-variant}.ts.
// Quantities and rates are decimal strings end to end — never JSON numbers.

export const SUPPLIER_TYPES = ['CASH', 'CREDIT'] as const;
export type SupplierType = (typeof SUPPLIER_TYPES)[number];

export interface Supplier {
  id: string;
  name: string;
  contact: string | null;
  type: SupplierType;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Brand {
  id: string;
  name: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface PackVariant {
  id: string;
  item_id: string;
  brand_id: string;
  pack_uom_id: string;
  conversion_factor: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

// --- Purchase Record (S-03) — create-only, no edit or void endpoint exists. ---

export interface PurchaseRecordInput {
  supplier_id: string;
  item_id: string;
  brand_id: string;
  pack_variant_id: string;
  quantity: string;
  rate: string;
  purchase_date: string;
}

export interface PurchaseRecord extends PurchaseRecordInput {
  id: string;
  created_at: string;
}

export interface RateComparisonQuery {
  item_id: string;
  brand_id: string;
  pack_variant_id: string;
}

export interface SupplierRateBreakdownEntry {
  supplier_id: string;
  supplier_name: string;
  purchase_count: number;
  latest_rate: string;
  average_rate: string;
}

/** Every stat that cannot be computed yet (fewer than 1–3 records) is `null`. */
export interface RateComparisonResult {
  item_id: string;
  brand_id: string;
  pack_variant_id: string;
  records_considered: number;
  current_rate: string | null;
  previous_rate: string | null;
  average_rate_last_3: string | null;
  current_rate_per_base_uom: string | null;
  percentage_change: string | null;
  supplier_breakdown: SupplierRateBreakdownEntry[];
}

// --- Purchase Order (S-06, ADR-0010) ---

export const PURCHASE_ORDER_STATUSES = ['ISSUED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED'] as const;
export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];

/** Server limit per PO (`MAX_PURCHASE_ORDER_LINES`). */
export const MAX_PURCHASE_ORDER_LINES = 100;
/** Server limit for a cancel / close reason. */
export const REASON_MAX_LENGTH = 500;

export interface PurchaseOrderLineInput {
  item_id: string;
  brand_id: string;
  pack_variant_id: string;
  ordered_quantity: string;
  /** Optional estimate (O-04); the actual rate is entered on the receipt. */
  rate?: string;
}

export interface PurchaseOrderInput {
  supplier_id: string;
  order_date: string;
  lines: PurchaseOrderLineInput[];
}

/** Edit (only while ISSUED): nonempty subset; `lines` replaces the whole line set as a new revision. */
export interface PurchaseOrderPatch {
  supplier_id?: string;
  order_date?: string;
  lines?: PurchaseOrderLineInput[];
}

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
