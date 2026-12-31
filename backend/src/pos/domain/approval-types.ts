/**
 * POS-5 answer shapes (docs/engineering/pos-5-contract.md 6.2, the contract;
 * the frontend copies them into src/features/pos/types.ts). Money is a
 * decimal string; times are ISO strings (UTC, microseconds), as POS-2 … POS-4.
 */
import type { Money, OrderType } from './order-types.js';
import type { CounterCustomer, MethodKind, TaxSetting } from './pay-types.js';
import type { RiderHandoverBrief } from './rider-types.js';
import type { TaxLine } from './bill-tax.js';

/** Mahir 1.11 Amendment 1 (contract 13.2): BLACKLIST is a Cashier's blacklist of a customer; it has no order. */
export type ApprovalKind = 'DISCOUNT' | 'CANCEL' | 'REFUND' | 'BLACKLIST';
/** The kinds of an order (POS-5). */
export type OrderApprovalKind = Exclude<ApprovalKind, 'BLACKLIST'>;
export const APPROVAL_KINDS: readonly ApprovalKind[] = ['DISCOUNT', 'CANCEL', 'REFUND', 'BLACKLIST'];
/** Who decides a request of each kind (contract 13.4: BLACKLIST = the code that removes a blacklist; no new permission). */
export const APPROVE_CODE: Readonly<Record<ApprovalKind, string>> = {
  DISCOUNT: 'pos.discount.approve', CANCEL: 'pos.cancel.approve', REFUND: 'pos.refund.approve', BLACKLIST: 'customer.credit.manage',
};
/** Who asks for each kind (BLACKLIST: whoever takes orders; COUNTER_CUSTOMER_ADD is checked by the route). */
export const REQUEST_CODE: Readonly<Record<ApprovalKind, string>> = {
  DISCOUNT: 'pos.discount.request', CANCEL: 'pos.cancel.request', REFUND: 'pos.refund.request', BLACKLIST: 'pos.order.create',
};
export type ApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | 'STALE';
export type CancelStage = 'BEFORE_READY' | 'AFTER_READY' | 'AFTER_DONE';
export type PayKind = MethodKind;

/** The order's money now (read after the lock; for a paid order: its bill's figures and the refunds). */
export interface OrderFigures {
  items_total: Money;
  cancelled_total: Money;
  discount_total: Money;
  delivery_charge: Money;
  tax: (TaxSetting & { amount: Money }) | null;
  bill_total: Money;
  /** Mahir 11.3: `bill_total` when an unpaid order is paid digitally; null with one rate or when paid. */
  digital_total: Money | null;
  refunded_total: Money;
  refundable: Money;
}

export interface Discount {
  id: string; line_id: string | null; line_label: string | null;
  kind: 'AMOUNT' | 'PERCENT'; value: Money; base_amount: Money; amount: Money;
  counted_amount: Money;
  reason: string; requested_by_name: string; approved_by_name: string | null; approval_request_number: number | null;
  status: 'ACTIVE' | 'REMOVED'; removed_by_name: string | null; removed_at: string | null; remove_reason: string | null; created_at: string;
}

export interface CancellationLine {
  line_id: string; line_no: number; kind: 'ITEM' | 'DEAL' | 'DEAL_PART'; label: string; quantity: number; amount: Money;
  stage: CancelStage; needs_seen: boolean; seen_by_name: string | null; seen_at: string | null; spare_id: string | null;
}
export interface Cancellation {
  id: string; scope: 'LINES' | 'ORDER'; reason: string; amount: Money; kept_as_spare: number;
  requested_by_name: string; approved_by_name: string | null; approval_request_number: number | null;
  refund_number: number | null; created_at: string;
  lines: CancellationLine[];
}

/** PKQ-69; also the KDS_SPARE live row (no price). */
export interface Spare {
  id: string; department_id: string; menu_item_id: string; menu_item_size_id: string; item_name: string; size_name: string;
  quantity: number; used: number; status: 'OPEN' | 'USED' | 'WASTED'; order_number: number; token_no: number | null;
  created_at: string; closed_by_name: string | null; closed_at: string | null; close_reason: string | null;
}

export interface RefundPartOut {
  part_no: number; method_name: string; method_kind: PayKind; payout_kind: PayKind; amount: Money; reference: string | null;
  /** Left out without customer.view (POS-3 credit view). */
  customer?: { id: string; name: string; phone: string } | null;
}
export interface RefundBrief {
  id: string; refund_number: number; amount: Money; tax_amount: Money; reason: string; refunded_by_name: string;
  approved_by_name: string | null; created_at: string; business_date: string;
  /** Mahir 11.3: the part of `tax_amount` at the digital rate; null for a bill of one rate. */
  digital_tax_amount: Money | null;
}
export interface Refund extends RefundBrief {
  bill_id: string; bill_number: number; order_id: string; order_number: number; token_no: number | null;
  counter_name: string | null;
  approval_request_number: number | null; parts: RefundPartOut[]; cancellation: Cancellation | null;
  bill_total: Money; refunded_total: Money; refundable: Money;
  /** Mahir 11.3: `tax_amount` per rate; the bill's number as printed. */
  tax_lines: TaxLine[]; bill_label: string;
}

/** Request bodies (also the request's `action`). */
export interface DiscountInput {
  line_id: string | null; kind: 'AMOUNT' | 'PERCENT'; value: Money; reason: string; expected_amount: Money;
  printed_bill_ack?: boolean;
}
export interface CancelLineInput { line_id: string; quantity: number }
export interface CancelInput {
  scope: 'LINES' | 'ORDER'; lines?: CancelLineInput[]; reason: string; expected_amount: Money;
  printed_bill_ack?: boolean;
  /** Master addition (20 c): required when a cancelled line is AFTER_DONE or the order is out with a rider; refused otherwise. */
  food_came_back?: boolean;
}
export interface RefundPartInput { payment_id: string; amount: Money; payout_kind?: PayKind; reference?: string | null }
export interface RefundInput {
  parts: RefundPartInput[]; reason: string; expected_refundable: Money;
  cancel?: { scope: 'LINES' | 'ORDER'; lines?: CancelLineInput[]; food_came_back?: boolean } | null;
}

export interface UnpaidBillPrinted { printed_at: string; total: Money }

/** The `action` of a BLACKLIST request (contract 13.3 3: the same text as `reason`). */
export interface BlacklistAction { reason: string }

export interface ApprovalRequest {
  id: string; request_number: number; kind: ApprovalKind; status: ApprovalStatus;
  /** Null for a BLACKLIST request (no order). */
  order: { id: string; order_number: number; token_no: number | null; order_type: OrderType; table_name: string | null; counter_name: string } | null;
  /** Mahir 1.11 Amendment 1: the customer of a BLACKLIST request; null for the order kinds. */
  customer: { id: string; name: string; phone: string } | null;
  bill_number: number | null;
  /** Mahir 11.3: the bill's number as printed. */
  bill_label: string | null;
  shift_counter_name: string | null;
  requested_by_name: string; reason: string; created_at: string;
  action: DiscountInput | CancelInput | RefundInput | BlacklistAction;
  summary: string;
  unpaid_bill_printed: UnpaidBillPrinted | null;
  amount: Money;
  bill_total_before: Money; bill_total_after: Money;
  decided_by_name: string | null; decided_at: string | null; decision_note: string | null;
  now?: {
    stale: boolean; figures: OrderFigures; drawer: Money | null;
    lines: { line_id: string; label: string; stage: CancelStage }[];
    unpaid_bill_printed: UnpaidBillPrinted | null;
  } | {
    /** BLACKLIST (contract 13.4): the customer as he is now (the Counter's credit-free shape). */
    stale: boolean; customer: CounterCustomer;
  };
}
/**
 * PosOrder.approval_request (and the request in 409 APPROVAL_PENDING) for a caller who is neither the requester nor
 * a holder of the kind's approve code (21.6, Security MINOR-3, Master decision): no amount, action, reason or figures.
 */
export type ApprovalRequestRef = Pick<ApprovalRequest, 'id' | 'request_number' | 'kind' | 'status' | 'requested_by_name' | 'created_at'>;

/** The reduced Cashier shape of a waiting request (day close; no amount, action, reason or figures). */
export interface PendingApprovalBrief {
  id: string; request_number: number; kind: ApprovalKind; order_number: number; token_no: number | null;
  requested_by_name: string; created_at: string; own: boolean;
}

export interface RefundReceipt {
  kind: 'REFUND'; duplicate: boolean; printed_at: string; header: string | null; footer: string | null;
  refund_number: number; bill_number: number; bill_label: string; order_number: number; token_no: number | null;
  lines: { label: string; quantity: number }[];
  parts: { method_name: string; amount: Money; reference: string | null; customer_name: string | null }[];
  amount: Money; tax_amount: Money; reason: string; refunded_by_name: string; approved_by_name: string | null; counter_name: string | null;
  /** Mahir 11.3: `tax_amount` per rate. */
  tax_lines: TaxLine[];
  credit?: { customer_name: string; outstanding_after: Money; advance_after: Money } | null;
}

export interface RiderWriteoff {
  id: string; writeoff_number: number; rider: { id: string; name: string }; business_date: string;
  handovers: RiderHandoverBrief[]; change: { slip_id: string; slip_number: number; amount: Money }[];
  orders_total: Money; change_total: Money; total: Money; reason: string; written_by_name: string; created_at: string;
  before_due_confirmed: boolean;
}
export interface RiderDebtPayment {
  id: string; payment_number: number; rider: { id: string; name: string }; amount: Money; note: string | null;
  received_by_name: string; counter_name: string; created_at: string; debt_after: Money;
}
export interface RiderDebtReceipt {
  kind: 'RIDER_DEBT'; duplicate: boolean; printed_at: string; header: string | null; footer: string | null;
  payment_number: number; rider_name: string; amount: Money; debt_after: Money; received_by_name: string; counter_name: string;
}

/** GET /api/pos/start: what the caller does (6.3). */
export type ActionMode = 'DIRECT' | 'REQUEST' | null;
