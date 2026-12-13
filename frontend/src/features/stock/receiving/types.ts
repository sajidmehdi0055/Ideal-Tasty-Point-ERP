// Mirrors backend/src/inventory/domain/goods-receipt.ts (S-05, ADR-0009; PO
// link S-06, ADR-0010) and the purchase-order, supplier, brand and pack-variant
// shapes this screen reads. Quantities and rates are decimal strings, never
// JSON numbers. Kept inside this feature folder so the Suppliers and Purchase
// Order screens (built in parallel) are not a dependency.

export const MAX_RECEIPT_LINES = 100;
/** supplier_bill_no: trimmed, 1–100 characters, optional (ADR-0009 O-08). */
export const MAX_BILL_NO_CHARS = 100;

export interface GoodsReceiptLineInput {
  item_id: string;
  brand_id: string;
  pack_variant_id: string;
  pack_quantity: string;
  rate: string;
  /** Required on every line of a PO receipt, absent on a direct receipt. */
  purchase_order_line_id?: string;
}

export interface GoodsReceiptInput {
  supplier_id: string;
  location_id: string;
  receipt_date: string;
  supplier_bill_no?: string;
  purchase_order_id?: string;
  lines: GoodsReceiptLineInput[];
  /**
   * PUR-1 (pur-1-contract 9.3, 13.7): the purchaser purchases the Store Keeper
   * ticked (their goods arrived); only with purchase_order_id. Left out when
   * none is ticked.
   */
  purchaser_purchase_ids?: string[];
}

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
  /** ADR-0021 (batch 2) display fields; absent from older servers. */
  item_code?: string;
  item_name?: string;
  base_uom?: string;
  brand_name?: string;
  pack_uom_name?: string;
}

export interface GoodsReceipt {
  id: string;
  supplier_id: string;
  location_id: string;
  receipt_date: string;
  supplier_bill_no: string | null;
  purchase_order_id: string | null;
  /** ADR-0021 (batch 2) display fields; absent from older servers. */
  supplier_name?: string;
  location_name?: string;
  po_number?: string | null;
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
}

// --- Purchase orders (read only here; backend/src/inventory/domain/purchase-order.ts) ---

export const PURCHASE_ORDER_STATUSES = ['ISSUED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED'] as const;
export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];

export const PURCHASE_ORDER_STATUS_LABELS: Record<PurchaseOrderStatus, string> = {
  ISSUED: 'Issued',
  PARTIALLY_RECEIVED: 'Partially received',
  RECEIVED: 'Received',
  CLOSED: 'Closed',
  CANCELLED: 'Cancelled',
};

/** The statuses the receipt transaction accepts (otherwise 409 PO_NOT_OPEN). */
export const OPEN_PO_STATUSES: readonly PurchaseOrderStatus[] = ['ISSUED', 'PARTIALLY_RECEIVED'];

export interface PurchaseOrderLine {
  id: string;
  line_no: number;
  item_id: string;
  brand_id: string;
  pack_variant_id: string;
  ordered_quantity: string;
  rate: string | null;
  received_quantity: string;
  pending_quantity: string;
  excess_quantity: string;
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

// --- Masters (read only here) ---

export interface Supplier {
  id: string;
  name: string;
  contact: string | null;
  type: string;
  active: boolean;
}

export interface Brand {
  id: string;
  name: string;
  active: boolean;
}

export interface PackVariant {
  id: string;
  item_id: string;
  brand_id: string;
  pack_uom_id: string;
  conversion_factor: string;
  active: boolean;
}

/** `X-Receipt-Summary` (first page with `summary=true`): the branch's receipts for the tiles. */
export interface GoodsReceiptCounts {
  total: number;
  this_month: number;
  against_po: number;
  suppliers: number;
  latest: { receipt_date: string; supplier_name: string } | null;
}

/** Server filters of `GET /api/inventory/receipts` (ADR-0021 batch 2). */
export interface GoodsReceiptListQuery {
  origin?: 'po' | 'direct';
  /** PUR-1 Manager link picker (pur-1-contract 6.5): the receipts of one PO, or direct ones from a date. */
  purchase_order_id?: string;
  date_from?: string;
  search?: string;
  limit?: number;
  cursor?: string;
  summary?: boolean;
}
