/**
 * POS-3 answer shapes (docs/engineering/pos-3-contract.md 6.2, 10.2; the
 * frontend copies them into src/features/pos/types.ts). Money is a decimal
 * string; times are ISO strings (UTC, microseconds), as POS-2.
 */
import type { Money, OrderType } from './order-types.js';
import type { TaxMode } from './bill-math.js';

export type PaymentState = 'UNPAID' | 'APPROVAL_PENDING' | 'PAID';
export type MethodKind = 'CASH' | 'CARD' | 'ONLINE' | 'CREDIT';

export interface TaxSetting { mode: TaxMode; rate: Money; label: string }
export interface BillSettings { tax: TaxSetting | null; receipt_header: string | null; receipt_footer: string | null }

export interface PaymentMethod { id: string; name: string; kind: MethodKind; reference_required: boolean; sort_order: number; active: boolean }

export interface BillPayment {
  part_no: number; method_id: string; method_name: string; method_kind: MethodKind; amount: Money;
  reference: string | null; tendered: Money | null; change_due: Money | null;
  /** Left out for a caller without `customer.view` (MINOR-3). */
  customer?: { id: string; name: string; phone: string } | null;
}
export interface Bill {
  id: string; bill_number: number; status: 'PAID';
  order_id: string; order_number: number; token_no: number | null; order_type: OrderType;
  business_day_id: string; shift_id: string; counter_name: string; paid_by: string; paid_by_name: string;
  approved_by_name: string | null;
  subtotal: Money; discount_total: Money; tax: (TaxSetting & { amount: Money }) | null; total: Money;
  payments: BillPayment[]; change_due: Money; reprint_count: number; paid_at: string;
}

export interface CreditRequestPart { method_name: string; method_kind: MethodKind; amount: Money; tendered: Money | null; reference: string | null }
export interface CreditRequest {
  id: string; request_number: number; order_id: string; order_number: number; token_no: number | null; table_name: string | null;
  customer: { id: string; name: string; phone: string };
  shift_id: string; counter_name: string; requested_by_name: string;
  bill_total: Money; credit_amount: Money;
  outstanding_before: Money; advance_before: Money;
  credit_limit: Money; over_by: Money;
  parts: CreditRequestPart[];
  note: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  decided_by_name: string | null; decided_at: string | null; decision_note: string | null;
  cancel_reason: 'PAID_OTHERWISE' | 'WITHDRAWN' | null; bill_id: string | null; created_at: string;
}

/**
 * A credit request as a caller without `customer.view` sees it (contract 6.2 note,
 * security review MINOR-3): which request and its state, no customer and no figures.
 */
export type CreditRequestRef = Pick<CreditRequest, 'id' | 'request_number' | 'status'>;

export interface CustomerRow {
  id: string; name: string; phone: string; credit_allowed: boolean; credit_limit: Money; active: boolean;
  outstanding: Money; advance: Money;
  available_credit: Money;
  has_opening_balance: boolean;
  opening_balance_allowed: boolean;
  note: string | null;
}
export interface LedgerEntry {
  entry_no: number; kind: 'OPENING' | 'CHARGE' | 'COLLECTION'; amount: Money;
  balance_after: Money;
  bill_number: number | null; order_number: number | null; collection_number: number | null; credit_request_number: number | null;
  note: string | null; created_by_name: string; created_at: string;
}
export interface Collection {
  id: string; collection_number: number; customer: { id: string; name: string; phone: string };
  method_name: string; method_kind: Exclude<MethodKind, 'CREDIT'>; amount: Money; reference: string | null;
  tendered: Money | null; change_due: Money | null; note: string | null;
  received_by_name: string; counter_name: string; outstanding_after: Money; advance_after: Money; created_at: string;
}

export interface ShiftFigures {
  opening_float: Money; cash_sales: Money; cash_collections: Money; cash_in: Money; cash_out: Money;
  expected_cash: Money;
  by_method: { method_id: string; method_name: string; kind: MethodKind; sales: Money; collections: Money; count: number }[];
  sales_total: Money; bill_count: number; credit_total: Money; pending_credit_requests: number;
}
export interface CashEntry {
  id: string; kind: 'FLOAT' | 'SALE' | 'COLLECTION' | 'CASH_IN' | 'CASH_OUT'; amount: Money; reason: string | null;
  bill_number: number | null; collection_number: number | null; created_at: string;
}
export interface ShiftSummary {
  id: string; business_day_id: string; business_date: string; counter_id: string; counter_name: string;
  cashier_id: string; cashier_name: string; status: 'OPEN' | 'CLOSED'; opened_at: string;
  closed_at: string | null; closed_by_name: string | null;
  expected_cash: Money | null; counted_cash: Money | null; cash_difference: Money | null;
  cash_out_total: Money;
  closed_by_id: string | null; reviewed: boolean;
}
export interface ShiftDetail extends ShiftSummary {
  figures: ShiftFigures; entries: CashEntry[]; entries_truncated: boolean;
  close_note: string | null; reviewed_by_name: string | null; reviewed_at: string | null; review_note: string | null;
  server_time: string;
}

export interface ReceiptLine {
  kind: 'ITEM' | 'DEAL' | 'DEAL_PART'; quantity: number;
  name: string; name_ur: string | null; size_name: string; size_name_ur: string | null; part_label: string | null;
  addons: { name: string; name_ur: string | null; unit_price: Money }[];
  unit_price: Money; line_total: Money;
}
export interface Receipt {
  kind: 'RECEIPT' | 'UNPAID_BILL';
  duplicate: boolean; reprint_no: number | null;
  printed_at: string;
  header: string | null; footer: string | null;
  bill_number: number | null;
  order_number: number; token_no: number | null; order_type: OrderType; table_name: string | null;
  customer_name: string | null;
  customer_phone: string | null; delivery_address: string | null;
  counter_name: string; cashier_name: string | null; taken_by_name: string;
  lines: ReceiptLine[];
  subtotal: Money; discount_total: Money; tax: (TaxSetting & { amount: Money }) | null; total: Money;
  payments: { method_name: string; method_kind: MethodKind; amount: Money; reference: string | null;
    tendered: Money | null; change_due: Money | null; customer_name: string | null }[];
  change_due: Money; paid_at: string | null;
  /** Left out for a caller without `customer.view` (MINOR-3): the receipt prints without the credit block. */
  credit?: { customer_name: string; customer_phone: string; outstanding_after: Money; advance_after: Money; approved_by_name: string | null } | null;
}

/**
 * The collection receipt (10.3 "Collection receipt"; the contract names the
 * type without fields, so the backend defines it here, contract 18).
 */
export interface CollectionReceipt {
  kind: 'COLLECTION';
  printed_at: string;
  header: string | null; footer: string | null;
  collection_number: number;
  customer_name: string; customer_phone: string;
  method_name: string; method_kind: Exclude<MethodKind, 'CREDIT'>; amount: Money; reference: string | null;
  tendered: Money | null; change_due: Money | null; note: string | null;
  outstanding_after: Money; advance_after: Money;
  cashier_name: string; counter_name: string; created_at: string;
}

/** The day-close refusal lists (6.11): every answer carries all three. */
export interface DayCloseBlockers<Row> {
  open_orders: { count: number; orders: Row[] };
  unpaid_orders: { count: number; orders: Row[] };
  /**
   * `cash_out_total` is null on another cashier's shift when the caller lacks
   * `pos.shift.manage` (security review N-2): a day closer sees who still has a
   * shift open, not another cashier's cash figures.
   */
  open_shifts: (Omit<ShiftSummary, 'cash_out_total'> & { cash_out_total: Money | null })[];
}
