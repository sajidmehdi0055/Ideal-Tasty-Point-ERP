import type { RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import type {
  Bill,
  BillSettings,
  Collection,
  CollectionReceipt,
  CreditRequest,
  CustomerDetail,
  CustomerRow,
  PaymentMethod,
  PosOrder,
  PosStart,
  Receipt,
  ShiftDetail,
  ShiftSummary,
} from '../types';
import { counterRoutes, createdOrder, json, orderRow, posStart } from './pos2-fixtures';

/**
 * Typed fixtures for POS-3 (docs/engineering/pos-3-contract.md 6.2, 10.2),
 * following the contract's examples: Cash / Card (reference required) /
 * JazzCash (online) / Credit (udhaar); "Ali Traders" with limit 1,000 and
 * outstanding 600; CR-12; Bill 1201 · Token 23. The type checker keeps them
 * true to types.ts; nothing here is in the bundle.
 */
export const CASH: PaymentMethod = { id: 'm-cash', name: 'Cash', kind: 'CASH', reference_required: false, sort_order: 1, active: true };
export const CARD: PaymentMethod = { id: 'm-card', name: 'Card', kind: 'CARD', reference_required: true, sort_order: 2, active: true };
export const JAZZ: PaymentMethod = { id: 'm-jazz', name: 'JazzCash', kind: 'ONLINE', reference_required: false, sort_order: 3, active: true };
export const CREDIT: PaymentMethod = { id: 'm-credit', name: 'Credit (udhaar)', kind: 'CREDIT', reference_required: false, sort_order: 9, active: true };
export const METHODS: PaymentMethod[] = [CASH, CARD, JAZZ, CREDIT];

export const NO_TAX: BillSettings = { tax: null, receipt_header: 'Ideal Tasty Point\nMain Boulevard, Lahore\n0300-1112223', receipt_footer: 'Thank you! Shukriya' };
export const GST_EXCL: BillSettings = { ...NO_TAX, tax: { mode: 'EXCLUSIVE', rate: '16.00', label: 'GST' } };
export const GST_INCL: BillSettings = { ...NO_TAX, tax: { mode: 'INCLUSIVE', rate: '16.00', label: 'GST' } };

export const MY_SHIFT: ShiftSummary = {
  id: 'sh1', business_day_id: 'day1', business_date: '2026-12-13', counter_id: 'k1', counter_name: 'POS 1',
  cashier_id: 'user-cashier', cashier_name: 'Sana Riaz', status: 'OPEN', opened_at: '2026-12-13T05:02:00.000Z',
  closed_at: null, closed_by_name: null, expected_cash: null, counted_cash: null, cash_difference: null,
  cash_out_total: '200.00', closed_by_id: null, reviewed: false, cash_refund_total: '0.00',
};

export function shiftDetail(overrides: Partial<ShiftDetail> = {}): ShiftDetail {
  return {
    ...MY_SHIFT,
    figures: {
      opening_float: '5000.00', cash_sales: '12850.00', cash_collections: '1500.00', cash_in: '1000.00', cash_out: '200.00',
      expected_cash: '20150.00',
      by_method: [
        { method_id: 'm-cash', method_name: 'Cash', kind: 'CASH', sales: '12850.00', collections: '1500.00', count: 14 },
        { method_id: 'm-card', method_name: 'Card', kind: 'CARD', sales: '4300.00', collections: '0.00', count: 3 },
        { method_id: 'm-credit', method_name: 'Credit (udhaar)', kind: 'CREDIT', sales: '1700.00', collections: '0.00', count: 1 },
      ],
      sales_total: '18850.00', bill_count: 18, credit_total: '1700.00', pending_credit_requests: 0,
      rider_cash: '0.00', rider_change_out: '0.00', rider_change_back: '0.00',
      cash_refunds: '0.00', rider_debt_received: '0.00', refunds_by_method: [],
    },
    entries: [
      { id: 'e4', kind: 'CASH_OUT', amount: '-200.00', reason: 'Milk bought', bill_number: null, collection_number: null, created_at: '2026-12-13T09:10:00.000Z', rider_slip_number: null, rider_receipt_number: null, refund_number: null, debt_payment_number: null, rider_name: null },
      { id: 'e3', kind: 'COLLECTION', amount: '1500.00', reason: null, bill_number: null, collection_number: 45, created_at: '2026-12-13T08:40:00.000Z', rider_slip_number: null, rider_receipt_number: null, refund_number: null, debt_payment_number: null, rider_name: null },
      { id: 'e2', kind: 'SALE', amount: '850.00', reason: null, bill_number: 1201, collection_number: null, created_at: '2026-12-13T07:15:00.000Z', rider_slip_number: null, rider_receipt_number: null, refund_number: null, debt_payment_number: null, rider_name: null },
      { id: 'e1', kind: 'FLOAT', amount: '5000.00', reason: null, bill_number: null, collection_number: null, created_at: '2026-12-13T05:02:00.000Z', rider_slip_number: null, rider_receipt_number: null, refund_number: null, debt_payment_number: null, rider_name: null },
    ],
    entries_truncated: false, close_note: null, reviewed_by_name: null, reviewed_at: null, review_note: null,
    server_time: '2026-12-13T12:00:00.000Z',
    ...overrides,
  };
}

export function customer(overrides: Partial<CustomerRow> = {}): CustomerRow {
  return {
    id: 'cu1', name: 'Ali Traders', phone: '0300-1234567', credit_allowed: true, credit_limit: '1000.00', active: true,
    outstanding: '600.00', advance: '0.00', available_credit: '400.00', has_opening_balance: true, opening_balance_allowed: false, note: null,
    ...overrides,
  };
}
export const ALI = customer();
/** Ali Traders after paying 900 against 600 owed (PKQ-38): balance −300. */
export const ALI_ADVANCE = customer({ outstanding: '0.00', advance: '300.00', available_credit: '1300.00' });

export function customerDetail(overrides: Partial<CustomerDetail> = {}): CustomerDetail {
  return {
    ...ALI,
    ledger: [
      { entry_no: 2, kind: 'CHARGE', amount: '600.00', balance_after: '600.00', bill_number: 1188, order_number: 1020, collection_number: null, credit_request_number: null, note: null, created_by_name: 'Sana Riaz', created_at: '2026-12-12T10:00:00.000Z' },
      { entry_no: 1, kind: 'OPENING', amount: '0.01', balance_after: '0.01', bill_number: null, order_number: null, collection_number: null, credit_request_number: null, note: 'Register page 12', created_by_name: 'Imran Ahmed', created_at: '2026-12-10T10:00:00.000Z' },
    ],
    pending_credit_requests: [],
    ...overrides,
  };
}

export function creditRequest(overrides: Partial<CreditRequest> = {}): CreditRequest {
  return {
    id: 'cr12', request_number: 12, order_id: 'o9', order_number: 1043, token_no: 23, table_name: null,
    customer: { id: 'cu1', name: 'Ali Traders', phone: '0300-1234567' },
    shift_id: 'sh1', counter_name: 'POS 1', requested_by_name: 'Sana Riaz',
    bill_total: '1700.00', credit_amount: '1100.00', outstanding_before: '600.00', advance_before: '0.00', credit_limit: '1000.00', over_by: '700.00',
    parts: [
      { method_name: 'Cash', method_kind: 'CASH', amount: '600.00', tendered: '600.00', reference: null },
      { method_name: 'Credit (udhaar)', method_kind: 'CREDIT', amount: '1100.00', tendered: null, reference: null },
    ],
    note: 'Regular customer, pays on Friday', status: 'PENDING', decided_by_name: null, decided_at: null, decision_note: null,
    cancel_reason: null, bill_id: null, created_at: '2026-12-13T11:52:00.000Z',
    ...overrides,
  };
}

export function bill(overrides: Partial<Bill> = {}): Bill {
  return {
    id: 'b1201', bill_number: 1201, status: 'PAID', order_id: 'o9', order_number: 1043, token_no: 23, order_type: 'TAKEAWAY',
    business_day_id: 'day1', shift_id: 'sh1', counter_name: 'POS 1', paid_by: 'user-cashier', paid_by_name: 'Sana Riaz', approved_by_name: null,
    subtotal: '850.00', discount_total: '0.00', tax: null, total: '850.00',
    payments: [{ id: 'p1', refunded: '0.00', part_no: 1, method_id: 'm-cash', method_name: 'Cash', method_kind: 'CASH', amount: '850.00', reference: null, tendered: '1000.00', change_due: '150.00', customer: null }],
    change_due: '150.00', reprint_count: 0, paid_at: '2026-12-13T12:00:02.000Z',
    delivery_charge: '0.00', delivery_charge_changed: false, delivery_area_name: null, rider_receipt_number: null,
    cancelled_total: '0.00', discounts: [], refunded_total: '0.00', refunds: [],
    ...overrides,
  };
}

export function receipt(overrides: Partial<Receipt> = {}): Receipt {
  return {
    kind: 'RECEIPT', duplicate: false, reprint_no: null, printed_at: '2026-12-13T12:00:02.000Z',
    header: NO_TAX.receipt_header, footer: NO_TAX.receipt_footer, bill_number: 1201,
    order_number: 1043, token_no: 23, order_type: 'TAKEAWAY', table_name: null,
    customer_name: null, customer_phone: null, delivery_address: null,
    counter_name: 'POS 1', cashier_name: 'Sana Riaz', taken_by_name: 'Sana Riaz',
    lines: [
      { kind: 'ITEM', quantity: 2, name: 'Pepsi', name_ur: 'پیپسی', size_name: 'Regular', size_name_ur: null, part_label: null, addons: [], unit_price: '120.00', line_total: '240.00' },
      { kind: 'DEAL', quantity: 1, name: 'Deal 1', name_ur: 'ڈیل ون', size_name: 'Regular', size_name_ur: null, part_label: null, addons: [], unit_price: '610.00', line_total: '610.00' },
      { kind: 'DEAL_PART', quantity: 1, name: 'Chicken Tikka Pizza', name_ur: 'چکن تکہ پیزا', size_name: 'Medium', size_name_ur: null, part_label: 'Pizza', addons: [], unit_price: '0.00', line_total: '0.00' },
    ],
    subtotal: '850.00', discount_total: '0.00', tax: null, total: '850.00',
    payments: [{ method_name: 'Cash', method_kind: 'CASH', amount: '850.00', reference: null, tendered: '1000.00', change_due: '150.00', customer_name: null }],
    change_due: '150.00', paid_at: '2026-12-13T12:00:02.000Z', credit: null,
    delivery_charge: '0.00', delivery_charge_changed: false, delivery_area_name: null, delivery_area_name_ur: null, rider_name: null, rider_receipt_number: null,
    cancelled_total: '0.00', discounts: [],
    ...overrides,
  };
}

export function collection(overrides: Partial<Collection> = {}): Collection {
  return {
    id: 'col45', collection_number: 45, customer: { id: 'cu1', name: 'Ali Traders', phone: '0300-1234567' },
    method_name: 'Cash', method_kind: 'CASH', amount: '900.00', reference: null, tendered: '1000.00', change_due: '100.00', note: null,
    received_by_name: 'Sana Riaz', counter_name: 'POS 1', outstanding_after: '0.00', advance_after: '300.00', created_at: '2026-12-13T12:05:00.000Z',
    ...overrides,
  };
}
/** The backend's CollectionReceipt (pay-types.ts) of collection 45. */
export const COLLECTION_RECEIPT: CollectionReceipt = {
  kind: 'COLLECTION', printed_at: '2026-12-13T12:05:00.000Z', header: NO_TAX.receipt_header, footer: NO_TAX.receipt_footer,
  collection_number: 45, customer_name: 'Ali Traders', customer_phone: '0300-1234567',
  method_name: 'Cash', method_kind: 'CASH', amount: '900.00', reference: null, tendered: '1000.00', change_due: '100.00', note: null,
  outstanding_after: '0.00', advance_after: '300.00', cashier_name: 'Sana Riaz', counter_name: 'POS 1', created_at: '2026-12-13T12:05:00.000Z',
};

/** The start data of a cashier with an open shift (6.3). */
export function payStart(overrides: Partial<PosStart> = {}): PosStart {
  return posStart({ my_shift: MY_SHIFT, payment_methods: METHODS, bill_settings: NO_TAX, unpaid_count: 3, ...overrides });
}

/** The paid order of a Pay & Send (201). */
export function paidOrder(overrides: Partial<PosOrder> = {}): PosOrder {
  return createdOrder({ payment_state: 'PAID', bill: { id: 'b1201', bill_number: 1201, total: '850.00', paid_at: '2026-12-13T12:00:02.000Z' }, live_version: '20', ...overrides });
}

/** The Counter's routes with a cashier's open shift and the four methods. */
export function payRoutes(routes: Record<string, RouteHandler> = {}, start: PosStart = payStart()): Record<string, RouteHandler> {
  // Mahir 1.10 (F-1): the Register bar reads the open shift for its drawer figure.
  return counterRoutes({ 'GET /api/pos/start': () => json(start), 'GET /api/pos/shifts/current': () => json({ shift: start.my_shift ? shiftDetail() : null }), ...routes });
}

export { json, orderRow };
