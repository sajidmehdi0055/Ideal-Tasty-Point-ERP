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
  /** Mahir 4.2 (contract 5.1): sent only by a `purchase.view` holder; absent → the server saves a zero bill. */
  bill?: PurchaseBillInput;
}

// --- Mahir 4.2 purchase bill (docs/engineering/mahir-4.2-purchase-bill-contract.md 5.1–5.4) ---

export const DISCOUNT_TYPES = ['AMOUNT', 'PERCENT'] as const;
export type DiscountType = (typeof DISCOUNT_TYPES)[number];

export const PAYMENT_METHODS = ['CASH', 'BANK', 'CHEQUE', 'CARD'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
/** The method of a whole payment: its only part's, or PARTS when it has several (Mahir 10.4a). */
export type ShownPaymentMethod = PaymentMethod | 'PARTS';
export const PAYMENT_METHOD_LABELS: Record<ShownPaymentMethod, string> = { CASH: 'Cash', BANK: 'Bank transfer', CHEQUE: 'Cheque', CARD: 'Card', PARTS: 'Hisson mein' };

// --- Mahir 10.4a (docs/engineering/mahir-10.4-purchase-stock-entries-contract.md 2): the parts of a supplier payment or
// of the money given at receiving, exactly as backend/src/inventory/domain/payment-parts.ts ---

export type CashSource = 'COUNTER' | 'OFFICE';
export const CASH_SOURCE_LABELS: Record<CashSource, string> = { COUNTER: 'Galla', OFFICE: 'Office cash' };
export const MAX_PAYMENT_PARTS = 10;
export type PaymentState = 'WAITING_APPROVAL' | 'REJECTED' | 'CHEQUE_TO_CLEAR' | 'BOUNCED' | 'COUNTED' | 'REVERSAL_WAITING' | 'REVERSED';

export interface PaymentPartInput {
  amount: string;
  method: PaymentMethod;
  /** CASH only. */
  cash_from?: CashSource;
  /** Every other method. */
  account_id?: string;
  reference?: string;
}

/** An active account of the branch money can lie in. ONLINE = a wallet, only for a transfer. */
export interface MoneyAccount {
  id: string;
  name: string;
  kind: 'BANK' | 'ONLINE';
  account_last4: string | null;
}

export interface PaymentPart {
  /** Of a record before slice 10.4a: the payment's or bill's own id. */
  id: string;
  part_no: number;
  amount: string;
  method: PaymentMethod;
  /** null on every other method, and on cash written before slice 10.4a. */
  cash_from: CashSource | null;
  /** The account's name on the day of the payment; null for cash and where an old record named none. */
  account_name: string | null;
  reference: string | null;
  /** This part's own state: a waiting cheque leaves the other parts counted. */
  state: PaymentState;
  counted_on: string | null;
  cheque: { outcome: 'CLEARED' | 'BOUNCED'; reason: string | null; by: string | null; at: string } | null;
}

export const PAYMENT_STATUSES = ['UNPAID', 'PARTLY', 'PAID'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
/** Mahir 4.4 (contract 7, picture Opening): what was given at receiving. A later payment never belongs to a bill (PKQ-157). */
export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = { UNPAID: 'Us waqt kuch nahi diya', PARTLY: 'Us waqt kuch diya', PAID: 'Us waqt poora diya' };

/** Mahir 4.4 (contract 5), 10.4a: the cheques given at receiving: TO_CLEAR while one waits, else CLEARED if one cleared; null without any. */
export type ChequeState = 'TO_CLEAR' | 'CLEARED' | 'BOUNCED';

/** D-7: at most 5 files per bill, JPEG / PNG / WebP / PDF, each ≤ 5 MiB. */
export const MAX_BILL_FILES = 5;
export const MAX_BILL_FILE_BYTES = 5 * 1024 * 1024;
export const BILL_FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;

/** `bill` of `POST /api/inventory/receipts`: Rs as decimal strings (≤ 2 decimals); the parts add up to `amount_paid`, none when it is 0. */
export interface PurchaseBillInput {
  discount_type: DiscountType;
  discount_value: string;
  tax_amount: string;
  other_charges: string;
  amount_paid: string;
  payments: PaymentPartInput[];
}

/** A saved bill file (`purchase.view`). */
export interface BillFile {
  id: string;
  media_type: string;
  size_bytes: number;
  created_at: string;
  uploaded_by_name: string;
}

/** The receipt's bill (`purchase.view` only; the key is absent otherwise). */
export interface PurchaseBillView {
  id: string;
  /** The GR no (D-1); shown as `GR-000123` by `formatGrNumber`. */
  gr_number: string | number;
  items_amount: string;
  discount_type: DiscountType;
  discount_value: string;
  discount_amount: string;
  tax_amount: string;
  other_charges: string;
  bill_total: string;
  amount_paid: string;
  /** Mahir 10.4a: every part of the money given at receiving; empty when nothing was given. */
  payments: PaymentPart[];
  payment_status: PaymentStatus;
  cheque_state?: ChequeState | null;
  balance: string;
  files: BillFile[];
  /** Mahir 4.3 (contract 5.4, D-12): Σ return values of this bill, and balance − returned (below zero = the supplier owes us). */
  returned_value?: string;
  net_balance?: string;
}

/** A line's part of the bill (`purchase.view`). The tax share is kept apart and is not in the landed amount (PKQ-118). */
export interface BillLineShares {
  discount_share: string;
  tax_share: string;
  charges_share: string;
  /** Mahir 4.4: only with `item.cost.view`. */
  landed_amount?: string;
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
  /**
   * Mahir 4.1 (contract 5.5): the line's effect on the item's average cost,
   * per base unit. Sent only to an `item.cost.view` holder (absent otherwise).
   */
  cost?: GoodsReceiptLineCost;
  /** Mahir 4.2: pack_quantity × rate (contract 5.2); absent from older servers. */
  amount?: string;
  /** Mahir 4.2: the line's discount / tax / charges shares and landed amount (`purchase.view`). */
  bill_shares?: BillLineShares;
  /** Mahir 4.3 (contract 5.4): packs already returned to the supplier; absent from older servers. */
  returned_pack_quantity?: string;
}

export interface GoodsReceiptLineCost {
  /** Mahir 4.2: the landed unit cost (line value ÷ base quantity of the history row). */
  unit_rate: string;
  avg_before: string | null;
  avg_after: string;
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
  /** Mahir 4.2 (contract 5.2): the bill, `purchase.view` only. */
  bill?: PurchaseBillView;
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
  /** Mahir 4.2 (contract 5.2), `purchase.view` only; absent for receipts saved before 4.2. */
  gr_number?: string | number;
  bill_total?: string;
  payment_status?: PaymentStatus;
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
  date_from?: string;
  search?: string;
  limit?: number;
  cursor?: string;
  summary?: boolean;
}
