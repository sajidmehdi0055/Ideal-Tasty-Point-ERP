import type {
  PosOrder,
  RiderHandover,
  RiderHandoverBrief,
  RiderOutstanding,
  RiderReceipt,
  RiderRow,
  RiderSlip,
  RidersOut,
} from '../types';
import { createdOrder, DHA, GULBERG, orderRow } from './pos2-fixtures';
import { receipt } from './pos3-fixtures';

/**
 * Typed fixtures for POS-4 (docs/engineering/pos-4-contract.md 6.2, 13),
 * following the contract's examples: Imran with order #1043 (token 23,
 * Gulberg, collect 1,850 incl. delivery 150) and change Rs 1,000 → bring
 * back Rs 3,900; rider slip 17; rider receipt 45; Aslam idle. The server
 * time of the fixtures is 2026-12-13 12:00 UTC (17:00 Karachi).
 */
export { DHA, GULBERG };

export function riderRow(overrides: Partial<RiderRow> & Pick<RiderRow, 'id' | 'name'>): RiderRow {
  return {
    phone: '0300-5556667', note: null, active: true,
    out_orders: 0, orders_due: '0.00', change_out: '0.00', outstanding: '0.00',
    oldest_handed_at: null, next_due_at: null, live_version: '5', debt: '0.00',
    // Away with every order out, unless a test says he came back (UI Counter 8).
    away_orders: overrides.out_orders ?? 0, away_since: overrides.oldest_handed_at ?? null, returned_at: null,
    ...overrides,
  };
}

/** Imran: 2 orders out (Rs 2,900) + change Rs 1,000 → Rs 3,900; due 12:30 UTC (after the server time: not late). */
export const IMRAN = riderRow({
  id: 'r1', name: 'Imran', out_orders: 2, orders_due: '2900.00', change_out: '1000.00', outstanding: '3900.00',
  oldest_handed_at: '2026-12-13T11:45:00.000Z', next_due_at: '2026-12-13T12:30:00.000Z', live_version: '7',
});
export const ASLAM = riderRow({ id: 'r2', name: 'Aslam', phone: '0301-2223334' });

export function handover(overrides: Partial<RiderHandover> = {}): RiderHandover {
  return {
    id: 'h1', slip_id: 's17', slip_number: 17, rider_id: 'r1', rider_name: 'Imran',
    order_id: 'o9', order_number: 1043, token_no: 23,
    customer_name: 'Ali Khan', customer_phone: '0300 1234567', delivery_address: 'House 4, Street 9, Gulberg III',
    area: { id: 'ar1', name: 'Gulberg', name_ur: 'گلبرگ' }, return_minutes: 45,
    handed_at: '2026-12-13T11:45:00.000Z', due_at: '2026-12-13T12:30:00.000Z', handed_by_name: 'Sana Riaz',
    paid_before: false, subtotal: '1700.00', delivery_charge: '150.00', tax: null, amount_due: '1850.00',
    status: 'OUT', settled_at: null, business_date: '2026-12-13', receipt: null, delivered_at: null, delivered_by_name: null,
    returned_at: null, returned_by_name: null,
    ...overrides,
  };
}
export const H1 = handover();
export const H2 = handover({
  id: 'h2', order_id: 'o10', order_number: 1044, token_no: 24, customer_name: 'Sara', customer_phone: '0321 7654321',
  delivery_address: 'Flat 2, DHA Phase 5', area: { id: 'ar2', name: 'DHA', name_ur: 'ڈی ایچ اے' }, return_minutes: 60,
  due_at: '2026-12-13T12:45:00.000Z', subtotal: '850.00', delivery_charge: '200.00', amount_due: '1050.00',
});
/** Paid before hand-over: nothing to collect. */
export const H3 = handover({
  id: 'h3', order_id: 'o11', order_number: 1045, token_no: 25, customer_name: 'Bilal', paid_before: true,
  subtotal: null, delivery_charge: null, amount_due: '0.00',
});

/** The brief shape (review MINOR-3): no customer phone, no address. */
export function brief(full: RiderHandover): RiderHandoverBrief {
  const copy: Partial<RiderHandover> = { ...full };
  delete copy.customer_phone;
  delete copy.delivery_address;
  return copy as RiderHandoverBrief;
}

export function outstanding(overrides: Partial<RiderOutstanding> = {}): RiderOutstanding {
  return {
    rider: IMRAN,
    handovers: [H1, H2],
    change: [{ slip_id: 's17', slip_number: 17, amount: '1000.00', handed_at: '2026-12-13T11:45:00.000Z', handed_by_name: 'Sana Riaz', counter_name: 'POS 1' }],
    server_time: '2026-12-13T12:00:00.000Z',
    ...overrides,
  };
}

export function slip(overrides: Partial<RiderSlip> = {}): RiderSlip {
  return {
    id: 's17', slip_number: 17, business_day_id: 'day1', rider: { id: 'r1', name: 'Imran', phone: '0300-5556667' },
    handed_by_name: 'Sana Riaz', counter_name: 'POS 1', handed_at: '2026-12-13T11:45:00.000Z',
    change_amount: '1000.00', change_back: null,
    handovers: [H1, H2, H3], orders_due: '2900.00', bring_back: '3900.00', due_by: '2026-12-13T12:45:00.000Z',
    ...overrides,
  };
}

export function riderReceipt(overrides: Partial<RiderReceipt> = {}): RiderReceipt {
  return {
    id: 'rr45', receipt_number: 45, rider: { id: 'r1', name: 'Imran', phone: '0300-5556667' },
    received_by_name: 'Ali', counter_name: 'POS 2', shift_id: 'sh2', created_at: '2026-12-13T12:20:00.000Z',
    lines: [
      { handover_id: 'h1', order_number: 1043, token_no: 23, customer_name: 'Ali Khan', area_name: 'Gulberg', paid_before: false, amount: '1850.00', method_name: 'Cash', method_kind: 'CASH', reference: null, bill_number: 1201 },
      { handover_id: 'h2', order_number: 1044, token_no: 24, customer_name: 'Sara', area_name: 'DHA', paid_before: false, amount: '1050.00', method_name: 'JazzCash', method_kind: 'ONLINE', reference: '7788', bill_number: 1202 },
      { handover_id: 'h3', order_number: 1045, token_no: 25, customer_name: 'Bilal', area_name: 'Gulberg', paid_before: true, amount: '0.00', method_name: null, method_kind: null, reference: null, bill_number: null },
    ],
    change_back: [{ slip_number: 17, amount: '1000.00' }],
    orders_total: '2900.00', change_total: '1000.00', cash_total: '2850.00', non_cash_total: '1050.00', note: null,
    ...overrides,
  };
}

/** A Ready delivery order of the day (board row) not yet with a rider. */
export const ROW_DELIVERY = orderRow({
  id: 'o9', order_number: 1043, token_no: 23, order_type: 'DELIVERY', customer_name: 'Ali Khan', kitchen_status: 'READY',
  tickets_total: 2, tickets_ready: 2, items_total: '1700.00', ready_at: '2026-12-13T11:58:00.000Z', live_version: '30',
});
/** Another delivery order, still in the kitchen. */
export const ROW_DELIVERY_2 = orderRow({
  id: 'o10', order_number: 1044, token_no: 24, order_type: 'DELIVERY', customer_name: 'Sara', kitchen_status: 'IN_KITCHEN',
  tickets_total: 1, tickets_ready: 0, items_total: '850.00', live_version: '31',
});

/** The order detail of a delivery order (Gulberg, charge 150). */
export function deliveryOrder(overrides: Partial<PosOrder> = {}): PosOrder {
  return createdOrder({
    ...ROW_DELIVERY,
    customer_phone: '0300 1234567', delivery_address: 'House 4, Street 9, Gulberg III',
    delivery_area: { id: 'ar1', name: 'Gulberg', name_ur: 'گلبرگ' }, area_delivery_charge: '150.00', delivery_charge: '150.00',
    ...overrides,
  });
}

/** The customer's copy of an order out with a rider (13.2). */
export const CUSTOMER_COPY = receipt({
  kind: 'UNPAID_BILL', bill_number: null, order_type: 'DELIVERY', customer_name: 'Ali Khan', customer_phone: '0300 1234567',
  delivery_address: 'House 4, Street 9, Gulberg III', subtotal: '1700.00', total: '1850.00', payments: [], change_due: '0.00', paid_at: null,
  delivery_charge: '150.00', delivery_area_name: 'Gulberg', delivery_area_name_ur: 'گلبرگ', rider_name: 'Imran',
});

/** The day-close blockers' fourth list (6.10): Imran out with 2 orders and change. */
export function ridersOut(overrides: Partial<RidersOut> = {}): RidersOut {
  return {
    count: 3,
    handovers: [brief(handover({ ...H2, business_date: '2026-12-12', due_at: '2026-12-12T16:00:00.000Z' })), brief(H1)],
    change: [{ slip_id: 's17', slip_number: 17, amount: '500.00', handed_at: '2026-12-13T11:45:00.000Z', handed_by_name: 'Sana Riaz', counter_name: 'POS 1', rider_name: 'Imran' }],
    riders: [{ rider_id: 'r1', name: 'Imran', out_orders: 2, orders_due: '2100.00', change_out: '500.00', outstanding: '2600.00' }],
    confirm: { handovers: 2, orders_due: '2100.00', change_slips: 1, change_out: '500.00', out_digest: 'd1g3st' },
    can_close_with_riders_out: true,
    ...overrides,
  };
}
