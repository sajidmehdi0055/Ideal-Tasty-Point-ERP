/**
 * POS-3 answer shapes (docs/engineering/pos-3-contract.md 6.2, 10.2; the
 * frontend copies them into src/features/pos/types.ts). Money is a decimal
 * string; times are ISO strings (UTC, microseconds), as POS-2.
 */
import type { Money, OrderType } from './order-types.js';
import type { CustomerFollowUp, NoContactMark } from './follow-up-calls.js';
import type { TaxMode } from './bill-math.js';
import type { RidersOut } from './rider-types.js';
import type { ApprovalRequest, PendingApprovalBrief, RefundBrief, Spare } from './approval-types.js';
import type { TaxLine } from './bill-tax.js';
import type { TaxGroup } from './tax-split.js';

export type { PaymentState } from './order-types.js';
export type MethodKind = 'CASH' | 'CARD' | 'ONLINE' | 'CREDIT' | 'BANK';

export interface TaxSetting { mode: TaxMode; rate: Money; label: string }
/** Mahir 11.3 (contract 2, 5): `rate` is the cash rate; `digital_rate` = `rate` while one rate is in force. */
export interface TaxRatesSetting extends TaxSetting { digital_rate: Money }
/** Mahir 11.3: the lines a tax invoice prints, as on the original. */
export interface TaxInvoice { authority: string; registered_name: string; registration_no: string }
export interface TaxInvoiceSetting { on: boolean; authority: string | null; registered_name: string | null; registration_no: string | null }
/** What the setup screen may change. */
export interface StoredBillSettings {
  tax: TaxRatesSetting | null; receipt_header: string | null; receipt_footer: string | null;
  bill_mark: string | null; tax_invoice: TaxInvoiceSetting;
}
export interface BillSettings extends StoredBillSettings { next_bill_number: number }
/** What a caller reads: the registered name and number only with pos.bill.setup (else the keys are absent). They print from the bill's own copy. */
export type ReadBillSettings = Omit<BillSettings, 'tax_invoice'> & { tax_invoice: Pick<TaxInvoiceSetting, 'on' | 'authority'> & Partial<TaxInvoiceSetting> };

export interface PaymentMethod {
  id: string; name: string; kind: MethodKind; reference_required: boolean; sort_order: number; active: boolean;
  /** Mahir 11.3: which of the two rates its payments carry (without effect while one rate is in force). */
  tax_group: TaxGroup;
  /** Mahir 1.9 (mahir-1.9-pay-in-bank-contract.md 6, D-7): last 4 letters / digits of a BANK's account number, else null. */
  account_last4: string | null;
  /** The full account number (BANK, else null): only on the setup routes and only for a holder of pos.bill.setup (key absent otherwise). */
  account_no?: string | null;
}

export interface BillPayment {
  /** POS-5 (pos-5-contract.md 20 a): the payment part's id (RefundInput.parts[].payment_id) and what refunds took from it. */
  id: string; refunded: Money;
  part_no: number; method_id: string; method_name: string; method_kind: MethodKind; amount: Money;
  reference: string | null; tendered: Money | null; change_due: Money | null;
  /** Mahir 11.3: the group its money was taxed in; null on a bill of one rate. */
  tax_group: TaxGroup | null;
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
  /** POS-4 (6.2): the delivery line, whether its charge was changed (PKQ-41), the rider receipt that wrote the bill. */
  delivery_charge: Money; delivery_charge_changed: boolean; delivery_area_name: string | null;
  rider_receipt_number: number | null;
  /** POS-5 (6.2): the value cancelled before payment, the discount lines, the refunds of the bill. */
  cancelled_total: Money;
  discounts: { label: string; amount: Money }[];
  refunded_total: Money;
  refunds: RefundBrief[];
  /** Mahir 11.3: `tax.amount` per rate; the number as printed; the tax invoice lines, null when it was off. */
  tax_lines: TaxLine[]; bill_label: string; tax_invoice: TaxInvoice | null;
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

/** Mahir parity 1.2 (mahir-1.2-customer-address-contract.md 2.1, 3): the profile fields of a customer. */
export interface CustomerProfile {
  customer_type: 'INDIVIDUAL' | 'BUSINESS'; alt_phone: string | null; landline: string | null; email: string | null;
  /** YYYY-MM-DD */
  date_of_birth: string | null; city: string | null; ntn: string | null; blacklisted: boolean;
  /** Mahir 1.11 (D-5): why, who and when (ISO) of the blacklist; null when not blacklisted or blacklisted before 1.11. */
  blacklist_reason: string | null; blacklisted_by_name: string | null; blacklisted_at: string | null;
}
/** CRM-4: days as MM-DD. `birthday`: without a year, else it is `date_of_birth`; never both. */
export interface CustomerDays { birthday: string | null; special_days: { name: string; day: string }[] }
export interface CustomerRow extends CustomerProfile {
  /** Mahir 1.11 (D-5): the user who set the blacklist (Customers screen only; the Counter shows the name). */
  blacklisted_by: string | null;
  id: string; name: string; phone: string; credit_allowed: boolean; credit_limit: Money; active: boolean;
  outstanding: Money; advance: Money;
  available_credit: Money;
  has_opening_balance: boolean;
  opening_balance_allowed: boolean;
  note: string | null;
  /** CRM-2: not in the Counter's answers before CRM-6. */
  allergy: string | null; preference: string | null;
  /** Mahir 9.4 (mahir-9.4-groups-levels-contract.md 6): the customer's group while it is active, else null. */
  group: { id: string; name: string } | null;
}

/* ---------- groups, levels and figures (Mahir parity 9.4, contract 3, 6) ---------- */

export type LevelColour = 'AMBER' | 'GREY' | 'BLUE' | 'GREEN';
export interface CustomerLevelRef { id: string; name: string; colour: LevelColour }
/** The level a customer holds now, and until when if no later bill extends it. */
export interface CustomerLevelHeld extends CustomerLevelRef { held_until: string }
/** Orders not cancelled whole (as the Counter's stats); `spend` (all time) only for a holder of customer.credit.manage. */
export interface CustomerFigures { order_count: number; last_order_at: string | null; spend?: Money }
/** `level` and `figures` only with ?figures=true. */
export interface CustomerListRow extends CustomerRow {
  level?: CustomerLevelRef | null;
  /** `list_spend`: only with list=TOP and the right to see a spend (CRM-2). */
  figures?: CustomerFigures & { list_spend?: Money };
  /** CRM-3: only with ?list and ?figures, for who manages the follow-up calls. */
  follow_up?: CustomerFollowUp;
}
/** GET /api/pos/customers/:id: the last ledger rows, the waiting credit requests, his level with its end, his figures. */
export interface CustomerDetail extends CustomerRow {
  ledger: LedgerEntry[]; pending_credit_requests: CreditRequest[]; level: CustomerLevelHeld | null; figures: CustomerFigures;
  /** CRM-3: "do not contact"; the open follow-up call only for who manages them. */
  no_contact: NoContactMark | null; open_call?: { id: string; due_date: string } | null;
  /** CRM-4: the named days only for who manages the calls. */
  birthday: CustomerDays['birthday']; special_days?: CustomerDays['special_days'];
}
export interface CustomerLevelRow extends CustomerLevelRef {
  rank: number; min_spend: Money; min_orders: number; window_days: number; hold_days: number; active: boolean;
  created_at: string; updated_at: string;
  /** Customers whose level this is now (a Gold customer counts for Gold only); 0 while switched off. */
  customer_count: number;
}
export interface CustomerLabels { groups: { id: string; name: string }[]; levels: CustomerLevelRef[] }
export interface CustomerExportRow {
  name: string; phone: string; customer_type: CustomerProfile['customer_type']; group_name: string | null; level_name: string | null;
  order_count: number; spend: Money | null; last_order_at: string | null; created_at: string; active: boolean;
  /** CRM-2: the spend of the top buyers' days, only with list=TOP. */
  spend_in_period?: Money;
}

/* ---------- Counter address book (Mahir parity 1.2, contract 3) ---------- */

export interface CustomerAddress {
  id: string; label: 'GHAR' | 'DAFTAR' | 'DOOSRA'; address_text: string; landmark: string | null;
  delivery_area_id: string | null; delivery_area_name: string | null; delivery_area_active: boolean | null;
  active: boolean; created_at: string;
}
/** Orders of the customer, without the orders cancelled whole (Q-3 default). */
export interface CustomerOrderStats { first_order_at: string | null; last_order_at: string | null; order_count: number }
/** What the Counter sees of a customer: never a credit field. */
export interface CounterCustomer extends CustomerProfile {
  id: string; name: string; phone: string; note: string | null; active: boolean;
  /** Active addresses, first address first. */
  addresses: CustomerAddress[];
  stats: CustomerOrderStats;
  /** Mahir 9.4: the active group and the level held now (labels only). */
  group_name: string | null;
  level: { name: string; colour: LevelColour } | null;
}
export interface HistoryOrderLine {
  line_id: string; line_kind: 'ITEM' | 'DEAL' | 'DEAL_PART'; menu_item_id: string; menu_item_size_id: string; deal_part_id: string | null;
  parent_line_id: string | null; item_name: string; size_name: string; quantity: number; unit_price: Money;
  addons: { addon_id: string; name: string; unit_price: Money }[]; instruction: string | null;
}
export interface HistoryOrder {
  order_id: string; order_number: number; created_at: string; order_type: OrderType; items_total: Money;
  /** The bill's amount, or what it would be now (as every order list: delivery charge, discount and tax in it). */
  bill_total: Money; cancelled_whole: boolean;
  /** Mahir 1.3 (6.4): the order's Reference / Token / Car no., else null. */
  order_reference: string | null;
  lines: HistoryOrderLine[];
}
export interface CustomerHistory { stats: CustomerOrderStats; last_orders: HistoryOrder[] }
export interface LedgerEntry {
  entry_no: number; kind: 'OPENING' | 'CHARGE' | 'COLLECTION' | 'REVERSAL'; amount: Money;
  balance_after: Money;
  bill_number: number | null; order_number: number | null; collection_number: number | null; credit_request_number: number | null;
  note: string | null; created_by_name: string; created_at: string;
  /** Mahir 11.3: the bill's number as printed. */
  bill_label: string | null;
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
  /** POS-4 (5.5): cash from riders (part of cash_sales), change given to riders, change back from riders. */
  rider_cash: Money; rider_change_out: Money; rider_change_back: Money;
  /** POS-5 (5.6): cash paid back by refunds (positive), a rider's debt received, the refunds written in the shift. */
  cash_refunds: Money; rider_debt_received: Money;
  refunds_by_method: { method_name: string; kind: string; payout_kind: MethodKind; amount: Money; count: number }[];
  /**
   * Mahir 1.10 (mahir-1.10-top-bar-contract.md 6.4, 8): cash_out split into expenses, cash handovers and other cash out
   * (their sum = cash_out); expense corrections (part of cash_in); expenses per head, net of corrections.
   */
  cash_out_expense: Money; cash_out_handover: Money; cash_out_other: Money; expense_corrections: Money;
  expenses_by_head: ExpenseHeadTotal[];
}
export interface ExpenseHeadTotal { head_id: string; head_name: string; count: number; net: Money }
export interface CashEntry {
  id: string; kind: 'FLOAT' | 'SALE' | 'COLLECTION' | 'CASH_IN' | 'CASH_OUT' | 'RIDER_CHANGE' | 'RIDER_CHANGE_BACK' | 'REFUND' | 'RIDER_DEBT';
  amount: Money; reason: string | null;
  bill_number: number | null; collection_number: number | null; created_at: string;
  /** Mahir 11.3: the bill's number as printed. */
  bill_label: string | null;
  rider_slip_number: number | null; rider_receipt_number: number | null;
  /** POS-5 (5.6). */
  refund_number: number | null; debt_payment_number: number | null; rider_name: string | null;
  /** Mahir 1.10 (6.4): the expense's head name, a handover's receiver, the expense a correction undoes, whether an expense was corrected. */
  expense_head_name: string | null; handover_to_name: string | null; corrects_entry_id: string | null; corrected: boolean;
}

/** Mahir 1.10 (mahir-1.10-top-bar-contract.md 6.1): an expense head of the branch. */
export interface ExpenseHead { id: string; name: string; sort_order: number; active: boolean; created_at: string; updated_at: string }

/** Mahir 1.10 (6.3): one expense of the Expense List. */
export interface ExpenseRow {
  entry_id: string; shift_id: string; business_date: string; counter_name: string; cashier_id: string; cashier_name: string; created_at: string;
  head_id: string; head_name: string; amount: Money; reason: string;
  corrected: { entry_id: string; reason: string; created_at: string } | null;
}
export interface ExpenseTotals { count: number; gross: Money; corrected: Money; net: Money; by_head: ExpenseHeadTotal[] }
export interface ShiftSummary {
  id: string; business_day_id: string; business_date: string; counter_id: string; counter_name: string;
  cashier_id: string; cashier_name: string; status: 'OPEN' | 'CLOSED'; opened_at: string;
  closed_at: string | null; closed_by_name: string | null;
  expected_cash: Money | null; counted_cash: Money | null; cash_difference: Money | null;
  cash_out_total: Money;
  closed_by_id: string | null; reviewed: boolean;
  /** POS-5 (5.6): cash paid back by refunds in the shift (positive). */
  cash_refund_total: Money;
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
  /** Mahir 1.3 (6.4): the order's Reference / Token / Car no., else null ("Ref:" / "Car no.:" line). */
  order_reference: string | null;
  /** Mahir 1.4 (5.4, D-8): a dine-in order's waiter name and covers, else null. */
  waiter_name: string | null; covers: number | null;
  /** Mahir 1.5 (5.3, D-7): the order's bill remark ("Remarks:" line), else null; never the kitchen remark. */
  bill_remark: string | null;
  customer_name: string | null;
  customer_phone: string | null; delivery_address: string | null;
  counter_name: string; cashier_name: string | null; taken_by_name: string;
  /** POS-5 (6.2): quantity = what was left when it was paid (UNPAID_BILL: now); fully cancelled lines left out. */
  lines: ReceiptLine[];
  cancelled_total: Money;
  discounts: { label: string; amount: Money }[];
  subtotal: Money; discount_total: Money; tax: (TaxSetting & { amount: Money }) | null; total: Money;
  payments: { method_name: string; method_kind: MethodKind; amount: Money; reference: string | null;
    tendered: Money | null; change_due: Money | null; customer_name: string | null; tax_group: TaxGroup | null }[];
  change_due: Money; paid_at: string | null;
  /** Left out for a caller without `customer.view` (MINOR-3): the receipt prints without the credit block. */
  credit?: { customer_name: string; customer_phone: string; outstanding_after: Money; advance_after: Money; approved_by_name: string | null } | null;
  /** POS-4 (6.2, 13.3): the delivery line ("(changed)" when true); the rider (UNPAID_BILL of an order OUT, or a bill a rider receipt wrote). */
  delivery_charge: Money; delivery_charge_changed: boolean;
  delivery_area_name: string | null; delivery_area_name_ur: string | null;
  rider_name: string | null;
  /** Build note 19.2 item 17: the rider receipt that paid the bill ("Rider receipt 45"); null otherwise (and on an UNPAID_BILL). */
  rider_receipt_number: number | null;
  /** Mahir 11.3, as on the bill. UNPAID_BILL: the line of the cash total, no label, no invoice; `digital_total`: paid digitally instead (two rates only). */
  tax_lines: TaxLine[]; bill_label: string | null; tax_invoice: TaxInvoice | null; digital_total: Money | null;
  /** The rate of `digital_total` (null with it). */
  digital_rate: string | null;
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
  /** POS-4 (6.10): what is out with riders, branch-wide (any day). */
  riders_out: RidersOut;
  /** Without WITH_RIDER orders (they are in riders_out). */
  unpaid_orders: { count: number; orders: Row[] };
  /** Not a blocker (UI Counter 7, PKQ-378): the day's Due orders stay in Due orders after the close. */
  due_orders: { count: number; amount: Money };
  /**
   * `cash_out_total` is null on another cashier's shift when the caller lacks
   * `pos.shift.manage` (security review N-2): a day closer sees who still has a
   * shift open, not another cashier's cash figures.
   */
  open_shifts: (Omit<ShiftSummary, 'cash_out_total'> & { cash_out_total: Money | null })[];
  /** POS-5 (6.10): every PENDING request of the branch (an approver: the full shape, ≤ 50; a Cashier: the reduced one). */
  pending_approvals: { count: number; requests: ApprovalRequest[] | PendingApprovalBrief[] };
  /** Not a blocker: closed as wasted by the close (5.3). */
  open_spares: { count: number; spares: Spare[] };
}
