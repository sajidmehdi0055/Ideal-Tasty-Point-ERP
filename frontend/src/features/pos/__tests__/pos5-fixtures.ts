import type {
  ApprovalRequest,
  Bill,
  Cancellation,
  DayReport,
  Discount,
  OrderFigures,
  PendingApprovalBrief,
  PosOrder,
  Refund,
  RefundBrief,
  RefundReceipt,
  RiderDebtPayment,
  RiderDebtReceipt,
  RiderWriteoff,
  SalesRow,
  Spare,
} from '../types';
import { createdOrder } from './pos2-fixtures';
import { bill } from './pos3-fixtures';
import { brief, H1, H2 } from './pos4-fixtures';

/**
 * Typed fixtures for POS-5 (docs/engineering/pos-5-contract.md 6.2, 9.1),
 * following the contract's examples: order #1043 (token 23) with 2 × Pizza
 * Large (Rs 1,700, Ready) and Deal 1 (Rs 850, in the kitchen) = Rs 2,550;
 * AR-12 asked by Sana Riaz; REFUND 12 of bill 1201; spare "2 × Chicken
 * Biryani (cancelled #45)"; W-3 of Imran. Server time 2026-12-13 12:00 UTC
 * (17:00 Karachi).
 */
export const FIGURES: OrderFigures = {
  items_total: '2550.00', cancelled_total: '0.00', discount_total: '0.00', delivery_charge: '0.00',
  tax: null, bill_total: '2550.00', refunded_total: '0.00', refundable: '0.00',
};

type Line = PosOrder['lines'][number];
const base = createdOrder().lines[0]!;

function line(overrides: Partial<Line> & Pick<Line, 'id' | 'line_no'>): Line {
  return { ...base, cancelled_quantity: 0, left_quantity: base.quantity, ...overrides };
}

export const PIZZA_LINE = line({
  id: 'l1', line_no: 1, item_name: 'Pizza', item_name_ur: 'پیزا', size_name: 'Large', quantity: 2, left_quantity: 2,
  unit_price: '850.00', addons_unit_total: '0.00', line_total: '1700.00', addons: [], instruction: null,
  status: 'READY', ready_at: '2026-12-13T11:58:00.000Z', ready_by_name: 'Pizza screen', ticket_id: 'tk1', department_id: 'd1',
});
export const DEAL_LINE = line({
  id: 'l2', line_no: 2, kind: 'DEAL', item_name: 'Deal 1', item_name_ur: 'ڈیل ون', size_name: 'Regular', quantity: 1, left_quantity: 1,
  unit_price: '850.00', addons_unit_total: '0.00', line_total: '850.00', addons: [], instruction: null, status: null,
  ticket_id: null, department_id: null, menu_item_id: 'de1', menu_item_size_id: 'de1s',
});
export const DEAL_PIZZA = line({
  id: 'l3', line_no: 3, kind: 'DEAL_PART', parent_line_id: 'l2', part_label: 'Pizza', item_name: 'Fajita Pizza', item_name_ur: null,
  size_name: 'Medium', quantity: 1, left_quantity: 1, unit_price: '0.00', addons_unit_total: '0.00', line_total: '0.00', addons: [],
  instruction: null, status: 'NEW', ticket_id: 'tk1', department_id: 'd1',
});
export const DEAL_DRINK = line({
  id: 'l4', line_no: 4, kind: 'DEAL_PART', parent_line_id: 'l2', part_label: 'Drink', item_name: 'Pepsi', item_name_ur: null,
  size_name: 'Regular', quantity: 1, left_quantity: 1, unit_price: '0.00', addons_unit_total: '0.00', line_total: '0.00', addons: [],
  instruction: null, status: 'READY', ticket_id: 'tk2', department_id: 'd2',
});

/** The unpaid order #1043 (Rs 2,550), nothing cancelled or discounted. */
export function pos5Order(overrides: Partial<PosOrder> = {}): PosOrder {
  return createdOrder({
    items_total: '2550.00', kitchen_status: 'IN_KITCHEN', tickets_total: 2, tickets_ready: 1,
    lines: [PIZZA_LINE, DEAL_LINE, DEAL_PIZZA, DEAL_DRINK],
    figures: FIGURES, discounts: [], cancellations: [], refunds: [], approval_request: null,
    ...overrides,
  });
}

export function discountOf(overrides: Partial<Discount> = {}): Discount {
  return {
    id: 'ds1', line_id: null, line_label: null, kind: 'PERCENT', value: '10.00', base_amount: '2550.00', amount: '255.00', counted_amount: '255.00',
    reason: 'Regular customer', requested_by_name: 'Bilal Khan', approved_by_name: null, approval_request_number: null,
    status: 'ACTIVE', removed_by_name: null, removed_at: null, remove_reason: null, created_at: '2026-12-13T11:59:00.000Z',
    ...overrides,
  };
}

export function cancellationOf(overrides: Partial<Cancellation> = {}): Cancellation {
  return {
    id: 'cx1', scope: 'LINES', reason: 'Customer changed mind', amount: '850.00', kept_as_spare: 1,
    requested_by_name: 'Bilal Khan', approved_by_name: null, approval_request_number: null, refund_number: null, created_at: '2026-12-13T12:01:00.000Z',
    lines: [{ line_id: 'l1', line_no: 1, kind: 'ITEM', label: '1 × Pizza Large', quantity: 1, amount: '850.00', stage: 'AFTER_READY', needs_seen: true, seen_by_name: null, seen_at: null, spare_id: 'sp1' }],
    ...overrides,
  };
}

export function approvalRequest(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    id: 'ar12', request_number: 12, kind: 'DISCOUNT', status: 'PENDING',
    order: { id: 'o9', order_number: 1043, token_no: 23, order_type: 'TAKEAWAY', table_name: null, counter_name: 'POS 2' }, customer: null,
    bill_number: null, shift_counter_name: null, requested_by_name: 'Sana Riaz', reason: 'Regular customer', created_at: '2026-12-13T11:58:00.000Z',
    action: { line_id: null, kind: 'PERCENT', value: '10.00', reason: 'Regular customer', expected_amount: '255.00' },
    summary: '10 % on the order', unpaid_bill_printed: null, amount: '255.00', bill_total_before: '2550.00', bill_total_after: '2295.00',
    decided_by_name: null, decided_at: null, decision_note: null,
    ...overrides,
  };
}

export const NOW_FIGURES: NonNullable<ApprovalRequest['now']> = { stale: false, figures: FIGURES, drawer: null, lines: [], unpaid_bill_printed: null };

export function cancelRequest(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return approvalRequest({
    id: 'ar13', request_number: 13, kind: 'CANCEL',
    action: { scope: 'LINES', lines: [{ line_id: 'l1', quantity: 1 }], reason: 'Customer changed mind', expected_amount: '850.00' },
    summary: '1 × Pizza Large (Ready) · Unpaid bill printed 21:05 for Rs 2,550', reason: 'Customer changed mind', amount: '850.00', bill_total_after: '1700.00',
    unpaid_bill_printed: { printed_at: '2026-12-13T16:05:00.000Z', total: '2550.00' },
    ...overrides,
  });
}

export function refundRequest(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return approvalRequest({
    id: 'ar14', request_number: 14, kind: 'REFUND', bill_number: 1201, shift_counter_name: 'POS 1',
    action: { parts: [{ payment_id: 'p2', amount: '500.00', payout_kind: 'CASH' }], reason: 'Wrong item delivered', expected_refundable: '2550.00' },
    summary: 'Card 500 → cash', reason: 'Wrong item delivered', amount: '500.00', bill_total_before: '2550.00', bill_total_after: '2050.00',
    ...overrides,
  });
}

export const PENDING_BRIEF: PendingApprovalBrief = {
  id: 'ar12', request_number: 12, kind: 'DISCOUNT', order_number: 1043, token_no: 23, requested_by_name: 'Sana Riaz', created_at: '2026-12-13T11:58:00.000Z', own: true,
};

/** Bill 1201 of order #1043 paid Cash 1 050 + Card 1 000 + Credit 500 = 2 550. */
export function paidBill(overrides: Partial<Bill> = {}): Bill {
  return bill({
    subtotal: '2550.00', total: '2550.00', change_due: '0.00',
    payments: [
      { id: 'p1', refunded: '0.00', part_no: 1, method_id: 'm-cash', method_name: 'Cash', method_kind: 'CASH', amount: '1050.00', reference: null, tendered: '1050.00', change_due: '0.00', customer: null },
      { id: 'p2', refunded: '0.00', part_no: 2, method_id: 'm-card', method_name: 'Card', method_kind: 'CARD', amount: '1000.00', reference: '4321', tendered: null, change_due: null, customer: null },
      { id: 'p3', refunded: '0.00', part_no: 3, method_id: 'm-credit', method_name: 'Credit (udhaar)', method_kind: 'CREDIT', amount: '500.00', reference: null, tendered: null, change_due: null, customer: { id: 'cu1', name: 'Ali Traders', phone: '0300-1234567' } },
    ],
    ...overrides,
  });
}

export function paidPos5Order(overrides: Partial<PosOrder> = {}): PosOrder {
  return pos5Order({
    payment_state: 'PAID', kitchen_status: 'DONE', done_at: '2026-12-13T12:10:00.000Z',
    bill: { id: 'b1201', bill_number: 1201, total: '2550.00', paid_at: '2026-12-13T12:00:02.000Z' },
    figures: { ...FIGURES, refundable: '2550.00' },
    ...overrides,
  });
}

export function refundBrief(overrides: Partial<RefundBrief> = {}): RefundBrief {
  return {
    id: 'rf12', refund_number: 12, amount: '500.00', tax_amount: '0.00', reason: 'Wrong item delivered', refunded_by_name: 'Bilal Khan',
    approved_by_name: null, created_at: '2026-12-13T12:15:00.000Z', business_date: '2026-12-13',
    ...overrides,
  };
}

export function refundOf(overrides: Partial<Refund> = {}): Refund {
  return {
    ...refundBrief(),
    bill_id: 'b1201', bill_number: 1201, order_id: 'o9', order_number: 1043, token_no: 23, counter_name: 'POS 1', approval_request_number: null,
    parts: [{ part_no: 1, method_name: 'Cash', method_kind: 'CASH', payout_kind: 'CASH', amount: '300.00', reference: null, customer: null },
      { part_no: 2, method_name: 'Card', method_kind: 'CARD', payout_kind: 'CASH', amount: '200.00', reference: null, customer: null }],
    cancellation: null, bill_total: '2550.00', refunded_total: '500.00', refundable: '2050.00',
    ...overrides,
  };
}

export function refundReceipt(overrides: Partial<RefundReceipt> = {}): RefundReceipt {
  return {
    kind: 'REFUND', duplicate: false, printed_at: '2026-12-13T12:15:00.000Z', header: 'Ideal Tasty Point', footer: 'Thank you! Shukriya',
    refund_number: 12, bill_number: 1201, order_number: 1043, token_no: 23, lines: [{ label: 'Pizza Large', quantity: 1 }],
    parts: [{ method_name: 'Cash', amount: '300.00', reference: null, customer_name: null }, { method_name: 'Credit (udhaar)', amount: '200.00', reference: null, customer_name: 'Ali Traders' }],
    amount: '500.00', tax_amount: '68.97', reason: 'Wrong item delivered', refunded_by_name: 'Bilal Khan', approved_by_name: null, counter_name: 'POS 1',
    credit: { customer_name: 'Ali Traders', outstanding_after: '0.00', advance_after: '0.00' },
    ...overrides,
  };
}

export function spareOf(overrides: Partial<Spare> = {}): Spare {
  return {
    id: 'sp1', department_id: 'd1', menu_item_id: 'a9', menu_item_size_id: 'b9', item_name: 'Chicken Biryani', size_name: 'Regular',
    quantity: 2, used: 0, status: 'OPEN', order_number: 45, token_no: 12, created_at: '2026-12-13T11:50:00.000Z',
    closed_by_name: null, closed_at: null, close_reason: null,
    ...overrides,
  };
}

export function writeoffOf(overrides: Partial<RiderWriteoff> = {}): RiderWriteoff {
  return {
    id: 'w3', writeoff_number: 3, rider: { id: 'r1', name: 'Imran' }, business_date: '2026-12-13', handovers: [brief(H1)],
    change: [{ slip_id: 's17', slip_number: 17, amount: '1000.00' }], orders_total: '1850.00', change_total: '1000.00', total: '2850.00',
    reason: 'Rider did not come back', written_by_name: 'Bilal Khan', created_at: '2026-12-13T13:10:00.000Z', before_due_confirmed: false,
    ...overrides,
  };
}
export { H2 };

export function debtPayment(overrides: Partial<RiderDebtPayment> = {}): RiderDebtPayment {
  return {
    id: 'dp4', payment_number: 4, rider: { id: 'r1', name: 'Imran' }, amount: '200.00', note: null, received_by_name: 'Sana Riaz', counter_name: 'POS 1',
    created_at: '2026-12-13T14:00:00.000Z', debt_after: '450.00',
    ...overrides,
  };
}
export function debtReceipt(overrides: Partial<RiderDebtReceipt> = {}): RiderDebtReceipt {
  return {
    kind: 'RIDER_DEBT', duplicate: false, printed_at: '2026-12-13T14:00:00.000Z', header: 'Ideal Tasty Point', footer: null,
    payment_number: 4, rider_name: 'Imran', amount: '200.00', debt_after: '450.00', received_by_name: 'Sana Riaz', counter_name: 'POS 1',
    ...overrides,
  };
}

function sales(overrides: Partial<SalesRow> = {}): SalesRow {
  return {
    orders: 40, orders_cancelled: 1, orders_open: 0, gross_items: '52000.00', cancelled: '1700.00', discounts: '555.00', delivery_charges: '900.00', tax: '0.00',
    sales_total: '50645.00', with_rider_unpaid: '1850.00', written_off: '0.00',
    ...overrides,
  };
}

/** The report of the closed day 13 Dec (as at its close 23:41). */
export function dayReport(overrides: Partial<DayReport> = {}): DayReport {
  return {
    day: { id: 'day1', business_date: '2026-12-13', status: 'CLOSED', opened_at: '2026-12-13T05:00:00.000Z', closed_at: '2026-12-13T18:41:00.000Z',
      opened_by_name: 'Sana Riaz', closed_by_name: 'Bilal Khan', as_at: '2026-12-13T18:41:00.000Z' },
    sales: {
      total: sales(),
      by_counter: [{ ...sales({ orders: 25, sales_total: '31645.00' }), counter_id: 'k1', counter_name: 'POS 1' }, { ...sales({ orders: 15, orders_cancelled: 0, sales_total: '19000.00' }), counter_id: 'k2', counter_name: 'POS 2' }],
      by_cashier: [{ ...sales(), user_id: 'user-cashier', name: 'Sana Riaz' }],
      by_order_type: [{ ...sales({ orders: 30, sales_total: '38000.00' }), order_type: 'TAKEAWAY' }, { ...sales({ orders: 10, sales_total: '12645.00' }), order_type: 'DELIVERY' }],
      refunds_today: '500.00', sales_less_refunds: '50145.00',
    },
    money: {
      by_method: [
        { method_id: 'm-cash', method_name: 'Cash', kind: 'CASH', received: '38000.00', refunded: '300.00', net: '37700.00', parts: 30, from_riders: '1850.00' },
        { method_id: 'm-card', method_name: 'Card', kind: 'CARD', received: '9000.00', refunded: '200.00', net: '8800.00', parts: 8, from_riders: '0.00' },
        { method_id: 'm-credit', method_name: 'Credit (udhaar)', kind: 'CREDIT', received: '1795.00', refunded: '0.00', net: '1795.00', parts: 2, from_riders: '0.00' },
      ],
      refunded_as_cash: [{ method_name: 'Card', kind: 'CARD', amount: '200.00', count: 1 }],
      rider_debt_received: [{ rider_id: 'r1', name: 'Imran', amount: '200.00', count: 1 }],
      collections: [{ method_name: 'Cash', kind: 'CASH', amount: '1500.00', count: 1 }],
      tax_collected: '0.00',
      shifts: [{
        shift_id: 'sh1', counter_name: 'POS 1', cashier_name: 'Sana Riaz', status: 'CLOSED', opening_float: '5000.00', cash_sales: '38000.00', cash_collections: '1500.00',
        cash_in: '0.00', cash_out: '200.00', rider_change_out: '1000.00', rider_change_back: '0.00', rider_debt_received: '200.00', cash_refunds: '500.00',
        expected_cash: '43000.00', counted_cash: '42950.00', difference: '-50.00', close_note: 'Short change', closed_by_name: 'Sana Riaz',
        reviewed_by_name: 'Bilal Khan', reviewed_at: '2026-12-13T18:30:00.000Z', review_note: null,
      }],
      cash_total: { expected: '43000.00', counted: '42950.00', difference: '-50.00' },
    },
    actions: {
      discounts: [{ ...discountOf({ approved_by_name: 'Bilal Khan', requested_by_name: 'Sana Riaz', approval_request_number: 12 }), order_number: 1043, token_no: 23,
        unpaid_bill_printed: { printed_at: '2026-12-13T16:05:00.000Z', total: '2550.00' } }],
      cancellations: [{ ...cancellationOf(), order_number: 1043, token_no: 23, unpaid_bill_printed: null, with_rider: null }],
      delivery_charge_changes: [{ order_number: 1044, area_name: 'DHA', old_charge: '200.00', new_charge: '100.00', reason: 'Near home', changed_by_name: 'Sana Riaz',
        changed_at: '2026-12-13T13:00:00.000Z', unpaid_bill_printed: null }],
      refunds: [refundOf()],
      spares: [spareOf({ status: 'WASTED', closed_by_name: 'Bilal Khan', closed_at: '2026-12-13T18:41:00.000Z', close_reason: 'Unused at day close' })],
      rider_writeoffs: [writeoffOf()],
      approvals: [{ request_number: 12, kind: 'DISCOUNT', order_number: 1043, amount: '255.00', reason: 'Regular customer', status: 'APPROVED', requested_by_name: 'Sana Riaz',
        decided_by_name: 'Bilal Khan', created_at: '2026-12-13T11:58:00.000Z', decided_at: '2026-12-13T12:05:00.000Z', decision_note: null }],
      totals: { discounts: '555.00', discounts_after_unpaid_print: 1, cancellations_after_unpaid_print: 0, charge_reductions_after_unpaid_print: 0,
        cancelled_before_payment: '1700.00', unused_spares: '1700.00', refunds: '500.00', refunded_as_cash: '200.00', charge_reductions: '100.00', written_off: '2850.00' },
    },
    items: { lines: [
      { menu_item_id: 'a1', menu_item_size_id: 'b2', kind: 'ITEM', item_name: 'Pizza', size_name: 'Large', sold: 20, cancelled: 2, net_quantity: 18, net_value: '15300.00' },
      { menu_item_id: 'de1', menu_item_size_id: 'de1s', kind: 'DEAL', item_name: 'Deal 1', size_name: 'Regular', sold: 10, cancelled: 0, net_quantity: 10, net_value: '8500.00' },
      { menu_item_id: 'a3', menu_item_size_id: 'b5', kind: 'DEAL_PART', item_name: 'Fajita Pizza', size_name: 'Medium', sold: 10, cancelled: 0, net_quantity: 10, net_value: '0.00' },
    ] },
    outstanding: {
      riders: [{ rider_id: 'r1', name: 'Imran', orders_out: 1, orders_due: '1850.00', change_out: '0.00', total: '1850.00', debt: '450.00' }],
      riders_total: '1850.00',
      credit: { customers_owing: 3, outstanding: '12500.00', customers_advance: 1, advance: '300.00',
        today: [{ customer_id: 'cu1', name: 'Ali Traders', charged: '1795.00', collected: '1500.00', reversed: '0.00' }] },
    },
    stock_links: { first_links: [], link_changes: [], item_moves: [] },
    server_time: '2026-12-13T18:45:00.000Z',
    ...overrides,
  };
}
