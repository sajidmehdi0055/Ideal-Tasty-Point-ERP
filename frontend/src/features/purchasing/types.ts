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

/**
 * ADR-0021: every pack variant response carries the names the screens show
 * (item, base unit, brand, pack unit, with their active flags).
 */
export interface PackVariantView extends PackVariant {
  item_code: string;
  item_name: string;
  base_uom: string;
  item_active: boolean;
  brand_name: string;
  brand_active: boolean;
  pack_uom_name: string;
  pack_uom_active: boolean;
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

/** ADR-0021: list and create answers carry supplier, item, brand and pack names. */
export interface PurchaseRecordView extends PurchaseRecord {
  supplier_name: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  brand_name: string;
  pack_uom_name: string;
  conversion_factor: string;
}

/** `X-Purchase-Summary` of `GET /purchases?summary=true`: whole-history figures of the branch. */
export interface PurchaseSummary {
  record_count: number;
  item_count: number;
  pack_variant_count: number;
  supplier_count: number;
  latest: { purchase_date: string; rate: string } | null;
}

export interface PurchaseListQuery {
  supplier_id?: string;
  item_id?: string;
  date_from?: string;
  date_to?: string;
  /** Item name or code, supplier, brand or pack unit (server, case-insensitive). */
  search?: string;
  cursor?: string;
  limit?: number;
  summary?: boolean;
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
  /** PUR-1 (pur-1-contract 9.1): optional assignee on create; needs po.assign besides po.manage. */
  assigned_purchaser_id?: string;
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

/** ADR-0021: PO lines in every PO answer carry item, brand and pack names. */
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

/**
 * PUR-1 (pur-1-contract 9.1): the PO's purchaser. Absent from a server
 * before PUR-1 (treated as "no purchaser").
 */
export interface PurchaseOrderAssignment {
  assigned_purchaser_id?: string | null;
  assigned_purchaser_name?: string | null;
  assigned_at?: string | null;
}

/** Every PO detail answer (get, create, edit, cancel, close, assign). */
export interface PurchaseOrderView extends Omit<PurchaseOrder, 'lines'>, PurchaseOrderAssignment {
  supplier_name: string;
  lines: PurchaseOrderLineView[];
}

/** `X-Purchase-Order-Summary`: the branch's POs per status. */
export type PurchaseOrderStatusCounts = Record<PurchaseOrderStatus, number>;

export interface PurchaseOrderListQuery {
  status?: PurchaseOrderStatus;
  supplier_id?: string;
  date_from?: string;
  date_to?: string;
  /** PO number or supplier name (server, case-insensitive). */
  search?: string;
  /** PUR-1 (9.1): one purchaser's orders, or assigned / not assigned. */
  purchaser_id?: string;
  assigned?: 'yes' | 'no';
  cursor?: string;
  limit?: number;
  summary?: boolean;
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
  /** PUR-1 (9.1); absent from a server before PUR-1. */
  assigned_purchaser_id?: string | null;
  assigned_purchaser_name?: string | null;
}
