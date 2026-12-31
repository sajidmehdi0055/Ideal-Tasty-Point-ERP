/**
 * The day-close report shape (docs/engineering/pos-5-contract.md 9.1, the
 * contract; the frontend copies it). Money is a decimal string.
 */
import type { OrderType } from './order-types.js';
import type { TaxGroup } from './tax-split.js';
import type { ApprovalKind, ApprovalStatus, Cancellation, Discount, Refund, RiderWriteoff, Spare } from './approval-types.js';

type Money = string;

export interface SalesRow {
  orders: number;                // sold (not cancelled whole), billed or with a rider
  orders_cancelled: number;      // cancelled whole
  orders_open: number;           // OPEN day only: not yet paid, not with a rider
  gross_items: Money;            // Σ items as sent
  cancelled: Money;              // before payment (incl. orders cancelled whole)
  discounts: Money; delivery_charges: Money; tax: Money;
  sales_total: Money;            // Σ bill totals + unpaid hand-overs' amounts (5.7)
  with_rider_unpaid: Money;      // carried: in sales, money not yet received (as at as_at)
  due_unpaid: Money;             // in sales, waiting in Due orders (UI Counter 7), as at as_at
  written_off: Money;            // in sales, written off with the rider (never a hand-over paid before), as at as_at
}
export interface DayReport {
  day: { id: string; business_date: string; status: 'OPEN' | 'CLOSED'; opened_at: string; closed_at: string | null;
         opened_by_name: string; closed_by_name: string | null; as_at: string };          // as_at = closed_at, else now
  sales: { total: SalesRow; by_counter: (SalesRow & { counter_id: string; counter_name: string })[];
           by_cashier: (SalesRow & { user_id: string; name: string })[];               // who took the order (taken_by)
           by_order_type: (SalesRow & { order_type: OrderType })[];
           refunds_today: Money; sales_less_refunds: Money };                          // labelled: refunds of bills up to 7 days old (PKQ-67)
  money: {
    by_method: { method_id: string; method_name: string; kind: 'CASH' | 'CARD' | 'ONLINE' | 'CREDIT' | 'BANK';
                 received: Money; refunded: Money; net: Money; parts: number; from_riders: Money }[];   // bills of this day (cash basis)
    refunded_as_cash: { method_name: string; kind: 'CARD' | 'ONLINE' | 'BANK'; amount: Money; count: number }[];   // "Card/JazzCash/bank refunded as cash" (PKQ-66, 1.9 D-8)
    rider_debt_received: { rider_id: string; name: string; amount: Money; count: number }[];             // PKQ-70: cash of this day
    collections: { method_name: string; kind: string; amount: Money; count: number }[];
    tax_collected: Money;                                                                // Σ bills' tax − Σ refunds' tax of the day
    /** Mahir 11.3: tax_collected per rate and what was sold at it, bills less refunds; empty without tax. */
    tax_by_rate: { tax_group: TaxGroup | null; rate: string; sale_before_tax: Money; tax: Money }[];
    shifts: { shift_id: string; counter_name: string; cashier_name: string; status: 'OPEN' | 'CLOSED';
              opening_float: Money; cash_sales: Money; cash_collections: Money; cash_in: Money; cash_out: Money;
              rider_change_out: Money; rider_change_back: Money; rider_debt_received: Money; cash_refunds: Money;
              expected_cash: Money; counted_cash: Money | null; difference: Money | null; close_note: string | null;
              closed_by_name: string | null; reviewed_by_name: string | null; reviewed_at: string | null; review_note: string | null;   // review as at as_at (MINOR A)
              cash_out_expense: Money; cash_out_handover: Money; cash_out_other: Money; expense_corrections: Money }[];   // Mahir 1.10: cash_out = expense + handover + other
    expenses_by_head: { head_id: string; head_name: string; count: number; net: Money }[];   // Mahir 1.10 (D-12): net of corrections, as at as_at
    handovers_by_receiver: { user_id: string; name: string; count: number; amount: Money }[];
    cash_total: { expected: Money; counted: Money | null; difference: Money | null };
  };
  actions: {
    discounts: (Discount & { order_number: number; token_no: number | null;
                 unpaid_bill_printed: { printed_at: string; total: Money } | null })[];   // flag "discount after unpaid bill printed" (M-3)
    cancellations: (Cancellation & { order_number: number; token_no: number | null;
                     unpaid_bill_printed: { printed_at: string; total: Money } | null;   // flag "cancelled after unpaid bill printed" (N-1; unpaid orders only)
                     with_rider: { rider_id: string; rider_name: string; amount_due: Money } | null })[];   // "cancelled while out with Imran, slip Rs 1,000" (its hand-over CANCELLED by it)
    delivery_charge_changes: { order_number: number; area_name: string; old_charge: Money; new_charge: Money; reason: string;
                               changed_by_name: string; changed_at: string;
                               unpaid_bill_printed: { printed_at: string; total: Money } | null }[];   // flag on a decrease after a print (N-1)
    refunds: Refund[];
    spares: Spare[];                       // kept, used, wasted; wasted = "Unused spare (counted as wastage)"
    rider_writeoffs: RiderWriteoff[];
    /** order_number null for a BLACKLIST request (Mahir 1.11 Amendment 1: no order). */
    approvals: { request_number: number; kind: ApprovalKind; order_number: number | null; amount: Money; reason: string; status: ApprovalStatus;
                 requested_by_name: string; decided_by_name: string | null; created_at: string; decided_at: string | null; decision_note: string | null }[];
    totals: { discounts: Money; discounts_after_unpaid_print: number; cancellations_after_unpaid_print: number;
              charge_reductions_after_unpaid_print: number; cancelled_before_payment: Money; unused_spares: Money;   // wastage = unused spares only
              refunds: Money; refunded_as_cash: Money; charge_reductions: Money; written_off: Money };
  };
  items: { lines: { menu_item_id: string; menu_item_size_id: string; kind: 'ITEM' | 'DEAL' | 'DEAL_PART'; item_name: string; size_name: string;
                    sold: number; cancelled: number; net_quantity: number; net_value: Money }[] };   // DEAL_PART: quantities only ("in deals")
  outstanding: {
    riders: { rider_id: string; name: string; orders_out: number; orders_due: Money; change_out: Money; total: Money; debt: Money }[];   // as at as_at; debt = write-offs − debt payments (PKQ-70)
    riders_total: Money;
    credit: { customers_owing: number; outstanding: Money; customers_advance: number; advance: Money;     // as at as_at
              today: { customer_id: string; name: string; charged: Money; collected: Money; reversed: Money }[] };   // customer.view: names; else totals only
  };
  /** POS-6 (pos-6-contract.md 7.4): the day's first department links, link changes and item department moves (menu_audit). */
  stock_links: StockLinks;
  server_time: string;
}

export interface StockLinks {
  first_links: { department_id: string; department_name: string; location_id: string; location_name: string; at: string; by_name: string }[];
  link_changes: { department_id: string; department_name: string; from_location_name: string | null; to_location_name: string | null; at: string; by_name: string }[];
  item_moves: { menu_item_id: string; item_name: string; from_department_name: string; to_department_name: string; at: string; by_name: string }[];
}
